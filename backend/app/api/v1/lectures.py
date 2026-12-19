"""按课次回放查询 AI 解析结果。每节回放对应独立的解析。"""
import io
import re
import tempfile
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_lecture_access
from app.db.models import Course, CoursewarePage, Keypoint, Lecture, Mindmap, ParseTask, Summary, Transcript, User
from app.db.session import get_db
from app.schemas.keypoint import KeypointOut
from app.schemas.mindmap import MindmapOut
from app.schemas.overview import LectureOverview, TranscriptMeta
from app.schemas.summary import SummaryOut
from app.schemas.task import TaskOut
from app.schemas.transcript import TranscriptOut
from app.services import task_service
from app.services.subtitle_export_service import FORMAT_MAP, MIME_MAP
from app.services.courseware_export_service import (
    COURSEWARE_MIME_MAP,
    export_courseware_to_pdf,
    export_courseware_to_pptx,
)

router = APIRouter()


def _latest_transcript_task_id(db: Session, lecture_id: int) -> int | None:
    """该回放下有字幕的最新 task_id，用于只取一份字幕避免多 task 累积重复。"""
    return db.scalar(
        select(Transcript.task_id)
        .where(Transcript.lecture_id == lecture_id)
        .order_by(Transcript.task_id.desc())
        .limit(1)
    )


@router.get("/{lecture_id}/transcripts", response_model=list[TranscriptOut])
def list_transcripts(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
) -> list[Transcript]:
    latest_task_id = _latest_transcript_task_id(db, lecture_id)
    if not latest_task_id:
        return []
    stmt = select(Transcript).where(Transcript.task_id == latest_task_id).order_by(Transcript.start_sec)
    return list(db.execute(stmt).scalars())


@router.get("/{lecture_id}/export_subtitle")
def export_subtitle(
    lecture_id: int,
    format: str = Query("srt", description="导出格式：srt / vtt / ass"),
    ids: str | None = None,
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
) -> Response:
    if format not in FORMAT_MAP:
        raise HTTPException(422, f"不支持的格式：{format}，允许值：srt / vtt / ass")

    latest_task_id = _latest_transcript_task_id(db, lecture_id)
    if not latest_task_id:
        raise HTTPException(404, "该课次暂无字幕")

    stmt = select(Transcript).where(Transcript.task_id == latest_task_id).order_by(Transcript.start_sec)
    transcripts = list(db.execute(stmt).scalars())

    if ids:
        selected_ids = {int(x) for x in ids.split(",") if x.strip().isdigit()}
        transcripts = [t for t in transcripts if t.id in selected_ids]

    content = FORMAT_MAP[format](transcripts)

    # 文件名：课程名_日期.格式
    course = db.get(Course, _lecture.course_id)
    course_title = course.title if course else "课程"
    date_str = _lecture.teach_time_str or ""
    filename_prefix = f"{course_title}_{date_str}" if date_str else course_title
    safe_prefix = re.sub(r'[\\/:*?"<>|]', '_', filename_prefix).replace(' ', '_')
    filename = f"{safe_prefix}.{format}"
    ascii_fallback = re.sub(r'[^\x20-\x7e]', '', safe_prefix) or f"subtitle_{lecture_id}"
    cd = f"attachment; filename=\"{ascii_fallback}.{format}\"; filename*=UTF-8''{quote(filename)}"


    return Response(
        content=content,
        media_type=MIME_MAP[format],
        headers={"Content-Disposition": cd},
    )


@router.get("/{lecture_id}/export_courseware")
def export_courseware(
    lecture_id: int,
    format: str = "pdf",
    ids: str | None = None,
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
) -> Response:
    if format not in COURSEWARE_MIME_MAP:
        raise HTTPException(422, f"不支持的格式：{format}，允许值：pptx / pdf")

    stmt = (
        select(CoursewarePage)
        .where(CoursewarePage.lecture_id == lecture_id)
        .order_by(CoursewarePage.page_no)
    )
    pages = list(db.execute(stmt).scalars())

    if not pages:
        raise HTTPException(404, "该课次暂无课件页")

    if ids:
        selected_ids = {int(x) for x in ids.split(",") if x.strip().isdigit()}
        pages = [p for p in pages if p.id in selected_ids]

    image_paths = [p.image_path for p in pages]

    # 文件名：课程名_日期.格式
    course = db.get(Course, _lecture.course_id)
    course_title = course.title if course else "课程"
    date_str = _lecture.teach_time_str or ""
    filename_prefix = f"{course_title}_{date_str}" if date_str else course_title
    safe_prefix = re.sub(r'[\\/:*?"<>|]', '_', filename_prefix).replace(' ', '_')
    filename = f"{safe_prefix}_课件.{format}"
    ascii_fallback = re.sub(r'[^\x20-\x7e]', '', safe_prefix) or f"courseware_{lecture_id}"

    if format == "pdf":
        # PDF: 不设 Content-Disposition（IDM 等下载管理器会拦截带该头的响应），
        # 改用自定义 X-Filename 头传递文件名。
        tmp_path = Path(tempfile.mktemp(suffix=".pdf"))
        export_courseware_to_pdf(image_paths, tmp_path)
        body_bytes = tmp_path.read_bytes()
        tmp_path.unlink(missing_ok=True)


        return Response(
            content=body_bytes,
            media_type="application/pdf",
            headers={"X-Filename": quote(filename)},
        )
    else:
        cd = f'attachment; filename="{ascii_fallback}_slides.{format}"; filename*=UTF-8\'\'{quote(filename)}'
        # PPTX: 用 BytesIO + Response
        output = io.BytesIO()
        export_courseware_to_pptx(image_paths, output)
        output.seek(0)
        body_bytes = output.getvalue()


        return Response(
            content=body_bytes,
            media_type=COURSEWARE_MIME_MAP[format],
            headers={"Content-Disposition": cd},
        )


@router.get("/{lecture_id}/keypoints", response_model=list[KeypointOut])
def list_keypoints(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[Keypoint]:
    stmt = select(Keypoint).where(
        Keypoint.lecture_id == lecture_id, Keypoint.user_id == user.user_id
    ).order_by(Keypoint.timestamp_sec)
    return list(db.execute(stmt).scalars())


@router.get("/{lecture_id}/summary", response_model=SummaryOut)
def get_summary(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Summary:
    stmt = select(Summary).where(
        Summary.lecture_id == lecture_id, Summary.user_id == user.user_id
    ).order_by(Summary.generated_at.desc())
    summary = db.execute(stmt).scalars().first()
    if not summary:
        raise HTTPException(404, "课程总结尚未生成")
    return summary


@router.get("/{lecture_id}/mindmap", response_model=MindmapOut)
def get_mindmap(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Mindmap:
    stmt = select(Mindmap).where(
        Mindmap.lecture_id == lecture_id, Mindmap.user_id == user.user_id
    ).order_by(Mindmap.generated_at.desc())
    mindmap = db.execute(stmt).scalars().first()
    if not mindmap:
        raise HTTPException(404, "思维导图尚未生成")
    return mindmap


@router.get("/{lecture_id}/overview", response_model=LectureOverview)
def get_overview(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LectureOverview:
    """一次返回首屏所需的全部解析结果（docs/11 流量优化 F4）。

    替代前端进入详情页时的 4 次往返（重点 / 总结 / 导图 / 最新任务）。
    未生成的部分返回 ``null`` 而不是 404：解析可能只完成了一半，
    首屏仍然要能把已生成的结果渲染出来。
    """
    keypoints = list(
        db.execute(
            select(Keypoint)
            .where(Keypoint.lecture_id == lecture_id, Keypoint.user_id == user.user_id)
            .order_by(Keypoint.timestamp_sec)
        ).scalars()
    )

    summary = db.execute(
        select(Summary)
        .where(Summary.lecture_id == lecture_id, Summary.user_id == user.user_id)
        .order_by(Summary.generated_at.desc())
    ).scalars().first()
    mindmap = db.execute(
        select(Mindmap)
        .where(Mindmap.lecture_id == lecture_id, Mindmap.user_id == user.user_id)
        .order_by(Mindmap.generated_at.desc())
    ).scalars().first()

    latest_task_id = _latest_transcript_task_id(db, lecture_id)
    if latest_task_id:
        total = db.scalar(
            select(func.count()).select_from(Transcript).where(Transcript.task_id == latest_task_id)
        ) or 0
        first = db.execute(
            select(Transcript).where(Transcript.task_id == latest_task_id)
            .order_by(Transcript.start_sec).limit(1)
        ).scalars().first()
        last = db.execute(
            select(Transcript).where(Transcript.task_id == latest_task_id)
            .order_by(Transcript.start_sec.desc()).limit(1)
        ).scalars().first()
    else:
        total = 0
        first = None
        last = None

    return LectureOverview(
        lecture_id=lecture_id,
        keypoints=keypoints,
        summary=summary,
        mindmap=mindmap,
        transcript_meta=TranscriptMeta(total=total, first=first, last=last),
        task=task_service.get_latest_task_by_lecture(db, lecture_id),
    )

@router.post("/{lecture_id}/regenerate", response_model=TaskOut, status_code=201)
def regenerate(
    lecture_id: int,
    bg: BackgroundTasks,
    target: str = Query(..., description="重新生成目标：transcript/keypoints/summary/mindmap"),
    user: User = Depends(get_current_user),
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
):
    """单独重新生成某一项（字幕/重点/总结/导图/课件页）。

    - target="transcript"：查找已有音频 → ASR → 保存字幕
    - target="keypoints"/"summary"/"mindmap"：加载已有字幕 → LLM → 保存结果
      若字幕不存在则先级联触发字幕重新生成
    - target="courseware"：从 vga_stream_url 重新抽帧提取课件页
    """
    if target not in ("transcript", "keypoints", "summary", "mindmap", "courseware"):
        raise HTTPException(422, f"无效的 target：{target}，允许值：transcript/keypoints/summary/mindmap/courseware")

    # 防止并发：同一 lecture 下已有活跃任务时不允许重新生成
    active = task_service.find_active_task(db, lecture_id=lecture_id, user_id=user.user_id)
    if active:
        raise HTTPException(409, f"该课次已有进行中的任务（状态 {active.status}），请等待完成后再重新生成")

    task = task_service.create_task(db, _lecture.course_id, user.user_id, lecture_id=lecture_id)

    import threading
    from app.workers.parse_worker import run as parse_worker_run
    threading.Thread(
        target=parse_worker_run, args=(task.id,), kwargs={"regenerate_target": target},
        daemon=True,
    ).start()
    return task