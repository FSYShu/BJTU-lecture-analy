"""思维导图 schema。"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class MindmapOut(BaseModel):
    id: int
    root_topic: str
    nodes: str

    source_model: str | None = None
    generated_at: datetime

    model_config = ConfigDict(from_attributes=True)
