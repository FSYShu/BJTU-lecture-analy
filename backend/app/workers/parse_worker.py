"""BackgroundTasks 入口：执行整条流水线，单任务独立 try/except 失败隔离。

各耗时步骤（音频提取/ASR/LLM/课件）有独立的步骤级信号量，任务在步骤级别排队而非整体阻塞：
一个任务完成某步骤后立即释放该步骤的信号量，排队中的任务可以马上开始该步骤。
"""

from __future__ import annotations

import threading

from loguru import logger

from app.pipeline.orchestrator import run_pipeline, run_regeneration

_running = 0
_running_lock = threading.Lock()


def run(task_id: int, regenerate_target: str | None = None) -> None:
    logger.info("[worker] 解析任务 {} 进入流水线（步骤级排队）", task_id)
    # 排队期间被取消的任务不应再启动：直接跳过，避免取消后仍输出解析日志
    if _already_cancelled(task_id):
        logger.info("[worker] 解析任务 task_id={} 已取消，跳过执行", task_id)
        return
    _mark_started(task_id)
    try:
        if regenerate_target:
            run_regeneration(task_id, regenerate_target)
        else:
            run_pipeline(task_id)
    finally:
        _mark_finished(task_id)


def _already_cancelled(task_id: int) -> bool:
    from app.db.models import ParseTask
    from app.db.session import SessionLocal

    db = SessionLocal()
    try:
        task = db.get(ParseTask, task_id)
        return bool(task and task.status == "failed")
    finally:
        db.close()


def _mark_started(task_id: int) -> None:
    global _running
    with _running_lock:
        _running += 1
        logger.info("[worker] 开始执行解析任务 task_id={}（当前并发 {}）", task_id, _running)


def _mark_finished(task_id: int) -> None:
    global _running
    with _running_lock:
        _running = max(0, _running - 1)
        logger.info("[worker] 解析任务 task_id={} 结束（当前并发 {}）", task_id, _running)
