"""管理员：授权管理与异常处理。P0-09/14，FR-13。"""
import re
import shutil
from datetime import datetime
from pathlib import Path

import httpx2 as httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import get_current_admin
from app.config import settings
from app.core.audio_lock import is_locked
from app.db.models import Admin, Course, CourseAuthorization, ParseTask, User
from app.db.session import get_db
from app.services import authorization_service

router = APIRouter()


class GrantIn(BaseModel):
    course_id: int
    user_id: str


@router.get("/authorizations")
def list_authorizations(
    admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)
) -> list[dict]:
    rows = (
        db.query(CourseAuthorization, Course.title, Course.course_num, Course.fz_id, User.user_id)
        .join(Course, Course.id == CourseAuthorization.course_id)
        .join(User, User.user_id == CourseAuthorization.user_id)
        .filter(Course.source == "platform")
        .order_by(CourseAuthorization.id.desc())
        .all()
    )
    return [
        {
            "id": a.id,
            "course_id": a.course_id,
            "user_id": a.user_id,
            "course_title": title,
            "course_num": course_num,
            "fz_id": fz_id,
            "student_name": user_id,
            "granted_by": a.granted_by,
            "created_at": a.created_at.isoformat() if a.created_at else None,
        }
        for a, title, course_num, fz_id, user_id in rows
    ]


@router.post("/authorizations", status_code=201)
def grant(
    body: GrantIn,
    admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
) -> dict:
    auth = authorization_service.grant(db, body.course_id, body.user_id, admin.user_id)
    return {"id": auth.id, "course_id": auth.course_id, "user_id": auth.user_id}


@router.post("/authorizations/{auth_id}/revoke")
def revoke(
    auth_id: int,
    admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
) -> dict:
    authorization_service.revoke(db, auth_id)
    return {"id": auth_id}


@router.get("/courses", response_model=list[dict])
def list_admin_courses(
    admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)
) -> list[dict]:
    courses = (
        db.query(Course)
        .filter(Course.source == "platform")
        .order_by(Course.title)
        .all()
    )
    return [
        {
            "id": c.id,
            "title": c.title,
            "course_num": c.course_num,
            "fz_id": c.fz_id,
        }
        for c in courses
    ]


@router.get("/users", response_model=list[dict])
def list_admin_users(
    admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)
) -> list[dict]:
    users = (
        db.query(User)
        .order_by(User.user_id)
        .all()
    )
    return [
        {"user_id": u.user_id, "role": u.role}
        for u in users
    ]


@router.get("/tasks/failed", response_model=list[dict])
def list_failed_tasks(
    admin: Admin = Depends(get_current_admin), db: Session = Depends(get_db)
) -> list[ParseTask]:
    tasks = db.query(ParseTask).filter(ParseTask.status == "failed").all()
    return [
        {
            "id": t.id,
            "course_id": t.course_id,
            "error_code": t.error_code,
            "error_message": t.error_message,
        }
        for t in tasks
    ]

# ---------- 存储管理 ----------

_STORAGE_DIRS = [
    {"key": "video", "label": "视频缓存", "path_attr": "video_cache_dir"},
    {"key": "audio", "label": "音频缓存", "path_attr": "audio_cache_dir"},
    {"key": "preview_export", "label": "预览和导出文件缓存",
     "path_attr": "export_dir", "extra_paths": ["previews"]},
    {"key": "courseware", "label": "课件图片", "path_attr": "courseware_image_dir"},
    {"key": "log", "label": "日志文件", "path_attr": "log_dir"},
]


def _dir_size(path: Path) -> tuple[int, int]:
    """返回 (总字节数, 文件数)。"""
    if not path.exists():
        return 0, 0
    total = 0
    count = 0
    for f in path.rglob("*"):
        if f.is_file() and f.name != ".gitkeep":
            try:
                total += f.stat().st_size
                count += 1
            except OSError:
                pass
    return total, count


def _dir_files(path: Path) -> list[dict]:
    """返回目录下所有文件的详情列表。"""
    if not path.exists():
        return []
    files = []
    for f in path.rglob("*"):
        if f.is_file() and f.name != ".gitkeep":
            try:
                st = f.stat()
                files.append({
                    "name": f.name,
                    "path": str(f.relative_to(path)).replace("\\", "/"),
                    "size": st.st_size,
                    "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(),
                })
            except OSError:
                pass
    files.sort(key=lambda x: x["size"], reverse=True)
    return files


@router.get("/storage/stats")
def storage_stats(admin: Admin = Depends(get_current_admin)) -> dict:
    disk = shutil.disk_usage(settings.storage_root)
    dirs = []
    project_total = 0
    for d in _STORAGE_DIRS:
        paths = [Path(getattr(settings, d["path_attr"]))]
        for extra in d.get("extra_paths", []):
            paths.append(Path(settings.storage_root) / extra)
        total_size = 0
        total_count = 0
        all_files = []
        for p in paths:
            s, c = _dir_size(p)
            total_size += s
            total_count += c
            all_files.extend(_dir_files(p))
        all_files.sort(key=lambda x: x["size"], reverse=True)
        project_total += total_size
        dirs.append({
            "key": d["key"],
            "label": d["label"],
            "size": total_size,
            "count": total_count,
            "files": all_files,
        })
    project_root_size, _ = _dir_size(Path(settings.storage_root).parent.parent)
    return {
        "disk": {"total": disk.total, "used": disk.used, "free": disk.free},
        "project_total": project_total,
        "project_root_size": project_root_size,
        "dirs": dirs,
    }


class CleanupIn(BaseModel):
    target: str  # video / audio / preview_export / log / all


class CleanupFilesIn(BaseModel):
    files: list[dict]  # [{"dir_key": "video", "path": "xxx.mp4"}, ...]


@router.post("/storage/cleanup")
def storage_cleanup(body: CleanupIn, admin: Admin = Depends(get_current_admin)) -> dict:
    from app.core.cleanup import cleanup_dir
    targets = (
        _STORAGE_DIRS
        if body.target == "all"
        else [d for d in _STORAGE_DIRS if d["key"] == body.target]
    )
    if not targets:
        raise HTTPException(status_code=400, detail="无效的清理目标")
    result = {}
    for d in targets:
        p = Path(getattr(settings, d["path_attr"]))
        if d["key"] == "preview":
            p = p / "previews"
        if d["key"] in ("video", "audio", "export"):
            removed = cleanup_dir(str(p), settings.cache_retention_days)
        else:
            removed = 0
            if p.exists():
                for f in p.rglob("*"):
                    if f.is_file() and f.name != ".gitkeep":
                        try:
                            f.unlink()
                            removed += 1
                        except OSError:
                            pass
        result[d["key"]] = removed
    return {"cleaned": result}


@router.post("/storage/cleanup-files")
def storage_cleanup_files(body: CleanupFilesIn, admin: Admin = Depends(get_current_admin)) -> dict:
    removed = 0
    errors = []
    for item in body.files:
        dir_key = item.get("dir_key", "")
        file_path = item.get("path", "")
        dir_config = next((d for d in _STORAGE_DIRS if d["key"] == dir_key), None)
        if not dir_config:
            errors.append(f"无效的目录: {dir_key}")
            continue
        base_path = Path(getattr(settings, dir_config["path_attr"]))
        if dir_key == "preview":
            base_path = base_path / "previews"
        target = (base_path / file_path).resolve()
        if not str(target).startswith(str(base_path.resolve())):
            errors.append(f"路径越界: {file_path}")
            continue
        if target.is_file():
            if is_locked(str(target)):
                errors.append(f"文件被任务占用，跳过: {file_path}")
                continue
            try:
                target.unlink()
                removed += 1
            except OSError as e:
                errors.append(f"删除失败: {file_path} ({e})")
    return {"removed": removed, "errors": errors}

# ---------- 日志查看 ----------

@router.get("/logs")
def list_logs(admin: Admin = Depends(get_current_admin)) -> list[dict]:
    """列出日志目录下所有日志文件。"""
    log_dir = Path(settings.log_dir)
    if not log_dir.exists():
        return []
    files = []
    for f in log_dir.iterdir():
        if f.is_file() and f.name.endswith(".log"):
            try:
                st = f.stat()
                files.append({
                    "name": f.name,
                    "size": st.st_size,
                    "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(),
                })
            except OSError:
                pass
    files.sort(key=lambda x: x["mtime"], reverse=True)
    return files


@router.get("/logs/{filename}")
def read_log(
    filename: str,
    tail: int = 500,
    admin: Admin = Depends(get_current_admin),
) -> dict:
    """读取日志文件内容，返回最后 tail 行。"""
    log_dir = Path(settings.log_dir).resolve()
    target = (log_dir / filename).resolve()
    # 防止路径越界
    if not str(target).startswith(str(log_dir)):
        raise HTTPException(status_code=400, detail="无效的文件名")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="日志文件不存在")
    try:
        with open(target, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        total = len(lines)
        tail_lines = lines[-tail:] if tail > 0 else lines
        return {
            "filename": filename,
            "total_lines": total,
            "lines": [line.rstrip("\n") for line in tail_lines],
            "returned": len(tail_lines),
        }
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"读取日志失败: {e}") from e

# ---------- 远程日志代理（绕过 CORS） ----------

_REMOTE_TIMEOUT = 15.0
_NGINX_LINK_RE = re.compile(
    r'<a href="([^"]+\.log)">[^<]+</a>\s+(\d+-\w+-\d+\s+\d+:\d+)\s+([\dKM]+)'
)


@router.get("/remote-logs")
def list_remote_logs(
    source: str = "http://101.201.48.104:8088",
    admin: Admin = Depends(get_current_admin),
) -> list[dict]:
    """代理请求 nginx 静态目录列表，解析返回日志文件列表。"""
    try:
        with httpx.Client(timeout=_REMOTE_TIMEOUT) as c:
            resp = c.get(source.rstrip("/"))
        if resp.status_code != 200:
            raise HTTPException(
                status_code=resp.status_code,
                detail=f"远程服务器返回错误: {resp.text[:200]}",
            )
        files = []
        for name, mtime, size_str in _NGINX_LINK_RE.findall(resp.text):
            if size_str.endswith("K"):
                size = int(float(size_str[:-1]) * 1024)
            elif size_str.endswith("M"):
                size = int(float(size_str[:-1]) * 1024 * 1024)
            else:
                size = int(size_str)
            files.append({
                "name": name,
                "size": size,
                "mtime": mtime,
            })
        files.sort(key=lambda x: x["mtime"], reverse=True)
        return files
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="远程服务器请求超时") from None
    except httpx.ConnectError:
        raise HTTPException(status_code=502, detail="无法连接远程服务器") from None


@router.get("/remote-logs/{filename}")
def read_remote_log(
    filename: str,
    source: str = "http://101.201.48.104:8088",
    tail: int = 500,
    admin: Admin = Depends(get_current_admin),
) -> dict:
    """代理请求远程日志文件完整内容，返回真实总行数和 tail 行。"""
    url = f"{source.rstrip('/')}/{filename}"
    try:
        with httpx.Client(timeout=60.0) as c:
            resp = c.get(url)
        if resp.status_code != 200:
            raise HTTPException(
                status_code=resp.status_code,
                detail=f"远程服务器返回错误: {resp.text[:200]}",
            )
        all_lines = resp.text.split("\n")
        # 去掉末尾空行
        if all_lines and all_lines[-1] == "":
            all_lines.pop()
        total = len(all_lines)
        tail_lines = all_lines[-tail:] if tail > 0 else all_lines
        return {
            "filename": filename,
            "total_lines": total,
            "lines": tail_lines,
            "returned": len(tail_lines),
        }
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="远程服务器请求超时") from None
    except httpx.ConnectError:
        raise HTTPException(status_code=502, detail="无法连接远程服务器") from None
