"""Keep every workspace on the newest published version of its packs (run after load_pack.py, at every start).

* A workspace that has enabled any version of a pack also gets that pack's newest published version enabled
  (older versions stay enabled, so learners mid-way through an old version keep working).
* Personal (self-signup) workspaces get every pack in PERSONAL_WORKSPACE_PACKS, so packs added later reach
  learners who signed up earlier.
Idempotent: running it twice changes nothing the second time.
"""
import asyncio
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app.core import db  # noqa: E402
from app.core.config import get_settings  # noqa: E402


async def main() -> int:
    personal = get_settings().personal_pack_list
    await db.init_pool()
    added = 0
    try:
        async with db.tx(role="platform_admin") as conn:
            tenants = await conn.fetch("SELECT id, type FROM tenants WHERE status='active'")
            newest = {r["pack_id"]: r["id"] for r in await conn.fetch(
                "SELECT DISTINCT ON (pack_id) pack_id, id FROM pack_versions WHERE status='published' "
                "ORDER BY pack_id, published_at DESC")}
        for t in tenants:
            async with db.tx(tenant_id=t["id"], role="system") as conn:
                used = {r["pack_id"] for r in await conn.fetch(
                    "SELECT DISTINCT pv.pack_id FROM tenant_packs tp JOIN pack_versions pv ON pv.id=tp.pack_version_id "
                    "WHERE tp.tenant_id=$1 AND tp.enabled", t["id"])}
                wanted = used | (set(personal) if t["type"] == "personal" else set())
                for pack_id in sorted(wanted):
                    if pack_id not in newest:
                        continue
                    status = await conn.execute(
                        "INSERT INTO tenant_packs(tenant_id,pack_version_id,enabled) VALUES($1,$2,true) "
                        "ON CONFLICT (tenant_id,pack_version_id) DO NOTHING", t["id"], newest[pack_id])
                    added += status.endswith(" 1")
    finally:
        await db.close_pool()
    print(f"packs synced: {len(tenants)} workspaces checked, {added} pack versions enabled")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
