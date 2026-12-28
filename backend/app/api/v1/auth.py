"""登录/Token 接口。"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_authenticated_user
from app.core.exceptions import AuthError
from app.core.security import create_access_token, verify_password
from app.db.models import Admin, User
from app.db.session import get_db
from app.schemas.user import UserOut

router = APIRouter()


class LoginIn(BaseModel):
    username: str
    password: str


class LoginOut(BaseModel):
    access_token: str
    user: UserOut


@router.post("/login", response_model=LoginOut)
def login(body: LoginIn, db: Session = Depends(get_db)) -> dict:
    stmt = select(Admin).where(Admin.username == body.username)
    admin = db.execute(stmt).scalar_one_or_none()
    if not admin or not verify_password(body.password, admin.hashed_password):
        raise AuthError("账号或密码错误")
    if not admin.is_active:
        raise AuthError("账号已禁用")
    token = create_access_token(f"admin:{admin.id}")
    return {
        "access_token": token,
        "user": {"user_id": admin.username, "role": "admin"},
    }


@router.get("/me", response_model=UserOut)
def me(user: User | Admin = Depends(get_authenticated_user)) -> User | Admin:
    return user

@router.post("/refresh", response_model=LoginOut)
def refresh_token(user: User | Admin = Depends(get_authenticated_user)) -> dict:
    """用当前有效 token 换取新 token，延长会话有效期。"""
    if isinstance(user, Admin):
        token = create_access_token(f"admin:{user.id}")
        return {
            "access_token": token,
            "user": {"user_id": user.username, "role": "admin"},
        }
    token = create_access_token(user.user_id)
    return {
        "access_token": token,
        "user": {"user_id": user.user_id, "role": user.role},
    }
