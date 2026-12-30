"""VAD 分句 + 云端 API 转写。

设计思路（适配 2c4g 低配服务器）：
- **本地分句**：用 ffmpeg silencedetect 做静音检测（纯音频能量分析，不跑模型），
  得到每个语音段的精确起止时间戳；
- **云端转写**：把每个语音段切出后发送给硅基流动 ASR API（``siliconflow_asr.py``），
  只需返回文字，不依赖 API 的时间戳；
- **合并**：本地时间戳 + 云端文字 = 句级时间戳结果。

优势：
- 服务器 CPU 只做 ffmpeg 静音检测和音频切割（极轻量），不跑模型推理；
- 时间戳来自本地 ffmpeg（精确到毫秒），不受 API 返回格式影响；
- 短片段并行上传，速度快。

返回结构：``[{"text", "start_sec", "end_sec"}, ...]``。
"""

from __future__ import annotations

import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from loguru import logger

from app.config import settings
from app.integrations import siliconflow_asr
from app.pipeline import proc_registry
from app.pipeline.errors import StepError

# 句末标点
_SENTENCE_END = "。！？!?；;…"
_SENTENCE_SPLIT_RE = r"(?<=[。！？!?；;…])"
_MAX_SENTENCE_CHARS = 80
_GAP_WARN_SEC = 10.0


def _run_subprocess(
    cmd: list[str], timeout: int, task_id: int | None = None
) -> subprocess.CompletedProcess:
    """运行 ffmpeg/ffprobe 子进程，注册到 proc_registry 以支持取消时立即终止。

    与 subprocess.run 不同，进程注册到 proc_registry，
    用户取消时 proc_registry.terminate(task_id) 能立即杀掉此进程。
    """
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if task_id is not None:
        proc_registry.register(task_id, proc)
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
        if proc.returncode != 0 and task_id is not None and proc_registry.was_killed(task_id):
            raise StepError("CANCELLED", "用户取消", step="asr")
        return subprocess.CompletedProcess(cmd, proc.returncode, stdout, stderr)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.communicate()
        raise
    finally:
        if task_id is not None:
            proc_registry.unregister(task_id)
            proc_registry.clear_killed(task_id)
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=5)
                except Exception:  # noqa: BLE001
                    try:
                        proc.kill()
                    except Exception:  # noqa: BLE001
                        pass


def transcribe(
    audio_path: str, progress_callback=None, cancel_check=None, task_id: int | None = None,
    api_key: str | None = None,
) -> list[dict]:
    """语音转写：音频 → 句级时间戳 ``[{"text", "start_sec", "end_sec"}, ...]``。

    pipeline Step 4 的唯一入口，签名必须保持同步。
    """
    path = Path(audio_path)
    if not path.is_file():
        raise RuntimeError(f"音频文件不存在：{audio_path}")
    siliconflow_asr.ensure_credentials(api_key=api_key)

    duration = _probe_duration(str(path), task_id=task_id)
    if duration <= 0:
        raise RuntimeError(f"无法获取音频时长：{audio_path}")

    logger.info("[asr] VAD 分句 + 云端 API 转写，音频 {:.0f}s", duration)

    # 1. ffmpeg silencedetect 检测静音段
    silences = _detect_silence(str(path), task_id=task_id)
    logger.info("[asr] 检测到 {} 个静音段", len(silences))

    # 2. 从静音段计算语音段（时间戳来源）
    speech_segments = _silence_to_speech(silences, duration)
    logger.info("[asr] 分出 {} 个语音段", len(speech_segments))

    # 3. 切分音频 + 并行上传 API 转写
    tmpdir = Path(tempfile.mkdtemp(prefix="vad_asr_"))
    try:
        sentences = _parallel_transcribe(
            path, speech_segments, tmpdir, progress_callback, cancel_check, task_id=task_id,
            api_key=api_key,
        )
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    # 4. 校验
    sentences = _validate(sentences)
    logger.info(
        "[asr] 转写完成：{} 句，覆盖 {:.1f}s–{:.1f}s",
        len(sentences),
        sentences[0]["start_sec"] if sentences else 0.0,
        sentences[-1]["end_sec"] if sentences else 0.0,
    )
    return sentences


# --------------------------------------------------------------------------- #
# ffmpeg VAD 静音检测
# --------------------------------------------------------------------------- #
def _detect_silence(audio_path: str, task_id: int | None = None) -> list[tuple[float, float]]:
    """用 ffmpeg silencedetect 检测静音段，返回 [(start, end), ...]。"""
    noise_db = settings.vad_noise_db
    min_silence = settings.vad_min_silence_sec

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-i",
        audio_path,
        "-af",
        f"silencedetect=noise={noise_db}dB:d={min_silence}",
        "-f",
        "null",
        "-",
    ]
    result = _run_subprocess(cmd, timeout=600, task_id=task_id)

    silences: list[tuple[float, float]] = []
    start: float | None = None
    for line in result.stderr.split("\n"):
        if "silence_start:" in line:
            m = re.search(r"silence_start:\s*([\d.]+)", line)
            if m:
                start = float(m.group(1))
        elif "silence_end:" in line:
            m = re.search(r"silence_end:\s*([\d.]+)", line)
            if m and start is not None:
                end = float(m.group(1))
                silences.append((start, end))
                start = None

    return silences


def _silence_to_speech(
    silences: list[tuple[float, float]],
    duration: float,
) -> list[tuple[float, float]]:
    """从静音段计算语音段 [(start, end), ...]，限制最大时长。"""
    max_chunk = settings.vad_max_chunk_sec
    min_chunk = settings.vad_min_chunk_sec

    # 静音段 → 语音段
    raw_speech: list[tuple[float, float]] = []
    prev_end = 0.0
    for s_start, s_end in silences:
        if s_start > prev_end + min_chunk:
            raw_speech.append((prev_end, s_start))
        prev_end = s_end
    if prev_end < duration:
        raw_speech.append((prev_end, duration))

    # 限制最大时长：超过 max_chunk 的段按 max_chunk 硬切
    result: list[tuple[float, float]] = []
    for start, end in raw_speech:
        if end - start <= max_chunk:
            result.append((start, end))
        else:
            logger.debug(
                "[asr] 语音段 {:.0f}s–{:.0f}s（{:.0f}s）超过上限，按 {}s 切分",
                start,
                end,
                end - start,
                max_chunk,
            )
            cursor = start
            while cursor < end:
                chunk_end = min(cursor + max_chunk, end)
                result.append((cursor, chunk_end))
                cursor = chunk_end

    return result


# --------------------------------------------------------------------------- #
# 音频切分 + 并行 API 转写
# --------------------------------------------------------------------------- #
def _parallel_transcribe(
    audio_path: Path,
    speech_segments: list[tuple[float, float]],
    tmpdir: Path,
    progress_callback=None,
    cancel_check=None,
    task_id: int | None = None,
    api_key: str | None = None,
) -> list[dict]:
    """切分音频 + 并行上传 API 转写 + 合并时间戳。

     每个线程自行切分自己的片段再上传，切分与上传重叠，
     避免预先串行切分所有片段的等待。并行切分时不注册 proc_registry
    （避免 task_id 注册冲突），重试阶段串行切分时仍注册。
    """
    total = len(speech_segments)
    if total == 0:
        logger.warning("[asr] VAD 未检测到语音片段，跳过转写")
        return {}
    workers = max(1, min(settings.siliconflow_asr_workers, total))
    logger.info("[asr] {} 个片段，{} 并发转写", total, workers)

    results: dict[int, str] = {}
    completed = 0
    failed: list[tuple[int, float, float]] = []

    def _cut_and_transcribe(idx: int, start: float, end: float) -> tuple[int, str]:
        chunk_path = tmpdir / f"chunk_{idx:04d}.opus"
        _cut_segment(audio_path, chunk_path, start, end)
        text = siliconflow_asr.transcribe_chunk(
            chunk_path, api_key=api_key, cancel_check=cancel_check
        )
        return idx, text

    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures: dict[Any, tuple[int, float, float]] = {}
        for idx, (start, end) in enumerate(speech_segments):
            if cancel_check:
                cancel_check()
            future = executor.submit(_cut_and_transcribe, idx, start, end)
            futures[future] = (idx, start, end)

        for future in as_completed(futures):
            if cancel_check:
                cancel_check()
            idx, start, end = futures[future]
            try:
                _, text = future.result()
                results[idx] = text
            except Exception as exc:  # noqa: BLE001
                logger.error("[asr] 片段 {} 转写失败：{}", idx + 1, exc)
                failed.append((idx, start, end))
            completed += 1
            if progress_callback:
                progress_callback(completed, total, f"ASR {completed}/{total}")

    # 串行重试失败片段（重新切分 + 上传）
    for idx, start, end in failed:
        if cancel_check:
            cancel_check()
        logger.warning("[asr] 片段 {} 重试中（强制重编码）...", idx + 1)
        try:
            chunk_path = tmpdir / f"chunk_{idx:04d}.opus"
            _cut_segment(audio_path, chunk_path, start, end, task_id=task_id, force_reencode=True)
            text = siliconflow_asr.transcribe_chunk(
                chunk_path, api_key=api_key, cancel_check=cancel_check
            )
            results[idx] = text
        except Exception as exc:  # noqa: BLE001
            logger.error("[asr] 片段 {} 重试仍失败，跳过：{}", idx + 1, exc)
            results[idx] = ""

    # 合并：本地时间戳 + 云端文字
    sentences: list[dict] = []
    for idx in sorted(results.keys()):
        text = results[idx].strip()
        if not text:
            continue
        start, end = speech_segments[idx]
        sentences.extend(_split_long(text, start, end))

    return sentences


def _cut_segment(
    audio_path: Path, chunk_path: Path, start: float, end: float, task_id: int | None = None,
    force_reencode: bool = False,
) -> None:
    """用 ffmpeg 切分音频片段。优先 -c copy（无损快速），失败则回退重编码。

    -c copy 从中间切分 Opus 时可能产生 OGG 容器时间戳损坏（invalid pts），
    导致 ASR API 返回 500。回退到 -c:a libopus 重编码可修正时间戳。

    force_reencode=True 时跳过 -c copy，直接重编码（用于 ASR 500 重试）。
    """
    if not force_reencode:
        cmd_copy = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-ss", f"{start:.3f}", "-i", str(audio_path),
            "-t", f"{end - start:.3f}", "-c", "copy",
            str(chunk_path),
        ]
        result = _run_subprocess(cmd_copy, timeout=120, task_id=task_id)
        if result.returncode == 0:
            return

        # -c copy 失败：回退到重编码
        logger.warning("[asr] -c copy 切分失败，回退重编码：{}", result.stderr[-200:])
    else:
        logger.info(
            "[asr] 重试切分，直接使用重编码：{} {:.1f}s-{:.1f}s",
            chunk_path.name, start, end,
        )

    cmd_reenc = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-ss", f"{start:.3f}", "-i", str(audio_path),
        "-t", f"{end - start:.3f}",
        "-c:a", "libopus", "-b:a", "16k", "-ar", "16000", "-ac", "1",
        str(chunk_path),
    ]
    result = _run_subprocess(cmd_reenc, timeout=120, task_id=task_id)
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg 切分片段失败（copy + reenc 均失败）：{result.stderr[-300:]}")


# --------------------------------------------------------------------------- #
# 句子切分
# --------------------------------------------------------------------------- #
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


def _split_sentences(text: str) -> list[str]:
    normalized = text.replace("\r", "\n")
    parts: list[str] = []
    for line in normalized.split("\n"):
        line = line.strip()
        if not line:
            continue
        parts.extend(p.strip() for p in re.split(_SENTENCE_SPLIT_RE, line) if p.strip())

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


# --------------------------------------------------------------------------- #
# Emoji / 非中英文过滤
# --------------------------------------------------------------------------- #
_EMOJI_RE = re.compile(
    "["
    "\U0001f600-\U0001f64f"  # 表情符号
    "\U0001f300-\U0001f5ff"  # 符号和象形文字
    "\U0001f680-\U0001f6ff"  # 交通和地图符号
    "\U0001f700-\U0001f77f"  # 炼金术符号
    "\U0001f780-\U0001f7ff"  # 几何图形扩展
    "\U0001f800-\U0001f8ff"  # 补充箭头-C
    "\U0001f900-\U0001f9ff"  # 补充符号和象形文字
    "\U0001fa00-\U0001fa6f"  # 棋类符号
    "\U0001fa70-\U0001faff"  # 符号和象形文字扩展-A
    "\U00002600-\U000026ff"  # 杂项符号
    "\U00002700-\U000027bf"  # 印刷符号
    "\U0000fe0f"  # 变体选择符-16
    "\U0000200d"  # 零宽连接符
    "]"
)

_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_ALPHA_RE = re.compile(r"[a-zA-Z]")


def _strip_emoji(text: str) -> str:
    """移除 emoji 和装饰符号。"""
    return _EMOJI_RE.sub("", text).strip()


def _has_chinese_or_english(text: str) -> bool:
    """判断文本是否包含至少一个中文字符或英文字母。"""
    return bool(_CJK_RE.search(text) or _ALPHA_RE.search(text))


# --------------------------------------------------------------------------- #
# 校验
# --------------------------------------------------------------------------- #
def _validate(sentences: list[dict]) -> list[dict]:
    """时间戳校验 + emoji 移除 + 非中英文条目过滤。"""
    cleaned: list[dict] = []
    for item in sentences:
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        # 移除 emoji
        text = _strip_emoji(text)
        if not text:
            continue
        # 移除完全非中英文的字幕条
        if not _has_chinese_or_english(text):
            logger.debug("[asr] 跳过非中英文字幕条：{}", text[:50])
            continue
        start = float(item.get("start_sec", 0.0))
        end = float(item.get("end_sec", 0.0))
        if start < 0:
            start = 0.0
        if end <= start:
            end = start + 0.5
        if cleaned and start < cleaned[-1]["end_sec"]:
            logger.info(
                "[asr] 时间戳回退（{:.2f}s < {:.2f}s），已顺延", start, cleaned[-1]["end_sec"]
            )
            start = cleaned[-1]["end_sec"]
            if end <= start:
                end = start + 0.5
        cleaned.append(
            {
                "text": text,
                "start_sec": round(start, 2),
                "end_sec": round(end, 2),
            }
        )

    for prev, cur in zip(cleaned, cleaned[1:], strict=False):
        gap = cur["start_sec"] - prev["end_sec"]
        if gap > _GAP_WARN_SEC:
            logger.warning(
                "[asr] 字幕空洞 {:.1f}s（{:.1f}s → {:.1f}s）",
                gap,
                prev["end_sec"],
                cur["start_sec"],
            )

    if not cleaned:
        logger.warning("[asr] 未解析出任何有效语句")
    return cleaned


# --------------------------------------------------------------------------- #
# ffprobe
# --------------------------------------------------------------------------- #
def _probe_duration(source: str, task_id: int | None = None) -> float:
    """用 ffprobe 获取媒体总时长（秒）。"""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        source,
    ]
    try:
        result = _run_subprocess(cmd, timeout=30, task_id=task_id)
        return float(result.stdout.strip()) if result.returncode == 0 else 0.0
    except StepError:
        raise
    except Exception:
        return 0.0
