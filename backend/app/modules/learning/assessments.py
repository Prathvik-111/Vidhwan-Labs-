"""Module: assessments. Start / autosave / submit. Scoring is 100% deterministic; submit is atomic + idempotent."""
import uuid
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from ...core import db, idempotency
from ...core.crypto import decrypt_json
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Code, Timezone
from ..packs.service import get_manifest
from .common import active_profile, ensure_consent, pick_name
from .service import recompute_mastery

router = APIRouter(tags=["assessments"])


class StartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: Code
    templateId: Code
    clientTimezone: Timezone   # informational; plan dates always use the PROFILE timezone


async def _load(conn, ctx: Ctx, aid: UUID, lock: bool = False):
    row = await conn.fetchrow(
        "SELECT a.id, a.status, a.expires_at, a.score_json, a.started_at, a.template_id, a.learner_pack_profile_id, "
        "p.membership_id, p.pack_version_id FROM assessments a JOIN learner_pack_profiles p ON p.id=a.learner_pack_profile_id "
        f"WHERE a.id=$1{' FOR UPDATE OF a' if lock else ''}", aid)
    if not row or row["membership_id"] != ctx.membership_id:
        raise err("NOT_FOUND")      # same answer for "missing" and "someone else's"
    return row


def _effective(row) -> str:
    if row["status"] == "in_progress" and row["expires_at"] and row["expires_at"] < datetime.now(timezone.utc):
        return "expired"
    return row["status"]


async def _view(conn, a) -> dict:
    items = await conn.fetch("SELECT id, ordinal, presented_json, answer_json FROM assessment_items "
                             "WHERE assessment_id=$1 ORDER BY ordinal", a["id"])
    answered = sum(1 for i in items if i["answer_json"] is not None)
    return {"id": a["id"], "status": _effective(a), "startedAt": a["started_at"], "expiresAt": a["expires_at"],
            "items": [{"id": i["id"], "ordinal": i["ordinal"], "type": i["presented_json"]["type"],
                       "prompt": {"text": i["presented_json"]["text"], "options": i["presented_json"]["options"]},
                       "answer": i["answer_json"]} for i in items],
            "progress": {"answered": answered, "total": len(items)},
            "result": a["score_json"]}


@router.post("/assessments", status_code=201)
async def start(body: StartIn, request: Request, ctx: Ctx = Depends(get_ctx), key: str = Depends(idempotency.idem_key)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        m = await get_manifest(conn, prof["pack_version_id"])
        tmpl = m.assessment_templates.get(body.templateId)
        if not tmpl:
            raise err("VALIDATION_ERROR", field_errors={"templateId": "Unknown assessment template."})

        async def work():
            await ensure_consent(conn, ctx.user_id, m)
            pid = prof["id"]
            await conn.execute("UPDATE assessments SET status='expired' WHERE learner_pack_profile_id=$1 AND template_id=$2 "
                               "AND status='in_progress' AND expires_at < now()", pid, body.templateId)
            existing = await conn.fetchval("SELECT id FROM assessments WHERE learner_pack_profile_id=$1 AND template_id=$2 "
                                           "AND status='in_progress'", pid, body.templateId)
            if existing:
                raise err("CONFLICT", "An assessment is already in progress.",
                          details={"location": f"/api/v1/assessments/{existing}"})
            lang = ctx.language if ctx.language in m.languages else m.languages[0]
            qs = await conn.fetch(  # round-robin across topics so every node gets coverage
                "SELECT id,node_id,difficulty,content_json FROM (SELECT q.id,q.node_id,q.difficulty,q.content_json, "
                "row_number() OVER (PARTITION BY q.node_id ORDER BY random()) rn FROM questions q "
                "WHERE q.pack_version_id=$1 AND q.language=$2 AND q.status='published') x ORDER BY rn, random() LIMIT $3",
                prof["pack_version_id"], lang, tmpl.questions)
            if not qs:
                raise err("NOT_FOUND", "This pack has no questions in your language yet.")
            expires = datetime.now(timezone.utc) + timedelta(minutes=tmpl.timed_minutes) if tmpl.timed_minutes else None
            aid = await conn.fetchval("INSERT INTO assessments(tenant_id,learner_pack_profile_id,template_id,expires_at) "
                                      "VALUES($1,$2,$3,$4) RETURNING id", ctx.tenant_id, pid, body.templateId, expires)
            await conn.executemany(
                "INSERT INTO assessment_items(id,tenant_id,assessment_id,question_id,node_id,difficulty,ordinal,presented_json) "
                "VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
                [(uuid.uuid4(), ctx.tenant_id, aid, q["id"], q["node_id"], q["difficulty"], i + 1,
                  {"type": "mcq", "text": q["content_json"]["text"], "options": q["content_json"]["options"]})  # NO answer key
                 for i, q in enumerate(qs)])
            return await _view(conn, await _load(conn, ctx, aid))
        status, data = await idempotency.run(conn, ctx, request, key, body.model_dump(), work, status=201)
    return ok(data, status)


@router.get("/assessments/{aid}")
async def get_assessment(aid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        return ok(await _view(conn, await _load(conn, ctx, aid)))


class AnswerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: StrictInt = Field(ge=0)       # index of the chosen option
    clientSequence: StrictInt = Field(ge=1)


@router.patch("/assessments/{aid}/answers/{item_id}")
async def save_answer(aid: UUID, item_id: UUID, body: AnswerIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        a = await _load(conn, ctx, aid)
        if _effective(a) != "in_progress":
            raise err("ASSESSMENT_CLOSED")
        item = await conn.fetchrow("SELECT presented_json, client_sequence FROM assessment_items "
                                   "WHERE id=$1 AND assessment_id=$2", item_id, aid)
        if not item:
            raise err("NOT_FOUND")
        if body.answer >= len(item["presented_json"]["options"]):
            raise err("VALIDATION_ERROR", field_errors={"answer": "Not one of the options."})
        updated = await conn.fetchval(  # the WHERE makes concurrent/stale writes lose, atomically
            "UPDATE assessment_items SET answer_json=$3, client_sequence=$4, answered_at=now() "
            "WHERE id=$1 AND assessment_id=$2 AND client_sequence < $4 RETURNING id", item_id, aid, body.answer, body.clientSequence)
        if not updated:
            raise err("STALE_WRITE")
    return ok({"itemId": item_id, "saved": True, "clientSequence": body.clientSequence})


@router.post("/assessments/{aid}/submit")
async def submit(aid: UUID, request: Request, ctx: Ctx = Depends(get_ctx), key: str = Depends(idempotency.idem_key)):
    async with db.tx(ctx) as conn:
        a = await _load(conn, ctx, aid, lock=True)   # row lock: two tabs cannot score twice

        async def work():
            if a["status"] == "submitted":
                return a["score_json"]               # a retry with a NEW key still gets the original report
            if _effective(a) != "in_progress":
                raise err("ASSESSMENT_CLOSED")
            items = await conn.fetch(
                "SELECT i.id, i.node_id, i.question_id, i.difficulty, i.answer_json, q.answer_key_encrypted "
                "FROM assessment_items i JOIN questions q ON q.id=i.question_id WHERE i.assessment_id=$1 ORDER BY i.ordinal", aid)
            missing = [i["id"] for i in items if i["answer_json"] is None]
            if missing:
                raise err("VALIDATION_ERROR", "Answer every question before submitting.",
                          details={"unansweredItemIds": missing})
            m = await get_manifest(conn, a["pack_version_id"])
            graded = [(i, i["answer_json"] == decrypt_json(i["answer_key_encrypted"])["correct"]) for i in items]
            await conn.executemany("UPDATE assessment_items SET is_correct=$2 WHERE id=$1", [(i["id"], c) for i, c in graded])
            await conn.executemany(  # unique index (assessment_id, question_id) makes double-scoring impossible
                "INSERT INTO attempts(tenant_id,learner_pack_profile_id,activity_type,node_id,question_id,assessment_id,difficulty,is_correct) "
                "VALUES($1,$2,'quiz',$3,$4,$5,$6,$7)",
                [(ctx.tenant_id, a["learner_pack_profile_id"], i["node_id"], i["question_id"], aid, i["difficulty"], c) for i, c in graded])
            node_ids = sorted({i["node_id"] for i, _ in graded}, key=str)
            mastery = await recompute_mastery(conn, ctx.tenant_id, a["learner_pack_profile_id"], node_ids, m.scoring.mastery)

            tally: dict = {}
            for i, c in graded:
                t = tally.setdefault(i["node_id"], [0, 0]); t[0] += c; t[1] += 1
            nodes = await conn.fetch("SELECT id, code, translations_json FROM taxonomy_nodes WHERE id = ANY($1)", node_ids)
            lang = ctx.language if ctx.language in m.languages else m.languages[0]
            rows = []
            for n in nodes:
                c, t = tally[n["id"]]
                pct = round(100.0 * c / t, 1)
                val, conf, cnt = mastery[n["id"]]
                rows.append({"nodeId": n["id"], "code": n["code"], "name": pick_name(n["translations_json"], lang, m.languages[0]),
                             "correct": c, "total": t, "percent": pct, "mastery": val, "confidence": conf,
                             "evidence": f"{c}/{t} correct"})
            b = m.scoring.bands
            correct_total = sum(1 for _, c in graded if c)
            report = {"assessmentId": aid, "total": len(graded), "correct": correct_total,
                      "overallPercent": round(100.0 * correct_total / len(graded), 1),
                      "nodes": sorted(rows, key=lambda r: r["code"]),
                      "strong": [r for r in rows if r["percent"] >= b.strong],
                      "weak": [r for r in rows if r["percent"] < b.weak],
                      "explanation": "Each label comes from the answers in this assessment (see 'evidence'). Topics with few "
                                     "questions have low confidence. These are indicators, not guarantees."}
            await conn.execute("UPDATE assessments SET status='submitted', submitted_at=now(), score_json=$2 WHERE id=$1",
                               aid, report)
            return report
        status, data = await idempotency.run(conn, ctx, request, key, {"aid": str(aid)}, work, status=200)
    return ok(data, status)
