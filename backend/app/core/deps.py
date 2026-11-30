"""Auth context for every protected route: verified session + membership + active tenant."""
from dataclasses import dataclass
from uuid import UUID

from fastapi import Depends, Header, Request

from . import audit, db
from .errors import err
from .security import decode_access_token, short_hash

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


@dataclass(frozen=True)
class Ctx:
    user_id: UUID
    tenant_id: UUID
    role: str
    membership_id: UUID
    timezone: str
    language: str


def _uuid(v: str | None):
    if v is None:
        return None
    try:
        return UUID(v)
    except ValueError:
        raise err("NOT_FOUND")


async def get_ctx(request: Request, authorization: str | None = Header(default=None),
                  x_tenant_id: str | None = Header(default=None)) -> Ctx:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise err("UNAUTHENTICATED")
    claims = decode_access_token(authorization[7:].strip())
    try:
        user_id, sid = UUID(claims["sub"]), UUID(claims["sid"])
    except ValueError:
        raise err("UNAUTHENTICATED")
    tenant = _uuid(x_tenant_id)  # a HINT only: validated against membership below, never trusted

    async with db.tx(actor_id=user_id, tenant_id=tenant, role="system") as conn:
        u = await conn.fetchrow(
            "SELECT u.timezone, u.preferred_language, u.status FROM auth_sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at > now()", sid, user_id)
        if not u or u["status"] != "active":
            raise err("UNAUTHENTICATED")
        if tenant is None:
            tenant = await conn.fetchval("SELECT tenant_id FROM memberships WHERE user_id=$1 AND status='active' "
                                         "ORDER BY joined_at LIMIT 1", user_id)
            if tenant is None:
                raise err("FORBIDDEN")
            await db.set_tenant(conn, tenant)
        m = await conn.fetchrow("SELECT id, role FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='active'",
                                tenant, user_id)
        elevated = False
        if m is None:  # platform admins may enter any tenant, always audited
            m = await conn.fetchrow("SELECT id, role FROM memberships WHERE user_id=$1 AND role='platform_admin' "
                                    "AND status='active' LIMIT 1", user_id)
            if m is None:
                raise err("NOT_FOUND")  # same answer for "no such tenant" and "not your tenant"
            elevated = True
        t = await conn.fetchrow("SELECT status FROM tenants WHERE id=$1", tenant)
        if t is None:
            raise err("NOT_FOUND")
        if t["status"] != "active" and request.method not in SAFE_METHODS:
            raise err("FORBIDDEN")  # suspended/archived tenants are read-only
        if elevated:
            await audit.log(conn, tenant_id=tenant, actor_id=user_id, action="platform_admin.access",
                            target_type="tenant", target_id=tenant,
                            metadata={"method": request.method, "path": request.url.path})
    return Ctx(user_id, tenant, m["role"] if not elevated else "platform_admin", m["id"], u["timezone"], u["preferred_language"])


def require_roles(*roles: str):
    async def dep(ctx: Ctx = Depends(get_ctx)) -> Ctx:
        if ctx.role not in roles:
            raise err("FORBIDDEN")
        return ctx
    return dep


def client_ip_hash(request: Request) -> str:
    return short_hash(request.client.host if request.client else "unknown")
