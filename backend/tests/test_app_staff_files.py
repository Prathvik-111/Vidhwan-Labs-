"""Coach-app resume review, coach console and admin console on the real backend (ADR 12 slice 4)."""
import uuid

from .conftest import API, make_user, owner_sql
from .test_app_contract import _active_learner, app_packs  # noqa: F401  (fixture)


def _pdf(text: str) -> bytes:
    """A minimal, valid one-page PDF whose text pypdf can extract."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return out


def _upload(client, u, data: bytes, name="resume.pdf", mime="application/pdf"):
    r = client.post(f"{API}/files/upload-init", headers=u.h(), json={"packId": "placement", "fileName": name, "mime": mime, "sizeBytes": len(data)})
    assert r.status_code == 201, r.text
    d = r.json()["data"]
    assert d["upload"]["url"] == f"/files/{d['file']['id']}/content" and d["file"]["scanStatus"] == "signing"
    r = client.put(f"{API}{d['upload']['url']}", headers={**u.h(), "Content-Type": "application/octet-stream"}, content=data)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def test_resume_upload_scan_review_and_delete(client, app_packs):
    u = _active_learner(client)
    text = "Education B Tech CSE 2027 Projects built a library app in Python and SQL with Git"
    f = _upload(client, u, _pdf(text))
    assert f["scanStatus"] == "clean" and f["analysis"] is None
    stored = owner_sql("SELECT storage_key FROM learner_files WHERE id=$1", uuid.UUID(f["id"]))[0]["storage_key"]
    assert stored.startswith("enc/")                                     # encrypted at rest
    r = client.post(f"{API}/files/{f['id']}/review", headers=u.h(), json={"jobDescription": "Backend developer Python Docker"})
    a = r.json()["data"]["analysis"]
    assert r.status_code == 200 and "java" in a["missing_skills"] and "docker" in a["keyword_gaps"] and a["createdAt"]
    listed = client.get(f"{API}/files", headers=u.h()).json()["data"]
    assert listed[0]["id"] == f["id"] and listed[0]["analysis"]["missing_skills"]
    other = _active_learner(client)
    assert client.get(f"{API}/files/{f['id']}", headers=other.h()).status_code == 404
    assert client.delete(f"{API}/files/{f['id']}", headers=u.h()).status_code == 204
    assert client.get(f"{API}/files", headers=u.h()).json()["data"] == []


def test_upload_rejects_wrong_type_size_and_fake_pdf(client, app_packs):
    u = _active_learner(client)
    r = client.post(f"{API}/files/upload-init", headers=u.h(), json={"packId": "placement", "fileName": "cv.docx", "mime": "application/pdf", "sizeBytes": 10})
    assert r.status_code == 422 and r.json()["error"]["fieldErrors"]["mime"] == "unsupported_type"
    r = client.post(f"{API}/files/upload-init", headers=u.h(), json={"packId": "placement", "fileName": "cv.pdf", "mime": "application/pdf", "sizeBytes": 3_000_000})
    assert r.status_code == 422 and r.json()["error"]["fieldErrors"]["sizeBytes"] == "too_large"
    f = _upload(client, u, b"MZ this is not a pdf at all, it is an executable....")
    assert f["scanStatus"] == "rejected" and f["rejectReason"] == "not_pdf"
    assert client.post(f"{API}/files/{f['id']}/review", headers=u.h(), json={}).status_code == 409


def _org(client):
    """A college with a coach, a cohort with one active learner, and a second coach with no cohort."""
    admin = make_user(client, "orgadmin")
    tid = uuid.UUID(admin.tenant_id)
    owner_sql("UPDATE tenants SET type='college', name=$2 WHERE id=$1", tid, f"College {uuid.uuid4().hex[:6]}")
    owner_sql("UPDATE memberships SET role='tenant_admin' WHERE tenant_id=$1", tid)
    owner_sql("INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) SELECT $1, id, true FROM pack_versions "
              "WHERE pack_id='placement' AND status='published' ON CONFLICT DO NOTHING", tid)

    def member(role, prefix):
        r = client.post(f"{API}/tenants/{tid}/invites", headers=admin.h(), json={"role": role})
        assert r.status_code == 201, r.text
        return make_user(client, prefix, invite=r.json()["data"]["inviteToken"])
    coach, idle_coach, learner = member("coach", "coach"), member("coach", "coach2"), member("learner", "lrn")
    for u in (coach, idle_coach, learner):
        u.tenant_id = str(tid)
    r = client.post(f"{API}/tenants/{tid}/cohorts", headers=admin.h(idem=True), json={"name": "CSE 2027", "enabledPacks": ["placement"]})
    cid = r.json()["data"]["id"]
    for u, role in ((coach, "coach"), (learner, "learner")):
        assert client.post(f"{API}/cohorts/{cid}/members", headers=admin.h(), json={"userId": u.user_id, "role": role}).status_code == 201
    m = client.get(f"{API}/packs/placement/manifest", headers=learner.h()).json()["data"]
    client.patch(f"{API}/me", headers=learner.h(), json={"displayName": "Arjun", "ageBand": "18_24"})
    vals = {f["key"]: (f["options"][0]["value"] if f["type"] == "select" else "x") for f in m["profileFields"] if f["required"]}
    assert client.post(f"{API}/learners/me/packs/placement/activate", headers=learner.h(idem=True), json={
        "goal": "get_placed", "dailyMinutes": 60, "fields": vals, "consentVersion": m["consent"]["version"]}).status_code == 201
    s = client.post(f"{API}/activities/quiz/start", headers=learner.h(), json={"packId": "placement"}).json()["data"]
    for it in s["items"]:
        client.post(f"{API}/activities/quiz/{s['id']}/answer", headers=learner.h(), json={"itemId": it["itemId"], "answer": it["options"][0]["id"], "wantExplanation": False})
    return admin, coach, idle_coach, learner, cid


def test_coach_sees_only_assigned_cohorts_and_exports_csv(client, app_packs):
    admin, coach, idle, learner, cid = _org(client)
    cohorts = client.get(f"{API}/coach/cohorts", headers=coach.h()).json()["data"]
    assert [c["id"] for c in cohorts] == [cid] and cohorts[0]["learnerCount"] == 1 and "placement" in cohorts[0]["packs"]
    s = client.get(f"{API}/coach/cohorts/{cid}/summary", params={"packId": "placement"}, headers=coach.h()).json()["data"]
    assert s["learnerCount"] == 1 and s["learners"][0]["displayName"] == "Arjun" and s["leaderboard"] is False
    assert any(t["learners"] == 1 for t in s["topicAverages"]) and "_mastery" not in str(s)
    assert client.get(f"{API}/coach/cohorts", headers=idle.h()).json()["data"] == []
    assert client.get(f"{API}/coach/cohorts/{cid}/summary", headers=idle.h()).status_code == 404     # not their cohort
    assert client.get(f"{API}/coach/cohorts", headers=learner.h()).status_code == 403
    r = client.post(f"{API}/coach/reports/export", headers=coach.h(), json={"cohortId": cid, "packId": "placement", "format": "csv"})
    e = r.json()["data"]["export"]
    assert r.status_code == 202 and e["status"] == "ready" and e["downloadUrl"].startswith("data:text/csv") and "Arjun" in e["downloadUrl"]
    assert client.get(f"{API}/exports/{e['id']}", headers=coach.h()).json()["data"]["downloadUrl"] == e["downloadUrl"]
    assert client.get(f"{API}/exports/{e['id']}", headers=admin.h()).status_code == 404               # only the requester
    raw = str(owner_sql("SELECT scope_json FROM export_jobs WHERE id=$1", uuid.UUID(e["id"]))[0]["scope_json"])
    assert "Arjun" not in raw                                                                          # encrypted at rest


def test_tenant_admin_console_is_scoped_to_their_tenant(client, app_packs):
    admin, coach, idle, learner, cid = _org(client)
    tenants = client.get(f"{API}/admin/tenants", headers=admin.h()).json()["data"]
    assert len(tenants) == 1 and tenants[0]["learnerCount"] == 1 and tenants[0]["cohortCount"] == 1 and "placement" in tenants[0]["enabledPacks"]
    packs = {p["packId"]: p for p in client.get(f"{API}/admin/packs", headers=admin.h()).json()["data"]}
    assert packs["placement"]["enabledForTenant"] and packs["placement"]["versions"][0]["status"] == "published"
    r = client.post(f"{API}/admin/tenants/{admin.tenant_id}/packs/school", headers=admin.h(), json={"enabled": True})
    assert r.status_code == 200 and "school" in r.json()["data"]["enabledPacks"]
    assert client.post(f"{API}/admin/tenants/{uuid.uuid4()}/packs/school", headers=admin.h(), json={"enabled": True}).status_code == 404
    assert client.patch(f"{API}/admin/tenants/{admin.tenant_id}", headers=admin.h(), json={"status": "suspended"}).status_code == 403
    assert client.post(f"{API}/admin/packs/placement/versions/1.0.0/status", headers=admin.h(), json={"status": "retired"}).status_code == 403
    usage = client.get(f"{API}/admin/usage", params={"days": 7}, headers=admin.h()).json()["data"]
    assert usage["windowDays"] == 7 and usage["budgets"][0]["flag"] == "no_budget" and len(usage["projections"]) == 3
    audit = client.get(f"{API}/admin/audit", params={"limit": 2}, headers=admin.h()).json()
    assert len(audit["data"]) == 2 and audit["meta"]["nextCursor"]
    nxt = client.get(f"{API}/admin/audit", params={"limit": 2, "cursor": audit["meta"]["nextCursor"]}, headers=admin.h()).json()["data"]
    assert {r["id"] for r in nxt}.isdisjoint({r["id"] for r in audit["data"]})
    assert client.get(f"{API}/admin/audit", params={"cursor": "nope"}, headers=admin.h()).status_code == 400
    assert client.get(f"{API}/admin/tenants", headers=coach.h()).status_code == 403


def test_admin_invites_by_email_and_an_existing_account_can_accept(client, mail, app_packs):
    from app.core import mailer
    admin, coach, idle, learner, cid = _org(client)
    tid = admin.tenant_id
    # someone who signed up on their own first (personal workspace)
    student = make_user(client, "selfsignup")
    r = client.post(f"{API}/tenants/{tid}/invites", headers=admin.h(), json={"role": "learner", "email": student.email, "cohortId": cid})
    d = r.json()["data"]
    assert r.status_code == 201 and d["emailSent"] and d["inviteUrl"].endswith(f"/invite/{d['inviteToken']}")
    client.portal.call(mailer.drain)
    sent = mail.to(student.email, "invite")
    assert sent and sent[-1][1]["link"] == d["inviteUrl"] and sent[-1][1]["role"] == "learner" and sent[-1][1]["expiresDays"] == 7
    assert client.get(f"{API}/invites/{d['inviteToken']}").json()["data"]["role"] == "learner"
    # an invite addressed to someone else is refused, like a bad link
    other = make_user(client, "other")
    assert client.post(f"{API}/invites/{d['inviteToken']}/accept", headers=other.h()).json()["error"]["code"] == "INVALID_INVITE"
    r = client.post(f"{API}/invites/{d['inviteToken']}/accept", headers=student.h())
    assert r.status_code == 200 and r.json()["data"]["tenantId"] == tid, r.text
    roles = {m["tenantId"]: m["role"] for m in client.get(f"{API}/me", headers=student.h()).json()["data"]["memberships"]}
    assert roles[tid] == "learner" and roles[student.tenant_id] == "learner"          # keeps their personal workspace
    members = client.get(f"{API}/cohorts/{cid}/members", headers=admin.h()).json()["data"]
    assert {m["userId"] for m in members} >= {student.user_id, learner.user_id, coach.user_id}
    assert client.post(f"{API}/invites/{d['inviteToken']}/accept", headers=student.h()).json()["error"]["code"] == "INVALID_INVITE"  # used
    again = client.post(f"{API}/tenants/{tid}/invites", headers=admin.h(), json={"role": "learner"}).json()["data"]
    r = client.post(f"{API}/invites/{again['inviteToken']}/accept", headers=student.h())
    assert r.status_code == 409 and r.json()["error"]["details"]["reason"] == "already_member"


def test_people_endpoints_are_admin_only_and_tenant_scoped(client, app_packs):
    admin, coach, idle, learner, cid = _org(client)
    assert client.post(f"{API}/tenants/{admin.tenant_id}/invites", headers=coach.h(), json={"role": "learner"}).status_code == 403
    assert client.get(f"{API}/cohorts/{cid}/members", headers=coach.h()).status_code == 403
    outsider, *_ = _org(client)
    assert client.get(f"{API}/cohorts/{cid}/members", headers=outsider.h()).status_code == 404
    assert client.post(f"{API}/tenants/{admin.tenant_id}/invites", headers=outsider.h(), json={"role": "learner"}).status_code == 404
    r = client.post(f"{API}/tenants/{admin.tenant_id}/invites", headers=admin.h(), json={"role": "learner", "cohortId": str(uuid.uuid4())})
    assert r.status_code == 422 and r.json()["error"]["fieldErrors"]["cohortId"] == "invalid"
    assert client.post(f"{API}/tenants/{admin.tenant_id}/invites", headers=admin.h(), json={"role": "owner"}).status_code == 422
    solo = make_user(client, "solo")                                       # a personal workspace cannot invite people
    owner_sql("UPDATE memberships SET role='tenant_admin' WHERE tenant_id=$1", uuid.UUID(solo.tenant_id))
    assert client.post(f"{API}/tenants/{solo.tenant_id}/invites", headers=solo.h(), json={"role": "learner"}).status_code == 404


def test_invites_to_a_suspended_organisation_stop_working(client, app_packs):
    admin, *_ = _org(client)
    token = client.post(f"{API}/tenants/{admin.tenant_id}/invites", headers=admin.h(), json={"role": "learner"}).json()["data"]["inviteToken"]
    owner_sql("UPDATE tenants SET status='suspended' WHERE id=$1", uuid.UUID(admin.tenant_id))
    assert client.get(f"{API}/invites/{token}").status_code == 400
    r = client.post(f"{API}/auth/signup", json={"email": f"late-{uuid.uuid4().hex[:6]}@example.com", "password": "Correct-Horse-41", "inviteToken": token})
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_INVITE"
    someone = make_user(client, "late")
    assert client.post(f"{API}/invites/{token}/accept", headers=someone.h()).status_code == 400
