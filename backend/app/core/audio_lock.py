"""音频文件锁：防止任务执行过程中缓存音频被清理函数误删。

任务在音频提取/复用后 acquire，在任务结束（成功/失败/取消）时 release。
清理函数删除前调用 is_locked 检查，跳过正在使用的文件。
"""

import threading
from pathlib import Path

from loguru import logger

_lock = threading.Lock()
_locked_files: set[str] = set()


def acquire(audio_path: str) -> None:
    """标记音频文件为正在使用，防止被清理删除。"""
    if not audio_path:
        return
    normalized = str(Path(audio_path).resolve())
    with _lock:
        _locked_files.add(normalized)
    logger.debug("[audio_lock] 加锁: {}", normalized)


def release(audio_path: str) -> None:
    """释放音频文件锁，允许清理删除。"""
    if not audio_path:
        return
    normalized = str(Path(audio_path).resolve())
    with _lock:
        _locked_files.discard(normalized)
    logger.debug("[audio_lock] 解锁: {}", normalized)


def is_locked(audio_path: str) -> bool:
    """检查音频文件是否被锁定（正在被任务使用）。"""
    if not audio_path:
        return False
    normalized = str(Path(audio_path).resolve())
    with _lock:
        return normalized in _locked_files