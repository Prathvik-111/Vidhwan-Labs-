"""Append-only audit events. The app role has INSERT/SELECT only, so history cannot be edited."""
from . import db


async def log(conn, *, tenant_id, actor_id, action, target_type=None, target_id=None, metadata=None, ip_hash=None):
    await conn.execute(
        "INSERT INTO audit_events(tenant_id,actor_id,action,target_type,target_id,metadata_json,ip_hash) "
        "VALUES($1,$2,$3,$4,$5,$6,$7)",
        tenant_id, actor_id, action, target_type, None if target_id is None else str(target_id), metadata or {}, ip_hash)


async def log_standalone(**kw):
    """For events that must persist even when the request fails (e.g. failed logins)."""
    async with db.tx(actor_id=kw.get("actor_id"), tenant_id=kw.get("tenant_id"), role="system") as conn:
        await log(conn, **kw)
