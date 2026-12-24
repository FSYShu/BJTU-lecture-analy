"""流水线编排。依次调度 steps，更新任务状态，失败隔离（A3/A4）。

对应 docs/05-data-flow.md 六步数据流、docs/06-risk-handling.md 降级与重试：

- 固定错误码：步骤抛 ``StepError``，统一写入 ``parse_tasks.error_code``（docs/04:79）；
- 整任务超时：每个步骤前检查 ``TASK_TOTAL_TIMEOUT`` 预算，超时标 ``TOTAL_TIMEOUT``（docs/06:23）；
- 缓存复用：重试任务复用自身已落库的转写/重点/总结/导图，避免重复消耗 ASR/LLM 额度（docs/05:115）；
- 平台字幕优先：平台 VTT 覆盖足够时直接用，否则走 ASR（docs/01:948）；
- 部分失败降级：LLM 部分子任务失败时仍先落库已完成的部分，再把任务标记为 failed 供重试
  （docs/06:10）。
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import threading
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

from loguru import logger
from sqlalchemy.orm import Session

from app.config import settings
from app.db.models import (
    Course,
    CoursewarePage,
    Keypoint,
    Lecture,
    Mindmap,
    ParseTask,
    Summary,
    Transcript,
    User,
)
from app.db.session import SessionLocal
from app.integrations import platform
from app.pipeline.errors import StepError, error_code_for, error_message_for
from app.pipeline.steps import (
    asr,
    courseware,
    download,
    llm,
    metadata,
    persist,
    platform_assets,
)
from app.pipeline.steps.metadata import CourseContext
from app.services import task_progress_store, task_service

# LLM 部分失败时的错误码（成功项已落库，任务仍为 failed 供重试）
LLM_PARTIAL_FAIL = "LLM_PARTIAL_FAIL"

# 步骤级并发信号量：各步骤独立排队，任务不再整体阻塞
_audio_slots = threading.BoundedSemaphore(max(1, settings.task_audio_max_concurrency))
_courseware_slots = threading.BoundedSemaphore(max(1, settings.task_courseware_max_concurrency))

# ASR 按 api_key 隔离的信号量映射：不同 api_key 的任务不互相阻塞
_asr_semaphore_map: dict[str, threading.BoundedSemaphore] = {}
_asr_semaphore_lock = threading.Lock()

# 步骤级队列追踪：记录每个步骤当前正在等待信号量的任务数，用于计算排队位置
_step_queue_lock = threading.Lock()
_step_waiting: dict[str, int] = {}


def _step_enqueue(step_name: str) -> int:
    """进入步骤队列，返回排队位置（前面还有多少个任务在等待）。"""
    with _step_queue_lock:
        _step_waiting[step_name] = _step_waiting.get(step_name, 0) + 1
        return _step_waiting[step_name] - 1


def _step_dequeue(step_name: str) -> None:
    """退出步骤队列（已获取到信号量或异常退出）。"""
    with _step_queue_lock:
        _step_waiting[step_name] = max(0, _step_waiting.get(step_name, 0) - 1)


def _get_asr_semaphore(api_key: str) -> threading.BoundedSemaphore:
    """按 api_key 获取 ASR 信号量，每个 key 独立限流。"""
    with _asr_semaphore_lock:
        if api_key not in _asr_semaphore_map:
            _asr_semaphore_map[api_key] = threading.BoundedSemaphore(
                max(1, settings.siliconflow_asr_max_concurrency)
            )
        return _asr_semaphore_map[api_key]


def run_pipeline(task_id: int) -> None:
    db: Session = SessionLocal()
    courseware_thread: threading.Thread | None = None
    try:
        task = db.get(ParseTask, task_id)
    except Exception:
        db.close()
        raise
    if not task:
        logger.error("[task={}] 任务不存在", task_id)
        db.close()
        return

    # 初始化内存进度快照，供 SSE 和取消检查使用
    from app.schemas.task import TaskOut

    task_progress_store.init_snapshot(
        task_id, TaskOut.model_validate(task).model_dump(mode="json")
    )

    deadline = time.monotonic() + max(60, settings.task_total_timeout)
    try:
        task.started_at = datetime.now().replace(microsecond=0)
        db.commit()

        user_id = task.initiated_by

        # 获取用户自定义 API Key（为空则回退到全局 .env 配置）
        user = db.get(User, user_id) if user_id else None
        user_api_key = user.siliconflow_api_key if user else None

        # ---------- Step 1/6 元数据（含平台字幕/知识点预取） ----------
        _ensure_deadline(deadline)
        _check_cancelled(task_id)
        task_service.update_status(db, task_id, "downloading", 2, "metadata")
        logger.info("[task={}] Step 1/6 元数据", task_id)
        ctx = metadata.fetch_metadata(db, task.course_id, task.lecture_id)
        course = ctx.course
        lecture = db.get(Lecture, task.lecture_id) if task.lecture_id else None
        audio_id = lecture.platform_replay_id if lecture else str(task.id)
        reused = _load_existing_results(db, task)

        # ---------- 启动课件异步提取线程（与音频提取/LLM 并行） ----------
        db.commit()  # 释放连接，确保课件线程能读到已提交的数据
        courseware_thread = _start_courseware_thread(db, task, ctx)

        # ---------- 已有字幕则跳过音频提取与 ASR ----------
        db_transcripts: list[dict] = []
        seq_to_id: dict[int, int] = {}
        if task.lecture_id and not reused["transcripts"]:
            rows = (
                db.query(Transcript)
                .filter(Transcript.lecture_id == task.lecture_id)
                .order_by(Transcript.start_sec)
                .all()
            )
            if rows:
                db_transcripts = [_transcript_to_dict(r) for r in rows]
                seq_to_id = {i: r.id for i, r in enumerate(rows)}
                logger.info("[task={}] 已有字幕 {} 句，跳过音频提取与 ASR", task_id, len(rows))

        audio_path: str | None = None
        if db_transcripts or reused["transcripts"]:
            transcripts = db_transcripts or reused["transcripts"]
            logger.info("[task={}] 已有字幕 {} 句，跳过音频提取与 ASR", task_id, len(transcripts))

        else:
            # ---------- Step 2/6 音频提取 + Step 3/6 转写 ----------
            _check_cancelled(task_id)
            cached_path = task.audio_cache_path
            _release_db(db)
            _update_status_fresh(task_id, "extracting_audio", 2, "audio")
            audio_path = _reuse_cached(cached_path) or _find_audio_by_replay_id(audio_id)
            if not audio_path:
                logger.info("[task={}] Step 2/6 提取音频（ffmpeg 16kHz WAV）", task_id)

                _audio_last_sync = [0.0]

                def _on_audio_progress(
                    out_time: str, speed: str, size_kb: int, total_sec: float = 0
                ):
                    if task_progress_store.is_cancelled(task_id):
                        raise StepError("CANCELLED", "用户取消", step="orchestrator")
                    detail = f"audio|{out_time}|{speed}x|{size_kb}KB"
                    out_sec = _parse_out_time(out_time)
                    if total_sec > 0:
                        sub_pct = min(33, int(out_sec / total_sec * 33))
                    else:
                        sub_pct = min(33, int(out_sec / 3600 * 33))
                    _throttled_status_update(
                        task_id, "extracting_audio", 2 + sub_pct, detail, _audio_last_sync
                    )

                audio_queue_pos = _step_enqueue("audio")
                if audio_queue_pos > 0:
                    _throttled_status_update(
                        task_id, "extracting_audio", 2,
                        f"audio|queued|{audio_queue_pos}", _audio_last_sync,
                    )
                with _audio_slots:
                    _step_dequeue("audio")
                    audio_path = (
                        download.download_audio_from_url(
                            ctx.video_url,
                            task.id,
                            audio_id=audio_id,
                            progress_callback=_on_audio_progress,
                        )
                        if ctx.video_url.startswith(("http://", "https://"))
                        else download.extract_audio_from_local_file(
                            ctx.video_url,
                            task.id,
                            audio_id=audio_id,
                            progress_callback=_on_audio_progress,
                        )
                    )
                db, task = _reacquire_db(task_id)
                task.audio_cache_path = audio_path
                db.commit()
                audio_mb = Path(audio_path).stat().st_size / 1024 / 1024
                logger.info("[task={}] 音频提取完成：{} ({:.1f}MB)", task_id, audio_path, audio_mb)
            _update_status_fresh(task_id, "extracting_audio", 35, "audio")

            # ---------- Step 3/6 转写：优先平台 VTT，否则 ASR ----------
            _ensure_deadline(deadline)
            _check_cancelled(task_id)
            _release_db(db)
            _update_status_fresh(task_id, "asr_running", 35, "asr")
            if reused["transcripts"]:
                logger.info("[task={}] Step 3/6 转写（复用已落库结果）", task_id)
            transcripts = reused["transcripts"] or _resolve_transcripts(
                ctx, audio_path, task_id, None, task_id, api_key=user_api_key
            )
            logger.info("[task={}] 转写完成：{} 句", task_id, len(transcripts))
            _update_status_fresh(task_id, "asr_running", 70, "asr")

        # ---------- Step 5/6 大模型语义解析 ----------
        db, task = _reacquire_db(task_id)
        _ensure_deadline(deadline)
        _check_cancelled(task_id)
        llm_start_pct = 5 if (db_transcripts or reused["transcripts"]) else 70

        # 先确保 transcripts 已落库：前端收到 llm|running 时即可拉到字幕，
        # 避免 ASR 完成后字幕卡片空白（transcripts 落库晚于 current_step 变化）
        transcripts_saved = False
        if not db_transcripts and not reused["transcripts"]:
            seq_to_id = persist.save_transcripts(
                db,
                task_id,
                task.course_id,
                transcripts,
                lecture_id=task.lecture_id,
                duration_sec=ctx.duration_sec,
            )
            logger.info("[task={}] 转写已落库：{} 句", task_id, len(transcripts))
            transcripts_saved = True

        _release_db(db)
        _update_status_fresh(task_id, "llm_running", llm_start_pct, "llm|running")
        failures: list[str] = []
        if reused["complete"]:
            logger.info("[task={}] Step 5/6 LLM（复用已落库结果）", task_id)
            _ensure_deadline(deadline)
            _check_cancelled(task_id)
            db, task = _reacquire_db(task_id)
            task_service.update_status(db, task_id, "llm_running", 98, "llm|running")
            kp = llm.link_source_transcripts(reused["keypoints"], transcripts)
            kp = platform_assets.align_keypoints(kp, ctx.zsd_items)
            persist.save_results(
                db,
                task_id,
                task.course_id,
                transcripts,
                kp,
                reused["summary"],
                reused["mindmap"],
                lecture_id=task.lecture_id,
                user_id=user_id,
            )
        else:
            missing_targets: list[str] = []
            if not reused["has_keypoints"]:
                missing_targets.append("keypoints")
            if not reused["has_summary"]:
                missing_targets.append("summary")
            if not reused["has_mindmap"]:
                missing_targets.append("mindmap")

            if len(missing_targets) < 3:
                # 部分复用：先保存转写（若上方尚未保存），再串行执行缺失的 LLM 子任务
                db, task = _reacquire_db(task_id)
                if not transcripts_saved and not db_transcripts and not reused["transcripts"]:
                    seq_to_id = persist.save_transcripts(
                        db,
                        task_id,
                        task.course_id,
                        transcripts,
                        lecture_id=task.lecture_id,
                        duration_sec=ctx.duration_sec,
                    )
                    logger.info("[task={}] 转写已落库：{} 句", task_id, len(transcripts))

                logger.info(
                    "[task={}] Step 5/6 LLM（部分复用，重新生成：{}）", task_id, missing_targets
                )
                llm_done = 0
                llm_total = len(missing_targets)
                for target in missing_targets:
                    _ensure_deadline(deadline)
                    _check_cancelled(task_id)
                    try:
                        _release_db(db)
                        llm_queue_pos = _step_enqueue("llm")
                        if llm_queue_pos > 0:
                            task_progress_store.update_progress(
                                task_id, "llm_running", llm_start_pct, f"llm|queued|{llm_queue_pos}"
                            )
                        result = llm.run_single_llm(
                            target,
                            transcripts,
                            course,
                            task.id,
                            cancel_check=lambda: _check_cancelled(task_id),
                            api_key=user_api_key,
                        )
                        _step_dequeue("llm")
                        db, task = _reacquire_db(task_id)
                        if target == "keypoints":
                            kp = llm.link_source_transcripts(result, transcripts)
                            kp = platform_assets.align_keypoints(kp, ctx.zsd_items)
                            persist.save_keypoints(
                                db,
                                task_id,
                                task.course_id,
                                kp,
                                seq_to_id,
                                lecture_id=task.lecture_id,
                                user_id=user_id,
                            )
                            logger.info("[task={}] 重点已落库：{} 条", task_id, len(kp))
                        elif target == "summary":
                            persist.save_summary(
                                db,
                                task_id,
                                task.course_id,
                                result,
                                lecture_id=task.lecture_id,
                                user_id=user_id,
                            )
                            logger.info("[task={}] 总结已落库", task_id)
                        elif target == "mindmap":
                            persist.save_mindmap(
                                db,
                                task_id,
                                task.course_id,
                                result,
                                lecture_id=task.lecture_id,
                                user_id=user_id,
                            )
                            logger.info("[task={}] 导图已落库", task_id)
                    except Exception as exc:  # noqa: BLE001
                        _step_dequeue("llm")
                        db, task = _reacquire_db(task_id)
                        failures.append(f"{target}: {str(exc)[:200]}")
                        logger.warning("[task={}] LLM 子任务 {} 失败：{}", task_id, target, exc)
                    llm_done += 1
                    pct = llm_start_pct + int((98 - llm_start_pct) * llm_done / llm_total)
                    task_service.update_status(
                        db, task_id, "llm_running", pct, f"llm|{target}|done|{llm_done}/{llm_total}"
                    )
            else:
                # 全部重新生成：LLM 在独立线程运行，与转写保存并行
                logger.info("[task={}] Step 5/6 LLM 语义解析（流水线重叠模式）", task_id)

                llm_results: dict[str, Any] = {}
                llm_failures: list[str] = []
                llm_error_box: list[BaseException | None] = [None]
                llm_done_event = threading.Event()

                llm_thread = threading.Thread(
                    target=_run_llm_async,
                    args=(
                        transcripts,
                        course,
                        task_id,
                        user_api_key,
                        llm_results,
                        llm_failures,
                        llm_error_box,
                        llm_done_event,
                        lambda: _check_cancelled(task_id),
                        llm_start_pct,
                    ),
                    daemon=True,
                )
                llm_thread.start()
                logger.info("[task={}] LLM 线程已启动", task_id)

                # 等待 LLM 线程完成（transcripts 已在上方落库）
                remaining_timeout = max(60, deadline - time.monotonic())
                llm_thread.join(timeout=remaining_timeout)

                if not llm_done_event.is_set():
                    raise StepError("LLM_TIMEOUT", "LLM 线程超时", step="orchestrator")
                if llm_error_box[0] is not None:
                    raise llm_error_box[0]

                _check_cancelled(task_id)

                # 保存 LLM 结果到数据库
                db, task = _reacquire_db(task_id)
                if "keypoints" in llm_results:
                    kp = llm.link_source_transcripts(llm_results["keypoints"], transcripts)
                    kp = platform_assets.align_keypoints(kp, ctx.zsd_items)
                    persist.save_keypoints(
                        db,
                        task_id,
                        task.course_id,
                        kp,
                        seq_to_id,
                        lecture_id=task.lecture_id,
                        user_id=user_id,
                    )
                    logger.info("[task={}] 重点已落库：{} 条", task_id, len(kp))
                if "summary" in llm_results:
                    persist.save_summary(
                        db,
                        task_id,
                        task.course_id,
                        llm_results["summary"],
                        lecture_id=task.lecture_id,
                        user_id=user_id,
                    )
                    logger.info("[task={}] 总结已落库", task_id)
                if "mindmap" in llm_results:
                    persist.save_mindmap(
                        db,
                        task_id,
                        task.course_id,
                        llm_results["mindmap"],
                        lecture_id=task.lecture_id,
                        user_id=user_id,
                    )
                    logger.info("[task={}] 导图已落库", task_id)

                failures = llm_failures
                task_service.update_status(db, task_id, "llm_running", 98, "llm|done")
        logger.info("[task={}] Step 5/6 LLM 完成", task_id)

        if failures:
            task_service.mark_failed(
                db, task_id, LLM_PARTIAL_FAIL, "部分解析失败：" + "；".join(failures)[:400]
            )
            logger.warning("[task={}] 部分解析失败，已完成的结果已落库：{}", task_id, failures)
            return

        _check_cancelled(task_id)
        logger.info("[task={}] Step 6/6 保存与完成", task_id)

        # 主任务完成：课件提取异步进行，进度通过 sub_progress 单独展示
        task_service.update_status(db, task_id, "succeeded", 100, "done")
        task.finished_at = datetime.now().replace(microsecond=0)
        db.commit()

        # 等待课件异步线程完成（超时 600s，课件失败不影响任务成功）
        if courseware_thread:
            courseware_thread.join(timeout=600)
            if courseware_thread.is_alive():
                logger.warning("[task={}] 课件提取超时，后台继续运行", task_id)

        if settings.cleanup_audio_after_task and audio_path:
            from app.core.cleanup import cleanup_audio_file

            cleanup_audio_file(audio_path)

    except Exception as exc:  # noqa: BLE001 - 失败隔离：只影响本任务
        # db 可能已在耗时步骤中释放，确保异常处理有可用 session
        try:
            db.rollback()
            db.close()
        except Exception:  # noqa: BLE001
            pass
        db = SessionLocal()
        current = db.get(ParseTask, task_id)
        if current:
            db.refresh(current)
        is_cancelled = (
            current is not None and current.status == "failed" and current.error_code == "CANCELLED"
        ) or (isinstance(exc, StepError) and exc.code == "CANCELLED")
        if is_cancelled:
            logger.info("[task={}] 用户取消", task_id)
        else:
            logger.exception("[task={}] 流水线失败", task_id)
            task_service.mark_failed(db, task_id, error_code_for(exc), error_message_for(exc))
    finally:
        task_progress_store.cleanup(task_id)
        try:
            db.close()
        except Exception:  # noqa: BLE001
            pass


# --------------------------------------------------------------------------- #
# 内部工具
# --------------------------------------------------------------------------- #
def _run_llm_async(
    transcripts: list[dict],
    course: Course,
    task_id: int,
    api_key: str | None,
    results: dict[str, Any],
    failures: list[str],
    error_box: list[BaseException | None],
    done: threading.Event,
    cancel_check: Callable[[], None] | None,
    llm_start_pct: int,
) -> None:
    """LLM 异步执行（独立线程，只做 API 调用，不做 db 操作）。

    与转写保存并行运行：LLM 只需要 transcripts 列表（内存中的），
    不需要 db session 或 seq_to_id。结果通过线程安全字典 results 收集，
    失败项通过 failures 列表收集，完成后设置 done 事件。
    进度通过 task_progress_store（内存，线程安全）更新。
    """
    try:
        llm_done_count = 0
        llm_total = 3

        def _on_result(key: str, result: Any) -> None:
            nonlocal llm_done_count
            results[key] = result
            llm_done_count += 1
            pct = llm_start_pct + int((98 - llm_start_pct) * llm_done_count / llm_total)
            task_progress_store.update_progress(
                task_id, "llm_running", pct, f"llm|{key}|{llm_done_count}/{llm_total}"
            )
            logger.info(
                "[task={}] LLM 子任务 {} 完成 ({}/{})",
                task_id,
                key,
                llm_done_count,
                llm_total,
            )

        llm_queue_pos = _step_enqueue("llm")
        if llm_queue_pos > 0:
            task_progress_store.update_progress(
                task_id, "llm_running", llm_start_pct, f"llm|queued|{llm_queue_pos}"
            )
        _, _, _, fails = llm.run_llm(
            transcripts,
            course,
            task_id,
            cancel_check=cancel_check,
            on_result=_on_result,
            api_key=api_key,
        )
        _step_dequeue("llm")
        failures.extend(fails)
    except StepError as exc:
        _step_dequeue("llm")
        if exc.code != "CANCELLED":
            error_box[0] = exc
            logger.exception("[task={}] LLM 线程异常", task_id)
    except Exception as exc:  # noqa: BLE001
        _step_dequeue("llm")
        error_box[0] = exc
        logger.exception("[task={}] LLM 线程异常", task_id)
    finally:
        done.set()


def _start_courseware_thread(
    db: Session,
    task: ParseTask,
    ctx: CourseContext,
) -> threading.Thread | None:
    """启动课件异步提取线程。返回 None 表示无需提取（已有课件页或条件不满足）。

    主线程在 db 中检查已有课件页后启动线程；线程内部使用独立 db Session，
    通过 task_progress_store.update_sub_progress 更新子进度，不影响主进度。
    """
    if not task.lecture_id:
        logger.info("[task={}] 课件页提取跳过：任务无 lecture_id", task.id)
        return None

    existing_pages = (
        db.query(CoursewarePage).filter(CoursewarePage.lecture_id == task.lecture_id).count()
    )
    if existing_pages > 0:
        logger.info("[task={}] 已有课件页 {} 页，跳过课件页提取", task.id, existing_pages)
        return None

    thread = threading.Thread(
        target=_run_courseware_async,
        args=(
            task.id,
            task.course_id,
            task.lecture_id,
            ctx.vga_stream_url,
            ctx.duration_sec,
            ctx.course.source,
            ctx.course.platform_c_id,
            task.initiated_by,
        ),
        daemon=True,
    )
    thread.start()
    logger.info("[task={}] 课件异步提取线程已启动", task.id)
    return thread


def _run_courseware_async(
    task_id: int,
    course_id: int,
    lecture_id: int | None,
    vga_stream_url: str | None,
    duration_sec: int | None,
    course_source: str,
    platform_c_id: int | None,
    initiated_by: str | None,
) -> None:
    """课件异步提取（独立 db Session，独立子进度，失败不影响主任务）。

    与主流程并行运行：课件只需要视频 URL，与音频提取/ASR/LLM 互不依赖。
    进度通过 task_progress_store.update_sub_progress 更新，不覆盖主进度。
    """
    db: Session = SessionLocal()
    try:
        if not lecture_id:
            logger.info("[task={}] 课件页提取跳过：任务无 lecture_id", task_id)
            return

        # 双重检查：已有课件页则跳过（主线程检查后可能被其他线程写入）
        existing_pages = (
            db.query(CoursewarePage).filter(CoursewarePage.lecture_id == lecture_id).count()
        )
        if existing_pages > 0:
            logger.info("[task={}] 已有课件页 {} 页，跳过课件页提取", task_id, existing_pages)
            return

        lecture = db.get(Lecture, lecture_id)
        if not lecture:
            logger.warning("[task={}] 课件页提取跳过：lecture 不存在", task_id)
            return

        vga_url = vga_stream_url

        # vga_stream_url 缺失时，尝试通过平台 API 重新获取
        if not vga_url:
            if course_source != "platform":
                # 上传视频：直接用本地视频文件抽帧
                if lecture.video_url:
                    vga_url = lecture.video_url
                    logger.info(
                        "[task={}] 非平台课程，使用本地视频文件提取课件页：{}",
                        task_id,
                        vga_url[:80],
                    )
                else:
                    logger.warning(
                        "[task={}] COURSEWARE_STREAM_MISSING：上传视频无 video_url，跳过课件页提取",
                        task_id,
                    )
                    return
            elif not lecture.platform_replay_id:
                logger.warning(
                    "[task={}] COURSEWARE_STREAM_MISSING："
                    "课件流地址缺失且无平台回放信息，跳过课件页提取",
                    task_id,
                )
                return
            elif not platform_c_id:
                logger.warning(
                    "[task={}] COURSEWARE_STREAM_MISSING："
                    "课件流地址缺失且课程无平台 cId，跳过课件页提取",
                    task_id,
                )
                return
            else:
                user = db.get(User, initiated_by) if initiated_by else None
                if not user or not user.platform_cookies:
                    logger.warning(
                        "[task={}] COURSEWARE_STREAM_MISSING："
                        "课件流地址缺失且无平台登录凭证，跳过课件页提取",
                        task_id,
                    )
                    return

                try:
                    cookies = _normalize_cookies(json.loads(user.platform_cookies))
                    replay_id = int(lecture.platform_replay_id)
                    logger.info(
                        "[task={}] vga_stream_url 缺失，重新获取 course_id={} replay_id={}",
                        task_id,
                        course_id,
                        replay_id,
                    )
                    db.commit()
                    stream_map, extracted_uid = asyncio.run(
                        platform.get_stream_map_via_browser(
                            cookies, replay_id, user.ve_user_id, platform_c_id
                        )
                    )
                    vga_url = (
                        stream_map.get("vgaStreamHlsUrl")
                        or stream_map.get("vgaStreamUrl")
                        or ""
                    )
                    if not vga_url:
                        logger.warning(
                            "[task={}] COURSEWARE_STREAM_MISSING："
                            "重新获取后仍无 vga 流，跳过课件页提取",
                            task_id,
                        )
                        return

                    lecture.vga_stream_url = vga_url[:1024]
                    if extracted_uid and user.ve_user_id != extracted_uid:
                        user.ve_user_id = extracted_uid
                    db.commit()
                    logger.info("[task={}] vga_stream_url 重新获取成功", task_id)
                except Exception as exc:
                    logger.warning(
                        "[task={}] COURSEWARE_STREAM_MISSING："
                        "重新获取 vga 流失败，跳过课件页提取：{}",
                        task_id,
                        exc,
                    )
                    return

        duration = float(duration_sec or 0)
        cw_queue_pos = _step_enqueue("courseware")
        if cw_queue_pos > 0:
            task_progress_store.update_sub_progress(
                task_id, "courseware", "queued", 0, f"courseware|queued|{cw_queue_pos}"
            )
        try:
            with _courseware_slots:
                _step_dequeue("courseware")
                try:
                    task_progress_store.update_sub_progress(
                        task_id, "courseware", "courseware_running", 0, "courseware|frame"
                    )

                    def _on_courseware_progress(
                        phase: str, current: int = 0, total: int = 0, pages: int = 0,
                    ):
                        if task_progress_store.is_cancelled(task_id):
                            raise StepError("CANCELLED", "用户取消", step="orchestrator")
                        if phase == "frame":
                            pct = 5
                            detail = "courseware|frame"
                        elif phase == "phash":
                            pct = 5 + int(15 * current / max(1, total))
                            detail = f"courseware|phash|{current}/{total}"
                        elif phase == "detect":
                            pct = 25
                            detail = f"courseware|detect|{pages}"
                        elif phase == "dedup":
                            pct = 30
                            detail = f"courseware|dedup|{pages}"
                        elif phase == "save":
                            pct = 30 + int(65 * current / max(1, total))
                            detail = f"courseware|save|{current}/{total}"
                        else:
                            return
                        task_progress_store.update_sub_progress(
                            task_id, "courseware", "courseware_running", pct, detail
                        )

                    def _courseware_cancel() -> None:
                        _check_cancelled(task_id)

                    pages = courseware.extract_courseware_pages(
                        vga_url,
                        lecture.platform_replay_id,
                        duration,
                        progress_callback=_on_courseware_progress,
                        task_id=task_id,
                        cancel_check=_courseware_cancel,
                    )
                    if pages:
                        persist.save_courseware_pages(db, task_id, course_id, lecture_id, pages)
                        logger.info("[task={}] 课件页已落库：{} 页", task_id, len(pages))
                    else:
                        logger.info("[task={}] 课件页提取完成但无有效页面", task_id)

                    task_progress_store.update_sub_progress(
                        task_id, "courseware", "succeeded", 100, "courseware|done"
                    )
                except Exception as exc:  # noqa: BLE001 - 课件失败不影响主结果
                    logger.warning(
                        "[task={}] COURSEWARE_EXTRACT_FAIL：课件页提取失败，不影响任务成功：{}",
                        task_id,
                        exc,
                    )
                    task_progress_store.update_sub_progress(
                        task_id, "courseware", "failed", 0, "courseware|error"
                    )
        except Exception as exc:  # noqa: BLE001
            _step_dequeue("courseware")
            logger.warning("[task={}] 课件异步提取异常：{}", task_id, exc)
            task_progress_store.update_sub_progress(
                task_id, "courseware", "failed", 0, "courseware|error"
            )
    finally:
        task_progress_store.clear_sub_progress(task_id, "courseware")
        db.close()



def _run_courseware_step(
    db: Session, task: ParseTask, ctx: CourseContext, start_pct: int = 65
) -> None:
    """课件页提取步骤（M4）。非阻塞：失败只记 warning，不影响任务成功状态。

    已有课件页时跳过提取；课件流缺失时尝试通过平台 API 重新获取；
    提取失败记 COURSEWARE_EXTRACT_FAIL。
    使用 courseware_running 状态，进度区间 start_pct→88%，带子进度。
    """
    if task.lecture_id:
        existing_pages = (
            db.query(CoursewarePage).filter(CoursewarePage.lecture_id == task.lecture_id).count()
        )
        if existing_pages > 0:
            logger.info("[task={}] 已有课件页 {} 页，跳过课件页提取", task.id, existing_pages)
            return

    vga_url = ctx.vga_stream_url

    # vga_stream_url 缺失时，非平台课程直接用上传视频文件抽帧
    if not vga_url:
        lecture = db.get(Lecture, task.lecture_id) if task.lecture_id else None
        if not lecture:
            logger.warning(
                "[task={}] COURSEWARE_STREAM_MISSING：lecture 不存在，跳过课件页提取", task.id
            )
            return

        course = ctx.course
        if course.source != "platform":
            # 上传视频：直接用本地视频文件抽帧，无需 VGA 流
            if lecture.video_url:
                vga_url = lecture.video_url
                logger.info(
                    "[task={}] 非平台课程，使用本地视频文件提取课件页：{}", task.id, vga_url[:80]
                )
            else:
                logger.warning(
                    "[task={}] COURSEWARE_STREAM_MISSING：上传视频无 video_url，跳过课件页提取",
                    task.id,
                )
                return
        elif not lecture.platform_replay_id:
            logger.warning(
                "[task={}] COURSEWARE_STREAM_MISSING："
                "课件流地址缺失且无平台回放信息，跳过课件页提取",
                task.id,
            )
            return
        elif not course.platform_c_id:
            logger.warning(
                "[task={}] COURSEWARE_STREAM_MISSING："
                "课件流地址缺失且课程无平台 cId，跳过课件页提取",
                task.id,
            )
            return
        else:
            user = db.get(User, task.initiated_by) if task.initiated_by else None
            if not user or not user.platform_cookies:
                logger.warning(
                    "[task={}] COURSEWARE_STREAM_MISSING："
                    "课件流地址缺失且无平台登录凭证，跳过课件页提取",
                    task.id,
                )
                return

            try:
                cookies = _normalize_cookies(json.loads(user.platform_cookies))
                replay_id = int(lecture.platform_replay_id)
                logger.info(
                    "[task={}] vga_stream_url 缺失，重新获取 course_id={} replay_id={}",
                    task.id,
                    course.id,
                    replay_id,
                )
                db.commit()  # 释放连接，避免平台 API 调用期间持有连接池资源
                stream_map, extracted_uid = asyncio.run(
                    platform.get_stream_map_via_browser(
                        cookies, replay_id, user.ve_user_id, course.platform_c_id
                    )
                )
                vga_url = stream_map.get("vgaStreamHlsUrl") or stream_map.get("vgaStreamUrl") or ""
                if not vga_url:
                    logger.warning(
                        "[task={}] COURSEWARE_STREAM_MISSING："
                        "重新获取后仍无 vga 流，跳过课件页提取",
                        task.id,
                    )
                    return

                lecture.vga_stream_url = vga_url[:1024]
                if extracted_uid and user.ve_user_id != extracted_uid:
                    user.ve_user_id = extracted_uid
                db.commit()
                logger.info("[task={}] vga_stream_url 重新获取成功", task.id)
            except Exception as exc:
                logger.warning(
                    "[task={}] COURSEWARE_STREAM_MISSING：重新获取 vga 流失败，跳过课件页提取：{}",
                    task.id,
                    exc,
                )
                return

    if not task.lecture_id:
        logger.warning("[task={}] 课件页提取跳过：任务无 lecture_id", task.id)
        return

    lecture = db.get(Lecture, task.lecture_id)
    if not lecture:
        logger.warning("[task={}] 课件页提取跳过：lecture 不存在", task.id)
        return

    duration = float(ctx.duration_sec or 0)
    try:
        task_service.update_status(db, task.id, "courseware_running", start_pct, "courseware|frame")

        _courseware_last_sync = [0.0]

        def _on_courseware_progress(phase: str, current: int = 0, total: int = 0, pages: int = 0):
            if task_progress_store.is_cancelled(task.id):
                raise StepError("CANCELLED", "用户取消", step="orchestrator")
            if phase == "frame":
                pct = start_pct + 2
                detail = "courseware|frame"
            elif phase == "phash":
                pct = start_pct + 2 + int(3 * current / max(1, total))
                detail = f"courseware|phash|{current}/{total}"
            elif phase == "detect":
                pct = start_pct + 5
                detail = f"courseware|detect|{pages}"
            elif phase == "dedup":
                pct = start_pct + 7
                detail = f"courseware|dedup|{pages}"
            elif phase == "save":
                pct = start_pct + 7 + int(3 * current / max(1, total))
                detail = f"courseware|save|{current}/{total}"
            else:
                return
            _throttled_status_update(
                task.id, "courseware_running", pct, detail, _courseware_last_sync
            )

        pages = courseware.extract_courseware_pages(
            vga_url,
            lecture.platform_replay_id,
            duration,
            progress_callback=_on_courseware_progress,
            task_id=task.id,
        )
        if pages:
            persist.save_courseware_pages(db, task.id, task.course_id, task.lecture_id, pages)
            logger.info("[task={}] 课件页已落库：{} 页", task.id, len(pages))
        else:
            logger.info("[task={}] 课件页提取完成但无有效页面", task.id)
    except Exception as exc:  # noqa: BLE001 - 课件失败不影响主结果
        logger.warning(
            "[task={}] COURSEWARE_EXTRACT_FAIL：课件页提取失败，不影响任务成功：{}", task.id, exc
        )


def _parse_out_time(out_time: str) -> float:
    """解析 ffmpeg out_time（HH:MM:SS.us）为秒数。"""
    try:
        parts = out_time.split(":")
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        return float(out_time)
    except (ValueError, IndexError):
        return 0.0


def _ensure_deadline(deadline: float) -> None:
    if time.monotonic() > deadline:
        raise StepError(
            "TOTAL_TIMEOUT",
            f"任务整体超时（TASK_TOTAL_TIMEOUT={settings.task_total_timeout}s）",
            step="orchestrator",
        )


def _check_cancelled(task_id: int) -> None:
    """任务被取消后，流水线在阶段切换处主动检查并退出。

    通过内存标志检查，不查数据库，避免在耗时操作期间持有连接。
    """
    if task_progress_store.is_cancelled(task_id):
        raise StepError("CANCELLED", "任务已被取消", step="orchestrator")


# 进度回调写 db 的最小间隔（秒）：间隔内只写内存，超时才写 db
_DB_SYNC_INTERVAL = 5.0


def _throttled_status_update(
    task_id: int,
    status: str,
    progress: int,
    current_step: str,
    last_sync: list[float],
) -> None:
    """节流写 db：距上次写 db 超过 _DB_SYNC_INTERVAL 秒才写，否则只写内存。

    使用独立短生命周期 session，避免在耗时步骤期间持有主 session 的连接。
    """
    now = time.monotonic()
    if now - last_sync[0] >= _DB_SYNC_INTERVAL:
        _update_status_fresh(task_id, status, progress, current_step)
        last_sync[0] = now
    else:
        task_progress_store.update_progress(task_id, status, progress, current_step)


def _update_status_fresh(
    task_id: int, status: str, progress: int, current_step: str
) -> None:
    """使用独立短生命周期 session 更新任务状态。"""
    db = SessionLocal()
    try:
        task_service.update_status(db, task_id, status, progress, current_step)
    finally:
        db.close()


def _release_db(db: Session) -> None:
    """提交并关闭 db session，归还连接到连接池。"""
    db.commit()
    db.close()


def _reacquire_db(task_id: int) -> tuple[Session, ParseTask]:
    """重新获取 db session 和 task 对象。"""
    db = SessionLocal()
    task = db.get(ParseTask, task_id)
    return db, task


def _validate_audio(path: Path) -> bool:
    """用 ffprobe 校验音频文件是否完整（可读取时长）。"""
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        return result.returncode == 0 and float(result.stdout.strip()) > 0
    except Exception:
        return False


def _reuse_cached(path: str | None) -> str | None:
    """缓存文件仍存在且完整则复用，跳过下载/音频提取（docs/05:115）。"""
    if not path:
        return None
    candidate = Path(path)
    try:
        if candidate.is_file() and candidate.stat().st_size > 0:
            if _validate_audio(candidate):
                logger.info("[pipeline] 复用缓存文件：{}", candidate)
                return str(candidate)
            logger.warning("[pipeline] 缓存文件不完整，删除并重新下载：{}", candidate)
            candidate.unlink(missing_ok=True)
    except OSError as exc:
        logger.warning("[pipeline] 缓存文件不可用（{}），重新生成", exc)
    return None


def _find_audio_by_replay_id(replay_id: str) -> str | None:
    """按 replay_id 查找已下载的音频文件，实现跨任务复用。"""
    candidate = Path(settings.audio_cache_dir) / f"{replay_id}.flac"
    try:
        if candidate.is_file() and candidate.stat().st_size > 0:
            if _validate_audio(candidate):
                logger.info("[pipeline] 复用 replay_id 音频文件：{}", candidate)
                return str(candidate)
            logger.warning("[pipeline] replay_id 音频文件不完整，删除并重新下载：{}", candidate)
            candidate.unlink(missing_ok=True)
    except OSError:
        pass
    return None


def _resolve_transcripts(
    ctx: CourseContext,
    audio_path: str,
    task_id: int,
    db: Session = None,
    tid: int = None,
    asr_start_pct: int = 35,
    asr_range: int = 35,
    api_key: str | None = None,
) -> list[dict]:
    """平台 VTT 覆盖足够时直接使用，否则调用 ASR（docs/01:948）。"""
    duration = ctx.duration_sec or 0
    if ctx.vtt_sentences:
        coverage = platform_assets.vtt_coverage(ctx.vtt_sentences, duration)
        if coverage >= settings.vtt_min_coverage:
            logger.info(
                "[pipeline] 使用平台字幕 {} 句（覆盖 {:.0%}），跳过 ASR",
                len(ctx.vtt_sentences),
                coverage,
            )
            return list(ctx.vtt_sentences)
        logger.warning(
            "[pipeline] 平台字幕覆盖仅 {:.0%}（阈值 {:.0%}），改用 ASR 生成",
            coverage,
            settings.vtt_min_coverage,
        )

    _asr_last_sync = [0.0]

    def on_progress(current, total, msg):
        if task_progress_store.is_cancelled(tid):
            raise StepError("CANCELLED", "用户取消", step="orchestrator")
        pct = asr_start_pct + int(asr_range * current / max(1, total))
        detail = f"asr|{current}/{total}|{msg or ''}"
        _throttled_status_update(tid, "asr_running", pct, detail, _asr_last_sync)
        logger.info("[task={}] ASR 进度 {}/{} ({}%)", tid, current, total, pct)

    resolved_key = api_key or settings.siliconflow_api_key
    asr_queue_pos = _step_enqueue("asr")
    if asr_queue_pos > 0:
        _throttled_status_update(
            tid, "asr_running", asr_start_pct,
            f"asr|queued|{asr_queue_pos}", _asr_last_sync,
        )
    try:
        with _get_asr_semaphore(resolved_key):
            _step_dequeue("asr")
            return asr.run_asr(
                audio_path, task_id, on_progress, cancel_check=lambda: _check_cancelled(tid),
                api_key=api_key,
            )
    except BaseException:
        _step_dequeue("asr")
        raise



def _load_existing_results(db: Session, task: ParseTask) -> dict:
    """加载已有结果，实现"从失败步骤继续"或"只执行缺失步骤"。

    查询按 lecture_id + user_id（而非 task_id），使得即使创建新任务，
    也能复用同一 lecture 下同一用户已落库的 LLM 结果。
    """
    empty = {
        "transcripts": [],
        "keypoints": [],
        "summary": {},
        "mindmap": {},
        "has_keypoints": False,
        "has_summary": False,
        "has_mindmap": False,
        "complete": False,
    }

    if not task.lecture_id:
        return empty

    transcript_rows = (
        db.query(Transcript)
        .filter(Transcript.lecture_id == task.lecture_id)
        .order_by(Transcript.start_sec)
        .all()
    )
    if not transcript_rows:
        return empty

    user_id = task.initiated_by
    keypoint_rows = (
        db.query(Keypoint)
        .filter(Keypoint.lecture_id == task.lecture_id, Keypoint.user_id == user_id)
        .order_by(Keypoint.timestamp_sec)
        .all()
    )
    summary_row = (
        db.query(Summary)
        .filter(Summary.lecture_id == task.lecture_id, Summary.user_id == user_id)
        .order_by(Summary.generated_at.desc())
        .first()
    )
    mindmap_row = (
        db.query(Mindmap)
        .filter(Mindmap.lecture_id == task.lecture_id, Mindmap.user_id == user_id)
        .order_by(Mindmap.generated_at.desc())
        .first()
    )

    has_kp = bool(keypoint_rows)
    has_sm = bool(summary_row)
    has_mm = bool(mindmap_row)

    logger.info(
        "[task={}] 复用已有结果（lecture={} user={}）：转写 {} 句 / 重点 {} / 总结 {} / 导图 {}",
        task.id,
        task.lecture_id,
        user_id,
        len(transcript_rows),
        has_kp,
        has_sm,
        has_mm,
    )

    return {
        "transcripts": [_transcript_to_dict(row) for row in transcript_rows],
        "keypoints": [_keypoint_to_dict(row) for row in keypoint_rows],
        "summary": _summary_to_dict(summary_row),
        "mindmap": _mindmap_to_dict(mindmap_row),
        "has_keypoints": has_kp,
        "has_summary": has_sm,
        "has_mindmap": has_mm,
        "complete": has_kp and has_sm and has_mm,
    }


def _transcript_to_dict(row: Transcript) -> dict:
    return {
        "text": row.text,
        "start_sec": row.start_sec,
        "end_sec": row.end_sec,
        "source_model": row.source_model,
    }


def _keypoint_to_dict(row: Keypoint) -> dict:
    return {
        "title": row.title,
        "category": row.category,
        "summary": row.summary,
        "timestamp_sec": row.timestamp_sec,
        "source_model": row.source_model,
    }


def _summary_to_dict(row: Summary | None) -> dict:
    if row is None:
        return {}
    return {
        "overview": row.overview,
        "chapter_points": _loads(row.chapter_points),
        "key_details": _loads(row.key_details),
        "review_hints": _loads(row.review_hints),
    }


def _mindmap_to_dict(row: Mindmap | None) -> dict:
    if row is None:
        return {}
    return {"root_topic": row.root_topic, "nodes": _loads(row.nodes)}


def _loads(value: str | None) -> list:
    if not value:
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else [parsed]


# --------------------------------------------------------------------------- #
# 单项重新生成（transcript / keypoints / summary / mindmap）
# --------------------------------------------------------------------------- #
def run_regeneration(task_id: int, target: str) -> None:
    """单独重新生成某一项（字幕/重点/总结/导图）。

    - target="transcript"：查找已有音频 → ASR → 保存字幕
    - target="keypoints"/"summary"/"mindmap"：加载已有字幕 → LLM → 保存结果
      若字幕不存在则先级联触发字幕重新生成
    """
    db: Session = SessionLocal()
    try:
        task = db.get(ParseTask, task_id)
    except Exception:
        db.close()
        raise
    if not task:
        logger.error("[task={}] 任务不存在", task_id)
        db.close()
        return

    # 初始化内存进度快照，供 SSE 和取消检查使用
    from app.schemas.task import TaskOut

    task_progress_store.init_snapshot(
        task_id, TaskOut.model_validate(task).model_dump(mode="json")
    )

    try:
        task.started_at = datetime.now().replace(microsecond=0)
        db.commit()

        lecture = db.get(Lecture, task.lecture_id) if task.lecture_id else None
        course = db.get(Course, task.course_id)
        if not lecture or not course:
            raise StepError("INVALID_INPUT", "缺少 lecture 或 course", step="orchestrator")

        # 获取用户自定义 API Key（为空则回退到全局 .env 配置）
        user = db.get(User, task.initiated_by) if task.initiated_by else None
        user_api_key = user.siliconflow_api_key if user else None

        # 释放 db session，辅助函数内部自行管理 db session
        _release_db(db)

        if target == "transcript":
            _regenerate_transcript(task, lecture, course, api_key=user_api_key)
        elif target in ("keypoints", "summary", "mindmap"):
            # 没有字幕时先级联生成字幕（进度区间：音频0-30%，ASR 30-60%，LLM 60-95%）
            db_check = SessionLocal()
            has_transcripts = (
                db_check.query(Transcript)
                .filter(Transcript.lecture_id == lecture.id)
                .first() is not None
            )
            db_check.close()
            if not has_transcripts:
                logger.info("[task={}] 字幕不存在，先重新生成字幕", task_id)
                _regenerate_transcript(
                    task, lecture, course,
                    audio_end_pct=30, asr_end_pct=60, api_key=user_api_key,
                )
                _regenerate_llm_item(
                    task, lecture, course, target,
                    llm_start_pct=60, api_key=user_api_key,
                )
            else:
                _regenerate_llm_item(task, lecture, course, target, api_key=user_api_key)
        elif target == "courseware":
            _regenerate_courseware(task, lecture, course)
        else:
            raise StepError("INVALID_INPUT", f"未知的重新生成目标：{target}", step="orchestrator")

        _check_cancelled(task_id)
        db, task = _reacquire_db(task_id)
        task_service.update_status(db, task_id, "succeeded", 100, "done")
        task.finished_at = datetime.now().replace(microsecond=0)
        db.commit()
    except Exception as exc:  # noqa: BLE001
        # db 可能已在耗时步骤中释放，确保异常处理有可用 session
        try:
            db.rollback()
            db.close()
        except Exception:  # noqa: BLE001
            pass
        db = SessionLocal()
        current = db.get(ParseTask, task_id)
        if current:
            db.refresh(current)
        is_cancelled = (
            current is not None and current.status == "failed" and current.error_code == "CANCELLED"
        ) or (isinstance(exc, StepError) and exc.code == "CANCELLED")
        if is_cancelled:
            logger.info("[task={}] 用户取消", task_id)
        else:
            logger.exception("[task={}] 重新生成失败", task_id)
            task_service.mark_failed(db, task_id, error_code_for(exc), error_message_for(exc))
    finally:
        task_progress_store.cleanup(task_id)
        try:
            db.close()
        except Exception:  # noqa: BLE001
            pass


def _regenerate_transcript(
    task: ParseTask,
    lecture: Lecture,
    course: Course,
    audio_end_pct: int = 50,
    asr_end_pct: int = 95,
    api_key: str | None = None,
) -> None:
    """重新生成字幕：查找已有音频 → 下载音频（若需要）→ ASR → 保存字幕。

    进度区间：音频提取 0→audio_end_pct%，ASR audio_end_pct→asr_end_pct%，保存 asr_end_pct→100%。
    级联生成 LLM 时传入更小的区间，为后续 LLM 步骤留出进度空间。
    内部自行管理 db session，在耗时步骤（音频下载/ASR）期间释放连接。
    """
    audio_id = lecture.platform_replay_id
    task_id = task.id

    # 1. 查找已有音频（先检查 task.audio_cache_path，再检查 replay_id 命名）
    audio_path = _reuse_cached(task.audio_cache_path) or _find_audio_by_replay_id(audio_id)

    # 2. 没有音频则下载
    if not audio_path:
        if not lecture.video_url:
            raise StepError(
                "VIDEO_URL_MISSING",
                "缺少视频地址，无法下载音频。请先播放回放以获取视频流",
                step="download_audio",
            )
        _update_status_fresh(task_id, "extracting_audio", 0, "audio")
        logger.info("[task={}] 重新生成字幕：下载音频", task_id)

        _regen_audio_last_sync = [0.0]

        def _on_audio_progress(out_time: str, speed: str, size_kb: int, total_sec: float = 0):
            if task_progress_store.is_cancelled(task_id):
                raise StepError("CANCELLED", "用户取消", step="orchestrator")
            detail = f"audio|{out_time}|{speed}x|{size_kb}KB"
            out_sec = _parse_out_time(out_time)
            if total_sec > 0:
                sub_pct = min(audio_end_pct, int(out_sec / total_sec * audio_end_pct))
            else:
                sub_pct = min(audio_end_pct, int(out_sec / 3600 * audio_end_pct))
            _throttled_status_update(
                task_id, "extracting_audio", sub_pct, detail, _regen_audio_last_sync
            )

        with _audio_slots:
            audio_path = (
                download.download_audio_from_url(
                    lecture.video_url,
                    task_id,
                    audio_id=audio_id,
                    progress_callback=_on_audio_progress,
                )
                if lecture.video_url.startswith(("http://", "https://"))
                else download.extract_audio_from_local_file(
                    lecture.video_url,
                    task_id,
                    audio_id=audio_id,
                    progress_callback=_on_audio_progress,
                )
            )
        # 下载完成后重新获取 db 保存 audio_cache_path
        db, task = _reacquire_db(task_id)
        task.audio_cache_path = audio_path
        db.commit()
        _release_db(db)
        logger.info("[task={}] 音频下载完成：{}", task_id, audio_path)

    _update_status_fresh(task_id, "extracting_audio", audio_end_pct, "audio")

    # 3. ASR 转写（不需要 db）
    _update_status_fresh(task_id, "asr_running", audio_end_pct, "asr")
    ctx = CourseContext(
        course=course,
        video_url=lecture.video_url,
        duration_sec=lecture.duration_sec,
    )
    asr_range = asr_end_pct - audio_end_pct
    transcripts = _resolve_transcripts(
        ctx,
        audio_path,
        task_id,
        None,
        task_id,
        asr_start_pct=audio_end_pct,
        asr_range=asr_range,
        api_key=api_key,
    )
    logger.info("[task={}] ASR 完成：{} 句", task_id, len(transcripts))
    _update_status_fresh(task_id, "asr_running", asr_end_pct, "asr")

    # 4. 保存字幕（需要 db）
    db, task = _reacquire_db(task_id)
    persist.save_transcripts(
        db,
        task_id,
        task.course_id,
        transcripts,
        lecture_id=task.lecture_id,
        duration_sec=ctx.duration_sec,
    )
    logger.info("[task={}] 字幕已落库：{} 句", task_id, len(transcripts))
    _update_status_fresh(task_id, "persisting", asr_end_pct, "persist")
    _release_db(db)


def _regenerate_llm_item(
    task: ParseTask,
    lecture: Lecture,
    course: Course,
    target: str,
    llm_start_pct: int = 0,
    api_key: str | None = None,
) -> None:
    """重新生成单个 LLM 子任务（keypoints/summary/mindmap）。

    进度区间：LLM llm_start_pct→95%，保存 95→100%。
    级联生成（先字幕再LLM）时传入 llm_start_pct>0。
    内部自行管理 db session，在 LLM 调用期间释放连接。
    """
    task_id = task.id
    user_id = task.initiated_by

    # 1. 加载已有字幕（需要 db）
    db, task = _reacquire_db(task_id)
    transcript_rows = (
        db.query(Transcript)
        .filter(Transcript.lecture_id == lecture.id)
        .order_by(Transcript.start_sec)
        .all()
    )
    if not transcript_rows:
        _release_db(db)
        raise StepError("TRANSCRIPT_MISSING", "字幕不存在，无法生成解析结果", step="llm")

    transcripts = [_transcript_to_dict(r) for r in transcript_rows]
    seq_to_id = {i: r.id for i, r in enumerate(transcript_rows)}
    logger.info("[task={}] 加载已有字幕 {} 句", task_id, len(transcripts))
    _release_db(db)

    # 2. 运行单个 LLM 子任务（不需要 db）
    llm_queue_pos = _step_enqueue("llm")
    if llm_queue_pos > 0:
        task_progress_store.update_progress(
            task_id, "llm_running", llm_start_pct, f"llm|queued|{llm_queue_pos}"
        )
    try:
        result = llm.run_single_llm(
            target,
            transcripts,
            course,
            task_id,
            cancel_check=lambda: _check_cancelled(task_id),
            api_key=api_key,
        )
    except BaseException:
        _step_dequeue("llm")
        raise
    _step_dequeue("llm")

    # 3. 保存结果（需要 db）
    db, task = _reacquire_db(task_id)
    if target == "keypoints":
        persist.save_keypoints(
            db,
            task_id,
            task.course_id,
            result,
            seq_to_id,
            lecture_id=task.lecture_id,
            user_id=user_id,
        )
        logger.info("[task={}] 重点已落库：{} 条", task_id, len(result))
    elif target == "summary":
        persist.save_summary(
            db,
            task_id,
            task.course_id,
            result,
            lecture_id=task.lecture_id,
            user_id=user_id,
        )
        logger.info("[task={}] 总结已落库", task_id)
    elif target == "mindmap":
        persist.save_mindmap(
            db,
            task_id,
            task.course_id,
            result,
            lecture_id=task.lecture_id,
            user_id=user_id,
        )
        logger.info("[task={}] 导图已落库", task_id)

    _update_status_fresh(task_id, "llm_running", 95, f"llm|{target}|done|1/1")
    _update_status_fresh(task_id, "persisting", 95, "persist")
    _release_db(db)


def _normalize_cookies(raw: list | dict) -> list[dict]:
    """将旧格式 cookie dict 规范化为完整 cookie 对象 list。"""
    if isinstance(raw, list):
        return raw
    return [{"name": k, "value": v, "domain": ".bjtu.edu.cn", "path": "/"} for k, v in raw.items()]


def _regenerate_courseware(
    task: ParseTask,
    lecture: Lecture,
    course: Course,
) -> None:
    """重新生成课件页：从 vga_stream_url 重新抽帧提取。

    进度区间：courseware_running 0→95%，persisting 95→100%。
    若 vga_stream_url 缺失，先通过平台 API 重新获取。
    内部自行管理 db session，在课件提取期间释放连接。
    """
    task_id = task.id
    vga_url = lecture.vga_stream_url

    # 1. vga_stream_url 缺失时通过平台 API 重新获取（需要 db）
    if not vga_url:
        if not course.platform_c_id:
            raise StepError(
                "NO_VGA_STREAM", "课件流地址缺失，且课程无平台信息，无法重新获取", step="courseware"
            )

        db, task = _reacquire_db(task_id)
        user = db.get(User, task.initiated_by) if task.initiated_by else None
        if not user or not user.platform_cookies:
            _release_db(db)
            raise StepError(
                "NO_PLATFORM_COOKIES", "未找到平台登录凭证，请重新登录", step="courseware"
            )

        cookies = _normalize_cookies(json.loads(user.platform_cookies))
        replay_id = int(lecture.platform_replay_id)

        logger.info(
            "[task={}] vga_stream_url 缺失，重新获取 course_id={} replay_id={}",
            task_id,
            course.id,
            replay_id,
        )
        _release_db(db)
        stream_map, extracted_uid = asyncio.run(
            platform.get_stream_map_via_browser(
                cookies, replay_id, user.ve_user_id, course.platform_c_id
            )
        )
        vga_url = stream_map.get("vgaStreamHlsUrl") or stream_map.get("vgaStreamUrl") or ""
        if not vga_url:
            raise StepError(
                "NO_VGA_STREAM", "课件流地址缺失，重新获取后仍无 vga 流", step="courseware"
            )

        db, task = _reacquire_db(task_id)
        lecture_obj = db.get(Lecture, lecture.id)
        if lecture_obj:
            lecture_obj.vga_stream_url = vga_url[:1024]
        if extracted_uid and user.ve_user_id != extracted_uid:
            user_obj = db.get(User, task.initiated_by)
            if user_obj:
                user_obj.ve_user_id = extracted_uid
        db.commit()
        _release_db(db)

    # 2. 课件页提取（不需要 db，进度通过 _update_status_fresh 更新）
    duration = float(lecture.duration_sec or 0)

    def _on_courseware_progress(phase: str, current: int = 0, total: int = 0, pages: int = 0):
        _check_cancelled(task_id)
        if phase == "frame":
            pct = 5
            detail = "courseware|frame"
        elif phase == "phash":
            pct = 5 + int(15 * current / max(1, total))
            detail = f"courseware|phash|{current}/{total}"
        elif phase == "detect":
            pct = 25
            detail = f"courseware|detect|{pages}"
        elif phase == "dedup":
            pct = 30
            detail = f"courseware|dedup|{pages}"
        elif phase == "save":
            pct = 30 + int(65 * current / max(1, total))
            detail = f"courseware|save|{current}/{total}"
        else:
            return
        _update_status_fresh(task_id, "courseware_running", pct, detail)

    _update_status_fresh(task_id, "courseware_running", 0, "courseware|frame")
    def _courseware_cancel() -> None:
        _check_cancelled(task_id)
    pages = courseware.extract_courseware_pages(
        vga_url,
        lecture.platform_replay_id,
        duration,
        progress_callback=_on_courseware_progress,
        task_id=task_id,
        cancel_check=_courseware_cancel,
    )

    # 3. 保存课件页（需要 db）
    db, task = _reacquire_db(task_id)
    _update_status_fresh(task_id, "persisting", 95, "persist")
    if pages:
        persist.save_courseware_pages(db, task_id, task.course_id, task.lecture_id, pages)
        logger.info("[task={}] 课件页已落库：{} 页", task_id, len(pages))
    else:
        logger.info("[task={}] 课件页提取完成但无有效页面", task_id)
    _release_db(db)
