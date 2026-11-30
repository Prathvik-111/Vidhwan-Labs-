"""App-format pack content (ADR 12): loaded from pack_versions.app_content_encrypted, cached per immutable version.
Also the shared helpers every app activity uses: question projection (never the answer key) and
record_responses (attempts -> mastery), the port of the app's recordResponses."""
from __future__ import annotations

import logging
from collections import OrderedDict
from uuid import UUID

from cryptography.fernet import InvalidToken

from ...core.crypto import decrypt_json
from ...core.errors import err
from ..learning.service import recompute_mastery
from ..packs.service import get_manifest

log = logging.getLogger(__name__)
_CACHE: OrderedDict[UUID, dict] = OrderedDict()
_MAX = 16


async def pack_content(conn, pack_version_id: UUID) -> dict:
    hit = _CACHE.get(pack_version_id)
    if hit is not None:
        _CACHE.move_to_end(pack_version_id)
        return hit
    enc = await conn.fetchval("SELECT app_content_encrypted FROM pack_versions WHERE id=$1", pack_version_id)
    if enc is None:
        # Published before migration 013 and not re-loaded: `python scripts/load_pack.py ../packs/<id>` fixes it.
        raise err("PACK_DISABLED", "This pack's content has not been installed yet. Ask your administrator to reload the pack.")
    try:
        content = decrypt_json(enc)
    except InvalidToken:
        # DATA_ENCRYPTION_KEY changed without keeping the old key in the rotation list.
        log.error("pack_content_undecryptable", extra={"packVersionId": str(pack_version_id)})
        raise err("PACK_DISABLED", "This pack's content cannot be read. Ask your administrator to check the encryption key.") from None
    _CACHE[pack_version_id] = content
    if len(_CACHE) > _MAX:
        _CACHE.popitem(last=False)
    return content


def question_by_id(content: dict, item_id: str) -> dict:
    for q in content.get("questions") or []:
        if q["id"] == item_id:
            return q
    raise err("NOT_FOUND")


def project_question(q: dict) -> dict:
    """What the learner sees (contract: projectQuestion). Never the answer or explanation."""
    return {"itemId": q["id"], "node": q["node"], "difficulty": q.get("difficulty", 1), "stem": q["stem"],
            "stemHint": q.get("stem_hint"), "options": [{"id": o["id"], "text": o["text"]} for o in q["options"]],
            "audioRef": q.get("audio_ref")}


async def node_ids(conn, pack_version_id: UUID) -> dict[str, UUID]:
    return {r["code"]: r["id"] for r in await conn.fetch(
        "SELECT id, code FROM taxonomy_nodes WHERE pack_version_id=$1", pack_version_id)}


async def record_responses(conn, ctx, prof, rows: list[dict], source: str, *, assessment_id=None) -> None:
    """rows: [{node, score 0..1, difficulty, itemRef?}] -> attempts + mastery recompute (one batch)."""
    if not rows:
        return
    ids = await node_ids(conn, prof["pack_version_id"])
    batch = []
    for r in rows:
        nid = ids.get(r["node"])
        if nid is None:
            continue
        score = min(1.0, max(0.0, float(r["score"])))
        batch.append((ctx.tenant_id, prof["id"], source, nid, assessment_id, max(1, min(5, int(r.get("difficulty") or 1))),
                      score >= 0.5, round(score, 4), r.get("itemRef")))
    if not batch:
        return
    await conn.executemany(
        "INSERT INTO attempts(tenant_id,learner_pack_profile_id,activity_type,node_id,assessment_id,difficulty,is_correct,score,item_ref) "
        "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", batch)
    m = await get_manifest(conn, prof["pack_version_id"])
    await recompute_mastery(conn, ctx.tenant_id, prof["id"], sorted({b[3] for b in batch}, key=str), m.scoring.mastery)
