"""Module: progress. Mastery per topic, readiness indicator, weekly trend (own data, or a coach's assigned learner)."""
from uuid import UUID

from fastapi import APIRouter, Depends

from ...core import db
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code
from ..packs.service import get_manifest
from .common import active_profile, pick_name
from .mastery import readiness

router = APIRouter(tags=["progress"])


async def _profile_for(conn, ctx: Ctx, packId: str, profileId: UUID | None):
    if profileId is None:
        return await active_profile(conn, ctx, packId)
    # RLS decides visibility: owner, assigned coach (shared cohort) or platform admin. Anyone else gets 404.
    row = await conn.fetchrow("SELECT id, pack_version_id FROM learner_pack_profiles WHERE id=$1", profileId)
    if not row:
        raise err("NOT_FOUND")
    return row


@router.get("/mastery")
async def mastery(packId: Code, profileId: UUID | None = None, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await _profile_for(conn, ctx, packId, profileId)
        m = await get_manifest(conn, prof["pack_version_id"])
        lang = ctx.language if ctx.language in m.languages else m.languages[0]
        rows = await conn.fetch(
            "SELECT t.id, t.code, t.root_code, t.translations_json, ms.value, ms.confidence, ms.attempts_count, ms.updated_at "
            "FROM mastery ms JOIN taxonomy_nodes t ON t.id=ms.node_id WHERE ms.learner_pack_profile_id=$1 ORDER BY t.root_code, t.code",
            prof["id"])
    total = sum(r["attempts_count"] for r in rows)
    overall = round(sum(float(r["value"]) * r["attempts_count"] for r in rows) / total, 1) if total else None
    c = m.scoring.mastery
    return ok({"overall": overall, "nodes": [
        {"nodeId": r["id"], "code": r["code"], "rootCode": r["root_code"], "name": pick_name(r["translations_json"], lang, m.languages[0]),
         "value": float(r["value"]), "confidence": r["confidence"], "attempts": r["attempts_count"], "updatedAt": r["updated_at"]}
        for r in rows],
        "formula": {"version": c.formula_version, "halfLifeDays": c.half_life_days, "minAttemptsForConfidence": c.min_attempts,
                    "difficultyWeights": c.difficulty_weights,
                    "explanation": "Recency-weighted, difficulty-weighted accuracy. Recent and harder questions count more; "
                                   "fewer attempts than the minimum means low confidence."}})


@router.get("/progress")
async def progress(packId: Code, profileId: UUID | None = None, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await _profile_for(conn, ctx, packId, profileId)
        m = await get_manifest(conn, prof["pack_version_id"])
        dom = await conn.fetch(
            "SELECT t.root_code, sum(ms.value*ms.attempts_count)/NULLIF(sum(ms.attempts_count),0) AS v FROM mastery ms "
            "JOIN taxonomy_nodes t ON t.id=ms.node_id WHERE ms.learner_pack_profile_id=$1 GROUP BY t.root_code", prof["id"])
        cons = await conn.fetchrow(
            "SELECT count(*) FILTER (WHERE i.status='completed') AS done, count(*) AS total FROM plan_items i "
            "JOIN plans p ON p.id=i.plan_id WHERE p.learner_pack_profile_id=$1 AND p.plan_date >= current_date - 30 "
            "AND i.status <> 'superseded'", prof["id"])
        trend = await conn.fetch(
            "SELECT date_trunc('week', created_at)::date AS week, count(*) AS attempts, "
            "round(100.0*avg(is_correct::int),1) AS accuracy FROM attempts WHERE learner_pack_profile_id=$1 "
            "AND created_at >= now() - interval '8 weeks' GROUP BY 1 ORDER BY 1", prof["id"])
    scores = {r["root_code"]: float(r["v"]) for r in dom if r["v"] is not None}
    consistency = round(100.0 * cons["done"] / cons["total"], 1) if cons["total"] else None
    out = {"trend": [{"week": r["week"].isoformat(), "attempts": r["attempts"], "accuracy": float(r["accuracy"])} for r in trend]}
    out["readiness"] = readiness(m.scoring.weights, scores, consistency) if m.scoring.method == "weighted_readiness" else None
    return ok(out)
