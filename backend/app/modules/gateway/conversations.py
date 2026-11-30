"""Interview and role-play conversations routed through the guarded AI gateway."""
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ...core import db
from ...core.crypto import decrypt_json, encrypt_json
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ..learning.common import active_profile
from ..packs.service import get_manifest
from .service import AIRequest, call, wrap_untrusted

router = APIRouter(tags=["ai-conversations"])
HISTORY_TURNS = 6      # messages of context re-sent per turn (cost grows with every turn, so keep it small)
HISTORY_CHARS = 600


class StartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str
    nodeId: UUID | None = None
    mode: str
    scenario: str | None = Field(default=None, max_length=500)


class TurnIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str | None = Field(default=None, min_length=1, max_length=4000)
    text: str | None = Field(default=None, min_length=1, max_length=4000)
    clientTurnId: UUID | None = None
    preferredLanguage: str | None = None

    @model_validator(mode="after")
    def one_text(self):
        if not self.message and not self.text:
            raise ValueError("text is required")
        return self


class TurnOut(BaseModel):
    reply: str = Field(min_length=1, max_length=900)


class CanonicalStartIn(StartIn):
    pass


@router.post("/conversations", status_code=201)
@router.post("/activities/conversation/start", status_code=201)
async def start(body: StartIn, ctx: Ctx = Depends(get_ctx)):
    if body.mode not in ("interview", "role_play"):
        raise err("VALIDATION_ERROR", field_errors={"mode": "Must be interview or role_play."})
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        m = await get_manifest(conn, prof["pack_version_id"])
        if "ai_conversation" not in m.activities:
            raise err("FORBIDDEN", "AI conversation is not enabled for this pack.")
        if body.nodeId:
            node = await conn.fetchrow("SELECT id FROM taxonomy_nodes WHERE id=$1 AND pack_version_id=$2",
                                       body.nodeId, prof["pack_version_id"])
            if not node:
                raise err("NOT_FOUND")
        cid = await conn.fetchval(
            "INSERT INTO ai_conversations(tenant_id,learner_pack_profile_id,node_id,mode) VALUES($1,$2,$3,$4) RETURNING id",
            ctx.tenant_id, prof["id"], body.nodeId, body.mode)
    return ok({"id": cid, "mode": body.mode, "status": "active"})


@router.post("/conversations/{cid}/turn")
@router.post("/activities/conversation/{cid}/turn")
async def turn(cid: UUID, body: TurnIn, ctx: Ctx = Depends(get_ctx)):
    learner_text = body.text or body.message or ""
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT c.id,c.node_id,c.mode,c.status,p.pack_version_id,p.id AS profile_id "
            "FROM ai_conversations c JOIN learner_pack_profiles p ON p.id=c.learner_pack_profile_id "
            "WHERE c.id=$1 AND p.membership_id=$2",
            cid, ctx.membership_id)
        if not row or row["status"] != "active":
            raise err("NOT_FOUND" if not row else "CONFLICT")
        recent = await conn.fetch(
            "SELECT role,content_encrypted FROM ai_conversation_messages WHERE conversation_id=$1 "
            "ORDER BY created_at DESC LIMIT $2", cid, HISTORY_TURNS)
        m = await get_manifest(conn, row["pack_version_id"])
    # Token budget: only the last few turns go to the model, each one capped. Learner turns are fenced and
    # redacted every time they are re-sent; assistant turns are our own already-validated output.
    history = []
    for msg in list(reversed(recent))[-HISTORY_TURNS:]:
        text = decrypt_json(msg["content_encrypted"])["text"]
        if msg["role"] == "learner":
            history.append("learner: " + wrap_untrusted(text, HISTORY_CHARS, m.safety_profile))
        else:
            history.append("coach: " + text[:HISTORY_CHARS])
    mode = "mock job interview" if row["mode"] == "interview" else "workplace role-play"
    system = (f"You run a {mode} for a learner. Respond to their latest message, then ask one useful question. "
              "Do not impersonate real people. Keep the reply under 120 words. "
              'JSON shape: {"reply": string}')
    prompt = ("\n".join(history) + "\n" if history else "") + \
        "learner (latest): " + wrap_untrusted(learner_text, 1500, m.safety_profile)
    result = await call(ctx, AIRequest(
        feature="interview_session", pack_version_id=row["pack_version_id"],
        system=system, prompt=prompt, schema=TurnOut,
        fallback={"reply": "I am unable to continue right now. Rephrase or try again later."},
        tier="economy", max_output_tokens=300, cache_parts=None,
        safety_profile=m.safety_profile, untrusted_text=learner_text))
    async with db.tx(ctx) as conn:
        await conn.executemany(
            "INSERT INTO ai_conversation_messages(tenant_id,conversation_id,role,content_encrypted) VALUES($1,$2,$3,$4)",
            [(ctx.tenant_id, cid, "learner", encrypt_json({"text": learner_text})),
             (ctx.tenant_id, cid, "assistant", encrypt_json({"text": result.data["reply"]}))])
    return ok({"conversationId": cid, "reply": result.data["reply"], "source": "fallback" if result.fallback else "ai"})


@router.post("/conversations/{cid}/complete")
@router.post("/activities/conversation/{cid}/close")
async def complete(cid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT c.id FROM ai_conversations c JOIN learner_pack_profiles p ON p.id=c.learner_pack_profile_id "
            "WHERE c.id=$1 AND p.membership_id=$2", cid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute("UPDATE ai_conversations SET status='completed' WHERE id=$1", cid)
    return ok({"id": cid, "status": "completed"})
