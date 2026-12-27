"""对称加密工具，用于敏感字段（如 API Key）的加密存储。

使用 Fernet（AES-128-CBC + HMAC-SHA256）对称加密，
密钥从 ``settings.secret_key`` + 环境变量 salt + per-user salt 通过 PBKDF2HMAC 派生。
"""

import base64
import hashlib
import os

from cryptography.fernet import Fernet, InvalidToken

from app.config import settings

_PBKDF2_ITERATIONS = 480_000
_LEGACY_SALT = b"bjtu-lecture-analy-apikey-encryption"


def _derive_fernet_key(salt: bytes) -> bytes:
    """从 secret_key + salt 派生 Fernet 密钥（确定性，同一输入始终产出同一密钥）。"""
    raw = hashlib.pbkdf2_hmac(
        "sha256",
        settings.secret_key.encode("utf-8"),
        salt,
        _PBKDF2_ITERATIONS,
    )
    return base64.urlsafe_b64encode(raw)


def _get_salt(user_id: str | None = None) -> bytes:
    """构建加密 salt：环境变量 ENCRYPTION_SALT + user_id（per-user 隔离）。"""
    base_salt = os.environ.get("ENCRYPTION_SALT", "bjtu-lecture-analy").encode("utf-8")
    if user_id:
        return base_salt + b":" + user_id.encode("utf-8")
    return base_salt


def encrypt(plaintext: str, user_id: str | None = None) -> str:
    """加密明文，返回 base64 token 字符串。"""
    fernet = Fernet(_derive_fernet_key(_get_salt(user_id)))
    return fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")


def decrypt(ciphertext: str, user_id: str | None = None) -> str:
    """解密 base64 token 字符串，返回明文。"""
    fernet = Fernet(_derive_fernet_key(_get_salt(user_id)))
    return fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")


def try_decrypt(ciphertext: str, user_id: str | None = None) -> str | None:
    """尝试解密；失败（非加密数据/损坏）时返回 None，用于迁移判断。"""
    try:
        return decrypt(ciphertext, user_id)
    except InvalidToken:
        return None

def legacy_decrypt(ciphertext: str) -> str | None:
    """用旧版硬编码 salt 解密（迁移用）。成功返回明文，失败返回 None。"""
    try:
        fernet = Fernet(_derive_fernet_key(_LEGACY_SALT))
        return fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except InvalidToken:
        return None