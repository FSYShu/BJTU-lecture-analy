"""硅基流动 API Key 用户配置端点。

用户可自定义硅基流动 API Key，优先于全局 .env 配置。
配置后 LLM 并发度自动提升（三子任务并行 + 分段并行）。
"""

from datetime import datetime

import httpx2 as httpx
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import settings
from app.db.models import User
from app.db.session import get_db
from app.schemas.settings import (
    SiliconflowKeyStatus,
    SiliconflowKeyUpdate,
    SiliconflowKeyVerify,
    SiliconflowKeyVerifyResult,
)

router = APIRouter()


def _mask_key(key: str) -> str:
    """掩码处理：保留前3位和后4位，中间用 *** 替代。"""
    if len(key) <= 7:
        return "***"
    return f"{key[:3]}***{key[-4:]}"


@router.get("/siliconflow", response_model=SiliconflowKeyStatus)
def get_siliconflow_key_status(
    user: User = Depends(get_current_user),
) -> SiliconflowKeyStatus:
    """获取当前用户的硅基流动 API Key 配置状态（不返回明文）。"""
    return SiliconflowKeyStatus(
        has_key=bool(user.siliconflow_api_key),
        masked_key=_mask_key(user.siliconflow_api_key) if user.siliconflow_api_key else None,
        updated_at=user.siliconflow_api_key_updated_at.strftime("%Y-%m-%d %H:%M:%S")
        if user.siliconflow_api_key_updated_at
        else None,
    )


@router.put("/siliconflow", response_model=SiliconflowKeyStatus)
def update_siliconflow_key(
    body: SiliconflowKeyUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SiliconflowKeyStatus:
    """保存或更新用户自定义硅基流动 API Key。"""
    user.siliconflow_api_key = body.api_key.strip()
    user.siliconflow_api_key_updated_at = datetime.now().replace(microsecond=0)
    db.commit()
    return SiliconflowKeyStatus(
        has_key=True,
        masked_key=_mask_key(user.siliconflow_api_key),
        updated_at=user.siliconflow_api_key_updated_at.strftime("%Y-%m-%d %H:%M:%S"),
    )


@router.delete("/siliconflow", response_model=SiliconflowKeyStatus)
def delete_siliconflow_key(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SiliconflowKeyStatus:
    """删除用户自定义 API Key，回退到全局 .env 配置。"""
    user.siliconflow_api_key = None
    user.siliconflow_api_key_updated_at = None
    db.commit()
    return SiliconflowKeyStatus(has_key=False, updated_at=None)


@router.post("/siliconflow/verify", response_model=SiliconflowKeyVerifyResult)
def verify_siliconflow_key(
    body: SiliconflowKeyVerify,
    user: User = Depends(get_current_user),
) -> SiliconflowKeyVerifyResult:
    """验证 API Key 是否有效（调用硅基流动 /models 端点，不产生费用）。"""
    api_key = body.api_key.strip()
    if not api_key:
        return SiliconflowKeyVerifyResult(valid=False, message="API Key 不能为空")

    url = settings.siliconflow_base_url.rstrip("/") + "/models"
    headers = {"Authorization": f"Bearer {api_key}"}
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(url, headers=headers)
        if resp.status_code == 200:
            return SiliconflowKeyVerifyResult(valid=True, message="API Key 验证通过")
        if resp.status_code == 401:
            return SiliconflowKeyVerifyResult(valid=False, message="API Key 无效或已过期")
        return SiliconflowKeyVerifyResult(
            valid=False, message=f"验证失败（HTTP {resp.status_code}）"
        )
    except httpx.TimeoutException:
        return SiliconflowKeyVerifyResult(valid=False, message="验证请求超时，请稍后重试")
    except Exception as exc:
        return SiliconflowKeyVerifyResult(valid=False, message=f"验证失败：{str(exc)[:100]}")