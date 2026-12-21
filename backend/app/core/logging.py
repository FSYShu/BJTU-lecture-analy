"""日志配置。每次启动新建带时间戳的日志文件，自动清理超过 7 天的旧日志。"""

import sys
import time
from pathlib import Path

from loguru import logger

from app.config import settings

_LOG_RETENTION_DAYS = 7


def _cleanup_old_logs(log_dir: Path) -> None:
    """删除超过 7 天的日志文件。"""
    cutoff = time.time() - _LOG_RETENTION_DAYS * 86400
    for f in log_dir.glob("app_*.log"):
        try:
            if f.stat().st_mtime < cutoff:
                f.unlink()
        except OSError:
            pass


def setup_logging() -> None:
    log_dir = Path(settings.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)

    _cleanup_old_logs(log_dir)

    logger.remove()
    logger.add(sys.stdout, level=settings.app_log_level)

    log_file = log_dir / f"app_{time.strftime('%Y%m%d_%H%M%S')}.log"
    logger.add(
        log_file,
        level=settings.app_log_level,
        rotation="10 MB",
        retention=f"{_LOG_RETENTION_DAYS} days",
        encoding="utf-8",
        enqueue=True,
    )
