"""Step 6：持久化结构化结果。事务写入，失败回滚但原任务记录保留（A4-1）。

- 转写/重点的来源标识（``source_model``）由生成方决定：
  ASR 结果写 ``siliconflow-asr``，平台 VTT/zsd 写 ``platform-vtt`` / ``platform-zsd``；
- 时间戳越界丢弃并**告警**（docs/06:51、AC-03-03），``category`` 走白名单（docs/04:121）；
- 重点的 ``source_transcript_ids`` 由本地 seq → 真实转写 id 换算（docs/04:126 溯源）；
- 部分失败时允许 summary / mindmap 缺省：不写空记录，前端按 AC-04-07 / AC-05-06 显示"尚未生成"。
"""

from __future__ import annotations

import json
from datetime import datetime

from loguru import logger
from sqlalchemy.orm import Session

from app.config import settings
from app.db.models import Course, CoursewarePage, Keypoint, Mindmap, Summary, Transcript
from app.db.models.keypoint import KEYPOINT_CATEGORIES
from app.pipeline.errors import StepError


def save_results(
    db: Session,
    task_id: int,
    course_id: int,
    transcripts: list[dict],
    keypoints: list[dict],
    summary: dict,
    mindmap: dict,
    lecture_id: int | None = None,
    user_id: str | None = None,
    duration_sec: int | None = None,
) -> None:
    course = db.get(Course, course_id)
    duration = float(duration_sec or 0)
    now = datetime.now().replace(microsecond=0)

    try:
        seq_to_id = _save_transcripts(
            db, task_id, course_id, transcripts, duration, now, lecture_id
        )
        _save_keypoints(
            db, task_id, course_id, keypoints, duration, now, seq_to_id, lecture_id, user_id
        )
        _save_summary(db, task_id, course_id, summary, now, lecture_id, user_id)
        _save_mindmap(db, task_id, course_id, mindmap, course, now, lecture_id, user_id)
        db.commit()
    except Exception as exc:  # noqa: BLE001 - 统一翻译为 PERSIST_FAIL
        db.rollback()
        raise StepError("PERSIST_FAIL", f"解析结果落库失败：{exc}", step="persist") from exc


def save_transcripts(
    db: Session,
    task_id: int,
    course_id: int,
    transcripts: list[dict],
    lecture_id: int | None = None,
    duration_sec: int | None = None,
) -> dict[int, int]:
    """单独保存转写，返回 {seq_index: transcript.id} 供重点溯源。"""
    duration = float(duration_sec or 0)
    now = datetime.now().replace(microsecond=0)
    try:
        seq_to_id = _save_transcripts(
            db, task_id, course_id, transcripts, duration, now, lecture_id
        )
        db.commit()
        return seq_to_id
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        raise StepError("PERSIST_FAIL", f"转写落库失败：{exc}", step="persist") from exc


def save_keypoints(
    db: Session,
    task_id: int,
    course_id: int,
    keypoints: list[dict],
    seq_to_id: dict[int, int],
    lecture_id: int | None = None,
    user_id: str | None = None,
    duration_sec: int | None = None,
) -> None:
    """单独保存重点。"""
    duration = float(duration_sec or 0)
    now = datetime.now().replace(microsecond=0)
    try:
        _save_keypoints(
            db, task_id, course_id, keypoints, duration, now, seq_to_id, lecture_id, user_id
        )
        db.commit()
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        raise StepError("PERSIST_FAIL", f"重点落库失败：{exc}", step="persist") from exc


def save_summary(
    db: Session,
    task_id: int,
    course_id: int,
    summary: dict,
    lecture_id: int | None = None,
    user_id: str | None = None,
) -> None:
    """单独保存总结。"""
    now = datetime.now().replace(microsecond=0)
    try:
        _save_summary(db, task_id, course_id, summary, now, lecture_id, user_id)
        db.commit()
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        raise StepError("PERSIST_FAIL", f"总结落库失败：{exc}", step="persist") from exc


def save_mindmap(
    db: Session,
    task_id: int,
    course_id: int,
    mindmap: dict,
    lecture_id: int | None = None,
    user_id: str | None = None,
) -> None:
    """单独保存思维导图。"""
    course = db.get(Course, course_id)
    now = datetime.now().replace(microsecond=0)
    try:
        _save_mindmap(db, task_id, course_id, mindmap, course, now, lecture_id, user_id)
        db.commit()
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        raise StepError("PERSIST_FAIL", f"导图落库失败：{exc}", step="persist") from exc


def save_courseware_pages(
    db: Session,
    task_id: int,
    course_id: int,
    lecture_id: int,
    pages: list[dict],
) -> None:
    """保存课件页记录。同一 lecture 先清除旧记录再写入，避免重试产生重复。"""
    try:
        deleted = (
            db.query(CoursewarePage)
            .filter(CoursewarePage.lecture_id == lecture_id)
            .delete(synchronize_session=False)
        )
        if deleted:
            logger.info("[persist] 课件页：清除旧记录 {} 条（lecture_id={}）", deleted, lecture_id)
        for page in pages:
            db.add(
                CoursewarePage(
                    task_id=task_id,
                    course_id=course_id,
                    lecture_id=lecture_id,
                    page_no=page["page_no"],
                    image_path=page["image_path"],
                    thumbnail_path=page.get("thumbnail_path"),
                    start_sec=page["start_sec"],
                    end_sec=page.get("end_sec"),
                    phash=page.get("phash"),
                    width=page.get("width"),
                    height=page.get("height"),
                )
            )
        db.commit()
        logger.info("[persist] 课件页落库完成：{} 条（lecture_id={}）", len(pages), lecture_id)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        raise StepError("PERSIST_FAIL", f"课件页落库失败：{exc}", step="persist") from exc


def _save_transcripts(
    db: Session,
    task_id: int,
    course_id: int,
    transcripts: list[dict],
    duration: float,
    now: datetime,
    lecture_id: int | None = None,
) -> dict[int, int]:
    """写入转写，返回 ``{seq_index: transcript.id}`` 供重点溯源。"""
    # 保存前清除旧字幕：同一 lecture 只保留最新结果，避免重试/重复解析产生重复
    if lecture_id is not None:
        db.query(Transcript).filter(Transcript.lecture_id == lecture_id).delete(
            synchronize_session=False
        )
    else:
        db.query(Transcript).filter(Transcript.task_id == task_id).delete(synchronize_session=False)

    rows: list[Transcript] = []
    for _index, item in enumerate(transcripts or []):
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        start = max(0.0, float(item.get("start_sec", 0.0) or 0.0))
        end = float(item.get("end_sec", 0.0) or 0.0)
        if end <= start:
            end = start + 0.5
        if duration and end > duration:
            logger.info(
                "[persist] 字幕越界已截断：{:.1f}s → {:.1f}s（时长 {:.0f}s）",
                end,
                duration,
                duration,
            )
            end = duration
            if end <= start:
                logger.info("[persist] 字幕起点越界，已丢弃：{:.1f}s", start)
                continue

        row = Transcript(
            task_id=task_id,
            course_id=course_id,
            lecture_id=lecture_id,
            seq_index=len(rows),
            text=text,
            start_sec=round(start, 2),
            end_sec=round(end, 2),
            source_model=item.get("source_model") or settings.siliconflow_asr_model,
            generated_at=now,
        )
        db.add(row)
        rows.append(row)

    db.flush()  # 取得自增主键，供重点时间点溯源
    _log_gaps(rows)
    return {index: row.id for index, row in enumerate(rows)}


_GAP_INFO_SEC = 30.0


def _log_gaps(rows: list[Transcript]) -> None:
    """记录字幕空洞（INFO 级别）：课间休息、课堂写题等正常沉默会产生空洞。"""
    for prev, cur in zip(rows, rows[1:], strict=False):
        gap = float(cur.start_sec) - float(prev.end_sec)
        if gap > _GAP_INFO_SEC:
            logger.info(
                "[persist] 字幕空洞 {:.1f}s（{:.1f}s → {:.1f}s）",
                gap,
                prev.end_sec,
                cur.start_sec,
            )


def _save_keypoints(
    db: Session,
    task_id: int,
    course_id: int,
    keypoints: list[dict],
    duration: float,
    now: datetime,
    seq_to_id: dict[int, int],
    lecture_id: int | None = None,
    user_id: str | None = None,
) -> None:
    if lecture_id is not None and user_id is not None:
        db.query(Keypoint).filter(
            Keypoint.lecture_id == lecture_id, Keypoint.user_id == user_id
        ).delete(synchronize_session=False)
    elif lecture_id is not None:
        db.query(Keypoint).filter(Keypoint.lecture_id == lecture_id).delete(
            synchronize_session=False
        )
    else:
        db.query(Keypoint).filter(Keypoint.task_id == task_id).delete(synchronize_session=False)

    ordered = sorted(
        (item for item in (keypoints or []) if isinstance(item, dict)),
        key=lambda item: float(item.get("timestamp_sec", 0.0) or 0.0),
    )
    saved = 0
    for item in ordered:
        title = str(item.get("title", "")).strip()
        if not title:
            continue
        timestamp = float(item.get("timestamp_sec", 0.0) or 0.0)
        if timestamp < 0 or (duration and timestamp > duration):
            logger.warning(
                "[persist] 丢弃越界重点：{} @ {:.1f}s（时长 {:.0f}s）", title, timestamp, duration
            )
            continue

        category = item.get("category")
        if category not in KEYPOINT_CATEGORIES:
            if category:
                logger.warning("[persist] 重点类型非法，归为 concept：{}", category)
            category = "concept"

        db.add(
            Keypoint(
                task_id=task_id,
                course_id=course_id,
                lecture_id=lecture_id,
                user_id=user_id,
                seq_index=saved,
                title=title[:255],
                category=category,
                summary=item.get("summary"),
                timestamp_sec=round(timestamp, 2),
                source_model=item.get("source_model") or settings.siliconflow_llm_model,
                source_transcript_ids=json.dumps(
                    _resolve_source_ids(item, seq_to_id), ensure_ascii=False
                ),
                generated_at=now,
            )
        )
        saved += 1


def _resolve_source_ids(item: dict, seq_to_id: dict[int, int]) -> list[int]:
    """把本地匹配出的转写句序号换算成真实主键；兼容直接给出 id 的情况。"""
    ids: list[int] = []
    for seq in item.get("source_transcript_seqs") or []:
        resolved = seq_to_id.get(int(seq))
        if resolved is not None:
            ids.append(resolved)
    if not ids:
        for value in item.get("source_transcript_ids") or []:
            try:
                ids.append(int(value))
            except (TypeError, ValueError):
                continue
    return ids


def _save_summary(
    db: Session,
    task_id: int,
    course_id: int,
    summary: dict,
    now: datetime,
    lecture_id: int | None = None,
    user_id: str | None = None,
) -> None:
    if not isinstance(summary, dict) or not any(
        summary.get(key) for key in ("overview", "chapter_points", "key_details", "review_hints")
    ):
        logger.warning('[persist] 课程总结为空，跳过写入（前端按"尚未生成"展示）')
        return

    if lecture_id is not None and user_id is not None:
        db.query(Summary).filter(
            Summary.lecture_id == lecture_id, Summary.user_id == user_id
        ).delete(synchronize_session=False)
    elif lecture_id is not None:
        db.query(Summary).filter(Summary.lecture_id == lecture_id).delete(synchronize_session=False)
    else:
        db.query(Summary).filter(Summary.task_id == task_id).delete(synchronize_session=False)

    db.add(
        Summary(
            task_id=task_id,
            course_id=course_id,
            lecture_id=lecture_id,
            user_id=user_id,
            overview=summary.get("overview"),
            chapter_points=json.dumps(summary.get("chapter_points", []), ensure_ascii=False),
            key_details=json.dumps(summary.get("key_details", []), ensure_ascii=False),
            review_hints=json.dumps(summary.get("review_hints", []), ensure_ascii=False),
            source_model=settings.siliconflow_llm_model,
            generated_at=now,
        )
    )


def _save_mindmap(
    db: Session,
    task_id: int,
    course_id: int,
    mindmap: dict,
    course: Course | None,
    now: datetime,
    lecture_id: int | None = None,
    user_id: str | None = None,
) -> None:
    if not isinstance(mindmap, dict) or not mindmap.get("nodes"):
        logger.warning('[persist] 思维导图为空，跳过写入（前端按"尚未生成"展示）')
        return

    if lecture_id is not None and user_id is not None:
        db.query(Mindmap).filter(
            Mindmap.lecture_id == lecture_id, Mindmap.user_id == user_id
        ).delete(synchronize_session=False)
    elif lecture_id is not None:
        db.query(Mindmap).filter(Mindmap.lecture_id == lecture_id).delete(synchronize_session=False)
    else:
        db.query(Mindmap).filter(Mindmap.task_id == task_id).delete(synchronize_session=False)

    db.add(
        Mindmap(
            task_id=task_id,
            course_id=course_id,
            lecture_id=lecture_id,
            user_id=user_id,
            root_topic=str(mindmap.get("root_topic") or (course.title if course else ""))[:255],
            nodes=json.dumps(mindmap.get("nodes", []), ensure_ascii=False),
            source_model=settings.siliconflow_llm_model,
            generated_at=now,
        )
    )
