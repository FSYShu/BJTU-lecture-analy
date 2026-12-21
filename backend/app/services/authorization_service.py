"""课程授权服务。P0-09，FR-13。"""

from datetime import datetime

from sqlalchemy.orm import Session

from app.db.models import CourseAuthorization


def grant(db: Session, course_id: int, user_id: str, granted_by: str) -> CourseAuthorization:
    now = datetime.now().replace(microsecond=0)
    auth = CourseAuthorization(
        course_id=course_id,
        user_id=user_id,
        granted_by=granted_by,
        valid_from=now,
    )
    db.add(auth)
    db.commit()
    db.refresh(auth)
    return auth


def revoke(db: Session, auth_id: int) -> None:
    auth = db.get(CourseAuthorization, auth_id)
    if not auth:
        from app.core.exceptions import AppError

        raise AppError("AUTH_NOT_FOUND", "授权记录不存在", 404)
    db.delete(auth)
    db.commit()
