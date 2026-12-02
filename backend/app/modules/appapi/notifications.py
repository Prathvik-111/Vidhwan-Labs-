"""The signed-in person's in-app notifications (the bell in the coach app header). Row-level security limits every
query to the caller's own rows, whichever workspace is active."""
from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query

from ...core import db
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err

router = APIRouter(tags=["app-notifications"])


def _row(r) -> dict:
    return {"id": r["id"], "kind": r["kind"], "title": r["title"], "body": r["body"], "link": r["link"],
            "read": r["read_at"] is not None, "createdAt": r["created_at"].isoformat()}


@router.get("/notifications")
async def app_notifications(limit: int = Query(default=20, ge=1, le=50), ctx: Ctx = Depends(get_ctx)):
    async with db.tx(actor_id=ctx.user_id, tenant_id=ctx.tenant_id, role=ctx.role) as conn:
        rows = await conn.fetch("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2",
                                ctx.user_id, limit)
        unread = await conn.fetchval("SELECT count(*) FROM notifications WHERE user_id=$1 AND read_at IS NULL", ctx.user_id)
    return ok([_row(r) for r in rows], unreadCount=unread)


@router.post("/notifications/read-all")
async def app_notifications_read_all(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(actor_id=ctx.user_id, tenant_id=ctx.tenant_id, role=ctx.role) as conn:
        n = await conn.execute("UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL", ctx.user_id)
    return ok({"updated": int(n.split()[-1])})


@router.post("/notifications/{notification_id}/read")
async def app_notification_read(notification_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(actor_id=ctx.user_id, tenant_id=ctx.tenant_id, role=ctx.role) as conn:
        row = await conn.fetchrow("UPDATE notifications SET read_at=COALESCE(read_at, now()) WHERE id=$1 AND user_id=$2 "
                                  "RETURNING *", notification_id, ctx.user_id)
    if row is None:
        raise err("NOT_FOUND")
    return ok(_row(row))
