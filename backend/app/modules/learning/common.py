"""Shared helpers for learning modules: find the learner's active pack profile, check consent."""
from uuid import UUID

from ...core.deps import Ctx
from ...core.errors import err
from ..packs.manifest import Manifest
from ..packs.service import get_manifest


async def active_profile(conn, ctx: Ctx, pack_id: str):
    """The learner's newest active profile for this pack. RLS already limits who can see which profile."""
    row = await conn.fetchrow(
        "SELECT p.id, p.pack_version_id, p.goal, p.daily_minutes, pv.status AS pv_status, "
        "COALESCE(tp.enabled, false) AS enabled FROM learner_pack_profiles p "
        "JOIN pack_versions pv ON pv.id = p.pack_version_id "
        "LEFT JOIN tenant_packs tp ON tp.tenant_id = p.tenant_id AND tp.pack_version_id = p.pack_version_id "
        "WHERE p.membership_id=$1 AND pv.pack_id=$2 AND p.active ORDER BY p.created_at DESC LIMIT 1",
        ctx.membership_id, pack_id)
    if not row:
        raise err("NOT_FOUND", "Activate this pack first.")
    if not row["enabled"] or row["pv_status"] != "published":
        raise err("PACK_DISABLED")
    return row


async def guardian_needed(conn, user_id: UUID, manifest: Manifest) -> bool:
    """Guardian consent applies to minors only: for app-format packs, learners whose age band is one of the pack's
    minor age bands. Backend-format packs (no age bands) keep requiring it for everyone."""
    if "guardian" not in manifest.consent_requirements:
        return False
    app = await conn.fetchval("SELECT app_manifest_json FROM pack_versions WHERE pack_id=$1 AND version=$2",
                              manifest.pack_id, manifest.version)
    if not app:
        return True
    minor_bands = (app.get("consent_requirements") or {}).get("minor_age_bands") or []
    return await conn.fetchval("SELECT age_band FROM users WHERE id=$1", user_id) in minor_bands


async def ensure_consent(conn, user_id: UUID, manifest: Manifest):
    """Latest consent row of each required type must be 'granted' (checked on every restricted action,
    so a revoked consent blocks the very next call)."""
    for need in manifest.consent_requirements:
        if need == "guardian" and not await guardian_needed(conn, user_id, manifest):
            continue
        st = await conn.fetchval("SELECT status FROM consents WHERE user_id=$1 AND consent_type=$2 "
                                 "ORDER BY created_at DESC LIMIT 1", user_id, need)
        if st != "granted":
            raise err("CONSENT_REQUIRED", details={"consentType": need})


def pick_name(names: dict, lang: str, default_lang: str) -> str:
    return names.get(lang) or names.get(default_lang) or next(iter(names.values()))


async def load_manifest_for(conn, profile) -> Manifest:
    return await get_manifest(conn, profile["pack_version_id"])
