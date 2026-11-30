"""Fixed-window rate limiter stored in Postgres (no Redis => cheaper to run). Cleanup: scripts/maintenance.py."""
import time

from . import db
from .errors import err


async def check(key: str, limit: int, window_s: int) -> None:
    now = int(time.time())
    ws = now - now % window_s
    async with db.tx(role="system") as conn:  # own transaction so the counter survives the request failing
        count = await conn.fetchval(
            "INSERT INTO rate_limits(key,window_start,count) VALUES($1,to_timestamp($2),1) "
            "ON CONFLICT (key,window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count", key, ws)
    if count > limit:
        raise err("RATE_LIMITED", headers={"Retry-After": str(max(1, ws + window_s - now))},
                  details={"retryAfterSeconds": max(1, ws + window_s - now)})
