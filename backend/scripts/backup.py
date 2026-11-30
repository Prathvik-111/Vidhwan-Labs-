"""Create age-encrypted PostgreSQL backups. Run only with OWNER_DATABASE_URL."""
import asyncio
import os
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryFile

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


async def main() -> int:
    dsn = os.environ.get("OWNER_DATABASE_URL")
    output_dir = Path(os.environ.get("BACKUP_DIR", "backups"))
    output_dir.mkdir(parents=True, exist_ok=True)
    pg_dump = shutil.which(os.environ.get("PG_DUMP_BIN", "pg_dump"))
    if not pg_dump:
        windows_pg_dump = Path(os.environ.get(
            "PG_DUMP_PATH",
            r"C:\Program Files\PostgreSQL\17\bin\pg_dump.exe",
        ))
        if windows_pg_dump.exists():
            pg_dump = str(windows_pg_dump)
    age = shutil.which(os.environ.get("AGE_BIN", "age"))
    recipient = os.environ.get("BACKUP_AGE_RECIPIENT", "").strip()
    if not dsn or not pg_dump or not age or not recipient:
        print("backup unavailable: OWNER_DATABASE_URL, pg_dump, age and BACKUP_AGE_RECIPIENT are required")
        return 1
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    target = output_dir / f"vidhwan-{stamp}.dump.age"
    partial = target.with_suffix(target.suffix + ".partial")
    env = os.environ.copy()
    try:
        with TemporaryFile() as dump_errors, TemporaryFile() as age_errors:
            dump = subprocess.Popen(
                [pg_dump, "--format=custom", "--no-owner", "--dbname", dsn],
                env=env,
                stdout=subprocess.PIPE,
                stderr=dump_errors,
            )
            try:
                encrypt = subprocess.Popen(
                    [age, "--encrypt", "--recipient", recipient, "--output", str(partial)],
                    env=env,
                    stdin=dump.stdout,
                    stderr=age_errors,
                )
            except OSError:
                dump.terminate()
                dump.wait()
                raise
            if dump.stdout is not None:
                dump.stdout.close()
            age_status = encrypt.wait()
            dump_status = dump.wait()
            age_errors.seek(0)
            dump_errors.seek(0)
            age_error = age_errors.read().decode(errors="replace").strip()
            dump_error = dump_errors.read().decode(errors="replace").strip()
        if dump_status or age_status or not partial.is_file() or partial.stat().st_size == 0:
            if dump_error:
                print("database backup failed:", dump_error)
            if age_error:
                print("backup encryption failed:", age_error)
            return 1
        os.replace(partial, target)
    finally:
        partial.unlink(missing_ok=True)
    print(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
