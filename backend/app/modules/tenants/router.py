"""Module: tenants. Tenants, cohorts, members, invites, enabling packs, audit feed."""
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import audit, db, idempotency
from ...core.deps import Ctx, get_ctx, require_roles
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code, Email, Name
from ...core.pagination import clamp_limit, decode_cursor, encode_cursor
from ...core.security import hash_token

router = APIRouter(tags=["tenants"])
ADMINS = ("tenant_admin", "platform_admin")


def _own_tenant(ctx: Ctx, tenant_id: UUID):
    if tenant_id != ctx.tenant_id:  # to see another tenant, send its id in X-Tenant-Id; same 404 as unknown
        raise err("NOT_FOUND")


def _tenant_dict(r) -> dict:
    return {"id": r["id"], "name": r["name"], "type": r["type"], "status": r["status"],
            "settings": r["settings_json"], "createdAt": r["created_at"]}


@router.get("/tenants")
async def list_tenants(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:  # RLS: members see theirs; platform admins see all
        rows = await conn.fetch("SELECT id,name,type,status,settings_json,created_at FROM tenants ORDER BY name LIMIT 200")
    return ok([{**_tenant_dict(r), "settings": None} for r in rows])


class TenantCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    type: str
    settings: dict = {}


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ai_monthly_budget: float | None = Field(default=None, ge=0)
    default_language: str | None = None


@router.post("/tenants", status_code=201)
async def create_tenant(body: TenantCreate, ctx: Ctx = Depends(require_roles("platform_admin"))):
    if body.type not in ("college", "school", "ngo", "company"):
        raise err("VALIDATION_ERROR", field_errors={"type": "Must be college, school, ngo or company."})
    settings = Settings(**body.settings).model_dump(exclude_none=True)
    new_id = __import__("uuid").uuid4()
    try:
        async with db.tx(actor_id=ctx.user_id, tenant_id=new_id, role="platform_admin") as conn:
            r = await conn.fetchrow("INSERT INTO tenants(id,name,type,settings_json) VALUES($1,$2,$3,$4) "
                                    "RETURNING id,name,type,status,settings_json,created_at", new_id, body.name, body.type, settings)
            await audit.log(conn, tenant_id=new_id, actor_id=ctx.user_id, action="tenant.created",
                            target_type="tenant", target_id=new_id)
    except asyncpg.UniqueViolationError:
        raise err("CONFLICT", "A tenant with this name already exists.")
    return ok(_tenant_dict(r), 201)


@router.get("/tenants/{tenant_id}")
async def get_tenant(tenant_id: UUID, ctx: Ctx = Depends(get_ctx)):
    _own_tenant(ctx, tenant_id)
    async with db.tx(ctx) as conn:
        r = await conn.fetchrow("SELECT id,name,type,status,settings_json,created_at FROM tenants WHERE id=$1", tenant_id)
    if not r:
        raise err("NOT_FOUND")
    d = _tenant_dict(r)
    if ctx.role not in ADMINS:
        d["settings"] = None
    return ok(d)


class TenantPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name = None  # type: ignore[assignment]
    status: str = None  # type: ignore[assignment]
    settings: dict = None  # type: ignore[assignment]


@router.patch("/tenants/{tenant_id}")
async def patch_tenant(tenant_id: UUID, body: TenantPatch, ctx: Ctx = Depends(require_roles(*ADMINS))):
    _own_tenant(ctx, tenant_id)
    sets: dict = {}
    if "name" in body.model_fields_set:
        sets["name"] = body.name
    if "status" in body.model_fields_set:
        if ctx.role != "platform_admin" or body.status not in ("active", "suspended", "archived"):
            raise err("FORBIDDEN" if ctx.role != "platform_admin" else "VALIDATION_ERROR",
                      field_errors={"status": "Invalid or not permitted."} if ctx.role == "platform_admin" else None)
        sets["status"] = body.status
    async with db.tx(ctx) as conn:
        if "settings" in body.model_fields_set:
            new = Settings(**body.settings).model_dump(exclude_none=True)
            if "ai_monthly_budget" in new and ctx.role != "platform_admin":
                raise err("FORBIDDEN", "Only the platform owner can change budgets.")
            old = await conn.fetchval("SELECT settings_json FROM tenants WHERE id=$1", tenant_id)
            sets["settings_json"] = {**old, **new}
        if sets:
            cols = ", ".join(f"{c}=${i + 2}" for i, c in enumerate(sets))  # whitelisted names above
            try:
                await conn.execute(f"UPDATE tenants SET {cols} WHERE id=$1", tenant_id, *sets.values())
            except asyncpg.UniqueViolationError:
                raise err("CONFLICT", "A tenant with this name already exists.")
            await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="tenant.updated",
                            target_type="tenant", target_id=tenant_id, metadata={"fields": list(sets)})
        r = await conn.fetchrow("SELECT id,name,type,status,settings_json,created_at FROM tenants WHERE id=$1", tenant_id)
    return ok(_tenant_dict(r))


# ---------------- cohorts ----------------
class CohortCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    enabledPacks: list[Code] = []


@router.get("/tenants/{tenant_id}/cohorts")
async def list_cohorts(tenant_id: UUID, ctx: Ctx = Depends(require_roles("tenant_admin", "platform_admin", "coach"))):
    _own_tenant(ctx, tenant_id)
    q = ("SELECT c.id,c.name,c.status,c.settings_json,"
         "(SELECT count(*) FROM cohort_memberships x WHERE x.cohort_id=c.id AND x.cohort_role='learner') AS learners "
         "FROM cohorts c ")
    async with db.tx(ctx) as conn:
        if ctx.role == "coach":  # coaches only ever see cohorts they are assigned to
            rows = await conn.fetch(q + "WHERE EXISTS (SELECT 1 FROM cohort_memberships a WHERE a.cohort_id=c.id "
                                    "AND a.membership_id=$1 AND a.cohort_role='coach') ORDER BY c.name", ctx.membership_id)
        else:
            rows = await conn.fetch(q + "ORDER BY c.name LIMIT 500")
    return ok([{"id": r["id"], "name": r["name"], "status": r["status"], "learnerCount": r["learners"],
                "enabledPacks": r["settings_json"].get("enabledPacks", [])} for r in rows])


@router.post("/tenants/{tenant_id}/cohorts", status_code=201)
async def create_cohort(tenant_id: UUID, body: CohortCreate, request: Request,
                        ctx: Ctx = Depends(require_roles(*ADMINS)), key: str = Depends(idempotency.idem_key)):
    _own_tenant(ctx, tenant_id)
    async with db.tx(ctx) as conn:
        async def work():
            try:
                cid = await conn.fetchval("INSERT INTO cohorts(tenant_id,name,settings_json) VALUES($1,$2,$3) RETURNING id",
                                          tenant_id, body.name, {"enabledPacks": body.enabledPacks})
            except asyncpg.UniqueViolationError:
                raise err("CONFLICT", "A cohort with this name already exists.")
            await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="cohort.created",
                            target_type="cohort", target_id=cid)
            return {"id": cid, "name": body.name, "status": "active", "learnerCount": 0, "enabledPacks": body.enabledPacks}
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=201)
    return ok(data, status)


class MemberAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    userId: UUID
    role: str


@router.post("/cohorts/{cohort_id}/members", status_code=201)
async def add_cohort_member(cohort_id: UUID, body: MemberAdd, ctx: Ctx = Depends(require_roles(*ADMINS))):
    if body.role not in ("learner", "coach"):
        raise err("VALIDATION_ERROR", field_errors={"role": "Must be learner or coach."})
    async with db.tx(ctx) as conn:
        if not await conn.fetchval("SELECT 1 FROM cohorts WHERE id=$1", cohort_id):
            raise err("NOT_FOUND")
        m = await conn.fetchrow("SELECT id, role FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='active'",
                                ctx.tenant_id, body.userId)
        if not m:  # user is not in THIS tenant: composite FKs would also block it at the DB level
            raise err("NOT_FOUND")
        if body.role == "coach" and m["role"] not in ("coach", "tenant_admin"):
            raise err("VALIDATION_ERROR", field_errors={"role": "User must hold the coach role in this tenant."})
        try:
            await conn.execute("INSERT INTO cohort_memberships(tenant_id,cohort_id,membership_id,cohort_role) VALUES($1,$2,$3,$4)",
                               ctx.tenant_id, cohort_id, m["id"], body.role)
        except asyncpg.UniqueViolationError:
            raise err("CONFLICT", "Already a member of this cohort.")
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="cohort.member_added",
                        target_type="cohort", target_id=cohort_id, metadata={"userId": str(body.userId), "role": body.role})
    return ok({"cohortId": cohort_id, "userId": body.userId, "role": body.role}, 201)


@router.delete("/cohorts/{cohort_id}/members/{user_id}", status_code=204)
async def remove_cohort_member(cohort_id: UUID, user_id: UUID, ctx: Ctx = Depends(require_roles(*ADMINS))):
    async with db.tx(ctx) as conn:
        n = await conn.fetchval(
            "WITH d AS (DELETE FROM cohort_memberships cm USING memberships m WHERE cm.cohort_id=$1 AND cm.membership_id=m.id "
            "AND m.user_id=$2 RETURNING 1) SELECT count(*) FROM d", cohort_id, user_id)
        if not n:
            raise err("NOT_FOUND")
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="cohort.member_removed",
                        target_type="cohort", target_id=cohort_id, metadata={"userId": str(user_id)})
    return ok(None, 204)


@router.get("/tenants/{tenant_id}/members")
async def list_members(tenant_id: UUID, ctx: Ctx = Depends(require_roles(*ADMINS))):
    _own_tenant(ctx, tenant_id)
    async with db.tx(ctx) as conn:
        rows = await conn.fetch("SELECT m.user_id, m.role, u.display_name, u.email_normalized FROM memberships m "
                                "JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.status='active' "
                                "ORDER BY u.display_name LIMIT 500", tenant_id)
    return ok([{"userId": r["user_id"], "role": r["role"], "displayName": r["display_name"], "email": r["email_normalized"]}
               for r in rows])


class InviteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    email: Email | None = None
    cohortId: UUID | None = None
    expiresInDays: int = Field(default=7, ge=1, le=30)


@router.post("/tenants/{tenant_id}/invites", status_code=201)
async def create_invite(tenant_id: UUID, body: InviteIn, ctx: Ctx = Depends(require_roles(*ADMINS))):
    _own_tenant(ctx, tenant_id)
    if body.role not in ("learner", "coach", "tenant_admin"):
        raise err("VALIDATION_ERROR", field_errors={"role": "Must be learner, coach or tenant_admin."})
    token = f"{tenant_id}.{secrets.token_urlsafe(24)}"  # tenant id in the token => no cross-tenant lookup needed
    async with db.tx(ctx) as conn:
        await conn.execute("INSERT INTO invites(tenant_id,token_hash,role,email_normalized,cohort_id,expires_at,created_by) "
                           "VALUES($1,$2,$3,$4,$5,$6,$7)", tenant_id, hash_token(token), body.role, body.email, body.cohortId,
                           datetime.now(timezone.utc) + timedelta(days=body.expiresInDays), ctx.user_id)
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="invite.created",
                        target_type="tenant", target_id=tenant_id, metadata={"role": body.role})
    return ok({"inviteToken": token, "note": "Shown once. Share it privately."}, 201)


@router.get("/invites/{token}")
async def get_invite(token: str):
    tenant_id = None
    try:
        tenant_id = UUID(token.split(".", 1)[0])
    except ValueError:
        raise err("INVALID_INVITE")
    async with db.tx(actor_id=None, tenant_id=tenant_id, role="system") as conn:
        row = await conn.fetchrow(
            "SELECT i.role,i.email_normalized,i.expires_at,i.used_at,t.name,t.status "
            "FROM invites i JOIN tenants t ON t.id=i.tenant_id "
            "WHERE i.tenant_id=$1 AND i.token_hash=$2",
            tenant_id, hash_token(token))
    if not row or row["used_at"] or row["expires_at"] <= datetime.now(timezone.utc) or row["status"] != "active":
        raise err("INVALID_INVITE")
    return ok({"tenantName": row["name"], "role": row["role"]})


# ---------------- packs enabled per tenant ----------------
class EnablePack(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: Code
    version: str | None = None


@router.post("/tenants/{tenant_id}/packs", status_code=201)
async def enable_pack(tenant_id: UUID, body: EnablePack, ctx: Ctx = Depends(require_roles(*ADMINS))):
    _own_tenant(ctx, tenant_id)
    async with db.tx(ctx) as conn:
        pv = await conn.fetchrow(
            "SELECT id, version FROM pack_versions WHERE pack_id=$1 AND status='published' AND ($2::text IS NULL OR version=$2) "
            "ORDER BY published_at DESC LIMIT 1", body.packId, body.version)
        if not pv:
            raise err("NOT_FOUND", "No published version of this pack.")
        await conn.execute("UPDATE tenant_packs SET enabled=false WHERE pack_version_id IN "
                           "(SELECT id FROM pack_versions WHERE pack_id=$1) AND pack_version_id <> $2", body.packId, pv["id"])
        await conn.execute("INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) VALUES($1,$2,true) "
                           "ON CONFLICT (tenant_id,pack_version_id) DO UPDATE SET enabled=true", tenant_id, pv["id"])
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="pack.enabled",
                        target_type="pack", target_id=body.packId, metadata={"version": pv["version"]})
    return ok({"packId": body.packId, "version": pv["version"], "packVersionId": pv["id"], "enabled": True}, 201)


# ---------------- audit feed ----------------
@router.get("/admin/audit-events")
async def audit_events(limit: int | None = Query(default=None), cursor: str | None = None,
                       ctx: Ctx = Depends(require_roles(*ADMINS))):
    lim, cur = clamp_limit(limit), decode_cursor(cursor)
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT id,actor_id,action,target_type,target_id,metadata_json,created_at FROM audit_events "
            "WHERE ($1::timestamptz IS NULL OR (created_at, id) < ($1, $2)) ORDER BY created_at DESC, id DESC LIMIT $3",
            cur[0] if cur else None, cur[1] if cur else None, lim + 1)
    more = len(rows) > lim
    rows = rows[:lim]
    return ok([{"id": r["id"], "actorId": r["actor_id"], "action": r["action"], "targetType": r["target_type"],
                "targetId": r["target_id"], "metadata": r["metadata_json"], "createdAt": r["created_at"]} for r in rows],
              nextCursor=encode_cursor(rows[-1]["created_at"], rows[-1]["id"]) if more else None)


@router.get("/admin/audit")
async def admin_audit(limit: int | None = Query(default=None), cursor: str | None = None,
                      ctx: Ctx = Depends(require_roles(*ADMINS))):
    return await audit_events(limit=limit, cursor=cursor, ctx=ctx)


@router.get("/admin/tenants")
async def admin_tenants(ctx: Ctx = Depends(require_roles(*ADMINS))):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT id,name,type,status,settings_json,created_at FROM tenants "
            "ORDER BY name LIMIT 500")
    return ok([_tenant_dict(r) for r in rows])
