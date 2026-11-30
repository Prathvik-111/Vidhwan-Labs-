import uuid

from .conftest import ANSWERS, API, activate_pack, make_user, take_assessment, owner_sql


def test_pack_validate_rejects_bad_weights_with_field_path(client, admin, pack):
    bad = dict(pack)
    bad["scoring"] = {**pack["scoring"], "weights": {"aptitude": 0.5, "coding": 0.3}}
    r = client.post(f"{API}/admin/packs/validate", json={"manifest": bad}, headers=admin.h())
    assert r.status_code == 422
    assert r.json()["error"]["fieldErrors"]["scoring.weights"] == "scoring.weights sums to 0.80, expected 1.00"


def test_published_pack_is_immutable(client, admin, pack):
    r = client.post(f"{API}/admin/packs/publish", json={"manifest": pack}, headers=admin.h(idem=True))
    assert r.status_code == 409 and r.json()["error"]["code"] == "CONFLICT"
    rows = owner_sql("SELECT id FROM pack_versions WHERE pack_id='placement_engineering' AND version=$1", pack["version"])
    import asyncio, asyncpg, os
    async def tamper():
        c = await asyncpg.connect(os.environ.get("OWNER_DATABASE_URL", "postgresql://postgres:pgpass@127.0.0.1:5432/vidhwan"))
        try:
            await c.execute("UPDATE pack_versions SET manifest_json='{}' WHERE id=$1", rows[0]["id"])
        finally:
            await c.close()
    import pytest
    with pytest.raises(asyncpg.PostgresError):     # the trigger blocks even the schema owner / superuser
        asyncio.run(tamper())


def test_learner_sees_pack_projection_without_secrets(client, learner):
    packs = client.get(f"{API}/packs", headers=learner.h()).json()["data"]
    assert [p["packId"] for p in packs] == ["placement_engineering"]
    assert "prompts" not in packs[0] and "taxonomy" not in packs[0] and packs[0]["labels"]["score_name"] == "Readiness Score"


def test_activation_validation(client, pack):
    u = make_user(client)
    client.post(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h(), json={"packId": "placement_engineering"})
    r = client.post(f"{API}/learners/me/packs/placement_engineering/activate", headers=u.h(idem=True),
                    json={"goal": "world_domination", "dailyMinutes": 7, "fields": {"nope": 1}})
    fe = r.json()["error"]["fieldErrors"]
    assert r.status_code == 422 and {"goal", "dailyMinutes", "fields.nope"} <= set(fe)
    assert client.post(f"{API}/learners/{uuid.uuid4()}/packs/placement_engineering/activate", headers=u.h(idem=True),
                       json={"goal": "get_placed", "dailyMinutes": 60}).status_code == 403
    assert client.post(f"{API}/learners/me/packs/placement_engineering/activate", headers=u.h(),
                       json={"goal": "get_placed", "dailyMinutes": 60}).status_code == 422   # Idempotency-Key required


def test_pack_not_enabled_means_pack_disabled(client, pack):
    u = make_user(client)
    r = client.post(f"{API}/learners/me/packs/placement_engineering/activate", headers=u.h(idem=True),
                    json={"goal": "get_placed", "dailyMinutes": 60})
    assert r.status_code == 409 and r.json()["error"]["code"] == "PACK_DISABLED"


def test_assessment_never_leaks_answers_and_scores_deterministically(client, learner):
    r = client.post(f"{API}/assessments", headers=learner.h(idem=True),
                    json={"packId": "placement_engineering", "templateId": "baseline", "clientTimezone": "UTC"})
    assert r.status_code == 201
    raw = r.text.lower()
    assert "answer_key" not in raw and "correct" not in raw
    a = r.json()["data"]
    assert len(a["items"]) == 10 and a["progress"] == {"answered": 0, "total": 10}
    # second start while one is open => 409 pointing at the existing attempt
    r2 = client.post(f"{API}/assessments", headers=learner.h(idem=True),
                     json={"packId": "placement_engineering", "templateId": "baseline", "clientTimezone": "UTC"})
    assert r2.status_code == 409 and a["id"] in r2.json()["error"]["details"]["location"]
    # unanswered => 422 with the missing item ids
    r3 = client.post(f"{API}/assessments/{a['id']}/submit", headers=learner.h(idem=True))
    assert r3.status_code == 422 and len(r3.json()["error"]["details"]["unansweredItemIds"]) == 10
    it = a["items"][0]
    url = f"{API}/assessments/{a['id']}/answers/{it['id']}"
    assert client.patch(url, headers=learner.h(), json={"answer": 1, "clientSequence": 2}).status_code == 200
    assert client.patch(url, headers=learner.h(), json={"answer": 0, "clientSequence": 1}).status_code == 409   # stale
    assert client.patch(url, headers=learner.h(), json={"answer": 99, "clientSequence": 3}).status_code == 422
    assert client.patch(url, headers=learner.h(), json={"answer": True, "clientSequence": 3}).status_code == 422
    assert client.patch(f"{API}/assessments/{a['id']}/answers/{uuid.uuid4()}", headers=learner.h(),
                        json={"answer": 1, "clientSequence": 1}).status_code == 404
    # resume: the saved answer is still there
    assert client.get(f"{API}/assessments/{a['id']}", headers=learner.h()).json()["data"]["items"][0]["answer"] == 1


def test_submit_is_atomic_idempotent_and_mastery_changes_once(client, learner):
    a, report = take_assessment(client, learner)
    assert report["total"] == 10 and report["correct"] in (6, 7) and 0 < report["overallPercent"] < 100
    assert all("evidence" in n and "confidence" in n for n in report["nodes"])
    assert "not guarantees" in report["explanation"]

    def attempts():
        return owner_sql("SELECT count(*) AS n FROM attempts a JOIN learner_pack_profiles p ON p.id=a.learner_pack_profile_id "
                         "WHERE p.membership_id=$1", uuid.UUID(learner.membership_id))[0]["n"]
    assert attempts() == 10
    key = {"Idempotency-Key": "same-key-123456", **{k: v for k, v in learner.h().items()}}
    again = client.post(f"{API}/assessments/{a['id']}/submit", headers=learner.h(idem=True))   # NEW key, same assessment
    assert again.status_code == 200 and again.json()["data"] == report
    assert attempts() == 10                                                                    # still scored once
    assert client.patch(f"{API}/assessments/{a['id']}/answers/{a['items'][0]['id']}", headers=learner.h(),
                        json={"answer": 0, "clientSequence": 9}).status_code == 409           # ASSESSMENT_CLOSED
    # same key + different body on a different route-body => key reuse is detected
    h = learner.h(); h["Idempotency-Key"] = "reuse-key-12345"
    assert client.post(f"{API}/consents", headers=h, json={"consentType": "learner", "version": "v1"}).status_code == 201
    r = client.post(f"{API}/consents", headers=h, json={"consentType": "learner", "version": "v2"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"
    r = client.post(f"{API}/consents", headers=h, json={"consentType": "learner", "version": "v1"})
    assert r.status_code == 201 and len(owner_sql("SELECT 1 FROM consents WHERE user_id=$1", uuid.UUID(learner.user_id))) == 1


def test_other_users_cannot_touch_my_assessment(client, learner, pack):
    a, _ = take_assessment(client, learner)
    other = make_user(client)
    activate_pack(client, other)
    assert client.get(f"{API}/assessments/{a['id']}", headers=other.h()).status_code == 404
    assert client.post(f"{API}/assessments/{a['id']}/submit", headers=other.h(idem=True)).status_code == 404


def test_mastery_progress_and_readiness(client, learner):
    take_assessment(client, learner)
    m = client.get(f"{API}/mastery", params={"packId": "placement_engineering"}, headers=learner.h()).json()["data"]
    assert m["nodes"] and all(0 <= n["value"] <= 100 and n["confidence"] == "low" for n in m["nodes"])   # 1-3 attempts => low
    assert m["formula"]["explanation"] and 0 <= m["overall"] <= 100
    p = client.get(f"{API}/progress", params={"packId": "placement_engineering"}, headers=learner.h()).json()["data"]
    rd = p["readiness"]
    assert rd["score"] is not None and rd["confidence"] == "low" and "coding" in rd["excluded"] and "indicator" in rd["explanation"]


def test_plan_fits_minutes_and_adjusts(client, learner):
    take_assessment(client, learner)
    r = client.post(f"{API}/plans/generate", headers=learner.h(), json={"packId": "placement_engineering"})
    assert r.status_code == 200
    plan = r.json()["data"]
    assert 0 < plan["totalMinutes"] <= 60 and plan["items"]
    assert all(i["reason"] and i["minutes"] > 0 for i in plan["items"])
    assert client.get(f"{API}/plans/today", params={"packId": "placement_engineering"}, headers=learner.h()).json()["data"]["id"] == plan["id"]
    # regenerating a day nobody has started rebuilds it quietly (old items superseded, never deleted)
    again = client.post(f"{API}/plans/generate", headers=learner.h(), json={"packId": "placement_engineering"}).json()["data"]
    assert again["id"] == plan["id"] and again["version"] == plan["version"] + 1
    item = again["items"][0]
    url = f"{API}/plan-items/{item['id']}"
    r = client.patch(url, headers=learner.h(), json={"status": "completed", "expectedVersion": item["version"]})
    assert r.status_code == 200 and r.json()["data"]["version"] == item["version"] + 1
    r = client.patch(url, headers=learner.h(), json={"status": "completed", "expectedVersion": item["version"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "CONFLICT"                    # stale tab
    r = client.patch(url, headers=learner.h(), json={"status": "skipped", "expectedVersion": item["version"] + 1})
    assert r.status_code == 409 and r.json()["error"]["code"] == "INVALID_STATE_TRANSITION"    # terminal is terminal
    # once the learner started the day, generate returns it untouched
    same = client.post(f"{API}/plans/generate", headers=learner.h(), json={"packId": "placement_engineering"}).json()["data"]
    assert same["version"] == again["version"]
    assert client.post(f"{API}/plans/generate", headers=learner.h(), json={"packId": "placement_engineering", "date": "2001-01-01"}).status_code == 422


def test_plan_with_120_minutes_uses_more_time(client, pack):
    u = make_user(client)
    activate_pack(client, u, minutes=120)
    plan = client.post(f"{API}/plans/generate", headers=u.h(), json={"packId": "placement_engineering"}).json()["data"]
    assert 60 < plan["totalMinutes"] <= 120       # no assessment yet: everything is 'not assessed', still fits the time


def test_validation_and_unknown_routes_use_the_error_envelope(client):
    r = client.get(f"{API}/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND" and r.json()["meta"]["requestId"]
    u = make_user(client)
    r = client.get(f"{API}/mastery", headers=u.h())          # missing required query param
    assert r.status_code == 422 and "packId" in r.json()["error"]["fieldErrors"]
    assert client.get(f"{API}/assessments/not-a-uuid", headers=u.h()).status_code == 422
