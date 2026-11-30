"""Field-level encryption for answer keys (Fernet = AES-128-CBC + HMAC).
DATA_ENCRYPTION_KEY may hold SEVERAL comma-separated keys: the FIRST encrypts, ALL can decrypt.
Rotate by prepending a new key, redeploy, (optionally re-encrypt old rows), then drop the old key."""
import json
from functools import lru_cache

from cryptography.fernet import Fernet, MultiFernet

from .config import get_settings


@lru_cache
def _f() -> MultiFernet:
    keys = [k.strip() for k in get_settings().data_encryption_key.split(",") if k.strip()]
    return MultiFernet([Fernet(k.encode()) for k in keys])


def encrypt_json(obj) -> str:
    return _f().encrypt(json.dumps(obj).encode()).decode()


def decrypt_json(token: str):
    return json.loads(_f().decrypt(token.encode()))


def encrypt_blob(data: bytes) -> bytes:
    return _f().encrypt(data)


def decrypt_blob(token: bytes) -> bytes:
    return _f().decrypt(bytes(token))
