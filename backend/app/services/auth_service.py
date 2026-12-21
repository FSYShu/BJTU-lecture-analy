"""认证服务。"""

from sqlalchemy.orm import Session

from app.db.models import User


def create_user(db: Session, user_id: str, role: str = "student") -> User:
    user = User(user_id=user_id, role=role, is_active=True)
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
