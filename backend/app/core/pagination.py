"""Opaque keyset cursors ordered by (created_at, id)."""
import base64
import json
from datetime import datetime
from uuid import UUID

from .errors import err


def encode_cursor(created_at: datetime, id_: UUID) -> str:
    return base64.urlsafe_b64encode(json.dumps([created_at.isoformat(), str(id_)]).encode()).decode()


def decode_cursor(c: str | None):
    if not c:
        return None
    try:
        ts, id_ = json.loads(base64.urlsafe_b64decode(c.encode()))
        return datetime.fromisoformat(ts), UUID(id_)
    except Exception:
        raise err("INVALID_CURSOR")


def clamp_limit(limit: int | None) -> int:
    if limit is None:
        return 25
    if not 1 <= limit <= 100:
        raise err("VALIDATION_ERROR", field_errors={"limit": "Must be between 1 and 100."})
    return limit
