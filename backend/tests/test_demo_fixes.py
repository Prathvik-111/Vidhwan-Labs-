"""Fixes found on the Render demo: guardian consent only for minors, the built-in code runner, website enquiries
in the admin console, and every workspace getting every self-serve pack (and its newest version)."""
import asyncio
import sys
import uuid

import pytest

from app.core import db
from app.core.config import get_settings
from app.modules.learning import local_runner

from .conftest import API, make_org_admin, make_user, owner_sql
from .test_app_activities import PLACEMENT, _start
from .test_app_contract import _active_learner, app_packs  # noqa: F401  (fixture)


def _activate_school(client, u, band):
    tid = uuid.UUID(u.tenant_id)
    owner_sql("INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) SELECT $1, id, true FROM pack_versions "
              "WHERE pack_id='school' AND status='published' ON CONFLICT DO NOTHING", tid)
    m = client.get(f"{API}/packs/school/manifest", headers=u.h()).json()["data"]
    assert client.patch(f"{API}/me", headers=u.h(), json={"displayName": "Learner", "ageBand": band}).status_code == 200
    assert client.post(f"{API}/consents", headers=u.h(idem=True), json={
        "packId": "school", "type": "profile", "version": m["consent"]["version"], "granted": True}).status_code == 201
    vals = {f["key"]: (f["options"][0]["value"] if f["type"] == "select" else "x") for f in m["profileFields"] if f["required"]}
    return client.post(f"{API}/learners/me/packs/school/activate", headers=u.h(idem=True), json={
        "goal": m["goalTypes"][0]["id"], "dailyMinutes": 20, "fields": vals, "consentVersion": m["consent"]["version"],
        "packVersion": m["version"]})


@pytest.mark.parametrize("band", ["18_24", "25_34", "35_44", "45_plus"])
def test_an_adult_can_add_the_school_pack_without_guardian_consent(client, app_packs, band):
    u = make_user(client)
    r = _activate_school(client, u, band)
    assert r.status_code == 201, r.text     # was 409 CONSENT_REQUIRED {guardian}, so onboarding looped on consent
    assert client.post(f"{API}/activities/quiz/start", headers=u.h(), json={"packId": "school"}).status_code == 201


def test_a_minor_still_needs_guardian_consent_recorded_by_an_organisation(client, app_packs):
    u = make_user(client)
    r = _activate_school(client, u, "13_15")
    assert r.status_code == 409 and r.json()["error"]["details"]["consentType"] == "guardian"


@pytest.mark.parametrize("name", ["placement", "adult_english", "school"])
def test_every_pack_is_open_to_every_adult_age_band(name):
    from app.modules.packs.app_format import read_app_pack
    from .test_app_contract import APP_PACKS
    manifest, _ = read_app_pack(APP_PACKS / name)
    assert {"18_24", "25_34", "35_44", "45_plus"} <= set(manifest["consent_requirements"]["allowed_age_bands"])


# ---- built-in code runner ------------------------------------------------------------------------------------

needs_root = pytest.mark.skipif(not local_runner.available(), reason="the built-in runner needs root to drop privileges")


@pytest.fixture
def local_runner_on(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "judge0_base_url", "")
    monkeypatch.setattr(s, "local_code_runner", True)


def _job(client, u, sid, kind, source, language):
    r = client.post(f"{API}/activities/code/{sid}/{kind}", headers=u.h(idem=True), json={"source": source, "language": language})
    assert r.status_code == 202, r.text
    job = r.json()["data"]["job"]
    for _ in range(600):
        if job["status"] not in ("queued", "running"):
            return job
        client.portal.call(asyncio.sleep, 0.1)
        job = client.get(f"{API}/code-jobs/{job['id']}", headers=u.h()).json()["data"]
    raise AssertionError(f"job still {job['status']}")


@needs_root
@pytest.mark.parametrize("language", ["python", "cpp", "java"])
def test_the_built_in_runner_judges_real_code(client, app_packs, local_runner_on, language):
    if not local_runner.supports(language):
        pytest.skip(f"{language} toolchain not installed")
    p = next(x for x in PLACEMENT["coding_problems"] if x["id"] == "two-sum")
    head = "".join(line + "\n" for line in p["starter"][language].splitlines()
                   if line.startswith(("#include", "import ", "using namespace")))
    u = _active_learner(client)
    s = _start(client, u, "code", problemId="two-sum")
    assert s["limits"]["network"] is (not local_runner.network_isolated())
    starter = _job(client, u, s["id"], "run", p["starter"][language], language)
    assert starter["status"] == "failed"
    sub = _job(client, u, s["id"], "submit", head + p["solution"][language], language)
    assert sub["status"] == "passed" and sub["result"] == {"passedCount": len(p["test_cases"]), "totalCount": len(p["test_cases"])}


@needs_root
def test_the_built_in_runner_contains_hostile_code(client, app_packs, local_runner_on):
    u = _active_learner(client)
    s = _start(client, u, "code", problemId="two-sum")
    loop = _job(client, u, s["id"], "run", "while True:\n    pass\n", "python")
    assert loop["status"] == "timed_out"
    secrets = _job(client, u, s["id"], "run", "print(open('/proc/1/environ').read())\n", "python")
    assert secrets["status"] == "failed" and "JWT_SECRET" not in str(secrets)


def test_the_built_in_runner_is_refused_in_production(monkeypatch):
    from app.core.config import Settings
    with pytest.raises(ValueError, match="LOCAL_CODE_RUNNER"):
        Settings(env="production", cookie_secure=True, local_code_runner=True, _env_file=None)


# ---- website enquiries ---------------------------------------------------------------------------------------

def _enquire(client, **extra):
    body = {"name": "Meera Rao", "email": f"meera-{uuid.uuid4().hex[:6]}@example.com", "organisation": "Rao College",
            "enquiryType": "student_training", "message": "We would like a placement bootcamp for 120 students.",
            "privacyAccepted": True, "phone": "+91 98765 43210", **extra}
    owner_sql("DELETE FROM rate_limits WHERE key LIKE 'enquiry:%'")
    r = client.post(f"{API}/public/enquiries", json=body)
    assert r.status_code == 202, r.text
    return body


def test_platform_admin_sees_and_triages_website_enquiries(client, admin):
    sent = _enquire(client)
    rows = client.get(f"{API}/admin/enquiries", headers=admin.h()).json()
    row = next(x for x in rows["data"] if x["email"] == sent["email"])
    assert row["status"] == "new" and row["enquiryType"] == "student_training" and row["organisation"] == "Rao College"
    assert row["message"] == sent["message"] and row["phone"] == sent["phone"] and rows["meta"]["counts"]["new"] >= 1
    r = client.patch(f"{API}/admin/enquiries/{row['id']}", headers=admin.h(), json={"status": "contacted"})
    assert r.status_code == 200
    contacted = client.get(f"{API}/admin/enquiries", params={"status": "contacted"}, headers=admin.h()).json()["data"]
    assert row["id"] in {x["id"] for x in contacted}
    assert client.patch(f"{API}/admin/enquiries/{row['id']}", headers=admin.h(), json={"status": "deleted"}).status_code == 422
    assert client.patch(f"{API}/admin/enquiries/{uuid.uuid4()}", headers=admin.h(), json={"status": "closed"}).status_code == 404


def test_only_platform_admins_can_read_enquiries(client, admin, app_packs):
    _enquire(client)
    learner, org_admin = make_user(client), make_org_admin(client, admin)
    for who in (learner, org_admin):
        assert client.get(f"{API}/admin/enquiries", headers=who.h()).status_code == 403
        assert client.patch(f"{API}/admin/enquiries/{uuid.uuid4()}", headers=who.h(), json={"status": "spam"}).status_code == 403

    async def visible(role):   # the database enforces it too (row-level security), not only the route
        async with db.tx(role=role) as conn:
            return await conn.fetchval("SELECT count(*) FROM corporate_enquiries")
    assert client.portal.call(visible, "tenant_admin") == 0
    assert client.portal.call(visible, "platform_admin") >= 1


# ---- pack sync -----------------------------------------------------------------------------------------------

def test_sync_gives_existing_personal_workspaces_every_pack(client, app_packs):
    u = make_user(client)
    tid = uuid.UUID(u.tenant_id)
    owner_sql("DELETE FROM tenant_packs tp USING pack_versions pv WHERE pv.id=tp.pack_version_id "
              "AND tp.tenant_id=$1 AND pv.pack_id <> 'placement'", tid)     # an account from before packs were added
    assert {p["packId"] for p in client.get(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h()).json()["data"]} == {"placement"}
    import subprocess, pathlib
    root = pathlib.Path(__file__).resolve().parents[1]
    for _ in range(2):   # idempotent
        out = subprocess.run([sys.executable, "scripts/sync_tenant_packs.py"], cwd=root, capture_output=True, text=True)
        assert out.returncode == 0, out.stderr
    packs = {p["packId"] for p in client.get(f"{API}/tenants/{u.tenant_id}/packs", headers=u.h()).json()["data"]}
    assert set(get_settings().personal_pack_list) <= packs


# ---- notifications -------------------------------------------------------------------------------------------

def _notes(client, u):
    body = client.get(f"{API}/notifications", headers=u.h()).json()
    return body["data"], body["meta"]["unreadCount"]


def test_platform_admins_are_notified_of_website_enquiries(client, admin):
    before = _notes(client, admin)[1]
    _enquire(client, name="Notify Me")
    rows, unread = _notes(client, admin)
    assert unread == before + 1
    top = rows[0]
    assert top["kind"] == "enquiry_received" and "Notify Me" in top["title"] and top["link"] == "/app/admin/enquiries"
    assert "placement bootcamp" not in str(top)                  # the public message itself is not copied
    assert client.post(f"{API}/notifications/{top['id']}/read", headers=admin.h()).json()["data"]["read"] is True
    assert _notes(client, admin)[1] == before
    assert client.post(f"{API}/notifications/read-all", headers=admin.h()).status_code == 200
    assert _notes(client, admin)[1] == 0


def test_learners_get_plan_and_results_notifications_and_only_their_own(client, app_packs):
    from .test_app_contract import _answers, _start_assessment
    u, other = _active_learner(client), make_user(client)
    rows, _ = _notes(client, u)
    assert rows and rows[0]["kind"] == "plan_ready"
    a = _start_assessment(client, u)
    key = _answers()
    for i, item in enumerate(a["items"], start=1):
        r = client.patch(f"{API}/assessments/{a['id']}/answers/{item['itemId']}", headers=u.h(),
                         json={"answer": key[item["itemId"]]["answer"], "clientSequence": i})
        assert r.status_code == 200, r.text
    assert client.post(f"{API}/assessments/{a['id']}/submit", headers=u.h(idem=True)).status_code == 200
    top = _notes(client, u)[0][0]
    assert top["kind"] == "results_ready" and top["link"] == f"/app/assessment/{a['id']}"
    mine = _notes(client, u)[0][0]["id"]
    assert client.post(f"{API}/notifications/{mine}/read", headers=other.h()).status_code == 404
    assert all(n["id"] != mine for n in _notes(client, other)[0])


def test_org_admins_are_notified_when_an_invite_is_accepted(client, admin):
    org = make_org_admin(client, admin)
    invite = client.post(f"{API}/tenants/{org.tenant_id}/invites", headers=org.h(), json={"role": "learner"}).json()["data"]
    joiner = make_user(client)
    assert client.post(f"{API}/invites/{invite['inviteToken']}/accept", headers=joiner.h()).status_code == 200
    rows, _ = _notes(client, org)
    assert rows[0]["kind"] == "member_joined" and rows[0]["link"] == "/app/admin/people"
    assert _notes(client, joiner)[0][0]["kind"] == "joined_organisation"
