"""课件页 schema。"""

from pydantic import BaseModel


class CoursewarePageOut(BaseModel):
    id: int
    page_no: int
    image_path: str
    start_sec: float
    end_sec: float | None = None
    phash: str | None = None
    width: int | None = None
    height: int | None = None

    class Config:
        from_attributes = True
