"""DB-side learning helpers: attempts -> mastery recompute (batched, single upsert)."""
from collections import defaultdict
from datetime import datetime, timezone

from ..packs.manifest import MasteryCfg
from .mastery import AttemptRow, compute_mastery, dec


async def recompute_mastery(conn, tenant_id, profile_id, node_ids: list, cfg: MasteryCfg) -> dict:
    now = datetime.now(timezone.utc)
    rows = await conn.fetch(
        "SELECT node_id, difficulty, is_correct, score, created_at FROM attempts "
        "WHERE learner_pack_profile_id=$1 AND node_id = ANY($2) ORDER BY created_at DESC", profile_id, node_ids)
    by_node: dict = defaultdict(list)
    for r in rows:
        if len(by_node[r["node_id"]]) < 200:        # bounded window keeps this fast for heavy users
            by_node[r["node_id"]].append(AttemptRow(r["difficulty"], r["is_correct"], r["created_at"], r["score"]))
    out, batch = {}, []
    for nid in node_ids:
        value, conf = compute_mastery(by_node[nid], cfg, now)
        out[nid] = (value, conf, len(by_node[nid]))
        batch.append((tenant_id, profile_id, nid, dec(value), conf, len(by_node[nid]), cfg.formula_version))
    await conn.executemany(
        "INSERT INTO mastery(tenant_id,learner_pack_profile_id,node_id,value,confidence,attempts_count,formula_version) "
        "VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (learner_pack_profile_id,node_id) DO UPDATE SET "
        "value=EXCLUDED.value, confidence=EXCLUDED.confidence, attempts_count=EXCLUDED.attempts_count, "
        "formula_version=EXCLUDED.formula_version, updated_at=now()", batch)
    return out
