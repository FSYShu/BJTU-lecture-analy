"""重点时间点 schema。"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class KeypointOut(BaseModel):
    id: int
    seq_index: int
    title: str
    category: str | None = None
    summary: str | None = None
    timestamp_sec: float

    source_model: str | None = None
    generated_at: datetime

    model_config = ConfigDict(from_attributes=True)
