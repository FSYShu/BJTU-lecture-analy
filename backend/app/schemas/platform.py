"""课程平台对接 schema。"""

from pydantic import BaseModel

from app.schemas.user import UserOut


class SsoLoginIn(BaseModel):
    username: str
    password: str


class SsoLoginOut(BaseModel):
    user_id: str
    access_token: str
    refresh_token: str
    user: UserOut


class SyncCoursesOut(BaseModel):
    synced: int
    total: int


class ReplayOut(BaseModel):
    id: int
    lecture_id: int | None = None
    video_id: str | None = None
    class_room: str | None = None
    course_name: str | None = None
    teacher_name: str | None = None
    teach_time_str: str | None = None
    class_begin_time: str | None = None
    class_end_time: str | None = None
    course_between: str | None = None
    uuid: str | None = None
    latest_task_status: str | None = None
    has_result: bool = False
    has_full_result: bool = False


class QrCodeInitOut(BaseModel):
    session_id: str
    ctid_qr_text: str
    wework_qr_image: str
    expires_at: float


class QrCodeStatusOut(BaseModel):
    status: str  # waiting | success | expired
    access_token: str | None = None
    refresh_token: str | None = None
    user: UserOut | None = None


class ReplayStreamOut(BaseModel):
    video_url: str
