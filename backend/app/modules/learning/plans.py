"""Module: plans. Rules-based daily plan, quiet rescheduling, safe status transitions."""
import datetime as dt
from datetime import date, datetime, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from ...core import db, idempotency
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code
from ..packs.service import get_manifest
from .common import active_profile, pick_name
from .planner import NodeState, build_plan

router = APIRouter(tags=["plans"])
TRANSITIONS = {"scheduled": {"in_progress", "completed", "skipped", "failed"},
               "in_progress": {"completed", "skipped", "failed"}}   # terminal states never change


def _today(ctx: Ctx) -> date:
    return datetime.now(ZoneInfo(ctx.timezone)).date()   # learner's PROFILE timezone, never the browser's


async def _plan_view(conn, plan_id) -> dict:
    p = await conn.fetchrow("SELECT id, plan_date, template_id, version FROM plans WHERE id=$1", plan_id)
    items = await conn.fetch("SELECT id, node_id, activity_type, estimate_minutes, reason, status, version, ordinal "
                             "FROM plan_items WHERE plan_id=$1 AND status <> 'superseded' ORDER BY ordinal", plan_id)
    return {"id": p["id"], "planDate": p["plan_date"], "template": p["template_id"], "version": p["version"],
            "totalMinutes": sum(i["estimate_minutes"] for i in items),
            "items": [{"id": i["id"], "nodeId": i["node_id"], "activity": i["activity_type"], "minutes": i["estimate_minutes"],
                       "reason": i["reason"], "status": i["status"], "version": i["version"]} for i in items]}


@router.get("/plans/today")
async def plan_today(packId: Code, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, packId)
        pid = await conn.fetchval("SELECT id FROM plans WHERE learner_pack_profile_id=$1 AND plan_date=$2", prof["id"], _today(ctx))
        return ok(await _plan_view(conn, pid) if pid else None)   # null => call POST /plans/generate


class GenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: Code
    date: dt.date | None = None


@router.post("/plans/generate")
async def generate(body: GenerateIn, ctx: Ctx = Depends(get_ctx)):
    today = _today(ctx)
    plan_date = body.date or today
    if not today - timedelta(days=1) <= plan_date <= today + timedelta(days=7):
        raise err("VALIDATION_ERROR", field_errors={"date": "Must be within one day back and seven days ahead."})
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        m = await get_manifest(conn, prof["pack_version_id"])
        tmpl = next((t for t in m.plan_templates if t.minutes == prof["daily_minutes"]), None)
        if not tmpl:
            raise err("PLAN_CONFIGURATION_INVALID")
        # serialise concurrent generation for the same learner+day (released automatically at commit)
        await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"plan:{prof['id']}:{plan_date}")
        existing = await conn.fetchrow("SELECT id, version FROM plans WHERE learner_pack_profile_id=$1 AND plan_date=$2",
                                       prof["id"], plan_date)
        if existing:
            started = await conn.fetchval("SELECT count(*) FROM plan_items WHERE plan_id=$1 AND status NOT IN ('scheduled','superseded')",
                                          existing["id"])
            if started:
                return ok(await _plan_view(conn, existing["id"]))   # never rewrite a day the learner already worked on
        lang = ctx.language if ctx.language in m.languages else m.languages[0]
        nodes = await conn.fetch(
            "SELECT t.id, t.code, t.activity, t.translations_json, ms.value, ms.updated_at FROM taxonomy_nodes t "
            "LEFT JOIN mastery ms ON ms.node_id=t.id AND ms.learner_pack_profile_id=$2 "
            "WHERE t.pack_version_id=$1 AND NOT EXISTS (SELECT 1 FROM taxonomy_nodes c WHERE c.parent_id=t.id)",
            prof["pack_version_id"], prof["id"])
        states = [NodeState(n["id"], n["code"], pick_name(n["translations_json"], lang, m.languages[0]), n["activity"],
                            None if n["value"] is None else float(n["value"]), n["updated_at"]) for n in nodes]
        recent_rows = await conn.fetch(
            "SELECT i.node_id, i.status FROM plan_items i JOIN plans p ON p.id=i.plan_id "
            "WHERE p.learner_pack_profile_id=$1 AND p.plan_date >= $2 AND p.plan_date < $3 AND i.status IN ('completed','failed','skipped')",
            prof["id"], plan_date - timedelta(days=3), plan_date)
        recent: dict = {}
        for r in recent_rows:
            recent.setdefault(r["node_id"], set()).add(r["status"])
        drafts = build_plan(states, tmpl.minutes, m.activity_minutes, m.activities, recent, datetime.now(timezone.utc))
        if existing:
            plan_id = existing["id"]
            await conn.execute("UPDATE plan_items SET status='superseded', version=version+1 WHERE plan_id=$1 AND status='scheduled'", plan_id)
            await conn.execute("UPDATE plans SET version=version+1, template_id=$2 WHERE id=$1", plan_id, tmpl.id)
        else:
            plan_id = await conn.fetchval("INSERT INTO plans(tenant_id,learner_pack_profile_id,plan_date,template_id) "
                                          "VALUES($1,$2,$3,$4) RETURNING id", ctx.tenant_id, prof["id"], plan_date, tmpl.id)
        start = await conn.fetchval("SELECT COALESCE(max(ordinal),0) FROM plan_items WHERE plan_id=$1", plan_id)
        await conn.executemany(
            "INSERT INTO plan_items(tenant_id,plan_id,node_id,activity_type,estimate_minutes,reason,ordinal) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [(ctx.tenant_id, plan_id, d.node_id, d.activity, d.minutes, d.reason, start + i + 1) for i, d in enumerate(drafts)])
        return ok(await _plan_view(conn, plan_id))


class ItemPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    expectedVersion: StrictInt = Field(ge=1)
    note: str | None = Field(default=None, max_length=300)


@router.patch("/plan-items/{item_id}")
async def patch_item(item_id: UUID, body: ItemPatch, ctx: Ctx = Depends(get_ctx)):
    if body.status not in ("in_progress", "completed", "skipped", "failed"):
        raise err("VALIDATION_ERROR", field_errors={"status": "Must be in_progress, completed, skipped or failed."})
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT i.status, i.version FROM plan_items i JOIN plans p ON p.id=i.plan_id "
            "JOIN learner_pack_profiles lp ON lp.id=p.learner_pack_profile_id WHERE i.id=$1 AND lp.membership_id=$2 "
            "FOR UPDATE OF i", item_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        if row["version"] != body.expectedVersion:
            raise err("CONFLICT", details={"currentVersion": row["version"], "currentStatus": row["status"]})
        if body.status not in TRANSITIONS.get(row["status"], set()):
            raise err("INVALID_STATE_TRANSITION", details={"from": row["status"], "to": body.status})
        r = await conn.fetchrow("UPDATE plan_items SET status=$2, note=$3, version=version+1 WHERE id=$1 RETURNING id, status, version",
                                item_id, body.status, body.note)
    return ok({"id": r["id"], "status": r["status"], "version": r["version"]})
