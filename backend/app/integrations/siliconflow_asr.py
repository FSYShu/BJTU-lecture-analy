"""硅基流动 ASR 客户端（XingChenASR）。音频 → 句级时间戳转写。

对应 docs/10-mvp-implementation-plan.md A1、docs/06-risk-handling.md API 异常降级。

设计要点：
- 与 LLM 共用 ``SILICONFLOW_API_KEY`` / ``SILICONFLOW_BASE_URL``，Bearer Token 鉴权；
- 与 LLM 共用同一个 httpx 连接池（``app/integrations/http_pool.py``），分片并行上传时复用
  keep-alive 连接，省掉每片一次的 TCP/TLS 握手；
- 长回放音频（60–120 分钟）远超单次上传限制，按 ``SILICONFLOW_ASR_CHUNK_SECONDS``
  切成 16kHz 单声道 FLAC 分片，逐片转写后加上分片起始偏移，拼回全局时间轴；
- 返回结构兼容 ``verbose_json`` 的 segments / words，以及仅有 text 的降级形态；
- 输出前做时间戳校验：单调不减、``start_sec < end_sec``、空洞告警（AC-06-02、NFR-02）。

本模块是**同步**实现（与 download.py / audio.py 一致），由 ``pipeline/steps/asr.py`` 的
重试装饰器包裹，因此失败时抛出的异常必须是 ``TimeoutError`` / ``RuntimeError`` 之一。
"""
from __future__ import annotations

import shutil
import subprocess
import tempfile

from pathlib import Path
from typing import Any

import httpx
from loguru import logger

from app.config import settings
from app.integrations import http_pool

_TRANSCRIPTIONS_PATH = "/audio/transcriptions"

# 句末标点：用于把词级/整段文本聚合成句
_SENTENCE_END = "。！？!?；;…"
_SENTENCE_SPLIT_RE = r"(?<=[。！？!?；;…])"
_MAX_SENTENCE_CHARS = 80
_GAP_WARN_SEC = 10.0

# 各实现可能使用的字段名，统一兼容
_START_KEYS = ("start", "start_sec", "start_time", "begin", "bg", "from")
_END_KEYS = ("end", "end_sec", "end_time", "stop", "ed", "to")
_TEXT_KEYS = ("text", "sentence", "content", "word", "value")


def transcribe(audio_path: str, progress_callback=None, cancel_check=None) -> list[dict]:
    """语音转写：音频 → 句级时间戳 ``[{"text", "start_sec", "end_sec"}, ...]``。

    这是 pipeline Step 4 的唯一入口，签名必须保持同步。
    progress_callback(current, total, msg) 可选，用于上报分片进度。
    cancel_check() 可选，抛异常表示任务被取消，ASR 应立即终止。
    """
    path = Path(audio_path)
    if not path.is_file():
        raise RuntimeError(f"音频文件不存在：{audio_path}")
    _ensure_credentials()

    if _is_flac(path):
        sentences = _transcribe_flac(path, progress_callback, cancel_check)
    else:
        logger.warning("[asr] 输入不是 FLAC，按整体上传处理：{}", path.name)
        sentences = _transcribe_single(path, offset=0.0, chunk_end=_probe_duration(str(path)))

    sentences = _validate(sentences)
    logger.info("[asr] 转写完成：{} 句，覆盖 {:.1f}s–{:.1f}s",
                len(sentences),
                sentences[0]["start_sec"] if sentences else 0.0,
                sentences[-1]["end_sec"] if sentences else 0.0)
    return sentences


# --------------------------------------------------------------------------- #
# 凭证与请求
# --------------------------------------------------------------------------- #
def _ensure_credentials() -> None:
    if not settings.siliconflow_api_key:
        raise RuntimeError("硅基流动 API Key 未配置（SILICONFLOW_API_KEY）")
    if not settings.siliconflow_base_url:
        raise RuntimeError("硅基流动 Base URL 未配置（SILICONFLOW_BASE_URL）")


def _endpoint() -> str:
    return settings.siliconflow_base_url.rstrip("/") + _TRANSCRIPTIONS_PATH


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {settings.siliconflow_api_key}"}


def _request_transcription(client: httpx.Client, path: Path) -> dict[str, Any]:
    """上传单个音频文件并返回 JSON。

    先按 ``verbose_json`` + 时间戳粒度请求；若接口/模型不支持（400/422），
    退回最小参数集重试一次。429/5xx 交给上层重试装饰器处理。
    """
    base = {"model": settings.siliconflow_asr_model}
    verbose = {
        **base,
        "response_format": "verbose_json",
        "timestamp_granularities[]": "segment",
    }

    resp = _post(client, path, verbose)
    if resp.status_code in (400, 422):
        logger.warning("[asr] 接口不接受 verbose_json/时间戳粒度（HTTP {}），退回基础参数：{}",
                       resp.status_code, resp.text[:200])
        resp = _post(client, path, base)

    resp.raise_for_status()
    try:
        payload = resp.json()
    except ValueError as exc:  # 非 JSON 响应
        raise RuntimeError(f"ASR 返回非 JSON：{resp.text[:200]}") from exc
    if not isinstance(payload, dict):
        raise RuntimeError("ASR 返回结构异常（顶层不是对象）")
    return payload


def _post(client: httpx.Client, path: Path, data: dict[str, Any]) -> httpx.Response:
    mime = _audio_mime(path)
    with path.open("rb") as fh:
        return client.post(
            _endpoint(),
            headers=_headers(),
            data=data,
            files={"file": (path.name, fh, mime)},
            timeout=_timeout(),
        )


def _audio_mime(path: Path) -> str:
    ext = path.suffix.lower()
    return {
        ".flac": "audio/flac",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".opus": "audio/opus",
        ".ogg": "audio/ogg",
        ".m4a": "audio/mp4",
    }.get(ext, "application/octet-stream")


def _timeout() -> httpx.Timeout:
    """单次上传/转写超时：读超时用配置值，上传写入同样放宽到该值（分片最大 20MB）。"""
    total = float(settings.siliconflow_asr_timeout)
    return httpx.Timeout(total, connect=10.0, write=total, pool=10.0)


# --------------------------------------------------------------------------- #
# 分片
# --------------------------------------------------------------------------- #
def _is_flac(path: Path) -> bool:
    return path.suffix.lower() == ".flac" and path.is_file()


def _probe_duration(source: str) -> float:
    """用 ffprobe 获取媒体总时长（秒）。失败返回 0。"""
    cmd = ["ffprobe", "-v", "error", "-show_entries", "format=duration",
           "-of", "default=noprint_wrappers=1:nokey=1"]
    if source.startswith(("http://", "https://")):
        cmd.extend(["-protocol_whitelist", "https,http,tcp,tls", "-rw_timeout", "30000000"])
    cmd.append(source)
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        return float(result.stdout.strip()) if result.returncode == 0 else 0.0
    except Exception:
        return 0.0


def _transcribe_flac(path: Path, progress_callback=None, cancel_check=None) -> list[dict]:
    """按分片并行转写并拼接全局时间轴。

    生产者-消费者模式：逐片切割 FLAC，切好即提交上传，无需等待全部分片落盘。
    有界队列实现背压，限制内存中待处理分片数，减少磁盘 IO 等待。
    cancel_check() 在分片提交前和完成后调用，抛异常时立即终止。
    """
    import concurrent.futures
    import queue
    import threading

    tmpdir = Path(tempfile.mkdtemp(prefix="sf_asr_"))
    try:
        total = _count_chunks(path)
        workers = min(max(1, settings.siliconflow_asr_workers), total)
        logger.info("[asr] 共 {} 个分片，{} 并发转写（流式）", total, workers)

        chunk_queue: queue.Queue = queue.Queue(maxsize=workers + 2)
        producer_error: list[BaseException] = []

        def _producer() -> None:
            try:
                for item in _iter_chunks(path, tmpdir):
                    chunk_queue.put(item)
            except BaseException as exc:  # noqa: BLE001
                producer_error.append(exc)
            finally:
                chunk_queue.put(None)

        producer_thread = threading.Thread(target=_producer, daemon=True)
        producer_thread.start()

        results: dict[int, list[dict]] = {}
        completed = 0

        def _do_transcribe(idx: int, chunk_path: Path, start_sec: float, end_sec: float) -> tuple[int, list[dict]]:
            payload = _request_transcription(http_pool.get_client(), chunk_path)
            part = _sentences_from_payload(payload, offset=start_sec, chunk_end=end_sec)
            logger.info("[asr] 分片 {}/{} 转写 {} 句（{:.0f}s–{:.0f}s）",
                        idx + 1, total, len(part), start_sec, end_sec)
            chunk_path.unlink(missing_ok=True)
            return idx, part

        failed_chunks: list[tuple[int, Path, float, float]] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as executor:
            futures: dict[concurrent.futures.Future, tuple[int, Path, float, float]] = {}
            while True:
                item = chunk_queue.get()
                if item is None:
                    break
                if cancel_check:
                    cancel_check()
                idx, chunk_path, start_sec, end_sec = item
                future = executor.submit(_do_transcribe, idx, chunk_path, start_sec, end_sec)
                futures[future] = (idx, chunk_path, start_sec, end_sec)

            for future in concurrent.futures.as_completed(futures):
                if cancel_check:
                    cancel_check()
                idx, chunk_path, start_sec, end_sec = futures[future]
                try:
                    i, part = future.result()
                    results[i] = part
                except Exception as exc:  # noqa: BLE001
                    logger.error("[asr] 分片 {} 转写失败，稍后重试：{}", idx + 1, exc)
                    failed_chunks.append((idx, chunk_path, start_sec, end_sec))
                completed += 1
                if progress_callback:
                    progress_callback(completed, total, f"ASR {completed}/{total}")

        for idx, chunk_path, start_sec, end_sec in failed_chunks:
            if cancel_check:
                cancel_check()
            logger.warning("[asr] 分片 {} 重试中（串行）...", idx + 1)
            try:
                payload = _request_transcription(http_pool.get_client(), chunk_path)
                part = _sentences_from_payload(payload, offset=start_sec, chunk_end=end_sec)
                results[idx] = part
                chunk_path.unlink(missing_ok=True)
                logger.info("[asr] 分片 {} 重试成功：{} 句", idx + 1, len(part))
            except Exception as exc:  # noqa: BLE001
                logger.error("[asr] 分片 {} 重试仍失败，跳过：{}", idx + 1, exc)
                results[idx] = []

        producer_thread.join()
        if producer_error:
            raise producer_error[0]

        sentences: list[dict] = []
        for idx in sorted(results.keys()):
            sentences.extend(results[idx])
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    return sentences


def _count_chunks(audio_path: Path) -> int:
    """用 ffprobe 获取时长，按 ``siliconflow_asr_chunk_seconds`` 计算总分片数。"""
    max_seconds = max(1, settings.siliconflow_asr_chunk_seconds)
    duration = _probe_duration(str(audio_path))
    if duration <= 0:
        return 1
    return max(1, int(duration // max_seconds) + (1 if duration % max_seconds > 0 else 0))


def _iter_chunks(audio_path: Path, tmpdir: Path):
    """逐片切割 FLAC 并落盘，yield (idx, chunk_path, start_sec, end_sec)。

    用 ffmpeg ``-ss`` + ``-t`` + ``-c copy`` 切割，无需重新编码，速度快且无损。
    """
    max_seconds = max(1, settings.siliconflow_asr_chunk_seconds)
    duration = _probe_duration(str(audio_path))
    if duration <= 0:
        logger.warning("[asr] 无法获取音频时长，整片上传")
        chunk_path = tmpdir / "chunk_0000.flac"
        shutil.copy2(audio_path, chunk_path)
        yield 0, chunk_path, 0.0, 0.0
        return

    logger.info("[asr] 分片参数：每片 ≤{}s，总时长 {:.0f}s", max_seconds, duration)

    index = 0
    start_sec = 0.0
    while start_sec < duration:
        end_sec = min(start_sec + max_seconds, duration)
        chunk_path = tmpdir / f"chunk_{index:04d}.flac"

        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-ss", f"{start_sec:.3f}",
            "-i", str(audio_path),
            "-t", f"{end_sec - start_sec:.3f}",
            "-c", "copy",
            str(chunk_path),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if result.returncode != 0:
            raise RuntimeError(f"ffmpeg 切割分片 {index} 失败：{result.stderr[-300:]}")

        yield index, chunk_path, start_sec, end_sec
        start_sec = end_sec
        index += 1


def _transcribe_single(path: Path, offset: float, chunk_end: float) -> list[dict]:
    payload = _request_transcription(http_pool.get_client(), path)
    return _sentences_from_payload(payload, offset=offset, chunk_end=chunk_end)


# --------------------------------------------------------------------------- #
# 响应解析
# --------------------------------------------------------------------------- #
def _sentences_from_payload(payload: dict[str, Any], offset: float, chunk_end: float) -> list[dict]:
    segments = payload.get("segments")
    if isinstance(segments, list) and segments:
        return _from_segments(segments, offset)

    words = payload.get("words")
    if isinstance(words, list) and words:
        return _from_words(words, offset)

    # 兼容部分实现的字段命名
    for key in ("sentences", "utterances", "result", "data"):
        value = payload.get(key)
        if isinstance(value, list) and value:
            return _from_segments(value, offset)

    text = payload.get("text")
    if isinstance(text, str) and text.strip():
        return _from_text(text, offset, chunk_end, estimated=True)

    logger.warning("[asr] 分片返回空文本（可能为静音段），跳过：{}", str(payload)[:200])
    return []


def _from_segments(segments: list[Any], offset: float) -> list[dict]:
    out: list[dict] = []
    for seg in segments:
        if not isinstance(seg, dict):
            continue
        text = _pick_text(seg)
        start = _pick_number(seg, _START_KEYS)
        end = _pick_number(seg, _END_KEYS)
        if not text or start is None:
            continue
        if end is None or end <= start:
            end = start + 0.5
        out.extend(_split_long(text, start + offset, end + offset))
    return out


def _from_words(words: list[Any], offset: float) -> list[dict]:
    """词级时间戳 → 句级：按句末标点/长度切分。"""
    out: list[dict] = []
    buffer: list[str] = []
    start: float | None = None
    end: float | None = None

    def flush() -> None:
        nonlocal buffer, start, end
        if buffer and start is not None:
            text = "".join(buffer).strip()
            if text:
                out.extend(_split_long(text, start + offset, (end or start) + offset))
        buffer, start, end = [], None, None

    for word in words:
        if not isinstance(word, dict):
            continue
        text = _pick_text(word) or ""
        w_start = _pick_number(word, _START_KEYS)
        w_end = _pick_number(word, _END_KEYS)
        if w_start is None:
            continue
        if start is None:
            start = w_start
        buffer.append(text)
        end = w_end if w_end is not None else w_start
        joined = "".join(buffer).strip()
        if joined and joined[-1] in _SENTENCE_END:
            flush()
        elif len(joined) >= _MAX_SENTENCE_CHARS:
            flush()
    flush()
    return out


def _from_text(text: str, offset: float, chunk_end: float, *, estimated: bool) -> list[dict]:
    """仅有纯文本时：按标点断句，并按字数比例估算时间轴。

    这是**降级路径**：接口未返回任何时间戳时的兜底，精度低于真实时间戳，
    因此记 warning 并可通过 ``SILICONFLOW_ASR_ALLOW_ESTIMATED_TIMESTAMPS=false`` 关闭。
    """
    if not settings.siliconflow_asr_allow_estimated_timestamps:
        raise RuntimeError("ASR 接口未返回时间戳，且已禁用时间轴估算（SILICONFLOW_ASR_ALLOW_ESTIMATED_TIMESTAMPS=false）")

    sentences = _split_sentences(text)
    if not sentences:
        return []
    span = max(0.1, chunk_end - offset)
    total_chars = sum(len(s) for s in sentences) or 1
    logger.warning("[asr] 接口未返回时间戳，按字数估算时间轴（{} 句，跨度 {:.0f}s）",
                   len(sentences), span)

    out: list[dict] = []
    cursor = offset
    for sentence in sentences:
        duration = span * len(sentence) / total_chars
        out.append({
            "text": sentence,
            "start_sec": cursor,
            "end_sec": cursor + duration,
        })
        cursor += duration
    return out


def _split_sentences(text: str) -> list[str]:
    import re

    normalized = text.replace("\r", "\n")
    parts: list[str] = []
    for line in normalized.split("\n"):
        line = line.strip()
        if not line:
            continue
        parts.extend(p.strip() for p in re.split(_SENTENCE_SPLIT_RE, line) if p.strip())

    # 过长的句子再按逗号切分，避免单条字幕过长
    result: list[str] = []
    for part in parts:
        if len(part) <= _MAX_SENTENCE_CHARS * 2:
            result.append(part)
            continue
        buffer = ""
        for piece in re.split(r"(?<=[，,、])", part):
            if len(buffer) + len(piece) > _MAX_SENTENCE_CHARS and buffer:
                result.append(buffer)
                buffer = piece
            else:
                buffer += piece
        if buffer:
            result.append(buffer)
    return result


def _split_long(text: str, start: float, end: float) -> list[dict]:
    """把过长片段按标点切成多条，时间按字数比例分配。"""
    if len(text) <= _MAX_SENTENCE_CHARS * 2:
        return [{"text": text, "start_sec": start, "end_sec": end}]

    pieces = _split_sentences(text)
    if len(pieces) <= 1:
        return [{"text": text, "start_sec": start, "end_sec": end}]

    total_chars = sum(len(p) for p in pieces) or 1
    span = max(0.1, end - start)
    out: list[dict] = []
    cursor = start
    for piece in pieces:
        duration = span * len(piece) / total_chars
        out.append({"text": piece, "start_sec": cursor, "end_sec": cursor + duration})
        cursor += duration
    return out


def _pick_text(item: dict) -> str:
    for key in _TEXT_KEYS:
        value = item.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _pick_number(item: dict, keys: tuple[str, ...]) -> float | None:
    for key in keys:
        value = item.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            return float(value)
        if isinstance(value, str):
            try:
                return float(value)
            except ValueError:
                continue
    return None


# --------------------------------------------------------------------------- #
# 校验
# --------------------------------------------------------------------------- #
def _validate(sentences: list[dict]) -> list[dict]:
    """时间戳校验：单调不减、start < end、空洞告警（AC-06-02、NFR-02）。"""
    cleaned: list[dict] = []
    for item in sentences:
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        start = float(item.get("start_sec", 0.0))
        end = float(item.get("end_sec", 0.0))
        if start < 0:
            start = 0.0
        if end <= start:
            end = start + 0.5
        if cleaned and start < cleaned[-1]["end_sec"]:
            logger.warning("[asr] 时间戳回退（{:.2f}s < {:.2f}s），已顺延", start, cleaned[-1]["end_sec"])
            start = cleaned[-1]["end_sec"]
            if end <= start:
                end = start + 0.5
        cleaned.append({
            "text": text,
            "start_sec": round(start, 2),
            "end_sec": round(end, 2),
        })

    for prev, cur in zip(cleaned, cleaned[1:]):
        gap = cur["start_sec"] - prev["end_sec"]
        if gap > _GAP_WARN_SEC:
            logger.warning("[asr] 字幕空洞 {:.1f}s（{:.1f}s → {:.1f}s）", gap, prev["end_sec"], cur["start_sec"])

    if not cleaned:
        logger.warning("[asr] 未解析出任何有效语句")
    return cleaned
