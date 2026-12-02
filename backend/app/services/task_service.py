"""任务服务。P0-02/08，失败重试。"""
from loguru import logger
from sqlalchemy.orm import Session

from app.db.models import Course, Keypoint, Mindmap, ParseTask, Summary, Transcript
from app.db.models.task import TASK_STATUSES


ACTIVE_TASK_STATUSES = (
    "queued",
    "downloading",
    "extracting_audio",
    "asr_running",
    "llm_running",
    "persisting",
)


def ensure_parse_ready(course: Course) -> None:
    """建任务前的配置前置校验（docs/10 A4-2）。

    缺凭证时立刻返回可读错误，而不是等流水线跑到 ASR/LLM 步骤才失败——
    那时任务已创建、视频可能已下载，浪费磁盘与时间。
    """
    from app.config import settings
    from app.core.exceptions import AppError

    missing: list[str] = []
    if not settings.siliconflow_api_key:
        missing.append("SILICONFLOW_API_KEY（ASR 与 LLM 共用）")
    if course.source == "platform":
        if not settings.platform_base_url:
            missing.append("PLATFORM_BASE_URL")

    if missing:
        raise AppError("AI_CREDENTIALS_MISSING", "解析任务缺少必要配置：" + "、".join(missing), 400)

    if not (course.video_url or "").strip():
        raise AppError("VIDEO_URL_MISSING", "课程缺少视频地址，无法开始解析", 400)


def create_task(db: Session, course_id: int, user_id: int, lecture_id: int | None = None) -> ParseTask:
    cleanup_failed_tasks(db, lecture_id=lecture_id, course_id=course_id)
    task = ParseTask(course_id=course_id, lecture_id=lecture_id, initiated_by=user_id, status="queued")
    db.add(task)
    db.commit()
    db.refresh(task)
    return task


def cleanup_failed_tasks(
    db: Session,
    lecture_id: int | None = None,
    course_id: int | None = None,
) -> int:
    """删除同一 lecture/course 下 failed 状态的任务记录，避免历史失败任务干扰去重判断。"""
    query = db.query(ParseTask).filter(ParseTask.status == "failed")
    if lecture_id is not None:
        query = query.filter(ParseTask.lecture_id == lecture_id)
    elif course_id is not None:
        query = query.filter(ParseTask.course_id == course_id)
    rows = query.all()
    for row in rows:
        db.delete(row)
    if rows:
        db.commit()
        logger.info("[task] 清理 {} 条 failed 任务记录（lecture_id={}, course_id={})",
                    len(rows), lecture_id, course_id)
    return len(rows)


def find_active_task(
    db: Session,
    lecture_id: int | None = None,
    course_id: int | None = None,
    user_id: str | None = None,
) -> ParseTask | None:
    """查找同一 lecture/course 下正在排队或解析中的任务。

    多用户访问同一课程时，每个用户有独立的解析任务，互不影响。
    ASR 结果（transcript）可复用，但 LLM 解析结果按 user_id 隔离。
    """
    query = db.query(ParseTask).filter(ParseTask.status.in_(ACTIVE_TASK_STATUSES))
    if lecture_id is not None:
        query = query.filter(ParseTask.lecture_id == lecture_id)
    elif course_id is not None:
        query = query.filter(ParseTask.course_id == course_id)
    if user_id is not None:
        query = query.filter(ParseTask.initiated_by == user_id)
    return query.order_by(ParseTask.id.desc()).first()


def retry_task(db: Session, failed_task_id: int, user_id: int) -> ParseTask:
    """失败任务重试：新建任务并指向父任务，同时带上已下载的视频/音频缓存。

    缓存路径带到新任务后，``orchestrator`` 会跳过 Step 2/3，
    并复用父任务已落库的解析结果，避免重复消耗 ASR/LLM 额度（docs/05:115）。
    """
    original = db.get(ParseTask, failed_task_id)
    if not original or original.status != "failed":
        from app.core.exceptions import AppError
        raise AppError("TASK_NOT_RETRYABLE", "仅失败任务可重试", 422)
    new_task = ParseTask(
        course_id=original.course_id,
        lecture_id=original.lecture_id,
        initiated_by=user_id,
        status="queued",
        retry_count=original.retry_count + 1,
        parent_task_id=original.id,
        video_cache_path=original.video_cache_path,
        audio_cache_path=original.audio_cache_path,
    )
    db.add(new_task)
    db.commit()
    db.refresh(new_task)
    return new_task


def get_latest_task_by_course(db: Session, course_id: int) -> ParseTask | None:
    """按课程查最新一条解析任务（用于详情页展示进度）。"""
    return (
        db.query(ParseTask)
        .filter(ParseTask.course_id == course_id)
        .order_by(ParseTask.id.desc())
        .first()
    )


def get_latest_task_by_lecture(db: Session, lecture_id: int) -> ParseTask | None:
    """按课次回放查最新一条解析任务。"""
    return (
        db.query(ParseTask)
        .filter(ParseTask.lecture_id == lecture_id)
        .order_by(ParseTask.id.desc())
        .first()
    )


def find_reusable_task(db: Session, lecture_id: int, user_id: str | None = None) -> ParseTask | None:
    """查找可复用的已成功解析任务。

    同一 lecture 若已有 succeeded 任务且结果完整（转写+重点+总结+导图），
    直接返回该任务，避免重复解析。ASR 结果（transcript）可跨用户复用，
    但 LLM 解析结果（keypoints/summary/mindmap）按 user_id 隔离。
    """
    query = (
        db.query(ParseTask)
        .filter(ParseTask.lecture_id == lecture_id, ParseTask.status == "succeeded")
    )
    if user_id is not None:
        query = query.filter(ParseTask.initiated_by == user_id)
    succeeded = query.order_by(ParseTask.id.desc()).first()
    if not succeeded:
        return None
    has_transcripts = db.query(Transcript).filter(Transcript.lecture_id == lecture_id).first() is not None
    has_keypoints = db.query(Keypoint).filter(
        Keypoint.lecture_id == lecture_id, Keypoint.user_id == user_id
    ).first() is not None
    has_summary = db.query(Summary).filter(
        Summary.lecture_id == lecture_id, Summary.user_id == user_id
    ).first() is not None
    has_mindmap = db.query(Mindmap).filter(
        Mindmap.lecture_id == lecture_id, Mindmap.user_id == user_id
    ).first() is not None
    if has_transcripts and has_keypoints and has_summary and has_mindmap:
        logger.info("[task] lecture_id={} user_id={} 已有完整解析结果，复用任务 {}", lecture_id, user_id, succeeded.id)
        return succeeded
    return None


def update_status(db: Session, task_id: int, status: str, progress: int | None = None, current_step: str | None = None) -> None:
    """更新任务状态机。

    状态取值必须落在 ``TASK_STATUSES``（docs/04:76）；非法值只告警、不落库，
    避免状态机出现文档之外的值导致前端无法匹配进度展示。
    """
    if status not in TASK_STATUSES:
        logger.warning("[task={}] 非法任务状态被忽略：{}（允许值：{}）",
                       task_id, status, "/".join(TASK_STATUSES))
        return

    task = db.get(ParseTask, task_id)
    if not task:
        return
    # 取消接口在独立 Session 提交，强制刷新避免读到本 Session 缓存的旧状态
    db.refresh(task)
    # 终态不可回退：用户取消（failed+CANCELLED）后，流水线尚未感知的进度回调
    # 不能把状态改回 running，否则取消标记被抹掉、任务会继续解析。
    if task.status in ("succeeded", "failed") and status != task.status:
        logger.info("[task={}] 任务已处于终态 {}，忽略状态更新 {}", task_id, task.status, status)
        return
    task.status = status
    if progress is not None:
        task.progress = max(0, min(100, int(progress)))
    if current_step:
        task.current_step = current_step
    if status != "failed":
        task.error_code = None
        task.error_message = None
    db.commit()


def mark_failed(db: Session, task_id: int, error_code: str, error_message: str) -> None:
    from datetime import datetime, timezone
    task = db.get(ParseTask, task_id)
    if not task:
        return
    task.status = "failed"
    task.error_code = error_code
    task.error_message = error_message
    task.finished_at = datetime.now(timezone.utc)
    db.commit()
