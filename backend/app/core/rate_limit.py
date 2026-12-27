"""基于 IP 的 401 速率限制中间件。

当某 IP 在时间窗口内累计收到 401 响应次数超过阈值后，
后续请求直接返回 429，防止异常客户端无脑重试浪费服务器资源。

对应排查报告：1715 条 401 来自同一 Android 设备无 token 轮询。
"""

import sys
import time
from collections import defaultdict

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from loguru import logger
from starlette.middleware.base import BaseHTTPMiddleware

# 测试环境下完全跳过速率限制，避免连续 401 测试用例触发封禁
_IS_TEST = "pytest" in sys.modules

# 时间窗口（秒）：统计该窗口内的 401 次数
_WINDOW_SEC = 60
# 窗口内 401 阈值：超过后对该 IP 返回 429
_THRESHOLD = 10
# 封禁时长（秒）：触发阈值后该 IP 被封禁的时间
_BAN_SEC = 300


class RateLimit401Middleware(BaseHTTPMiddleware):
    """对产生大量 401 的 IP 实施临时封禁。"""

    def __init__(self, app):
        super().__init__(app)
        # ip -> [(timestamp, ...)] 时间窗口内的 401 记录
        self._hits: dict[str, list[float]] = defaultdict(list)
        # ip -> 封禁到期时间戳
        self._banned: dict[str, float] = {}

    def _cleanup(self, now: float) -> None:
        """清理过期记录，防止内存无限增长。"""
        # 清理过期的 401 命中记录
        for ip in list(self._hits.keys()):
            self._hits[ip] = [t for t in self._hits[ip] if now - t < _WINDOW_SEC]
            if not self._hits[ip]:
                del self._hits[ip]
        # 清理过期的封禁记录
        for ip in list(self._banned.keys()):
            if now >= self._banned[ip]:
                del self._banned[ip]

    def _client_ip(self, request: Request) -> str:
        # 优先从 X-Forwarded-For 取真实 IP（nginx 反代场景）
        xff = request.headers.get("X-Forwarded-For")
        if xff:
            return xff.split(",")[0].strip()
        return request.client.host if request.client else "unknown"

    async def dispatch(self, request: Request, call_next) -> Response:
        if _IS_TEST:
            return await call_next(request)

        ip = self._client_ip(request)
        now = time.monotonic()

        self._cleanup(now)

        # 已被封禁的 IP 直接拒绝
        if ip in self._banned:
            return JSONResponse(
                status_code=429,
                content={"code": "RATE_LIMITED", "message": "请求过于频繁，请稍后再试"},
            )

        response = await call_next(request)

        # 记录 401 响应：只对无 token 的请求计数，避免 token 过期的正常用户触发封禁
        if response.status_code == 401:
            auth_header = request.headers.get("Authorization", "")
            has_token = bool(auth_header and auth_header.startswith("Bearer "))
            if not has_token:
                self._hits[ip].append(now)
                count = len(self._hits[ip])
                if count >= _THRESHOLD:
                    self._banned[ip] = now + _BAN_SEC
                    logger.warning(
                        "[rate-limit] IP {} 在 {} 秒内产生 {} 次 401，封禁 {} 秒",
                        ip,
                        _WINDOW_SEC,
                        count,
                        _BAN_SEC,
                    )
                    # 封禁后立即返回 429（而非本次的 401）
                    return JSONResponse(
                        status_code=429,
                        content={"code": "RATE_LIMITED", "message": "请求过于频繁，请稍后再试"},
                    )

        return response