"""用户表。user_id 为学号/教工号，作主键。"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    platform_user_id: Mapped[int | None] = mapped_column(Integer)
    platform_cookies: Mapped[str | None] = mapped_column(Text)
    cookies_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    ve_user_id: Mapped[int | None] = mapped_column(Integer)