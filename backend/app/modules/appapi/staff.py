"""Coach and admin consoles for the coach app (ADR 12): port of src/mock-server/handlers/operations.js.
Row-level security stays the source of truth: a coach only ever reads learners in cohorts they coach, a tenant
admin only their tenant, a platform admin everything (and every platform-admin read is audited).
Exports are small CSVs built at request time, stored encrypted, and handed back inline (data: URL) to the
person who asked, so a download never needs a bearer token in a link."""
from __future__ import annotations

import base64
import csv
import io
import json
from datetime import date, datetime, timedelta, timezone
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict

from ...core import audit, db
from ...core.crypto import decrypt_json, encrypt_json
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from .engine import compute_readiness, topic_nodes, weak_and_strong
from .learner import activity_stats, mastery_for

router = APIRouter(tags=["app-staff"])

COACHES = ("coach", "tenant_admin", "platform_admin")
ADMINS = ("tenant_admin", "platform_admin")
DEFAULT_RULE = {"mastery_below": 40, "min_weak_topics": 2, "plan_completion_below": 0.3}


def _need(ctx: Ctx, roles) -> None:
    if ctx.role not in roles:
        raise err("FORBIDDEN")


async def _audit_platform(conn, ctx: Ctx, action: str, target: str) -> None:
    if ctx.role == "platform_admin":
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action=f"platform_admin.{action}",
                        target_type="api", target_id=target)


def _csv(rows: list[list]) -> str:
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    for row in rows:   # formula-injection guard: a cell starting with = + - @ is prefixed with '
        w.writerow([("'" + s) if (s := "" if v is None else str(v))[:1] in ("=", "+", "-", "@") else s for v in row])
    return out.getvalue()


# ------------------------------------------------------------------ coach

async def _enabled_packs(conn, tenant_id: UUID) -> list[str]:
    return [r["pack_id"] for r in await conn.fetch(
        "SELECT DISTINCT pv.pack_id FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
        "WHERE tp.tenant_id=$1 AND tp.enabled ORDER BY 1", tenant_id)]


async def _visible_cohorts(conn, ctx: Ctx):
    if ctx.role == "coach":
        return await conn.fetch(
            "SELECT c.id, c.name FROM cohorts c WHERE c.tenant_id=$1 AND EXISTS (SELECT 1 FROM cohort_memberships cm "
            "JOIN memberships m ON m.id=cm.membership_id WHERE cm.cohort_id=c.id AND cm.cohort_role='coach' AND m.user_id=$2) "
            "ORDER BY c.name", ctx.tenant_id, ctx.user_id)
    return await conn.fetch("SELECT id, name FROM cohorts WHERE tenant_id=$1 ORDER BY name", ctx.tenant_id)


@router.get("/coach/cohorts")
async def app_coach_cohorts(ctx: Ctx = Depends(get_ctx)):
    _need(ctx, COACHES)
    async with db.tx(ctx) as conn:
        cohorts = await _visible_cohorts(conn, ctx)
        packs = await _enabled_packs(conn, ctx.tenant_id)
        counts = {r["cohort_id"]: r["n"] for r in await conn.fetch(
            "SELECT cohort_id, count(*) AS n FROM cohort_memberships WHERE cohort_role='learner' AND cohort_id = ANY($1) "
            "GROUP BY cohort_id", [c["id"] for c in cohorts])}
    return ok([{"id": c["id"], "name": c["name"], "learnerCount": counts.get(c["id"], 0), "packs": packs} for c in cohorts])


async def _summary(conn, ctx: Ctx, cohort_id: UUID, pack_id: str) -> dict:
    cohort = next((c for c in await _visible_cohorts(conn, ctx) if c["id"] == cohort_id), None)
    if cohort is None:
        raise err("NOT_FOUND")                # unassigned coach: same answer as a missing cohort
    if pack_id not in await _enabled_packs(conn, ctx.tenant_id):
        raise err("NOT_FOUND")
    app = await conn.fetchval("SELECT app_manifest_json FROM pack_versions WHERE pack_id=$1 AND status='published' "
                              "AND app_manifest_json IS NOT NULL ORDER BY published_at DESC LIMIT 1", pack_id)
    if app is None:
        raise err("NOT_FOUND")
    rule = {**DEFAULT_RULE, **(((app.get("report_templates") or {}).get("coach_cohort") or {}).get("support_rule") or {})}
    members = await conn.fetch(
        "SELECT m.id AS membership_id, u.id AS user_id, u.display_name FROM cohort_memberships cm "
        "JOIN memberships m ON m.id=cm.membership_id JOIN users u ON u.id=m.user_id "
        "WHERE cm.cohort_id=$1 AND cm.cohort_role='learner' AND m.status='active' ORDER BY u.display_name NULLS LAST", cohort_id)
    learners = []
    for mem in members:
        prof = await conn.fetchrow(
            "SELECT p.id FROM learner_pack_profiles p JOIN pack_versions pv ON pv.id=p.pack_version_id "
            "WHERE p.membership_id=$1 AND pv.pack_id=$2 AND p.active ORDER BY p.created_at DESC LIMIT 1", mem["membership_id"], pack_id)
        mastery = await mastery_for(conn, prof["id"]) if prof else {}
        stats = await activity_stats(conn, prof["id"]) if prof else {"activeDaysLast30": 0, "activeDaysLast7": 0,
                                                                       "planItemsTerminal": 0, "planItemsCompleted": 0,
                                                                       "planCompletion7d": None}
        readiness = compute_readiness(app, mastery, stats)
        weak, _ = weak_and_strong(app, mastery)
        very_weak = [m for m in mastery.values() if m["value"] < rule["mastery_below"]]
        reasons = []
        if len(very_weak) >= rule["min_weak_topics"]:
            reasons.append({"code": "low_mastery_topics", "count": len(very_weak), "threshold": rule["mastery_below"]})
        if stats["planCompletion7d"] is not None and stats["planCompletion7d"] < rule["plan_completion_below"]:
            reasons.append({"code": "low_plan_completion", "value": round(stats["planCompletion7d"] * 100)})
        if stats["activeDaysLast7"] == 0:
            reasons.append({"code": "inactive_7_days"})
        # Fairness: no gender, religion, caste, income or similar attributes are used anywhere.
        learners.append({"learnerId": mem["user_id"], "displayName": mem["display_name"] or "—",
                         "score": readiness.get("score"), "level": readiness.get("level"), "confidence": readiness["confidence"],
                         "weakTopics": [w["node"] for w in weak[:3]], "planCompletion7d": stats["planCompletion7d"],
                         "activeDaysLast7": stats["activeDaysLast7"], "needsSupport": reasons, "_mastery": mastery})
    topic_avgs = []
    for node in topic_nodes(app):
        values = [lr["_mastery"][node["code"]]["value"] for lr in learners if node["code"] in lr["_mastery"]]
        topic_avgs.append({"node": node["code"], "average": round(sum(values) / len(values)) if values else None, "learners": len(values)})
    bins = [{"range": f"{lo}-{min(hi, 100)}", "count": sum(1 for lr in learners if lr["score"] is not None and lo <= lr["score"] < hi)}
            for lo, hi in ((0, 40), (40, 60), (60, 75), (75, 101))]
    done = [lr["planCompletion7d"] for lr in learners if lr["planCompletion7d"] is not None]
    return {"cohort": {"id": cohort["id"], "name": cohort["name"]}, "packId": pack_id, "learnerCount": len(learners),
            "distribution": bins, "topicAverages": topic_avgs,
            "planCompletion7d": round(sum(done) / len(done), 2) if done else None,
            "needsSupport": [{"learnerId": lr["learnerId"], "displayName": lr["displayName"], "reasons": lr["needsSupport"]}
                             for lr in learners if lr["needsSupport"]],
            "learners": [{k: v for k, v in lr.items() if k != "_mastery"} for lr in learners],
            "supportRule": rule, "leaderboard": False}


@router.get("/coach/cohorts/{cohort_id}/summary")
async def app_coach_summary(cohort_id: UUID, packId: str | None = None, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, COACHES)
    async with db.tx(ctx) as conn:
        pack_id = packId or next(iter(await _enabled_packs(conn, ctx.tenant_id)), None)
        return ok(await _summary(conn, ctx, cohort_id, pack_id or ""))


# ------------------------------------------------------------------ exports

class ExportIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    cohortId: UUID | None = None
    packId: str | None = None
    tenantId: UUID | None = None
    format: str = "csv"


async def _store_export(conn, ctx: Ctx, kind: str, file_name: str, text: str) -> dict:
    eid = uuid4()
    expires = datetime.now(timezone.utc) + timedelta(hours=24)
    await conn.execute("INSERT INTO export_jobs(id,tenant_id,actor_id,format,scope_json,status,expires_at) "
                       "VALUES($1,$2,$3,'csv',$4,'ready',$5)", eid, ctx.tenant_id, ctx.user_id,
                       {"kind": kind, "fileName": file_name, "csv": encrypt_json(text)}, expires)
    return {"id": eid, "status": "ready", "fileName": file_name, "expiresAt": expires.isoformat(),
            "downloadUrl": "data:text/csv;charset=utf-8," + quote(text)}


@router.post("/coach/reports/export", status_code=202)
async def app_coach_export(body: ExportIn, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, COACHES)
    if body.format != "csv":
        raise err("VALIDATION_ERROR", field_errors={"format": "unsupported"})
    if body.cohortId is None:
        raise err("VALIDATION_ERROR", field_errors={"cohortId": "required"})
    async with db.tx(ctx) as conn:
        pack_id = body.packId or next(iter(await _enabled_packs(conn, ctx.tenant_id)), "")
        s = await _summary(conn, ctx, body.cohortId, pack_id)
        text = _csv([["learner", "score_or_level", "confidence", "weak_topics", "plan_completion_7d", "needs_support"]] + [
            [lr["displayName"], lr["level"] if lr["level"] else (None if lr["score"] is None else round(lr["score"])), lr["confidence"],
             " | ".join(lr["weakTopics"]), "" if lr["planCompletion7d"] is None else f"{round(lr['planCompletion7d'] * 100)}%",
             " | ".join(r["code"] for r in lr["needsSupport"])] for lr in s["learners"]])
        name = "cohort-" + "".join(ch if ch.isalnum() else "-" for ch in s["cohort"]["name"].lower()).strip("-") + ".csv"
        data = await _store_export(conn, ctx, "cohort_report", name, text)
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="coach.report_export",
                        target_type="cohort", target_id=body.cohortId)
    return ok({"export": data}, 202, location=f"/exports/{data['id']}")


@router.get("/exports/{export_id}")
async def app_get_export(export_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("SELECT id, status, scope_json, expires_at, actor_id FROM export_jobs WHERE id=$1", export_id)
    if not row or row["actor_id"] != ctx.user_id or "csv" not in (row["scope_json"] or {}):
        raise err("NOT_FOUND")                                     # only the person who asked can fetch it
    if row["expires_at"] and row["expires_at"] < datetime.now(timezone.utc):
        return ok({"id": row["id"], "status": "expired", "fileName": row["scope_json"]["fileName"]})
    text = decrypt_json(row["scope_json"]["csv"])
    return ok({"id": row["id"], "status": "ready", "fileName": row["scope_json"]["fileName"],
               "downloadUrl": "data:text/csv;charset=utf-8," + quote(text), "expiresAt": row["expires_at"].isoformat()})


# ------------------------------------------------------------------ admin

async def _tenants(conn, ctx: Ctx):
    if ctx.role == "platform_admin":
        return await conn.fetch("SELECT id, name, type, status, settings_json FROM tenants WHERE type <> 'personal' OR id=$1 "
                                "ORDER BY name LIMIT 500", ctx.tenant_id)
    return await conn.fetch("SELECT id, name, type, status, settings_json FROM tenants WHERE id=$1", ctx.tenant_id)


def _budget_micros(settings: dict | None):
    v = (settings or {}).get("ai_monthly_budget")
    return None if v is None else round(float(v) * 1_000_000)


@router.get("/admin/tenants")
async def app_admin_tenants(ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    async with db.tx(ctx) as conn:
        rows = await _tenants(conn, ctx)
        ids = [r["id"] for r in rows]
        learners = {r["tenant_id"]: r["n"] for r in await conn.fetch(
            "SELECT tenant_id, count(*) AS n FROM memberships WHERE role='learner' AND status='active' AND tenant_id = ANY($1) "
            "GROUP BY tenant_id", ids)}
        cohorts = {r["tenant_id"]: r["n"] for r in await conn.fetch(
            "SELECT tenant_id, count(*) AS n FROM cohorts WHERE tenant_id = ANY($1) GROUP BY tenant_id", ids)}
        packs: dict = {}
        for r in await conn.fetch("SELECT DISTINCT tp.tenant_id, pv.pack_id FROM tenant_packs tp JOIN pack_versions pv "
                                  "ON pv.id=tp.pack_version_id WHERE tp.enabled AND tp.tenant_id = ANY($1) ORDER BY 2", ids):
            packs.setdefault(r["tenant_id"], []).append(r["pack_id"])
        await _audit_platform(conn, ctx, "admin.tenants.read", "/admin/tenants")
    return ok([{"id": r["id"], "name": r["name"], "type": r["type"], "status": r["status"], "enabledPacks": packs.get(r["id"], []),
                "learnerCount": learners.get(r["id"], 0), "cohortCount": cohorts.get(r["id"], 0),
                "budgetMonthlyMicros": _budget_micros(r["settings_json"])} for r in rows])


class TenantStatusIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str


@router.patch("/admin/tenants/{tenant_id}")
async def app_admin_tenant_status(tenant_id: UUID, body: TenantStatusIn, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ("platform_admin",))
    if body.status not in ("active", "suspended", "archived"):
        raise err("VALIDATION_ERROR", field_errors={"status": "invalid"})
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("UPDATE tenants SET status=$2 WHERE id=$1 AND type <> 'personal' RETURNING id, status", tenant_id, body.status)
        if not row:
            raise err("NOT_FOUND")
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="platform_admin.tenant.status",
                        target_type="tenant", target_id=f"{tenant_id}:{body.status}")
    return ok({"id": row["id"], "status": row["status"]})


@router.get("/admin/packs")
async def app_admin_packs(ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    async with db.tx(ctx) as conn:
        versions = await conn.fetch("SELECT pack_id, version, status, published_at, app_manifest_json AS app, "
                                    "(SELECT count(*) FROM questions q WHERE q.pack_version_id=pv.id) AS questions "
                                    "FROM pack_versions pv WHERE app_manifest_json IS NOT NULL ORDER BY pack_id, published_at")
        enabled = set(await _enabled_packs(conn, ctx.tenant_id))
        await _audit_platform(conn, ctx, "admin.packs.read", "/admin/packs")
    by_pack: dict = {}
    for v in versions:
        by_pack.setdefault(v["pack_id"], []).append(v)
    out = []
    for pack_id, vs in by_pack.items():
        latest = vs[-1]
        out.append({"packId": pack_id, "displayName": latest["app"]["display_name"], "safetyProfile": latest["app"]["safety_profile"],
                    "versions": [{"version": v["version"], "status": v["status"],
                                  "publishedAt": v["published_at"].isoformat() if v["published_at"] else None} for v in vs],
                    "enabledForTenant": pack_id in enabled, "contentReview": (latest["app"].get("review") or {}).get("status"),
                    "questionCount": latest["questions"]})
    return ok(out)


class ToggleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


@router.post("/admin/tenants/{tenant_id}/packs/{pack_id}")
async def app_admin_toggle_pack(tenant_id: UUID, pack_id: str, body: ToggleIn, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    if ctx.role != "platform_admin" and tenant_id != ctx.tenant_id:
        raise err("NOT_FOUND")
    async with db.tx(ctx) as conn:
        if not await conn.fetchval("SELECT 1 FROM tenants WHERE id=$1", tenant_id):
            raise err("NOT_FOUND")
        pv = await conn.fetchval("SELECT id FROM pack_versions WHERE pack_id=$1 AND status='published' "
                                 "ORDER BY published_at DESC LIMIT 1", pack_id)
        if pv is None:
            raise err("NOT_FOUND")
        if body.enabled:
            await conn.execute("INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) VALUES($1,$2,true) "
                               "ON CONFLICT (tenant_id,pack_version_id) DO UPDATE SET enabled=true", tenant_id, pv)
        else:
            await conn.execute("UPDATE tenant_packs SET enabled=false WHERE tenant_id=$1 AND pack_version_id IN "
                               "(SELECT id FROM pack_versions WHERE pack_id=$2)", tenant_id, pack_id)
        await audit.log(conn, tenant_id=tenant_id, actor_id=ctx.user_id, action="pack.enabled" if body.enabled else "pack.disabled",
                        target_type="pack", target_id=pack_id)
        packs = await _enabled_packs(conn, tenant_id)
    return ok({"tenantId": tenant_id, "enabledPacks": packs})


class VersionStatusIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str


@router.post("/admin/packs/{pack_id}/versions/{version}/status")
async def app_admin_version_status(pack_id: str, version: str, body: VersionStatusIn, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ("platform_admin",))
    allowed = {"draft": ["validated"], "validated": ["published", "draft"], "published": ["retired"], "retired": []}
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("SELECT id, status FROM pack_versions WHERE pack_id=$1 AND version=$2 FOR UPDATE", pack_id, version)
        if not row:
            raise err("NOT_FOUND")
        if body.status not in allowed[row["status"]]:
            raise err("INVALID_STATE_TRANSITION", details={"from": row["status"], "to": body.status})
        if body.status == "retired" and not await conn.fetchval(
                "SELECT 1 FROM pack_versions WHERE pack_id=$1 AND status='published' AND id<>$2", pack_id, row["id"]):
            raise err("INVALID_STATE_TRANSITION", "Publish a newer version before retiring the only published one.",
                      details={"from": row["status"], "to": body.status, "reason": "last_published_version"})
        await conn.execute("UPDATE pack_versions SET status=$2 WHERE id=$1", row["id"], body.status)
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action=f"platform_admin.pack.{body.status}",
                        target_type="pack", target_id=f"{pack_id}@{version}")
    return ok({"version": version, "status": body.status})


async def _usage(conn, ctx: Ctx, tenant_id: UUID | None, days: int, since: datetime | None = None,
                 until: datetime | None = None) -> dict:
    tenants = await _tenants(conn, ctx)
    allowed = [t["id"] for t in tenants]
    if tenant_id and tenant_id not in allowed:
        raise err("NOT_FOUND")
    scope = [tenant_id] if tenant_id else allowed
    since = since or datetime.now(timezone.utc) - timedelta(days=days)
    until = until or datetime.now(timezone.utc) + timedelta(minutes=1)
    rows = await conn.fetch(
        "SELECT l.tenant_id, pv.pack_id, l.feature, COALESCE(l.model,'none') AS model, l.created_at::date AS day, l.outcome, l.cached, "
        "l.input_tokens, l.output_tokens, COALESCE(l.cost,0) AS cost, l.actor_hash, l.provider_called FROM ai_usage_logs l "
        "LEFT JOIN pack_versions pv ON pv.id=l.pack_version_id WHERE l.tenant_id = ANY($1) AND l.created_at >= $2 "
        "AND l.created_at < $3", scope, since, until)
    speech = await conn.fetchval("SELECT COALESCE(sum(duration_seconds),0) FROM speech_usage WHERE tenant_id = ANY($1) "
                                 "AND created_at >= $2", scope, since)

    def group(key):
        acc: dict = {}
        for r in rows:
            k = key(r)
            e = acc.setdefault(k, {"key": k, "calls": 0, "cachedCalls": 0, "inputTokens": 0, "outputTokens": 0, "costMicros": 0,
                                   "limitHits": 0, "providerCalls": 0, "_l": set()})
            e["providerCalls"] += int(bool(r["provider_called"]))
            if r["outcome"] in ("ok", "cached"):
                e["calls"] += 1
                e["cachedCalls"] += int(bool(r["cached"]))
            if r["outcome"] in ("rate_limited", "quota_exceeded"):
                e["limitHits"] += 1
            e["inputTokens"] += r["input_tokens"] or 0
            e["outputTokens"] += r["output_tokens"] or 0
            e["costMicros"] += round(float(r["cost"]) * 1_000_000)
            e["_l"].add(r["actor_hash"])
        out = []
        for e in acc.values():
            learners = e.pop("_l")
            out.append({**e, "activeLearners": len(learners), "cacheHitRate": round(e["cachedCalls"] / e["calls"], 2) if e["calls"] else 0})
        return sorted(out, key=lambda e: e["key"])
    totals = (group(lambda r: "all") or [{"calls": 0, "cachedCalls": 0, "inputTokens": 0, "outputTokens": 0, "costMicros": 0,
                                         "limitHits": 0, "providerCalls": 0, "activeLearners": 0, "cacheHitRate": 0}])[0]
    totals = {k: v for k, v in totals.items() if k != "key"}
    names = {t["id"]: t["name"] for t in tenants}
    now = datetime.now(timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    days_in_month = ((month_start + timedelta(days=32)).replace(day=1) - month_start).days
    budgets = []
    for t in tenants:
        if t["id"] not in scope:
            continue
        spent = round(float(await conn.fetchval("SELECT COALESCE(sum(cost),0) FROM ai_usage_logs WHERE tenant_id=$1 "
                                                "AND created_at >= $2", t["id"], month_start)) * 1_000_000)
        budget = _budget_micros(t["settings_json"])
        projected = round(spent / max(1, now.day) * days_in_month)
        budgets.append({"tenantId": t["id"], "tenantName": t["name"], "budgetMicros": budget, "spentMicros": spent,
                        "projectedMicros": projected, "flag": "no_budget" if budget is None else "exceeded" if spent >= budget
                        else "at_risk" if projected > budget else "ok"})
    per = totals["costMicros"] / totals["activeLearners"] if totals["activeLearners"] else 0
    return {"windowDays": days, "currency": "USD", "costUnit": "micros",
            "totals": {**totals, "speechSeconds": int(speech), "costPerActiveLearnerMicros": round(per)},
            "byTenant": [{**e, "label": names.get(e["key"], str(e["key"]))} for e in group(lambda r: r["tenant_id"])],
            "byPack": group(lambda r: r["pack_id"] or "none"), "byFeature": group(lambda r: r["feature"]),
            "byModel": group(lambda r: r["model"]), "byDay": group(lambda r: r["day"].isoformat()), "budgets": budgets,
            "projections": [{"learners": n, "monthlyCostMicros": round(per * n * (30 / days))} for n in (100, 1000, 5000)]}


@router.get("/admin/usage")
async def app_admin_usage(tenantId: UUID | None = None, days: int = Query(default=30, ge=1, le=90),
                      from_: date | None = Query(default=None, alias="from"), to: date | None = None, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    since = until = None
    if from_ or to:                                     # explicit date range (operator API)
        end = to or datetime.now(timezone.utc).date()
        start = from_ or end - timedelta(days=30)
        if start > end or (end - start).days > 366:
            raise err("VALIDATION_ERROR", field_errors={"from": "Range must be 0-366 days."})
        since = datetime.combine(start, datetime.min.time(), timezone.utc)
        until = datetime.combine(end + timedelta(days=1), datetime.min.time(), timezone.utc)
        days = (end - start).days + 1
    async with db.tx(ctx) as conn:
        data = await _usage(conn, ctx, tenantId, days, since, until)
        await _audit_platform(conn, ctx, "admin.usage.read", "/admin/usage")
    return ok(json.loads(json.dumps(data, default=str)))


@router.post("/admin/usage/export", status_code=202)
async def app_admin_usage_export(body: ExportIn, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    async with db.tx(ctx) as conn:
        agg = await _usage(conn, ctx, body.tenantId, 30)
        text = _csv([["date", "calls", "cached_calls", "input_tokens", "output_tokens", "cost_usd", "limit_hits", "active_learners"]] + [
            [r["key"], r["calls"], r["cachedCalls"], r["inputTokens"], r["outputTokens"], f"{r['costMicros'] / 1e6:.4f}", r["limitHits"],
             r["activeLearners"]] for r in agg["byDay"]])
        data = await _store_export(conn, ctx, "usage_report", f"usage-report-{datetime.now(timezone.utc).date().isoformat()}.csv", text)
        await audit.log(conn, tenant_id=ctx.tenant_id, actor_id=ctx.user_id, action="admin.usage_export", target_type="export",
                        target_id=data["id"])
    return ok({"export": data}, 202, location=f"/exports/{data['id']}")


@router.get("/admin/audit")
async def app_admin_audit(limit: int = Query(default=25), cursor: str | None = None, ctx: Ctx = Depends(get_ctx)):
    _need(ctx, ADMINS)
    if not 1 <= limit <= 100:
        raise err("VALIDATION_ERROR", field_errors={"limit": "out_of_range"})
    after = None
    if cursor:
        try:
            raw = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
            after = (datetime.fromisoformat(raw["at"]), UUID(raw["id"]))
        except (ValueError, KeyError, TypeError):
            raise err("INVALID_CURSOR") from None
    async with db.tx(ctx) as conn:
        scope = [t["id"] for t in await _tenants(conn, ctx)]
        rows = await conn.fetch(
            "SELECT a.id, a.created_at, a.actor_id, a.action, a.target_type, a.target_id, a.tenant_id, u.display_name, "
            "(SELECT m.role FROM memberships m WHERE m.user_id=a.actor_id AND m.tenant_id=a.tenant_id LIMIT 1) AS role, "
            "EXISTS (SELECT 1 FROM memberships pm WHERE pm.user_id=a.actor_id AND pm.role='platform_admin') AS is_platform_admin "
            "FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id "
            "WHERE (a.tenant_id = ANY($1) OR ($4 AND a.tenant_id IS NULL)) AND ($2::timestamptz IS NULL OR (a.created_at, a.id) < ($2, $3)) "
            "ORDER BY a.created_at DESC, a.id DESC LIMIT $5",
            scope, after[0] if after else None, after[1] if after else None, ctx.role == "platform_admin", limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    nxt = base64.urlsafe_b64encode(json.dumps({"at": rows[-1]["created_at"].isoformat(), "id": str(rows[-1]["id"])}).encode()).decode() \
        if more and rows else None
    return ok([{"id": r["id"], "at": r["created_at"].isoformat(), "actorId": r["actor_id"], "actorName": r["display_name"] or ("System" if r["actor_id"] is None else "—"),
                "actorRole": "platform_admin" if r["is_platform_admin"] else r["role"], "tenantId": r["tenant_id"],
                "action": r["action"], "target": f"{r['target_type']}:{r['target_id']}" if r["target_id"] else r["target_type"],
                "outcome": "ok"} for r in rows], cursor=cursor, nextCursor=nxt)

