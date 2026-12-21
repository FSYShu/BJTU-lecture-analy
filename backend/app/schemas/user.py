"""用户相关 schema。"""

from pydantic import BaseModel


class UserOut(BaseModel):
    user_id: str
    role: str

    class Config:
        from_attributes = True
