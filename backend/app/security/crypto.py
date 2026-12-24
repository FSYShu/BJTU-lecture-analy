"""对称加密工具，用于敏感字段（如 API Key）的加密存储。

使用 Fernet（AES-128-CBC + HMAC-SHA256）对称加密，
密钥从 ``settings.secret_key`` 通过 PBKDF2HMAC 派生，无需额外配置。
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.config import settings

_PBKDF2_ITERATIONS = 480_000
_SALT = b"bjtu-lecture-analy-apikey-encryption"


def _derive_fernet_key() -> bytes:
    """从 secret_key 派生 Fernet 密钥（确定性，同一 secret_key 始终产出同一密钥）。"""
    raw = hashlib.pbkdf2_hmac(
        "sha256",
        settings.secret_key.encode("utf-8"),
        _SALT,
        _PBKDF2_ITERATIONS,
    )
    return base64.urlsafe_b64encode(raw)


_fernet = Fernet(_derive_fernet_key())


def encrypt(plaintext: str) -> str:
    """加密明文，返回 base64 token 字符串。"""
    return _fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")


def decrypt(ciphertext: str) -> str:
    """解密 base64 token 字符串，返回明文。"""
    return _fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")


def try_decrypt(ciphertext: str) -> str | None:
    """尝试解密；失败（非加密数据/损坏）时返回 None，用于迁移判断。"""
    try:
        return decrypt(ciphertext)
    except (InvalidToken, Exception):
        return None