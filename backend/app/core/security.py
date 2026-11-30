"""Passwords (argon2id), JWT access tokens, refresh tokens, pseudonymised ids."""
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from starlette.concurrency import run_in_threadpool

from .config import get_settings
from .errors import err

_ph = PasswordHasher()
DUMMY_HASH = _ph.hash("not-a-real-password")  # equalises timing for unknown emails


async def hash_password(pw: str) -> str:
    return await run_in_threadpool(_ph.hash, pw)  # CPU-heavy: keep off the event loop


async def verify_password(hash_: str | None, pw: str) -> bool:
    def _v() -> bool:
        try:
            return _ph.verify(hash_ or DUMMY_HASH, pw) and hash_ is not None
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    return await run_in_threadpool(_v)


def create_access_token(user_id: UUID, session_id: UUID) -> tuple[str, int]:
    s = get_settings()
    now = datetime.now(timezone.utc)
    ttl = timedelta(minutes=s.access_ttl_minutes)
    token = jwt.encode({"sub": str(user_id), "sid": str(session_id), "typ": "access",
                        "iat": now, "exp": now + ttl}, s.jwt_secret, algorithm="HS256")
    return token, int(ttl.total_seconds())


def decode_access_token(token: str) -> dict:
    try:
        claims = jwt.decode(token, get_settings().jwt_secret, algorithms=["HS256"],
                            options={"require": ["exp", "sub", "sid"]})
    except jwt.PyJWTError:
        raise err("UNAUTHENTICATED")
    if claims.get("typ") != "access":
        raise err("UNAUTHENTICATED")
    return claims


def new_opaque_token() -> tuple[str, str]:
    t = secrets.token_urlsafe(32)
    return t, hash_token(t)


def hash_token(t: str) -> str:
    return hashlib.sha256(t.encode()).hexdigest()


def pseudonym(user_id: UUID | str) -> str:
    """Stable, non-reversible actor id for usage analytics (HMAC with a secret key)."""
    return hmac.new(get_settings().pseudonym_key.encode(), str(user_id).encode(), hashlib.sha256).hexdigest()[:32]


def short_hash(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()[:32]
