"""课件导出服务：将课件页图片打包为 PPTX / PDF 格式。"""

import io
import tempfile
from pathlib import Path

import img2pdf
from PIL import Image
from pptx import Presentation
from pptx.util import Inches

from app.config import settings


def _resolve_image_path_from_storage(image_path: str) -> Path:
    """通过 storage_root 解析图片路径（image_path 格式: courseware/{replay_id}/page_{n}.webp）。"""
    return Path(settings.storage_root) / image_path


def _ensure_pil_compatible(img_path: Path) -> Path:
    """img2pdf 和 python-pptx 不支持 WebP，需要转为 PNG 临时文件。

    如果图片已经是 PNG/JPG 则直接返回原路径。
    """
    if img_path.suffix.lower() in (".png", ".jpg", ".jpeg"):
        return img_path

    img = Image.open(img_path)
    tmp = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
    tmp.close()
    img.save(tmp.name, format="PNG")
    return Path(tmp.name)


def export_courseware_to_pptx(image_paths: list[str], output: io.BytesIO) -> None:
    """将课件页图片打包为 PPTX，每页一张幻灯片，图片撑满整个幻灯片。"""
    prs = Presentation()
    # 16:9 幻灯片尺寸
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)

    blank_layout = prs.slide_layouts[6]  # 空白布局
    temp_files: list[Path] = []

    try:
        for img_path_str in image_paths:
            img_path = _resolve_image_path_from_storage(img_path_str)
            if not img_path.exists():
                continue
            compatible_path = _ensure_pil_compatible(img_path)
            if compatible_path != img_path:
                temp_files.append(compatible_path)

            slide = prs.slides.add_slide(blank_layout)
            # 图片撑满整个幻灯片
            slide.shapes.add_picture(
                str(compatible_path),
                0,
                0,
                prs.slide_width,
                prs.slide_height,
            )

        prs.save(output)
    finally:
        for tmp in temp_files:
            tmp.unlink(missing_ok=True)


def export_courseware_to_pdf(image_paths: list[str], output_path: Path) -> int:
    """将课件页图片合并为 PDF 文件，直接写入磁盘路径。

    使用 img2pdf 生成兼容性好的 PDF，通过 outputstream 参数
    流式写入文件，避免将整个 PDF 加载到内存。

    Returns:
        写入的字节数（0 表示无有效图片）。
    """
    resolved: list[str] = []
    temp_files: list[Path] = []

    try:
        for img_path_str in image_paths:
            img_path = _resolve_image_path_from_storage(img_path_str)
            if img_path.exists():
                compatible_path = _ensure_pil_compatible(img_path)
                if compatible_path != img_path:
                    temp_files.append(compatible_path)
                resolved.append(str(compatible_path))

        if not resolved:
            output_path.write_bytes(b"")
            return 0

        with open(output_path, "wb") as f:
            img2pdf.convert(resolved, outputstream=f)
    finally:
        for tmp in temp_files:
            tmp.unlink(missing_ok=True)

    return output_path.stat().st_size


COURSEWARE_MIME_MAP = {
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "pdf": "application/pdf",
}
