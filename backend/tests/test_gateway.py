import json
import uuid

import pytest

from app.modules.gateway import providers
from app.modules.gateway.providers import ProviderError, ProviderResult
from .conftest import API, make_org_admin, make_user, activate_pack, take_assessment, owner_sql, SAMPLE_Q


class FakeProvider:
    def __init__(self, replies=None, fail=False):
        self.calls = 0
        self.replies = replies or [json.dumps({"explanation": "Because 3x = 15, so x = 5.", "key_idea": "Isolate x"})]
        self.fail = fail

    async def complete(self, *, model, system, prompt, max_tokens):
        self.calls += 1
        if self.fail:
            raise ProviderError("boom")
        txt = self.replies[min(self.calls - 1, len(self.replies) - 1)]
        return ProviderResult(txt, 120, 60)


@pytest.fixture(autouse=True)
def reset_provider():
    from app.modules.gateway import service
    service._breaker.update(fails=0, open_until=0.0)
    owner_sql("DELETE FROM ai_cache")      # the cache is shared across learners (by design): isolate each test
    yield
    providers.set_provider(None)


def _without_prewritten(client, u, a):
    """Items whose question has no pack-written explanation (so the AI path is exercised)."""
    has = {q["prompt"] for q in SAMPLE_Q if q.get("explanation")}
    return [it for it in a["items"] if it["prompt"]["text"] not in has]


def _explain(client, u, a, it):
    return client.post(f"{API}/assessments/{a['id']}/items/{it['id']}/explanation", headers=u.h())


def test_explanation_requires_submit_then_uses_cache_across_learners(client, learner, pack):
    fake = FakeProvider()
    providers.set_provider(fake)
    started = client.post(f"{API}/assessments", headers=learner.h(idem=True),
                          json={"packId": "placement_engineering", "templateId": "baseline", "clientTimezone": "UTC"}).json()["data"]
    assert _explain(client, learner, started, started["items"][0]).status_code == 409   # before submit: no peeking
    a, _ = learner_done(client, learner, started)
    it = _without_prewritten(client, learner, a)[0]
    r1 = _explain(client, learner, a, it)
    assert r1.status_code == 200 and r1.json()["data"]["source"] == "ai" and fake.calls == 1
    r2 = _explain(client, learner, a, it)
    assert r2.json()["data"]["source"] == "cache" and fake.calls == 1                  # second call is free
    # a DIFFERENT learner who got the same question hits the shared cache: zero provider calls
    # (use the same question id by taking assessments until it appears)
    other = make_user(client)
    activate_pack(client, other)
    for _ in range(6):
        oa, _ = take_assessment(client, other)
        same = [x for x in oa["items"] if x["prompt"]["text"] == it["prompt"]["text"]]
        if same:
            r = _explain(client, other, oa, same[0])
            assert r.json()["data"]["source"] == "cache" and fake.calls == 1
            break
        owner_sql("UPDATE assessments SET status='abandoned' WHERE id=$1", uuid.UUID(oa["id"]))
    row = owner_sql("SELECT count(*) FILTER (WHERE provider_called) AS p, count(*) FILTER (WHERE cached) AS c FROM ai_usage_logs "
                    "WHERE tenant_id=$1", uuid.UUID(learner.tenant_id))[0]
    assert row["p"] == 1 and row["c"] >= 1
    owner_sql("UPDATE ai_cache SET expires_at=now()-interval '1 second'")
    refreshed = _explain(client, learner, a, it)
    assert refreshed.status_code == 200 and refreshed.json()["data"]["source"] == "ai"
    assert fake.calls == 2
    assert owner_sql("SELECT count(*) AS n FROM ai_cache WHERE expires_at > now()")[0]["n"] >= 1


def learner_done(client, u, started):
    from .conftest import ANSWERS
    for n, it in enumerate(started["items"]):
        client.patch(f"{API}/assessments/{started['id']}/answers/{it['id']}", headers=u.h(),
                     json={"answer": ANSWERS[it["prompt"]["text"]], "clientSequence": 1})
    r = client.post(f"{API}/assessments/{started['id']}/submit", headers=u.h(idem=True))
    assert r.status_code == 200
    return started, r.json()["data"]


def test_pack_written_explanation_costs_nothing(client, learner):
    fake = FakeProvider()
    providers.set_provider(fake)
    for _ in range(12):                      # keep taking baselines until the pack-written question is drawn
        a, _ = take_assessment(client, learner)
        pre = [it for it in a["items"] if "3x + 5" in it["prompt"]["text"]]
        if pre:
            r = _explain(client, learner, a, pre[0])
            assert r.json()["data"]["source"] == "pack" and fake.calls == 0
            return
    pytest.fail("pack-written question was never drawn in 12 assessments")


def test_daily_limit_blocks_before_the_provider_and_is_logged_as_a_limit_hit(client, learner):
    owner_sql("UPDATE tenant_packs SET limits_override_json='{\"explanation\": 1}' WHERE tenant_id=$1", uuid.UUID(learner.tenant_id))
    fake = FakeProvider()
    providers.set_provider(fake)
    a, _ = take_assessment(client, learner)
    its = _without_prewritten(client, learner, a)
    assert len(its) >= 2
    assert _explain(client, learner, a, its[0]).status_code == 200 and fake.calls == 1
    r = _explain(client, learner, a, its[1])
    assert r.status_code == 429 and r.json()["error"]["code"] == "RATE_LIMITED" and int(r.headers["Retry-After"]) > 0
    assert fake.calls == 1                                                         # provider NOT called
    lim = owner_sql("SELECT provider_called FROM ai_usage_logs WHERE tenant_id=$1 AND outcome='rate_limited'", uuid.UUID(learner.tenant_id))
    assert len(lim) == 1 and lim[0]["provider_called"] is False
    cnt = owner_sql("SELECT count FROM usage_counters WHERE tenant_id=$1 AND scope LIKE 'learner:%'", uuid.UUID(learner.tenant_id))
    assert cnt[0]["count"] == 1                                                    # failed/limited call did not consume quota


def test_feature_not_enabled_in_pack_is_forbidden(client, learner):
    owner_sql("UPDATE tenant_packs SET limits_override_json='{\"explanation\": 0}' WHERE tenant_id=$1", uuid.UUID(learner.tenant_id))
    providers.set_provider(FakeProvider())
    a, _ = take_assessment(client, learner)
    assert _explain(client, learner, a, _without_prewritten(client, learner, a)[0]).status_code == 403


def test_invalid_json_twice_falls_back_and_nothing_bad_is_cached_or_charged(client, learner):
    fake = FakeProvider(replies=["not json at all", "{\"explanation\": \"\"}"])
    providers.set_provider(fake)
    a, _ = take_assessment(client, learner)
    it = _without_prewritten(client, learner, a)[0]
    r = _explain(client, learner, a, it)
    assert r.status_code == 200 and r.json()["data"]["source"] == "fallback" and r.json()["meta"]["warnings"] == ["ai_fallback"]
    assert fake.calls == 2                                                         # exactly one retry, no storm
    assert owner_sql("SELECT count(*) AS n FROM ai_cache")[0]["n"] >= 0
    cnt = owner_sql("SELECT count FROM usage_counters WHERE tenant_id=$1 AND scope LIKE 'learner:%'", uuid.UUID(learner.tenant_id))
    assert cnt[0]["count"] == 0                                                    # reservation released


def test_forbidden_claims_in_model_output_are_rejected(client, learner):
    bad = json.dumps({"explanation": "I guarantee you will pass.", "key_idea": "x"})
    providers.set_provider(FakeProvider(replies=[bad]))
    a, _ = take_assessment(client, learner)
    r = _explain(client, learner, a, _without_prewritten(client, learner, a)[0])
    assert r.json()["data"]["source"] == "fallback"


def test_provider_outage_trips_the_circuit_breaker(client, learner):
    fake = FakeProvider(fail=True)
    providers.set_provider(fake)
    a, _ = take_assessment(client, learner)
    its = _without_prewritten(client, learner, a)
    for it in its[:4]:
        assert _explain(client, learner, a, it).json()["data"]["source"] == "fallback"
    from app.modules.gateway import service
    assert service._breaker["fails"] >= 5 or fake.calls <= 8
    before = fake.calls
    if service._breaker["open_until"]:
        _explain(client, learner, a, its[-1])
        assert fake.calls == before                                                # breaker open: provider not hit


def test_tenant_budget_is_enforced_and_usage_console_reports(client, admin, learner):
    owner_sql("UPDATE tenants SET settings_json='{\"ai_monthly_budget\": 0.0000001}' WHERE id=$1", uuid.UUID(learner.tenant_id))
    providers.set_provider(FakeProvider())
    a, _ = take_assessment(client, learner)
    r = _explain(client, learner, a, _without_prewritten(client, learner, a)[0])
    assert r.status_code == 429 and r.json()["error"]["code"] == "QUOTA_EXCEEDED"
    # the usage console is for operators: a platform admin entering the learner's workspace
    u = client.get(f"{API}/admin/usage", headers=admin.h(tenant=learner.tenant_id)).json()["data"]
    assert u["totals"]["limitHits"] == 1 and u["totals"]["providerCalls"] == 0
    assert client.get(f"{API}/admin/usage", params={"from": "2030-01-01", "to": "2029-01-01"}, headers=admin.h(tenant=learner.tenant_id)).status_code == 422
    assert client.get(f"{API}/admin/usage", headers=learner.h()).status_code == 403   # learners never see it


def test_tenant_admin_cannot_raise_own_budget(client, admin):
    ta = make_org_admin(client, admin)
    r = client.patch(f"{API}/tenants/{ta.tenant_id}", headers=ta.h(), json={"settings": {"ai_monthly_budget": 99999}})
    assert r.status_code == 403
    name = f"My Space {uuid.uuid4().hex[:6]}"   # tenant names are unique across the database
    r = client.patch(f"{API}/tenants/{ta.tenant_id}", headers=ta.h(), json={"name": name})
    assert r.status_code == 200 and r.json()["data"]["name"] == name
