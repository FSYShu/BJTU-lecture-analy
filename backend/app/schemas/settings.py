"""硅基流动 API Key 配置相关 schema。"""

from pydantic import BaseModel


class SiliconflowKeyStatus(BaseModel):
    """API Key 配置状态（不返回明文 Key，但返回掩码版本供前端回显）。"""
    has_key: bool
    updated_at: str | None = None
    masked_key: str | None = None


class SiliconflowKeyUpdate(BaseModel):
    """更新 API Key 请求。"""
    api_key: str


class SiliconflowKeyVerify(BaseModel):
    """验证 API Key 请求。"""
    api_key: str


class SiliconflowKeyVerifyResult(BaseModel):
    """验证 API Key 结果。"""
    valid: bool
    message: str