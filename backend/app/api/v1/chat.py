"""AI 聊天助手端点。

仅限配置了自定义硅基流动 API Key 的用户使用。
使用 SSE 流式转发硅基流动 /chat/completions 的响应。
模型固定为 Qwen/Qwen3.5-4B。
"""

import json
from collections.abc import AsyncGenerator

import httpx2 as httpx
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from loguru import logger
from pydantic import BaseModel

from app.api.deps import get_current_user
from app.config import settings
from app.core.exceptions import ForbiddenError
from app.db.models import User

router = APIRouter()

_SYSTEM_PROMPT = (
    "你是「交大课录智析」平台的 AI 学习助手，服务对象是北京交通大学的学生。\n"
    "你可以帮助学生解答课程相关的疑问、解释概念、梳理知识脉络。\n"
    "回答时注意：\n"
    "1. 用简体中文回答；\n"
    "2. 直接回答问题，不要自我介绍、不要寒暄、不要说\"我是AI助手\"之类的话；\n"
    "3. 解释要清晰易懂，适合大学生理解；\n"
    "4. 如果问题超出你的知识范围，如实告知，不要编造；\n"
    "5. 鼓励学生思考，可以适当追问或给出学习建议。"
)


class ChatMessage(BaseModel):
    role: str  # "user" | "assistant"
    content: str | list[dict]  # 纯文本或 OpenAI vision 格式（text + image_url）


class ChatRequest(BaseModel):
    messages: list[ChatMessage]
    enable_thinking: bool = False
    enable_search: bool = True
    course_title: str | None = None


@router.post("")
async def chat(
    body: ChatRequest,
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    """AI 聊天助手，SSE 流式返回。

    仅限配置了自定义 API Key 的用户使用。
    """
    if not user.siliconflow_api_key:
        raise ForbiddenError("需要配置自定义 API 密钥才能使用 AI 助手")

    api_key = user.siliconflow_api_key
    url = settings.siliconflow_base_url.rstrip("/") + "/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}"}

    # 检测是否包含图片，选择对应模型
    has_image = any(
        isinstance(m.content, list)
        and any(item.get("type") == "image_url" for item in m.content if isinstance(item, dict))
        for m in body.messages
    )
    model = settings.siliconflow_llm_model

    # 构建系统提示词，注入课程信息
    system_prompt = _SYSTEM_PROMPT
    if body.course_title:
        system_prompt += (
            f"\n当前用户正在学习课程《{body.course_title}》，"
            "请结合该课程背景回答问题。"
        )

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            *[{"role": m.role, "content": m.content} for m in body.messages],
        ],
        "stream": True,
        "temperature": 0.7,
        "max_tokens": 4096,
        "enable_thinking": body.enable_thinking,
        "enable_search": body.enable_search,
    }
    if body.enable_thinking and settings.siliconflow_llm_thinking_budget > 0:
        payload["thinking_budget"] = settings.siliconflow_llm_thinking_budget

    async def event_stream() -> AsyncGenerator[str, None]:
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0)) as client:
                async with client.stream(
                    "POST", url, headers=headers, json=payload
                ) as resp:
                    if resp.status_code != 200:
                        body_text = await resp.aread()
                        logger.warning(
                            "[chat] 硅基流动返回 HTTP {}: {}",
                            resp.status_code,
                            body_text[:200],
                        )
                        yield _sse_event(
                            "error",
                            {"message": f"AI 服务返回错误（HTTP {resp.status_code}）"},
                        )
                        return

                    async for line in resp.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        data = line[6:]
                        if data.strip() == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data)
                            delta = chunk.get("choices", [{}])[0].get("delta", {})
                            content = delta.get("content", "")
                            if content:
                                yield _sse_event("token", {"content": content})
                        except (json.JSONDecodeError, IndexError, KeyError):
                            continue

                    yield _sse_event("done", {})
        except httpx.TimeoutException:
            logger.warning("[chat] 硅基流动请求超时")
            yield _sse_event("error", {"message": "AI 服务响应超时，请稍后重试"})
        except Exception as exc:
            logger.exception("[chat] 流式请求异常")
            yield _sse_event("error", {"message": f"请求失败：{str(exc)[:100]}"})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _sse_event(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"