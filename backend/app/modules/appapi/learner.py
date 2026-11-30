"""Coach-app contract for the learner home: progress, today's plan, plan items, usage meter (ADR 12).
Shapes follow the app's contract (reference: src/mock-server/handlers/learner.js); data comes from the real
database under RLS. Plans use the app's planner rules (engine.generate_plan)."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from datetime import date as Date
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from ...core import db
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code
from ...core.security import pseudonym
from ..learning import plans as legacy_plans
from ..learning.common import active_profile
from ..learning.mastery import AttemptRow, compute_mastery
from ..packs.service import get_manifest
from .engine import (
    PlanConfigurationError,
    compute_readiness,
    generate_plan,
    select_template,
    weak_and_strong,
)

router = APIRouter(tags=["app-learner"])

# backend activity name <-> app activity name
TO_APP = {"ai_conversation": "conversation"}
TO_BACKEND = {"conversation": "ai_conversation"}
TERMINAL = ("completed", "skipped", "failed")
# app daily-limit key -> gateway feature that consumes it (usage meter)
LIMIT_FEATURE = {"quiz_explanations": "explanation", "code_hints": "hint", "conversation_turns": "interview_session",
                 "resume_analysis": "resume_review"}


async def app_context(conn, ctx: Ctx, pack_id: str):
    """Active profile + the app manifest and content map of its pack version (404 for non-app packs)."""
    prof = await active_profile(conn, ctx, pack_id)
    row = await conn.fetchrow("SELECT app_manifest_json, app_content_availability FROM pack_versions WHERE id=$1",
                              prof["pack_version_id"])
    if row is None or row["app_manifest_json"] is None:
        raise err("NOT_FOUND")
    return prof, row["app_manifest_json"], set(row["app_content_availability"])


async def is_app_pack(ctx: Ctx, pack_id: str) -> bool:
    """Legacy YAML packs (deprecated, ADR 12) keep their original endpoints' behaviour."""
    async with db.tx(ctx) as conn:
        return bool(await conn.fetchval(
            "SELECT pv.app_manifest_json IS NOT NULL FROM learner_pack_profiles p JOIN pack_versions pv ON pv.id=p.pack_version_id "
            "WHERE p.membership_id=$1 AND pv.pack_id=$2 AND p.active ORDER BY p.created_at DESC LIMIT 1", ctx.membership_id, pack_id))


def day_start(ctx: Ctx) -> datetime:
    """Start of the learner's local day, as an aware datetime (daily caps follow the learner's clock)."""
    tz = ZoneInfo(ctx.timezone or "UTC")
    return datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0)


def _today(ctx: Ctx) -> date:
    return datetime.now(ZoneInfo(ctx.timezone or "UTC")).date()


async def mastery_for(conn, profile_id) -> dict:
    rows = await conn.fetch(
        "SELECT t.code, ms.value, ms.confidence, ms.attempts_count, ms.formula_version, ms.updated_at FROM mastery ms "
        "JOIN taxonomy_nodes t ON t.id=ms.node_id WHERE ms.learner_pack_profile_id=$1", profile_id)
    return {r["code"]: {"node": r["code"], "value": float(r["value"]), "attempts": r["attempts_count"], "confidence": r["confidence"],
                        "formulaVersion": r["formula_version"], "updatedAt": r["updated_at"]} for r in rows}


async def activity_stats(conn, profile_id) -> dict:
    now = datetime.now(timezone.utc)
    days = await conn.fetch("SELECT DISTINCT created_at::date AS d FROM attempts WHERE learner_pack_profile_id=$1 "
                            "AND created_at >= $2", profile_id, now - timedelta(days=30))
    active30 = {r["d"] for r in days}
    since7 = (now - timedelta(days=7)).date()
    items = await conn.fetch(
        "SELECT i.status, i.updated_at FROM plan_items i JOIN plans p ON p.id=i.plan_id WHERE p.learner_pack_profile_id=$1 "
        "AND i.status = ANY($2::text[]) AND i.updated_at >= $3", profile_id, list(TERMINAL), now - timedelta(days=30))
    recent = [i for i in items if i["updated_at"] >= now - timedelta(days=7)]
    return {"activeDaysLast30": len(active30), "activeDaysLast7": len([d for d in active30 if d > since7]),
            "planItemsTerminal": len(items), "planItemsCompleted": sum(i["status"] == "completed" for i in items),
            "planCompletion7d": (sum(i["status"] == "completed" for i in recent) / len(recent)) if recent else None}


@router.get("/learners/me/progress")
async def app_progress(packId: Code, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof, app, _ = await app_context(conn, ctx, packId)
        m = await get_manifest(conn, prof["pack_version_id"])
        mastery = await mastery_for(conn, prof["id"])
        stats = await activity_stats(conn, prof["id"])
        attempts = await conn.fetch(
            "SELECT t.code, a.difficulty, a.is_correct, a.score, a.created_at FROM attempts a JOIN taxonomy_nodes t ON t.id=a.node_id "
            "WHERE a.learner_pack_profile_id=$1 ORDER BY a.created_at", prof["id"])
        sessions = await conn.fetch(
            "SELECT s.id, s.type, s.status, t.code, s.started_at FROM activity_sessions s LEFT JOIN taxonomy_nodes t "
            "ON t.id=s.node_id WHERE s.learner_pack_profile_id=$1 ORDER BY s.started_at DESC LIMIT 5", prof["id"])
    now = datetime.now(timezone.utc)
    readiness = compute_readiness(app, mastery, stats)
    weak, strong = weak_and_strong(app, mastery)
    trend = []
    for weeks_ago in (5, 4, 3, 2, 1, 0):
        until = now - timedelta(weeks=weeks_ago)
        by_node: dict[str, list[AttemptRow]] = {}
        for a in attempts:
            if a["created_at"] <= until:
                by_node.setdefault(a["code"], []).append(AttemptRow(a["difficulty"], a["is_correct"], a["created_at"], a["score"]))
        snap = {}
        for code, rows in by_node.items():
            value, confidence = compute_mastery(rows, m.scoring.mastery, until)
            snap[code] = {"node": code, "value": value, "attempts": len(rows), "confidence": confidence}
        r = compute_readiness(app, snap, stats)
        trend.append({"weekEnding": until.date().isoformat(), "value": r.get("score") or r.get("progressInLevel") or 0,
                      "level": r.get("level")})
    counts: dict[str, int] = {}
    for a in attempts:
        key = a["created_at"].date().isoformat()
        counts[key] = counts.get(key, 0) + 1
    calendar = [{"date": (now - timedelta(days=125 - i)).date().isoformat(),
                 "count": counts.get((now - timedelta(days=125 - i)).date().isoformat(), 0)} for i in range(126)]
    sc = app["scoring"]
    return ok({
        "calendar": calendar,
        "recent": [{"id": s["id"], "type": TO_APP.get(s["type"], s["type"]), "status": s["status"], "nodeCode": s["code"],
                    "createdAt": s["started_at"]} for s in sessions],
        "readiness": readiness, "mastery": list(mastery.values()), "weak": weak, "strong": strong, "trend": trend,
        "consistency": {"activeDaysLast7": stats["activeDaysLast7"], "activeDaysLast30": stats["activeDaysLast30"],
                        "planCompletion7d": stats["planCompletion7d"], "style": (app.get("feature_flags") or {}).get("streaks", "optional")},
        "formula": {"version": sc.get("formula_version"), "method": sc["method"], "minAttemptsMedium": sc.get("min_attempts_medium"),
                    "minAttemptsHigh": sc.get("min_attempts_high"), "halfLifeDays": sc.get("recency_half_life_days"),
                    "weights": sc.get("readiness_weights")},
    })


# ---------------------------------------------------------------- plans

async def plan_view(conn, plan_id, daily_minutes: int) -> dict:
    p = await conn.fetchrow("SELECT id, plan_date, template_id FROM plans WHERE id=$1", plan_id)
    items = await conn.fetch(
        "SELECT i.id, t.code, i.activity_type, i.estimate_minutes, i.reason, i.status, i.version FROM plan_items i "
        "JOIN taxonomy_nodes t ON t.id=i.node_id WHERE i.plan_id=$1 AND i.status <> 'superseded' ORDER BY i.ordinal", plan_id)
    out = []
    for i in items:
        try:
            reason = json.loads(i["reason"])
        except (TypeError, ValueError):
            reason = {"code": "keep_practising", "node": i["code"]}
        out.append({"id": i["id"], "activityType": TO_APP.get(i["activity_type"], i["activity_type"]), "nodeCode": i["code"],
                    "minutes": i["estimate_minutes"], "reason": reason, "status": i["status"], "version": i["version"],
                    "date": p["plan_date"].isoformat()})
    return {"id": p["id"], "date": p["plan_date"].isoformat(), "dailyMinutes": daily_minutes, "templateId": p["template_id"],
            "totalMinutes": sum(i["minutes"] for i in out), "items": out}


async def ensure_plan(conn, ctx: Ctx, pack_id: str, plan_date: date):
    prof, app, available = await app_context(conn, ctx, pack_id)
    await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"plan:{prof['id']}:{plan_date}")
    existing = await conn.fetchrow("SELECT id, template_id FROM plans WHERE learner_pack_profile_id=$1 AND plan_date=$2",
                                   prof["id"], plan_date)
    if existing:
        try:
            wanted = select_template(app, prof["daily_minutes"])["id"]
        except PlanConfigurationError:
            wanted = existing["template_id"]
        if wanted == existing["template_id"]:
            return await plan_view(conn, existing["id"], prof["daily_minutes"])
        # The learner changed their daily time: today's open items are replaced (history kept); what they already
        # finished today stays, and those topics are not scheduled again.
        await conn.execute("UPDATE plan_items SET status='superseded', version=version+1, updated_at=now() "
                           "WHERE plan_id=$1 AND status IN ('scheduled','in_progress')", existing["id"])
        done = [r["code"] for r in await conn.fetch(
            "SELECT t.code FROM plan_items i JOIN taxonomy_nodes t ON t.id=i.node_id WHERE i.plan_id=$1 AND i.status <> 'superseded'",
            existing["id"])]
        draft = generate_plan(app, await mastery_for(conn, prof["id"]), prof["daily_minutes"], [], available, done)
        node_ids = {r["code"]: r["id"] for r in await conn.fetch(
            "SELECT id, code FROM taxonomy_nodes WHERE pack_version_id=$1", prof["pack_version_id"])}
        start = await conn.fetchval("SELECT COALESCE(max(ordinal),0) FROM plan_items WHERE plan_id=$1", existing["id"])
        await conn.execute("UPDATE plans SET template_id=$2 WHERE id=$1", existing["id"], draft["templateId"])
        await conn.executemany(
            "INSERT INTO plan_items(tenant_id,plan_id,node_id,activity_type,estimate_minutes,reason,ordinal) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [(ctx.tenant_id, existing["id"], node_ids[d["nodeCode"]], TO_BACKEND.get(d["activityType"], d["activityType"]),
              d["minutes"], json.dumps(d["reason"]), start + i + 1) for i, d in enumerate(draft["items"])])
        return await plan_view(conn, existing["id"], prof["daily_minutes"])
    # Missed days reschedule silently: earlier open items are superseded; skipped/failed topics come back first.
    carried = [r["code"] for r in await conn.fetch(
        "SELECT DISTINCT t.code FROM plan_items i JOIN plans p ON p.id=i.plan_id JOIN taxonomy_nodes t ON t.id=i.node_id "
        "WHERE p.learner_pack_profile_id=$1 AND p.plan_date < $2 AND p.plan_date >= $3 "
        "AND i.status IN ('scheduled','in_progress','skipped','failed')", prof["id"], plan_date, plan_date - timedelta(days=3))]
    await conn.execute(
        "UPDATE plan_items i SET status='superseded', version=i.version+1 FROM plans p WHERE p.id=i.plan_id "
        "AND p.learner_pack_profile_id=$1 AND p.plan_date < $2 AND i.status IN ('scheduled','in_progress')", prof["id"], plan_date)
    try:
        draft = generate_plan(app, await mastery_for(conn, prof["id"]), prof["daily_minutes"], carried, available)
    except PlanConfigurationError as e:
        raise err("PLAN_CONFIGURATION_INVALID", details={"dailyMinutes": prof["daily_minutes"],
                                                         "allowedDailyMinutes": e.details["allowed"]})
    node_ids = {r["code"]: r["id"] for r in await conn.fetch(
        "SELECT id, code FROM taxonomy_nodes WHERE pack_version_id=$1", prof["pack_version_id"])}
    plan_id = await conn.fetchval("INSERT INTO plans(tenant_id,learner_pack_profile_id,plan_date,template_id) VALUES($1,$2,$3,$4) "
                                  "RETURNING id", ctx.tenant_id, prof["id"], plan_date, draft["templateId"])
    await conn.executemany(
        "INSERT INTO plan_items(tenant_id,plan_id,node_id,activity_type,estimate_minutes,reason,ordinal) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [(ctx.tenant_id, plan_id, node_ids[d["nodeCode"]], TO_BACKEND.get(d["activityType"], d["activityType"]), d["minutes"],
          json.dumps(d["reason"]), i + 1) for i, d in enumerate(draft["items"])])
    return await plan_view(conn, plan_id, prof["daily_minutes"])


@router.get("/plans/today")
async def app_plan_today(packId: Code, ctx: Ctx = Depends(get_ctx)):
    if not await is_app_pack(ctx, packId):
        return await legacy_plans.plan_today(packId=packId, ctx=ctx)
    async with db.tx(ctx) as conn:
        return ok(await ensure_plan(conn, ctx, packId, _today(ctx)))


class GenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: Code
    date: Date | None = None   # aliased type: a field named "date" shadows datetime.date in the class body


@router.post("/plans/generate")
async def app_plan_generate(body: GenerateIn, ctx: Ctx = Depends(get_ctx)):
    if not await is_app_pack(ctx, body.packId):
        return await legacy_plans.generate(legacy_plans.GenerateIn(packId=body.packId, date=body.date), ctx=ctx)
    today = _today(ctx)
    plan_date = body.date or today
    if not today - timedelta(days=1) <= plan_date <= today + timedelta(days=7):
        raise err("VALIDATION_ERROR", field_errors={"date": "invalid_date"})
    async with db.tx(ctx) as conn:
        return ok(await ensure_plan(conn, ctx, body.packId, plan_date))


TRANSITIONS = {"scheduled": {"in_progress", "completed", "skipped", "failed"}, "in_progress": {"completed", "skipped", "failed"}}


class ItemPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    expectedVersion: StrictInt = Field(ge=1)
    note: str | None = Field(default=None, max_length=300)


@router.patch("/plan-items/{item_id}")
async def app_patch_item(item_id: UUID, body: ItemPatch, ctx: Ctx = Depends(get_ctx)):
    if body.status not in ("in_progress", "completed", "skipped", "failed"):
        raise err("VALIDATION_ERROR", field_errors={"status": "invalid"})
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT i.status, i.version, i.plan_id, lp.daily_minutes, pv.app_manifest_json IS NOT NULL AS app FROM plan_items i "
            "JOIN plans p ON p.id=i.plan_id JOIN learner_pack_profiles lp ON lp.id=p.learner_pack_profile_id "
            "JOIN pack_versions pv ON pv.id=lp.pack_version_id WHERE i.id=$1 AND lp.membership_id=$2 FOR UPDATE OF i",
            item_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        legacy = not row["app"]
    if legacy:
        return await legacy_plans.patch_item(item_id, legacy_plans.ItemPatch(**body.model_dump()), ctx=ctx)
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("SELECT status, version, plan_id FROM plan_items WHERE id=$1 FOR UPDATE", item_id)
        daily = await conn.fetchval("SELECT lp.daily_minutes FROM plans p JOIN learner_pack_profiles lp "
                                    "ON lp.id=p.learner_pack_profile_id WHERE p.id=$1", row["plan_id"])
        if row["version"] != body.expectedVersion:
            raise err("CONFLICT", details={"currentVersion": row["version"], "currentStatus": row["status"]})
        if body.status not in TRANSITIONS.get(row["status"], set()):
            raise err("INVALID_STATE_TRANSITION", details={"from": row["status"], "to": body.status})
        await conn.execute("UPDATE plan_items SET status=$2, note=$3, version=version+1, updated_at=now() WHERE id=$1",
                           item_id, body.status, body.note)
        view = await plan_view(conn, row["plan_id"], daily)
    return ok(next(i for i in view["items"] if i["id"] == item_id))


# ---------------------------------------------------------------- usage meter

@router.get("/usage/me")
async def app_usage_me(packId: Code, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof, app, _ = await app_context(conn, ctx, packId)
        actor = pseudonym(ctx.user_id)
        day = datetime.now(timezone.utc).date().isoformat()
        rows = await conn.fetch("SELECT scope, count FROM usage_counters WHERE tenant_id=$1 AND period=$2 AND scope LIKE $3",
                                ctx.tenant_id, day, f"learner:{actor}:%")
        since = day_start(ctx)
        sessions = await conn.fetchval("SELECT count(*) FROM activity_sessions WHERE learner_pack_profile_id=$1 "
                                       "AND type='conversation' AND started_at >= $2", prof["id"], since)
        spoken = await conn.fetchval("SELECT COALESCE(sum(duration_seconds),0) FROM speech_usage "
                                     "WHERE learner_pack_profile_id=$1 AND created_at >= $2", prof["id"], since)
    used_by_feature = {r["scope"].rsplit(":", 1)[1]: r["count"] for r in rows}
    counters = []
    for key, limit in (app.get("ai_limits_per_day") or {}).items():
        if key == "speaking_seconds":
            continue
        used = sessions if key == "conversation_sessions" else (
            used_by_feature.get(key, 0) + (used_by_feature.get(LIMIT_FEATURE[key], 0) if key in LIMIT_FEATURE else 0))
        counters.append({"feature": key, "limit": limit, "used": used, "remaining": max(0, limit - used)})
    if (app.get("ai_limits_per_day") or {}).get("speaking_seconds"):
        cap = app["ai_limits_per_day"]["speaking_seconds"]
        counters.append({"feature": "speaking_seconds", "limit": cap, "used": spoken, "remaining": max(0, cap - spoken)})
    now = datetime.now(timezone.utc)
    resets = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)   # gateway counters reset at UTC midnight
    return ok({"period": "day", "timezone": ctx.timezone, "resetsAt": resets.isoformat(), "counters": counters, "restriction": None})
