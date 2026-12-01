"""Module: users. /me profile, consent recording, account deletion request."""
from typing import Literal
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, model_validator

from ...core import audit, db, idempotency
from ...core.config import get_settings
from ...core.deps import Ctx, client_ip_hash, get_ctx, require_roles
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import AGE_BANDS, DisplayName, Locale, Timezone
from ...core.security import hash_token

router = APIRouter(tags=["users"])


async def _profile(conn, ctx: Ctx) -> dict:
    u = await conn.fetchrow("SELECT id,email_normalized,display_name,preferred_language,age_band,timezone,text_size,"
                            " onboarding_completed, (pin_hash IS NOT NULL) AS has_pin "
                            "FROM users WHERE id=$1", ctx.user_id)
    mem = await conn.fetch("SELECT m.id, m.tenant_id, m.role, t.name, t.type, t.status FROM memberships m "
                           "JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 AND m.status='active' "
                           "ORDER BY m.joined_at", ctx.user_id)
    # Packs enabled for the ACTIVE tenant (RLS scopes tenant_packs to it); other memberships list theirs once active.
    enabled = await conn.fetch(
        "SELECT pv.pack_id, pv.manifest_json->>'display_name' AS name, pv.app_manifest_json->'display_name' AS app_name, "
        "pv.manifest_json->>'safety_profile' AS safety FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
        "WHERE tp.tenant_id=$1 AND tp.enabled AND pv.status='published' ORDER BY pv.pack_id", ctx.tenant_id)
    enabled_packs = [{"packId": r["pack_id"], "displayName": r["app_name"] or {"en": r["name"]}, "safetyProfile": r["safety"]}
                     for r in enabled]
    deletion = await conn.fetchrow("SELECT id,status,requested_at FROM deletion_requests WHERE user_id=$1 "
                                   "ORDER BY requested_at DESC LIMIT 1", ctx.user_id)
    cons = await conn.fetch("SELECT DISTINCT ON (consent_type) consent_type, status, consent_version, created_at "
                            "FROM consents WHERE user_id=$1 ORDER BY consent_type, created_at DESC", ctx.user_id)
    user = {"id": u["id"], "email": u["email_normalized"], "displayName": u["display_name"],
            "preferredLanguage": u["preferred_language"], "ageBand": u["age_band"], "timezone": u["timezone"],
            "hasPin": u["has_pin"], "textSize": u["text_size"], "onboardingComplete": u["onboarding_completed"]}
    memberships = [{"membershipId": m["id"], "tenantId": m["tenant_id"], "tenantName": m["name"],
                    "tenantType": m["type"], "tenantStatus": m["status"], "role": m["role"],
                    "enabledPacks": enabled_packs if m["tenant_id"] == ctx.tenant_id else []} for m in mem]
    consent_summary = [{"type": c["consent_type"], "status": c["status"], "version": c["consent_version"],
                        "at": c["created_at"]} for c in cons]
    return {**user, "user": user, "activeTenantId": ctx.tenant_id, "activeRole": ctx.role,
            "memberships": memberships, "consentSummary": consent_summary,
            "deletionRequest": deletion and {"id": deletion["id"], "status": deletion["status"],
                                             "requestedAt": deletion["requested_at"]}}


@router.get("/me")
async def get_me(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        return ok(await _profile(conn, ctx))


class PatchMe(BaseModel):
    """Optional-but-never-null fields: omitted = unchanged, explicit null = 422 (contract rule)."""
    model_config = ConfigDict(extra="forbid")
    displayName: DisplayName = None  # type: ignore[assignment]
    preferredLanguage: Locale = None  # type: ignore[assignment]
    ageBand: str = None  # type: ignore[assignment]
    timezone: Timezone = None  # type: ignore[assignment]
    textSize: Literal["normal", "large"] = None  # type: ignore[assignment]

    @model_validator(mode="after")
    def _checks(self):
        s = get_settings()
        if "preferredLanguage" in self.model_fields_set and self.preferredLanguage not in s.locales:
            raise ValueError("preferredLanguage: unsupported locale")
        if "ageBand" in self.model_fields_set and self.ageBand not in AGE_BANDS:
            raise ValueError("ageBand: must be one of " + ", ".join(AGE_BANDS))
        return self


_COLS = {"displayName": "display_name", "preferredLanguage": "preferred_language",
         "ageBand": "age_band", "timezone": "timezone", "textSize": "text_size"}


@router.patch("/me")
async def patch_me(body: PatchMe, ctx: Ctx = Depends(get_ctx)):
    changes = {_COLS[f]: getattr(body, f) for f in body.model_fields_set}  # column names come from a whitelist
    if "displayName" in body.model_fields_set:
        changes["onboarding_completed"] = True   # the learner confirmed their profile (onboarding "about you" step)
    async with db.tx(ctx) as conn:
        if changes:
            sets = ", ".join(f"{c}=${i + 2}" for i, c in enumerate(changes))
            await conn.execute(f"UPDATE users SET {sets} WHERE id=$1", ctx.user_id, *changes.values())
        return ok(await _profile(conn, ctx))


class ConsentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    consentType: str | None = None
    type: str | None = None
    version: str | None = None
    packId: str | None = None
    granted: bool | None = None
    userId: str | None = None  # only for guardian consent recorded by a tenant admin
    evidenceRef: str | None = None
    guardian: dict | None = None  # optional evidence attached when an organisation records guardian consent
    status: str = "granted"

    @model_validator(mode="after")
    def _c(self):
        if not self.consentType and self.type:
            self.consentType = self.type
        if not self.consentType:
            raise ValueError("consentType is required")
        if self.consentType not in ("learner", "guardian", "profile", "voice"):
            raise ValueError("consentType must be learner, guardian, profile or voice")
        if self.consentType == "profile":   # the app's name for the learner's own consent
            self.consentType = "learner"
        if self.granted is True:
            self.status = "granted"
        elif self.granted is False:
            self.status = "revoked"
        if self.status not in ("granted", "revoked", "pending_guardian"):
            raise ValueError("status must be granted, revoked or pending_guardian")
        return self


@router.post("/consents", status_code=201)
async def record_consent(body: ConsentIn, request: Request, ctx: Ctx = Depends(get_ctx),
                         key: str = Depends(idempotency.idem_key)):
    """Append-only: revoking inserts a new 'revoked' row, history is never overwritten."""
    if not body.version:
        raise err("VALIDATION_ERROR", field_errors={"version": "Required."})
    target = ctx.user_id
    if body.consentType == "guardian":
        if ctx.role not in ("tenant_admin", "platform_admin"):
            raise err("FORBIDDEN")
        if not body.userId:
            raise err("VALIDATION_ERROR", field_errors={"userId": "Required for guardian consent."})
        try:
            from uuid import UUID
            target = UUID(body.userId)
        except ValueError:
            raise err("VALIDATION_ERROR", field_errors={"userId": "Invalid id."})
    elif body.userId and body.userId != str(ctx.user_id):
        raise err("FORBIDDEN")

    async with db.tx(ctx) as conn:
        if not await conn.fetchval("SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2", ctx.tenant_id, target):
            raise err("NOT_FOUND")

        async def work():
            cid = await conn.fetchval(
                "INSERT INTO consents(tenant_id,user_id,consent_type,consent_version,status,evidence_ref,recorded_by) "
                "VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", ctx.tenant_id, target, body.consentType, body.version,
                body.status, body.evidenceRef, ctx.user_id)
            await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="consent.recorded",
                            target_type="user", target_id=target, metadata={"type": body.consentType, "status": body.status})
            return {"id": cid, "userId": target, "packId": body.packId, "type": _APP_TYPE.get(body.consentType, body.consentType),
                    "version": body.version, "status": body.status, "grantedAt": await conn.fetchval("SELECT now()")}
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=201)
    return ok(data, status)


class DeleteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirmation: str


@router.delete("/me", status_code=202)
async def delete_me(body: DeleteIn, request: Request, ctx: Ctx = Depends(get_ctx),
                    key: str = Depends(idempotency.idem_key)):
    """Revokes every session immediately and queues deletion (the worker is a later phase).
    Confirmation challenge: the exact text  DELETE <your email>."""
    async with db.tx(ctx) as conn:
        async def work():
            email = await conn.fetchval("SELECT email_normalized FROM users WHERE id=$1", ctx.user_id)
            if body.confirmation != f"DELETE {email}":
                raise err("VALIDATION_ERROR", field_errors={"confirmation": "Does not match the required text."})
            await conn.execute("INSERT INTO deletion_requests(user_id) VALUES($1) "
                               "ON CONFLICT (user_id) WHERE status IN ('requested','processing') DO NOTHING", ctx.user_id)
            req = await conn.fetchrow("SELECT id,status,requested_at FROM deletion_requests WHERE user_id=$1 "
                                      "AND status IN ('requested','processing')", ctx.user_id)
            await conn.execute("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", ctx.user_id)
            await conn.execute(
                "UPDATE users SET status='deleted',email_normalized=$2,updated_at=now() WHERE id=$1",
                ctx.user_id, f"deleted-{ctx.user_id}@deactivated.invalid")
            await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="account.deletion_requested",
                            target_type="user", target_id=ctx.user_id, ip_hash=client_ip_hash(request))
            return {"id": req["id"], "status": req["status"], "requestedAt": req["requested_at"]}
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=202)
    return ok(data, status)


@router.get("/me/deletion-challenge")
async def deletion_challenge(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        email = await conn.fetchval("SELECT email_normalized FROM users WHERE id=$1", ctx.user_id)
    return ok({"challenge": f"DELETE {email}"})


class PinIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pin: str


@router.post("/me/pin")
async def set_pin(body: PinIn, ctx: Ctx = Depends(get_ctx)):
    if not body.pin.isdigit() or not 4 <= len(body.pin) <= 6:
        raise err("VALIDATION_ERROR", field_errors={"pin": "Must contain 4 to 6 digits."})
    async with db.tx(ctx) as conn:
        await conn.execute("UPDATE users SET pin_hash=$2 WHERE id=$1", ctx.user_id, hash_token(body.pin))
    return ok({"hasPin": True})


@router.post("/me/pin/verify")
async def verify_pin(body: PinIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        pin_hash = await conn.fetchval("SELECT pin_hash FROM users WHERE id=$1", ctx.user_id)
    if not pin_hash or hash_token(body.pin) != pin_hash:
        raise err("UNAUTHENTICATED", "PIN does not match.")
    return ok({"verified": True})


@router.delete("/me/pin", status_code=204)
async def remove_pin(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        await conn.execute("UPDATE users SET pin_hash=NULL WHERE id=$1", ctx.user_id)
    return ok(None, 204)


@router.post("/consents/{consent_id}/revoke")
async def revoke_consent(consent_id: str, ctx: Ctx = Depends(get_ctx)):
    try:
        cid = __import__("uuid").UUID(consent_id)
    except ValueError:
        raise err("NOT_FOUND")
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT id,consent_type,consent_version FROM consents "
            "WHERE id=$1 AND user_id=$2 AND tenant_id=$3",
            cid, ctx.user_id, ctx.tenant_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute(
            "INSERT INTO consents(tenant_id,user_id,consent_type,consent_version,status,recorded_by)"
            " VALUES($1,$2,$3,$4,'revoked',$5)",
            ctx.tenant_id, ctx.user_id, row["consent_type"], row["consent_version"], ctx.user_id)
    return ok({"id": cid, "status": "revoked"})


class OnboardingDraftIn(BaseModel):
    model_config = ConfigDict(extra="allow")


@router.get("/learners/me/onboarding-draft")
async def get_onboarding_draft(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT draft_json,updated_at FROM onboarding_drafts WHERE user_id=$1",
            ctx.user_id)
    return ok(row["draft_json"] if row else {})


@router.put("/learners/me/onboarding-draft")
async def put_onboarding_draft(body: OnboardingDraftIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        await conn.execute(
            "INSERT INTO onboarding_drafts(user_id,draft_json,updated_at) VALUES($1,$2,now()) "
            "ON CONFLICT(user_id) DO UPDATE SET draft_json=EXCLUDED.draft_json,updated_at=now()",
            ctx.user_id, body.model_dump())
    return ok(body.model_dump())


# The app calls the learner's own consent "profile"; the backend stores it as "learner" (one concept, two names).
_APP_TYPE = {"learner": "profile"}


@router.get("/consents")
async def list_consents(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch("SELECT id,consent_type,consent_version,status,created_at FROM consents "
                                "WHERE user_id=$1 AND tenant_id=$2 ORDER BY created_at DESC", ctx.user_id, ctx.tenant_id)
    return ok([{"id": r["id"], "packId": None, "type": _APP_TYPE.get(r["consent_type"], r["consent_type"]),
                "version": r["consent_version"], "status": r["status"],
                "grantedAt": r["created_at"] if r["status"] == "granted" else None,
                "revokedAt": r["created_at"] if r["status"] == "revoked" else None, "guardian": None} for r in rows])
