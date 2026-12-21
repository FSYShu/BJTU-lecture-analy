"""日志配置。每次启动新建带时间戳的日志文件，自动清理超过 7 天的旧日志。
日志文件达到 10 MB 时自动轮转：旧文件保持原名，创建新时间戳文件继续写入。"""

import sys
import time
from pathlib import Path

from loguru import logger

from app.config import settings

_LOG_RETENTION_DAYS = 7
_LOG_ROTATION_BYTES = 10 * 1024 * 1024  # 10 MB


class _TimestampRotatingSink:
    """自定义日志 sink：达到大小阈值时创建新时间戳文件，旧文件保持原名。"""

    def __init__(self, log_dir: Path, max_bytes: int, retention_days: int):
        self._log_dir = log_dir
        self._max_bytes = max_bytes
        self._retention_seconds = retention_days * 86400
        self._file = None
        self._path = None
        self._size = 0
        self._open()
        self._cleanup_old_logs()

    def _open(self) -> None:
        if self._file:
            self._file.close()
        self._path = self._log_dir / f"app_{time.strftime('%Y%m%d_%H%M%S')}.log"
        self._file = open(self._path, 'a', encoding='utf-8')
        self._size = self._path.stat().st_size

    def _cleanup_old_logs(self) -> None:
        """删除超过保留期的日志文件。"""
        cutoff = time.time() - self._retention_seconds
        for f in self._log_dir.glob("app_*.log"):
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
            except OSError:
                pass

    def write(self, message: str) -> None:
        if self._size >= self._max_bytes:
            self._open()
            self._cleanup_old_logs()
        self._file.write(message)
        self._size += len(message.encode('utf-8'))

    def flush(self) -> None:
        if self._file:
            self._file.flush()

    def close(self) -> None:
        if self._file:
            self._file.close()
            self._file = None


def setup_logging() -> None:
    logger.remove()
    logger.add(sys.stdout, level=settings.app_log_level)

    # 测试环境下不创建日志文件，避免每次跑测试都生成新文件
    if "pytest" in sys.modules:
        return

    log_dir = Path(settings.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)

    sink = _TimestampRotatingSink(
        log_dir=log_dir,
        max_bytes=_LOG_ROTATION_BYTES,
        retention_days=_LOG_RETENTION_DAYS,
    )
    logger.add(sink, level=settings.app_log_level, enqueue=True)
