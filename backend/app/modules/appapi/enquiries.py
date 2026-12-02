"""Website contact-form enquiries for platform admins (Admin -> Enquiries in the coach app).

Enquiries live in the main database (corporate_enquiries, row-level security: platform admins only) or, when
CORPORATE_DATABASE_URL is set, in the separate corporate database (corporate_web.public_enquiries, contact details
encrypted). Every read is audited."""
from __future__ import annotations

from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict

from ...core import audit, db
from ...core.config import get_settings
from ...core.crypto import decrypt_blob
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err

router = APIRouter(tags=["app-enquiries"])
STATUSES = ("new", "contacted", "closed", "spam")


def _platform_admin(ctx: Ctx) -> None:
    if ctx.role != "platform_admin":
        raise err("FORBIDDEN")


def _text(value) -> str | None:
    if value is None:
        return None
    try:
        return decrypt_blob(value if isinstance(value, bytes) else value.encode()).decode()
    except Exception:   # noqa: BLE001 - a row encrypted under an older key is shown as unreadable, not a 500
        return "(unreadable)"


def _row(r, corporate: bool) -> dict:
    return {"id": r["id"], "createdAt": r["created_at"].isoformat(), "status": r["status"],
            "name": r["name"], "organisation": r["organisation"], "enquiryType": r["enquiry_type"],
            "email": _text(r["email"]) if corporate else r["email"],
            "phone": _text(r["phone"]) if corporate else r["phone"],
            "message": _text(r["message"]) if corporate else r["message"]}


@router.get("/admin/enquiries")
async def app_admin_enquiries(status: str | None = None, limit: int = Query(default=100, ge=1, le=500),
                              ctx: Ctx = Depends(get_ctx)):
    _platform_admin(ctx)
    if status is not None and status not in STATUSES:
        raise err("VALIDATION_ERROR", field_errors={"status": "invalid"})
    dsn = get_settings().corporate_database_url
    if dsn:
        conn = await asyncpg.connect(dsn)
        try:
            rows = await conn.fetch(
                "SELECT id, created_at, status, name, organisation, enquiry_type, email_encrypted AS email, "
                "phone_encrypted AS phone, message_encrypted AS message FROM corporate_web.public_enquiries "
                "WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2", status, limit)
            counts = dict(await conn.fetch("SELECT status, count(*) FROM corporate_web.public_enquiries GROUP BY status"))
        finally:
            await conn.close()
        corporate = True
    else:
        async with db.tx(ctx) as conn:
            rows = await conn.fetch(
                "SELECT id, created_at, status, contact_name AS name, company_name AS organisation, enquiry_type, "
                "email_normalized AS email, phone, message FROM corporate_enquiries "
                "WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2", status, limit)
            counts = dict(await conn.fetch("SELECT status, count(*) FROM corporate_enquiries GROUP BY status"))
        corporate = False
    async with db.tx(ctx) as conn:
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="platform_admin.enquiries_read",
                        target_type="api", target_id=None)
    return ok([_row(r, corporate) for r in rows], counts={s: int(counts.get(s, 0)) for s in STATUSES})


class EnquiryPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["new", "contacted", "closed", "spam"]


@router.patch("/admin/enquiries/{enquiry_id}")
async def app_admin_update_enquiry(enquiry_id: UUID, body: EnquiryPatch, ctx: Ctx = Depends(get_ctx)):
    _platform_admin(ctx)
    dsn = get_settings().corporate_database_url
    if dsn:
        conn = await asyncpg.connect(dsn)
        try:
            found = await conn.fetchval("UPDATE corporate_web.public_enquiries SET status=$2 WHERE id=$1 RETURNING id",
                                        enquiry_id, body.status)
        finally:
            await conn.close()
    else:
        async with db.tx(ctx) as conn:
            found = await conn.fetchval("UPDATE corporate_enquiries SET status=$2, updated_at=now() WHERE id=$1 RETURNING id",
                                        enquiry_id, body.status)
    if not found:
        raise err("NOT_FOUND")
    async with db.tx(ctx) as conn:
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="enquiry.status_changed",
                        target_type="enquiry", target_id=enquiry_id, metadata={"status": body.status})
    return ok({"id": enquiry_id, "status": body.status})
