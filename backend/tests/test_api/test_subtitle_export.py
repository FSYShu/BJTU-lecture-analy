"""字幕导出端点单测：验证 SRT / VTT / ASS 三种格式的输出正确性。

参考 test_overview.py 的风格：直接调用路由函数，不走 TestClient，
鉴权与 HTTP 语义由 deps 与 FastAPI 本身保证。
"""
from app.api.v1.lectures import export_subtitle
from app.db.models import Course, Lecture, ParseTask, Transcript
from app.services.auth_service import create_user
from app.services.subtitle_export_service import (
    transcripts_to_ass,
    transcripts_to_srt,
    transcripts_to_vtt,
)


def _seed(db):
    user = create_user(db, "teacher1", role="teacher")
    course = Course(title="算法设计与分析", source="platform")
    db.add(course)
    db.flush()

    lecture = Lecture(
        course_id=course.id, platform_replay_id="rp-1",
        video_url="https://example.com/v.m3u8",
    )
    db.add(lecture)
    db.flush()

    task = ParseTask(
        course_id=course.id, lecture_id=lecture.id, status="succeeded", progress=100,
    )
    db.add(task)
    db.flush()

    for seq, (start, end, text) in enumerate([
        (0.0, 5.0, "开场白"),
        (61.5, 68.0, "主定理"),
        (3600.0, 3605.0, "总结"),
    ]):
        db.add(Transcript(
            task_id=task.id, course_id=course.id, lecture_id=lecture.id,
            seq_index=seq, text=text, start_sec=start, end_sec=end,
        ))

    db.commit()
    return course, lecture, task, user


# ── SRT 格式 ──────────────────────────────────────────────

def test_export_srt_format(db):
    _, lecture, _, _ = _seed(db)

    resp = export_subtitle(lecture.id, format="srt", _lecture=lecture, db=db)

    assert resp.media_type == "text/plain"
    assert (
        'filename="subtitle_' in resp.headers["content-disposition"]
        or 'filename*=' in resp.headers["content-disposition"]
    )
    body = resp.body.decode()
    # SRT 序号从 1 开始
    assert body.startswith("1\n")
    # 时间戳格式 HH:MM:SS,mmm（逗号分隔毫秒）
    assert "00:00:00,000 --> 00:00:05,000" in body
    assert "00:01:01,500 --> 00:01:08,000" in body
    assert "01:00:00,000 --> 01:00:05,000" in body
    # 字幕文本
    assert "开场白" in body
    assert "主定理" in body
    assert "总结" in body
    # 每条字幕之间有空行分隔
    assert body.count("\n\n") >= 2


def test_export_srt_skips_empty_text(db):
    create_user(db, "teacher1", role="teacher")
    course = Course(title="空文本测试", source="manual")
    db.add(course)
    db.flush()
    lecture = Lecture(
        course_id=course.id, platform_replay_id="rp-2",
        video_url="https://example.com/v2.m3u8",
    )
    db.add(lecture)
    db.flush()
    task = ParseTask(
        course_id=course.id, lecture_id=lecture.id, status="succeeded", progress=100,
    )
    db.add(task)
    db.flush()

    db.add(Transcript(
        task_id=task.id, course_id=course.id, lecture_id=lecture.id,
        seq_index=0, text="有内容", start_sec=0.0, end_sec=5.0,
    ))
    db.add(Transcript(
        task_id=task.id, course_id=course.id, lecture_id=lecture.id,
        seq_index=1, text="", start_sec=6.0, end_sec=10.0,
    ))
    db.add(Transcript(
        task_id=task.id, course_id=course.id, lecture_id=lecture.id,
        seq_index=2, text="   ", start_sec=11.0, end_sec=15.0,
    ))
    db.commit()

    resp = export_subtitle(lecture.id, format="srt", _lecture=lecture, db=db)
    body = resp.body.decode()

    # 只有第一条有内容，序号应为 1
    assert body.startswith("1\n")
    assert "有内容" in body
    # 空文本条目被跳过，不会出现序号 2
    lines = body.strip().split("\n")
    assert not any(line == "2" for line in lines)


# ── VTT 格式 ──────────────────────────────────────────────

def test_export_vtt_format(db):
    _, lecture, _, _ = _seed(db)

    resp = export_subtitle(lecture.id, format="vtt", _lecture=lecture, db=db)

    assert resp.media_type == "text/vtt"
    body = resp.body.decode()
    # VTT 以 WEBVTT 开头
    assert body.startswith("WEBVTT\n")
    # 时间戳格式 HH:MM:SS.mmm（点号分隔毫秒）
    assert "00:00:00.000 --> 00:00:05.000" in body
    assert "00:01:01.500 --> 00:01:08.000" in body
    assert "01:00:00.000 --> 01:00:05.000" in body
    # 字幕文本
    assert "开场白" in body
    assert "主定理" in body
    assert "总结" in body


def test_export_vtt_no_seq_numbers(db):
    """VTT 格式不需要序号（与 SRT 区别）。"""
    _, lecture, _, _ = _seed(db)

    resp = export_subtitle(lecture.id, format="vtt", _lecture=lecture, db=db)
    body = resp.body.decode()
    lines = body.strip().split("\n")
    # WEBVTT 之后不应出现单独的序号行（如 "1" "2" "3"）
    content_lines = [ln for ln in lines if ln and not ln.startswith("WEBVTT")
                     and "-->" not in ln]
    assert not any(ln.strip().isdigit() for ln in content_lines)


# ── ASS 格式 ──────────────────────────────────────────────

def test_export_ass_format(db):
    _, lecture, _, _ = _seed(db)

    resp = export_subtitle(lecture.id, format="ass", _lecture=lecture, db=db)

    assert resp.media_type == "text/plain"
    body = resp.body.decode()
    # ASS 必须包含三个 section
    assert "[Script Info]" in body
    assert "[V4+ Styles]" in body
    assert "[Events]" in body
    # ScriptType
    assert "ScriptType: v4.00+" in body
    # Dialogue 行
    assert "Dialogue: 0," in body
    # ASS 时间格式 H:MM:SS.cc（百分之一秒）
    assert "0:00:00.00" in body
    assert "0:01:01.50" in body
    assert "1:00:00.00" in body
    # 字幕文本
    assert "开场白" in body
    assert "主定理" in body
    assert "总结" in body


def test_export_ass_has_style_definition(db):
    """ASS 必须包含 Style 定义行。"""
    _, lecture, _, _ = _seed(db)

    resp = export_subtitle(lecture.id, format="ass", _lecture=lecture, db=db)
    body = resp.body.decode()

    assert "Style: Default," in body
    assert "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text" in body


# ── 边界情况 ──────────────────────────────────────────────

def test_export_no_transcripts_returns_404(db):
    """无字幕的课次应返回 404。"""
    create_user(db, "teacher1", role="teacher")
    course = Course(title="空课次", source="manual")
    db.add(course)
    db.flush()
    lecture = Lecture(
        course_id=course.id, platform_replay_id="rp-empty",
        video_url="https://example.com/empty.m3u8",
    )
    db.add(lecture)
    db.commit()

    try:
        export_subtitle(lecture.id, format="srt", _lecture=lecture, db=db)
        raise AssertionError("应抛出 404")
    except Exception as exc:
        assert getattr(exc, "status_code", None) == 404


def test_export_invalid_format_returns_422(db):
    """不支持的格式应返回 422。"""
    _, lecture, _, _ = _seed(db)

    try:
        export_subtitle(lecture.id, format="txt", _lecture=lecture, db=db)
        raise AssertionError("应抛出 422")
    except Exception as exc:
        assert getattr(exc, "status_code", None) == 422


def test_export_content_disposition_header(db):
    """响应头应包含 Content-Disposition attachment。"""
    _, lecture, _, _ = _seed(db)

    for fmt in ("srt", "vtt", "ass"):
        resp = export_subtitle(lecture.id, format=fmt, _lecture=lecture, db=db)
        cd = resp.headers["content-disposition"]
        assert "attachment" in cd
        assert f".{fmt}" in cd
        assert "filename*=" in cd  # UTF-8 编码的文件名


# ── 服务层直接测试 ────────────────────────────────────────

def test_transcripts_to_srt_direct():
    """直接测试服务层 SRT 转换，不依赖数据库。"""
    class FakeT:
        def __init__(self, text, start_sec, end_sec):
            self.text = text
            self.start_sec = start_sec
            self.end_sec = end_sec

    transcripts = [
        FakeT("第一句", 0.0, 5.0),
        FakeT("第二句", 10.0, 15.0),
    ]
    result = transcripts_to_srt(transcripts)

    assert "1\n" in result
    assert "2\n" in result
    assert "00:00:00,000 --> 00:00:05,000" in result
    assert "00:00:10,000 --> 00:00:15,000" in result
    assert "第一句" in result
    assert "第二句" in result


def test_transcripts_to_vtt_direct():
    """直接测试服务层 VTT 转换。"""
    class FakeT:
        def __init__(self, text, start_sec, end_sec):
            self.text = text
            self.start_sec = start_sec
            self.end_sec = end_sec

    transcripts = [FakeT("测试", 1.5, 3.0)]
    result = transcripts_to_vtt(transcripts)

    assert result.startswith("WEBVTT")
    assert "00:00:01.500 --> 00:00:03.000" in result
    assert "测试" in result


def test_transcripts_to_ass_direct():
    """直接测试服务层 ASS 转换。"""
    class FakeT:
        def __init__(self, text, start_sec, end_sec):
            self.text = text
            self.start_sec = start_sec
            self.end_sec = end_sec

    transcripts = [FakeT("测试", 1.5, 3.0)]
    result = transcripts_to_ass(transcripts)

    assert "[Script Info]" in result
    assert "[Events]" in result
    assert "Dialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,测试" in result