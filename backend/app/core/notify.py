"""Create in-app notifications. Failures never break the action that triggered them (they are logged)."""
from __future__ import annotations

import logging
from uuid import UUID

from . import db

log = logging.getLogger("api")


async def to_users(user_ids, kind: str, title: str, body: str | None = None, link: str | None = None,
                   tenant_id: UUID | None = None) -> None:
    ids = list(dict.fromkeys(i for i in user_ids if i))
    if not ids:
        return
    try:
        async with db.tx(role="system") as conn:
            await conn.executemany(
                "INSERT INTO notifications(user_id,tenant_id,kind,title,body,link) VALUES($1,$2,$3,$4,$5,$6)",
                [(uid, tenant_id, kind, title[:200], (body or None) and body[:500], link) for uid in ids])
    except Exception:   # noqa: BLE001
        log.exception("notification not created kind=%s", kind)


async def tenant_admins(tenant_id: UUID) -> list[UUID]:
    async with db.tx(tenant_id=tenant_id, role="system") as conn:
        return [r["user_id"] for r in await conn.fetch(
            "SELECT user_id FROM memberships WHERE tenant_id=$1 AND role IN ('tenant_admin','platform_admin') "
            "AND status='active'", tenant_id)]


async def platform_admins() -> list[UUID]:
    """Platform admins belong to organisation-type workspaces; look in each (RLS scopes memberships per tenant)."""
    out: list[UUID] = []
    async with db.tx(role="platform_admin") as conn:
        tenants = [r["id"] for r in await conn.fetch("SELECT id FROM tenants WHERE type <> 'personal'")]
        for tid in tenants:
            await db.set_tenant(conn, tid)
            out += [r["user_id"] for r in await conn.fetch(
                "SELECT user_id FROM memberships WHERE tenant_id=$1 AND role='platform_admin' AND status='active'", tid)]
    return out
