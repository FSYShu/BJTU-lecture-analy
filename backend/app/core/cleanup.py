"""视频/音频缓存自动清理策略。

对应 docs/06-risk-handling.md 资源清理；docs/05-data-flow.md 缓存清理。
"""

import time
from pathlib import Path

from loguru import logger

from app.config import settings
from app.core.audio_lock import is_locked

# 音频目录大小阈值（10GB），超过则从最旧文件开始清理
_AUDIO_MAX_BYTES = 10 * 1024**3


def cleanup_dir(dir_path: str, retention_days: int) -> int:
    target = Path(dir_path)
    if not target.exists():
        return 0
    threshold = time.time() - retention_days * 86400
    removed = 0
    for f in target.glob("*"):
        if f.name == ".gitkeep" or not f.is_file():
            continue
        if is_locked(str(f)):
            continue
        try:
            if f.stat().st_mtime < threshold:
                f.unlink()
                removed += 1
        except OSError as e:
            logger.warning("[cleanup] 清理失败 {}: {}", f, e)
    return removed


def cleanup_audio_file(audio_path: str) -> None:
    if not audio_path:
        return
    if is_locked(audio_path):
        logger.info("[cleanup] 音频文件被任务占用，跳过清理: {}", audio_path)
        return
    p = Path(audio_path)
    if p.exists():
        try:
            p.unlink()
            logger.info("[cleanup] 已清理中间音频: {}", p)
        except OSError as e:
            logger.warning("[cleanup] 清理音频失败 {}: {}", p, e)


def cleanup_audio_by_size(max_bytes: int = _AUDIO_MAX_BYTES) -> int:
    """音频目录超过 max_bytes 时，从最旧文件开始删除直到低于阈值。

    按 st_mtime 排序（最旧优先），跳过正在使用的文件（删除失败则跳过）。
    """
    audio_dir = Path(settings.audio_cache_dir)
    if not audio_dir.exists():
        return 0

    files = [f for f in audio_dir.glob("*") if f.is_file() and f.name != ".gitkeep"]
    if not files:
        return 0

    total_size = sum(f.stat().st_size for f in files)
    if total_size <= max_bytes:
        return 0

    logger.warning(
        "[cleanup] 音频目录 {} 超过阈值：{:.2f}GB > {:.2f}GB，开始清理最旧文件",
        audio_dir,
        total_size / 1024**3,
        max_bytes / 1024**3,
    )

    # 按 mtime 从旧到新排序，优先删除最旧的
    files.sort(key=lambda f: f.stat().st_mtime)
    removed = 0
    for f in files:
        if total_size <= max_bytes:
            break
        if is_locked(str(f)):
            logger.info("[cleanup] 音频文件被任务占用，跳过: {}", f.name)
            continue
        try:
            size = f.stat().st_size
            f.unlink()
            total_size -= size
            removed += 1
            logger.info("[cleanup] 清理旧音频: {} ({:.1f}MB)", f.name, size / 1024**2)
        except OSError as e:
            logger.warning("[cleanup] 清理音频失败 {}: {}", f, e)

    logger.info(
        "[cleanup] 音频清理完成：删除 {} 个文件，剩余 {:.2f}GB",
        removed, total_size / 1024**3,
    )
    return removed


def run_scheduled_cleanup() -> dict[str, int]:
    days = settings.cache_retention_days
    return {
        "videos": cleanup_dir(settings.video_cache_dir, days),
        "audios": cleanup_dir(settings.audio_cache_dir, days),
        "audio_by_size": cleanup_audio_by_size(),
        "exports": cleanup_dir(settings.export_dir, days),
    }
