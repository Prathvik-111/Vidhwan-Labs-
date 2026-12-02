"""Module: auth. Signup (+ email verification), login (password or emailed one-time code), refresh (rotating,
theft-detecting), logout, password reset, and new-device login alerts.

Email delivery goes through core.mailer (the internal Nodemailer service) and always runs in the background,
so no response waits on, or reveals through timing, whether an account exists or an email was sent."""
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import audit, db, mailer, rate_limit, notify
from ...core.config import get_settings
from ...core.deps import client_ip_hash
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Email, Password
from ...core.security import (create_access_token, hash_password, hash_token, new_opaque_token,
                              short_hash, verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])
COOKIE = "refresh_token"
DEVICE_COOKIE = "device_id"
COOKIE_PATH = "/api/v1/auth"
DEVICE_COOKIE_MAX_AGE = 400 * 86400   # the longest lifetime browsers honour


class SignupIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a client-supplied tenantId is rejected outright
    email: Email
    password: Password
    inviteToken: str | None = None


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email
    password: str


class EmailIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email


class TokenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(min_length=1, max_length=256)


class OtpVerifyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email
    code: str = Field(pattern=r"^\d{6}$")


# ---------------------------------------------------------------- helpers

def _ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _link(path: str, token: str) -> str:
    return f"{get_settings().app_public_url.rstrip('/')}{path}?token={quote(token, safe='')}"


def _set_refresh_cookie(resp, token: str):
    s = get_settings()
    resp.set_cookie(COOKIE, token, max_age=s.refresh_ttl_days * 86400, httponly=True,
                    secure=s.cookie_secure, samesite="strict", path=COOKIE_PATH)


async def _email_rate_limit(request: Request, email: str, kind: str) -> None:
    """Per-IP and per-address limits for anything that sends an email (contract §14: login/recovery)."""
    s = get_settings()
    await rate_limit.check(f"{kind}:ip:{_ip(request)}", s.rl_email_ip_per_hour, 3600)
    await rate_limit.check(f"{kind}:acct:{short_hash(email)}", s.rl_email_acct_per_hour, 3600)


async def _issue_verification(conn, user_id: UUID, email: str) -> None:
    """Invalidate older links, store a new one (hashed) and queue the email."""
    s = get_settings()
    token, token_hash = new_opaque_token()
    await conn.execute("UPDATE email_verification_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL", user_id)
    await conn.execute(
        "INSERT INTO email_verification_tokens(user_id,token_hash,expires_at) VALUES($1,$2,now()+$3::interval)",
        user_id, token_hash, timedelta(minutes=s.email_verification_ttl_minutes))
    mailer.send_in_background("verify_email", email, {
        "link": _link("/verify-email", token), "expiresMinutes": s.email_verification_ttl_minutes})


def _otp_hash(user_id: UUID | str, code: str) -> str:
    """Keyed hash: a 6-digit code is trivially brute-forced from a plain sha256 if the table ever leaks."""
    key = hashlib.sha256(b"login-otp:" + get_settings().jwt_secret.encode()).digest()
    return hmac.new(key, f"{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


_UA_BROWSERS = (("Edg/", "Edge"), ("OPR/", "Opera"), ("SamsungBrowser/", "Samsung Internet"), ("Firefox/", "Firefox"),
                ("CriOS/", "Chrome"), ("Chrome/", "Chrome"), ("Safari/", "Safari"))
_UA_SYSTEMS = (("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Windows", "Windows"),
               ("Mac OS X", "macOS"), ("CrOS", "ChromeOS"), ("Linux", "Linux"))


def describe_device(user_agent: str) -> str:
    """'Chrome on Windows' style label for the login alert. Order matters: Edge/Opera UAs also contain 'Chrome'."""
    browser = next((name for marker, name in _UA_BROWSERS if marker in user_agent), None)
    system = next((name for marker, name in _UA_SYSTEMS if marker in user_agent), None)
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "an unrecognised browser"


async def _start_session(request: Request, user, *, method: str):
    """Create the session + tokens after a successful password or OTP check. Also records the browser and,
    when it is new for an account that has signed in before, queues a login alert."""
    s = get_settings()
    token, token_hash = new_opaque_token()
    session_id = uuid4()  # fresh session on every login (no session fixation)
    device_id = request.cookies.get(DEVICE_COOKIE)
    if not device_id or not re.fullmatch(r"[A-Za-z0-9_-]{32,64}", device_id):
        device_id = secrets.token_urlsafe(32)
    device_hash = hash_token(device_id)
    async with db.tx(actor_id=user["id"], role="system") as conn:
        await conn.execute("INSERT INTO auth_sessions(id,user_id,refresh_hash,ip_hash,expires_at) VALUES($1,$2,$3,$4,$5)",
                           session_id, user["id"], token_hash, client_ip_hash(request),
                           datetime.now(timezone.utc) + timedelta(days=s.refresh_ttl_days))
        memberships = await conn.fetch(
            "SELECT m.id,m.tenant_id,m.role,t.name,t.type FROM memberships m "
            "JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 AND m.status='active'",
            user["id"])
        new_device = await conn.fetchval(
            "INSERT INTO known_devices(user_id,device_hash) VALUES($1,$2) "
            "ON CONFLICT (user_id,device_hash) DO UPDATE SET last_seen_at=now() RETURNING (xmax = 0)",
            user["id"], device_hash)
        # Alert only if the account already had another browser: the very first sign-in is not suspicious.
        alert = new_device and s.login_alerts_enabled and await conn.fetchval(
            "SELECT EXISTS(SELECT 1 FROM known_devices WHERE user_id=$1 AND device_hash<>$2)", user["id"], device_hash)
    if alert:
        mailer.send_in_background("login_alert", user["email_normalized"], {
            "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "device": describe_device(request.headers.get("user-agent", "")),
            "method": method,
            "resetLink": f"{s.app_public_url.rstrip('/')}/forgot-password"})
    access, ttl = create_access_token(user["id"], session_id)
    membership_payload = [{"membershipId": m["id"], "tenantId": m["tenant_id"], "tenantName": m["name"],
                           "tenantType": m["type"], "role": m["role"]} for m in memberships]
    user_payload = {"id": user["id"], "displayName": user["display_name"],
                    "preferredLanguage": user["preferred_language"], "timezone": user["timezone"]}
    resp = ok({"accessToken": access, "tokenType": "Bearer", "expiresIn": ttl,
               "user": user_payload, "memberships": membership_payload})
    _set_refresh_cookie(resp, token)
    resp.set_cookie(DEVICE_COOKIE, device_id, max_age=DEVICE_COOKIE_MAX_AGE, httponly=True,
                    secure=s.cookie_secure, samesite="strict", path=COOKIE_PATH)
    return resp


_USER_COLS = "id,email_normalized,password_hash,status,display_name,preferred_language,timezone,email_verified_at"


# ---------------------------------------------------------------- signup + email verification

@router.post("/signup", status_code=201)
async def signup(body: SignupIn, request: Request):
    """Always answers 201 with a status that depends only on the request, never on whether the email exists:
      - "verification_required": a confirmation link was emailed (new account), or re-sent (existing unverified one)
      - "registered": the account can sign in now (invite pinned to this email, or verification disabled)
    An existing verified account gets the same answer and no email; the user can sign in or reset the password."""
    s = get_settings()
    await rate_limit.check(f"signup:ip:{_ip(request)}", s.rl_signup_per_hour, 3600)
    pw_hash = await hash_password(body.password)  # hashed on every path => equal timing
    user_id, tenant_id = uuid4(), uuid4()
    invite_tenant: UUID | None = None
    if body.inviteToken:
        try:
            invite_tenant = UUID(body.inviteToken.split(".", 1)[0])
        except ValueError:
            raise err("INVALID_INVITE")
    joined_role = None
    async with db.tx(actor_id=user_id, tenant_id=invite_tenant or tenant_id, role="system") as conn:
        invite = None
        if invite_tenant:  # validate the invite BEFORE touching users => no email-existence side channel
            invite = await conn.fetchrow(
                "SELECT id, role, email_normalized, cohort_id FROM invites WHERE tenant_id=$1 AND token_hash=$2 "
                "AND used_at IS NULL AND expires_at > now() "
                "AND EXISTS (SELECT 1 FROM tenants t WHERE t.id=$1 AND t.status='active') FOR UPDATE", invite_tenant, hash_token(body.inviteToken))
            if invite is None or (invite["email_normalized"] and invite["email_normalized"] != body.email):
                raise err("INVALID_INVITE")
        # An invite addressed to this exact email already proves ownership of the address.
        pre_verified = not s.require_email_verification or bool(invite and invite["email_normalized"])
        row = await conn.fetchrow(
            "INSERT INTO users(id,email_normalized,password_hash,display_name,email_verified_at) "
            "VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() END) "
            "ON CONFLICT (email_normalized) DO NOTHING RETURNING id",
            user_id, body.email, pw_hash, body.email.split("@")[0][:100], pre_verified)
        if row is not None:
            if invite:
                mid = await conn.fetchval("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
                                          invite_tenant, user_id, invite["role"])
                if invite["cohort_id"]:
                    await conn.execute("INSERT INTO cohort_memberships(tenant_id,cohort_id,membership_id,cohort_role) "
                                       "VALUES($1,$2,$3,$4)", invite_tenant, invite["cohort_id"], mid,
                                       "coach" if invite["role"] == "coach" else "learner")
                await conn.execute("UPDATE invites SET used_at=now() WHERE id=$1", invite["id"])
                joined_role = invite["role"]
            else:  # personal workspace: the user is its learner; self-serve packs are enabled for them
                await conn.execute("INSERT INTO tenants(id,name,type) VALUES($1,$2,'personal')", tenant_id,
                                   f"{body.email.split('@')[0][:80]}'s workspace")
                await conn.execute("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'learner')",
                                   tenant_id, user_id)
                if s.personal_pack_list:
                    await conn.execute(
                        "INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) "
                        "SELECT DISTINCT ON (pack_id) $1::uuid, id, true FROM pack_versions "
                        "WHERE pack_id = ANY($2::text[]) AND status='published' ORDER BY pack_id, published_at DESC",
                        tenant_id, s.personal_pack_list)
            await audit.log(conn, tenant_id=invite_tenant or tenant_id, actor_id=user_id, action="auth.signup",
                            target_type="user", target_id=user_id, ip_hash=client_ip_hash(request))
            if not pre_verified:
                await _issue_verification(conn, user_id, body.email)
        elif not pre_verified:
            # Someone signing up again with an unverified address most likely lost the first email: resend it.
            existing = await conn.fetchrow(
                "SELECT id FROM users WHERE email_normalized=$1 AND status='active' AND email_verified_at IS NULL",
                body.email)
            if existing:
                await _issue_verification(conn, existing["id"], body.email)
    if joined_role:
        await notify.to_users(await notify.tenant_admins(invite_tenant), "member_joined",
                              f"{body.email.split('@')[0][:80]} accepted an invitation",
                              f"Role: {joined_role.replace('_', ' ')}", "/app/admin/people", invite_tenant)
    return ok({"status": "registered" if pre_verified else "verification_required"}, status=201)


@router.post("/verify-email")
async def verify_email(body: TokenIn, request: Request):
    async with db.tx(role="system") as conn:
        row = await conn.fetchrow(
            "UPDATE email_verification_tokens SET used_at=now() "
            "WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() RETURNING user_id", hash_token(body.token))
        if row is None:
            raise err("NOT_FOUND", "This confirmation link is invalid or has expired.")
        await conn.execute("UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()), updated_at=now() "
                           "WHERE id=$1", row["user_id"])
        await audit.log(conn, tenant_id=None, actor_id=row["user_id"], action="auth.email_verified",
                        target_type="user", target_id=row["user_id"], ip_hash=client_ip_hash(request))
    return ok({"status": "verified"})


@router.post("/verify-email/resend", status_code=202)
async def resend_verification(body: EmailIn, request: Request):
    await _email_rate_limit(request, body.email, "verify")
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow(
            "SELECT id FROM users WHERE email_normalized=$1 AND status='active' AND email_verified_at IS NULL", body.email)
        if user:
            await _issue_verification(conn, user["id"], body.email)
    return ok({"status": "accepted"}, status=202)


# ---------------------------------------------------------------- password login

@router.post("/login")
async def login(body: LoginIn, request: Request):
    cfg = get_settings()
    await rate_limit.check(f"login:ip:{_ip(request)}", cfg.rl_login_ip_per_5min, 300)
    await rate_limit.check(f"login:acct:{short_hash(body.email)}", cfg.rl_login_acct_per_15min, 900)
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow(f"SELECT {_USER_COLS} FROM users WHERE email_normalized=$1", body.email)
    good = await verify_password(user["password_hash"] if user else None, body.password)
    if not good:
        await audit.log_standalone(tenant_id=None, actor_id=None, action="auth.login_failed",
                                   metadata={"acct": short_hash(body.email)}, ip_hash=client_ip_hash(request))
        raise err("INVALID_CREDENTIALS")
    if user["status"] != "active":
        raise err("ACCOUNT_SUSPENDED")
    # Only revealed AFTER a correct password, so it leaks nothing to someone who doesn't own the account.
    if cfg.require_email_verification and user["email_verified_at"] is None:
        raise err("EMAIL_NOT_VERIFIED")
    return await _start_session(request, user, method="password")


# ---------------------------------------------------------------- one-time code login

@router.post("/otp/request", status_code=202)
async def otp_request(body: EmailIn, request: Request):
    """Always 202. Works for unverified accounts too: entering the emailed code proves the address."""
    s = get_settings()
    await _email_rate_limit(request, body.email, "otp")
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow("SELECT id FROM users WHERE email_normalized=$1 AND status='active'", body.email)
        if user:
            code = f"{secrets.randbelow(1_000_000):06d}"
            await conn.execute("UPDATE login_otps SET used_at=now() WHERE user_id=$1 AND used_at IS NULL", user["id"])
            await conn.execute(
                "INSERT INTO login_otps(user_id,code_hash,expires_at) VALUES($1,$2,now()+$3::interval)",
                user["id"], _otp_hash(user["id"], code), timedelta(minutes=s.login_otp_ttl_minutes))
            mailer.send_in_background("login_otp", body.email, {"code": code, "expiresMinutes": s.login_otp_ttl_minutes})
    return ok({"status": "accepted"}, status=202)


@router.post("/otp/verify")
async def otp_verify(body: OtpVerifyIn, request: Request):
    s = get_settings()
    await rate_limit.check(f"otp:verify:ip:{_ip(request)}", s.rl_otp_verify_ip_per_15min, 900)
    await rate_limit.check(f"login:acct:{short_hash(body.email)}", s.rl_login_acct_per_15min, 900)
    matched = False
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow(f"SELECT {_USER_COLS} FROM users WHERE email_normalized=$1", body.email)
        otp = user and await conn.fetchrow(
            "SELECT id, code_hash, attempts FROM login_otps WHERE user_id=$1 AND used_at IS NULL AND expires_at>now() "
            "ORDER BY created_at DESC LIMIT 1 FOR UPDATE", user["id"])
        expected = otp["code_hash"] if otp else _otp_hash(uuid4(), "000000")   # same work on every path
        matched = hmac.compare_digest(expected, _otp_hash(user["id"] if user else uuid4(), body.code)) and bool(otp)
        if matched:
            await conn.execute("UPDATE login_otps SET used_at=now() WHERE id=$1", otp["id"])
            await conn.execute("UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1",
                               user["id"])
        elif otp:
            # Burn the code once it has taken too many wrong guesses; committed before we raise below.
            await conn.execute(
                "UPDATE login_otps SET attempts=attempts+1, used_at=CASE WHEN attempts+1 >= $2 THEN now() END WHERE id=$1",
                otp["id"], s.login_otp_max_attempts)
    if not matched:
        await audit.log_standalone(tenant_id=None, actor_id=None, action="auth.otp_failed",
                                   metadata={"acct": short_hash(body.email)}, ip_hash=client_ip_hash(request))
        raise err("INVALID_CREDENTIALS", "That code didn't work. Check it or request a new one.")
    if user["status"] != "active":
        raise err("ACCOUNT_SUSPENDED")
    return await _start_session(request, user, method="otp")


# ---------------------------------------------------------------- refresh / logout

@router.post("/refresh")
async def refresh(request: Request):
    presented = request.cookies.get(COOKIE)
    if not presented:
        raise err("UNAUTHENTICATED")
    h = hash_token(presented)
    new_token, new_hash = new_opaque_token()
    outcome, user_id, session_id = "invalid", None, None
    async with db.tx(role="system") as conn:
        r = await conn.fetchrow(
            "SELECT s.id, s.user_id, s.refresh_hash, s.revoked_at, s.expires_at, u.status FROM auth_sessions s "
            "JOIN users u ON u.id=s.user_id WHERE s.refresh_hash=$1 OR s.prev_refresh_hash=$1 FOR UPDATE OF s", h)
        if r and r["revoked_at"] is None and r["expires_at"] > datetime.now(timezone.utc) and r["status"] == "active":
            if r["refresh_hash"] == h:
                await conn.execute("UPDATE auth_sessions SET prev_refresh_hash=refresh_hash, refresh_hash=$2, "
                                   "last_used_at=now() WHERE id=$1", r["id"], new_hash)
                outcome, user_id, session_id = "ok", r["user_id"], r["id"]
            else:  # an OLD (already rotated) token came back => likely stolen: kill the whole session
                await conn.execute("UPDATE auth_sessions SET revoked_at=now() WHERE id=$1", r["id"])
                outcome = "reuse"
    if outcome != "ok":  # raise AFTER the transaction so the revocation is committed
        if outcome == "reuse":
            await audit.log_standalone(tenant_id=None, actor_id=None, action="auth.refresh_reuse_detected",
                                       ip_hash=client_ip_hash(request))
        raise err("UNAUTHENTICATED")
    access, ttl = create_access_token(user_id, session_id)
    resp = ok({"accessToken": access, "tokenType": "Bearer", "expiresIn": ttl})
    _set_refresh_cookie(resp, new_token)
    return resp


@router.post("/logout")
async def logout(request: Request):
    presented = request.cookies.get(COOKIE)
    if presented:
        h = hash_token(presented)
        async with db.tx(role="system") as conn:
            await conn.execute("UPDATE auth_sessions SET revoked_at=now() WHERE (refresh_hash=$1 OR prev_refresh_hash=$1) "
                               "AND revoked_at IS NULL", h)
    resp = ok(None, 204)
    resp.delete_cookie(COOKIE, path=COOKIE_PATH)   # the device cookie stays: it identifies the browser, not the session
    return resp


# ---------------------------------------------------------------- password reset

class PasswordResetConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(min_length=1, max_length=256)
    password: Password


@router.post("/password-reset/request", status_code=202)
async def password_reset_request(body: EmailIn, request: Request):
    s = get_settings()
    await _email_rate_limit(request, body.email, "reset")
    token, token_hash = new_opaque_token()
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow("SELECT id FROM users WHERE email_normalized=$1 AND status='active'", body.email)
        if user:
            await conn.execute(
                "UPDATE password_reset_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",
                user["id"])
            await conn.execute(
                "INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES($1,$2,now()+$3::interval)",
                user["id"], token_hash, timedelta(minutes=s.password_reset_ttl_minutes))
            await audit.log(conn, tenant_id=None, actor_id=user["id"], action="auth.password_reset_requested",
                            target_type="user", target_id=user["id"], ip_hash=client_ip_hash(request))
            mailer.send_in_background("password_reset", body.email, {
                "link": _link("/reset-password", token), "expiresMinutes": s.password_reset_ttl_minutes})
    return ok({"status": "accepted"}, status=202)


@router.post("/password-reset/confirm")
async def password_reset_confirm(body: PasswordResetConfirmIn):
    th = hash_token(body.token)
    async with db.tx(role="system") as conn:
        row = await conn.fetchrow(
            "SELECT id,user_id FROM password_reset_tokens "
            "WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE",
            th)
        if not row:
            raise err("NOT_FOUND", "Reset token is invalid or expired.")
        pw = await hash_password(body.password)
        # The reset link arrived by email, so the address is proven as well.
        await conn.execute("UPDATE users SET password_hash=$2, email_verified_at=COALESCE(email_verified_at, now()), "
                           "updated_at=now() WHERE id=$1", row["user_id"], pw)
        await conn.execute("UPDATE password_reset_tokens SET used_at=now() WHERE id=$1", row["id"])
        await conn.execute("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", row["user_id"])
        await audit.log(conn, tenant_id=None, actor_id=row["user_id"], action="auth.password_reset_completed",
                        target_type="user", target_id=row["user_id"])
    return ok({"status": "password_changed"})


# Contract aliases (backend API contract §5: POST /auth/password/forgot | /reset), kept alongside older paths.
@router.post("/password/forgot", status_code=202)
async def password_forgot(body: EmailIn, request: Request):
    return await password_reset_request(body, request)


@router.post("/forgot", status_code=202)
async def auth_forgot(body: EmailIn, request: Request):
    return await password_reset_request(body, request)


@router.post("/password/reset")
async def password_reset(body: PasswordResetConfirmIn):
    return await password_reset_confirm(body)


@router.post("/reset")
async def auth_reset(body: PasswordResetConfirmIn):
    return await password_reset_confirm(body)
