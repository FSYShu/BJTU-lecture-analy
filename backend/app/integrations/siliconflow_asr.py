"""硅基流动 ASR API 客户端。上传音频片段 → 返回纯文本。

与 LLM 共用 ``SILICONFLOW_API_KEY`` / ``SILICONFLOW_BASE_URL``，Bearer Token 鉴权。
与 LLM 共用同一个 httpx 连接池（``app/integrations/http_pool.py``），复用 keep-alive 连接。

本模块只负责 API 调用，不做分句/时间戳/校验——那些由 ``vad_asr.py`` 处理。
"""

from __future__ import annotations

from pathlib import Path

import httpx
from loguru import logger

from app.config import settings
from app.integrations import http_pool

_TRANSCRIPTIONS_PATH = "/audio/transcriptions"


def ensure_credentials() -> None:
    if not settings.siliconflow_api_key:
        raise RuntimeError("硅基流动 API Key 未配置（SILICONFLOW_API_KEY）")


def transcribe_chunk(chunk_path: Path) -> str:
    """上传单个片段到硅基流动 ASR API，返回纯文本。

    先请求 ``text`` 字段（纯文本响应）；若接口返回 ``segments`` 则拼接文字。
    """
    client = http_pool.get_client()
    data = {"model": settings.siliconflow_asr_model}
    mime = "audio/flac"

    with chunk_path.open("rb") as fh:
        resp = client.post(
            settings.siliconflow_base_url.rstrip("/") + _TRANSCRIPTIONS_PATH,
            headers={"Authorization": f"Bearer {settings.siliconflow_api_key}"},
            data=data,
            files={"file": (chunk_path.name, fh, mime)},
            timeout=httpx.Timeout(settings.siliconflow_asr_timeout, connect=10.0),
        )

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
