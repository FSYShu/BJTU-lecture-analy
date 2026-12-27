"""TC-K-01 / TC-K-04：课件页按页展示与页序一致性测试。

对应 docs/12-summary-and-detailed-design.md §3.2.10：
- TC-K-01：课件页按页展示——按页序展示每页画面，含页序号与时间点，页码与总页数正确，无缺页
- TC-K-04：页序与画面一致性——页数一致（允许结尾空白页±1），无重复页
"""
from __future__ import annotations

from app.api.v1.courseware import list_courseware_pages
from app.db.models import Course, CoursewarePage, Lecture, ParseTask
from app.pipeline.steps import persist


def _seed_courseware(db, *, page_count: int = 5, duration_sec: int = 600):
    course = Course(
        title="操作系统", source="platform",
    )
    db.add(course)
    db.flush()

    lecture = Lecture(
        course_id=course.id, platform_replay_id="rp-1",
        video_url="https://example.com/tea.m3u8",
        vga_stream_url="https://example.com/vga.m3u8",
        duration_sec=duration_sec,
    )
    db.add(lecture)
    db.flush()

    task = ParseTask(course_id=course.id, lecture_id=lecture.id, status="succeeded", progress=100)
    db.add(task)
    db.flush()

    pages = []
    for page_no in range(1, page_count + 1):
        pages.append({
            "page_no": page_no,
            "image_path": f"courseware/{lecture.id}/page_{page_no}.png",
            "start_sec": (page_no - 1) * 120.0,
            "end_sec": page_no * 120.0 if page_no < page_count else float(duration_sec),
            "phash": f"hash_{page_no:04d}",
            "width": 1920,
            "height": 1080,
        })
    persist.save_courseware_pages(db, task.id, course.id, lecture.id, pages)
    return course, lecture, task


# ---------- TC-K-01：课件页按页展示 ----------

def test_tc_k_01_courseware_pages_listed_by_page_order(db):
    """课件页按页序展示，页码从1开始连续无缺页。"""
    _, lecture, _ = _seed_courseware(db, page_count=5)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    assert len(result) == 5
    page_nos = [p.page_no for p in result]
    assert page_nos == [1, 2, 3, 4, 5]


def test_tc_k_01_each_page_has_image_path_and_timestamps(db):
    """每页含图像路径与起止时间点。"""
    _, lecture, _ = _seed_courseware(db, page_count=3)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    for page in result:
        assert page.image_path.startswith(f"courseware/{lecture.id}/page_")
        assert page.start_sec >= 0
        assert page.end_sec is not None
        assert page.end_sec > page.start_sec


def test_tc_k_01_empty_lecture_returns_empty_list(db):
    """无课件页的课次返回空列表，不报错。"""
    course = Course(title="无课件课", source="manual")
    db.add(course)
    db.flush()
    lecture = Lecture(course_id=course.id, platform_replay_id="rp-empty",
                      video_url="https://example.com/x.m3u8")
    db.add(lecture)
    db.commit()

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    assert result == []


# ---------- TC-K-04：页序与画面一致性 ----------

def test_tc_k_04_page_numbers_are_sequential_from_1(db):
    """页序号从1开始连续递增，无缺页。"""
    _, lecture, _ = _seed_courseware(db, page_count=7)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    page_nos = [p.page_no for p in result]
    assert page_nos == list(range(1, 8))


def test_tc_k_04_no_duplicate_pages(db):
    """同一课次内无重复页序号。"""
    _, lecture, _ = _seed_courseware(db, page_count=4)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    page_nos = [p.page_no for p in result]
    assert len(page_nos) == len(set(page_nos))


def test_tc_k_04_image_paths_unique_per_page(db):
    """每页图像路径唯一，无重复画面。"""
    _, lecture, _ = _seed_courseware(db, page_count=5)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    image_paths = [p.image_path for p in result]
    assert len(image_paths) == len(set(image_paths))


def test_tc_k_04_phash_unique_per_page(db):
    """每页 pHash 唯一，无重复页。"""
    _, lecture, _ = _seed_courseware(db, page_count=5)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    phashes = [p.phash for p in result]
    assert len(phashes) == len(set(phashes))


def test_tc_k_04_page_time_ranges_cover_full_duration(db):
    """页面时间范围覆盖整个课程时长，无遗漏时段。"""
    duration = 600
    _, lecture, _ = _seed_courseware(db, page_count=3, duration_sec=duration)

    result = list_courseware_pages(lecture.id, _lecture=lecture, db=db)

    assert result[0].start_sec == 0.0
    assert result[-1].end_sec == float(duration)
    for i in range(len(result) - 1):
        assert result[i].end_sec == result[i + 1].start_sec


# ---------- persist.save_courseware_pages 逻辑测试 ----------

def test_save_courseware_pages_replaces_old_records(db):
    """重试时先清除旧记录再写入，避免重复。"""
    course = Course(title="重试课", source="manual")
    db.add(course)
    db.flush()
    lecture = Lecture(course_id=course.id, platform_replay_id="rp-retry",
                      video_url="https://example.com/r.m3u8")
    db.add(lecture)
    db.flush()
    task = ParseTask(course_id=course.id, lecture_id=lecture.id, status="succeeded")
    db.add(task)
    db.flush()

    pages_v1 = [
        {"page_no": 1, "image_path": "courseware/1/page_1.png", "start_sec": 0.0, "end_sec": 100.0}
    ]
    persist.save_courseware_pages(db, task.id, course.id, lecture.id, pages_v1)
    assert db.query(CoursewarePage).filter(CoursewarePage.lecture_id == lecture.id).count() == 1

    pages_v2 = [
        {"page_no": 1, "image_path": "courseware/1/page_1.png", "start_sec": 0.0, "end_sec": 50.0},
        {"page_no": 2, "image_path": "courseware/1/page_2.png",
         "start_sec": 50.0, "end_sec": 100.0},
    ]
    persist.save_courseware_pages(db, task.id, course.id, lecture.id, pages_v2)
    rows = db.query(CoursewarePage).filter(CoursewarePage.lecture_id == lecture.id).all()
    assert len(rows) == 2
    assert [r.page_no for r in rows] == [1, 2]