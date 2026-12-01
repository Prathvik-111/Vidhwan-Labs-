"""Apply SQL migrations as the schema owner. Usage: python scripts/migrate.py"""
import asyncio, os, pathlib, sys
from datetime import date

import asyncpg
from dotenv import load_dotenv

MIG_DIR = pathlib.Path(__file__).resolve().parent.parent / "migrations"
load_dotenv(MIG_DIR.parent / ".env")


def _lit(s: str) -> str:  # DDL cannot use bind params; quote safely
    return "'" + s.replace("'", "''") + "'"


async def main() -> None:
    dsn = os.environ["OWNER_DATABASE_URL"]
    pw = os.environ.get("APP_DB_PASSWORD")
    conn = await asyncpg.connect(dsn)
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname='vidhwan_app'")
        if not exists:
            await conn.execute(f"CREATE ROLE vidhwan_app LOGIN PASSWORD {_lit(pw)}" if pw
                               else "CREATE ROLE vidhwan_app NOLOGIN")
        elif pw:
            await conn.execute(f"ALTER ROLE vidhwan_app LOGIN PASSWORD {_lit(pw)}")
        # Row-level security only protects data if the app role can neither bypass it nor act as superuser.
        # New roles have neither attribute; only a superuser may change them, so check instead of always altering
        # (managed databases such as Render's do not give the owner superuser rights).
        attrs = await conn.fetchrow("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='vidhwan_app'")
        if attrs["rolsuper"] or attrs["rolbypassrls"]:
            await conn.execute("ALTER ROLE vidhwan_app NOBYPASSRLS NOSUPERUSER")
        await conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY, applied_at timestamptz DEFAULT now())")
        done = {r["version"] for r in await conn.fetch("SELECT version FROM schema_migrations")}
        for f in sorted(MIG_DIR.glob("*.sql")):
            if f.name in done:
                continue
            async with conn.transaction():
                await conn.execute(f.read_text())
                await conn.execute("INSERT INTO schema_migrations(version) VALUES($1)", f.name)
            print("applied", f.name)
        # monthly partitions for the AI usage log: previous month .. +3 months
        y, m = date.today().year, date.today().month
        for i in range(-1, 4):
            mm = m + i
            await conn.execute("SELECT create_month_partition($1)", date(y + (mm - 1) // 12, (mm - 1) % 12 + 1, 1))
            if await conn.fetchval("SELECT 1 FROM pg_proc WHERE proname='create_audit_month_partition'"):
                await conn.execute("SELECT create_audit_month_partition($1)", date(y + (mm - 1) // 12, (mm - 1) % 12 + 1, 1))
        print("migrations up to date")
    finally:
        await conn.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
