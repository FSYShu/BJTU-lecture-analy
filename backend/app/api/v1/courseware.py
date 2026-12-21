"""课件页查看端点。课件页重新生成走 /lectures/{id}/regenerate?target=courseware。"""

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import require_lecture_access
from app.db.models import CoursewarePage, Lecture
from app.db.session import get_db
from app.schemas.courseware_page import CoursewarePageOut

router = APIRouter()


@router.get(
    "/{lecture_id}/courseware-pages",
    response_model=list[CoursewarePageOut],
)
def list_courseware_pages(
    lecture_id: int,
    _lecture: Lecture = Depends(require_lecture_access),
    db: Session = Depends(get_db),
) -> list[CoursewarePage]:
    """按页序展示该课次的课件页列表。"""
    stmt = (
        select(CoursewarePage)
        .where(CoursewarePage.lecture_id == lecture_id)
        .order_by(CoursewarePage.page_no)
    )
    return list(db.execute(stmt).scalars())
