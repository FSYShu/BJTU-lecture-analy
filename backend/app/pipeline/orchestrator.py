"""流水线编排。依次调度 steps，更新任务状态，失败隔离（A3/A4）。

对应 docs/05-data-flow.md 六步数据流、docs/06-risk-handling.md 降级与重试：

- 固定错误码：步骤抛 ``StepError``，统一写入 ``parse_tasks.error_code``（docs/04:79）；
- 整任务超时：每个步骤前检查 ``TASK_TOTAL_TIMEOUT`` 预算，超时标 ``TOTAL_TIMEOUT``（docs/06:23）；
- 缓存复用：重试任务复用自身已落库的转写/重点/总结/导图，避免重复消耗 ASR/LLM 额度（docs/05:115）；
- 平台字幕优先：平台 VTT 覆盖足够时直接用，否则走 ASR（docs/01:948）；
- 部分失败降级：LLM 部分子任务失败时仍先落库已完成的部分，再把任务标记为 failed 供重试（docs/06:10）。
"""
from __future__ import annotations

import json
import subprocess
import time
from datetime import datetime
from pathlib import Path

from loguru import logger
from sqlalchemy.orm import Session

from app.config import settings
from app.db.models import Course, Keypoint, Lecture, Mindmap, ParseTask, Summary, Transcript
from app.db.session import SessionLocal
from app.pipeline.errors import StepError, error_code_for, error_message_for
from app.pipeline.steps import asr, audio, download, llm, metadata, persist, platform_assets
from app.pipeline.steps.metadata import CourseContext
from app.services import task_service

# LLM 部分失败时的错误码（成功项已落库，任务仍为 failed 供重试）
LLM_PARTIAL_FAIL = "LLM_PARTIAL_FAIL"


def run_pipeline(task_id: int) -> None:
    db: Session = SessionLocal()
    task = db.get(ParseTask, task_id)
    if not task:
        logger.error("[task={}] 任务不存在", task_id)
        db.close()
        return

    deadline = time.monotonic() + max(60, settings.task_total_timeout)
    try:
        task.started_at = datetime.now().replace(microsecond=0)
        db.commit()

        user_id = task.initiated_by

        # ---------- Step 1 元数据（含平台字幕/知识点预取） ----------
        _ensure_deadline(deadline)
        _check_cancelled(db, task_id)
        task_service.update_status(db, task_id, "downloading", 2, "metadata")
        logger.info("[task={}] Step 1/6 元数据", task_id)
        ctx = metadata.fetch_metadata(db, task.course_id, task.lecture_id)
        course = ctx.course
        lecture = db.get(Lecture, task.lecture_id) if task.lecture_id else None
        audio_id = lecture.platform_replay_id if lecture else str(task.id)
        reused = _load_existing_results(db, task)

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
        if db_transcripts:
            transcripts = db_transcripts

        else:
            # ---------- Step 2+3 直接从 URL 提取音频（跳过完整视频下载） ----------
            _check_cancelled(db, task_id)
            task_service.update_status(db, task_id, "extracting_audio", 2, "audio")
            audio_path = _reuse_cached(task.audio_cache_path) or _find_audio_by_replay_id(audio_id)
            if not audio_path:
                logger.info("[task={}] Step 2/6 提取音频（ffmpeg 16kHz WAV）", task_id)

                def _on_audio_progress(out_time: str, speed: str, size_kb: int, total_sec: float = 0):
                    _check_cancelled(db, task_id)
                    detail = f"audio|{out_time}|{speed}x|{size_kb}KB"
                    out_sec = _parse_out_time(out_time)
                    if total_sec > 0:
                        sub_pct = min(35, int(out_sec / total_sec * 35))
                    else:
                        sub_pct = min(35, int(out_sec / 3600 * 35))
                    task_service.update_status(db, task_id, "extracting_audio", 2 + sub_pct, detail)

                audio_path = download.download_audio_from_url(
                    ctx.video_url, task.id, audio_id=audio_id, progress_callback=_on_audio_progress,
                ) if ctx.video_url.startswith(("http://", "https://")) else download.extract_audio_from_local_file(
                    ctx.video_url, task.id, audio_id=audio_id, progress_callback=_on_audio_progress,
                )
                task.audio_cache_path = audio_path
                db.commit()
                audio_mb = Path(audio_path).stat().st_size / 1024 / 1024
                logger.info("[task={}] 音频提取完成：{} ({:.1f}MB)", task_id, audio_path, audio_mb)
            task_service.update_status(db, task_id, "extracting_audio", 37, "audio")

            # ---------- Step 4 转写：优先平台 VTT，否则 ASR ----------
            _ensure_deadline(deadline)
            _check_cancelled(db, task_id)
            task_service.update_status(db, task_id, "asr_running", 37, "asr")
            if reused["transcripts"]:
                logger.info("[task={}] Step 3/6 转写（复用已落库结果）", task_id)
            transcripts = reused["transcripts"] or _resolve_transcripts(ctx, audio_path, task_id, db, task_id)
            logger.info("[task={}] 转写完成：{} 句", task_id, len(transcripts))
            task_service.update_status(db, task_id, "asr_running", 67, "asr")

        # ---------- 转写完成立即落库 ----------
        if not reused["complete"] and not db_transcripts:
            seq_to_id = persist.save_transcripts(db, task_id, task.course_id, transcripts, lecture_id=task.lecture_id, duration_sec=ctx.duration_sec)
            logger.info("[task={}] 转写已落库：{} 句", task_id, len(transcripts))

        # ---------- Step 5 大模型语义解析（每子任务完成即落库） ----------
        _ensure_deadline(deadline)
        _check_cancelled(db, task_id)
        llm_start_pct = 2 if db_transcripts else 67
        task_service.update_status(db, task_id, "llm_running", llm_start_pct, "llm|keypoints")
        failures: list[str] = []
        if reused["complete"]:
            logger.info("[task={}] Step 4/6 LLM（复用已落库结果）", task_id)
            _ensure_deadline(deadline)
            _check_cancelled(db, task_id)
            task_service.update_status(db, task_id, "persisting", 100, "persist")
            kp = llm.link_source_transcripts(reused["keypoints"], transcripts)
            kp = platform_assets.align_keypoints(kp, ctx.zsd_items)
            persist.save_results(db, task_id, task.course_id, transcripts, kp, reused["summary"], reused["mindmap"], lecture_id=task.lecture_id, user_id=user_id)
        else:
            logger.info("[task={}] Step 4/6 LLM 语义解析", task_id)

            llm_done = 0
            llm_total = 3

            def _on_llm_result(key: str, result: Any) -> None:
                nonlocal llm_done
                if key == "keypoints":
                    kp = llm.link_source_transcripts(result, transcripts)
                    kp = platform_assets.align_keypoints(kp, ctx.zsd_items)
                    persist.save_keypoints(db, task_id, task.course_id, kp, seq_to_id, lecture_id=task.lecture_id, user_id=user_id)
                    logger.info("[task={}] 重点已落库：{} 条", task_id, len(kp))
                elif key == "summary":
                    persist.save_summary(db, task_id, task.course_id, result, lecture_id=task.lecture_id, user_id=user_id)
                    logger.info("[task={}] 总结已落库", task_id)
                elif key == "mindmap":
                    persist.save_mindmap(db, task_id, task.course_id, result, lecture_id=task.lecture_id, user_id=user_id)
                    logger.info("[task={}] 导图已落库", task_id)
                llm_done += 1
                pct = llm_start_pct + int((100 - llm_start_pct) * llm_done / llm_total)
                task_service.update_status(db, task_id, "llm_running", pct, f"llm|{key}|done")

            _, _, _, failures = llm.run_llm(
                transcripts, course, task.id,
                cancel_check=lambda: _check_cancelled(db, task_id),
                on_result=_on_llm_result,
            )
        logger.info("[task={}] Step 6/6 完成", task_id)

        if failures:
            task_service.mark_failed(db, task_id, LLM_PARTIAL_FAIL,
                                     "部分解析失败：" + "；".join(failures)[:400])
            logger.warning("[task={}] 部分解析失败，已完成的结果已落库：{}", task_id, failures)
            return

        _check_cancelled(db, task_id)
        task_service.update_status(db, task_id, "succeeded", 100, "done")
        task.finished_at = datetime.now().replace(microsecond=0)
        db.commit()

        if settings.cleanup_audio_after_task and audio_path:
            from app.core.cleanup import cleanup_audio_file
            cleanup_audio_file(audio_path)

    except Exception as exc:  # noqa: BLE001 - 失败隔离：只影响本任务
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            logger.warning("[task={}] 回滚失败，继续标记任务状态", task_id)
        current = db.get(ParseTask, task_id)
        if current:
            db.refresh(current)
        is_cancelled = (
            (current is not None and current.status == "failed" and current.error_code == "CANCELLED")
            or (isinstance(exc, StepError) and exc.code == "CANCELLED")
        )
        if is_cancelled:
            logger.info("[task={}] 用户取消", task_id)
        else:
            logger.exception("[task={}] 流水线失败", task_id)
            task_service.mark_failed(db, task_id, error_code_for(exc), error_message_for(exc))
    finally:
        db.close()


# --------------------------------------------------------------------------- #
# 内部工具
# --------------------------------------------------------------------------- #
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


def _check_cancelled(db: Session, task_id: int) -> None:
    """任务被取消/判定失败后，流水线在阶段切换与进度回调处主动检查并退出。"""
    task = db.get(ParseTask, task_id)
    if not task:
        return
    # 其他请求（取消接口）在独立 Session 中提交，这里强制刷新以读到最新状态
    db.refresh(task)
    if task.status == "failed":
        raise StepError(
            task.error_code or "CANCELLED",
            task.error_message or "任务已被取消",
            step="orchestrator",
        )


def _validate_audio(path: Path) -> bool:
    """用 ffprobe 校验音频文件是否完整（可读取时长）。"""
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
            capture_output=True, text=True, timeout=15,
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


def _resolve_transcripts(ctx: CourseContext, audio_path: str, task_id: int, db: Session = None, tid: int = None) -> list[dict]:
    """平台 VTT 覆盖足够时直接使用，否则调用 ASR（docs/01:948）。"""
    duration = ctx.duration_sec or 0
    if ctx.vtt_sentences:
        coverage = platform_assets.vtt_coverage(ctx.vtt_sentences, duration)
        if coverage >= settings.vtt_min_coverage:
            logger.info("[pipeline] 使用平台字幕 {} 句（覆盖 {:.0%}），跳过 ASR",
                        len(ctx.vtt_sentences), coverage)
            return list(ctx.vtt_sentences)
        logger.warning("[pipeline] 平台字幕覆盖仅 {:.0%}（阈值 {:.0%}），改用 ASR 生成",
                       coverage, settings.vtt_min_coverage)

    def on_progress(current, total, msg):
        _check_cancelled(db, tid)
        pct = 37 + int(30 * current / max(1, total))
        if db and tid:
            detail = f"asr|{current}/{total}|{msg or ''}"
            task_service.update_status(db, tid, "asr_running", pct, detail)
        logger.info("[task={}] ASR 进度 {}/{} ({}%)", tid, current, total, pct)

    return asr.run_asr(audio_path, task_id, on_progress,
                        cancel_check=lambda: _check_cancelled(db, tid))


def _load_existing_results(db: Session, task: ParseTask) -> dict:
    """重试任务复用自身已落库的结果，实现"从失败步骤继续"。"""
    empty = {"transcripts": [], "keypoints": [], "summary": {}, "mindmap": {}, "complete": False}

    transcript_rows = (
        db.query(Transcript)
        .filter(Transcript.task_id == task.id)
        .order_by(Transcript.seq_index)
        .all()
    )
    if not transcript_rows:
        return empty

    keypoint_rows = (
        db.query(Keypoint)
        .filter(Keypoint.task_id == task.id)
        .order_by(Keypoint.timestamp_sec)
        .all()
    )
    summary_row = (
        db.query(Summary)
        .filter(Summary.task_id == task.id)
        .order_by(Summary.generated_at.desc())
        .first()
    )
    mindmap_row = (
        db.query(Mindmap)
        .filter(Mindmap.task_id == task.id)
        .order_by(Mindmap.generated_at.desc())
        .first()
    )

    logger.info("[task={}] 复用已落库结果：转写 {} 句 / 重点 {} 条 / 总结 {} / 导图 {}",
                task.id, len(transcript_rows), len(keypoint_rows),
                bool(summary_row), bool(mindmap_row))

    return {
        "transcripts": [_transcript_to_dict(row) for row in transcript_rows],
        "keypoints": [_keypoint_to_dict(row) for row in keypoint_rows],
        "summary": _summary_to_dict(summary_row),
        "mindmap": _mindmap_to_dict(mindmap_row),
        "complete": bool(keypoint_rows and summary_row and mindmap_row),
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
    task = db.get(ParseTask, task_id)
    if not task:
        logger.error("[task={}] 任务不存在", task_id)
        db.close()
        return

    try:
        task.started_at = datetime.now().replace(microsecond=0)
        db.commit()

        lecture = db.get(Lecture, task.lecture_id) if task.lecture_id else None
        course = db.get(Course, task.course_id)
        if not lecture or not course:
            raise StepError("INVALID_INPUT", "缺少 lecture 或 course", step="orchestrator")

        if target == "transcript":
            _regenerate_transcript(db, task, lecture, course)
        elif target in ("keypoints", "summary", "mindmap"):
            # 没有字幕时先级联生成字幕
            has_transcripts = db.query(Transcript).filter(
                Transcript.lecture_id == lecture.id
            ).first() is not None
            if not has_transcripts:
                logger.info("[task={}] 字幕不存在，先重新生成字幕", task_id)
                _regenerate_transcript(db, task, lecture, course)
            _regenerate_llm_item(db, task, lecture, course, target)
        else:
            raise StepError("INVALID_INPUT", f"未知的重新生成目标：{target}", step="orchestrator")

        _check_cancelled(db, task_id)
        task_service.update_status(db, task_id, "succeeded", 100, "done")
        task.finished_at = datetime.now().replace(microsecond=0)
        db.commit()
    except Exception as exc:  # noqa: BLE001
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            logger.warning("[task={}] 回滚失败", task_id)
        current = db.get(ParseTask, task_id)
        if current:
            db.refresh(current)
        is_cancelled = (
            (current is not None and current.status == "failed" and current.error_code == "CANCELLED")
            or (isinstance(exc, StepError) and exc.code == "CANCELLED")
        )
        if is_cancelled:
            logger.info("[task={}] 用户取消", task_id)
        else:
            logger.exception("[task={}] 重新生成失败", task_id)
            task_service.mark_failed(db, task_id, error_code_for(exc), error_message_for(exc))
    finally:
        db.close()


def _regenerate_transcript(
    db: Session, task: ParseTask, lecture: Lecture, course: Course,
) -> None:
    """重新生成字幕：查找已有音频 → 下载音频（若需要）→ ASR → 保存字幕。"""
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
        task_service.update_status(db, task_id, "extracting_audio", 2, "audio")
        logger.info("[task={}] 重新生成字幕：下载音频", task_id)

        def _on_audio_progress(out_time: str, speed: str, size_kb: int, total_sec: float = 0):
            _check_cancelled(db, task_id)
            detail = f"audio|{out_time}|{speed}x|{size_kb}KB"
            out_sec = _parse_out_time(out_time)
            if total_sec > 0:
                sub_pct = min(35, int(out_sec / total_sec * 35))
            else:
                sub_pct = min(35, int(out_sec / 3600 * 35))
            task_service.update_status(db, task_id, "extracting_audio", 2 + sub_pct, detail)

        audio_path = download.download_audio_from_url(
            lecture.video_url, task_id, audio_id=audio_id, progress_callback=_on_audio_progress,
        ) if lecture.video_url.startswith(("http://", "https://")) else download.extract_audio_from_local_file(
            lecture.video_url, task_id, audio_id=audio_id, progress_callback=_on_audio_progress,
        )
        task.audio_cache_path = audio_path
        db.commit()
        logger.info("[task={}] 音频下载完成：{}", task_id, audio_path)

    task_service.update_status(db, task_id, "extracting_audio", 37, "audio")

    # 3. ASR 转写
    task_service.update_status(db, task_id, "asr_running", 37, "asr")
    ctx = CourseContext(
        course=course,
        video_url=lecture.video_url,
        duration_sec=lecture.duration_sec,
    )
    transcripts = _resolve_transcripts(ctx, audio_path, task_id, db, task_id)
    logger.info("[task={}] ASR 完成：{} 句", task_id, len(transcripts))
    task_service.update_status(db, task_id, "asr_running", 67, "asr")

    # 4. 保存字幕
    persist.save_transcripts(
        db, task_id, task.course_id, transcripts,
        lecture_id=task.lecture_id, duration_sec=ctx.duration_sec,
    )
    logger.info("[task={}] 字幕已落库：{} 句", task_id, len(transcripts))
    task_service.update_status(db, task_id, "persisting", 100, "persist")


def _regenerate_llm_item(
    db: Session, task: ParseTask, lecture: Lecture, course: Course, target: str,
) -> None:
    """重新生成单个 LLM 子任务（keypoints/summary/mindmap）。"""
    task_id = task.id
    user_id = task.initiated_by

    # 1. 加载已有字幕
    transcript_rows = (
        db.query(Transcript)
        .filter(Transcript.lecture_id == lecture.id)
        .order_by(Transcript.start_sec)
        .all()
    )
    if not transcript_rows:
        raise StepError("TRANSCRIPT_MISSING", "字幕不存在，无法生成解析结果", step="llm")

    transcripts = [_transcript_to_dict(r) for r in transcript_rows]
    seq_to_id = {i: r.id for i, r in enumerate(transcript_rows)}
    logger.info("[task={}] 加载已有字幕 {} 句", task_id, len(transcripts))

    # 2. 运行单个 LLM 子任务
    task_service.update_status(db, task_id, "llm_running", 67, f"llm|{target}")
    result = llm.run_single_llm(
        target, transcripts, course, task_id,
        cancel_check=lambda: _check_cancelled(db, task_id),
    )

    # 3. 保存结果
    if target == "keypoints":
        persist.save_keypoints(
            db, task_id, task.course_id, result, seq_to_id,
            lecture_id=task.lecture_id, user_id=user_id,
        )
        logger.info("[task={}] 重点已落库：{} 条", task_id, len(result))
    elif target == "summary":
        persist.save_summary(
            db, task_id, task.course_id, result,
            lecture_id=task.lecture_id, user_id=user_id,
        )
        logger.info("[task={}] 总结已落库", task_id)
    elif target == "mindmap":
        persist.save_mindmap(
            db, task_id, task.course_id, result,
            lecture_id=task.lecture_id, user_id=user_id,
        )
        logger.info("[task={}] 导图已落库", task_id)

    task_service.update_status(db, task_id, "persisting", 100, "persist")
