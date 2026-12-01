"""Pack loader CLI.  python scripts/load_pack.py <pack folder> [--dry-run]
Accepts the coach app's pack format (manifest.json + content.json, e.g. ../packs/placement) or the backend's
YAML format (manifest.yaml + questions/*.json). Validates, then publishes an immutable version."""
import asyncio, json, pathlib, sys

import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app.core import db  # noqa: E402
from app.core.errors import AppError  # noqa: E402
from app.modules.learning.code_content import validate_app_code_problems, validate_code_problems  # noqa: E402
from app.modules.packs.app_format import (content_availability, read_app_pack, to_backend_manifest,  # noqa: E402
                                         to_backend_questions)
from app.modules.packs.manifest import PackValidationError, validate_pack  # noqa: E402
from app.modules.packs.service import backfill_app_content, publish  # noqa: E402


def read_pack(folder: pathlib.Path):
    manifest = yaml.safe_load((folder / "manifest.yaml").read_text(encoding="utf-8"))
    questions = []
    for f in sorted((folder / "questions").glob("*.json")):
        questions += json.loads(f.read_text(encoding="utf-8"))
    coding_file = folder / "coding_problems.json"
    coding_problems = json.loads(coding_file.read_text(encoding="utf-8")) if coding_file.exists() else []
    return manifest, questions, coding_problems


async def main(folder: str, dry: bool) -> int:
    app_manifest = availability = content = None
    app_coding_problems = None
    if (pathlib.Path(folder) / "manifest.json").exists():   # coach app format (canonical)
        app_manifest, content = read_app_pack(folder)
        manifest, questions, raw_coding_problems = to_backend_manifest(app_manifest), to_backend_questions(content), []
        availability = content_availability(content)
    else:
        manifest, questions, raw_coding_problems = read_pack(pathlib.Path(folder))
    try:
        vp = validate_pack(manifest, questions)
        if content is not None:
            app_coding_problems = validate_app_code_problems(
                content.get("coding_problems") or [], {node.node.code for node in vp.nodes})
        coding_problems = validate_code_problems(
            raw_coding_problems, {node.node.code for node in vp.nodes})
    except PackValidationError as e:
        print("PACK INVALID:")
        for path, msg in e.errors.items():
            print(f"  - {path}: {msg}")
        return 1
    print(f"valid: {vp.manifest.pack_id} {vp.manifest.version} "
          f"({len(vp.nodes)} nodes, {len(vp.questions)} questions, "
          f"{len(app_coding_problems) if app_coding_problems is not None else len(coding_problems)} coding problems)")
    for w in vp.warnings:
        print("  warning:", w)
    if dry:
        return 0
    await db.init_pool()
    try:
        async with db.tx(role="system") as conn:
            print("published:", await publish(conn, vp, None, coding_problems, app_manifest, availability, content))
    except AppError as e:
        if content is not None and e.code == "CONFLICT":
            async with db.tx(role="system") as conn:
                if await backfill_app_content(conn, vp.manifest.pack_id, vp.manifest.version, content):
                    print(f"published: {vp.manifest.pack_id} {vp.manifest.version} already existed; stored its content (one-time upgrade)")
                    return 0
            print(f"published: {vp.manifest.pack_id} {vp.manifest.version} already present")
            return 0
        print("NOT PUBLISHED:", e.message)
        return 1
    finally:
        await db.close_pool()
    return 0


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        sys.exit("usage: load_pack.py <pack folder> [--dry-run]")
    sys.exit(asyncio.run(main(args[0], "--dry-run" in sys.argv)))
