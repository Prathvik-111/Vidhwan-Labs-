"""Code submissions through a Judge0-compatible sandbox."""
from __future__ import annotations

import asyncio
from typing import Literal
from uuid import UUID
from urllib.parse import quote
from weakref import WeakKeyDictionary

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from ...core import db, idempotency
from ...core.config import get_settings
from ...core.crypto import decrypt_json, encrypt_json
from ...core.deps import Ctx, get_ctx
from ...core.envelope import ok
from ...core.errors import AppError, err
from .code_content import find_code_problem, normalize_output
from . import local_runner
from .common import active_profile

router = APIRouter(tags=["code"])
_judge0_semaphores = WeakKeyDictionary()


def judge0_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    semaphore = _judge0_semaphores.get(loop)
    if semaphore is None:
        semaphore = asyncio.Semaphore(get_settings().judge0_parallel_tests)
        _judge0_semaphores[loop] = semaphore
    return semaphore


class RunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str = Field(min_length=1, max_length=100)
    nodeId: UUID
    languageId: StrictInt = Field(ge=1, le=1000)
    sourceCode: str = Field(min_length=1, max_length=40000)
    stdin: str = Field(default="", max_length=10000)
    expectedOutput: str | None = Field(default=None, max_length=10000)
    cpuTimeLimit: float = Field(default=2.0, gt=0, le=10)
    memoryLimitKb: StrictInt = Field(default=128000, ge=8000, le=512000)


class CodeRunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: str = Field(min_length=1, max_length=20000)
    language: Literal["python", "java", "cpp"]


def normalize_submission(payload: dict, expected_output: str | None) -> tuple[str, dict]:
    status_info = payload.get("status") or {}
    judge_status = str(status_info.get("description") or status_info.get("name") or "").lower()
    stdout = payload.get("stdout")
    stderr = payload.get("stderr")
    compile_output = payload.get("compile_output")
    result = {
        "status": status_info,
        "stdout": stdout,
        "stderr": stderr,
        "compileOutput": compile_output,
        "time": payload.get("time"),
        "memory": payload.get("memory"),
    }
    if "compile" in judge_status or "compilation" in judge_status:
        status = "compile_error"
    elif "time limit" in judge_status:
        status = "timed_out"
    elif "runtime" in judge_status or stderr:
        status = "runtime_error"
    elif "wrong answer" in judge_status:
        status = "wrong_answer"
    elif "accepted" in judge_status or judge_status == "success":
        status = "accepted" if expected_output is None or normalize_output(stdout) == normalize_output(expected_output) else "wrong_answer"
    else:
        status = "sandbox_error"
    return status, result


async def call_judge0(body: RunIn, *, wait: bool = True) -> dict:
    s = get_settings()
    if not s.judge0_base_url:
        raise err("SANDBOX_UNAVAILABLE")
    url = s.judge0_base_url.rstrip("/") + "/submissions"
    headers = {"X-RapidAPI-Key": s.judge0_api_key} if s.judge0_api_key else {}
    data = {
        "language_id": body.languageId,
        "source_code": body.sourceCode,
        "stdin": body.stdin,
        "cpu_time_limit": body.cpuTimeLimit,
        "memory_limit": body.memoryLimitKb,
    }
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            r = await client.post(url, params={"base64_encoded": "false", "wait": str(wait).lower()},
                                  json=data, headers=headers)
            r.raise_for_status()
            try:
                payload = r.json()
            except ValueError as exc:
                raise err("SANDBOX_UNAVAILABLE") from exc
            if not isinstance(payload, dict):
                raise err("SANDBOX_UNAVAILABLE", "The code runner returned an invalid response.")
            return payload
    except (httpx.TimeoutException, httpx.HTTPError):
        raise err("SANDBOX_UNAVAILABLE")


async def poll_judge0(token: str) -> dict:
    s = get_settings()
    if not s.judge0_base_url:
        raise err("SANDBOX_UNAVAILABLE")
    url = s.judge0_base_url.rstrip("/") + f"/submissions/{quote(token, safe='')}"
    headers = {"X-RapidAPI-Key": s.judge0_api_key} if s.judge0_api_key else {}
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(url, params={"base64_encoded": "false"}, headers=headers)
            response.raise_for_status()
            try:
                payload = response.json()
            except ValueError as exc:
                raise err("SANDBOX_UNAVAILABLE") from exc
            if not isinstance(payload, dict):
                raise err("SANDBOX_UNAVAILABLE", "The code runner returned an invalid response.")
            return payload
    except (httpx.TimeoutException, httpx.HTTPError):
        raise err("SANDBOX_UNAVAILABLE")


def judge0_pending(payload: dict) -> bool:
    status = payload.get("status") or {}
    if not isinstance(status, dict):
        return True
    description = str(status.get("description") or status.get("name") or "").lower()
    return description in {"in queue", "queued", "processing", "running", ""}


def configured_language_id(language: str) -> int:
    value = get_settings().judge0_language_ids.get(language)
    if value is None or not 1 <= value <= 1000:
        raise err("SANDBOX_UNAVAILABLE", f"No Judge0 language ID is configured for {language}.")
    return value


def evaluate_cases(payloads: list[dict], cases: list[dict], kind: str,
                   labels: list[str]) -> tuple[str, str, dict]:
    if not cases or len(payloads) != len(cases):
        raise err("SANDBOX_UNAVAILABLE", "The code runner returned an incomplete test result.")
    case_results = [
        normalize_submission(result, case["expectedOutput"])
        for result, case in zip(payloads, cases)
    ]
    passed_count = sum(status == "accepted" for status, _ in case_results)
    failures = [status for status, _ in case_results if status != "accepted"]
    result_status = "accepted" if not failures else next(
        (status for status in ("compile_error", "runtime_error", "timed_out", "sandbox_error", "wrong_answer")
         if status in failures),
        "wrong_answer")
    job_status = "passed" if result_status == "accepted" else (
        "timed_out" if result_status == "timed_out" else "failed")
    result_data = {
        "status": result_status,
        "passedCount": passed_count,
        "totalCount": len(case_results),
        "timeTakenMs": sum(int(float(item.get("time") or 0) * 1000) for item in payloads),
    }
    if kind == "run":
        result_data["sampleResults"] = [
            {
                "input": label,
                "expected": case["expectedOutput"],
                "actual": str(payload.get("stdout") or "")[:4000],
                "passed": status == "accepted",
            }
            for label, case, payload, (status, _) in zip(labels, cases, payloads, case_results)
        ]
        diagnostic = next(
            (payload.get("compile_output") or payload.get("stderr") for payload in payloads
             if payload.get("compile_output") or payload.get("stderr")),
            None)
        if diagnostic:
            result_data["diagnostic"] = str(diagnostic)[:2000]
    return result_status, job_status, result_data


def use_local_runner() -> bool:
    """The built-in runner is used only when Judge0 is not configured and it was switched on explicitly."""
    s = get_settings()
    return not s.judge0_base_url and s.local_code_runner and local_runner.available()


async def dispatch_cases(payload: dict, node_id: UUID) -> list[str]:
    if use_local_runner():
        if not local_runner.supports(payload["language"]):
            raise err("SANDBOX_UNAVAILABLE", f"{payload['language']} is not installed on this server.")
        return local_runner.dispatch(payload["language"], payload["source"] + "\n" + payload["harness"], payload["cases"],
                                     payload["limits"]["timeSeconds"], payload["limits"]["memoryLimitKb"])
    semaphore = judge0_semaphore()

    async def dispatch(case: dict) -> str:
        async with semaphore:
            response = await call_judge0(RunIn(
                packId="code-activity",
                nodeId=node_id,
                languageId=configured_language_id(payload["language"]),
                sourceCode=payload["source"] + "\n" + payload["harness"],
                stdin=case["stdin"],
                cpuTimeLimit=payload["limits"]["timeSeconds"],
                memoryLimitKb=payload["limits"]["memoryLimitKb"],
            ), wait=False)
        if not isinstance(response, dict):
            raise err("SANDBOX_UNAVAILABLE", "The code runner returned an invalid response.")
        token = response.get("token")
        if not isinstance(token, str) or not token:
            raise err("SANDBOX_UNAVAILABLE", "The code runner did not return a job token.")
        return token

    return await asyncio.gather(*(dispatch(case) for case in payload["cases"]))


async def poll_cases(tokens: list[str]) -> list[dict]:
    if tokens and all(t.startswith("local:") for t in tokens):
        return [local_runner.poll(t) for t in tokens]
    semaphore = judge0_semaphore()

    async def poll(token: str) -> dict:
        async with semaphore:
            return await poll_judge0(token)

    return await asyncio.gather(*(poll(token) for token in tokens))


@router.post("/code/submissions", status_code=201)
async def run_code(body: RunIn, request: Request, ctx: Ctx = Depends(get_ctx),
                   key: str = Depends(idempotency.idem_key)):
    if len(body.sourceCode.encode("utf-8")) > 20000:
        raise err("VALIDATION_ERROR", field_errors={"sourceCode": "Must be at most 20000 bytes."})
    async with db.tx(ctx) as conn:
        prof = await active_profile(conn, ctx, body.packId)
        node = await conn.fetchrow(
            "SELECT id FROM taxonomy_nodes WHERE id=$1 AND pack_version_id=$2",
            body.nodeId, prof["pack_version_id"])
        if not node:
            raise err("NOT_FOUND")

        async def work():
            payload = await call_judge0(body)
            status, result = normalize_submission(payload, body.expectedOutput)
            source = encrypt_json({"source": body.sourceCode, "stdin": body.stdin})
            sid = await conn.fetchval(
                "INSERT INTO code_submissions(tenant_id,learner_pack_profile_id,node_id,judge0_token,"
                "language_id,source_encrypted,stdin,expected_output,status,result_json,time_taken_ms)"
                " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
                ctx.tenant_id, prof["id"], body.nodeId, payload.get("token"),
                body.languageId, source, body.stdin, body.expectedOutput, status, result,
                int(float(payload.get("time") or 0) * 1000))
            is_correct = status == "accepted"
            await conn.execute(
                "INSERT INTO attempts(tenant_id,learner_pack_profile_id,activity_type,node_id,difficulty,is_correct,time_taken_ms)"
                " VALUES($1,$2,'code',$3,3,$4,$5)",
                ctx.tenant_id, prof["id"], body.nodeId, is_correct,
                int(float(payload.get("time") or 0) * 1000))
            return {"id": sid, "status": status, "result": result}

        _, data = await idempotency.run(
            conn, ctx, request, key,
            body.model_dump(mode="json"),
            work,
            status=201)
    return ok(data, 201)


@router.get("/code/submissions/{submission_id}")
async def get_submission(submission_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT c.id, c.status, c.result_json, c.time_taken_ms, c.created_at "
            "FROM code_submissions c "
            "JOIN learner_pack_profiles p ON p.id=c.learner_pack_profile_id "
            "WHERE c.id=$1 AND p.membership_id=$2",
            submission_id, ctx.membership_id)
        if not row:
            raise err("NOT_FOUND")
    return ok({
        "id": row["id"],
        "status": row["status"],
        "result": row["result_json"],
        "timeTakenMs": row["time_taken_ms"],
        "createdAt": row["created_at"],
    })


@router.post("/activities/code/{sid}/run", status_code=202)
@router.post("/activities/code/{sid}/submit", status_code=202)
async def code_run_or_submit(sid: UUID, body: CodeRunIn, request: Request,
                             ctx: Ctx = Depends(get_ctx),
                             key: str = Depends(idempotency.idem_key)):
    if len(body.source.encode("utf-8")) > 20000:
        raise err("VALIDATION_ERROR", field_errors={"source": "Must be at most 20000 bytes."})
    async with db.tx(ctx) as conn:
        ses = await conn.fetchrow(
            "SELECT s.id,s.status,s.node_id,s.config_snapshot,s.config_json,p.pack_version_id,p.id AS profile_id "
            "FROM activity_sessions s JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='code' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not ses:
            raise err("NOT_FOUND")
        if ses["status"] not in ("created", "active"):
            raise err("ASSESSMENT_CLOSED")
        config = ses["config_snapshot"] or ses["config_json"] or {}
        problem = await find_code_problem(
            conn, ses["pack_version_id"], problem_code=config.get("problemId"), include_private=True)
        public = problem["public"]
        private = problem["private"]
        if body.language not in public["languages"]:
            raise err("VALIDATION_ERROR", field_errors={"language": "Choose a language enabled for this problem."})
        kind = request.url.path.rsplit("/", 1)[-1]
        selected = private["examples"] if kind == "run" else private["testCases"]
        cases = [item[body.language] for item in selected]
        labels = [item["input"] for item in public["examples"]] if kind == "run" else []

        async def create_job():
            submission_id = await conn.fetchval(
                "INSERT INTO code_submissions(tenant_id,learner_pack_profile_id,node_id,language_id,"
                "source_encrypted,status,result_json) VALUES($1,$2,$3,$4,$5,'queued',$6) RETURNING id",
                ctx.tenant_id, ses["profile_id"], problem["node_id"], configured_language_id(body.language),
                encrypt_json({"source": body.source}), {"status": "queued"})
            payload = {
                "source": body.source,
                "harness": private["harnesses"][body.language],
                "language": body.language,
                "cases": cases,
                "labels": labels,
                "limits": {
                    "timeSeconds": get_settings().judge0_cpu_time_limit_seconds,
                    "memoryLimitKb": get_settings().judge0_memory_limit_kb,
                },
                "submissionId": str(submission_id),
                "difficulty": public["difficulty"],
                "nodeId": str(problem["node_id"]),
            }
            job_id = await conn.fetchval(
                "INSERT INTO code_jobs(tenant_id,session_id,kind,status,result_json,private_payload_encrypted,submission_id)"
                " VALUES($1,$2,$3,'queued',$4,$5,$6) RETURNING id",
                ctx.tenant_id, sid, kind, {"status": "queued"}, encrypt_json(payload), submission_id)
            return {"job": {
                "id": job_id,
                "kind": kind,
                "status": "queued",
                "result": None,
                "limits": payload["limits"],
            }}

        _, data = await idempotency.run(
            conn, ctx, request, key,
            {"sid": str(sid), "source": body.source, "language": body.language},
            create_job, status=202)

    job_id = UUID(str(data["job"]["id"]))
    async with db.tx(ctx) as conn:
        claimed = await conn.fetchrow(
            "UPDATE code_jobs SET status='running',updated_at=now() "
            "WHERE id=$1 AND status='queued' RETURNING private_payload_encrypted",
            job_id)
    if claimed:
        payload = decrypt_json(claimed["private_payload_encrypted"])
        try:
            tokens = await dispatch_cases(payload, ses["node_id"])
        except AppError:
            async with db.tx(ctx) as conn:
                await conn.execute(
                    "UPDATE code_jobs SET status='unavailable',result_json=$2,updated_at=now() WHERE id=$1",
                    job_id, {"status": "unavailable"})
                await conn.execute(
                    "UPDATE code_submissions SET status='sandbox_error',result_json=$2 WHERE id=$1",
                    UUID(payload["submissionId"]), {"status": "unavailable"})
            data["job"]["status"] = "unavailable"
        else:
            payload["tokens"] = tokens
            async with db.tx(ctx) as conn:
                await conn.execute(
                    "UPDATE code_jobs SET private_payload_encrypted=$2,updated_at=now() WHERE id=$1",
                    job_id, encrypt_json(payload))
                if tokens:
                    await conn.execute(
                        "UPDATE code_submissions SET judge0_token=$2 WHERE id=$1",
                        UUID(payload["submissionId"]), tokens[0])
            data["job"]["status"] = "running"
    else:
        async with db.tx(ctx) as conn:
            status = await conn.fetchval("SELECT status FROM code_jobs WHERE id=$1", job_id)
        data["job"]["status"] = status or "unavailable"
    return ok(data, 202)


class HintIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    level: StrictInt = Field(ge=1, le=4)
    confirmSolution: bool = False


@router.post("/activities/code/{sid}/hint")
async def code_hint(sid: UUID, body: HintIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        ses = await conn.fetchrow(
            "SELECT s.id,s.status,s.config_snapshot,s.config_json,p.pack_version_id "
            "FROM activity_sessions s JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='code' AND p.membership_id=$2",
            sid, ctx.membership_id)
        if not ses:
            raise err("NOT_FOUND")
        config = ses["config_snapshot"] or ses["config_json"] or {}
        problem = await find_code_problem(
            conn, ses["pack_version_id"], problem_code=config.get("problemId"), include_private=True)
        public = problem["public"]
        private = problem["private"]
        used = config.get("hintsUsed", 0)
        if body.level == used + 1 and body.level <= public["maxHintLevel"]:
            config["hintsUsed"] = body.level
            await conn.execute(
                "UPDATE activity_sessions SET config_snapshot=$2,config_json=$2 WHERE id=$1",
                sid, config)
            return ok({"level": body.level, "hint": public["hints"][body.level - 1]})
        if body.level == public["maxHintLevel"] + 1 and used >= public["maxHintLevel"] and body.confirmSolution:
            return ok({"level": body.level, "solution": private["solutions"], "note": "solution_after_hints"})
        raise err("INVALID_STATE_TRANSITION", details={"nextLevel": used + 1})


@router.get("/code-jobs/{job_id}")
async def get_code_job(job_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT j.id,j.status,j.result_json,j.kind,j.private_payload_encrypted,j.submission_id,"
            "j.created_at,j.updated_at,s.id AS activity_session_id "
            "FROM code_jobs j "
            "JOIN activity_sessions s ON s.id=j.session_id "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE j.id=$1 AND p.membership_id=$2",
            job_id, ctx.membership_id)
    if not row:
        raise err("NOT_FOUND")
    terminal = ("passed", "failed", "timed_out", "cancelled", "unavailable")
    payload = decrypt_json(row["private_payload_encrypted"]) if row["private_payload_encrypted"] else {}
    limits = payload.get("limits", {})
    if row["status"] in terminal:
        return ok({"id": row["id"], "kind": row["kind"], "status": row["status"],
                   "result": row["result_json"], "limits": limits,
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"]})
    if not row["private_payload_encrypted"]:
        return ok({"id": row["id"], "kind": row["kind"], "status": row["status"],
                   "result": None, "limits": limits,
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"]})
    tokens = payload.get("tokens", [])
    if not tokens:
        return ok({"id": row["id"], "kind": row["kind"], "status": row["status"],
                   "result": None, "limits": limits,
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"]})
    pending = await poll_cases(tokens)
    if any(judge0_pending(item) for item in pending):
        return ok({"id": row["id"], "kind": row["kind"], "status": "running",
                   "result": None, "limits": limits,
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"]})

    result_status, job_status, result_data = evaluate_cases(
        pending, payload["cases"], row["kind"], payload["labels"])
    async with db.tx(ctx) as conn:
        locked = await conn.fetchrow("SELECT status FROM code_jobs WHERE id=$1 FOR UPDATE", job_id)
        if locked and locked["status"] not in terminal:
            await conn.execute(
                "UPDATE code_jobs SET status=$2,result_json=$3,updated_at=now() WHERE id=$1",
                job_id, job_status, result_data)
            await conn.execute(
                "UPDATE code_submissions SET status=$2,result_json=$3,time_taken_ms=$4 WHERE id=$1",
                row["submission_id"], result_status, result_data, result_data["timeTakenMs"])
            if row["kind"] == "submit":
                submission = await conn.fetchrow(
                    "SELECT tenant_id,learner_pack_profile_id,node_id "
                    "FROM code_submissions WHERE id=$1",
                    row["submission_id"])
                await conn.execute(
                    "INSERT INTO attempts(tenant_id,learner_pack_profile_id,activity_type,node_id,difficulty,is_correct,time_taken_ms) "
                    "VALUES($1,$2,'code',$3,$4,$5,$6)",
                    submission["tenant_id"], submission["learner_pack_profile_id"], submission["node_id"],
                    payload["difficulty"], result_status == "accepted", result_data["timeTakenMs"])
                if result_status == "accepted":
                    await conn.execute(
                        "UPDATE activity_sessions SET status='closed',closed_at=now(),result_json=$2 WHERE id=$1",
                        row["activity_session_id"], result_data)
        else:
            latest = await conn.fetchrow("SELECT status,result_json FROM code_jobs WHERE id=$1", job_id)
            if latest:
                job_status, result_data = latest["status"], latest["result_json"]
    return ok({"id": row["id"], "kind": row["kind"], "status": job_status,
               "result": result_data, "limits": limits,
               "createdAt": row["created_at"], "updatedAt": row["updated_at"]})


@router.post("/code-jobs/{job_id}/cancel")
async def cancel_code_job(job_id: UUID, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "UPDATE code_jobs j SET status='cancelled',updated_at=now() "
            "FROM activity_sessions s,learner_pack_profiles p "
            "WHERE j.session_id=s.id AND p.id=s.learner_pack_profile_id "
            "AND j.id=$1 AND p.membership_id=$2 AND j.status='queued' RETURNING j.id",
            job_id, ctx.membership_id)
    if not row:
        raise err("INVALID_STATE_TRANSITION", "This sandbox job has already started.")
    return ok({"id": job_id, "status": "cancelled"})


class ExplainIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    jobId: UUID


@router.post("/activities/code/{sid}/explain")
async def code_explain(sid: UUID, body: ExplainIn, ctx: Ctx = Depends(get_ctx)):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT s.id FROM activity_sessions s "
            "JOIN learner_pack_profiles p ON p.id=s.learner_pack_profile_id "
            "WHERE s.id=$1 AND s.type='code' AND p.membership_id=$2",
            sid, ctx.membership_id)
    if not row:
        raise err("NOT_FOUND")
    raise err("AI_UNAVAILABLE", "Code explanation requires an approved AI provider.")
