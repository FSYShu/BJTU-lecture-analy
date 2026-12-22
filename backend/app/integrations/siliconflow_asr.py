"""硅基流动 ASR API 客户端。上传音频片段 → 返回纯文本。

与 LLM 共用 ``SILICONFLOW_API_KEY`` / ``SILICONFLOW_BASE_URL``，Bearer Token 鉴权。
与 LLM 共用同一个 httpx 连接池（``app/integrations/http_pool.py``），复用 keep-alive 连接。

本模块只负责 API 调用，不做分句/时间戳/校验——那些由 ``vad_asr.py`` 处理。
"""

from __future__ import annotations

import threading
import time
from pathlib import Path

import httpx
from loguru import logger

from app.config import settings
from app.integrations import http_pool

_TRANSCRIPTIONS_PATH = "/audio/transcriptions"

# 请求间隔限流：确保多线程下请求之间有最小间隔，平滑速率防止 429
_last_request_time: float = 0.0
_request_lock = threading.Lock()


def _throttle() -> None:
    """请求间隔控制：确保两次请求之间至少间隔 ``min_interval`` 秒。

    多线程安全：通过锁 + 时间戳保证所有线程的请求都被节流，
    而非每个线程独立计时。这样 4 并发下实际请求速率被统一控制。
    """
    min_interval = settings.siliconflow_asr_min_interval
    if min_interval <= 0:
        return
    global _last_request_time
    with _request_lock:
        elapsed = time.monotonic() - _last_request_time
        if elapsed < min_interval:
            time.sleep(min_interval - elapsed)
        _last_request_time = time.monotonic()


def ensure_credentials() -> None:
    if not settings.siliconflow_api_key:
        raise RuntimeError("硅基流动 API Key 未配置（SILICONFLOW_API_KEY）")


def transcribe_chunk(chunk_path: Path) -> str:
    """上传单个片段到硅基流动 ASR API，返回纯文本。

    先请求 ``text`` 字段（纯文本响应）；若接口返回 ``segments`` 则拼接文字。
    遇到 429 限流时按指数退避重试（1s → 2s → 4s ...），最多 ``max_retry`` 次。
    """
    max_retry = settings.siliconflow_asr_max_retry
    client = http_pool.get_client()
    data = {"model": settings.siliconflow_asr_model}
    mime = "audio/flac"
    url = settings.siliconflow_base_url.rstrip("/") + _TRANSCRIPTIONS_PATH
    headers = {"Authorization": f"Bearer {settings.siliconflow_api_key}"}
    timeout = httpx.Timeout(settings.siliconflow_asr_timeout, connect=10.0)

    for attempt in range(max_retry + 1):
        _throttle()
        with chunk_path.open("rb") as fh:
            resp = client.post(
                url,
                headers=headers,
                data=data,
                files={"file": (chunk_path.name, fh, mime)},
                timeout=timeout,
            )

        # 429 限流：指数退避重试
        if resp.status_code == 429 and attempt < max_retry:
            wait = 2 ** attempt  # 1s, 2s, 4s ...
            logger.warning(
                "[asr] 429 限流，{}s 后重试（第 {}/{} 次）",
                wait,
                attempt + 1,
                max_retry,
            )
            time.sleep(wait)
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
