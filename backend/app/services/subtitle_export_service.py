"""字幕导出服务：将 Transcript 列表转为 SRT / VTT / ASS 格式字符串。"""

from app.db.models import Transcript


def _sec_to_time(sec: float, separator: str, decimal_places: int, pad_hour: bool = True) -> str:
    """秒 → ``HH:MM:SS{separator}mmm`` 格式字符串。

    Args:
        separator: SRT 用 ``,``, VTT/ASS 用 ``.``
        decimal_places: SRT/VTT 用 3 位毫秒，ASS 用 2 位百分秒
        pad_hour: SRT/VTT 补零（``01``），ASS 不补零（``1``）
    """
    safe = max(0.0, sec if sec == sec else 0.0)  # NaN check: NaN != NaN
    scale = 10**decimal_places
    frac = int((safe % 1) * scale)
    total = int(safe)
    s = total % 60
    m = (total // 60) % 60
    h = total // 3600
    h_fmt = f"{h:02d}" if pad_hour else f"{h:d}"
    return f"{h_fmt}:{m:02d}:{s:02d}{separator}{frac:0{decimal_places}d}"


def _sec_to_srt_time(sec: float) -> str:
    return _sec_to_time(sec, ",", 3)


def _sec_to_vtt_time(sec: float) -> str:
    return _sec_to_time(sec, ".", 3)


def _sec_to_ass_time(sec: float) -> str:
    return _sec_to_time(sec, ".", 2, pad_hour=False)


def transcripts_to_srt(transcripts: list[Transcript]) -> str:
    lines: list[str] = []
    idx = 1
    for t in transcripts:
        text = (t.text or "").strip()
        if not text:
            continue
        lines.append(str(idx))
        lines.append(f"{_sec_to_srt_time(t.start_sec)} --> {_sec_to_srt_time(t.end_sec)}")
        lines.append(text)
        lines.append("")
        idx += 1
    return "\n".join(lines)


def transcripts_to_vtt(transcripts: list[Transcript]) -> str:
    lines: list[str] = ["WEBVTT", ""]
    for t in transcripts:
        text = (t.text or "").strip()
        if not text:
            continue
        lines.append(f"{_sec_to_vtt_time(t.start_sec)} --> {_sec_to_vtt_time(t.end_sec)}")
        lines.append(text)
        lines.append("")
    return "\n".join(lines)


def transcripts_to_ass(transcripts: list[Transcript]) -> str:
    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        "PlayResX: 1280",
        "PlayResY: 720",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour,"
        " OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut,"
        " ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow,"
        " Alignment, MarginL, MarginR, MarginV, Encoding",
        "Style: Default,Arial,16,&H00FFFFFF,&H000000FF,&H00000000,"
        "&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    lines: list[str] = list(header)
    for t in transcripts:
        text = (t.text or "").strip()
        if not text:
            continue
        lines.append(
            f"Dialogue: 0,{_sec_to_ass_time(t.start_sec)},"
            f"{_sec_to_ass_time(t.end_sec)},Default,,0,0,0,,{text}"
        )
    return "\n".join(lines)


FORMAT_MAP = {
    "srt": transcripts_to_srt,
    "vtt": transcripts_to_vtt,
    "ass": transcripts_to_ass,
}

MIME_MAP = {
    "srt": "text/plain",
    "vtt": "text/vtt",
    "ass": "text/plain",
}
