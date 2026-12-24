"""Step 4：VAD 分句 + 云端 API 转写。"""

from __future__ import annotations

from app.integrations import vad_asr
from app.pipeline.errors import StepError


def run_asr(
    audio_path: str,
    task_id: int,
    progress_callback=None,
    cancel_check=None,
    api_key: str | None = None,
) -> list[dict]:
    """ASR 步骤入口。"""
    try:
        return vad_asr.transcribe(
            audio_path, progress_callback, cancel_check,
            task_id=task_id, api_key=api_key,
        )
    except StepError:
        raise
    except Exception as exc:
        raise StepError("ASR_ERROR", f"ASR 转写失败：{exc}", step="asr") from exc
