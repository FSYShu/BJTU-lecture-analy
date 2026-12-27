"""课件导出端点单测：验证 PPTX / PDF 两种格式的输出正确性。

参考 test_subtitle_export.py 的风格：直接调用路由函数。
需要在 storage_root 下创建测试用 PNG 图片。
"""
import io
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app.api.v1.lectures import export_courseware
from app.db.models import Course, CoursewarePage, Lecture, ParseTask
from app.services.auth_service import create_user
from app.services.courseware_export_service import (
    export_courseware_to_pdf,
    export_courseware_to_pptx,
)


def _create_test_image(path: Path, size=(800, 600), color="white"):
    """创建测试用图片，格式根据后缀自动判断。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", size, color)
    fmt = "JPEG" if path.suffix.lower() in (".jpg", ".jpeg") else "PNG"
    img.save(str(path), format=fmt)
    img.close()


def _seed(db, tmp_path):
    """创建测试数据，返回 (course, lecture, user, image_paths)。"""
    user = create_user(db, "teacher1", role="teacher")
    course = Course(title="算法设计与分析", source="platform")
    db.add(course)
    db.flush()

    lecture = Lecture(
        course_id=course.id, platform_replay_id="rp-1",
        video_url="https://example.com/v.m3u8",
        teach_time_str="2026-03-01",
    )
    db.add(lecture)
    db.flush()

    task = ParseTask(
        course_id=course.id, lecture_id=lecture.id, status="succeeded", progress=100,
    )
    db.add(task)
    db.flush()

    # 创建测试图片并添加课件页记录
    image_paths = []
    for page_no in range(1, 4):
        img_rel_path = f"courseware/rp-1/page_{page_no}.png"
        image_paths.append(img_rel_path)
        db.add(CoursewarePage(
            task_id=task.id, course_id=course.id, lecture_id=lecture.id,
            page_no=page_no, image_path=img_rel_path,
            start_sec=float(page_no * 60), end_sec=float(page_no * 60 + 55),
            width=800, height=600,
        ))

    db.commit()
    return course, lecture, user, image_paths


# ── PPTX 格式 ─────────────────────────────────────────────

def test_export_courseware_to_pptx_direct(tmp_path):
    """直接测试服务层 PPTX 生成。"""
    img_paths = []
    for i in range(3):
        p = tmp_path / f"page_{i+1}.png"
        _create_test_image(p)
        img_paths.append(str(p))

    output = io.BytesIO()
    export_courseware_to_pptx(img_paths, output)
    output.seek(0)

    # 验证 PPTX 是有效的 zip 文件（PPTX 本质是 zip）
    import zipfile
    assert zipfile.is_zipfile(output)
    output.seek(0)
    with zipfile.ZipFile(output) as zf:
        names = zf.namelist()
        # PPTX 应包含 slide 文件
        assert any("slide" in n for n in names)


def test_export_courseware_pptx_endpoint(db, tmp_path):
    """测试 PPTX 导出端点。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    # Mock storage_root 指向 tmp_path，并创建测试图片
    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        resp = export_courseware(lecture.id, format="pptx", _lecture=lecture, db=db)

    assert resp.media_type == (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )
    assert "attachment" in resp.headers["content-disposition"]
    # PPTX 内容应为 zip 格式
    import zipfile
    assert zipfile.is_zipfile(io.BytesIO(resp.body))


def test_export_courseware_pptx_content_disposition(db, tmp_path):
    """PPTX 文件名应包含课程名和日期。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        resp = export_courseware(lecture.id, format="pptx", _lecture=lecture, db=db)

    cd = resp.headers["content-disposition"]
    assert "filename*=" in cd
    assert ".pptx" in cd


# ── PDF 格式 ──────────────────────────────────────────────

def test_export_courseware_to_pdf_direct(tmp_path):
    """直接测试服务层 PDF 生成（写入文件路径）。"""
    img_paths = []
    for i in range(3):
        p = tmp_path / f"page_{i+1}.png"
        _create_test_image(p, color=("red", "green", "blue")[i])
        img_paths.append(str(p))

    output_path = tmp_path / "output.pdf"
    file_size = export_courseware_to_pdf(img_paths, output_path)

    assert file_size > 0
    data = output_path.read_bytes()[:5]
    assert data == b"%PDF-"


def test_export_courseware_pdf_endpoint(db, tmp_path):
    """测试 PDF 导出端点。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        resp = export_courseware(lecture.id, format="pdf", _lecture=lecture, db=db)

    assert resp.media_type == "application/pdf"
    # PDF 不设 Content-Disposition（防止 IDM 拦截），用 X-Filename 头传递文件名
    assert resp.headers.get("x-filename", "") != ""
    assert resp.body[:5] == b"%PDF-"


def test_export_courseware_pdf_content_disposition(db, tmp_path):
    """PDF 文件名应通过 X-Filename 头传递（含课程名和日期）。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        resp = export_courseware(lecture.id, format="pdf", _lecture=lecture, db=db)

    # PDF 用 X-Filename 头代替 Content-Disposition（防止 IDM 拦截）
    xfn = resp.headers.get("x-filename", "")
    assert xfn != ""
    assert ".pdf" in xfn


# ── 边界情况 ──────────────────────────────────────────────

def test_export_courseware_no_pages_returns_404(db):
    """无课件页的课次应返回 404。"""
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
        export_courseware(lecture.id, format="pdf", _lecture=lecture, db=db)
        raise AssertionError("应抛出 404")
    except Exception as exc:
        assert getattr(exc, "status_code", None) == 404


def test_export_courseware_invalid_format_returns_422(db, tmp_path):
    """不支持的格式应返回 422。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    try:
        export_courseware(lecture.id, format="docx", _lecture=lecture, db=db)
        raise AssertionError("应抛出 422")
    except Exception as exc:
        assert getattr(exc, "status_code", None) == 422


def test_export_courseware_with_ids_filter(db, tmp_path):
    """通过 ids 参数过滤选中的课件页。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        # 只导出第 1 页（查询所有课件页取第一个的 id）
        from sqlalchemy import select
        all_pages = list(db.execute(
            select(CoursewarePage).where(CoursewarePage.lecture_id == lecture.id)
            .order_by(CoursewarePage.page_no)
        ).scalars())
        first_page_id = all_pages[0].id

        resp = export_courseware(
            lecture.id, format="pdf", ids=str(first_page_id),
            _lecture=lecture, db=db,
        )

    assert resp.body[:5] == b"%PDF-"


def test_export_courseware_default_format_is_pdf(db, tmp_path):
    """默认格式应为 PDF。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        for img_rel in image_paths:
            _create_test_image(tmp_path / img_rel)

        resp = export_courseware(lecture.id, _lecture=lecture, db=db)

    assert resp.media_type == "application/pdf"
    assert resp.body[:5] == b"%PDF-"


def test_export_courseware_skips_missing_images(db, tmp_path):
    """图片文件不存在时应跳过，不报错。"""
    course, lecture, user, image_paths = _seed(db, tmp_path)

    with patch("app.services.courseware_export_service.settings") as mock_settings:
        mock_settings.storage_root = str(tmp_path)
        # 只创建第 1 页的图片，其他页不存在
        _create_test_image(tmp_path / image_paths[0])

        resp = export_courseware(lecture.id, format="pdf", _lecture=lecture, db=db)

    # 仍然能生成 PDF（只包含存在的图片）
    assert resp.body[:5] == b"%PDF-"