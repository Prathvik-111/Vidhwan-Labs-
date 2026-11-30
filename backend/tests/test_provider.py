"""OpenAICompatProvider wire format, offline (httpx MockTransport), plus an opt-in live check against Groq.

Live check: AI_LIVE_API_KEY=... pytest tests/test_provider.py -k live
(in a cloud session whose proxy injects the key, any placeholder value works).
"""
import json
import os
import uuid

import httpx
import pytest

from app.core.config import get_settings
from app.modules.gateway import providers
from app.modules.gateway.providers import OpenAICompatProvider, ProviderError

from .conftest import API, owner_sql


def _provider(handler, effort=""):
    p = OpenAICompatProvider("https://llm.test/v1", "k", effort)
    p._c = httpx.AsyncClient(base_url="https://llm.test/v1", transport=httpx.MockTransport(handler))
    return p


def _ok(content="{\"a\": 1}"):
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}],
                                     "usage": {"prompt_tokens": 11, "completion_tokens": 7}})


def _run(coro):
    import asyncio
    return asyncio.run(coro)


def test_request_body_is_json_mode_and_reasoning_effort_only_when_configured():
    seen = []

    def handler(req):
        seen.append(json.loads(req.content))
        return _ok()

    _run(_provider(handler).complete(model="m", system="s", prompt="p", max_tokens=50))
    _run(_provider(handler, "low").complete(model="m", system="s", prompt="p", max_tokens=50))
    assert seen[0]["response_format"] == {"type": "json_object"} and seen[0]["max_tokens"] == 50
    assert "reasoning_effort" not in seen[0]
    assert seen[1]["reasoning_effort"] == "low"


def test_usage_is_reported():
    r = _run(_provider(lambda req: _ok()).complete(model="m", system="s", prompt="p", max_tokens=50))
    assert (r.text, r.input_tokens, r.output_tokens) == ('{"a": 1}', 11, 7)


def test_json_validation_failure_is_a_bad_answer_not_an_outage():
    """Groq answers 400 json_validate_failed when the model's output is not valid JSON (e.g. cut off).
    The gateway must treat that as invalid output (retry/escalate), not trip the outage circuit breaker."""
    def handler(req):
        return httpx.Response(400, json={"error": {"code": "json_validate_failed", "message": "bad"}})

    r = _run(_provider(handler).complete(model="m", system="s", prompt="p", max_tokens=80))
    assert r.text == "" and r.output_tokens == 80    # billed conservatively: the whole output budget


@pytest.mark.parametrize("status", [400, 401, 429, 500, 503])
def test_other_errors_are_provider_errors(status):
    with pytest.raises(ProviderError):
        _run(_provider(lambda req: httpx.Response(status, json={"error": {"code": "x"}})).complete(
            model="m", system="s", prompt="p", max_tokens=50))


def test_network_error_is_a_provider_error():
    def handler(req):
        raise httpx.ConnectError("down")

    with pytest.raises(ProviderError):
        _run(_provider(handler).complete(model="m", system="s", prompt="p", max_tokens=50))


LIVE_KEY = os.environ.get("AI_LIVE_API_KEY")


@pytest.mark.skipif(not LIVE_KEY, reason="set AI_LIVE_API_KEY to run against the real provider")
def test_live_explanation_through_the_whole_gateway(client, learner, pack, monkeypatch):
    """Real HTTP call to Groq: API endpoint -> gateway (guardrails, tiers, budget, log) -> provider -> schema."""
    from app.modules.gateway import service
    from .test_gateway import _without_prewritten, learner_done

    s = get_settings()
    monkeypatch.setattr(s, "ai_model_economy", os.environ.get("AI_LIVE_MODEL_ECONOMY", "openai/gpt-oss-20b"))
    monkeypatch.setattr(s, "ai_model_strong", os.environ.get("AI_LIVE_MODEL_STRONG", "openai/gpt-oss-120b"))
    providers.set_provider(OpenAICompatProvider(os.environ.get("AI_LIVE_BASE_URL", "https://api.groq.com/openai/v1"),
                                                LIVE_KEY, os.environ.get("AI_LIVE_REASONING_EFFORT", "low")))
    service._breaker.update(fails=0, open_until=0.0)
    owner_sql("DELETE FROM ai_cache")
    try:
        started = client.post(f"{API}/assessments", headers=learner.h(idem=True),
                              json={"packId": "placement_engineering", "templateId": "baseline",
                                    "clientTimezone": "UTC"}).json()["data"]
        a, _ = learner_done(client, learner, started)
        it = _without_prewritten(client, learner, a)[0]
        r = client.post(f"{API}/assessments/{a['id']}/items/{it['id']}/explanation", headers=learner.h())
        assert r.status_code == 200, r.text
        data = r.json()["data"]
        assert data["source"] == "ai", data           # "fallback" would mean the real call failed
        log = owner_sql("SELECT outcome, model, input_tokens, output_tokens FROM ai_usage_logs WHERE tenant_id=$1 "
                        "ORDER BY created_at DESC LIMIT 1", uuid.UUID(learner.tenant_id))[0]
        print("live:", dict(log), json.dumps(data)[:300])
        assert log["outcome"] == "ok" and log["output_tokens"] > 0
    finally:
        providers.set_provider(None)
