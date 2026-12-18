"""/me 端点与 Token 鉴权测试。P0-09。

登录入口已切换为 SSO（/api/v1/platform/sso-login），密码登录端点已移除。
本文件测试 /me 端点与 JWT 鉴权链路，token 通过 create_access_token 直接生成。
"""
from datetime import datetime, timedelta, timezone

from jose import jwt as jose_jwt
from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import create_access_token, decode_access_token
from app.services.auth_service import create_user

ME_URL = "/api/v1/auth/me"


def _auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_me_success(client, db: Session) -> None:
    user = create_user(db, "alice", role="teacher")
    token = create_access_token(user.user_id, {"role": user.role})

    resp = client.get(ME_URL, headers=_auth_headers(token))

    assert resp.status_code == 200
    assert resp.json()["user_id"] == "alice"
    assert resp.json()["role"] == "teacher"


def test_me_without_token(client) -> None:
    resp = client.get(ME_URL)

    assert resp.status_code == 401


def test_me_with_malformed_header(client) -> None:
    resp = client.get(ME_URL, headers={"Authorization": "NotBearer abc"})

    assert resp.status_code == 401


def test_me_with_invalid_token(client) -> None:
    resp = client.get(ME_URL, headers=_auth_headers("this.is.not.a.jwt"))

    assert resp.status_code == 401


def test_me_tampered_token(client, db: Session) -> None:
    user = create_user(db, "alice", role="teacher")
    token = create_access_token(user.user_id, {"role": user.role})

    resp = client.get(ME_URL, headers=_auth_headers(token[:-2] + "xx"))

    assert resp.status_code == 401


def test_me_expired_token(client, db: Session) -> None:
    user = create_user(db, "alice", role="teacher")
    token = jose_jwt.encode(
        {
            "sub": user.user_id,
            "role": user.role,
            "iat": datetime.now(timezone.utc) - timedelta(hours=9),
            "exp": datetime.now(timezone.utc) - timedelta(seconds=1),
        },
        settings.secret_key,
        algorithm=settings.jwt_algorithm,
    )

    resp = client.get(ME_URL, headers=_auth_headers(token))

    assert resp.status_code == 401


def test_me_rejects_inactive_user(client, db: Session) -> None:
    user = create_user(db, "disabled", role="teacher")
    user.is_active = False
    db.commit()

    token = create_access_token(user.user_id, {"role": user.role})

    resp = client.get(ME_URL, headers=_auth_headers(token))

    assert resp.status_code == 401


def test_me_token_of_deleted_user(client, db: Session) -> None:
    create_user(db, "ghost", role="teacher")
    token = jose_jwt.encode(
        {"sub": "nonexistent", "role": "teacher",
         "exp": datetime.now(timezone.utc) + timedelta(minutes=5)},
        settings.secret_key,
        algorithm=settings.jwt_algorithm,
    )

    resp = client.get(ME_URL, headers=_auth_headers(token))

    assert resp.status_code == 401


def test_me_empty_bearer_token(client) -> None:
    resp = client.get(ME_URL, headers={"Authorization": "Bearer "})

    assert resp.status_code == 401


def test_token_decode_roundtrip(client, db: Session) -> None:
    user = create_user(db, "bob", role="student")
    token = create_access_token(user.user_id, {"role": user.role})

    payload = decode_access_token(token)
    assert payload["sub"] == "bob"
    assert payload["role"] == "student"