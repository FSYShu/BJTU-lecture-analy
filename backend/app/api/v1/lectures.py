"""按课次回放查询 AI 解析结果。每节回放对应独立的解析。"""

import io
import re
import tempfile
import uuid
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_lecture_access
from app.config import settings
from app.db.models import (
    Course,
    CoursewarePage,
    Keypoint,
    Lecture,
    Mindmap,
    Summary,
    Transcript,
    User,
)
from app.db.session import get_db
from app.schemas.keypoint import KeypointOut
from app.schemas.mindmap import MindmapOut
from app.schemas.overview import LectureOverview, TranscriptMeta
from app.schemas.summary import SummaryOut
from app.schemas.task import TaskOut
from app.schemas.transcript import TranscriptOut
from app.services import task_service
from app.services.courseware_export_service import (
    COURSEWARE_MIME_MAP,
    export_courseware_to_pdf,
    export_courseware_to_pptx,
)
from app.services.subtitle_export_service import FORMAT_MAP, MIME_MAP

router = APIRouter()


def _resolve_pptx_url(file_path: Path, filename: str, origin: str | None, request: Request) -> str:
    """构建 PPTX 的公网 HTTPS URL。Office Online Viewer 强制要求 HTTPS。"""
    base_url = (origin or str(request.base_url)).rstrip("/")
    local_url = f"{base_url}/storage/previews/{filename}"

    # 已是 HTTPS，直接用本地 URL
    if local_url.startswith("https://"):
        return local_url

    # 回退到本地 URL（Office Online Viewer 可能无法访问）
    return local_url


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
    stmt = (
        select(Transcript)
        .where(Transcript.task_id == latest_task_id)
        .order_by(Transcript.start_sec)
    )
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

    stmt = (
        select(Transcript)
        .where(Transcript.task_id == latest_task_id)
        .order_by(Transcript.start_sec)
    )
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
    safe_prefix = re.sub(r'[\\/:*?"<>|]', "_", filename_prefix).replace(" ", "_")
    filename = f"{safe_prefix}.{format}"
    ascii_fallback = re.sub(r"[^\x20-\x7e]", "", safe_prefix) or f"subtitle_{lecture_id}"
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
    safe_prefix = re.sub(r'[\\/:*?"<>|]', "_", filename_prefix).replace(" ", "_")
    filename = f"{safe_prefix}_课件.{format}"
    ascii_fallback = re.sub(r"[^\x20-\x7e]", "", safe_prefix) or f"courseware_{lecture_id}"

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
        cd = (
            f'attachment; filename="{ascii_fallback}_slides.{format}"'
            f"; filename*=UTF-8''{quote(filename)}"
        )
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


@router.get("/{lecture_id}/preview_courseware")
def preview_courseware(
    lecture_id: int,
    request: Request,
    format: str = "pdf",
    ids: str | None = None,
    origin: str | None = None,
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
) -> Response:
    """在线预览课件：返回 HTML 页面，浏览器内嵌渲染，避免 IDM 拦截。

    PDF: 用 <iframe> 指向同源的内嵌端点（非 .pdf 文件路径，IDM 不识别）。
    PPTX: 用 Office Online Viewer 预览，origin 参数用于构建公网可访问的 URL。
    """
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

    # 文件名：课程名_日期_课件.格式（与导出端点一致）
    course = db.get(Course, _lecture.course_id)
    course_title = course.title if course else "课程"
    date_str = _lecture.teach_time_str or ""
    filename_prefix = f"{course_title}_{date_str}" if date_str else course_title
    safe_prefix = re.sub(r'[\\/:*?"<>|]', "_", filename_prefix).replace(" ", "_")

    preview_dir = Path(settings.storage_root) / "previews"
    preview_dir.mkdir(parents=True, exist_ok=True)

    # 清理该 lecture 的旧预览文件
    for old_file in preview_dir.glob(f"{lecture_id}_*"):
        old_file.unlink(missing_ok=True)

    unique_id = uuid.uuid4().hex[:8]

    if format == "pdf":
        # 生成 PDF 文件，302 重定向到 HTTPS URL
        filename = f"{lecture_id}_{safe_prefix}_课件_{unique_id}.pdf"
        file_path = preview_dir / filename
        export_courseware_to_pdf(image_paths, file_path)
        base_url = (origin or str(request.base_url)).rstrip("/")
        absolute_url = f"{base_url}/storage/previews/{filename}"
        from fastapi.responses import RedirectResponse

        return RedirectResponse(url=absolute_url, status_code=302)
    else:
        # PPTX: 生成文件，302 重定向到 Office Online Viewer
        filename = f"{lecture_id}_{safe_prefix}_课件_{unique_id}.pptx"
        file_path = preview_dir / filename
        output = io.BytesIO()
        export_courseware_to_pptx(image_paths, output)
        output.seek(0)
        file_path.write_bytes(output.getvalue())

        absolute_url = _resolve_pptx_url(file_path, filename, origin, request)
        embed_url = (
            f"https://view.officeapps.live.com/op/view.aspx?src={quote(absolute_url, safe='/:?=&')}"
        )

        from fastapi.responses import RedirectResponse

        return RedirectResponse(url=embed_url, status_code=302)


@router.get("/{lecture_id}/preview_embed/{file_id}")
def preview_embed(
    lecture_id: int,
    file_id: str,
) -> Response:
    """PDF 预览内嵌端点：返回 PDF 内容，URL 不含 .pdf 扩展名，避免 IDM 拦截。

    不做认证：file_id 是 UUID，只有通过 preview_courseware 认证后才能获得。
    """
    preview_dir = Path(settings.storage_root) / "previews"
    # 通过 file_id (uuid) 匹配该 lecture 的预览文件
    matches = list(preview_dir.glob(f"{lecture_id}_*_{file_id}.pdf"))
    if not matches:
        raise HTTPException(404, "预览文件不存在或已过期")
    body = matches[0].read_bytes()
    return Response(
        content=body,
        media_type="application/pdf",
        # 不设 Content-Disposition，避免 IDM 识别为下载
    )


@router.get("/{lecture_id}/keypoints", response_model=list[KeypointOut])
def list_keypoints(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[Keypoint]:
    stmt = (
        select(Keypoint)
        .where(Keypoint.lecture_id == lecture_id, Keypoint.user_id == user.user_id)
        .order_by(Keypoint.timestamp_sec)
    )
    return list(db.execute(stmt).scalars())


@router.get("/{lecture_id}/summary", response_model=SummaryOut)
def get_summary(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Summary:
    stmt = (
        select(Summary)
        .where(Summary.lecture_id == lecture_id, Summary.user_id == user.user_id)
        .order_by(Summary.generated_at.desc())
    )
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
    stmt = (
        select(Mindmap)
        .where(Mindmap.lecture_id == lecture_id, Mindmap.user_id == user.user_id)
        .order_by(Mindmap.generated_at.desc())
    )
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

    summary = (
        db.execute(
            select(Summary)
            .where(Summary.lecture_id == lecture_id, Summary.user_id == user.user_id)
            .order_by(Summary.generated_at.desc())
        )
        .scalars()
        .first()
    )
    mindmap = (
        db.execute(
            select(Mindmap)
            .where(Mindmap.lecture_id == lecture_id, Mindmap.user_id == user.user_id)
            .order_by(Mindmap.generated_at.desc())
        )
        .scalars()
        .first()
    )

    latest_task_id = _latest_transcript_task_id(db, lecture_id)
    if latest_task_id:
        total = (
            db.scalar(
                select(func.count())
                .select_from(Transcript)
                .where(Transcript.task_id == latest_task_id)
            )
            or 0
        )
        first = (
            db.execute(
                select(Transcript)
                .where(Transcript.task_id == latest_task_id)
                .order_by(Transcript.start_sec)
                .limit(1)
            )
            .scalars()
            .first()
        )
        last = (
            db.execute(
                select(Transcript)
                .where(Transcript.task_id == latest_task_id)
                .order_by(Transcript.start_sec.desc())
                .limit(1)
            )
            .scalars()
            .first()
        )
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
        raise HTTPException(
            422, f"无效的 target：{target}，允许值：transcript/keypoints/summary/mindmap/courseware"
        )

    # 防止并发：同一 lecture 下已有同组活跃任务时不允许重新生成。
    # 课件重试（courseware）与 LLM/字幕重试可以并发，同组内互斥。
    active = task_service.find_active_task(db, lecture_id=lecture_id, user_id=user.user_id)
    if active:
        active_target = active.regenerate_target
        # 完整解析任务（regenerate_target 为 None）与所有重试互斥
        if active_target is None:
            raise HTTPException(
                409, f"该课次已有进行中的任务（状态 {active.status}），请等待完成后再重新生成"
            )
        # 同组互斥：courseware 为一组，其余为另一组
        same_group = (target == "courseware") == (active_target == "courseware")
        if same_group:
            raise HTTPException(
                409, f"该课次已有同类型的重试任务（{active_target}），请等待完成后再重新生成"
            )

    task = task_service.create_task(
        db, _lecture.course_id, user.user_id, lecture_id=lecture_id, regenerate_target=target
    )

    import threading

    from app.workers.parse_worker import run as parse_worker_run

    threading.Thread(
        target=parse_worker_run,
        args=(task.id,),
        kwargs={"regenerate_target": target},
        daemon=True,
    ).start()
    return task
