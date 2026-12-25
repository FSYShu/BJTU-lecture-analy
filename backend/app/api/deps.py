"""依赖注入：当前用户、课程级权限校验。

对应 docs/06-risk-handling.md 权限鉴权拦截；NFR-07。
"""

from datetime import datetime

from fastapi import Depends, Header, Query
from jose import JWTError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import AppError, AuthError, ForbiddenError
from app.core.security import decode_access_token
from app.db.models import Admin, CourseAuthorization, Lecture, User
from app.db.session import get_db


def get_current_user(
    authorization: str | None = Header(default=None),
    token: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> User:
    # 优先从 Authorization 头获取 token，fallback 到 query 参数（用于 window.open 等无法设头的场景）
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.removeprefix("Bearer ").strip()
    elif token:
        raw_token = token
    if not raw_token:
        raise AuthError("缺少认证信息")
    try:
        payload = decode_access_token(raw_token)
    except JWTError as exc:
        raise AuthError("无效或过期的 Token") from exc
    user = db.get(User, payload["sub"])
    if not user or not user.is_active:
        raise AuthError("用户不存在或已禁用")
    return user


def get_current_admin(
    authorization: str | None = Header(default=None),
    token: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> Admin:
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.removeprefix("Bearer ").strip()
    elif token:
        raw_token = token
    if not raw_token:
        raise AuthError("缺少认证信息")
    try:
        payload = decode_access_token(raw_token)
    except JWTError as exc:
        raise AuthError("无效或过期的 Token") from exc
    sub = payload["sub"]
    if not sub.startswith("admin:"):
        raise ForbiddenError("需要管理员权限")
    admin = db.get(Admin, int(sub.removeprefix("admin:")))
    if not admin or not admin.is_active:
        raise AuthError("用户不存在或已禁用")
    return admin


def get_authenticated_user(
    authorization: str | None = Header(default=None),
    token: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> User | Admin:
    """同时支持普通用户和管理员 token，用于 /me 等通用端点。"""
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.removeprefix("Bearer ").strip()
    elif token:
        raw_token = token
    if not raw_token:
        raise AuthError("缺少认证信息")
    try:
        payload = decode_access_token(raw_token)
    except JWTError as exc:
        raise AuthError("无效或过期的 Token") from exc
    sub = payload["sub"]
    if sub.startswith("admin:"):
        admin = db.get(Admin, int(sub.removeprefix("admin:")))
        if not admin or not admin.is_active:
            raise AuthError("用户不存在或已禁用")
        return admin
    user = db.get(User, sub)
    if not user or not user.is_active:
        raise AuthError("用户不存在或已禁用")
    return user


def require_role(*roles: str):
    def _checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise ForbiddenError("角色权限不足")
        return user

    return _checker


def require_course_access(
    course_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> User:
    if user.role in ("teacher", "admin"):
        return user

    now = datetime.now().replace(microsecond=0)
    stmt = select(CourseAuthorization).where(
        CourseAuthorization.course_id == course_id,
        CourseAuthorization.user_id == user.user_id,
        CourseAuthorization.valid_from <= now,
    )
    auth = db.execute(stmt).scalar_one_or_none()
    if auth is None:
        raise ForbiddenError("无权访问该课程")
    return user


def require_lecture_access(
    lecture_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Lecture:
    """按回放 id 校验权限：查 lecture → 复用课程级授权校验。"""

    lecture = db.get(Lecture, lecture_id)
    if not lecture:
        raise AppError(code="NOT_FOUND", message="回放不存在", status_code=404)
    require_course_access(lecture.course_id, user, db)
    return lecture
