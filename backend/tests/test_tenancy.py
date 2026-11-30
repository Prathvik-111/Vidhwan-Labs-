import asyncio
import os
import uuid

import asyncpg
import pytest

from .conftest import ANSWERS, API, activate_pack, make_org_admin, make_user, owner_sql, take_assessment

APP_DSN = os.environ["DATABASE_URL"]


def _cohort(c, admin_user, name=None):
    r = c.post(f"{API}/tenants/{admin_user.tenant_id}/cohorts", headers=admin_user.h(idem=True),
               json={"name": name or f"Class {uuid.uuid4().hex[:6]}"})
    assert r.status_code == 201, r.text
    return r.json()["data"]["id"]


def test_user_cannot_enter_or_read_another_tenant(client, admin):
    a, b = make_org_admin(client, admin, "ta"), make_org_admin(client, admin, "tb")
    cid = _cohort(client, a)
    assert [x["id"] for x in client.get(f"{API}/tenants/{a.tenant_id}/cohorts", headers=a.h()).json()["data"]] == [cid]
    # B asks to act inside A's tenant: same 404 as an unknown tenant (no existence leak)
    r = client.get(f"{API}/tenants/{a.tenant_id}/cohorts", headers=b.h(tenant=a.tenant_id))
    assert r.status_code == 404
    r = client.get(f"{API}/tenants/{uuid.uuid4()}/cohorts", headers=b.h(tenant=str(uuid.uuid4())))
    assert r.status_code == 404
    # B's own context but A's tenant id in the path
    assert client.get(f"{API}/tenants/{a.tenant_id}", headers=b.h()).status_code == 404
    assert client.get(f"{API}/tenants", headers=b.h()).json()["data"][0]["id"] == b.tenant_id
    assert len(client.get(f"{API}/tenants", headers=b.h()).json()["data"]) == 1


def test_client_supplied_tenant_id_in_body_is_ignored(client, admin):
    a, b = make_org_admin(client, admin, "ta"), make_org_admin(client, admin, "tb")
    r = client.post(f"{API}/tenants/{a.tenant_id}/cohorts", headers=a.h(idem=True), json={"name": "Mine", "tenantId": b.tenant_id})
    assert r.status_code == 422      # unknown field rejected outright


def test_database_rls_blocks_cross_tenant_even_with_raw_sql(client, admin):
    """Talk to Postgres directly as the app role: the DATABASE refuses, independent of any API code."""
    a, b = make_org_admin(client, admin, "ra"), make_org_admin(client, admin, "rb")
    ca, cb = _cohort(client, a), _cohort(client, b)

    async def go():
        conn = await asyncpg.connect(APP_DSN)
        try:
            async def ctx(tenant, role="tenant_admin"):
                await conn.execute("SELECT set_config('app.tenant_id',$1,false), set_config('app.actor_id',$2,false), "
                                   "set_config('app.role',$3,false)", tenant, a.user_id, role)
            await ctx("")                                                    # no context => sees nothing
            assert await conn.fetchval("SELECT count(*) FROM cohorts") == 0
            await ctx(a.tenant_id)
            ids = {str(r["id"]) for r in await conn.fetch("SELECT id FROM cohorts")}
            assert ca in ids and cb not in ids
            with pytest.raises(asyncpg.PostgresError):                       # write into B's tenant while in A's context
                await conn.execute("INSERT INTO cohorts(tenant_id,name) VALUES($1,'evil')", uuid.UUID(b.tenant_id))
            assert await conn.fetchval("UPDATE cohorts SET name='hacked' WHERE id=$1 RETURNING 1", uuid.UUID(cb)) is None
            assert await conn.fetchval("SELECT count(*) FROM audit_events WHERE tenant_id=$1", uuid.UUID(b.tenant_id)) == 0
            with pytest.raises(asyncpg.PostgresError):                       # audit log is append-only for the app role
                await conn.execute("DELETE FROM audit_events")
            with pytest.raises(asyncpg.PostgresError):
                await conn.execute("UPDATE ai_usage_logs SET cost=0")
        finally:
            await conn.close()
    asyncio.run(go())
    assert owner_sql("SELECT name FROM cohorts WHERE id=$1", uuid.UUID(cb))[0]["name"] != "hacked"


def test_composite_fk_blocks_cross_tenant_links(client, admin):
    """Even a privileged writer cannot link a cohort in tenant A to a membership of tenant B."""
    a, b = make_org_admin(client, admin, "fa"), make_org_admin(client, admin, "fb")
    ca = _cohort(client, a)
    async def go():
        conn = await asyncpg.connect(APP_DSN)
        try:
            await conn.execute("SELECT set_config('app.tenant_id',$1,false), set_config('app.role','system',false)", a.tenant_id)
            with pytest.raises(asyncpg.PostgresError):
                await conn.execute("INSERT INTO cohort_memberships(tenant_id,cohort_id,membership_id,cohort_role) VALUES($1,$2,$3,'learner')",
                                   uuid.UUID(a.tenant_id), uuid.UUID(ca), uuid.UUID(b.membership_id))
        finally:
            await conn.close()
    asyncio.run(go())


def test_platform_admin_can_enter_any_tenant_and_it_is_audited(client, admin):
    u = make_user(client, "pa")
    r = client.get(f"{API}/tenants/{u.tenant_id}", headers=admin.h(tenant=u.tenant_id))
    assert r.status_code == 200 and r.json()["data"]["id"] == u.tenant_id
    rows = owner_sql("SELECT action FROM audit_events WHERE tenant_id=$1 AND actor_id=$2 AND action='platform_admin.access'",
                     uuid.UUID(u.tenant_id), uuid.UUID(admin.user_id))
    assert rows
    assert client.get(f"{API}/admin/packs/x/versions", headers=u.h()).status_code in (404, 422)
    assert client.post(f"{API}/admin/packs/validate", headers=u.h(), json={"manifest": {}}).status_code == 403   # not admin


def test_roles_learner_cannot_run_admin_actions(client, admin, pack):
    """College tenant: learner is forbidden from admin routes; tenant admin is not a platform admin."""
    r = client.post(f"{API}/tenants", headers=admin.h(), json={"name": f"College {uuid.uuid4().hex[:6]}", "type": "college"})
    assert r.status_code == 201
    tid = r.json()["data"]["id"]
    inv = client.post(f"{API}/tenants/{tid}/invites", headers=admin.h(tenant=tid), json={"role": "learner"}).json()["data"]["inviteToken"]
    learner = make_user(client, "stud", invite=inv)
    assert learner.tenant_id == tid
    assert client.post(f"{API}/tenants/{tid}/cohorts", headers=learner.h(idem=True), json={"name": "x"}).status_code == 403
    assert client.get(f"{API}/admin/usage", headers=learner.h()).status_code == 403
    assert client.get(f"{API}/admin/audit-events", headers=learner.h()).status_code == 403
    assert client.post(f"{API}/tenants", headers=learner.h(), json={"name": "Z", "type": "college"}).status_code == 403
    # an invite is single-use
    r = client.post(f"{API}/auth/signup", json={"email": f"x{uuid.uuid4().hex[:6]}@example.com", "password": "correct-horse-battery", "inviteToken": inv})
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_INVITE"


def test_coach_sees_only_assigned_learners_via_database_rls(client, admin, pack):
    r = client.post(f"{API}/tenants", headers=admin.h(), json={"name": f"College {uuid.uuid4().hex[:6]}", "type": "college"})
    tid = r.json()["data"]["id"]
    inv = lambda role, extra=None: client.post(f"{API}/tenants/{tid}/invites", headers=admin.h(tenant=tid),
                                               json={"role": role, **(extra or {})}).json()["data"]["inviteToken"]
    tadmin = make_user(client, "tadm", invite=inv("tenant_admin"))
    cohort_id = _cohort(client, tadmin)
    coach_yes = make_user(client, "coachA", invite=inv("coach", {"cohortId": cohort_id}))
    coach_no = make_user(client, "coachB", invite=inv("coach"))
    student = make_user(client, "stu", invite=inv("learner", {"cohortId": cohort_id}))
    other_student = make_user(client, "stu2", invite=inv("learner"))
    assert client.post(f"{API}/tenants/{tid}/packs", headers=tadmin.h(), json={"packId": "placement_engineering"}).status_code == 201
    for s in (student, other_student):
        r = client.post(f"{API}/learners/me/packs/placement_engineering/activate", headers=s.h(idem=True),
                        json={"goal": "get_placed", "dailyMinutes": 60})
        assert r.status_code == 201, r.text
        take_assessment(client, s)
    pid = lambda s: owner_sql("SELECT p.id FROM learner_pack_profiles p WHERE p.membership_id=$1", uuid.UUID(s.membership_id))[0]["id"]
    q = lambda who, s: client.get(f"{API}/mastery", params={"packId": "placement_engineering", "profileId": str(pid(s))}, headers=who.h())
    assert q(coach_yes, student).status_code == 200 and q(coach_yes, student).json()["data"]["nodes"]
    assert q(coach_yes, other_student).status_code == 404         # same tenant, not in coach's cohort
    assert q(coach_no, student).status_code == 404                # coach with no cohort
    assert q(tadmin, student).status_code == 404                  # tenant admins get aggregates, not raw learner data
    assert q(student, student).status_code == 200                 # owner
    assert q(student, other_student).status_code == 404           # another learner
    assert q(admin, student).status_code in (200, 404)            # platform admin must switch tenant explicitly
    assert client.get(f"{API}/mastery", params={"packId": "placement_engineering", "profileId": str(pid(student))},
                      headers=admin.h(tenant=tid)).status_code == 200
    # coaches list only their cohorts
    assert [c["id"] for c in client.get(f"{API}/tenants/{tid}/cohorts", headers=coach_yes.h()).json()["data"]] == [cohort_id]
    assert client.get(f"{API}/tenants/{tid}/cohorts", headers=coach_no.h()).json()["data"] == []
