"""M4 Step：课件页提取。从 vgaStreamHlsUrl 抽帧，pHash 换页检测，落库 courseware_pages。

对应 docs/12-summary-and-detailed-design.md §2.4.2：
- 按固定间隔抽帧（默认 2 秒），计算相邻帧感知哈希相似度；
- 低于阈值（默认 0.85）且连续达到最小帧数（默认 2 帧）时判定换页；
- 合并连续相同画面为同一页，记录页序号、首帧时间与图像；
- 课件流缺失记 COURSEWARE_STREAM_MISSING，提取失败记 COURSEWARE_EXTRACT_FAIL；
- 两者均不影响任务整体成功状态（降级策略）。
"""

from __future__ import annotations

import subprocess
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path

from loguru import logger
from PIL import Image

from app.config import settings
from app.pipeline import proc_registry
from app.pipeline.errors import StepError


def extract_courseware_pages(
    vga_stream_url: str,
    replay_id: str,
    duration_sec: float,
    progress_callback: Callable[[str, int, int, int], None] | None = None,
    task_id: int | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[dict]:
    """从课件流提取课件页，返回页面记录列表。

    每条记录包含：page_no, image_path, start_sec, end_sec, phash, width, height。
    图片存储在 courseware_image_dir/{replay_id}/ 下，与音频缓存命名保持一致。

    progress_callback(phase, current, total, pages) 在各阶段调用：
    - phase="frame"：抽帧进度（current=已抽取帧数, total=预估总帧数, pages=0）
    - phase="phash"：pHash 计算进度（current=已处理帧数, total=总帧数, pages=0）
    - phase="detect"：换页检测进度（current=已处理帧数, total=总帧数, pages=已检测到的页数）
    - phase="dedup"：去重进度（current=已处理页数, total=总页数, pages=去重后页数）
    - phase="save"：保存图片进度（current=已保存页数, total=总页数, pages=0）

    cancel_check() 在各阶段之间调用，抛出 StepError("CANCELLED") 时立即退出。
    """
    interval = settings.courseware_frame_interval
    threshold = settings.courseware_similarity_threshold
    min_consecutive = settings.courseware_min_consecutive_frames

    logger.info(
        "[courseware] 开始提取：replay_id={} duration={:.0f}s"
        " interval={}s threshold={} min_consecutive={}",
        replay_id,
        duration_sec,
        interval,
        threshold,
        min_consecutive,
    )

    out_dir = Path(settings.courseware_image_dir) / str(replay_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    logger.debug("[courseware] 输出目录：{}", out_dir)

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir)
        frames = _extract_frames(
            vga_stream_url, interval, tmp_path, task_id, duration_sec, progress_callback
        )
        if cancel_check:
            cancel_check()

        if len(frames) < 2:
            logger.warning("[courseware] 帧数不足（{}），跳过课件页提取", len(frames))
            return []

        phash_list = _compute_phashes(frames, progress_callback, cancel_check)
        if cancel_check:
            cancel_check()
        pages = _detect_pages(
            phash_list,
            frames,
            interval,
            threshold,
            min_consecutive,
            duration_sec,
            cancel_check,
            progress_callback,
        )
        logger.info("[courseware] 换页检测完成：{} 页（检测前）", len(pages))
        if cancel_check:
            cancel_check()

        pages = _dedup_pages(pages, threshold, progress_callback)
        logger.info("[courseware] 去重后剩余 {} 页", len(pages))
        if cancel_check:
            cancel_check()

        saved_pages = _save_page_images(pages, out_dir, replay_id, progress_callback, cancel_check)
        logger.info("[courseware] 课件页提取完成：{} 页", len(saved_pages))
        return saved_pages


def _extract_frames(
    stream_url: str,
    interval: float,
    out_dir: Path,
    task_id: int | None = None,
    duration_sec: float = 0,
    progress_callback: Callable[[str, int, int, int], None] | None = None,
) -> list[Path]:
    """用 ffmpeg 按固定间隔从课件流抽帧。

    进程注册到 proc_registry，用户取消时 proc_registry.terminate(task_id)
    能立即杀掉此 ffmpeg 进程。抽帧期间通过文件计数估算进度。
    """
    is_local = not stream_url.startswith(("http://", "https://"))

    if is_local:
        cmd = [
            "ffmpeg",
            "-v",
            "quiet",
            "-y",
            "-i",
            stream_url,
            "-vf",
            f"fps=1/{interval}",
            str(out_dir / "frame_%05d.jpg"),
        ]
    else:
        cmd = [
            "ffmpeg",
            "-v",
            "quiet",
            "-y",
            "-protocol_whitelist",
            "https,http,tcp,tls",
            "-rw_timeout",
            "10000000",
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-reconnect_delay_max",
            "5",
            "-http_persistent",
            "1",
            "-multiple_requests",
            "1",
            "-tls_verify",
            "0",
            "-i",
            stream_url,
            "-vf",
            f"fps=1/{interval}",
            str(out_dir / "frame_%05d.jpg"),
        ]
    logger.debug("[courseware] ffmpeg 命令：{}", " ".join(cmd))
    estimated_total = max(1, int(duration_sec / interval)) if duration_sec > 0 else 0
    monitor_stop = threading.Event()
    proc: subprocess.Popen | None = None
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if task_id is not None:
            proc_registry.register(task_id, proc)

        if progress_callback and estimated_total > 0:
            def _monitor() -> None:
                while not monitor_stop.is_set():
                    count = len(list(out_dir.glob("frame_*.jpg")))
                    progress_callback("frame", count, estimated_total, 0)
                    monitor_stop.wait(3)

            threading.Thread(target=_monitor, daemon=True).start()

        # 根据视频时长动态计算超时：长视频需要更多时间抽帧
        # 每分钟视频约需 20 秒抽帧（网络流），最少 courseware_frame_timeout 秒
        frame_timeout = (
            max(settings.courseware_frame_timeout, int(duration_sec / 3))
            if duration_sec > 0
            else settings.courseware_frame_timeout
        )
        stdout, stderr = proc.communicate(timeout=frame_timeout)
        if proc.returncode != 0:
            if task_id is not None and proc_registry.was_killed(task_id):
                raise StepError("CANCELLED", "用户取消", step="courseware")
            logger.warning(
                "[courseware] ffmpeg 返回码 {}，stderr: {}", proc.returncode, stderr[:500]
            )
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.communicate()
        logger.warning("[courseware] ffmpeg 抽帧超时（{}s）", frame_timeout)
    except FileNotFoundError:
        raise OSError("ffmpeg 未安装") from None
    finally:
        monitor_stop.set()
        if proc is not None:
            if task_id is not None:
                proc_registry.unregister(task_id)
                proc_registry.clear_killed(task_id)
                if proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=5)
                    except Exception:  # noqa: BLE001
                        pass

    frames = sorted(out_dir.glob("frame_*.jpg"))
    logger.info("[courseware] 抽取 {} 帧（间隔 {}s）", len(frames), interval)

    if progress_callback and estimated_total > 0:
        progress_callback("frame", len(frames), estimated_total, 0)

    return frames


def _compute_phashes(
    frames: list[Path],
    progress_callback: Callable[[str, int, int, int], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[str]:
    """对每帧计算 pHash，返回 hash hex 字符串列表。"""
    import imagehash

    hashes: list[str] = []
    total = len(frames)
    for i, fp in enumerate(frames):
        if cancel_check and (i + 1) % 10 == 0:
            cancel_check()
        img = Image.open(fp)
        h = imagehash.phash(img)
        hashes.append(str(h))
        if progress_callback and (i + 1) % 10 == 0 or i + 1 == total:
            progress_callback("phash", i + 1, total, 0)
    logger.debug("[courseware] 已计算 {} 帧的 pHash", len(hashes))
    return hashes


def _detect_pages(
    phash_list: list[str],
    frames: list[Path],
    interval: float,
    threshold: float,
    min_consecutive: int,
    duration_sec: float,
    cancel_check: Callable[[], None] | None = None,
    progress_callback: Callable[[str, int, int, int], None] | None = None,
) -> list[dict]:
    """基于 pHash 相似度检测换页，返回页面信息列表。

    算法：
    1. 第 0 帧为第 1 页的起始；
    2. 对后续每帧，与当前页代表帧的 pHash 比较相似度；
    3. 相似度 < 阈值时计入潜在换页计数；
    4. 连续 min_consecutive 帧低于阈值时确认换页，新页从首个低相似度帧开始；
    5. 相似度 >= 阈值时重置计数（当前帧属于当前页）。
    """
    import imagehash

    if not phash_list:
        return []

    pages: list[dict] = []
    current_page_start = 0
    current_page_phash = phash_list[0]
    low_sim_count = 0
    potential_new_page_start = 0
    total = len(phash_list)

    for i in range(1, len(phash_list)):
        if cancel_check and i % 100 == 0:
            cancel_check()
        h1 = imagehash.hex_to_hash(current_page_phash)
        h2 = imagehash.hex_to_hash(phash_list[i])
        diff = h1 - h2
        similarity = 1 - diff / 64.0

        if similarity < threshold:
            if low_sim_count == 0:
                potential_new_page_start = i
            low_sim_count += 1
            if low_sim_count >= min_consecutive:
                current_page_end = potential_new_page_start * interval
                pages.append(
                    {
                        "start_frame": current_page_start,
                        "end_frame": potential_new_page_start,
                        "start_sec": current_page_start * interval,
                        "end_sec": current_page_end,
                        "phash": current_page_phash,
                        "frame_path": str(frames[current_page_start]),
                    }
                )
                logger.debug(
                    "[courseware] 换页：帧 {} → {}（similarity={:.3f} < {}），页 {} 结束于 {:.1f}s",
                    i,
                    potential_new_page_start,
                    similarity,
                    threshold,
                    len(pages),
                    current_page_end,
                )
                current_page_start = potential_new_page_start
                current_page_phash = phash_list[i]
                low_sim_count = 0
        else:
            low_sim_count = 0

        if progress_callback and (i % 100 == 0 or i == total - 1):
            progress_callback("detect", i, total, len(pages))

    pages.append(
        {
            "start_frame": current_page_start,
            "end_frame": len(phash_list),
            "start_sec": current_page_start * interval,
            "end_sec": duration_sec,
            "phash": current_page_phash,
            "frame_path": str(frames[current_page_start]),
        }
    )

    if progress_callback:
        progress_callback("detect", total, total, len(pages))

    return pages


def _dedup_pages(
    pages: list[dict],
    threshold: float,
    progress_callback: Callable[[str, int, int, int], None] | None = None,
) -> list[dict]:
    """对所有课件页做 pHash 相似度去重（非仅相邻页）。

    _detect_pages 基于帧间变化检测换页，但可能存在误判：老师翻回之前的页面
    会被检测为新页，而它与已存在的某页内容相同。此函数对每页与所有已保留页
    做 pHash 比较，相似度 >= 阈值则跳过（保留先出现的页）。
    """
    import imagehash

    if len(pages) < 2:
        return pages

    deduped: list[dict] = []
    deduped_hashes: list[object] = []
    skipped = 0
    total = len(pages)

    for idx, page in enumerate(pages):
        h2 = imagehash.hex_to_hash(page["phash"])
        is_dup = False
        for h1 in deduped_hashes:
            similarity = 1 - (h1 - h2) / 64.0
            if similarity >= threshold:
                logger.debug("[courseware] 去重：跳过重复页（similarity={:.3f}）", similarity)
                is_dup = True
                skipped += 1
                break
        if not is_dup:
            deduped.append(page)
            deduped_hashes.append(h2)

        if progress_callback and ((idx + 1) % 5 == 0 or idx + 1 == total):
            progress_callback("dedup", idx + 1, total, len(deduped))

    if skipped:
        logger.info("[courseware] 去重：跳过 {} 个重复页，保留 {} 页", skipped, len(deduped))
    return deduped


def _save_page_images(
    pages: list[dict],
    out_dir: Path,
    replay_id: str,
    progress_callback: Callable[[str, int, int, int], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[dict]:
    """将每页的代表帧保存为 WebP + 缩略图，返回落库用的页面记录列表。"""
    WEBP_QUALITY = 75
    THUMBNAIL_WIDTH = 400

    saved: list[dict] = []
    total = len(pages)
    for page_no, page in enumerate(pages, start=1):
        if cancel_check:
            cancel_check()
        src = Path(page["frame_path"])
        if not src.is_file():
            logger.warning("[courseware] 页 {} 源帧不存在：{}", page_no, src)
            continue

        img = Image.open(src)
        width, height = img.size

        # 保存 WebP 原图（q75）
        dest = out_dir / f"page_{page_no}.webp"
        img.save(dest, format="WEBP", quality=WEBP_QUALITY)

        # 生成缩略图（400px 宽）
        thumb = img.copy()
        thumb.thumbnail((THUMBNAIL_WIDTH, int(height * THUMBNAIL_WIDTH / width)), Image.LANCZOS)
        thumb_dest = out_dir / f"page_{page_no}_thumb.webp"
        thumb.save(thumb_dest, format="WEBP", quality=WEBP_QUALITY)

        rel_path = f"courseware/{replay_id}/page_{page_no}.webp"
        thumb_rel_path = f"courseware/{replay_id}/page_{page_no}_thumb.webp"
        saved.append(
            {
                "page_no": page_no,
                "image_path": rel_path,
                "thumbnail_path": thumb_rel_path,
                "start_sec": round(page["start_sec"], 2),
                "end_sec": round(page["end_sec"], 2) if page["end_sec"] else None,
                "phash": page["phash"],
                "width": width,
                "height": height,
            }
        )
        logger.debug("[courseware] 已保存页 {}：{}x{} → {}", page_no, width, height, dest.name)

        if progress_callback:
            progress_callback("save", page_no, total, 0)

    logger.info("[courseware] 页面图片保存完成：{}/{} 页", len(saved), len(pages))
    return saved
