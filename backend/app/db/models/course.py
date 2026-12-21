"""课程表。对应 docs/04-data-model.md §2。"""

from datetime import datetime

from sqlalchemy import DateTime, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Course(Base):
    __tablename__ = "courses"
    __table_args__ = (Index("ix_courses_platform_id", "platform_course_id", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    teacher_name: Mapped[str | None] = mapped_column(String(64))

    source: Mapped[str] = mapped_column(String(16), default="manual")
    platform_course_id: Mapped[str | None] = mapped_column(String(64))
    course_num: Mapped[str | None] = mapped_column(String(32))
    fz_id: Mapped[str | None] = mapped_column(String(32))
    platform_c_id: Mapped[int | None] = mapped_column(Integer)

    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        default=lambda: datetime.now().replace(microsecond=0),
        server_default=func.now(),
    )
