"""课件导出服务：将课件页图片打包为 PPTX / PDF 格式。"""

import io
from pathlib import Path

import img2pdf
from pptx import Presentation
from pptx.util import Inches

from app.config import settings


def _resolve_image_path_from_storage(image_path: str) -> Path:
    """通过 storage_root 解析图片路径（image_path 格式: courseware/{replay_id}/page_{n}.png）。"""
    return Path(settings.storage_root) / image_path


def export_courseware_to_pptx(image_paths: list[str], output: io.BytesIO) -> None:
    """将课件页图片打包为 PPTX，每页一张幻灯片，图片撑满整个幻灯片。"""
    prs = Presentation()
    # 16:9 幻灯片尺寸
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)

    blank_layout = prs.slide_layouts[6]  # 空白布局

    for img_path_str in image_paths:
        img_path = _resolve_image_path_from_storage(img_path_str)
        if not img_path.exists():
            continue
        slide = prs.slides.add_slide(blank_layout)
        # 图片撑满整个幻灯片
        slide.shapes.add_picture(
            str(img_path),
            0,
            0,
            prs.slide_width,
            prs.slide_height,
        )

    prs.save(output)


def export_courseware_to_pdf(image_paths: list[str], output_path: Path) -> int:
    """将课件页图片合并为 PDF 文件，直接写入磁盘路径。

    使用 img2pdf 生成兼容性好的 PDF，通过 outputstream 参数
    流式写入文件，避免将整个 PDF 加载到内存。

    Returns:
        写入的字节数（0 表示无有效图片）。
    """
    resolved: list[str] = []
    for img_path_str in image_paths:
        img_path = _resolve_image_path_from_storage(img_path_str)
        if img_path.exists():
            resolved.append(str(img_path))

    if not resolved:
        output_path.write_bytes(b"")
        return 0

    with open(output_path, "wb") as f:
        img2pdf.convert(resolved, outputstream=f)

    return output_path.stat().st_size


COURSEWARE_MIME_MAP = {
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "pdf": "application/pdf",
}
