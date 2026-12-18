"""课程相关 schema。"""
from datetime import datetime

from pydantic import BaseModel, Field


class CourseOut(BaseModel):
    id: int
    title: str
    teacher_name: str | None = None

    source: str
    platform_course_id: str | None = None
    course_num: str | None = None
    fz_id: str | None = None
    platform_c_id: int | None = None

    class Config:
        from_attributes = True


class CourseImportIn(BaseModel):
    title: str = Field(min_length=1)
    video_url: str = Field(min_length=1)
    teacher_name: str | None = None