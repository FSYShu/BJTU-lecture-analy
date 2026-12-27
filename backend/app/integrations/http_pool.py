"""硅基流动 HTTP 连接复用：按用途隔离的 httpx.Client 连接池。

LLM 和 ASR 各用独立连接池，避免互相影响：
- LLM：长超时、低并发、JSON 请求
- ASR：短超时、高并发、文件上传

线程安全：``httpx.Client``（同步）内部连接池带锁，多个线程并发调用 ``post()`` 是常规用法。
"""

from __future__ import annotations

import atexit
import threading

import httpx2 as httpx
from loguru import logger

from app.config import settings

_lock = threading.Lock()
_clients: dict[str, httpx.Client] = {}

_POOL_CONFIGS = {
    "llm": {
        "max_connections": max(1, settings.siliconflow_http_max_connections // 2),
        "max_keepalive": max(1, settings.siliconflow_http_max_keepalive // 2),
    },
    "asr": {
        "max_connections": max(1, settings.siliconflow_http_max_connections // 2),
        "max_keepalive": max(1, settings.siliconflow_http_max_keepalive // 2),
    },
}


def get_client(pool: str = "llm") -> httpx.Client:
    """返回指定用途的共享客户端（首次调用时惰性创建）。

    Args:
        pool: "llm" 或 "asr"，决定使用哪个连接池配置。
    """
    client = _clients.get(pool)
    if client is not None:
        return client
    with _lock:
        client = _clients.get(pool)
        if client is None:
            config = _POOL_CONFIGS.get(pool, _POOL_CONFIGS["llm"])
            client = _build(config, pool)
            _clients[pool] = client
            logger.info(
                "[http] 创建 {} 专用 httpx 客户端："
                "max_connections={} max_keepalive={} keepalive_expiry={}s",
                pool,
                config["max_connections"],
                config["max_keepalive"],
                settings.siliconflow_http_keepalive_expiry,
            )
        return client


def _build(config: dict, pool: str) -> httpx.Client:
    limits = httpx.Limits(
        max_connections=config["max_connections"],
        max_keepalive_connections=config["max_keepalive"],
        keepalive_expiry=max(1.0, float(settings.siliconflow_http_keepalive_expiry)),
    )
    return httpx.Client(
        timeout=httpx.Timeout(settings.siliconflow_llm_timeout, connect=10.0),
        limits=limits,
        headers={"User-Agent": f"{settings.app_name}/1.0"},
    )


def close() -> None:
    """关闭并丢弃所有共享客户端（应用退出、测试清理）。"""
    global _clients
    with _lock:
        clients = dict(_clients)
        _clients = {}
    for pool, client in clients.items():
        try:
            client.close()
            logger.info("[http] {} 专用客户端已关闭", pool)
        except Exception as exc:  # noqa: BLE001 - 退出阶段不应影响进程终止
            logger.warning("[http] 关闭 {} 客户端失败：{}", pool, exc)


atexit.register(close)
