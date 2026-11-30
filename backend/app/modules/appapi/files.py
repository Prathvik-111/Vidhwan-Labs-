"""Resume review for the coach app (ADR 12): port of the files routes in src/mock-server/handlers/operations.js.
The PDF goes through the API (bounded by the pack's max size), is checked (real PDF, not encrypted, malware scan),
then stored encrypted in object storage. The AI review only ever sees extracted text with identifiers removed, goes
through the gateway (daily limit, guardrails), and falls back to a deterministic checklist when AI is unavailable."""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import db
from ...core.crypto import decrypt_blob, encrypt_blob
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ...core.file_safety import extract_pdf_text, scan_file
from ...core.storage import delete_object, read_object, write_object
from ..learning import activities as legacy_act
from ..learning.common import active_profile
from . import fallbacks as fb
from .activities import _ai
from .content import pack_content
from .learner import is_app_pack

router = APIRouter(tags=["app-files"])

EXTENSIONS = {"application/pdf": (".pdf",)}


def _project(r) -> dict:
    status = r["scan_status"]
    return {"id": r["id"], "fileName": r["original_name"], "mime": r["content_type"], "sizeBytes": r["size_bytes"],
            "scanStatus": "signing" if status == "pending" else status, "createdAt": r["created_at"].isoformat(),
            "analysis": r["review_json"]}


async def _own(conn, ctx: Ctx, file_id: UUID, lock: bool = False):
    r = await conn.fetchrow(
        "SELECT f.*, p.pack_version_id, pv.app_manifest_json AS app FROM learner_files f "
        "JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id JOIN pack_versions pv ON pv.id=p.pack_version_id "
        f"WHERE f.id=$1 AND p.membership_id=$2{' FOR UPDATE OF f' if lock else ''}", file_id, ctx.membership_id)
    if not r or r["scan_status"] == "deleted":
        raise err("NOT_FOUND")
    return r


class InitIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    packId: str = Field(min_length=1, max_length=64)
    fileName: str | None = None
    mime: str | None = None
    sizeBytes: int | None = None
    checksum: str | None = None


@router.post("/files/upload-init", status_code=201)
async def app_upload_init(body: InitIn, ctx: Ctx = Depends(get_ctx)):
    if not await is_app_pack(ctx, body.packId):
        return await legacy_act.upload_init(legacy_act.UploadInitIn(**body.model_dump(exclude_none=True)), ctx=ctx)
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        app = await conn.fetchval("SELECT app_manifest_json FROM pack_versions WHERE id=$1", prof["pack_version_id"])
        settings = next((a.get("settings") or {} for a in app["activities"] if a["type"] == "file_review" and a.get("enabled", True)), None)
        if settings is None:
            raise err("PACK_DISABLED", details={"activity": "file_review"})
        accept, max_bytes = settings.get("accept", ["application/pdf"]), min(settings.get("max_bytes", 2_097_152), 5_000_000)
        errors = {}
        name = (body.fileName or "").strip()
        if not name or len(name) > 200:
            errors["fileName"] = "required"
        if body.mime not in accept or not name.lower().endswith(EXTENSIONS.get(body.mime or "", ("\0",))):
            errors["mime"] = "unsupported_type"
        if not isinstance(body.sizeBytes, int) or body.sizeBytes <= 0:
            errors["sizeBytes"] = "required"
        elif body.sizeBytes > max_bytes:
            errors["sizeBytes"] = "too_large"
        if errors:
            raise err("VALIDATION_ERROR", field_errors=errors, details={"maxBytes": max_bytes, "accept": accept})
        key = f"enc/{ctx.tenant_id}/{ctx.user_id}/{secrets.token_urlsafe(24)}"
        expires = datetime.now(timezone.utc) + timedelta(minutes=15)
        row = await conn.fetchrow(
            "INSERT INTO learner_files(tenant_id,learner_pack_profile_id,kind,original_name,content_type,size_bytes,sha256,"
            "storage_key,scan_status,upload_expires_at) VALUES($1,$2,'resume',$3,$4,$5,'pending',$6,'pending',$7) RETURNING *",
            ctx.tenant_id, prof["id"], name, body.mime, body.sizeBytes, key, expires)
    return ok({"file": _project(row), "upload": {"url": f"/files/{row['id']}/content", "method": "PUT",
                                                 "expiresAt": expires.isoformat()}}, 201)


@router.put("/files/{file_id}/content")
async def app_upload_content(file_id: UUID, request: Request, ctx: Ctx = Depends(get_ctx)):
    data = await request.body()
    async with db.tx(ctx) as conn:
        r = await _own(conn, ctx, file_id, lock=True)
        if r["scan_status"] != "pending":
            raise err("INVALID_STATE_TRANSITION", details={"scanStatus": r["scan_status"]})
        if r["upload_expires_at"] and r["upload_expires_at"] < datetime.now(timezone.utc):
            raise err("INVALID_STATE_TRANSITION", details={"reason": "upload_expired"})
        await conn.execute("UPDATE learner_files SET scan_status='processing' WHERE id=$1", file_id)
    reason = None
    if len(data) != r["size_bytes"]:
        reason = "size_mismatch"
    elif not data.startswith(b"%PDF-"):
        reason = "not_pdf"
    else:
        try:
            extract_pdf_text(data, max_chars=1000)       # parses: rejects broken and encrypted PDFs up front
        except Exception:  # noqa: BLE001 - pypdf raises many types for malformed or encrypted files
            reason = "unreadable_pdf"
    if reason is None:
        clean, why = await scan_file(data)
        reason = None if clean else why
    async with db.tx(ctx) as conn:
        if reason is None:
            write_object(r["storage_key"], encrypt_blob(data), "application/octet-stream")
            row = await conn.fetchrow("UPDATE learner_files SET scan_status='clean', sha256=$2 WHERE id=$1 RETURNING *",
                                      file_id, hashlib.sha256(data).hexdigest())
        else:
            row = await conn.fetchrow("UPDATE learner_files SET scan_status='rejected', review_status='rejected', review_json=$2 "
                                      "WHERE id=$1 RETURNING *", file_id, {"rejectReason": reason})
    out = _project(row)
    if reason:
        out["analysis"] = None
        out["rejectReason"] = reason
    return ok(out)


@router.get("/files/{file_id}")
async def app_get_file(file_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        return ok(_project(await _own(conn, ctx, file_id)))


@router.get("/files")
async def app_list_files(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT f.* FROM learner_files f JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE p.membership_id=$1 AND f.scan_status <> 'deleted' AND f.review_status <> 'deleted' "
            "AND NOT (f.scan_status = 'pending' AND f.upload_expires_at < now()) "
            "ORDER BY f.created_at DESC LIMIT 100", ctx.membership_id)
    return ok([_project(r) for r in rows])


class ReviewIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    jobDescription: str | None = Field(default=None, max_length=5000)


@router.post("/files/{file_id}/review")
async def app_review_file(file_id: UUID, body: ReviewIn | None = None, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        r = await _own(conn, ctx, file_id)
        if r["app"] is None:
            return await legacy_act.review_file(file_id, ctx)
        if r["scan_status"] != "clean":
            raise err("INVALID_STATE_TRANSITION", details={"scanStatus": r["scan_status"]})
        content = await pack_content(conn, r["pack_version_id"])
    raw = read_object(r["storage_key"])
    try:
        text = extract_pdf_text(decrypt_blob(raw) if r["storage_key"].startswith("enc/") else raw, max_chars=12_000)
    except Exception:  # noqa: BLE001 - pypdf raises many types for malformed files
        raise err("UNSUPPORTED_MEDIA", "The PDF could not be read.") from None
    jd = (body.jobDescription or "").strip()[:3000] if body else ""
    fallback = fb.resume_analysis(text, jd or None)
    out, _, _ = await _ai(ctx, r, r["app"], content, "resume_analysis", "resume_analysis",
                          {"jobDescription": jd or None,
                           "privacyNote": "Names, emails, phone numbers and IDs were removed before you saw this text. Do not "
                                          "comment on missing contact details."}, fallback, learner_text=text,
                          text_chars=10_000, text_tag="resume")
    analysis = {k: [str(x)[:300] for x in (out.get(k) or [])][:8] for k in ("missing_skills", "weak_descriptions", "formatting", "keyword_gaps")}
    # Deterministic guards on model output: contact details were removed on purpose (never "missing"), and a
    # skill or keyword that appears in the resume text is never reported as missing.
    lower = text.lower()
    contact = re.compile(r"contact|phone|e-?mail|address|linkedin", re.IGNORECASE)
    analysis = {k: [x for x in items if not contact.search(x)] for k, items in analysis.items()}
    for k in ("missing_skills", "keyword_gaps"):
        analysis[k] = [x for x in analysis[k] if x.strip().lower() not in lower]
    analysis["createdAt"] = datetime.now(timezone.utc).isoformat()
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("UPDATE learner_files SET review_status='reviewed', review_json=$2 WHERE id=$1 RETURNING *",
                                  file_id, analysis)
    return ok(_project(row))


@router.delete("/files/{file_id}", status_code=204)
async def app_delete_file(file_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        r = await _own(conn, ctx, file_id, lock=True)
        await conn.execute("UPDATE learner_files SET scan_status='deleted', review_status='deleted', review_json=NULL WHERE id=$1",
                           file_id)
    try:
        delete_object(r["storage_key"])
    except OSError:
        pass                                   # already gone; the row is what the learner sees
    return ok(None, 204)
