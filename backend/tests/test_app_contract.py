"""The coach app's contract served from the real database (ADR 12): app-format packs, onboarding and /me."""
import pathlib
import uuid

import pytest

from app.core import db
from app.core.errors import AppError
from app.modules.packs.app_format import (content_availability, read_app_pack, to_backend_manifest,
                                          to_backend_questions)
from app.modules.packs.manifest import validate_pack
from app.modules.packs.service import backfill_app_content, publish

from .conftest import API, enable_pack, make_user, owner_sql

APP_PACKS = pathlib.Path(__file__).resolve().parents[2] / "packs"


async def _publish_app_pack(name: str):
    manifest, content = read_app_pack(APP_PACKS / name)
    vp = validate_pack(to_backend_manifest(manifest), to_backend_questions(content))
    try:
        async with db.tx(role="system") as conn:
            await publish(conn, vp, None, None, manifest, content_availability(content), content)
    except AppError as e:          # already published by an earlier run (versions are immutable)
        assert e.code == "CONFLICT"
        async with db.tx(role="system") as conn:
            await backfill_app_content(conn, manifest["pack_id"], manifest["version"], content)


@pytest.fixture(scope="session")
def app_packs(client):
    for name in ("placement", "school", "adult_english"):
        client.portal.call(_publish_app_pack, name)


@pytest.mark.parametrize("name", ["placement", "school", "adult_english"])
def test_every_app_pack_converts_and_passes_backend_validation(name):
    manifest, content = read_app_pack(APP_PACKS / name)
    vp = validate_pack(to_backend_manifest(manifest), to_backend_questions(content))
    assert vp.manifest.pack_id == manifest["pack_id"] and len(vp.questions) == len(content["questions"])
    if manifest["safety_profile"] == "minor_safe":
        assert "ai_conversation" not in vp.manifest.activities and "guardian" in vp.manifest.consent_requirements


def test_self_signup_is_a_learner_with_the_default_packs(client, app_packs):
    u = make_user(client)
    me = client.get(f"{API}/me", headers=u.h()).json()["data"]
    m = me["memberships"][0]
    assert m["role"] == "learner" and m["tenantStatus"] == "active"
    from app.core.config import get_settings
    assert {p["packId"] for p in m["enabledPacks"]} == set(get_settings().personal_pack_list)
    assert me["user"]["textSize"] == "normal" and me["deletionRequest"] is None
    packs = client.get(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h()).json()["data"]
    assert {p["packId"] for p in packs} == set(get_settings().personal_pack_list)
    assert all(p["activated"] is False and p["displayName"]["hi"] for p in packs)


def test_tenant_packs_cannot_be_listed_for_another_tenant(client, app_packs):
    a, b = make_user(client), make_user(client)
    r = client.get(f"{API}/tenants/{a.tenant_id}/packs", headers=b.h())
    assert r.status_code == 404


def test_manifest_is_the_app_projection_without_secrets(client, app_packs):
    u = make_user(client)
    m = client.get(f"{API}/packs/placement/manifest", headers=u.h()).json()["data"]
    assert m["packId"] == "placement" and m["plan"]["allowedDailyMinutes"] == [30, 60, 120]
    assert m["assessment"]["templateId"] and m["consent"]["version"] and m["goalTypes"][0]["label"]["hi"]
    assert "quiz:aptitude.quant" in m["contentAvailability"]
    assert {t["code"]: t["parentCode"] for t in m["taxonomy"]}["aptitude.quant"] == "aptitude"
    text = str(m)
    assert "answer" not in text and "prompts" not in m and "ai_limits_per_day" not in m


def test_onboarding_flag_text_size_and_profile_consent(client, app_packs):
    u = make_user(client)
    owner_sql("UPDATE users SET onboarding_completed=false WHERE id=$1", uuid.UUID(u.user_id))  # a brand-new signup
    assert client.get(f"{API}/me", headers=u.h()).json()["data"]["user"]["onboardingComplete"] is False
    r = client.patch(f"{API}/me", headers=u.h(), json={"displayName": "Asha", "preferredLanguage": "hi",
                                                        "timezone": "Asia/Kolkata", "ageBand": "18_24", "textSize": "large"})
    assert r.status_code == 200, r.text
    me = client.get(f"{API}/me", headers=u.h()).json()["data"]["user"]
    assert me["onboardingComplete"] is True and me["textSize"] == "large"
    assert client.patch(f"{API}/me", headers=u.h(), json={"textSize": "huge"}).status_code == 422
    r = client.post(f"{API}/consents", headers=u.h(idem=True),
                    json={"packId": "placement", "type": "profile", "version": "2026-11-placement-v1", "granted": True})
    assert r.status_code == 201 and r.json()["data"]["type"] == "profile", r.text
    listed = client.get(f"{API}/consents", headers=u.h()).json()["data"]
    assert listed[0]["type"] == "profile" and listed[0]["status"] == "granted" and listed[0]["grantedAt"]
    # stored under the backend's name, so the activation consent check sees it
    assert owner_sql("SELECT consent_type FROM consents WHERE id=$1", uuid.UUID(listed[0]["id"]))[0]["consent_type"] == "learner"


def test_learner_cannot_record_guardian_consent_on_their_own(client, app_packs):
    u = make_user(client)
    r = client.post(f"{API}/consents", headers=u.h(idem=True), json={
        "packId": "placement", "type": "guardian", "version": "v1", "granted": True,
        "guardian": {"name": "Parent", "relationship": "parent", "confirmed": True}})
    assert r.status_code == 403   # verifiable guardian consent is recorded by the organisation (ADR 12)


def _onboard(client, u, age_band="18_24", **body):
    client.patch(f"{API}/me", headers=u.h(), json={"displayName": "Asha", "ageBand": age_band})
    payload = {"goal": "get_placed", "dailyMinutes": 60, "fields": {"branch": "cse", "graduation_year": "2027"},
               "consentVersion": "2026-11-placement-v1", **body}
    return client.post(f"{API}/learners/me/packs/placement/activate", headers=u.h(idem=True), json=payload)


def test_activation_follows_the_app_contract(client, app_packs):
    u = make_user(client)
    manifest = client.get(f"{API}/packs/placement/manifest", headers=u.h()).json()["data"]
    version = read_app_pack(APP_PACKS / "placement")[0]["version"]
    assert manifest["version"] == version
    required = {f["key"]: f for f in manifest["profileFields"] if f["required"]}
    values = {k: (f["options"][0]["value"] if f["type"] == "select" else "x") for k, f in required.items()}
    r = _onboard(client, u, packVersion=version, fields=values)
    assert r.status_code == 201, r.text
    d = r.json()["data"]
    assert d["learnerPack"] == {"packId": "placement", "goal": "get_placed", "dailyMinutes": 60, "packVersion": version}
    assert d["next"] in ("assessment", "plan")
    packs = {p["packId"]: p for p in client.get(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h()).json()["data"]}
    assert packs["placement"]["activated"] is True and packs["placement"]["learnerPack"]["dailyMinutes"] == 60


def test_activation_rejects_a_stale_pack_version_and_a_wrong_age_band(client, app_packs):
    u = make_user(client)
    r = _onboard(client, u, packVersion="0.9.0")
    assert r.status_code == 409 and r.json()["error"]["code"] == "PACK_VERSION_CONFLICT"
    v = make_user(client)
    r = _onboard(client, v, age_band="13_15")
    assert r.status_code == 422 and "ageBand" in r.json()["error"]["fieldErrors"]


def test_existing_yaml_packs_keep_the_backend_projection(client, pack):
    u = make_user(client)
    enable_pack(u.tenant_id)
    m = client.get(f"{API}/packs/placement_engineering/manifest", headers=u.h()).json()["data"]
    assert m["packId"] == "placement_engineering" and "enabledActivities" in m


def _active_learner(client):
    u = make_user(client)
    fields = client.get(f"{API}/packs/placement/manifest", headers=u.h()).json()["data"]["profileFields"]
    values = {f["key"]: (f["options"][0]["value"] if f["type"] == "select" else "x") for f in fields if f["required"]}
    r = _onboard(client, u, fields=values)
    assert r.status_code == 201, r.text
    return u


def test_home_progress_has_the_app_shape(client, app_packs):
    u = _active_learner(client)
    d = client.get(f"{API}/learners/me/progress", params={"packId": "placement"}, headers=u.h()).json()["data"]
    assert len(d["calendar"]) == 126 and len(d["trend"]) == 6
    assert d["readiness"]["method"] == "readiness" and d["readiness"]["confidence"] == "low"
    assert {c["key"] for c in d["readiness"]["components"]} >= {"aptitude", "coding", "consistency"}
    assert d["mastery"] == [] and d["weak"] == [] and d["recent"] == []
    assert d["consistency"]["activeDaysLast7"] == 0 and d["formula"]["method"] == "readiness"


def test_today_plan_fits_the_minutes_and_only_uses_topics_with_content(client, app_packs):
    u = _active_learner(client)
    m = client.get(f"{API}/packs/placement/manifest", headers=u.h()).json()["data"]
    p = client.get(f"{API}/plans/today", params={"packId": "placement"}, headers=u.h()).json()["data"]
    assert p["dailyMinutes"] == 60 and 0 < p["totalMinutes"] <= 60 and p["items"]
    for item in p["items"]:
        assert f"{item['activityType']}:{item['nodeCode']}" in m["contentAvailability"]
        assert item["reason"]["code"] == "not_started" and item["status"] == "scheduled" and item["version"] == 1
    again = client.get(f"{API}/plans/today", params={"packId": "placement"}, headers=u.h()).json()["data"]
    assert again["id"] == p["id"]                                   # one plan per day
    first = p["items"][0]
    r = client.patch(f"{API}/plan-items/{first['id']}", headers=u.h(), json={"status": "skipped", "expectedVersion": 1})
    assert r.status_code == 200 and r.json()["data"]["status"] == "skipped" and r.json()["data"]["nodeCode"] == first["nodeCode"]
    r = client.patch(f"{API}/plan-items/{first['id']}", headers=u.h(), json={"status": "completed", "expectedVersion": 1})
    assert r.status_code == 409


def test_usage_meter_lists_the_pack_limits(client, app_packs):
    u = _active_learner(client)
    d = client.get(f"{API}/usage/me", params={"packId": "placement"}, headers=u.h()).json()["data"]
    counters = {c["feature"]: c for c in d["counters"]}
    assert counters["code_hints"]["limit"] == 10 and counters["code_hints"]["remaining"] == 10 and d["resetsAt"]


def test_another_learner_cannot_touch_my_plan_items(client, app_packs):
    a, b = _active_learner(client), _active_learner(client)
    item = client.get(f"{API}/plans/today", params={"packId": "placement"}, headers=a.h()).json()["data"]["items"][0]
    assert client.patch(f"{API}/plan-items/{item['id']}", headers=b.h(), json={"status": "skipped", "expectedVersion": 1}).status_code == 404


@pytest.mark.parametrize("name", ["placement", "school", "adult_english"])
def test_planner_follows_the_pack_rules(name):
    from app.modules.appapi.engine import generate_plan
    manifest, content = read_app_pack(APP_PACKS / name)
    available = set(content_availability(content))
    block = manifest["plan_templates"]
    for minutes in block["allowed_daily_minutes"]:
        tmpl = next(t for t in block["templates"] if t["minutes"] == minutes)
        p = generate_plan(manifest, {}, minutes, [], available)
        assert 0 < p["totalMinutes"] <= minutes and len(p["items"]) <= tmpl["max_items"]
        assert all(f"{i['activityType']}:{i['nodeCode']}" in available for i in p["items"])
        assert len({i["nodeCode"] for i in p["items"]}) == len(p["items"])     # no topic twice in a day
        if block.get("warmup_activity"):
            assert p["items"][0]["activityType"] == block["warmup_activity"]
    biggest = generate_plan(manifest, {}, max(block["allowed_daily_minutes"]), [], available)
    kinds = {i["activityType"] for i in biggest["items"]}
    if name == "placement":
        assert "code" in kinds                       # coding topics get coding problems, not quizzes
    if name == "adult_english":
        assert len(kinds) >= 3                       # the pack's mix rotates activity types


def test_planner_puts_rescheduled_and_weak_topics_first():
    from app.modules.appapi.engine import generate_plan
    manifest, content = read_app_pack(APP_PACKS / "placement")
    available = set(content_availability(content))
    topics = [t["code"] for t in manifest["taxonomy"] if t["type"] == "topic"
              and f"{manifest['plan_templates']['activity_for_domain'][t['parent_code']]}:{t['code']}" in available]
    weak, carried = topics[1], topics[2]
    mastery = {weak: {"node": weak, "value": 20, "attempts": 4, "confidence": "medium"}}
    p = generate_plan(manifest, mastery, 60, [carried], available)
    assert p["items"][0]["nodeCode"] == carried and p["items"][0]["reason"]["code"] == "rescheduled"
    assert p["items"][1]["nodeCode"] == weak and p["items"][1]["reason"] == {"code": "weak_topic", "node": weak, "mastery": 20}


def _start_assessment(client, u):
    m = client.get(f"{API}/packs/placement/manifest", headers=u.h()).json()["data"]
    r = client.post(f"{API}/assessments", headers=u.h(idem=True),
                    json={"packId": "placement", "templateId": m["assessment"]["templateId"], "clientTimezone": "Asia/Kolkata"})
    assert r.status_code == 201, r.text
    return r.json()["data"]


def _answers():
    _, content = read_app_pack(APP_PACKS / "placement")
    return {q["id"]: q for q in content["questions"]}


def test_assessment_round_trip_scores_with_the_answer_key(client, app_packs):
    u = _active_learner(client)
    a = _start_assessment(client, u)
    assert a["status"] == "in_progress" and a["expiresAt"] and a["items"] and a["lastSequence"] == 0
    assert all("answer" not in item and "explanation" not in item for item in a["items"])        # no key leaks
    assert client.post(f"{API}/assessments", headers=u.h(idem=True), json={
        "packId": "placement", "templateId": a["templateId"], "clientTimezone": "UTC"}).json()["error"]["details"]["reason"] == "active_attempt"
    key = _answers()
    first = a["items"][0]
    r = client.patch(f"{API}/assessments/{a['id']}/answers/{first['itemId']}", headers=u.h(), json={"answer": "zz", "clientSequence": 1})
    assert r.status_code == 422
    r = client.post(f"{API}/assessments/{a['id']}/submit", headers=u.h(idem=True))
    assert r.status_code == 422 and r.json()["error"]["details"]["unansweredItemIds"]
    seq = 0
    for i, item in enumerate(a["items"]):
        q = key[item["itemId"]]
        wrong = next(o["id"] for o in q["options"] if o["id"] != q["answer"])
        seq += 1
        r = client.patch(f"{API}/assessments/{a['id']}/answers/{item['itemId']}", headers=u.h(),
                         json={"answer": q["answer"] if i % 2 == 0 else wrong, "clientSequence": seq})
        assert r.status_code == 200, r.text
    stale = client.patch(f"{API}/assessments/{a['id']}/answers/{first['itemId']}", headers=u.h(), json={"answer": "a", "clientSequence": 1})
    assert stale.status_code == 409 and stale.json()["error"]["details"]["lastSequence"] == seq
    again = client.get(f"{API}/assessments/{a['id']}", headers=u.h()).json()["data"]
    assert again["lastSequence"] == seq and len(again["answers"]) == len(a["items"])
    r = client.post(f"{API}/assessments/{a['id']}/submit", headers=u.h(idem=True))
    assert r.status_code == 200, r.text
    rep = r.json()["data"]["report"]
    n = len(a["items"])
    assert rep["overall"] == {"correct": (n + 1) // 2, "total": n, "percent": round((n + 1) // 2 / n * 100)}
    assert rep["scoredBy"] == "answer_key" and rep["comparison"] is None
    assert client.post(f"{API}/assessments/{a['id']}/submit", headers=u.h(idem=True)).status_code == 409   # closed, scored once
    listed = client.get(f"{API}/assessments", params={"packId": "placement"}, headers=u.h()).json()
    assert listed["data"][0]["overallPercent"] == rep["overall"]["percent"]
    assert listed["meta"]["retake"]["attemptsUsed"] == 1 and listed["meta"]["retake"]["availableAt"]
    progress = client.get(f"{API}/learners/me/progress", params={"packId": "placement"}, headers=u.h()).json()["data"]
    assert progress["mastery"] and progress["readiness"]["score"] > 0                     # responses reached mastery
    r = client.post(f"{API}/assessments", headers=u.h(idem=True), json={"packId": "placement", "templateId": a["templateId"], "clientTimezone": "UTC"})
    assert r.status_code == 409 and r.json()["error"]["details"]["reason"] == "retake_too_soon"


def test_expired_assessment_is_scored_with_what_was_saved(client, app_packs):
    u = _active_learner(client)
    a = _start_assessment(client, u)
    owner_sql("UPDATE assessments SET expires_at=now()-interval '1 minute' WHERE id=$1", uuid.UUID(a["id"]))
    d = client.get(f"{API}/assessments/{a['id']}", headers=u.h()).json()["data"]
    assert d["status"] == "expired" and d["report"]["closedBy"] == "time_limit" and d["report"]["overall"]["correct"] == 0
    r = client.patch(f"{API}/assessments/{a['id']}/answers/{a['items'][0]['itemId']}", headers=u.h(), json={"answer": "a", "clientSequence": 1})
    assert r.status_code == 409 and r.json()["error"]["code"] == "ASSESSMENT_CLOSED"


def test_someone_elses_assessment_is_not_found(client, app_packs):
    a_user, b_user = _active_learner(client), _active_learner(client)
    a = _start_assessment(client, a_user)
    assert client.get(f"{API}/assessments/{a['id']}", headers=b_user.h()).status_code == 404
    assert client.get(f"{API}/assessments", params={"packId": "placement"}, headers=b_user.h()).json()["data"] == []


def test_changing_daily_minutes_recalculates_today_and_keeps_finished_work(client, app_packs):
    u = _active_learner(client)
    before = client.get(f"{API}/plans/today", params={"packId": "placement"}, headers=u.h()).json()["data"]
    first = before["items"][0]
    client.patch(f"{API}/plan-items/{first['id']}", headers=u.h(), json={"status": "completed", "expectedVersion": 1})
    assert client.patch(f"{API}/learners/me/packs/placement", headers=u.h(), json={"dailyMinutes": 30}).status_code == 200
    after = client.get(f"{API}/plans/today", params={"packId": "placement"}, headers=u.h()).json()["data"]
    assert after["id"] == before["id"] and after["dailyMinutes"] == 30 and after["templateId"] != before["templateId"]
    open_items = [i for i in after["items"] if i["status"] == "scheduled"]
    assert any(i["id"] == first["id"] and i["status"] == "completed" for i in after["items"])
    assert open_items and first["nodeCode"] not in {i["nodeCode"] for i in open_items}
    assert sum(i["minutes"] for i in open_items) <= 30


@pytest.mark.parametrize("band", ["13_15", "16_17", "18_24", "25_34", "35_44", "35_plus", "45_plus"])
def test_every_age_band_a_pack_offers_can_be_saved(client, band):
    u = make_user(client)
    assert client.patch(f"{API}/me", headers=u.h(), json={"ageBand": band}).status_code == 200


def test_every_pack_age_band_is_accepted_by_the_api():
    from app.core.fields import AGE_BANDS
    for name in ("placement", "school", "adult_english"):
        manifest, _ = read_app_pack(APP_PACKS / name)
        assert set(manifest["consent_requirements"].get("allowed_age_bands", [])) <= set(AGE_BANDS), name


@pytest.mark.parametrize("name", ["placement", "adult_english"])
def test_every_goal_and_daily_time_the_app_offers_activates(client, app_packs, name):
    manifest, _ = read_app_pack(APP_PACKS / name)
    band = manifest["consent_requirements"]["allowed_age_bands"][0]
    for goal in manifest["goal_types"]:
        for minutes in manifest["plan_templates"]["allowed_daily_minutes"]:
            u = make_user(client)
            if name not in {p["packId"] for p in client.get(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h()).json()["data"]}:
                enable_pack(u.tenant_id, name)
            assert client.patch(f"{API}/me", headers=u.h(), json={"displayName": "A", "ageBand": band}).status_code == 200
            m = client.get(f"{API}/packs/{name}/manifest", headers=u.h()).json()["data"]
            vals = {f["key"]: (f["options"][-1]["value"] if f["type"] == "select" else "x") for f in m["profileFields"]}
            r = client.post(f"{API}/learners/me/packs/{name}/activate", headers=u.h(idem=True), json={
                "goal": goal["id"], "dailyMinutes": minutes, "fields": vals, "consentVersion": m["consent"]["version"]})
            assert r.status_code == 201, (goal["id"], minutes, r.text)
            plan = client.get(f"{API}/plans/today", params={"packId": name}, headers=u.h()).json()["data"]
            assert plan["items"] and plan["totalMinutes"] <= minutes, (goal["id"], minutes, plan)
