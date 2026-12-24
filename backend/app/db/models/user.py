"""用户表。user_id 为学号/教工号，作主键。"""

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text
from sqlalchemy.ext.hybrid import hybrid_property
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.security.crypto import decrypt, encrypt


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

    platform_cookies: Mapped[str | None] = mapped_column(Text)
    cookies_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    ve_user_id: Mapped[int | None] = mapped_column(Integer)
    # 用户自定义硅基流动 API Key（加密存储，为空则回退到全局 .env 配置）
    _siliconflow_api_key: Mapped[str | None] = mapped_column(
        "siliconflow_api_key", String(256)
    )
    siliconflow_api_key_updated_at: Mapped[datetime | None] = mapped_column(DateTime)

    @hybrid_property
    def siliconflow_api_key(self) -> str | None:
        """读取时自动解密。"""
        if not self._siliconflow_api_key:
            return None
        return decrypt(self._siliconflow_api_key)

    @siliconflow_api_key.setter
    def siliconflow_api_key(self, value: str | None) -> None:
        """写入时自动加密。"""
        if value:
            self._siliconflow_api_key = encrypt(value)
        else:
            self._siliconflow_api_key = None
