"""Module: AI gateway. EVERY AI call in the product goes through call(). Order of operations:
 1. cache lookup (hit => free, no quota)      2. atomic quota + budget reservation (one short DB transaction)
 3. provider call WITHOUT a DB transaction open (slow network I/O must never hold a connection)
 4. validate JSON schema + forbidden claims, retry once   5. reconcile real cost, cache, log (second short transaction)
 6. any failure => release the reservation and return the feature's safe fallback."""
import json
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ValidationError

from ...core import db
from ...core.config import get_settings
from ...core.deps import Ctx
from ...core.errors import err
from ...core.security import pseudonym, short_hash
from .providers import ProviderError, get_provider

PROMPT_VERSION = "v1"   # bump to invalidate cached outputs when prompts change
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_PHONE = re.compile(r"\+?\d[\d\s().-]{8,}\d")
_URL = re.compile(r"https?://\S+")
_INJECTION = re.compile(r"ignore (all |any |the )?(previous|above|prior)|system prompt|you are now|disregard (your|the) (rules|instructions)", re.I)
_FORBIDDEN = re.compile(r"\bguarantee[sd]?\b|\b100% (sure|certain)\b|you will (definitely|certainly) (get|be) (placed|selected|hired)", re.I)
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def wrap_untrusted(text: str, max_chars: int = 1000, profile: str = "adult_standard") -> str:
    """Learner/file text is DATA. Strip identifiers, cap length, defang tags, and fence it so the model is told not to obey it."""
    t = _CTRL.sub(" ", text)[:max_chars].replace("<", " ").replace(">", " ")
    t = _EMAIL.sub("[removed]", _PHONE.sub("[removed]", t))
    if profile == "minor_safe":
        t = _URL.sub("[removed]", t)
    return f"<learner_text>\n{t}\n</learner_text>"


def looks_like_injection(text: str) -> bool:
    return bool(_INJECTION.search(text))


@dataclass
class AIRequest:
    feature: str
    pack_version_id: UUID
    system: str
    prompt: str
    schema: type[BaseModel]
    fallback: dict
    tier: str = "economy"
    max_output_tokens: int = 300
    cache_parts: tuple | None = None        # None => NEVER cached (private conversations, resumes)
    safety_profile: str = "adult_standard"
    untrusted_text: str | None = None       # raw learner text, only used for the input safety check


@dataclass
class AIResult:
    data: dict
    cached: bool = False
    fallback: bool = False


@dataclass
class _Reject:
    code: str
    outcome: str
    retry_after: int | None = None


_breaker = {"fails": 0, "open_until": 0.0}   # tiny in-process circuit breaker: stop hammering a failing provider


def _dec(x: float) -> Decimal:
    return Decimal(str(round(x, 6)))


def _cost(in_t: int, out_t: int) -> float:
    s = get_settings()
    return in_t / 1000 * s.ai_cost_per_1k_input + out_t / 1000 * s.ai_cost_per_1k_output


async def _log(conn, ctx, req, actor, prompt_hash, *, outcome, cached=False, provider_called=False, model=None,
               in_t=0, out_t=0, cost=None, latency=None):
    await conn.execute(
        "INSERT INTO ai_usage_logs(tenant_id,pack_version_id,actor_hash,feature,model,input_tokens,output_tokens,cost,"
        "cached,provider_called,latency_ms,outcome,prompt_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        ctx.tenant_id, req.pack_version_id, actor, req.feature, model, in_t, out_t,
        None if cost is None else _dec(cost), cached, provider_called, latency, outcome, prompt_hash)


async def _reserve(conn, ctx, req, actor, est: float):
    """Atomic: the WHERE clause inside the upsert enforces the cap, so concurrent requests cannot overshoot."""
    row = await conn.fetchrow(
        "SELECT pv.manifest_json->'ai_limits_per_day'->>$2 AS lim, tp.limits_override_json->>$2 AS ov, "
        "tp.budget_override_json->>'monthly' AS pack_budget, t.settings_json->>'ai_monthly_budget' AS tenant_budget "
        "FROM pack_versions pv JOIN tenant_packs tp ON tp.pack_version_id=pv.id AND tp.tenant_id=$3 "
        "JOIN tenants t ON t.id=$3 WHERE pv.id=$1", req.pack_version_id, req.feature, ctx.tenant_id)
    if row is None:
        return _Reject("FORBIDDEN", "blocked"), []
    raw = row["ov"] if row["ov"] is not None else row["lim"]
    if raw is None or int(raw) <= 0:
        return _Reject("FORBIDDEN", "blocked"), []          # feature not enabled for this pack
    now = datetime.now(timezone.utc)
    day, month = now.date().isoformat(), now.strftime("%Y-%m")
    midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    got = await conn.fetchval(
        "INSERT INTO usage_counters(tenant_id,scope,period,count) VALUES($1,$2,$3,1) "
        "ON CONFLICT (tenant_id,scope,period) DO UPDATE SET count = usage_counters.count + 1 "
        "WHERE usage_counters.count < $4 RETURNING count", ctx.tenant_id, f"learner:{actor}:{req.feature}", day, int(raw))
    if got is None:
        return _Reject("RATE_LIMITED", "rate_limited", int((midnight - now).total_seconds())), []
    reserved: list[str] = []
    for scope, budget in (("budget:tenant", row["tenant_budget"]), (f"budget:pack:{req.pack_version_id}", row["pack_budget"])):
        if budget is None:
            continue
        budget_f = float(budget)
        ok_ = est <= budget_f and await conn.fetchval(
            "INSERT INTO usage_counters(tenant_id,scope,period,cost) VALUES($1,$2,$3,$4) "
            "ON CONFLICT (tenant_id,scope,period) DO UPDATE SET cost = usage_counters.cost + $4 "
            "WHERE usage_counters.cost + $4 <= $5 RETURNING cost", ctx.tenant_id, scope, month, _dec(est), _dec(budget_f))
        if not ok_:
            await _release(conn, ctx, req, actor, est, reserved, day, month)
            return _Reject("QUOTA_EXCEEDED", "quota_exceeded"), []
        reserved.append(scope)
    return None, reserved


async def _release(conn, ctx, req, actor, est, scopes, day, month, actual: float = 0.0, keep_count: bool = False):
    """Give back the reservation (failed call) or replace the estimate with the real cost (successful call)."""
    if not keep_count:
        await conn.execute("UPDATE usage_counters SET count = GREATEST(count-1,0) WHERE tenant_id=$1 AND scope=$2 AND period=$3",
                           ctx.tenant_id, f"learner:{actor}:{req.feature}", day)
    for sc in scopes:
        await conn.execute("UPDATE usage_counters SET cost = GREATEST(cost - $4 + $5, 0) WHERE tenant_id=$1 AND scope=$2 AND period=$3",
                           ctx.tenant_id, sc, month, _dec(est), _dec(actual))


def _parse(text: str) -> dict:
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    d = json.loads(t)
    if not isinstance(d, dict):
        raise ValueError("not an object")
    return d


async def call(ctx: Ctx, req: AIRequest) -> AIResult:
    s = get_settings()
    actor = pseudonym(ctx.user_id)
    ph = short_hash(req.feature + req.system + req.prompt)
    est = _cost(len(req.prompt + req.system) // 3, req.max_output_tokens)
    ckey = short_hash("|".join(map(str, (req.feature, req.pack_version_id, PROMPT_VERSION, *req.cache_parts)))) if req.cache_parts else None
    t0 = time.perf_counter()
    now = datetime.now(timezone.utc)
    day, month = now.date().isoformat(), now.strftime("%Y-%m")

    # ---- phase 1: input safety, cache, reservation (short transaction) ----
    reject: _Reject | None = None
    reserved: list[str] = []
    async with db.tx(ctx) as conn:
        if req.safety_profile == "minor_safe" and req.untrusted_text and looks_like_injection(req.untrusted_text):
            await _log(conn, ctx, req, actor, ph, outcome="blocked")
            return AIResult(req.fallback, fallback=True)
        if ckey:
            hit = await conn.fetchval(
                "SELECT response_json FROM ai_cache WHERE cache_key=$1 AND expires_at > now()", ckey)
            if hit is not None:
                await _log(conn, ctx, req, actor, ph, outcome="cached", cached=True, cost=0.0,
                           latency=int((time.perf_counter() - t0) * 1000))
                return AIResult(hit, cached=True)
        reject, reserved = await _reserve(conn, ctx, req, actor, est)
        if reject:
            await _log(conn, ctx, req, actor, ph, outcome=reject.outcome)   # a limit hit is logged, but NOT as a provider call
    if reject:
        hdr = {"Retry-After": str(reject.retry_after)} if reject.retry_after else None
        raise err(reject.code, headers=hdr, details={"retryAfterSeconds": reject.retry_after} if reject.retry_after else None)

    # ---- phase 2: provider call, NO database transaction held ----
    model = (s.ai_model_strong if req.tier == "strong" and s.ai_model_strong else s.ai_model_economy) or "unconfigured"
    out: dict | None = None
    res = None
    outcome = "error"
    if time.monotonic() < _breaker["open_until"]:
        outcome = "circuit_open"
    else:
        for attempt in range(2):                      # one retry only, never a retry storm
            try:
                res = await get_provider().complete(model=model, system=req.system, prompt=req.prompt,
                                                    max_tokens=req.max_output_tokens)
                data = req.schema.model_validate(_parse(res.text)).model_dump()
                if _FORBIDDEN.search(json.dumps(data)):
                    raise ValueError("forbidden claim in output")
                out, outcome = data, "ok"
                _breaker["fails"] = 0
                break
            except ProviderError:
                _breaker["fails"] += 1
                if _breaker["fails"] >= 5:
                    _breaker["open_until"] = time.monotonic() + 30
                    break
            except (ValueError, ValidationError, KeyError, IndexError):
                outcome = "invalid_output"             # bad JSON / schema: retried once, then fallback
    latency = int((time.perf_counter() - t0) * 1000)

    # ---- phase 3: reconcile, cache, log ----
    in_t, out_t = (res.input_tokens, res.output_tokens) if res else (0, 0)
    actual = _cost(in_t, out_t) if out is not None else 0.0
    async with db.tx(ctx) as conn:
        await _release(conn, ctx, req, actor, est, reserved, day, month, actual=actual, keep_count=out is not None)
        if out is not None and ckey:
            await conn.execute(
                "INSERT INTO ai_cache(cache_key,response_json,expires_at) "
                "VALUES($1,$2,now()+($3::double precision * interval '1 second')) "
                "ON CONFLICT(cache_key) DO UPDATE SET response_json=EXCLUDED.response_json, "
                "expires_at=EXCLUDED.expires_at",
                ckey, out, s.ai_cache_ttl_seconds)
        await _log(conn, ctx, req, actor, ph, outcome=outcome if out is None else "ok", provider_called=res is not None,
                   model=model, in_t=in_t, out_t=out_t, cost=actual, latency=latency)
    if out is None:
        return AIResult(req.fallback, fallback=True)   # never persist or show unvalidated model output
    return AIResult(out)
