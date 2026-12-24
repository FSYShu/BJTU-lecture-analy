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

    # 单测用 TestClient 也会触发 lifespan。若不跳过，跑一次测试就会把真实库里
    # 正在正常解析的任务误判成“后端重启，任务被中断”。
    if "pytest" in sys.modules:
        logger.info("[app] 测试进程启动，跳过未完成任务清理")
    else:
        from app.services.task_service import ACTIVE_TASK_STATUSES

        db = SessionLocal()
        try:
            stale = db.query(ParseTask).filter(ParseTask.status.in_(ACTIVE_TASK_STATUSES)).all()
            for t in stale:
                t.status = "failed"
                t.error_code = "INTERRUPTED"
                t.error_message = "后端重启，任务被中断"
            if stale:
                db.commit()
            logger.info("[app] 清理 {} 个未完成的解析任务", len(stale))

            # 恢复 queued 状态的任务到内存队列（持久化队列恢复）
            queued = db.query(ParseTask).filter(ParseTask.status == "queued").all()
            if queued:
                import threading

                from app.workers.parse_worker import run as worker_run

                for t in queued:
                    regenerate = t.current_step if t.current_step == "regenerate" else None
                    threading.Thread(
                        target=worker_run,
                        args=(t.id,),
                        kwargs={"regenerate_target": regenerate} if regenerate else {},
                        daemon=True,
                        name=f"recover-task-{t.id}",
                    ).start()
                logger.info("[app] 恢复 {} 个排队任务到内存队列", len(queued))
        finally:
            db.close()

    yield
    # 关闭复用的硅基流动 HTTP 连接池（LLM / ASR 共享），避免进程退出时留下未释放连接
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
