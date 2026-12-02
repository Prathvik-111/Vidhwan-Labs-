"""Coach-app assessment contract (ADR 12), port of src/mock-server/handlers/learner.js (assessments).
Items are the pack's questions addressed by their stable id; answers are option ids; scoring is the answer key
only (never AI). Submit is atomic (row lock) and idempotent; a timed attempt past its deadline is closed and
scored with what was saved. Legacy YAML packs keep learning/assessments.py."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

from ...core import notify, db, idempotency
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code
from ..learning import assessments as legacy
from ..learning.common import active_profile, ensure_consent
from ..packs.service import get_manifest
from .content import pack_content, project_question, question_by_id, record_responses
from .learner import is_app_pack

router = APIRouter(tags=["app-assessments"])


class StartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: Code
    templateId: str = Field(min_length=1, max_length=80)
    clientTimezone: str | None = Field(default=None, max_length=64)


class AnswerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: StrictStr | StrictInt | None = None
    clientSequence: StrictInt | None = None


def _iso(v):
    return v.isoformat() if v else None


async def _app_row(conn, ctx: Ctx, aid: UUID, lock: bool = False):
    """The attempt with its profile/pack, or None when it belongs to a legacy (YAML) pack. 404 if not mine."""
    row = await conn.fetchrow(
        "SELECT a.*, p.membership_id, p.pack_version_id, pv.pack_id, pv.version AS pack_version, pv.app_manifest_json AS app "
        "FROM assessments a JOIN learner_pack_profiles p ON p.id=a.learner_pack_profile_id "
        f"JOIN pack_versions pv ON pv.id=p.pack_version_id WHERE a.id=$1{' FOR UPDATE OF a' if lock else ''}", aid)
    if not row or row["membership_id"] != ctx.membership_id:
        raise err("NOT_FOUND")
    return row if row["app"] is not None else None


async def _items(conn, aid: UUID):
    return await conn.fetch("SELECT id, item_ref, node_id, difficulty, presented_json, answer_json, client_sequence "
                            "FROM assessment_items WHERE assessment_id=$1 ORDER BY ordinal", aid)


def _report(app: dict, content: dict, items, previous: dict | None) -> dict:
    per: dict[str, dict] = {}
    for it in items:
        q = question_by_id(content, it["item_ref"])
        e = per.setdefault(q["node"], {"node": q["node"], "correct": 0, "total": 0})
        e["total"] += 1
        e["correct"] += int(it["answer_json"] == q["answer"])
    nodes = [{**e, "percent": round(e["correct"] / e["total"] * 100)} for e in per.values()]
    correct, total = sum(e["correct"] for e in nodes), sum(e["total"] for e in nodes)
    pct = round(correct / total * 100) if total else 0
    sc = app["scoring"]
    ev = lambda e: {"node": e["node"], "evidence": {"correct": e["correct"], "total": e["total"]}}
    return {"overall": {"correct": correct, "total": total, "percent": pct}, "nodes": nodes,
            "strong": [ev(e) for e in nodes if e["percent"] >= sc["strong_threshold"]],
            "weak": [ev(e) for e in nodes if e["percent"] < sc["weak_threshold"]],
            "comparison": {"previousAttemptId": previous["id"], "previousPercent": previous["percent"],
                           "change": pct - previous["percent"]} if previous else None,
            "formulaVersion": sc.get("formula_version"), "scoredBy": "answer_key"}


async def _previous(conn, a) -> dict | None:
    r = await conn.fetchrow(
        "SELECT id, score_json FROM assessments WHERE learner_pack_profile_id=$1 AND status='submitted' AND id<>$2 "
        "AND score_json ? 'overall' ORDER BY submitted_at DESC LIMIT 1", a["learner_pack_profile_id"], a["id"])
    return {"id": r["id"], "percent": r["score_json"]["overall"]["percent"]} if r else None


async def _close(conn, ctx, a, status: str, closed_by: str | None = None) -> dict:
    """Score, record responses once, and move to `status` (submitted | expired). Caller holds the row lock."""
    content = await pack_content(conn, a["pack_version_id"])
    items = await _items(conn, a["id"])
    report = _report(a["app"], content, items, await _previous(conn, a))
    if closed_by:
        report["closedBy"] = closed_by
    prof = {"id": a["learner_pack_profile_id"], "pack_version_id": a["pack_version_id"]}
    rows = []
    for it in items:
        q = question_by_id(content, it["item_ref"])
        rows.append({"node": q["node"], "score": 1 if it["answer_json"] == q["answer"] else 0,
                     "difficulty": q.get("difficulty", 1), "itemRef": q["id"]})
    await record_responses(conn, ctx, prof, rows, "assessment", assessment_id=a["id"])
    await conn.executemany("UPDATE assessment_items SET is_correct=$2 WHERE id=$1",
                           [(it["id"], it["answer_json"] == question_by_id(content, it["item_ref"])["answer"]) for it in items])
    await conn.execute("UPDATE assessments SET status=$2, submitted_at=now(), score_json=$3, updated_at=now() WHERE id=$1",
                       a["id"], status, report)
    return report


async def _expire_if_needed(conn, ctx, a):
    if a["status"] == "in_progress" and a["expires_at"] and a["expires_at"] < datetime.now(timezone.utc):
        locked = await _app_row(conn, ctx, a["id"], lock=True)
        if locked["status"] == "in_progress":
            await _close(conn, ctx, locked, "expired", "time_limit")
        return await _app_row(conn, ctx, a["id"])
    return a


async def _project(conn, a) -> dict:
    items = await _items(conn, a["id"])
    return {"id": a["id"], "packId": a["pack_id"], "packVersion": a["pack_version"], "templateId": a["template_id"],
            "status": a["status"], "startedAt": _iso(a["started_at"]), "expiresAt": _iso(a["expires_at"]),
            "submittedAt": _iso(a["submitted_at"]), "serverTime": datetime.now(timezone.utc).isoformat(),
            "items": [{**it["presented_json"], "required": True} for it in items],
            "answers": {it["item_ref"]: {"answer": it["answer_json"], "clientSequence": it["client_sequence"]}
                        for it in items if it["answer_json"] is not None},
            "lastSequence": max([it["client_sequence"] for it in items] or [0]),
            "report": a["score_json"] if a["status"] in ("submitted", "expired") else None}


@router.get("/assessments")
async def app_list_assessments(packId: Code | None = None, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT a.*, p.membership_id, p.pack_version_id, pv.pack_id, pv.version AS pack_version, pv.app_manifest_json AS app "
            "FROM assessments a JOIN learner_pack_profiles p ON p.id=a.learner_pack_profile_id "
            "JOIN pack_versions pv ON pv.id=p.pack_version_id WHERE p.membership_id=$1 AND ($2::text IS NULL OR pv.pack_id=$2) "
            "ORDER BY a.started_at DESC", ctx.membership_id, packId)
        out = []
        for a in rows:
            if a["app"] is not None:
                a = await _expire_if_needed(conn, ctx, a)
            report = a["score_json"] or {}
            out.append({"id": a["id"], "packId": a["pack_id"], "templateId": a["template_id"], "status": a["status"],
                        "startedAt": _iso(a["started_at"]), "submittedAt": _iso(a["submitted_at"]),
                        "expiresAt": _iso(a["expires_at"]),
                        "overallPercent": (report.get("overall") or {}).get("percent", report.get("overallPercent"))})
        retake_meta = None
        app = next((a["app"] for a in rows if a["app"] is not None), None)
        if app is None and packId:
            app = await conn.fetchval(
                "SELECT pv.app_manifest_json FROM learner_pack_profiles p JOIN pack_versions pv ON pv.id=p.pack_version_id "
                "WHERE p.membership_id=$1 AND pv.pack_id=$2 AND p.active ORDER BY p.created_at DESC LIMIT 1", ctx.membership_id, packId)
        retake = (app or {}).get("assessment", {}).get("retake")
        if retake:
            submitted = sorted((a for a in rows if a["status"] == "submitted"), key=lambda a: a["submitted_at"], reverse=True)
            at = submitted[0]["submitted_at"] + timedelta(days=retake["min_days_between"]) if submitted else None
            retake_meta = {"maxAttempts": retake["max_attempts"], "attemptsUsed": len(submitted),
                              "availableAt": _iso(at) if at and at > datetime.now(timezone.utc) else None}
    return ok(out, retake=retake_meta)


@router.post("/assessments", status_code=201)
async def app_start(body: StartIn, request: Request, ctx: Ctx = Depends(get_ctx), key: str = Depends(idempotency.idem_key)):
    if not await is_app_pack(ctx, body.packId):
        return await legacy.start(legacy.StartIn(packId=body.packId, templateId=body.templateId,
                                                 clientTimezone=body.clientTimezone or "UTC"), request, ctx=ctx, key=key)
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        app = await conn.fetchval("SELECT app_manifest_json FROM pack_versions WHERE id=$1", prof["pack_version_id"])
        spec = app["assessment"]
        errors = {}
        if body.templateId != spec["template_id"]:
            errors["templateId"] = "invalid"
        if not body.clientTimezone:
            errors["clientTimezone"] = "required"
        if errors:
            raise err("VALIDATION_ERROR", field_errors=errors)

        async def work():
            await ensure_consent(conn, ctx.user_id, await get_manifest(conn, prof["pack_version_id"]))
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"assessment:{prof['id']}")
            mine = await conn.fetch(
                "SELECT a.*, p.membership_id, p.pack_version_id, pv.pack_id, pv.version AS pack_version, pv.app_manifest_json AS app "
                "FROM assessments a JOIN learner_pack_profiles p ON p.id=a.learner_pack_profile_id "
                "JOIN pack_versions pv ON pv.id=p.pack_version_id WHERE a.learner_pack_profile_id=$1", prof["id"])
            mine = [await _expire_if_needed(conn, ctx, a) for a in mine]
            active = next((a for a in mine if a["status"] == "in_progress"), None)
            if active:
                raise err("CONFLICT", "An assessment is already in progress.", details={
                    "reason": "active_attempt", "location": f"/assessments/{active['id']}", "attemptId": str(active["id"])})
            submitted = sorted((a for a in mine if a["status"] == "submitted"), key=lambda a: a["submitted_at"], reverse=True)
            retake = spec["retake"]
            if len(submitted) >= retake["max_attempts"]:
                raise err("CONFLICT", "You have used all attempts for this assessment.", details={"reason": "retake_limit"})
            if submitted:
                at = submitted[0]["submitted_at"] + timedelta(days=retake["min_days_between"])
                if at > datetime.now(timezone.utc):
                    raise err("CONFLICT", "You can retake this assessment later.",
                              details={"reason": "retake_too_soon", "availableAt": at.isoformat()})
            content = await pack_content(conn, prof["pack_version_id"])
            picked = []
            for code in spec["topic_codes"]:
                pool = [q for q in content.get("questions") or [] if q["node"] == code]
                picked += pool[:spec.get("items_per_topic", 1)]
            if not picked:
                raise err("NOT_FOUND", "This pack has no assessment questions yet.")
            expires = (datetime.now(timezone.utc) + timedelta(minutes=spec["duration_minutes"])) if spec.get("timed") else None
            aid = await conn.fetchval("INSERT INTO assessments(tenant_id,learner_pack_profile_id,template_id,status,expires_at) "
                                      "VALUES($1,$2,$3,'in_progress',$4) RETURNING id", ctx.tenant_id, prof["id"], spec["template_id"], expires)
            ids = {r["code"]: r["id"] for r in await conn.fetch(
                "SELECT id, code FROM taxonomy_nodes WHERE pack_version_id=$1", prof["pack_version_id"])}
            await conn.executemany(
                "INSERT INTO assessment_items(id,tenant_id,assessment_id,item_ref,node_id,difficulty,ordinal,presented_json) "
                "VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
                [(uuid.uuid4(), ctx.tenant_id, aid, q["id"], ids[q["node"]], max(1, min(5, int(q.get("difficulty", 1)))), i + 1,
                  project_question(q)) for i, q in enumerate(picked)])
            return await _project(conn, await _app_row(conn, ctx, aid))
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=201)
    return ok(data, status)


@router.get("/assessments/{aid}")
async def app_get_assessment(aid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        a = await _app_row(conn, ctx, aid)
        if a is None:
            return ok(await legacy._view(conn, await legacy._load(conn, ctx, aid)))
        a = await _expire_if_needed(conn, ctx, a)
        return ok(await _project(conn, a))


@router.patch("/assessments/{aid}/answers/{item_id}")
async def app_save_answer(aid: UUID, item_id: str, body: AnswerIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        a = await _app_row(conn, ctx, aid, lock=True)
        if a is None:
            try:
                legacy_id = UUID(item_id)
            except ValueError:
                raise err("NOT_FOUND") from None
            if not isinstance(body.answer, int) or isinstance(body.answer, bool) or body.answer < 0 or not body.clientSequence:
                raise err("VALIDATION_ERROR", field_errors={"answer": "invalid_option"})
            return await legacy.save_answer(aid, legacy_id, legacy.AnswerIn(answer=body.answer, clientSequence=body.clientSequence), ctx=ctx)
        a = await _expire_if_needed(conn, ctx, a)
        if a["status"] != "in_progress":
            raise err("ASSESSMENT_CLOSED", details={"status": a["status"]})
        items = await _items(conn, aid)
        item = next((it for it in items if it["item_ref"] == item_id), None)
        if item is None:
            raise err("NOT_FOUND")
        errors = {}
        if body.answer is None:
            errors["answer"] = "required"
        elif not any(o["id"] == body.answer for o in item["presented_json"]["options"]):
            errors["answer"] = "invalid_option"
        if body.clientSequence is None:
            errors["clientSequence"] = "required"
        if errors:
            raise err("VALIDATION_ERROR", field_errors=errors)
        last = max([it["client_sequence"] for it in items] or [0])
        if body.clientSequence <= last:
            raise err("STALE_WRITE", details={"lastSequence": last})
        saved = await conn.fetchval("UPDATE assessment_items SET answer_json=to_jsonb($2::text), client_sequence=$3, answered_at=now() "
                                    "WHERE id=$1 RETURNING answered_at", item["id"], body.answer, body.clientSequence)
    return ok({"itemId": item_id, "clientSequence": body.clientSequence, "savedAt": saved.isoformat()})


@router.post("/assessments/{aid}/submit")
async def app_submit(aid: UUID, request: Request, ctx: Ctx = Depends(get_ctx), key: str = Depends(idempotency.idem_key)):
    async with db.tx(ctx) as conn:
        a = await _app_row(conn, ctx, aid, lock=True)
    if a is None:
        return await legacy.submit(aid, request, ctx=ctx, key=key)
    async with db.tx(ctx) as conn:
        a = await _app_row(conn, ctx, aid, lock=True)
        submitted = []

        async def work():
            row = await _expire_if_needed(conn, ctx, a)
            if row["status"] != "in_progress":
                raise err("ASSESSMENT_CLOSED", details={"status": row["status"]})
            unanswered = [it["item_ref"] for it in await _items(conn, aid) if it["answer_json"] is None]
            if unanswered:
                raise err("VALIDATION_ERROR", "Answer every question before submitting.", details={"unansweredItemIds": unanswered})
            await _close(conn, ctx, row, "submitted")
            submitted.append(True)
            return await _project(conn, await _app_row(conn, ctx, aid))
        status, data = await idempotency.run(conn, ctx, request, key, {"aid": str(aid)}, work, status=200)
    if submitted:   # not on an idempotent replay
        await notify.to_users([ctx.user_id], "results_ready", "Your assessment results are ready",
                              "See your readiness score and the topics to work on next.",
                              f"/app/assessment/{aid}", ctx.tenant_id)
    return ok(data, status)
