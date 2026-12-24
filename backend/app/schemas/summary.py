"""课程总结 schema。"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class SummaryOut(BaseModel):
    id: int
    overview: str | None = None
    chapter_points: str | None = None
    key_details: str | None = None
    review_hints: str | None = None

    source_model: str | None = None
    generated_at: datetime

    model_config = ConfigDict(from_attributes=True)
