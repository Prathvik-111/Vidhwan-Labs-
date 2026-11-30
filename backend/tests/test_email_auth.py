"""Email-based auth: signup verification, one-time sign-in codes, password reset links, new-device login alerts.
The Nodemailer service is replaced by the `mail` capture fixture (see conftest.py)."""
import uuid
from urllib.parse import parse_qs, urlsplit

import pytest

from app.core import mailer
from app.modules.auth.router import describe_device

from .conftest import API, PW, mark_verified, owner_sql


def _email():
    return f"ea-{uuid.uuid4().hex[:10]}@example.com"


def _drain(client):
    client.portal.call(mailer.drain)


def _token_from(link: str) -> str:
    return parse_qs(urlsplit(link).query)["token"][0]


def _last(client, mail, email, template):
    _drain(client)
    sent = mail.to(email, template)
    assert sent, f"no {template} email to {email}"
    return sent[-1][1]


def _login(client, email, password=PW):
    return client.post(f"{API}/auth/login", json={"email": email, "password": password})


# ---------------------------------------------------------------- signup verification

def test_signup_requires_verification_then_link_unlocks_login(client, mail):
    email = _email()
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    assert r.status_code == 201 and r.json()["data"] == {"status": "verification_required"}

    r = _login(client, email)
    assert r.status_code == 403 and r.json()["error"]["code"] == "EMAIL_NOT_VERIFIED"

    data = _last(client, mail, email, "verify_email")
    assert data["link"].startswith("http") and "/verify-email?token=" in data["link"]
    assert data["expiresMinutes"] == 24 * 60

    token = _token_from(data["link"])
    assert client.post(f"{API}/auth/verify-email", json={"token": token}).json()["data"] == {"status": "verified"}
    assert client.post(f"{API}/auth/verify-email", json={"token": token}).status_code == 404     # single use
    assert _login(client, email).status_code == 200
    client.cookies.clear()


def test_unverified_error_is_only_shown_after_the_right_password(client):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    r = _login(client, email, "wrong-password-123")
    assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_signup_again_with_unverified_email_resends_and_old_link_dies(client, mail):
    email = _email()
    a = client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    first = _token_from(_last(client, mail, email, "verify_email")["link"])
    b = client.post(f"{API}/auth/signup", json={"email": email, "password": "a-different-password"})
    assert a.json()["data"] == b.json()["data"]                                     # no enumeration
    second = _token_from(_last(client, mail, email, "verify_email")["link"])
    assert first != second
    assert client.post(f"{API}/auth/verify-email", json={"token": first}).status_code == 404
    assert client.post(f"{API}/auth/verify-email", json={"token": second}).status_code == 200


def test_signup_with_verified_existing_email_sends_nothing(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    mark_verified(email)
    _drain(client)
    before = len(mail.to(email))
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    assert r.json()["data"] == {"status": "verification_required"}                  # same answer as a new address
    _drain(client)
    assert len(mail.to(email)) == before


def test_resend_is_neutral_and_only_mails_unverified_accounts(client, mail):
    unknown = _email()
    r = client.post(f"{API}/auth/verify-email/resend", json={"email": unknown})
    assert r.status_code == 202 and r.json()["data"] == {"status": "accepted"}
    _drain(client)
    assert mail.to(unknown) == []

    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    _drain(client)
    n = len(mail.to(email, "verify_email"))
    assert client.post(f"{API}/auth/verify-email/resend", json={"email": email}).status_code == 202
    _drain(client)
    assert len(mail.to(email, "verify_email")) == n + 1


def test_expired_verification_link_is_rejected(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    token = _token_from(_last(client, mail, email, "verify_email")["link"])
    owner_sql("UPDATE email_verification_tokens t SET expires_at=now()-interval '1 minute' FROM users u "
              "WHERE u.id=t.user_id AND u.email_normalized=$1", email)
    assert client.post(f"{API}/auth/verify-email", json={"token": token}).status_code == 404


def test_existing_users_are_grandfathered_by_the_migration(client):
    # 010_email_auth.sql backfills email_verified_at; nothing in the users table may be left in limbo by it.
    rows = owner_sql("SELECT count(*) AS n FROM users WHERE email_verified_at IS NULL AND created_at < "
                     "(SELECT applied_at FROM schema_migrations WHERE version='010_email_auth.sql')")
    assert rows[0]["n"] == 0


# ---------------------------------------------------------------- one-time sign-in code

def _request_code(client, mail, email):
    assert client.post(f"{API}/auth/otp/request", json={"email": email}).status_code == 202
    return _last(client, mail, email, "login_otp")["code"]


def test_otp_login_issues_a_session_and_verifies_the_email(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})       # unverified
    code = _request_code(client, mail, email)
    assert len(code) == 6 and code.isdigit()
    r = client.post(f"{API}/auth/otp/verify", json={"email": email, "code": code})
    assert r.status_code == 200, r.text
    assert r.json()["data"]["accessToken"] and client.cookies.get("refresh_token", path="/api/v1/auth")
    assert client.post(f"{API}/auth/otp/verify", json={"email": email, "code": code}).status_code == 401   # single use
    client.cookies.clear()
    assert _login(client, email).status_code == 200                                 # email now counts as verified
    client.cookies.clear()


def test_otp_is_burned_after_max_wrong_attempts(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    code = _request_code(client, mail, email)
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    for _ in range(5):                                                              # LOGIN_OTP_MAX_ATTEMPTS default
        r = client.post(f"{API}/auth/otp/verify", json={"email": email, "code": wrong})
        assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_CREDENTIALS"
    assert client.post(f"{API}/auth/otp/verify", json={"email": email, "code": code}).status_code == 401


def test_new_code_invalidates_the_previous_one(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    first = _request_code(client, mail, email)
    second = _request_code(client, mail, email)
    if first != second:   # 1-in-a-million collision would make this check meaningless
        assert client.post(f"{API}/auth/otp/verify", json={"email": email, "code": first}).status_code == 401
    assert client.post(f"{API}/auth/otp/verify", json={"email": email, "code": second}).status_code == 200
    client.cookies.clear()


def test_expired_code_is_rejected(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    code = _request_code(client, mail, email)
    owner_sql("UPDATE login_otps o SET expires_at=now()-interval '1 second' FROM users u "
              "WHERE u.id=o.user_id AND u.email_normalized=$1", email)
    assert client.post(f"{API}/auth/otp/verify", json={"email": email, "code": code}).status_code == 401


def test_otp_for_unknown_email_is_neutral(client, mail):
    email = _email()
    r = client.post(f"{API}/auth/otp/request", json={"email": email})
    assert r.status_code == 202 and r.json()["data"] == {"status": "accepted"}
    _drain(client)
    assert mail.to(email) == []
    r = client.post(f"{API}/auth/otp/verify", json={"email": email, "code": "123456"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_CREDENTIALS"


@pytest.mark.parametrize("code", ["12345", "1234567", "abcdef", ""])
def test_otp_code_format_is_validated(client, code):
    r = client.post(f"{API}/auth/otp/verify", json={"email": "a@example.com", "code": code})
    assert r.status_code == 422 and "code" in r.json()["error"]["fieldErrors"]


def test_codes_are_stored_keyed_not_in_clear(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    code = _request_code(client, mail, email)
    rows = owner_sql("SELECT o.code_hash FROM login_otps o JOIN users u ON u.id=o.user_id WHERE u.email_normalized=$1", email)
    assert rows and all(code not in r["code_hash"] for r in rows)


# ---------------------------------------------------------------- password reset

def test_reset_email_carries_a_working_link_and_verifies_the_address(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})       # unverified
    assert client.post(f"{API}/auth/password/forgot", json={"email": email}).status_code == 202
    data = _last(client, mail, email, "password_reset")
    assert "/reset-password?token=" in data["link"] and data["expiresMinutes"] == 30
    r = client.post(f"{API}/auth/password/reset", json={"token": _token_from(data["link"]), "password": "brand-new-password"})
    assert r.status_code == 200
    assert _login(client, email, "brand-new-password").status_code == 200
    client.cookies.clear()


def test_forgot_for_unknown_email_is_neutral(client, mail):
    email = _email()
    r = client.post(f"{API}/auth/forgot", json={"email": email})
    assert r.status_code == 202 and r.json()["data"] == {"status": "accepted"}
    _drain(client)
    assert mail.to(email) == []


# ---------------------------------------------------------------- login alerts

CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


def test_alert_only_for_a_new_browser_after_the_first(client, mail):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    mark_verified(email)
    client.cookies.clear()

    assert _login(client, email).status_code == 200                               # first browser ever: no alert
    device = client.cookies.get("device_id", path="/api/v1/auth")
    assert device
    _drain(client)
    assert mail.to(email, "login_alert") == []

    client.cookies.clear()
    client.cookies.set("device_id", device, path="/api/v1/auth")
    assert _login(client, email).status_code == 200                               # same browser again: no alert
    _drain(client)
    assert mail.to(email, "login_alert") == []

    client.cookies.clear()                                                          # a different browser
    r = client.post(f"{API}/auth/login", json={"email": email, "password": PW}, headers={"User-Agent": CHROME_WIN})
    assert r.status_code == 200
    alert = _last(client, mail, email, "login_alert")
    assert alert["device"] == "Chrome on Windows" and alert["method"] == "password"
    assert alert["resetLink"].endswith("/forgot-password")
    client.cookies.clear()


def test_device_cookie_is_httponly_and_scoped_to_auth(client):
    email = _email()
    client.post(f"{API}/auth/signup", json={"email": email, "password": PW})
    mark_verified(email)
    client.cookies.clear()
    r = _login(client, email)
    cookie = next(h for h in r.headers.get_list("set-cookie") if h.startswith("device_id="))
    assert "httponly" in cookie.lower() and "path=/api/v1/auth" in cookie.lower() and "samesite=strict" in cookie.lower()
    client.cookies.clear()


@pytest.mark.parametrize(("ua", "label"), [
    (CHROME_WIN, "Chrome on Windows"),
    ("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0", "Edge on Windows"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1", "Safari on iPhone"),
    ("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36", "Chrome on Android"),
    ("curl/8.0", "an unrecognised browser"),
])
def test_describe_device(ua, label):
    assert describe_device(ua) == label
