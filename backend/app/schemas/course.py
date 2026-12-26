"""课程相关 schema。"""

from pydantic import BaseModel, ConfigDict, Field


class CourseOut(BaseModel):
    id: int
    title: str
    teacher_name: str | None = None

    source: str
    platform_course_id: str | None = None
    course_num: str | None = None
    fz_id: str | None = None
    platform_c_id: int | None = None

    model_config = ConfigDict(from_attributes=True)



