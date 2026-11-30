"""Pack runtime: publish (atomic, immutable), manifest cache, profile-field validation."""
import uuid
from datetime import datetime, timezone
from uuid import UUID

import asyncpg

from ...core import audit
from ...core.crypto import encrypt_json
from ...core.errors import err
from ..learning.code_content import CodeProblem, private_problem, public_problem
from .manifest import Manifest, ProfileField, ValidatedPack

_manifest_cache: dict[UUID, Manifest] = {}   # published manifests are immutable => safe to cache forever


async def get_manifest(conn, pack_version_id: UUID) -> Manifest:
    m = _manifest_cache.get(pack_version_id)
    if m is None:
        raw = await conn.fetchval("SELECT manifest_json FROM pack_versions WHERE id=$1", pack_version_id)
        if raw is None:
            raise err("NOT_FOUND")
        m = _manifest_cache[pack_version_id] = Manifest.model_validate(raw)
    return m


async def publish(conn, vp: ValidatedPack, actor_id, code_problems: list[CodeProblem] | None = None,
                  app_manifest: dict | None = None, app_availability: list[str] | None = None,
                  app_content: dict | None = None) -> dict:
    """One transaction: version row + taxonomy + questions. All-or-nothing; version is then immutable.
    `app_manifest` is the coach app's original pack manifest (app_format.py), stored for its projection."""
    m = vp.manifest
    pv_id = uuid.uuid4()
    try:
        await conn.execute(
            "INSERT INTO pack_versions(id,pack_id,version,manifest_json,manifest_hash,status,schema_version,published_at,"
            "app_manifest_json,app_content_availability,app_content_encrypted) VALUES($1,$2,$3,$4,$5,'published',$6,$7,$8,$9,$10)",
            pv_id, m.pack_id, m.version, vp.manifest_json, vp.manifest_hash, m.schema_version, datetime.now(timezone.utc),
            app_manifest, app_availability or [], encrypt_json(app_content) if app_content is not None else None)
    except asyncpg.UniqueViolationError:
        raise err("CONFLICT", f"{m.pack_id} {m.version} is already published. Published versions are immutable; bump the version.")
    ids = {f.node.code: uuid.uuid4() for f in vp.nodes}
    await conn.executemany(
        "INSERT INTO taxonomy_nodes(id,pack_version_id,parent_id,code,type,depth,root_code,activity,ordinal,translations_json) "
        "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [(ids[f.node.code], pv_id, ids.get(f.parent_code), f.node.code, f.node.type, f.depth, f.root_code,
          f.node.activity, i, f.node.name) for i, f in enumerate(vp.nodes)])  # parents precede children
    await conn.executemany(
        "INSERT INTO questions(pack_version_id,node_id,type,difficulty,language,content_json,answer_key_encrypted) "
        "VALUES($1,$2,$3,$4,$5,$6,$7)",
        [(pv_id, ids[q.node], q.type, q.difficulty, q.language,
          {"text": q.prompt, "options": q.options, "explanation": q.explanation}, encrypt_json({"correct": q.answer}))
         for q in vp.questions])
    for problem in code_problems or []:
        await conn.execute(
            "INSERT INTO code_problems(pack_version_id,node_id,problem_code,public_json,private_encrypted) "
            "VALUES($1,$2,$3,$4,$5)",
            pv_id, ids[problem.node], problem.id, public_problem(problem), encrypt_json(private_problem(problem)))
    await audit.log(conn, tenant_id=None, actor_id=actor_id, action="pack.published", target_type="pack",
                    target_id=f"{m.pack_id}@{m.version}",
                    metadata={"nodes": len(vp.nodes), "questions": len(vp.questions),
                              "coding_problems": len(code_problems or [])})
    return {"packVersionId": pv_id, "packId": m.pack_id, "version": m.version, "nodes": len(vp.nodes),
            "questions": len(vp.questions), "codingProblems": len(code_problems or []), "warnings": vp.warnings}


def validate_profile_fields(defs: list[ProfileField], values: dict) -> dict[str, str]:
    """Only manifest-declared keys are accepted; unknown keys are rejected."""
    errs: dict[str, str] = {}
    by_key = {d.key: d for d in defs}
    for k in values:
        if k not in by_key:
            errs[f"fields.{k}"] = "unknown field"
    for d in defs:
        v = values.get(d.key)
        if v is None or v == "":   # a blank optional field means "not provided" (same rule as the app)
            if d.required:
                errs[f"fields.{d.key}"] = "required"
            continue
        if d.type == "text" and not (isinstance(v, str) and 0 < len(v) <= d.max_length):
            errs[f"fields.{d.key}"] = f"must be text up to {d.max_length} characters"
        elif d.type == "int" and (isinstance(v, bool) or not isinstance(v, int)):
            errs[f"fields.{d.key}"] = "must be a whole number"
        elif d.type == "bool" and not isinstance(v, bool):
            errs[f"fields.{d.key}"] = "must be true or false"
        elif d.type == "enum" and v not in d.options:
            errs[f"fields.{d.key}"] = "must be one of " + ", ".join(d.options)
    return errs


async def backfill_app_content(conn, pack_id: str, version: str, content: dict) -> bool:
    """Versions published before migration 013 have no stored content: fill it in once (the guard trigger
    allows NULL -> value only). Returns True when a row was updated."""
    return await conn.fetchval(
        "UPDATE pack_versions SET app_content_encrypted=$3 WHERE pack_id=$1 AND version=$2 "
        "AND app_content_encrypted IS NULL AND app_manifest_json IS NOT NULL RETURNING true",
        pack_id, version, encrypt_json(content)) or False
