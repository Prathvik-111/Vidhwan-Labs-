"""Idempotent writes: same actor+route+key+body => original response; same key + other body => 409.
The key row is inserted INSIDE the business transaction, so a crash can never leave a half-done key."""
import hashlib
import json
import re

from fastapi import Header, Request

from .envelope import to_json
from .errors import err

_KEY = re.compile(r"^[\x21-\x7e]{8,128}$")


def idem_key(idempotency_key: str | None = Header(default=None)) -> str:
    if not idempotency_key or not _KEY.fullmatch(idempotency_key):
        raise err("VALIDATION_ERROR", field_errors={"Idempotency-Key": "Required: 8-128 printable characters."})
    return idempotency_key


async def run(conn, ctx, request: Request, key: str, body, fn, *, status: int = 200):
    """Execute `fn()` once per key. Returns (status, data)."""
    fp = hashlib.sha256(json.dumps(to_json(body), sort_keys=True).encode()).hexdigest()
    route = f"{request.method} {request.url.path}"
    row = await conn.fetchrow(
        "INSERT INTO idempotency_keys(tenant_id,actor_id,route,key,fingerprint) VALUES($1,$2,$3,$4,$5) "
        "ON CONFLICT (tenant_id,actor_id,route,key) DO NOTHING RETURNING id",
        ctx.tenant_id, ctx.user_id, route, key, fp)
    if row is None:
        prev = await conn.fetchrow(
            "SELECT fingerprint,response_status,response_json FROM idempotency_keys "
            "WHERE tenant_id=$1 AND actor_id=$2 AND route=$3 AND key=$4", ctx.tenant_id, ctx.user_id, route, key)
        if prev["fingerprint"] != fp:
            raise err("IDEMPOTENCY_KEY_REUSED")
        if prev["response_json"] is None:
            raise err("CONFLICT", "The original request is still being processed.")
        return prev["response_status"], prev["response_json"]
    data = to_json(await fn())
    await conn.execute("UPDATE idempotency_keys SET response_status=$2, response_json=$3 WHERE id=$1",
                       row["id"], status, data)
    return status, data
