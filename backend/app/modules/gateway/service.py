"""Module: AI gateway. EVERY AI call in the product goes through call(). Order of operations:
 1. input guardrails (identifier redaction, injection check), feature policy (tier + token caps)
 2. cache lookup (hit => free, no quota)      3. atomic quota + budget reservation (one short DB transaction)
 4. provider call WITHOUT a DB transaction open (slow network I/O must never hold a connection)
 5. validate JSON schema + output guardrails; on bad output retry once, escalating economy -> strong model
    when the feature allows it; on a strong-model outage degrade to the economy model
 6. reconcile real cost per model, cache, log (second short transaction)
 7. any failure => release the reservation and return the feature's safe fallback."""
import json
import re
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ValidationError

from ...core import db
from ...core.config import get_settings
from ...core.deps import Ctx
from ...core.errors import err
from ...core.security import pseudonym, short_hash
from .guardrails import (GuardrailViolation, build_system, check_output, looks_like_injection,  # noqa: F401
                         new_canary, wrap_untrusted)
from .providers import ProviderError, get_provider

PROMPT_VERSION = "v2"   # bump to invalidate cached outputs when prompts change (v2: shared guardrail policy)


@dataclass(frozen=True)
class FeaturePolicy:
    """Server-side ceiling per feature. Call sites may ask for less, never for more: a prompt change cannot
    silently move a routine feature onto the expensive model or raise its token spend."""
    tier: str                  # "economy" (small fast model) or "strong"
    max_output_tokens: int
    max_prompt_chars: int      # ~4 chars per token
    escalate: bool = False     # on invalid output, retry once on the strong model instead of the same one


FEATURE_POLICY: dict[str, FeaturePolicy] = {
    # Short, well-grounded tasks: the small model is enough; escalate only if it fails validation.
    "explanation":       FeaturePolicy("economy", 250, 4_000, escalate=True),
    "hint":              FeaturePolicy("economy", 150, 3_000, escalate=True),
    "interview_session": FeaturePolicy("economy", 300, 6_000, escalate=True),
    # Long unstructured document + nuanced feedback: needs the stronger model from the start.
    "resume_review":     FeaturePolicy("strong", 700, 12_000),
    # Coach-app features (ADR 12); the pack's prompts.json supplies the system prompt.
    "quiz_explanation":  FeaturePolicy("economy", 250, 4_000, escalate=True),
    "code_hint":         FeaturePolicy("economy", 200, 8_000, escalate=True),
    "error_explanation": FeaturePolicy("economy", 300, 8_000, escalate=True),
    "interview_turn":    FeaturePolicy("economy", 350, 6_000, escalate=True),
    "roleplay_turn":     FeaturePolicy("economy", 250, 4_000),
    "tutor_turn":        FeaturePolicy("economy", 300, 6_000),
    "resume_analysis":   FeaturePolicy("strong", 700, 12_000),
}
DEFAULT_POLICY = FeaturePolicy("economy", 300, 4_000)


def policy_for(feature: str) -> FeaturePolicy:
    return FEATURE_POLICY.get(feature, DEFAULT_POLICY)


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
    limit_key: str | None = None            # app packs: the ai_limits_per_day key this call counts against (ADR 12)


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


def _cost(in_t: int, out_t: int, tier: str = "economy") -> float:
    s = get_settings()
    if tier == "strong" and s.ai_model_strong:
        cin = s.ai_cost_per_1k_input_strong if s.ai_cost_per_1k_input_strong is not None else s.ai_cost_per_1k_input
        cout = s.ai_cost_per_1k_output_strong if s.ai_cost_per_1k_output_strong is not None else s.ai_cost_per_1k_output
    else:
        cin, cout = s.ai_cost_per_1k_input, s.ai_cost_per_1k_output
    return in_t / 1000 * cin + out_t / 1000 * cout


def _model(tier: str) -> str:
    s = get_settings()
    return (s.ai_model_strong if tier == "strong" and s.ai_model_strong else s.ai_model_economy) or "unconfigured"


def _plan_attempts(policy: FeaturePolicy) -> tuple[str, str]:
    """Tier for the first attempt and for the single retry."""
    has_strong = bool(get_settings().ai_model_strong)
    second = "strong" if policy.escalate and has_strong else policy.tier
    return policy.tier, second


async def _log(conn, ctx, req, actor, prompt_hash, *, outcome, cached=False, provider_called=False, model=None,
               in_t=0, out_t=0, cost=None, latency=None):
    await conn.execute(
        "INSERT INTO ai_usage_logs(tenant_id,pack_version_id,actor_hash,feature,model,input_tokens,output_tokens,cost,"
        "cached,provider_called,latency_ms,outcome,prompt_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        ctx.tenant_id, req.pack_version_id, actor, req.feature, model, in_t, out_t,
        None if cost is None else _dec(cost), cached, provider_called, latency, outcome, prompt_hash)


# App-format packs name daily limits after the learner-facing feature (ADR 12).
APP_LIMIT_KEY = {"explanation": "quiz_explanations", "hint": "code_hints", "interview_session": "conversation_turns",
                 "resume_review": "resume_analysis"}


def _scope(actor: str, req: AIRequest) -> str:
    return f"learner:{actor}:{req.limit_key or req.feature}"


async def _reserve(conn, ctx, req, actor, est: float):
    """Atomic: the WHERE clause inside the upsert enforces the cap, so concurrent requests cannot overshoot."""
    row = await conn.fetchrow(
        "SELECT COALESCE(pv.manifest_json->'ai_limits_per_day'->>$2, pv.app_manifest_json->'ai_limits_per_day'->>$4) AS lim, "
        "tp.limits_override_json->>$2 AS ov, "
        "tp.budget_override_json->>'monthly' AS pack_budget, t.settings_json->>'ai_monthly_budget' AS tenant_budget "
        "FROM pack_versions pv JOIN tenant_packs tp ON tp.pack_version_id=pv.id AND tp.tenant_id=$3 "
        "JOIN tenants t ON t.id=$3 WHERE pv.id=$1", req.pack_version_id, req.feature, ctx.tenant_id,
        req.limit_key or APP_LIMIT_KEY.get(req.feature, req.feature))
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
        "WHERE usage_counters.count < $4 RETURNING count", ctx.tenant_id, _scope(actor, req), day, int(raw))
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
                           ctx.tenant_id, _scope(actor, req), day)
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
    policy = policy_for(req.feature)
    first_tier, retry_tier = _plan_attempts(policy)
    max_out = min(req.max_output_tokens, policy.max_output_tokens)
    prompt = req.prompt
    if len(prompt) > policy.max_prompt_chars:
        prompt = prompt[:policy.max_prompt_chars]          # hard token ceiling, whatever the call site built
    actor = pseudonym(ctx.user_id)
    ph = short_hash(req.feature + req.system + prompt)
    # Reserve for the most expensive path this call can take; reconciled to the real cost afterwards.
    in_est = len(prompt + req.system) // 3 + 120          # +120 ~ shared guardrail policy
    est = max(_cost(in_est, max_out, first_tier), _cost(in_est, max_out, retry_tier))
    ckey = short_hash("|".join(map(str, (req.feature, req.pack_version_id, PROMPT_VERSION, _model(first_tier),
                                         *req.cache_parts)))) if req.cache_parts else None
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
    canary = new_canary()
    system = build_system(req.system, req.safety_profile, canary)
    out: dict | None = None
    outcome = "error"
    in_t = out_t = 0
    actual = 0.0
    called = False
    tier = first_tier
    if time.monotonic() < _breaker["open_until"]:
        outcome = "circuit_open"
    else:
        for _attempt in range(2):                     # one retry only, never a retry storm
            model = _model(tier)
            res = None
            try:
                res = await get_provider().complete(model=model, system=system, prompt=prompt, max_tokens=max_out)
                data = req.schema.model_validate(_parse(res.text)).model_dump()
                out, outcome = check_output(data, canary=canary, profile=req.safety_profile), "ok"
                _breaker["fails"] = 0
            except ProviderError:
                _breaker["fails"] += 1
                if _breaker["fails"] >= 5:
                    _breaker["open_until"] = time.monotonic() + 30
                    break
                # Strong model rate-limited/down: degrade to the economy model rather than failing the learner.
                tier = "economy" if tier == "strong" else tier
            except GuardrailViolation:
                outcome = "guardrail_blocked"          # leaked prompt / forbidden claim: retried once, then fallback
                tier = retry_tier
            except (ValueError, ValidationError, KeyError, IndexError):
                outcome = "invalid_output"             # bad JSON / schema: retried once (escalated if allowed)
                tier = retry_tier
            if res is not None:                        # every provider round-trip is paid for, valid or not
                called = True
                in_t += res.input_tokens
                out_t += res.output_tokens
                actual += _cost(res.input_tokens, res.output_tokens, "strong" if model == s.ai_model_strong else "economy")
            if out is not None:
                break
    latency = int((time.perf_counter() - t0) * 1000)

    # ---- phase 3: reconcile, cache, log ----
    async with db.tx(ctx) as conn:
        await _release(conn, ctx, req, actor, est, reserved, day, month, actual=actual, keep_count=out is not None)
        if out is not None and ckey:
            await conn.execute(
                "INSERT INTO ai_cache(cache_key,response_json,expires_at) "
                "VALUES($1,$2,now()+($3::double precision * interval '1 second')) "
                "ON CONFLICT(cache_key) DO UPDATE SET response_json=EXCLUDED.response_json, "
                "expires_at=EXCLUDED.expires_at",
                ckey, out, s.ai_cache_ttl_seconds)
        await _log(conn, ctx, req, actor, ph, outcome=outcome if out is None else "ok", provider_called=called,
                   model=_model(tier), in_t=in_t, out_t=out_t, cost=actual, latency=latency)
    if out is None:
        return AIResult(req.fallback, fallback=True)   # never persist or show unvalidated model output
    return AIResult(out)
