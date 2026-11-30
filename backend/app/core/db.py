"""Database access. Every request runs in ONE transaction whose settings (actor, tenant, role)
are read by Postgres row-level security policies. No query can escape its tenant."""
import json
from contextlib import asynccontextmanager

import asyncpg

from .config import get_settings

_pool: asyncpg.Pool | None = None


def _dumps(v):
    return json.dumps(v, default=str)


async def _init_conn(conn: asyncpg.Connection):
    for t in ("jsonb", "json"):
        await conn.set_type_codec(t, encoder=_dumps, decoder=json.loads, schema="pg_catalog")


async def init_pool():
    global _pool
    s = get_settings()
    _pool = await asyncpg.create_pool(s.database_url, min_size=s.db_pool_min, max_size=s.db_pool_max,
                                      statement_cache_size=s.db_statement_cache_size,
                                      init=_init_conn, command_timeout=30)


async def close_pool():
    global _pool
    if _pool:
        await _pool.close()
        _pool = None


def _s(v) -> str:
    return "" if v is None else str(v)


@asynccontextmanager
async def tx(ctx=None, *, actor_id=None, tenant_id=None, role=None):
    """Open a transaction with RLS context applied (SET LOCAL semantics via set_config(..., true)).
    Raise inside the block => everything rolls back."""
    if ctx is not None:
        actor_id, tenant_id, role = ctx.user_id, ctx.tenant_id, ctx.role
    assert _pool is not None, "pool not initialised"
    async with _pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute(
                "SELECT set_config('app.actor_id',$1,true), set_config('app.tenant_id',$2,true), set_config('app.role',$3,true)",
                _s(actor_id), _s(tenant_id), role or "system")
            yield conn


async def set_tenant(conn: asyncpg.Connection, tenant_id):
    await conn.execute("SELECT set_config('app.tenant_id',$1,true)", _s(tenant_id))


async def ping() -> bool:
    try:
        assert _pool is not None
        async with _pool.acquire() as c:
            await c.fetchval("SELECT 1")
        return True
    except Exception:
        return False
