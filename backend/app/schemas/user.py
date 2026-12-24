"""用户相关 schema。"""

from pydantic import BaseModel, ConfigDict


class UserOut(BaseModel):
    user_id: str
    role: str

    model_config = ConfigDict(from_attributes=True)
