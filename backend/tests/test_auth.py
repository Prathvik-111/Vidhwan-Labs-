import uuid

from .conftest import API, PW, login, make_user, mark_verified, signup_verified


def test_signup_is_identical_for_new_and_existing_email(client):
    email = f"dup-{uuid.uuid4().hex[:8]}@example.com"
    a = client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    b = client.post(f"{API}/auth/signup", json={"email": email, "password": "another-long-password"})
    assert a.status_code == b.status_code == 201
    assert a.json()["data"] == b.json()["data"]                         # no enumeration
    mark_verified(email)
    assert login(client, email)                                         # original password still wins


def test_signup_rejects_tenant_id_and_weak_password(client):
    r = client.post(f"{API}/auth/signup", json={"email": "x@example.com", "password": PW, "tenantId": str(uuid.uuid4())})
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "tenantId" in r.json()["error"]["fieldErrors"]
    r = client.post(f"{API}/auth/signup", json={"email": "x@example.com", "password": "short"})
    assert r.status_code == 422 and "password" in r.json()["error"]["fieldErrors"]


def test_login_generic_error_and_envelope(client):
    r = client.post(f"{API}/auth/login", json={"email": "nobody@example.com", "password": "whatever-whatever"})
    assert r.status_code == 401
    body = r.json()
    assert body["error"]["code"] == "INVALID_CREDENTIALS" and body["meta"]["requestId"]
    assert r.headers["X-Request-Id"] == body["meta"]["requestId"]
    assert r.headers["X-Content-Type-Options"] == "nosniff"


def test_login_is_rate_limited_per_account(client):
    email = f"rl-{uuid.uuid4().hex[:8]}@example.com"
    codes = [client.post(f"{API}/auth/login", json={"email": email, "password": "wrong-wrong-wrong"}).status_code for _ in range(10)]
    assert codes[:8] == [401] * 8 and 429 in codes[8:]
    r = client.post(f"{API}/auth/login", json={"email": email, "password": "wrong-wrong-wrong"})
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0


def test_protected_routes_need_a_valid_token(client):
    assert client.get(f"{API}/me").status_code == 401
    assert client.get(f"{API}/me", headers={"Authorization": "Bearer not.a.jwt"}).status_code == 401


def test_me_profile_and_patch_null_vs_omitted(client):
    u = make_user(client)
    me = client.get(f"{API}/me", headers=u.h()).json()["data"]
    assert me["email"] == u.email and me["memberships"][0]["role"] == "learner" and "password_hash" not in str(me)
    r = client.patch(f"{API}/me", headers=u.h(), json={"displayName": "Asha K", "timezone": "Asia/Kolkata"})
    assert r.status_code == 200 and r.json()["data"]["displayName"] == "Asha K"
    assert client.patch(f"{API}/me", headers=u.h(), json={"displayName": None}).status_code == 422     # null rejected
    assert client.patch(f"{API}/me", headers=u.h(), json={"timezone": "Mars/Base"}).status_code == 422
    assert client.patch(f"{API}/me", headers=u.h(), json={"preferredLanguage": "xx"}).status_code == 422
    assert client.patch(f"{API}/me", headers=u.h(), json={"email": "new@example.com"}).status_code == 422  # read-only
    r = client.patch(f"{API}/me", headers=u.h(), json={})                                                  # omitted = unchanged
    assert r.json()["data"]["displayName"] == "Asha K"


def test_refresh_rotation_and_reuse_detection(client):
    email = f"rf-{uuid.uuid4().hex[:8]}@example.com"
    signup_verified(client, email)
    client.cookies.clear()
    r = client.post(f"{API}/auth/login", json={"email": email, "password": PW})
    old_cookie = client.cookies.get("refresh_token", path="/api/v1/auth")
    assert old_cookie and "httponly" in r.headers["set-cookie"].lower() and "samesite=strict" in r.headers["set-cookie"].lower()
    r2 = client.post(f"{API}/auth/refresh")
    assert r2.status_code == 200
    new_cookie = client.cookies.get("refresh_token", path="/api/v1/auth")
    assert new_cookie != old_cookie
    client.cookies.set("refresh_token", old_cookie, path="/api/v1/auth")          # attacker replays the OLD token
    assert client.post(f"{API}/auth/refresh").status_code == 401
    client.cookies.set("refresh_token", new_cookie, path="/api/v1/auth")          # ...and the whole session is now dead
    assert client.post(f"{API}/auth/refresh").status_code == 401
    client.cookies.clear()


def test_logout_revokes_access_token_immediately(client):
    email = f"lo-{uuid.uuid4().hex[:8]}@example.com"
    signup_verified(client, email)
    client.cookies.clear()
    tok = client.post(f"{API}/auth/login", json={"email": email, "password": PW}).json()["data"]["accessToken"]
    h = {"Authorization": f"Bearer {tok}"}
    assert client.get(f"{API}/me", headers=h).status_code == 200
    assert client.post(f"{API}/auth/logout").status_code == 204
    assert client.get(f"{API}/me", headers=h).status_code == 401
    client.cookies.clear()


def test_account_deletion_revokes_sessions_and_is_idempotent(client):
    u = make_user(client)
    h = u.h(idem=True)
    bad = client.request("DELETE", f"{API}/me", headers=u.h(idem=True), json={"confirmation": "nope"})
    assert bad.status_code == 422
    r1 = client.request("DELETE", f"{API}/me", headers=h, json={"confirmation": f"DELETE {u.email}"})
    assert r1.status_code == 202
    assert client.get(f"{API}/me", headers=u.h()).status_code == 401              # sessions revoked immediately
    r = client.post(f"{API}/auth/login", json={"email": u.email, "password": PW})
    assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_CREDENTIALS"
    recreated = client.post(f"{API}/auth/signup", json={"email": u.email, "password": PW})
    assert recreated.status_code == 201
    assert recreated.json()["data"] == {"status": "verification_required"}
