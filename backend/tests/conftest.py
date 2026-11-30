"""Test harness: real FastAPI app + real Postgres (needs migrations applied; see README). Test-only secrets below."""
import asyncio
import json
import os
import pathlib
import uuid
from dataclasses import dataclass

os.environ.setdefault("DATABASE_URL", "postgresql://vidhwan_app:apppass@127.0.0.1:5432/vidhwan")
os.environ.setdefault("JWT_SECRET", "test-secret-test-secret-test-secret-123456")
os.environ.setdefault("PSEUDONYM_KEY", "pseudonym-key-for-tests")
os.environ.setdefault("DATA_ENCRYPTION_KEY", "S32pLLCllu4vmMGOjs4SnArzmmd09CdDOyEOB9KzHo4=")  # TEST ONLY
os.environ.setdefault("COOKIE_SECURE", "false")
os.environ.setdefault("RL_SIGNUP_PER_HOUR", "100000")
os.environ.setdefault("RL_LOGIN_IP_PER_5MIN", "100000")
os.environ.setdefault("RL_EMAIL_IP_PER_HOUR", "100000")     # every test request comes from the same client IP
os.environ.setdefault("RL_OTP_VERIFY_IP_PER_15MIN", "100000")
os.environ.setdefault("MAIL_SERVICE_URL", "")               # real delivery is replaced by the `mail` fixture
os.environ.setdefault("AI_MODEL_ECONOMY", "test-model")
OWNER_DSN = os.environ.get("OWNER_DATABASE_URL", "postgresql://postgres:pgpass@127.0.0.1:5432/vidhwan")

import asyncpg  # noqa: E402
import pytest  # noqa: E402
import yaml  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

API = "/api/v1"
PW = "correct-horse-battery"
PACK_DIR = pathlib.Path(__file__).resolve().parent.parent / "packs" / "placement_engineering"
SAMPLE_Q = json.loads((PACK_DIR / "questions" / "sample.json").read_text())
ANSWERS = {q["prompt"]: q["answer"] for q in SAMPLE_Q}


def owner_sql(sql: str, *args):
    """Superuser connection: bypasses RLS on purpose, to inspect/arrange data independently of the app."""
    async def _go():
        c = await asyncpg.connect(OWNER_DSN)
        try:
            return await c.fetch(sql, *args)
        finally:
            await c.close()
    return asyncio.run(_go())


@dataclass
class User:
    email: str
    token: str
    user_id: str
    tenant_id: str
    membership_id: str

    def h(self, tenant=None, idem=False):
        h = {"Authorization": f"Bearer {self.token}", "X-Tenant-Id": tenant or self.tenant_id}
        if idem:
            h["Idempotency-Key"] = uuid.uuid4().hex
        return h


def login(c, email, password=PW) -> str:
    r = c.post(f"{API}/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["data"]["accessToken"]


def mark_verified(email: str) -> None:
    """Shortcut for tests that are not about email verification (that flow is covered in test_email_auth.py)."""
    owner_sql("UPDATE users SET email_verified_at=now() WHERE email_normalized=$1", email.lower())


def signup_verified(c, email: str, password: str = PW):
    r = c.post(f"{API}/auth/signup", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    mark_verified(email)
    return r


def make_user(c, prefix="u", invite=None) -> User:
    email = f"{prefix}-{uuid.uuid4().hex[:10]}@example.com"
    body = {"email": email, "password": PW}
    if invite:
        body["inviteToken"] = invite
    r = c.post(f"{API}/auth/signup", json=body)
    assert r.status_code == 201, r.text
    mark_verified(email)
    tok = login(c, email)
    c.cookies.clear()   # the shared test client must not carry one user's refresh cookie to another
    me = c.get(f"{API}/me", headers={"Authorization": f"Bearer {tok}"}).json()["data"]
    mem = next(m for m in me["memberships"] if m["tenantId"] == me["activeTenantId"])
    return User(email, tok, me["id"], me["activeTenantId"], mem["membershipId"])


class MailCapture:
    """Replaces the Nodemailer service in tests: records (template, to, data) instead of sending."""
    def __init__(self):
        self.sent: list[tuple[str, str, dict]] = []

    async def __call__(self, template, to, data):
        self.sent.append((template, to, data))

    def to(self, email, template=None):
        return [(t, d) for t, addr, d in self.sent if addr == email and (template is None or t == template)]


@pytest.fixture(scope="session")
def mail():
    from app.core import mailer
    capture = MailCapture()
    mailer.set_sender(capture)
    yield capture
    mailer.set_sender(None)


@pytest.fixture(scope="session")
def client(mail):
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def admin(client):
    from scripts.create_platform_admin import create_platform_admin
    email = f"admin-{uuid.uuid4().hex[:8]}@example.com"
    client.portal.call(create_platform_admin, email, PW)   # runs on the app's own event loop
    tok = login(client, email)
    client.cookies.clear()
    me = client.get(f"{API}/me", headers={"Authorization": f"Bearer {tok}"}).json()["data"]
    return User(email, tok, me["id"], me["activeTenantId"], me["memberships"][0]["membershipId"])


@pytest.fixture(scope="session")
def pack(client, admin):
    manifest = yaml.safe_load((PACK_DIR / "manifest.yaml").read_text())
    r = client.post(f"{API}/admin/packs/publish", json={"manifest": manifest, "questions": SAMPLE_Q}, headers=admin.h(idem=True))
    assert r.status_code in (201, 409), r.text   # 409 = already published by an earlier run (immutable)
    return manifest


def make_org_admin(c, admin, prefix="orgadm") -> User:
    """A tenant admin of a fresh organisation (created by the platform admin and joined by invite)."""
    r = c.post(f"{API}/tenants", headers=admin.h(), json={"name": f"Org {uuid.uuid4().hex[:6]}", "type": "college"})
    assert r.status_code in (200, 201), r.text
    tid = r.json()["data"]["id"]
    r = c.post(f"{API}/tenants/{tid}/invites", headers=admin.h(tenant=tid), json={"role": "tenant_admin"})
    assert r.status_code in (200, 201), r.text
    return make_user(c, prefix, invite=r.json()["data"]["inviteToken"])


def enable_pack(tenant_id: str, pack_id: str = "placement_engineering") -> None:
    """Operator action: self-signup users are learners in their personal workspace and cannot enable packs."""
    owner_sql("INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) SELECT $1::uuid, id, true FROM pack_versions "
              "WHERE pack_id=$2 AND status='published' ORDER BY published_at DESC LIMIT 1 "
              "ON CONFLICT (tenant_id,pack_version_id) DO UPDATE SET enabled=true", uuid.UUID(tenant_id), pack_id)


def activate_pack(c, u: User, minutes=60):
    enable_pack(u.tenant_id)
    r = c.post(f"{API}/learners/me/packs/placement_engineering/activate", headers=u.h(idem=True),
               json={"goal": "get_placed", "dailyMinutes": minutes, "fields": {"target_role": "Backend"}})
    assert r.status_code == 201, r.text
    return r.json()["data"]


def take_assessment(c, u: User):
    """Start, answer every question correctly except every 3rd, submit. Returns (assessment dict, report)."""
    r = c.post(f"{API}/assessments", headers=u.h(idem=True),
               json={"packId": "placement_engineering", "templateId": "baseline", "clientTimezone": "Asia/Kolkata"})
    assert r.status_code == 201, r.text
    a = r.json()["data"]
    for n, it in enumerate(a["items"]):
        right = ANSWERS[it["prompt"]["text"]]
        ans = right if n % 3 else (right + 1) % len(it["prompt"]["options"])
        rr = c.patch(f"{API}/assessments/{a['id']}/answers/{it['id']}", headers=u.h(), json={"answer": ans, "clientSequence": 1})
        assert rr.status_code == 200, rr.text
    r = c.post(f"{API}/assessments/{a['id']}/submit", headers=u.h(idem=True))
    assert r.status_code == 200, r.text
    return a, r.json()["data"]


@pytest.fixture
def learner(client, pack):
    u = make_user(client, "learner")
    activate_pack(client, u)
    return u
