"""课程平台对接端点（SSO 统一身份认证登录）。P0。

SSO 登录是系统主入口（无需预先持有本系统 Token）：/sso-login 访问 mis 重定向
到 SSO 统一身份认证页，通过页面 doLogin() 完成 SM2 加密并提交表单（无验证码），
登录成功后按北交大学号 upsert 本系统用户并签发 JWT，前端据此进入系统。
课程同步由 /sync-courses 单独完成，登录时只做 SSO 认证 + 签发 JWT，快速返回。
"""
import json
import time
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, UploadFile
from loguru import logger
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.security import create_access_token
from app.db.models import Course, CourseAuthorization, Lecture, Transcript, User
from app.db.session import get_db
from app.integrations import platform
from app.schemas.platform import (
    ReplayOut,
    ReplayStreamOut,
    SsoLoginIn,
    SsoLoginOut,
    SyncCoursesOut,
)
from app.schemas.task import TaskOut
from app.schemas.user import UserOut
from app.services import course_service, task_service
from app.workers.parse_worker import run as parse_worker_run

router = APIRouter()


def _upsert_lecture(db: Session, course_id: int, replay_id: int, **fields) -> Lecture:
    """按 (course_id, platform_replay_id) 去重持久化回放，返回本地 Lecture。

    video_url 为 nullable=False，创建新 Lecture 时若未提供则用空字符串占位，
    后续 /stream 或 /parse 端点会获取真实地址并更新。
    """
    existing = (
        db.query(Lecture)
        .filter(Lecture.course_id == course_id, Lecture.platform_replay_id == str(replay_id))
        .first()
    )
    if existing:
        for k, v in fields.items():
            if v is not None:
                setattr(existing, k, v)
        db.commit()
        db.refresh(existing)
        return existing
    if "video_url" not in fields or fields.get("video_url") is None:
        fields["video_url"] = ""
    lecture = Lecture(course_id=course_id, platform_replay_id=str(replay_id), **fields)
    db.add(lecture)
    db.commit()
    db.refresh(lecture)
    return lecture


def _normalize_cookies(raw: list | dict) -> list[dict]:
    """将旧格式 cookie dict 规范化为完整 cookie 对象 list。"""
    if isinstance(raw, list):
        return raw
    return [
        {"name": k, "value": v, "domain": ".bjtu.edu.cn", "path": "/"}
        for k, v in raw.items()
    ]


# ---------- CAS 验证码两步流程入口（已弃用，保留代码；前端主入口已切换为 SSO /sso-login）----------
# @router.post("/captcha/init", response_model=CaptchaInitOut)
# async def captcha_init() -> CaptchaInitOut:
#     """打开 CAS 登录页并截图验证码，返回 base64 图片 + session_key。"""
#     image_b64, session_key = await platform.init_cas_captcha()
#     return CaptchaInitOut(captcha_image_base64=image_b64, session_key=session_key)
#
#
# @router.post("/captcha/submit", response_model=CaptchaSubmitOut)
# async def captcha_submit(
#     body: CaptchaSubmitIn, db: Session = Depends(get_db)
# ) -> CaptchaSubmitOut:
#     """填入账号密码与验证码完成 CAS 登录，返回 user_id + 本系统访问令牌。
#
#     仅完成 CAS 认证 + 持久化 cookies + 签发 JWT，不加载课程。
#     前端拿到 JWT 后进入主页，由 /sync-courses 异步加载课程。
#     """
#     cookies, platform_user_id = await platform.submit_cas_captcha(
#         body.session_key, body.username, body.password, body.captcha_code
#     )
#
#     username = str(platform_user_id)
#     user = db.query(User).filter(User.username == username).first()
#     if user is None:
#         user = User(
#             username=username,
#             hashed_password=hash_password(_secrets.token_urlsafe(32)),
#             role="teacher",
#             display_name=f"北交大 {platform_user_id}",
#             is_active=True,
#         )
#         db.add(user)
#         db.commit()
#         db.refresh(user)
#
#     user.platform_cookies = json.dumps(cookies, ensure_ascii=False)
#     user.cookies_updated_at = datetime.now()
#     db.commit()
#     db.refresh(user)
#
#     token = create_access_token(user.id, {"role": user.role})
#     return CaptchaSubmitOut(
#         user_id=platform_user_id,
#         access_token=token,
#         user=UserOut.model_validate(user),
#     )


@router.post("/sso-login", response_model=SsoLoginOut)
async def sso_login(
    body: SsoLoginIn, db: Session = Depends(get_db)
) -> SsoLoginOut:
    """SSO 统一身份认证登录（无验证码），返回 user_id + 本系统访问令牌。

    访问 mis.bjtu.edu.cn 重定向到 SSO 登录页，通过页面 doLogin() 完成
    SM2 加密并提交表单。登录成功后按北交大学号 upsert 本系统用户、
    持久化 cookies 并签发 JWT。课程同步由 /sync-courses 单独完成。
    """
    cookies = await platform.sso_login(body.username, body.password)

    uid = body.username
    user = db.get(User, uid)
    if user is None:
        user = User(
            user_id=uid,
            role="student",
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    user.platform_cookies = json.dumps(cookies, ensure_ascii=False)
    user.cookies_updated_at = datetime.now().replace(microsecond=0)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.user_id, {"role": user.role})
    return SsoLoginOut(
        user_id=uid,
        access_token=token,
        user=UserOut.model_validate(user),
    )


@router.post("/sync-courses", response_model=SyncCoursesOut)
async def sync_courses(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> SyncCoursesOut:
    """用已存的平台 cookies 重新打开浏览器，从 VE 课程平台同步课程到本地。

    前端进入主页后调用此端点异步加载课程，登录时不再等待课程同步。
    同步后更新 user.platform_cookies 以包含 VE session cookies。
    """
    if not user.platform_cookies:
        from app.core.exceptions import AppError

        raise AppError(code="NO_PLATFORM_COOKIES", message="未找到平台登录凭证，请重新登录", status_code=400)


    cookies = _normalize_cookies(json.loads(user.platform_cookies))
    courses, updated_cookies, ve_user_id = await platform.sync_courses_from_ve(cookies)

    user.platform_cookies = json.dumps(updated_cookies, ensure_ascii=False)
    user.cookies_updated_at = datetime.now().replace(microsecond=0)
    if ve_user_id:
        user.ve_user_id = ve_user_id
    db.commit()

    synced = 0

    now = datetime.now().replace(microsecond=0)
    for c in courses:
        course = course_service.import_from_platform(
            db,
            str(c["xkhId"]),
            {
                "title": c.get("courseName") or c.get("courseId") or str(c["cId"]),
                "course_num": c.get("courseId"),
                "fz_id": (c.get("xkhId") or "")[-2:],
                "platform_c_id": c.get("cId") or None,
                "teacher_name": c.get("teacher_name"),
            },
        )
        existing_auth = db.query(CourseAuthorization).filter(
            CourseAuthorization.course_id == course.id,
            CourseAuthorization.user_id == user.user_id,
        ).first()
        if not existing_auth:
            db.add(CourseAuthorization(
                course_id=course.id,
                user_id=user.user_id,
                granted_by=user.user_id,
                valid_from=now,
            ))
        for r in c.get("replays", []):
            _upsert_lecture(
                db, course.id, r["id"],
                video_url=r.get("video_url") or "",
                duration_sec=r.get("duration_sec"),
                teach_time_str=r.get("teachTimeStr"),
                class_room=r.get("classRoom"),
                course_between=r.get("courseBetween"),
            )
        synced += 1
    db.commit()
    logger.info("[api] 用户 {} 同步平台课程 {} 门到本地", user.user_id, synced)
    return SyncCoursesOut(synced=synced, total=len(courses))


@router.get("/courses/{course_key}/replays", response_model=list[ReplayOut])
async def get_course_replays(
    course_key: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ReplayOut]:
    """获取某门课程的录像课次列表（API 1）。

    前端进入课程详情页后调用此端点加载回放列表。
    """
    from app.core.exceptions import AppError

    course = course_service.find_course_by_key(db, course_key)
    if not course or not course.platform_c_id:
        raise AppError(code="NO_COURSE_ID", message="课程不存在或缺少平台 cId", status_code=400)

    accessible = course_service.get_accessible_course(db, user, course.id)
    if not accessible:
        raise AppError(code="FORBIDDEN", message="无权访问该课程", status_code=403)

    if not user.platform_cookies:
        raise AppError(code="NO_PLATFORM_COOKIES", message="未找到平台登录凭证，请重新登录", status_code=400)

    cookies = _normalize_cookies(json.loads(user.platform_cookies))
    replays = await platform.fetch_replays(cookies, course.platform_c_id)
    out: list[ReplayOut] = []
    for r in replays:
        rid = r.get("id", 0)
        lecture = _upsert_lecture(
            db, course.id, rid,
            teach_time_str=r.get("teachTimeStr"),
            class_room=r.get("classRoom"),
            course_between=r.get("courseBetween"),
        )
        latest_task = task_service.get_latest_task_by_lecture(db, lecture.id) if lecture.id else None
        has_result = bool(db.query(Transcript).filter(Transcript.lecture_id == lecture.id).first()) if lecture.id else False
        out.append(ReplayOut(
            id=rid,
            lecture_id=lecture.id,
            video_id=r.get("videoId"),
            class_room=r.get("classRoom"),
            course_name=r.get("courseName"),
            teacher_name=r.get("teacherName"),
            teach_time_str=r.get("teachTimeStr"),
            class_begin_time=r.get("classBeginTime"),
            class_end_time=r.get("classEndTime"),
            course_between=r.get("courseBetween"),
            uuid=r.get("uuid"),
            latest_task_status=latest_task.status if latest_task else None,
            has_result=has_result,
        ))
    return out

@router.post("/courses/{course_key}/replays/{replay_id}/stream", response_model=ReplayStreamOut)
async def get_replay_stream(
    course_key: str,
    replay_id: int,
    force: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReplayStreamOut:
    """获取指定课次的视频流 URL，供播放器即时播放，不启动解析。

    前端点击回放列表某一项时调用。若该回放的 video_url 已落库且未强制刷新，
    直接复用，跳过 Playwright 浏览器调用。
    """
    from app.core.exceptions import AppError

    course = course_service.find_course_by_key(db, course_key)
    if not course:
        raise AppError(code="NOT_FOUND", message="课程不存在", status_code=404)

    lecture = _upsert_lecture(db, course.id, replay_id)
    if not force and lecture.video_url:
        logger.info("[api] get_replay_stream: lecture video_url 已存在，跳过浏览器调用：{}...", lecture.video_url[:80])

        return ReplayStreamOut(video_url=lecture.video_url)

    if not user.platform_cookies:
        raise AppError(code="NO_PLATFORM_COOKIES", message="未找到平台登录凭证，请重新登录", status_code=400)

    cookies = _normalize_cookies(json.loads(user.platform_cookies))

    logger.info("[api] get_replay_stream: course_id={}, replay_id={}, ve_user_id={}, platform_c_id={}", course.id, replay_id, user.ve_user_id, course.platform_c_id)
    stream_map, extracted_uid = await platform.get_stream_map_via_browser(
        cookies, replay_id, user.ve_user_id, course.platform_c_id
    )
    video_url = stream_map.get("teaStreamHlsUrl") or stream_map.get("stuStreamHlsUrl") or ""
    if not video_url:
        raise AppError(code="NO_VIDEO_STREAM", message="未能获取视频流地址", status_code=400)

    lecture.video_url = video_url

    if extracted_uid and not user.ve_user_id:
        user.ve_user_id = extracted_uid
        logger.info("[api] get_replay_stream: 保存提取到的 ve_user_id={}", extracted_uid)
    db.commit()

    logger.info("[api] get_replay_stream: video_url={}...", video_url[:80])
    return ReplayStreamOut(video_url=video_url)


@router.post("/courses/{course_key}/replays/{replay_id}/parse", response_model=TaskOut, status_code=201)
async def parse_replay(
    course_key: str,
    replay_id: int,
    bg: BackgroundTasks,
    force: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """获取指定课次的视频流 URL 并开始解析。

    若 lecture.video_url 已存在（用户先点击回放项调用了 /stream），
    直接复用，跳过浏览器调用以节省时间。
    """
    from app.core.exceptions import AppError

    course = course_service.find_course_by_key(db, course_key)
    if not course:
        raise AppError(code="NOT_FOUND", message="课程不存在", status_code=404)

    accessible = course_service.get_accessible_course(db, user, course.id)
    if not accessible:
        raise AppError(code="FORBIDDEN", message="无权访问该课程", status_code=403)

    if not user.platform_cookies:
        raise AppError(code="NO_PLATFORM_COOKIES", message="未找到平台登录凭证，请重新登录", status_code=400)

    lecture = _upsert_lecture(db, course.id, replay_id)
    if lecture.video_url:
        logger.info("[api] parse_replay: lecture video_url 已存在，跳过浏览器调用：{}...", lecture.video_url[:80])

    else:
        cookies = _normalize_cookies(json.loads(user.platform_cookies))

        if not user.ve_user_id:
            logger.info("[api] ve_user_id 缺失，尝试 UI 模式获取 streamMap")

        logger.info("[api] parse_replay: course_id={}, replay_id={}, ve_user_id={}, platform_c_id={}", course.id, replay_id, user.ve_user_id, course.platform_c_id)
        stream_map, extracted_uid = await platform.get_stream_map_via_browser(
            cookies, replay_id, user.ve_user_id, course.platform_c_id
        )
        video_url = stream_map.get("teaStreamHlsUrl") or stream_map.get("stuStreamHlsUrl") or ""
        if not video_url:
            raise AppError(code="NO_VIDEO_STREAM", message="未能获取视频流地址", status_code=400)

        logger.info("[api] parse_replay: video_url={}...", video_url[:80])
        lecture.video_url = video_url


        if extracted_uid and not user.ve_user_id:
            user.ve_user_id = extracted_uid
            logger.info("[api] parse_replay: 保存提取到的 ve_user_id={}", extracted_uid)
        db.commit()

    task_service.ensure_parse_ready(course, lecture)

    if not force:
        active = task_service.find_active_task(db, lecture_id=lecture.id, user_id=user.user_id)
        if active:
            logger.info("[api] parse_replay: lecture_id={} 已有活跃任务 {}（状态 {}），复用不重复触发",
                        lecture.id, active.id, active.status)
            return active

        existing = task_service.find_reusable_task(db, lecture.id, user_id=user.user_id)
        if existing:
            logger.info("[api] parse_replay: lecture_id={} 已有完整解析结果，复用任务 {}", lecture.id, existing.id)
            return existing

    task = task_service.create_task(db, course.id, user.user_id, lecture_id=lecture.id)

    import threading
    threading.Thread(target=parse_worker_run, args=(task.id,), daemon=True).start()
    return task


@router.post("/upload-video", response_model=TaskOut, status_code=201)
async def upload_video(
    title: str = Form(...),
    file: UploadFile = File(...),
    teacher_name: str | None = Form(default=None),

    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """上传本地视频文件并启动解析。

    接收 multipart/form-data 上传的视频文件，保存到 video_cache_dir，
    创建 Course（source="upload"）和 Lecture，然后启动解析流水线。
    """
    from app.core.exceptions import AppError
    from app.config import settings

    allowed_extensions = {".mp4", ".flv", ".avi", ".mov", ".mkv", ".webm"}
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in allowed_extensions:
        raise AppError(code="INVALID_FILE_TYPE", message=f"不支持的视频格式：{suffix}", status_code=400)

    video_dir = Path(settings.video_cache_dir)
    video_dir.mkdir(parents=True, exist_ok=True)

    saved_path = video_dir / f"upload_{int(time.time())}_{file.filename}"
    with open(saved_path, "wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)

    logger.info("[api] upload_video: 文件已保存 {} ({} bytes)", saved_path, saved_path.stat().st_size)

    course = Course(
        title=title,
        teacher_name=teacher_name,

        source="upload",
    )
    db.add(course)
    db.commit()
    db.refresh(course)

    lecture = Lecture(
        course_id=course.id,
        platform_replay_id=f"upload_{course.id}",
        video_url=str(saved_path),
    )
    db.add(lecture)
    db.commit()
    db.refresh(lecture)

    task_service.ensure_parse_ready(course, lecture)
    task = task_service.create_task(db, course.id, user.user_id, lecture_id=lecture.id)

    import threading
    threading.Thread(target=parse_worker_run, args=(task.id,), daemon=True).start()
    return task
