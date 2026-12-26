"""硅基流动 ASR API 客户端。上传音频片段 → 返回纯文本。

与 LLM 共用 ``SILICONFLOW_API_KEY`` / ``SILICONFLOW_BASE_URL``，Bearer Token 鉴权。
与 LLM 共用同一个 httpx 连接池（``app/integrations/http_pool.py``），复用 keep-alive 连接。

本模块只负责 API 调用，不做分句/时间戳/校验——那些由 ``vad_asr.py`` 处理。
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx2 as httpx
from loguru import logger

from app.config import settings
from app.integrations import http_pool

_TRANSCRIPTIONS_PATH = "/audio/transcriptions"


class _TokenBucket:
    """令牌桶限流：允许突发，平均速率受控，429 自适应降速。

    - 桶容量 = capacity：允许短时突发 capacity 个请求
    - 补充速率 = 1 token / refill_interval 秒
    - 429 时 on_429() 触发降速：补充间隔翻倍，持续 penalty_sec 秒后恢复
    """

    def __init__(self, capacity: int, refill_interval: float, penalty_sec: float = 30.0):
        self.capacity = capacity
        self.refill_interval = refill_interval
        self.penalty_sec = penalty_sec
        self._tokens = float(capacity)
        self._last_refill = time.monotonic()
        self._cond = threading.Condition()
        self._penalty_until = 0.0

    def acquire(self, cancel_check: Callable[[], None] | None = None) -> None:
        with self._cond:
            while True:
                if cancel_check:
                    cancel_check()
                now = time.monotonic()
                interval = (
                    self.refill_interval * 2
                    if now < self._penalty_until
                    else self.refill_interval
                )
                # 补充令牌
                elapsed = now - self._last_refill
                self._tokens = min(self.capacity, self._tokens + elapsed / interval)
                self._last_refill = now
                if self._tokens >= 1:
                    self._tokens -= 1
                    return
                # 等待下一个令牌（最多 0.5s 后重新检查取消标志）
                wait = min((1 - self._tokens) * interval, 0.5)
                self._cond.wait(timeout=wait)

    def on_429(self) -> None:
        """遇到 429 时触发降速：补充间隔翻倍，持续 penalty_sec 秒。"""
        with self._cond:
            self._penalty_until = time.monotonic() + self.penalty_sec
            self._cond.notify_all()


# 按 API Key 隔离的令牌桶映射：不同 Key 互不阻塞
_bucket_map: dict[str, _TokenBucket] = {}
_bucket_lock = threading.Lock()

# 全局 Key 轮换：轮询计数器，线程安全
_global_key_index = 0
_global_key_lock = threading.Lock()


def _resolve_api_key(api_key: str | None) -> str:
    """解析实际使用的 API Key：用户 Key 优先，全局 Key 轮换池。"""
    if api_key:
        return api_key
    keys = settings.api_keys_list
    if not keys:
        return ""
    if len(keys) == 1:
        return keys[0]
    global _global_key_index
    with _global_key_lock:
        key = keys[_global_key_index % len(keys)]
        _global_key_index += 1
    return key


def _get_bucket(api_key: str) -> _TokenBucket:
    """获取或创建对应 API Key 的令牌桶。

    全局 Key（免费层）：桶容量 4，补充间隔 0.2s（5 次/秒）
    用户 Key（免费层但独占）：桶容量 4，补充间隔 0.15s（~6.7 次/秒）
    """
    with _bucket_lock:
        if api_key not in _bucket_map:
            is_user_key = api_key not in settings.api_keys_list
            interval = 0.15 if is_user_key else 0.2
            _bucket_map[api_key] = _TokenBucket(
                capacity=4,
                refill_interval=interval,
            )
            logger.info(
                "[asr] 创建令牌桶：key={} interval={}s capacity=4",
                "user" if is_user_key else "global",
                interval,
            )
        return _bucket_map[api_key]


def ensure_credentials(api_key: str | None = None) -> None:
    resolved = _resolve_api_key(api_key)
    if not resolved:
        raise RuntimeError("硅基流动 API Key 未配置（SILICONFLOW_API_KEY/Key）")


def _abortable_sleep(seconds: float, cancel_check: Callable[[], None] | None) -> None:
    """可中止的 sleep：每 0.2s 检查一次取消标志。"""

    deadline = time.monotonic() + seconds
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        if cancel_check:
            cancel_check()
        time.sleep(min(remaining, 0.2))


def _abortable_post(
    client: httpx.Client,
    url: str,
    cancel_check: Callable[[], None] | None,
    **kwargs,
) -> httpx.Response:
    """可中止的同步 HTTP POST。

    在单独线程中执行 client.post()，主线程轮询取消标志。
    取消时抛出 StepError，不再等待响应——后台线程会在请求完成或超时后
    自动退出，连接归还连接池。
    """
    from app.pipeline.errors import StepError

    result_box: dict[str, httpx.Response] = {}
    error_box: list[BaseException] = []
    done = threading.Event()

    def _do_post() -> None:
        try:
            result_box["resp"] = client.post(url, **kwargs)
        except BaseException as exc:  # noqa: BLE001
            error_box.append(exc)
        finally:
            done.set()

    thread = threading.Thread(target=_do_post, daemon=True, name="asr-post")
    thread.start()

    try:
        while not done.is_set():
            if cancel_check:
                cancel_check()
            done.wait(timeout=0.2)
    except StepError:
        raise

    if error_box:
        raise error_box[0]
    return result_box["resp"]



def transcribe_chunk(
    chunk_path: Path,
    api_key: str | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> str:
    """上传单个片段到硅基流动 ASR API，返回纯文本。

    先请求 ``text`` 字段（纯文本响应）；若接口返回 ``segments`` 则拼接文字。
    遇到 429 限流时按指数退避重试（1s → 2s → 4s ...），最多 ``max_retry`` 次。
    """
    resolved_key = _resolve_api_key(api_key)
    if not resolved_key:
        raise RuntimeError("硅基流动 API Key 未配置（SILICONFLOW_API_KEY）")

    max_retry = settings.siliconflow_asr_max_retry
    client = http_pool.get_client("asr")
    data = {"model": settings.siliconflow_asr_model}
    mime = "audio/ogg"
    url = settings.siliconflow_base_url.rstrip("/") + _TRANSCRIPTIONS_PATH
    headers = {"Authorization": f"Bearer {resolved_key}"}
    timeout = httpx.Timeout(settings.siliconflow_asr_timeout, connect=10.0)

    bucket = _get_bucket(resolved_key)

    for attempt in range(max_retry + 1):
        if cancel_check:
            cancel_check()
        bucket.acquire(cancel_check=cancel_check)
        if cancel_check:
            cancel_check()
        with chunk_path.open("rb") as fh:
            resp = _abortable_post(
                client,
                url,
                cancel_check,
                headers=headers,
                data=data,
                files={"file": (chunk_path.name, fh, mime)},
                timeout=timeout,
            )

        # 429 限流：触发降速 + 指数退避重试
        if resp.status_code == 429 and attempt < max_retry:
            bucket.on_429()
            wait = 2 ** attempt  # 1s, 2s, 4s ...
            logger.warning(
                "[asr] 429 限流，{}s 后重试（第 {}/{} 次）",
                wait,
                attempt + 1,
                max_retry,
            )
            _abortable_sleep(wait, cancel_check)
            continue

        resp.raise_for_status()
        payload = resp.json()

        # 优先取 text 字段（纯文本响应）
        text = payload.get("text", "")
        if isinstance(text, str) and text.strip():
            return text.strip()

        # 降级：从 segments 中拼接文字
        segments = payload.get("segments")
        if isinstance(segments, list):
            parts = []
            for seg in segments:
                t = seg.get("text", "") if isinstance(seg, dict) else ""
                if t.strip():
                    parts.append(t.strip())
            return " ".join(parts)

        logger.warning("[asr] API 返回空文本：{}", str(payload)[:200])
        return ""

    # 所有重试均失败，最后一次的响应已经是非 429（raise_for_status 会抛异常）或仍为 429
    resp.raise_for_status()
    return ""

    # 所有重试均失败，最后一次的响应已经是非 429（raise_for_status 会抛异常）或仍为 429
    resp.raise_for_status()
    return ""
