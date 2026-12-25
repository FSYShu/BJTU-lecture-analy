"""创建管理员账号。用法: uv run python scripts/seed_admin.py <username> <password>"""
import sys

from app.core.security import hash_password
from app.db.models import Admin
from app.db.session import get_db


def main():
    if len(sys.argv) != 3:
        print("用法: uv run python scripts/seed_admin.py <username> <password>")
        sys.exit(1)
    username, password = sys.argv[1], sys.argv[2]
    db = next(get_db())
    existing = db.query(Admin).filter_by(username=username).first()
    if existing:
        existing.hashed_password = hash_password(password)
        db.commit()
        print(f"已更新管理员 '{username}' 的密码")
    else:
        admin = Admin(username=username, hashed_password=hash_password(password))
        db.add(admin)
        db.commit()
        print(f"已创建管理员 '{username}'")


if __name__ == "__main__":
    main()