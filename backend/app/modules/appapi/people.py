"""Organisation people management for the coach app (ADR 12): invites (shareable link and/or email), cohort
membership listing, and accepting an invite with an account that already exists. Everything runs under RLS in the
organisation's tenant; only its admins (or a platform admin acting in it) can invite or change cohorts."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from ...core import audit, db, mailer, notify
from ...core.config import get_settings
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Email
from ...core.security import hash_token

router = APIRouter(tags=["app-people"])

ADMINS = ("tenant_admin", "platform_admin")
ROLES = ("learner", "coach", "tenant_admin")


def _admin_of(ctx: Ctx, tenant_id: UUID) -> None:
    if ctx.role not in ADMINS:
        raise err("FORBIDDEN")
    if tenant_id != ctx.tenant_id:
        raise err("NOT_FOUND")


class InviteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    email: Email | None = None
    cohortId: UUID | None = None
    expiresInDays: int = Field(default=7, ge=1, le=30)


@router.post("/tenants/{tenant_id}/invites", status_code=201)
async def app_create_invite(tenant_id: UUID, body: InviteIn, ctx: Ctx = Depends(get_ctx)):
    _admin_of(ctx, tenant_id)
    if body.role not in ROLES:
        raise err("VALIDATION_ERROR", field_errors={"role": "invalid"})
    token = f"{tenant_id}.{secrets.token_urlsafe(24)}"      # tenant id in the token => no cross-tenant lookup needed
    expires = datetime.now(timezone.utc) + timedelta(days=body.expiresInDays)
    async with db.tx(ctx) as conn:
        tenant = await conn.fetchrow("SELECT name, type, status FROM tenants WHERE id=$1", tenant_id)
        if tenant is None or tenant["type"] == "personal":
            raise err("NOT_FOUND")                         # a personal workspace cannot invite people
        if tenant["status"] != "active":
            raise err("INVALID_STATE_TRANSITION", details={"tenantStatus": tenant["status"]})
        if body.cohortId and not await conn.fetchval("SELECT 1 FROM cohorts WHERE id=$1 AND tenant_id=$2", body.cohortId, tenant_id):
            raise err("VALIDATION_ERROR", field_errors={"cohortId": "invalid"})
        await conn.execute("INSERT INTO invites(tenant_id,token_hash,role,email_normalized,cohort_id,expires_at,created_by) "
                           "VALUES($1,$2,$3,$4,$5,$6,$7)", tenant_id, hash_token(token), body.role, body.email, body.cohortId,
                           expires, ctx.user_id)
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="invite.created", target_type="tenant",
                        target_id=tenant_id, metadata={"role": body.role, "emailed": bool(body.email)})
    url = f"{get_settings().app_public_url.rstrip('/')}/invite/{token}"
    if body.email:
        mailer.send_in_background("invite", body.email, {"link": url, "organisation": tenant["name"][:120], "role": body.role,
                                                         "expiresDays": body.expiresInDays})
    return ok({"inviteToken": token, "inviteUrl": url, "role": body.role, "email": body.email, "cohortId": body.cohortId,
               "expiresAt": expires.isoformat(), "emailSent": bool(body.email),
               "note": "Shown once. Share it privately."}, 201)


@router.get("/cohorts/{cohort_id}/members")
async def app_cohort_members(cohort_id: UUID, ctx: Ctx = Depends(get_ctx)):
    if ctx.role not in ADMINS:
        raise err("FORBIDDEN")
    async with db.tx(ctx) as conn:
        if not await conn.fetchval("SELECT 1 FROM cohorts WHERE id=$1 AND tenant_id=$2", cohort_id, ctx.tenant_id):
            raise err("NOT_FOUND")
        rows = await conn.fetch(
            "SELECT u.id, u.display_name, u.email_normalized, cm.cohort_role FROM cohort_memberships cm "
            "JOIN memberships m ON m.id=cm.membership_id JOIN users u ON u.id=m.user_id "
            "WHERE cm.cohort_id=$1 AND m.status='active' ORDER BY cm.cohort_role, u.display_name", cohort_id)
    return ok([{"userId": r["id"], "displayName": r["display_name"], "email": r["email_normalized"], "role": r["cohort_role"]}
               for r in rows])


@router.post("/invites/{token}/accept")
async def app_accept_invite(token: str, ctx: Ctx = Depends(get_ctx)):
    """A signed-in person (for example a student who signed up on their own) joins the inviting organisation."""
    try:
        tenant_id = UUID(token.split(".", 1)[0])
    except ValueError:
        raise err("INVALID_INVITE") from None
    async with db.tx(actor_id=ctx.user_id, tenant_id=tenant_id, role="system") as conn:
        invite = await conn.fetchrow(
            "SELECT i.id, i.role, i.email_normalized, i.cohort_id, t.name, t.status FROM invites i JOIN tenants t ON t.id=i.tenant_id "
            "WHERE i.tenant_id=$1 AND i.token_hash=$2 AND i.used_at IS NULL AND i.expires_at > now() FOR UPDATE OF i",
            tenant_id, hash_token(token))
        if invite is None or invite["status"] != "active":
            raise err("INVALID_INVITE")
        email = await conn.fetchval("SELECT email_normalized FROM users WHERE id=$1", ctx.user_id)
        if invite["email_normalized"] and invite["email_normalized"] != email:
            raise err("INVALID_INVITE")                     # addressed to someone else: same answer as a bad link
        if await conn.fetchval("SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2", tenant_id, ctx.user_id):
            raise err("CONFLICT", "You are already a member of this organisation.", details={"reason": "already_member"})
        mid = await conn.fetchval("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
                                  tenant_id, ctx.user_id, invite["role"])
        if invite["cohort_id"]:
            await conn.execute("INSERT INTO cohort_memberships(tenant_id,cohort_id,membership_id,cohort_role) VALUES($1,$2,$3,$4)",
                               tenant_id, invite["cohort_id"], mid, "coach" if invite["role"] == "coach" else "learner")
        await conn.execute("UPDATE invites SET used_at=now() WHERE id=$1", invite["id"])
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="invite.accepted", target_type="tenant",
                        target_id=tenant_id, metadata={"role": invite["role"]})
    who = await _display(ctx.user_id)
    await notify.to_users([a for a in await notify.tenant_admins(tenant_id) if a != ctx.user_id], "member_joined",
                          f"{who} joined {invite['name'][:80]}", f"Role: {invite['role'].replace('_', ' ')}", "/app/admin/people", tenant_id)
    await notify.to_users([ctx.user_id], "joined_organisation", f"You joined {invite['name'][:80]}",
                          "Switch to it from the workspace menu at the top.", "/app", tenant_id)
    return ok({"tenantId": tenant_id, "tenantName": invite["name"], "role": invite["role"]})


async def _display(user_id) -> str:
    async with db.tx(actor_id=user_id, role="system") as conn:
        row = await conn.fetchrow("SELECT display_name, email_normalized FROM users WHERE id=$1", user_id)
    return ((row and (row["display_name"] or row["email_normalized"])) or "A new member")[:80]
