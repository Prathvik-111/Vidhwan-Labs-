"""Lessons, speech usage and encrypted learner file uploads."""
import base64
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from ...core import db
from ...core.config import get_settings
from ...core.crypto import decrypt_json, encrypt_json
from ...core.file_safety import ALLOWED_FILE_TYPES, extract_pdf_text, scan_file
from ...core.storage import delete_object, local_storage_path, presign_download, presign_upload, read_object
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import err
from ..gateway.service import AIRequest, call, wrap_untrusted
from ..packs.service import get_manifest
from .code_content import find_code_problem
from .common import active_profile

router = APIRouter(tags=["learning-activities"])


class GenericActivityStart(BaseModel):
    model_config = ConfigDict(extra="allow")
    packId: str
    planItemId: UUID | None = None
    nodeCode: str | None = None
    problemId: str | None = None
    scenarioId: UUID | str | None = None


@router.post("/activities/code/start", status_code=201)
async def start_code_activity(body: GenericActivityStart, ctx: Ctx = Depends(get_ctx)):
    return await start_activity("code", body, ctx)


@router.post("/activities/{type}/start", status_code=201)
async def start_activity(type: str, body: GenericActivityStart, ctx: Ctx = Depends(get_ctx)):
    if type not in ("quiz", "code", "conversation", "lesson", "reflection", "speaking", "file_review"):
        raise err("NOT_FOUND")
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        m = await get_manifest(conn, prof["pack_version_id"])
        if type not in m.activities and type not in ("lesson", "reflection", "speaking", "file_review"):
            raise err("FORBIDDEN", "Activity is not enabled for this pack.")
        node_id = None
        config = {"packId": body.packId, "scenarioId": str(body.scenarioId) if body.scenarioId else None,
                  "nodeCode": body.nodeCode}
        if type == "code":
            problem = await find_code_problem(
                conn, prof["pack_version_id"], problem_code=body.problemId, node_code=body.nodeCode)
            node_id = problem["node_id"]
            config.update({
                "problemId": problem["public"]["id"],
                "nodeCode": problem["public"]["nodeCode"],
                "hintsUsed": 0,
            })
        elif body.nodeCode:
            node_id = await conn.fetchval(
                "SELECT id FROM taxonomy_nodes WHERE pack_version_id=$1 AND code=$2",
                prof["pack_version_id"], body.nodeCode)
        sid = await conn.fetchval(
            "INSERT INTO activity_sessions(tenant_id,learner_pack_profile_id,type,node_id,plan_item_id,"
            "config_snapshot,config_json,status)"
            " VALUES($1,$2,$3,$4,$5,$6,$6,'active') RETURNING id",
            ctx.tenant_id, prof["id"], type, node_id, body.planItemId,
            config)
    return ok({"id": sid, "type": type, "status": "active",
               "packId": body.packId, "nodeCode": config.get("nodeCode") or body.nodeCode,
               "limits": {}, "items": [], "startedAt": datetime.now(timezone.utc)})


@router.get("/activities/sessions/{sid}")
async def get_activity_session(sid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id,s.type,s.status,s.config_snapshot,s.config_json,s.started_at,s.closed_at,"
            "t.code AS node_code,p.pack_version_id "
            "FROM activity_sessions s "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "LEFT JOIN taxonomy_nodes t ON t.id=s.node_id "
            "WHERE s.id=$1 AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        m = await get_manifest(conn, row["pack_version_id"])
    config = row["config_snapshot"] or row["config_json"] or {}
    out = {"id": row["id"], "type": row["type"], "status": row["status"],
           "nodeCode": row["node_code"], "startedAt": row["started_at"],
           "closedAt": row["closed_at"], "config": config}
    if row["type"] == "quiz":
        out.update({"items": config.get("items", []), "answered": config.get("answered", {})})
    elif row["type"] == "code":
        async with db.tx(ctx) as conn:
            problem = await find_code_problem(
                conn, row["pack_version_id"], problem_code=config.get("problemId"))
        public = problem["public"]
        hints_used = config.get("hintsUsed", 0)
        out.update({
            "packId": config.get("packId"),
            "languages": public["languages"],
            "maxSourceBytes": public["maxSourceBytes"],
            "limits": {
                "timeSeconds": get_settings().judge0_cpu_time_limit_seconds,
                "memoryLimitKb": get_settings().judge0_memory_limit_kb,
            },
            "problem": {key: public[key] for key in (
                "id", "difficulty", "title", "statement", "examples", "constraints", "starter", "testCount")},
            "hintsUsed": hints_used,
            "maxHintLevel": public["maxHintLevel"],
            "hints": public["hints"][:hints_used],
            "solution": None,
        })
    elif row["type"] == "lesson":
        out.update({"lesson": {"minutes": 10, "title": "Lesson", "body": "Practice this topic."},
                    "checkQuestion": None})
    elif row["type"] == "conversation":
        out.update({"remainingTurns": 10, "feedback": []})
    elif row["type"] == "speaking":
        out.update({"durationSeconds": 0, "status": row["status"]})
    elif row["type"] == "reflection":
        out.update({"saved": False})
    return ok(out)


class QuizStartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str
    nodeId: UUID | None = None


class QuizAnswerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: StrictInt = Field(ge=0)


@router.post("/activities/quiz/start", status_code=201)
async def quiz_start(body: QuizStartIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        lang = ctx.language
        if body.nodeId:
            q = await conn.fetchrow(
                "SELECT id,node_id,content_json,answer_key_encrypted,difficulty FROM questions "
                "WHERE pack_version_id=(SELECT pack_version_id FROM learner_pack_profiles WHERE id=$1) "
                "AND node_id=$2 AND language=$3 AND status='published' ORDER BY random() LIMIT 1",
                prof["id"], body.nodeId, lang)
        else:
            q = await conn.fetchrow(
                "SELECT id,node_id,content_json,answer_key_encrypted,difficulty FROM questions "
                "WHERE pack_version_id=(SELECT pack_version_id FROM learner_pack_profiles WHERE id=$1) "
                "AND language=$2 AND status='published' ORDER BY random() LIMIT 1",
                prof["id"], lang)
        if not q:
            raise err("NOT_FOUND", "No published quiz question is available.")
        sid = await conn.fetchval(
            "INSERT INTO activity_sessions(tenant_id,learner_pack_profile_id,type,node_id,config_json,status)"
            " VALUES($1,$2,'quiz',$3,$4,'active') RETURNING id",
            ctx.tenant_id, prof["id"], q["node_id"],
            {"questionId": str(q["id"]), "difficulty": q["difficulty"],
             "prompt": q["content_json"]["text"], "options": q["content_json"]["options"]})
    return ok({"id": sid, "type": "quiz", "status": "active",
               "item": {"id": q["id"], "prompt": {"text": q["content_json"]["text"],
                                                 "options": q["content_json"]["options"]},
                        "type": "mcq"}})


@router.post("/activities/quiz/{sid}/answer")
async def quiz_answer(sid: UUID, body: QuizAnswerIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        ses = await conn.fetchrow(
            "SELECT s.id,s.status,s.node_id,s.config_json,p.id AS profile_id "
            "FROM activity_sessions s JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='quiz' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not ses:
            raise err("NOT_FOUND")
        if ses["status"] != "active":
            raise err("ASSESSMENT_CLOSED")
        options = ses["config_json"]["options"]
        if body.answer >= len(options):
            raise err("VALIDATION_ERROR", field_errors={"answer": "Not one of the options."})
        q = await conn.fetchrow(
            "SELECT answer_key_encrypted,difficulty FROM questions WHERE id=$1",
            UUID(ses["config_json"]["questionId"]))
        if not q:
            raise err("NOT_FOUND")
        correct = body.answer == decrypt_json(q["answer_key_encrypted"])["correct"]
        await conn.execute(
            "INSERT INTO attempts(tenant_id,learner_pack_profile_id,activity_type,node_id,difficulty,is_correct)"
            " VALUES($1,$2,'quiz',$3,$4,$5)",
            ctx.tenant_id, ses["profile_id"], ses["node_id"], q["difficulty"], correct)
        await conn.execute("UPDATE activity_sessions SET status='closed',closed_at=now(),result_json=$2 WHERE id=$1",
                           sid, {"isCorrect": correct})
    return ok({"sessionId": sid, "isCorrect": correct,
               "explanationAvailable": True})


@router.post("/activities/quiz/{sid}/complete")
async def quiz_complete(sid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id,s.status,s.result_json FROM activity_sessions s "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='quiz' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute("UPDATE activity_sessions SET status='closed',closed_at=COALESCE(closed_at,now()) WHERE id=$1", sid)
    return ok({"sessionId": sid, "done": True})


@router.post("/activities/lesson/{sid}/complete")
async def activity_lesson_complete(sid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id FROM activity_sessions s "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='lesson' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute("UPDATE activity_sessions SET status='closed',closed_at=now(),result_json='{\"done\":true}' WHERE id=$1", sid)
    return ok({"sessionId": sid, "done": True})


class SpeakingAttemptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    transcript: str | None = Field(default=None, max_length=10000)
    durationSeconds: int = Field(default=0, ge=0, le=3600)
    inputMode: str = "text"


@router.post("/activities/speaking/{sid}/attempt")
async def speaking_attempt(sid: UUID, body: SpeakingAttemptIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id,p.id AS profile_id,p.pack_version_id FROM activity_sessions s "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='speaking' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute(
            "INSERT INTO speech_usage(tenant_id,learner_pack_profile_id,node_id,duration_seconds,transcript_encrypted)"
            " VALUES($1,$2,NULL,$3,$4)",
            ctx.tenant_id, row["profile_id"], body.durationSeconds,
            None if not body.transcript else encrypt_json({"text": body.transcript}))
    return ok({"sessionId": sid, "accepted": True, "durationSeconds": body.durationSeconds})


@router.post("/activities/speaking/{sid}/complete")
async def speaking_complete(sid: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id FROM activity_sessions s JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='speaking' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute("UPDATE activity_sessions SET status='closed',closed_at=now() WHERE id=$1", sid)
    return ok({"sessionId": sid, "done": True})


class ReflectionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confidence: int = Field(ge=1, le=5)
    wentWell: str | None = Field(default=None, max_length=1000)


@router.post("/activities/reflection/{sid}/submit")
async def reflection_submit(sid: UUID, body: ReflectionIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id FROM activity_sessions s JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='reflection' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute(
            "UPDATE activity_sessions SET status='closed',closed_at=now(),result_json=$2 WHERE id=$1",
            sid, body.model_dump())
    return ok({"sessionId": sid, "saved": True})


class LessonPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    expectedVersion: int = Field(ge=1)


@router.get("/lessons")
async def lessons(packId: str, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, packId)
        rows = await conn.fetch(
            "SELECT l.id,l.node_id,l.lesson_key,l.status,l.version,l.completed_at,t.code,t.translations_json "
            "FROM lessons l JOIN taxonomy_nodes t ON t.id=l.node_id "
            "WHERE l.learner_pack_profile_id=$1 ORDER BY l.created_at,l.lesson_key", prof["id"])
    return ok([{"id": r["id"], "nodeId": r["node_id"], "nodeCode": r["code"], "lessonKey": r["lesson_key"],
                "status": r["status"], "version": r["version"], "completedAt": r["completed_at"]} for r in rows])


@router.post("/lessons/{lesson_id}/complete")
async def complete_lesson(lesson_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT l.status,l.version FROM lessons l JOIN learner_pack_profiles p ON p.id=l.learner_pack_profile_id "
            "WHERE l.id=$1 AND p.membership_id=$2 FOR UPDATE OF l", lesson_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        if row["status"] == "completed":
            raise err("INVALID_STATE_TRANSITION")
        await conn.execute("UPDATE lessons SET status='completed',completed_at=now(),version=version+1 WHERE id=$1", lesson_id)
    return ok({"id": lesson_id, "status": "completed", "version": row["version"] + 1})


class SpeechIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str
    nodeId: UUID | None = None
    durationSeconds: int = Field(ge=1, le=3600)
    transcript: str | None = Field(default=None, max_length=10000)


@router.post("/speech/usage")
async def speech_usage(body: SpeechIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        sid = await conn.fetchval(
            "INSERT INTO speech_usage(tenant_id,learner_pack_profile_id,node_id,duration_seconds,transcript_encrypted)"
            " VALUES($1,$2,$3,$4,$5) RETURNING id",
            ctx.tenant_id, prof["id"], body.nodeId, body.durationSeconds,
            None if body.transcript is None else encrypt_json({"text": body.transcript}))
    return ok({"id": sid, "durationSeconds": body.durationSeconds})


class UploadIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str
    kind: str
    originalName: str = Field(min_length=1, max_length=255)
    contentType: str = Field(min_length=1, max_length=100)
    base64Data: str = Field(min_length=1, max_length=1400000)


class ReviewOut(BaseModel):
    summary: str = Field(min_length=1, max_length=900)
    strengths: list[str] = Field(default_factory=list, max_length=10)
    improvements: list[str] = Field(default_factory=list, max_length=10)


@router.post("/learners/me/files", status_code=201)
async def upload_file(body: UploadIn, ctx: Ctx = Depends(get_ctx)):
    if body.kind not in ("resume", "portfolio", "assignment", "other"):
        raise err("VALIDATION_ERROR", field_errors={"kind": "Unsupported file kind."})
    try:
        data = base64.b64decode(body.base64Data, validate=True)
    except Exception:
        raise err("UNSUPPORTED_MEDIA", "Invalid base64 file data.")
    if not 1 <= len(data) <= 1_000_000:
        raise err("UNSUPPORTED_MEDIA", "File must be between 1 byte and 1 MB.")
    allowed = {"application/pdf", "application/msword",
               "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
               "text/plain"}
    if body.contentType not in allowed:
        raise err("UNSUPPORTED_MEDIA", "Unsupported file type.")
    digest = hashlib.sha256(data).hexdigest()
    storage_key = f"{ctx.tenant_id}/{ctx.user_id}/{digest}"
    root = Path(get_settings().upload_dir)
    root.mkdir(parents=True, exist_ok=True)
    path = root / storage_key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        fid = await conn.fetchval(
            "INSERT INTO learner_files(tenant_id,learner_pack_profile_id,kind,original_name,content_type,size_bytes,sha256,storage_key)"
            " VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
            ctx.tenant_id, prof["id"], body.kind, body.originalName, body.contentType, len(data), digest, storage_key)
    return ok({"id": fid, "kind": body.kind, "sizeBytes": len(data), "status": "pending"})


@router.post("/learners/me/files/{file_id}/review")
async def review_file(file_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT f.id,f.storage_key,f.content_type,f.kind,f.learner_pack_profile_id,p.pack_version_id "
            "FROM learner_files f JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.id=$1 AND p.membership_id=$2", file_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        m = await get_manifest(conn, row["pack_version_id"])
    try:
        data = read_object(row["storage_key"])
    except (FileNotFoundError, OSError):
        raise err("NOT_FOUND", "The uploaded object is unavailable.")
    if row["content_type"] == "application/pdf":
        try:
            text = extract_pdf_text(data)
        except Exception:
            raise err("UNSUPPORTED_MEDIA", "The PDF could not be extracted securely.")
    elif row["content_type"] == "text/plain":
        text = data.decode("utf-8", errors="replace")[:100000]
    else:
        raise err("UNSUPPORTED_MEDIA", "Review currently supports text and PDF resumes.")
    result = await call(ctx, AIRequest(
        feature="resume_review", pack_version_id=row["pack_version_id"],
        system=("Review the learner's resume for an entry-level job search. Base every point on the resume text only; "
                "do not invent experience. Give at most 5 strengths and 5 concrete improvements. "
                'JSON shape: {"summary": string, "strengths": [string], "improvements": [string]}'),
        # Names/emails/phones/ids are stripped before the resume leaves the server (spec: minimum data to provider).
        prompt=wrap_untrusted(text, 10_000, m.safety_profile, tag="resume"),
        schema=ReviewOut, fallback={"summary": "Review unavailable.", "strengths": [], "improvements": []},
        tier="strong", max_output_tokens=700, cache_parts=None,
        safety_profile=m.safety_profile, untrusted_text=text))
    async with db.tx(ctx) as conn:
        await conn.execute("UPDATE learner_files SET review_status='reviewed',review_json=$2 WHERE id=$1",
                           file_id, result.data)
    return ok(result.data)


@router.get("/files")
async def list_files(ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        rows = await conn.fetch(
            "SELECT f.id,f.original_name,f.content_type,f.scan_status,f.review_status,f.review_json,"
            "f.created_at FROM learner_files f "
            "JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE p.membership_id=$1 AND f.review_status<> 'deleted' "
            "ORDER BY f.created_at DESC LIMIT 100",
            ctx.membership_id)
    return ok([{"id": r["id"], "fileName": r["original_name"], "mime": r["content_type"],
                "scanStatus": r["scan_status"], "createdAt": r["created_at"],
                "analysis": r["review_json"]} for r in rows])


@router.post("/files/{file_id}/review")
async def review_file_alias(file_id: UUID, body: dict, ctx: Ctx = Depends(get_ctx)):
    return await review_file(file_id, ctx)


class UploadInitIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str
    fileName: str = Field(min_length=1, max_length=255)
    mime: str = Field(min_length=1, max_length=100)
    sizeBytes: int = Field(ge=1, le=1000000)
    checksum: str | None = Field(default=None, max_length=128)


class UploadCompleteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checksum: str | None = Field(default=None, max_length=128)


@router.post("/files/upload-init", status_code=201)
async def upload_init(body: UploadInitIn, ctx: Ctx = Depends(get_ctx)):
    if body.mime not in ALLOWED_FILE_TYPES:
        raise err("UNSUPPORTED_MEDIA", "Unsupported file type.")
    if body.fileName.lower().endswith(".pdf") and body.mime != "application/pdf":
        raise err("UNSUPPORTED_MEDIA", "File name and MIME type do not match.")
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        signed_key = secrets.token_urlsafe(32)
        storage_key = f"{ctx.tenant_id}/{ctx.user_id}/{secrets.token_urlsafe(24)}"
        fid = await conn.fetchval(
            "INSERT INTO learner_files(tenant_id,learner_pack_profile_id,kind,original_name,content_type,"
            "size_bytes,sha256,storage_key,scan_status,checksum,upload_expires_at,signed_key)"
            " VALUES($1,$2,'other',$3,$4,$5,'pending',$6,'uploading',$7,$8,$9) RETURNING id",
            ctx.tenant_id, prof["id"], body.fileName, body.mime, body.sizeBytes,
            storage_key, body.checksum or "", datetime.now(timezone.utc)+timedelta(minutes=15), signed_key)
    expires_at = datetime.now(timezone.utc)+timedelta(minutes=15)
    upload = presign_upload(storage_key, body.mime)
    return ok({"file": {"id": fid, "fileName": body.fileName, "scanStatus": "uploading",
                        "createdAt": datetime.now(timezone.utc)},
               "upload": {**upload, "expiresAt": expires_at}})


@router.post("/files/{file_id}/complete")
async def upload_complete(file_id: UUID, body: UploadCompleteIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT f.id,f.scan_status,f.size_bytes,f.checksum,p.membership_id "
            "FROM learner_files f JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.id=$1 AND p.membership_id=$2",
            file_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        if row["scan_status"] not in ("pending", "uploading"):
            raise err("CONFLICT")
        await conn.execute("UPDATE learner_files SET scan_status='processing' WHERE id=$1", file_id)
    async with db.tx(ctx) as conn:
        storage_row = await conn.fetchrow(
            "SELECT f.storage_key,f.checksum FROM learner_files f "
            "JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.id=$1 AND p.membership_id=$2",
            file_id, ctx.membership_id)
        if not storage_row:
            raise err("NOT_FOUND")
        data = read_object(storage_row["storage_key"])
        clean, reason = await scan_file(data)
        if not clean:
            await conn.execute(
                "UPDATE learner_files SET scan_status='rejected',review_status='rejected' WHERE id=$1",
                file_id)
            raise err("UNSUPPORTED_MEDIA", "The uploaded file failed the security scan.")
        await conn.execute("UPDATE learner_files SET scan_status='clean' WHERE id=$1", file_id)
    return ok({"fileId": file_id, "scanStatus": "clean"})


@router.delete("/files/{file_id}", status_code=204)
async def delete_file(file_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT f.id,f.storage_key FROM learner_files f "
            "JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.id=$1 AND p.membership_id=$2",
            file_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        await conn.execute("UPDATE learner_files SET review_status='deleted',scan_status='deleted' WHERE id=$1", file_id)
    delete_object(row["storage_key"])
    return ok(None, 204)


class ResumeReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fileId: UUID
    jobDescription: str | None = Field(default=None, max_length=5000)


@router.post("/resume-reviews")
async def resume_review(body: ResumeReviewIn, ctx: Ctx = Depends(get_ctx)):
    return await review_file(body.fileId, ctx)


@router.put("/private/uploads/{signed_key}", include_in_schema=False)
async def private_upload(signed_key: str, request: Request, ctx: Ctx = Depends(get_ctx)):
    data = await request.body()
    if not 1 <= len(data) <= 1_000_000:
        raise err("UNSUPPORTED_MEDIA", "Upload size is outside the allowed range.")
    digest = hashlib.sha256(data).hexdigest()
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT f.id,f.storage_key,f.original_name,f.size_bytes,f.checksum,f.upload_expires_at "
            "FROM learner_files f JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.signed_key=$1 AND p.membership_id=$2",
            signed_key, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
        if row["upload_expires_at"] and row["upload_expires_at"] < datetime.now(timezone.utc):
            raise err("CONFLICT", "Upload signing link expired.")
        if row["size_bytes"] != len(data):
            raise err("UNSUPPORTED_MEDIA", "Uploaded size does not match the signed size.")
        if row["checksum"] and row["checksum"] != digest:
            raise err("UNSUPPORTED_MEDIA", "Uploaded checksum does not match.")
        clean, reason = await scan_file(data)
        if not clean:
            await conn.execute("UPDATE learner_files SET scan_status='rejected',review_status='rejected' WHERE id=$1",
                               row["id"])
            raise err("UNSUPPORTED_MEDIA", "The uploaded file failed the security scan.")
        path = local_storage_path(row["storage_key"])
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        await conn.execute(
            "UPDATE learner_files SET sha256=$2,scan_status='processing' WHERE id=$1",
            row["id"], digest)
        await conn.execute(
            "UPDATE learner_files SET scan_status='clean' WHERE id=$1",
            row["id"])
    return ok({"fileId": row["id"], "scanStatus": "clean"})


@router.get("/files/private/{storage_key:path}", include_in_schema=False)
async def private_download(storage_key: str, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT f.original_name,f.content_type,f.scan_status "
            "FROM learner_files f JOIN learner_pack_profiles p ON p.id=f.learner_pack_profile_id "
            "WHERE f.storage_key=$1 AND p.membership_id=$2",
            storage_key, ctx.membership_id)
    if not row:
        raise err("NOT_FOUND")
    if row["scan_status"] != "clean":
        raise err("FORBIDDEN", "This file is not available for download.")
    from fastapi.responses import Response
    data = read_object(storage_key)
    return Response(content=data, media_type=row["content_type"],
                    headers={"Content-Disposition": f'attachment; filename="{row["original_name"]}"'})
