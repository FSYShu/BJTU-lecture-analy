"""任务进度内存存储。

进度回调（音频/ASR/课件/LLM）只写内存，不操作数据库，避免高频 db 操作耗尽连接池。
SSE 优先从内存读取快照，fallback 到数据库。
取消检查通过内存标志实现，不再查数据库。

生命周期：
- ``run_pipeline`` / ``run_regeneration`` 开始时调用 ``init_snapshot`` 写入完整快照
- 进度回调中调用 ``update_progress`` 只更新 status/progress/current_step
- 大步骤切换时 ``task_service.update_status`` 同时写数据库和内存
- 任务完成/失败后调用 ``cleanup`` 删除内存条目
"""

from __future__ import annotations

import threading
from typing import Any

_lock = threading.Lock()
_progress: dict[int, dict[str, Any]] = {}
_cancelled: set[int] = set()


def init_snapshot(task_id: int, snapshot: dict[str, Any]) -> None:
    """初始化任务快照（从数据库读取的完整 TaskOut dict）。"""
    with _lock:
        _progress[task_id] = dict(snapshot)


def update_progress(
    task_id: int,
    status: str,
    progress: int,
    current_step: str = "",
    error_code: str | None = None,
    error_message: str | None = None,
) -> None:
    """更新内存中的进度字段（status/progress/current_step/error_*）。"""
    with _lock:
        snap = _progress.get(task_id)
        if snap is None:
            snap = {
                "id": task_id,
                "course_id": 0,
                "lecture_id": None,
                "status": status,
                "progress": progress,
                "current_step": current_step,
                "error_code": error_code,
                "error_message": error_message,
                "retry_count": 0,
            }
            _progress[task_id] = snap
        else:
            snap["status"] = status
            snap["progress"] = max(0, min(100, int(progress)))
            if current_step:
                snap["current_step"] = current_step
            if error_code is not None:
                snap["error_code"] = error_code
            if error_message is not None:
                snap["error_message"] = error_message


def get_snapshot(task_id: int) -> dict[str, Any] | None:
    """读取内存中的任务快照，不存在返回 None。"""
    with _lock:
        snap = _progress.get(task_id)
        return dict(snap) if snap is not None else None


def set_cancelled(task_id: int) -> None:
    """标记任务为已取消（取消接口调用）。"""
    with _lock:
        _cancelled.add(task_id)


def is_cancelled(task_id: int) -> bool:
    """检查任务是否已被取消。"""
    with _lock:
        return task_id in _cancelled


def update_sub_progress(
    task_id: int,
    sub_key: str,
    status: str,
    progress: int,
    current_step: str = "",
) -> None:
    """更新子进度（如课件提取的独立进度，不覆盖主进度）。"""
    with _lock:
        snap = _progress.get(task_id)
        if snap is None:
            return
        sub = snap.get("sub_progress")
        if not isinstance(sub, dict):
            sub = {}
            snap["sub_progress"] = sub
        sub[sub_key] = {
            "status": status,
            "progress": max(0, min(100, int(progress))),
            "current_step": current_step,
        }


def clear_sub_progress(task_id: int, sub_key: str) -> None:
    """清除指定子进度条目。sub_progress 清空后自动删除整个条目，避免内存泄漏。"""
    with _lock:
        snap = _progress.get(task_id)
        if snap is None:
            return
        sub = snap.get("sub_progress")
        if isinstance(sub, dict):
            sub.pop(sub_key, None)
            if not sub:
                _progress.pop(task_id, None)


def clear(task_id: int) -> None:
    """完全清除内存条目（含 sub_progress），用于 SSE 流关闭后清理。"""
    with _lock:
        _progress.pop(task_id, None)
        _cancelled.discard(task_id)


def cleanup(task_id: int) -> None:
    """任务完成后清理内存条目。

    保留 sub_progress（如果存在且非空），供异步课件线程在主任务完成后
    继续更新进度。课件线程完成后应调用 clear_sub_progress 清理。

    保留终态字段（status/current_step/lecture_id 等），确保 SSE 能推送
    完整的终态帧——否则缩减后的残缺快照会让前端收不到 onTerminal 回调，
    导致 LLM 卡片不刷新。
    """
    with _lock:
        snap = _progress.get(task_id)
        if snap is not None:
            sub = snap.get("sub_progress")
            if isinstance(sub, dict) and sub:
                _progress[task_id] = {
                    "id": task_id,
                    "status": snap.get("status", "succeeded"),
                    "current_step": snap.get("current_step", "done"),
                    "progress": snap.get("progress", 100),
                    "lecture_id": snap.get("lecture_id"),
                    "course_id": snap.get("course_id"),
                    "sub_progress": sub,
                }
            else:
                _progress.pop(task_id, None)
        _cancelled.discard(task_id)