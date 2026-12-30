"""课件页 schema。"""

from pydantic import BaseModel, ConfigDict


class CoursewarePageOut(BaseModel):
    id: int
    page_no: int
    image_path: str
    thumbnail_path: str | None = None
    start_sec: float
    end_sec: float | None = None
    phash: str | None = None
    width: int | None = None
    height: int | None = None

    model_config = ConfigDict(from_attributes=True)
