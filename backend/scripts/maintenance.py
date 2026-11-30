"""Run daily (cron / scheduled job) as the schema owner.  python scripts/maintenance.py"""
import asyncio, os
from datetime import date
from pathlib import Path

import asyncpg
from dotenv import load_dotenv
from decimal import Decimal

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


async def main():
    c = await asyncpg.connect(os.environ["OWNER_DATABASE_URL"])
    try:
        r = {}
        r["idempotency_keys"] = await c.execute("DELETE FROM idempotency_keys WHERE created_at < now() - interval '48 hours'")
        r["rate_limits"] = await c.execute("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'")
        cache_deleted = 0
        for _ in range(100):
            result = await c.execute(
                "DELETE FROM ai_cache WHERE cache_key IN ("
                "SELECT cache_key FROM ai_cache WHERE expires_at <= now() "
                "ORDER BY expires_at LIMIT 5000)")
            deleted = int(result.rsplit(" ", 1)[-1])
            cache_deleted += deleted
            if deleted < 5000:
                break
        r["expired_ai_cache"] = str(cache_deleted)
        r["ai_cache_cleanup_incomplete"] = str(
            await c.fetchval("SELECT EXISTS(SELECT 1 FROM ai_cache WHERE expires_at <= now())"))
        r["sessions"] = await c.execute("DELETE FROM auth_sessions WHERE COALESCE(revoked_at, expires_at) < now() - interval '30 days'")
        r["invites"] = await c.execute("DELETE FROM invites WHERE expires_at < now() - interval '30 days'")
        r["expired_assessments"] = await c.execute("UPDATE assessments SET status='expired' WHERE status='in_progress' AND expires_at < now()")
        y, m = date.today().year, date.today().month
        for i in range(-1, 4):
            mm = m + i
            await c.execute("SELECT create_audit_month_partition($1)", date(y + (mm - 1) // 12, (mm - 1) % 12 + 1, 1))
        deletion_rows = await c.fetch(
            "SELECT id,user_id FROM deletion_requests WHERE status='requested' ORDER BY requested_at LIMIT 100")
        processed = 0
        for req in deletion_rows:
            async with c.transaction():
                await c.execute(
                    "UPDATE users SET email_normalized=$2,display_name='Deleted user',age_band=NULL,"
                    "status='deleted',updated_at=now() WHERE id=$1",
                    req["user_id"], f"deleted-{req['user_id']}@invalid.local")
                await c.execute("UPDATE memberships SET status='inactive' WHERE user_id=$1", req["user_id"])
                await c.execute("UPDATE consents SET evidence_ref=NULL WHERE user_id=$1", req["user_id"])
                await c.execute("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", req["user_id"])
                await c.execute(
                    "UPDATE deletion_requests SET status='completed',completed_at=now() WHERE id=$1",
                    req["id"])
                processed += 1
        r["deletion_worker"] = str(processed)
        y, m = date.today().year, date.today().month
        for i in range(0, 4):  # keep next 3 months of AI-usage partitions ready
            mm = m + i
            await c.execute("SELECT create_month_partition($1)", date(y + (mm - 1) // 12, (mm - 1) % 12 + 1, 1))
        reconciled = 0
        actual_rows = await c.fetch(
            "SELECT tenant_id, to_char(created_at,'YYYY-MM') AS period, COALESCE(sum(cost),0) AS actual "
            "FROM ai_usage_logs GROUP BY tenant_id,to_char(created_at,'YYYY-MM')")
        for row in actual_rows:
            reserved = await c.fetchval(
                "SELECT COALESCE(cost,0) FROM usage_counters "
                "WHERE tenant_id=$1 AND scope='budget:tenant' AND period=$2",
                row["tenant_id"], row["period"])
            if reserved is not None:
                await c.execute(
                    "UPDATE usage_counters SET cost=$3 "
                    "WHERE tenant_id=$1 AND scope='budget:tenant' AND period=$2",
                    row["tenant_id"], row["period"], row["actual"])
                await c.execute(
                    "INSERT INTO reconciliation_events(tenant_id,scope,period,reserved_cost,actual_cost,status)"
                    " VALUES($1,'budget:tenant',$2,$3,$4,'reconciled')",
                    row["tenant_id"], row["period"], reserved, row["actual"])
                reconciled += 1
        r["usage_reconciliation"] = str(reconciled)
        for k, v in r.items():
            print(f"{k}: {v}")
    finally:
        await c.close()


if __name__ == "__main__":
    asyncio.run(main())
