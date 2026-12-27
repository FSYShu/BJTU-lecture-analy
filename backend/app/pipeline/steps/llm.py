"""Step 5：调用大模型语义解析（A2）。

- 输入必须是**带时间戳**的转写行（``[起始秒] 文本``），否则模型只能编造时间点（A2-1）；
- 三个子任务（重点 / 总结 / 导图）彼此独立，**并行**执行
  （``SILICONFLOW_LLM_TASK_WORKERS``），总耗时从「三项之和」降到「最慢一项」；
- 三个子任务各自重试（``SILICONFLOW_MAX_RETRY``），任一失败只降级该项，其余结果保留
  （docs/06:10：已生成的部分结果不回滚丢失）；
- 重点时间点用本地转写句 seq 溯源，不信任模型输出（docs/04:126、docs/06:49）。
"""

from __future__ import annotations

import concurrent.futures
import time
from collections.abc import Callable
from typing import Any

from loguru import logger

from app.config import settings
from app.db.models import Course, Lecture
from app.integrations import siliconflow_llm
from app.pipeline.errors import StepError
from app.pipeline.retry import with_retry


def format_transcript(transcripts: list[dict]) -> str:
    """把转写拼成 ``[起始秒] 文本``；时间戳必须进 prompt，否则无法产出可跳转的时间点。"""
    lines: list[str] = []
    for item in transcripts or []:
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        try:
            start = float(item.get("start_sec", 0.0))
        except (TypeError, ValueError):
            start = 0.0
        lines.append(f"[{start:.0f}] {text}")
    return "\n".join(lines)


@with_retry(
    max_attempts=settings.siliconflow_llm_max_retry,
    exceptions=(TimeoutError, RuntimeError),
    step_name="llm-keypoints",
)
def _extract_keypoints(
    text: str,
    course_title: str,
    api_key: str | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[dict]:
    return siliconflow_llm.extract_keypoints(
        text, course_title, api_key=api_key, cancel_check=cancel_check
    )


@with_retry(
    max_attempts=settings.siliconflow_llm_max_retry,
    exceptions=(TimeoutError, RuntimeError),
    step_name="llm-summary",
)
def _generate_summary(
    text: str,
    course_title: str,
    api_key: str | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict:
    return siliconflow_llm.generate_summary(
        text, course_title, api_key=api_key, cancel_check=cancel_check
    )


@with_retry(
    max_attempts=settings.siliconflow_llm_max_retry,
    exceptions=(TimeoutError, RuntimeError),
    step_name="llm-mindmap",
)
def _generate_mindmap(
    text: str,
    course_title: str,
    api_key: str | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict:
    return siliconflow_llm.generate_mindmap(
        text, course_title, api_key=api_key, cancel_check=cancel_check
    )


def _resolve_course_title(course: Course, lecture: Lecture | None) -> str:
    """上传课程无课程名，用回放日期代替；平台课程用 course.title。"""
    if getattr(course, "source", "platform") != "platform" and lecture and lecture.teach_time_str:
        return lecture.teach_time_str
    return course.title


def run_llm(
    transcripts: list[dict],
    course: Course,
    task_id: int,
    cancel_check: Callable[[], None] | None = None,
    on_result: Callable[[str, Any], None] | None = None,
    api_key: str | None = None,
    lecture: Lecture | None = None,
) -> tuple[list[dict], dict, dict, list[str]]:
    """生成 ``(重点, 分层总结, 两级导图, 失败项列表)``。

    三个子任务互不依赖，改为**并行**执行：串行时总耗时是三项之和，并行后约等于最慢一项；
    单项失败只降级该项（``docs/06:10``、AC-02-06）。
    全部子任务失败时抛 ``StepError(LLM_ERROR)``；部分失败时返回已成功的结果 + 失败说明，
    由编排层先落库、再把任务标记为 failed 供重试。
    """
    text = format_transcript(transcripts)
    if not text:
        raise StepError("LLM_ERROR", "转写为空，无法生成解析结果", step="llm")

    jobs: tuple[tuple[str, str, Callable[..., Any]], ...] = (
        ("重点时间点", "keypoints", _extract_keypoints),
        ("课程总结", "summary", _generate_summary),
        ("思维导图", "mindmap", _generate_mindmap),
    )

    # 子任务并行度由 SILICONFLOW_LLM_WORKERS 控制（默认3=全部并行），
    # 不超过子任务总数（3）。用户自定义 Key 和全局 Key 统一走配置。
    workers = min(settings.siliconflow_llm_workers, len(jobs))

    results: dict[str, Any] = {}
    errors: dict[str, Exception] = {}
    started = time.monotonic()
    logger.info(
        "[llm] 开始语义解析：转写 {} 字，{} 子任务并行，子任务：{}",
        len(text),
        workers,
        " / ".join(label for label, _, _ in jobs),
    )
    with concurrent.futures.ThreadPoolExecutor(
        max_workers=workers,
        thread_name_prefix="llm-step",
    ) as executor:
        futures = {
            executor.submit(func, text, _resolve_course_title(course, lecture),
                             api_key, cancel_check): key
            for _, key, func in jobs
        }
        try:
            for future in concurrent.futures.as_completed(futures):
                if cancel_check:
                    cancel_check()
                key = futures[future]
                try:
                    result = future.result()
                    results[key] = result
                    if on_result:
                        on_result(key, result)
                except Exception as exc:  # noqa: BLE001 - 单项降级，其余子任务继续
                    errors[key] = exc
        finally:
            for future in futures:
                future.cancel()

    failures: list[str] = []
    for label, key, _ in jobs:  # 按固定顺序收集失败说明，日志与错误码稳定可预期
        exc = errors.get(key)
        if exc is not None:
            failures.append(f"{label}：{exc}")
            logger.warning("[llm] {}生成失败：{}", label, exc)

    logger.info(
        "[llm] 三子任务并行完成：成功 {} 项 / 失败 {} 项，并发 {}，耗时 {:.1f}s",
        len(jobs) - len(failures),
        len(failures),
        workers,
        time.monotonic() - started,
    )

    if len(failures) == len(jobs):
        raise StepError(
            "LLM_ERROR", "重点/总结/导图全部生成失败：" + "；".join(failures)[:400], step="llm"
        )

    keypoints = results.get("keypoints") or []
    summary = results.get("summary") or {}
    mindmap = results.get("mindmap") or {}

    keypoints = link_source_transcripts(keypoints, transcripts)
    return keypoints, summary, mindmap, failures


def link_source_transcripts(
    keypoints: list[dict],
    transcripts: list[dict],
    tolerance_sec: float | None = None,
) -> list[dict]:
    """为重点时间点补上 ``source_transcript_seqs``（转写句序号），用于溯源。

    匹配规则：时间点落在转写句区间内，或与某句句首相差不超过
    ``TIMESTAMP_TOLERANCE_SEC``；都不命中时取时间上最近的一句。
    序号由 persist 换算成真实的 ``source_transcript_ids``。
    """
    tolerance = settings.timestamp_tolerance_sec if tolerance_sec is None else tolerance_sec
    if not transcripts:
        return keypoints

    starts = [float(item.get("start_sec", 0.0) or 0.0) for item in transcripts]
    ends = [float(item.get("end_sec", 0.0) or 0.0) for item in transcripts]

    for keypoint in keypoints or []:
        if keypoint.get("source_transcript_seqs"):
            continue
        timestamp = float(keypoint.get("timestamp_sec", 0.0) or 0.0)
        seqs = [
            index
            for index, (start, end) in enumerate(zip(starts, ends, strict=False))
            if (start <= timestamp <= end) or abs(start - timestamp) <= tolerance
        ]
        if not seqs:
            nearest = min(range(len(starts)), key=lambda i: abs(starts[i] - timestamp))
            seqs = [nearest]
        keypoint["source_transcript_seqs"] = seqs[:5]
    return keypoints


# 单项子任务映射，供 run_single_llm 复用已有的重试逻辑
_SINGLE_LLM_JOBS: dict[str, tuple[str, Callable[[str, str], Any]]] = {
    "keypoints": ("重点时间点", _extract_keypoints),
    "summary": ("课程总结", _generate_summary),
    "mindmap": ("思维导图", _generate_mindmap),
}


def run_single_llm(
    target: str,
    transcripts: list[dict],
    course: Course,
    task_id: int,
    cancel_check: Callable[[], None] | None = None,
    api_key: str | None = None,
    lecture: Lecture | None = None,
) -> Any:
    """单独运行某一个 LLM 子任务（重点/总结/导图），用于"重新生成"功能。

    与 run_llm 不同，只执行 target 指定的那一个子任务，而非三个并行。
    复用已有的 @with_retry 重试逻辑。
    """
    if target not in _SINGLE_LLM_JOBS:
        raise ValueError(f"未知的 LLM 子任务：{target}")

    text = format_transcript(transcripts)
    if not text:
        raise StepError("LLM_ERROR", "转写为空，无法生成解析结果", step="llm")

    label, func = _SINGLE_LLM_JOBS[target]
    if cancel_check:
        cancel_check()

    started = time.monotonic()
    logger.info("[llm] 单项重新生成：{}，转写 {} 字", label, len(text))
    result = func(text, _resolve_course_title(course, lecture),
                  api_key=api_key, cancel_check=cancel_check)
    logger.info("[llm] {} 重新生成完成，耗时 {:.1f}s", label, time.monotonic() - started)

    if target == "keypoints":
        result = link_source_transcripts(result, transcripts)
    return result
