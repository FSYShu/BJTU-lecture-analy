"""FastAPI 应用入口。挂载路由、CORS、异常处理、日志初始化。"""

import mimetypes
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from loguru import logger

from app.api.v1.router import api_router
from app.config import settings
from app.core.exceptions import register_exception_handlers
from app.core.logging import setup_logging
from app.core.rate_limit import RateLimit401Middleware


def _cleanup_incomplete_audio(db, task: "ParseTask") -> None:  # noqa: F821
    """清理 extracting_audio 中断后可能残留的不完整音频文件。

    ffmpeg 被 kill 时可能留下部分写入的 .flac/.opus 文件，
    _validate_audio 只检查 ffprobe 能否读时长，部分文件可能通过校验。
    删除这些文件并清除 audio_cache_path，强制 pipeline 重新提取。
    """
    from app.db.models import Lecture

    cache_dir = Path(settings.audio_cache_dir)

    # 确定 audio_id：与 pipeline 中一致，优先用 lecture.platform_replay_id
    audio_id = str(task.id)
    if task.lecture_id:
        lecture = db.get(Lecture, task.lecture_id)
        if lecture and lecture.platform_replay_id:
            audio_id = lecture.platform_replay_id

    for ext in (".opus", ".flac"):
        candidate = cache_dir / f"{audio_id}{ext}"
        if candidate.exists():
            candidate.unlink(missing_ok=True)
            logger.info("[app] 清理不完整音频缓存：{}", candidate)

    task.audio_cache_path = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    logger.info("[app] 启动 {} (env={})", settings.app_name, settings.app_env)

    from app.db.init_db import init_db
    from app.db.models import ParseTask
    from app.db.session import SessionLocal

    init_db()

    # 清理预览缓存目录（每次重启后失效）
    preview_dir = Path(settings.storage_root) / "previews"
    if preview_dir.exists():
        for f in preview_dir.iterdir():
            f.unlink(missing_ok=True)
        logger.info("[app] 清理预览缓存目录")
        
    # 启动时检查音频目录大小，超过 10GB 则清理最旧文件
    from app.core.cleanup import cleanup_audio_by_size

    removed = cleanup_audio_by_size()
    if removed:
        logger.info("[app] 启动清理：删除 {} 个旧音频文件", removed)


    # 单测用 TestClient 也会触发 lifespan。若不跳过，跑一次测试就会把真实库里
    # 正在正常解析的任务误判成“后端重启，任务被中断”。
    if "pytest" in sys.modules:
        logger.info("[app] 测试进程启动，跳过未完成任务恢复")
    else:
        from app.services.task_service import ACTIVE_TASK_STATUSES

        db = SessionLocal()
        try:
            # 所有活跃任务（queued + 正在执行中的）统一恢复：
            # pipeline 的 _load_existing_results 会自动跳过已落库的步骤，
            # 从断点继续而非从头重来。
            # 正在执行中的任务排在 queued 前面，保证恢复顺序与重启前一致：
            # 先恢复此前已在执行的任务，再恢复排队中的任务。
            from sqlalchemy import case

            active = (
                db.query(ParseTask)
                .filter(ParseTask.status.in_(ACTIVE_TASK_STATUSES))
                .order_by(
                    case((ParseTask.status == "queued", 1), else_=0),
                    ParseTask.id.asc(),
                )
                .all()
            )
            if active:
                import threading

                from app.workers.parse_worker import run as worker_run

                for t in active:
                    prev_status = t.status
                    regenerate = t.current_step if t.current_step == "regenerate" else None

                    # extracting_audio 中断后 ffmpeg 可能留下不完整的音频文件，
                    # _validate_audio 只检查 ffprobe 能否读时长，部分写入的文件可能通过校验。
                    # 清除缓存路径和残留文件，强制 pipeline 重新提取音频。
                    if prev_status == "extracting_audio":
                        _cleanup_incomplete_audio(db, t)

                    # 重置为 queued，保留 audio_cache_path 等中间状态供 pipeline 复用
                    t.status = "queued"
                    t.progress = 0
                    t.current_step = "queued"
                    t.error_code = None
                    t.error_message = None
                    threading.Thread(
                        target=worker_run,
                        args=(t.id,),
                        kwargs={"regenerate_target": regenerate} if regenerate else {},
                        daemon=True,
                        name=f"recover-task-{t.id}",
                    ).start()
                db.commit()
                logger.info("[app] 恢复 {} 个未完成任务到流水线（断点续传）", len(active))
            else:
                logger.info("[app] 无未完成任务需要恢复")
        finally:
            db.close()

    # 启动扫码会话定时清理后台任务（每 60 秒清理过期会话）
    import asyncio

    from app.integrations.platform import qrcode_cleanup_expired

    async def _qrcode_cleanup_loop():
        while True:
            await asyncio.sleep(60)
            try:
                await qrcode_cleanup_expired()
            except Exception:
                logger.warning("[app] 扫码会话清理任务异常", exc_info=True)

    qrcode_cleanup_task = asyncio.create_task(_qrcode_cleanup_loop())

    yield

    # 停止定时清理任务
    qrcode_cleanup_task.cancel()
    try:
        await qrcode_cleanup_task
    except asyncio.CancelledError:
        pass

    # 清理所有活跃的扫码会话，释放 Playwright 资源
    from app.integrations.platform import qrcode_cleanup_all

    await qrcode_cleanup_all()

    from app.integrations import http_pool

    http_pool.close()

    # 释放数据库连接池中的所有连接
    from app.db.session import engine

    engine.dispose()
    logger.info("[app] 关闭 {}", settings.app_name)


app = FastAPI(
    title="交大课录智析 API",
    description="北京交通大学课程回放AI解析平台",
    version="0.1.0",
    docs_url="/docs" if not settings.is_prod else None,
    redoc_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "X-Filename"],
)
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(RateLimit401Middleware)


register_exception_handlers(app)

app.include_router(api_router, prefix="/api/v1")

# 注册 Office 文件 MIME 类型，确保 StaticFiles 返回正确的 Content-Type
mimetypes.add_type(
    "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"
)
mimetypes.add_type(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"
)
mimetypes.add_type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx")

_storage_dir = Path(__file__).parent.parent / "storage"
_storage_dir.mkdir(parents=True, exist_ok=True)
app.mount("/storage", StaticFiles(directory=str(_storage_dir)), name="storage")
