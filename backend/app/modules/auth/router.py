"""Module: auth. Signup, login, refresh (rotating, theft-detecting), logout."""
import re
import logging
import smtplib
from email.message import EmailMessage
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict

from ...core import audit, db, rate_limit
from ...core.config import get_settings
from ...core.deps import client_ip_hash
from ...core.envelope import ok
from ...core.errors import err
from ...core.fields import Email, Password
from ...core.security import (create_access_token, hash_password, hash_token, new_opaque_token,
                              short_hash, verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])
COOKIE = "refresh_token"
COOKIE_PATH = "/api/v1/auth"


class SignupIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a client-supplied tenantId is rejected outright
    email: Email
    password: Password
    inviteToken: str | None = None


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email
    password: str


def _ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _set_refresh_cookie(resp, token: str):
    s = get_settings()
    resp.set_cookie(COOKIE, token, max_age=s.refresh_ttl_days * 86400, httponly=True,
                    secure=s.cookie_secure, samesite="strict", path=COOKIE_PATH)


@router.post("/signup", status_code=201)
async def signup(body: SignupIn, request: Request):
    """Always answers 201 {"status":"registered"}: an existing email is indistinguishable from a new one.
    The client then calls /auth/login. (Documented interpretation of 'never reveal duplicate email'.)"""
    await rate_limit.check(f"signup:ip:{_ip(request)}", get_settings().rl_signup_per_hour, 3600)
    pw_hash = await hash_password(body.password)  # hashed on every path => equal timing
    user_id, tenant_id = uuid4(), uuid4()
    invite_tenant: UUID | None = None
    if body.inviteToken:
        try:
            invite_tenant = UUID(body.inviteToken.split(".", 1)[0])
        except ValueError:
            raise err("INVALID_INVITE")
    async with db.tx(actor_id=user_id, tenant_id=invite_tenant or tenant_id, role="system") as conn:
        invite = None
        if invite_tenant:  # validate the invite BEFORE touching users => no email-existence side channel
            invite = await conn.fetchrow(
                "SELECT id, role, email_normalized, cohort_id FROM invites WHERE tenant_id=$1 AND token_hash=$2 "
                "AND used_at IS NULL AND expires_at > now() FOR UPDATE", invite_tenant, hash_token(body.inviteToken))
            if invite is None or (invite["email_normalized"] and invite["email_normalized"] != body.email):
                raise err("INVALID_INVITE")
        row = await conn.fetchrow(
            "INSERT INTO users(id,email_normalized,password_hash,display_name) VALUES($1,$2,$3,$4) "
            "ON CONFLICT (email_normalized) DO NOTHING RETURNING id", user_id, body.email, pw_hash, body.email.split("@")[0][:100])
        created = row is not None
        if row is not None:
            if invite:
                mid = await conn.fetchval("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
                                          invite_tenant, user_id, invite["role"])
                if invite["cohort_id"]:
                    await conn.execute("INSERT INTO cohort_memberships(tenant_id,cohort_id,membership_id,cohort_role) "
                                       "VALUES($1,$2,$3,$4)", invite_tenant, invite["cohort_id"], mid,
                                       "coach" if invite["role"] == "coach" else "learner")
                await conn.execute("UPDATE invites SET used_at=now() WHERE id=$1", invite["id"])
            else:  # personal workspace: the user administers their own tenant
                await conn.execute("INSERT INTO tenants(id,name,type) VALUES($1,$2,'personal')", tenant_id,
                                   f"{body.email.split('@')[0][:80]}'s workspace")
                await conn.execute("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'tenant_admin')",
                                   tenant_id, user_id)
            await audit.log(conn, tenant_id=invite_tenant or tenant_id, actor_id=user_id, action="auth.signup",
                            target_type="user", target_id=user_id, ip_hash=client_ip_hash(request))
    return ok({"status": "registered"}, status=201)


@router.post("/login")
async def login(body: LoginIn, request: Request):
    cfg = get_settings()
    await rate_limit.check(f"login:ip:{_ip(request)}", cfg.rl_login_ip_per_5min, 300)
    await rate_limit.check(f"login:acct:{short_hash(body.email)}", cfg.rl_login_acct_per_15min, 900)
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow("SELECT id,password_hash,status,display_name,preferred_language,timezone FROM users WHERE email_normalized=$1",
                                   body.email)
    good = await verify_password(user["password_hash"] if user else None, body.password)
    if not good:
        await audit.log_standalone(tenant_id=None, actor_id=None, action="auth.login_failed",
                                   metadata={"acct": short_hash(body.email)}, ip_hash=client_ip_hash(request))
        raise err("INVALID_CREDENTIALS")
    if user["status"] != "active":
        raise err("ACCOUNT_SUSPENDED")
    s = get_settings()
    token, token_hash = new_opaque_token()
    session_id = uuid4()  # fresh session on every login (no session fixation)
    async with db.tx(actor_id=user["id"], role="system") as conn:
        await conn.execute("INSERT INTO auth_sessions(id,user_id,refresh_hash,ip_hash,expires_at) VALUES($1,$2,$3,$4,$5)",
                           session_id, user["id"], token_hash, client_ip_hash(request),
                           datetime.now(timezone.utc) + timedelta(days=s.refresh_ttl_days))
        memberships = await conn.fetch(
            "SELECT m.id,m.tenant_id,m.role,t.name,t.type FROM memberships m "
            "JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 AND m.status='active'",
            user["id"])
    access, ttl = create_access_token(user["id"], session_id)
    membership_payload = [{"membershipId": m["id"], "tenantId": m["tenant_id"], "tenantName": m["name"],
                           "tenantType": m["type"], "role": m["role"]} for m in memberships]
    user_payload = {"id": user["id"], "displayName": user["display_name"],
                    "preferredLanguage": user["preferred_language"], "timezone": user["timezone"]}
    resp = ok({"accessToken": access, "tokenType": "Bearer", "expiresIn": ttl,
               "user": user_payload, "memberships": membership_payload})
    _set_refresh_cookie(resp, token)
    return resp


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
    resp.delete_cookie(COOKIE, path=COOKIE_PATH)
    return resp


class PasswordResetRequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email


class PasswordResetConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str
    password: Password


async def _send_reset_email(email: str, token: str) -> None:
    s = get_settings()
    if not s.smtp_host or not s.smtp_from:
        if s.env == "production":
            logging.getLogger(__name__).error("SMTP is not configured")
        return
    msg = EmailMessage()
    msg["Subject"] = "Password reset"
    msg["From"] = s.smtp_from
    msg["To"] = email
    msg.set_content(f"Use this reset token within {s.password_reset_ttl_minutes} minutes:\n\n{token}")
    try:
        with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=10) as server:
            if s.smtp_use_tls:
                server.starttls()
            if s.smtp_user:
                server.login(s.smtp_user, s.smtp_password)
            server.send_message(msg)
    except (smtplib.SMTPException, OSError):
        logging.getLogger(__name__).warning("Password reset email delivery failed")


@router.post("/password-reset/request", status_code=202)
async def password_reset_request(body: PasswordResetRequestIn, request: Request):
    token = new_opaque_token()[0]
    token_hash = hash_token(token)
    s = get_settings()
    async with db.tx(role="system") as conn:
        user = await conn.fetchrow("SELECT id FROM users WHERE email_normalized=$1 AND status='active'", body.email)
        if user:
            await conn.execute(
                "UPDATE password_reset_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",
                user["id"])
            await conn.execute(
                "INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES($1,$2,now()+$3::interval)",
                user["id"], token_hash, f"{s.password_reset_ttl_minutes} minutes")
            await audit.log_standalone(tenant_id=None, actor_id=None, action="auth.password_reset_requested",
                                      ip_hash=client_ip_hash(request))
            await _send_reset_email(body.email, token)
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
        await conn.execute("UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1", row["user_id"], pw)
        await conn.execute("UPDATE password_reset_tokens SET used_at=now() WHERE id=$1", row["id"])
        await conn.execute("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", row["user_id"])
        await audit.log(conn, tenant_id=None, actor_id=row["user_id"], action="auth.password_reset_completed",
                        target_type="user", target_id=row["user_id"])
    return ok({"status": "password_changed"})


class ForgotIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email


@router.post("/password/forgot", status_code=202)
async def password_forgot(body: ForgotIn, request: Request):
    return await password_reset_request(PasswordResetRequestIn(email=body.email), request)


@router.post("/forgot", status_code=202)
async def auth_forgot(body: ForgotIn, request: Request):
    return await password_reset_request(PasswordResetRequestIn(email=body.email), request)


class ResetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str
    password: Password


@router.post("/password/reset")
async def password_reset(body: ResetIn):
    return await password_reset_confirm(PasswordResetConfirmIn(token=body.token, password=body.password))


@router.post("/reset")
async def auth_reset(body: ResetIn):
    return await password_reset_confirm(PasswordResetConfirmIn(token=body.token, password=body.password))
