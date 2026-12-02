"""Module: packs. Public projection, admin validate/publish, learner activation."""
from uuid import UUID
import hashlib
import json

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import notify, audit, db, idempotency
from ...core.deps import Ctx, get_ctx, require_roles
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code
from ..learning.code_content import validate_code_problems
from ..learning.common import active_profile, ensure_consent
from .app_format import project_app_manifest
from .manifest import PackValidationError, validate_pack
from .service import get_manifest, publish, validate_profile_fields

router = APIRouter(tags=["packs"])


def projection(row_or_manifest, pack_version_id, status="published") -> dict:
    """What a LEARNER may see: never prompts, answer keys or admin settings."""
    m = row_or_manifest
    return {"packId": m.pack_id, "version": m.version, "packVersionId": pack_version_id, "status": status,
            "displayName": m.display_name, "labels": m.labels, "translations": m.translations, "languages": m.languages,
            "enabledActivities": m.activities, "goalTypes": m.goal_types, "safetyProfile": m.safety_profile,
            "planTemplates": [{"id": t.id, "minutes": t.minutes} for t in m.plan_templates],
            "profileFields": [f.model_dump() for f in m.profile_fields], "theme": m.theme, "tone": m.tone,
            "streaks": m.streaks, "consentRequirements": m.consent_requirements,
            "scoring": {"method": m.scoring.method, "levels": m.scoring.levels}}


@router.get("/packs")
async def list_packs(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch("SELECT pv.id FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
                                "WHERE tp.enabled AND pv.status='published' ORDER BY pv.pack_id")
        out = [projection(await get_manifest(conn, r["id"]), r["id"]) for r in rows]
    return ok(out)


@router.get("/tenants/{tenant_id}/packs")
async def tenant_packs(tenant_id: UUID, ctx: Ctx = Depends(get_ctx)):
    """Packs the organisation has enabled, with this learner's activation state (contract: onboarding + pack switcher)."""
    if tenant_id != ctx.tenant_id:
        raise err("NOT_FOUND")   # tenant comes from the verified membership (X-Tenant-Id), never from the path alone
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT DISTINCT ON (pv.pack_id) pv.id, pv.pack_id, pv.version, pv.status, pv.manifest_json, pv.app_manifest_json "
            "FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
            "WHERE tp.tenant_id=$1 AND tp.enabled AND pv.status='published' ORDER BY pv.pack_id, pv.published_at DESC",
            ctx.tenant_id)
        profiles = {r["pack_id"]: r for r in await conn.fetch(
            "SELECT pv.pack_id, pv.version, p.goal, p.daily_minutes FROM learner_pack_profiles p "
            "JOIN pack_versions pv ON pv.id=p.pack_version_id WHERE p.membership_id=$1 AND p.active", ctx.membership_id)}
    out = []
    for r in rows:
        app, m = r["app_manifest_json"], r["manifest_json"]
        prof = profiles.get(r["pack_id"])
        out.append({"packId": r["pack_id"], "version": r["version"], "status": r["status"],
                    "displayName": app["display_name"] if app else {"en": m["display_name"]},
                    "description": app.get("description") if app else None,
                    "safetyProfile": m["safety_profile"], "activated": prof is not None,
                    "learnerPack": prof and {"goal": prof["goal"], "dailyMinutes": prof["daily_minutes"], "packVersion": prof["version"]}})
    return ok(out)


@router.get("/packs/{pack_id}/versions")
async def pack_versions(pack_id: Code, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT pv.id, pv.version, pv.status, pv.published_at, tp.enabled FROM pack_versions pv "
            "JOIN tenant_packs tp ON tp.pack_version_id=pv.id WHERE pv.pack_id=$1 ORDER BY pv.published_at DESC", pack_id)
    if not rows:
        raise err("NOT_FOUND")
    return ok([{"packVersionId": r["id"], "version": r["version"], "status": r["status"],
                "publishedAt": r["published_at"], "enabled": r["enabled"]} for r in rows])


@router.get("/packs/{pack_id}/manifest")
async def pack_manifest(pack_id: Code, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT pv.id, pv.status, pv.app_manifest_json, pv.app_content_availability "
            "FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
            "WHERE tp.tenant_id=$1 AND tp.enabled AND pv.status='published' AND pv.pack_id=$2 "
            "ORDER BY pv.published_at DESC LIMIT 1",
            ctx.tenant_id, pack_id)
        if not row:
            raise err("NOT_FOUND")
        if row["app_manifest_json"] is not None:   # app-format pack: the coach app's own projection
            return ok(project_app_manifest(row["app_manifest_json"], row["status"], list(row["app_content_availability"])))
        m = await get_manifest(conn, row["id"])
    return ok({**m.model_dump(mode="json"),
               "packId": m.pack_id, "version": m.version,
               "enabledActivities": m.activities})


class PackUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    manifest: dict
    questions: list[dict] = []
    codingProblems: list[dict] = Field(default_factory=list)


def _validate_upload(body: PackUpload):
    vp = validate_pack(body.manifest, body.questions)
    codes = {node.node.code for node in vp.nodes}
    code_problems = validate_code_problems(body.codingProblems, codes)
    return vp, code_problems


def _fail(e: PackValidationError):
    return err("VALIDATION_ERROR", "The pack did not pass validation.", field_errors=e.errors)


@router.post("/admin/packs/validate")
async def validate(body: PackUpload, ctx: Ctx = Depends(require_roles("platform_admin"))):
    try:
        vp, code_problems = _validate_upload(body)
    except PackValidationError as e:
        raise _fail(e)
    return ok({"valid": True, "packId": vp.manifest.pack_id, "version": vp.manifest.version, "nodes": len(vp.nodes),
               "questions": len(vp.questions), "codingProblems": len(code_problems), "warnings": vp.warnings})


@router.post("/admin/packs/publish", status_code=201)
async def publish_pack(body: PackUpload, request: Request, ctx: Ctx = Depends(require_roles("platform_admin")),
                       key: str = Depends(idempotency.idem_key)):
    try:
        vp, code_problems = _validate_upload(body)
    except PackValidationError as e:
        raise _fail(e)
    code_hash = hashlib.sha256(json.dumps(
        [problem.model_dump(mode="json") for problem in code_problems], sort_keys=True).encode()).hexdigest()
    async with db.tx(ctx) as conn:
        async def work():
            return await publish(conn, vp, ctx.user_id, code_problems)
        status, data = await idempotency.run(
            conn, ctx, request, key,
            {"h": vp.manifest_hash, "q": len(vp.questions), "c": code_hash},
            work, status=201)
    return ok(data, status)


class LearnerPackPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    goal: str | None = None
    dailyMinutes: int | None = None
    fields: dict | None = None


@router.patch("/learners/me/packs/{pack_id}")
async def update_learner_pack(pack_id: Code, body: LearnerPackPatch, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, pack_id)
        m = await get_manifest(conn, prof["pack_version_id"])
        sets = {}
        if body.goal is not None:
            if body.goal not in m.goal_types:
                raise err("VALIDATION_ERROR", field_errors={"goal": "Must be an enabled goal type."})
            sets["goal"] = body.goal
        if body.dailyMinutes is not None:
            if body.dailyMinutes not in {t.minutes for t in m.plan_templates}:
                raise err("VALIDATION_ERROR", field_errors={"dailyMinutes": "Must be an enabled plan duration."})
            sets["daily_minutes"] = body.dailyMinutes
        if body.fields is not None:
            fe = validate_profile_fields(m.profile_fields, body.fields)
            if fe:
                raise err("VALIDATION_ERROR", field_errors=fe)
            sets["fields_json"] = body.fields
        if sets:
            cols = ", ".join(f"{name}=${i+2}" for i, name in enumerate(sets))
            await conn.execute(
                f"UPDATE learner_pack_profiles SET {cols},updated_at=now() WHERE id=$1",
                prof["id"], *sets.values())
        row = await conn.fetchrow(
            "SELECT goal,daily_minutes,fields_json,pack_version_id FROM learner_pack_profiles WHERE id=$1",
            prof["id"])
    return ok({"learnerPack": {"goal": row["goal"], "dailyMinutes": row["daily_minutes"],
                               "fields": row["fields_json"], "packVersion": row["pack_version_id"]}})


class ActivateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    goal: str
    dailyMinutes: int
    fields: dict = {}
    consentVersion: str | None = None
    packVersion: str | None = None   # the version the learner saw while onboarding; a newer one -> PACK_VERSION_CONFLICT


@router.post("/learners/{learner_id}/packs/{pack_id}/activate", status_code=201)
async def activate(learner_id: str, pack_id: Code, body: ActivateIn, request: Request,
                   ctx: Ctx = Depends(get_ctx), key: str = Depends(idempotency.idem_key)):
    if learner_id not in ("me", str(ctx.user_id)):
        raise err("FORBIDDEN")  # you can only activate packs for yourself
    async with db.tx(ctx) as conn:
        pv = await conn.fetchrow(
            "SELECT pv.id, pv.version, pv.app_manifest_json FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
            "WHERE pv.pack_id=$1 AND tp.enabled AND pv.status='published' ORDER BY pv.published_at DESC LIMIT 1", pack_id)
        if not pv:
            raise err("PACK_DISABLED")
        if body.packVersion and body.packVersion != pv["version"]:
            raise err("PACK_VERSION_CONFLICT", details={"currentVersion": pv["version"]})
        m = await get_manifest(conn, pv["id"])
        app = pv["app_manifest_json"]
        fe: dict[str, str] = {}
        if app and (app.get("consent_requirements") or {}).get("age_band_required"):
            age_band = await conn.fetchval("SELECT age_band FROM users WHERE id=$1", ctx.user_id)
            if age_band not in app["consent_requirements"].get("allowed_age_bands", []):
                fe["ageBand"] = "This pack is not available for your age group."
        if body.goal not in m.goal_types:
            fe["goal"] = "Must be one of the pack's goal types."
        if body.dailyMinutes not in {t.minutes for t in m.plan_templates}:
            fe["dailyMinutes"] = "Must be one of the enabled plan durations."
        fe.update(validate_profile_fields(m.profile_fields, body.fields))
        if fe:
            raise err("VALIDATION_ERROR", field_errors=fe)

        async def work():
            if "learner" in m.consent_requirements and body.consentVersion:
                await conn.execute("INSERT INTO consents(tenant_id,user_id,consent_type,consent_version,status,recorded_by) "
                                   "VALUES($1,$2,'learner',$3,'granted',$2)", ctx.tenant_id, ctx.user_id, body.consentVersion)
            await ensure_consent(conn, ctx.user_id, m)  # guardian consent must already be on file
            r = await conn.fetchrow(
                "INSERT INTO learner_pack_profiles(tenant_id,membership_id,pack_version_id,goal,daily_minutes,fields_json) "
                "VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,membership_id,pack_version_id) DO UPDATE "
                "SET goal=EXCLUDED.goal, daily_minutes=EXCLUDED.daily_minutes, fields_json=EXCLUDED.fields_json, active=true "
                "RETURNING id, (xmax = 0) AS inserted", ctx.tenant_id, ctx.membership_id, pv["id"], body.goal,
                body.dailyMinutes, body.fields)
            lesson_nodes = await conn.fetch(
                "SELECT id,code FROM taxonomy_nodes WHERE pack_version_id=$1 AND activity='lesson'", pv["id"])
            await conn.executemany(
                "INSERT INTO lessons(tenant_id,learner_pack_profile_id,node_id,lesson_key)"
                " VALUES($1,$2,$3,$4) ON CONFLICT (learner_pack_profile_id,lesson_key) DO NOTHING",
                [(ctx.tenant_id, r["id"], n["id"], f"lesson:{n['code']}") for n in lesson_nodes])
            await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="pack.activated",
                            target_type="pack", target_id=pack_id)
            start_rule = ((app or {}).get("assessment") or {}).get("start_rule")
            return {"profileId": r["id"], "packId": pack_id, "packVersionId": pv["id"], "goal": body.goal,
                    "dailyMinutes": body.dailyMinutes, "created": r["inserted"],
                    "learnerPack": {"packId": pack_id, "goal": body.goal, "dailyMinutes": body.dailyMinutes,
                                    "packVersion": pv["version"]},
                    "next": "assessment" if start_rule == "assessment_first" else "plan"}
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=201)
    if data.get("created"):
        name = ((pv["app_manifest_json"] or {}).get("display_name") or {}).get("en") or pack_id
        first = data.get("next") == "assessment"
        await notify.to_users([ctx.user_id], "plan_ready", f"{name} is ready",
                              "Start with a short assessment so your plan fits you." if first else "Your daily plan is ready.",
                              "/app/assessment" if first else "/app/plan", ctx.tenant_id)
    return ok(data, status)


@router.get("/admin/packs")
async def admin_packs(ctx: Ctx = Depends(require_roles("tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT pv.id,pv.pack_id,pv.version,pv.status,pv.published_at,"
            "COALESCE(tp.enabled,false) AS enabled_for_tenant "
            "FROM pack_versions pv "
            "LEFT JOIN tenant_packs tp ON tp.pack_version_id=pv.id AND tp.tenant_id=$1 "
            "ORDER BY pv.pack_id,pv.created_at DESC",
            ctx.tenant_id)
    return ok([{"packId": r["pack_id"], "version": r["version"], "status": r["status"],
                "publishedAt": r["published_at"], "enabledForTenant": r["enabled_for_tenant"]}
               for r in rows])


class PackToggleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


@router.post("/admin/tenants/{tenant_id}/packs/{pack_id}")
async def admin_toggle_pack(tenant_id: UUID, pack_id: Code, body: PackToggleIn,
                            ctx: Ctx = Depends(require_roles("tenant_admin", "platform_admin"))):
    if tenant_id != ctx.tenant_id and ctx.role != "platform_admin":
        raise err("NOT_FOUND")
    async with db.tx(ctx) as conn:
        pv = await conn.fetchrow(
            "SELECT id FROM pack_versions WHERE pack_id=$1 AND status='published' "
            "ORDER BY published_at DESC LIMIT 1", pack_id)
        if not pv:
            raise err("NOT_FOUND")
        await conn.execute(
            "INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) VALUES($1,$2,$3)"
            " ON CONFLICT(tenant_id,pack_version_id) DO UPDATE SET enabled=EXCLUDED.enabled",
            tenant_id, pv["id"], body.enabled)
    return ok({"packId": pack_id, "enabled": body.enabled})
