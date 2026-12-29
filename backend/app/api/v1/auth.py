"""登录/Token 接口。"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_authenticated_user
from app.core.exceptions import AuthError
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_refresh_token,
    verify_password,
)
from app.db.models import Admin, User
from app.db.session import get_db
from app.schemas.user import UserOut

router = APIRouter()


class LoginIn(BaseModel):
    username: str
    password: str


class LoginOut(BaseModel):
    access_token: str
    refresh_token: str
    user: UserOut


@router.post("/login", response_model=LoginOut)
def login(body: LoginIn, db: Session = Depends(get_db)) -> dict:
    stmt = select(Admin).where(Admin.username == body.username)
    admin = db.execute(stmt).scalar_one_or_none()
    if not admin or not verify_password(body.password, admin.hashed_password):
        raise AuthError("账号或密码错误")
    if not admin.is_active:
        raise AuthError("账号已禁用")
    access = create_access_token(f"admin:{admin.id}")
    refresh = create_refresh_token(f"admin:{admin.id}")
    return {
        "access_token": access,
        "refresh_token": refresh,
        "user": {"user_id": admin.username, "role": "admin"},
    }


@router.get("/me", response_model=UserOut)
def me(user: User | Admin = Depends(get_authenticated_user)) -> User | Admin:
    return user


class RefreshIn(BaseModel):
    refresh_token: str


@router.post("/refresh", response_model=LoginOut)
def refresh_token(body: RefreshIn, db: Session = Depends(get_db)) -> dict:
    """用 refresh token 换取新的 access token + refresh token，延长会话有效期。"""
    from jose import JWTError

    try:
        payload = decode_refresh_token(body.refresh_token)
    except JWTError as exc:
        raise AuthError("无效或过期的 refresh token") from exc

    sub = payload["sub"]
    if sub.startswith("admin:"):
        admin = db.get(Admin, int(sub.removeprefix("admin:")))
        if not admin or not admin.is_active:
            raise AuthError("用户不存在或已禁用")
        access = create_access_token(f"admin:{admin.id}")
        refresh = create_refresh_token(f"admin:{admin.id}")
        return {
            "access_token": access,
            "refresh_token": refresh,
            "user": {"user_id": admin.username, "role": "admin"},
        }

    user = db.get(User, sub)
    if not user or not user.is_active:
        raise AuthError("用户不存在或已禁用")
    access = create_access_token(user.user_id, {"role": user.role})
    refresh = create_refresh_token(user.user_id, {"role": user.role})
    return {
        "access_token": access,
        "refresh_token": refresh,
        "user": {"user_id": user.user_id, "role": user.role},
    }
