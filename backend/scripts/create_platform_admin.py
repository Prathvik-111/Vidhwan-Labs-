"""Create the first platform admin.  python scripts/create_platform_admin.py you@example.com   (asks for password)"""
import asyncio, getpass, os, pathlib, sys

import asyncpg
from uuid import uuid4

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app.core import db  # noqa: E402
from app.core.security import hash_password  # noqa: E402


async def create_platform_admin(email: str, password: str):
    """Returns user id. Safe to call after db.init_pool()."""
    uid, tid = uuid4(), uuid4()
    pw = await hash_password(password)
    async with db.tx(actor_id=uid, tenant_id=tid, role="platform_admin") as conn:
        # Created by an operator on the server, so the address is trusted: verified from the start.
        await conn.execute("INSERT INTO users(id,email_normalized,password_hash,display_name,email_verified_at) "
                           "VALUES($1,$2,$3,'Platform admin',now())",
                           uid, email.lower().strip(), pw)
        await conn.execute("INSERT INTO tenants(id,name,type) VALUES($1,$2,'company')", tid, f"Vidhwan Platform {str(tid)[:8]}")
        await conn.execute("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'platform_admin')", tid, uid)
    return uid


async def main():
    email = sys.argv[1]
    # ADMIN_PASSWORD lets setup scripts pass it without a terminal prompt (never put it on the command line).
    pw = os.environ.get("ADMIN_PASSWORD") or getpass.getpass("Password (min 10 chars): ")
    if len(pw) < 10:
        sys.exit("password too short")
    await db.init_pool()
    try:
        print("created platform admin", await create_platform_admin(email, pw))
    except asyncpg.UniqueViolationError:
        print(f"platform admin {email} already exists (unchanged)")
    finally:
        await db.close_pool()


if __name__ == "__main__":
    asyncio.run(main())
