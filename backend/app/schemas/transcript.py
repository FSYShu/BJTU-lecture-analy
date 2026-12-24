"""转写字幕 schema。"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class TranscriptOut(BaseModel):
    id: int
    seq_index: int
    text: str
    start_sec: float
    end_sec: float

    source_model: str | None = None
    generated_at: datetime

    model_config = ConfigDict(from_attributes=True)
