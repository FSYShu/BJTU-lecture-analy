"""课程平台熔断器：统一管理平台可达性状态。

平台不可达时，所有访问平台的请求直接快速失败（不产生日志），
网站依靠数据库中已缓存的数据维持功能。
定期半开探测，平台恢复后自动关闭熔断。
"""

from __future__ import annotations

import time

from loguru import logger


class CircuitBreaker:
    """熔断器：连续失败达阈值后开启熔断，冷却期过半后允许半开探测。

    状态流转：
    - CLOSED → 连续失败达 threshold → OPEN
    - OPEN → 冷却期过半 → HALF_OPEN（放行一个探测请求）
    - HALF_OPEN → 探测成功 → CLOSED
    - HALF_OPEN → 探测失败 → OPEN（重置冷却计时）
    """

    def __init__(
        self,
        cooldown: float = 30.0,
        failure_threshold: int = 3,
    ) -> None:
        self._open_until: float = 0.0
        self._consecutive_failures: int = 0
        self._cooldown = cooldown
        self._threshold = failure_threshold
        self._was_open = False  # 用于检测状态变化，只在变化时记日志

    @property
    def is_open(self) -> bool:
        """熔断是否处于开启状态（含冷却期）。"""
        return time.time() < self._open_until

    def allow_request(self) -> bool:
        """是否允许请求通过。

        熔断关闭：始终允许。
        熔断开启 + 冷却期过半：允许一个探测请求（半开）。
        熔断开启 + 冷却期未过半：拒绝。
        """
        if not self.is_open:
            return True
        # 半开：冷却期过半后放行
        return time.time() >= self._open_until - self._cooldown / 2

    def record_success(self) -> None:
        """请求成功：关闭熔断，重置失败计数。"""
        was_open = self.is_open
        self._open_until = 0.0
        self._consecutive_failures = 0
        if was_open and self._was_open:
            logger.info("[circuit-breaker] 平台已恢复，熔断关闭")
            self._was_open = False

    def record_timeout(self) -> None:
        """超时：累计失败计数，达阈值才开启熔断。"""
        self._consecutive_failures += 1
        if self._consecutive_failures >= self._threshold:
            self._open_until = time.time() + self._cooldown
            if not self._was_open:
                logger.warning(
                    "[circuit-breaker] 连续超时 {} 次，熔断开启 {}s",
                    self._consecutive_failures,
                    self._cooldown,
                )
                self._was_open = True

    def record_connection_error(self) -> None:
        """连接错误（非超时）：直接开启熔断。"""
        self._open_until = time.time() + self._cooldown
        self._consecutive_failures = 0
        if not self._was_open:
            logger.warning(
                "[circuit-breaker] 平台连接失败，熔断开启 {}s",
                self._cooldown,
            )
            self._was_open = True


# 全局单例
breaker = CircuitBreaker()
