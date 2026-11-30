"""The coach app's pack format (packs/<id>/manifest.json + content.json) is the canonical authoring format.

The app reads its own projection of that manifest (see `project_app_manifest`), so the original is stored with
the pack version. The backend engines (plan, mastery, assessment) keep working on the backend `Manifest` model,
which `to_backend_manifest` derives from the app manifest. Where the two models differ, the derivation is
deliberately conservative:
  - "mastery_overview" packs (no single score) become equally weighted readiness internally; the app still shows
    a per-topic overview because it reads the original manifest.
  - minor_safe packs never get open AI conversation in the backend activity list (backend policy), even if the
    app pack offers a constrained tutor.
"""
from __future__ import annotations

import json
import pathlib

_ACTIVITY = {"conversation": "ai_conversation"}          # app name -> backend name
_STREAKS = {"off": "off", "optional": "gentle", "gentle": "gentle", "standard": "standard"}
_FIELD_TYPE = {"select": "enum", "text": "text", "number": "int", "boolean": "bool"}


def _first(value: dict | str | None, lang: str) -> str:
    if isinstance(value, str):
        return value
    value = value or {}
    return value.get(lang) or next(iter(value.values()), "")


def _nest(taxonomy: list[dict]) -> list[dict]:
    """Flat list with parent_code -> nested backend nodes (parents always precede children in app packs)."""
    nodes: dict[str, dict] = {}
    roots: list[dict] = []
    for item in taxonomy:
        node = {"code": item["code"], "name": item["translations"], "type": item.get("type", "topic"), "children": []}
        nodes[item["code"]] = node
        parent = item.get("parent_code")
        (nodes[parent]["children"] if parent else roots).append(node)
    return roots


def to_backend_manifest(app: dict) -> dict:
    lang = app.get("default_language") or app["languages"][0]
    languages = [lang] + [l for l in app["languages"] if l != lang]
    minor_safe = app["safety_profile"] == "minor_safe"
    enabled = [a for a in app["activities"] if a.get("enabled", True)]
    activities = []
    for a in enabled:
        name = _ACTIVITY.get(a["type"], a["type"])
        if minor_safe and name == "ai_conversation":
            continue
        if name not in activities:
            activities.append(name)
    roots = [t["code"] for t in app["taxonomy"] if not t.get("parent_code")]
    sc = app["scoring"]
    if sc["method"] == "level_progress":
        scoring = {"method": "level_progress", "levels": sc.get("level_order") or [l["id"] for l in app.get("levels") or []]}
    else:
        weights = sc.get("readiness_weights") or {code: round(1 / len(roots), 6) for code in roots}
        if sc.get("readiness_weights") is None:   # make the equal split sum to exactly 1.0
            weights[roots[-1]] = round(1 - sum(weights[c] for c in roots[:-1]), 6)
        scoring = {"method": "weighted_readiness", "weights": weights}
    scoring["mastery"] = {
        "formula_version": sc.get("formula_version", "v1"),
        "half_life_days": sc.get("recency_half_life_days", 14),
        "difficulty_weights": {int(k): v for k, v in (sc.get("difficulty_weights") or {}).items()} or {1: 1.0},
        "min_attempts": sc.get("min_attempts_medium", 5),
        "high_attempts": sc.get("min_attempts_high", 15),
    }
    scoring["bands"] = {"weak": sc.get("weak_threshold", 50), "strong": sc.get("strong_threshold", 70)}
    labels = app.get("labels") or {}
    consent = app.get("consent_requirements") or {}
    assessment = app.get("assessment") or {}
    questions = max(1, assessment.get("items_per_topic", 1) * max(1, len(assessment.get("topic_codes") or [])))
    return {
        "schema_version": 1,
        "pack_id": app["pack_id"],
        "version": app["version"],
        "display_name": _first(app["display_name"], lang)[:120],
        "audience": app.get("audience", "general"),
        "safety_profile": app["safety_profile"],
        "languages": languages,
        "goal_types": [g["id"] for g in app["goal_types"]],
        "taxonomy": _nest(app["taxonomy"]),
        "activities": activities,
        "scoring": scoring,
        "plan_templates": [{"id": t["id"], "minutes": t["minutes"]} for t in app["plan_templates"]["templates"]],
        "ai_limits_per_day": dict(app.get("ai_limits_per_day") or {}),
        "labels": dict(labels.get(lang) or {}),
        "translations": {l: dict(labels[l]) for l in languages[1:] if l in labels},
        "theme": dict(app.get("theme") or {}),
        "tone": app.get("tone"),
        "streaks": _STREAKS.get(str((app.get("feature_flags") or {}).get("streaks", "standard")), "standard"),
        "consent_requirements": ["learner"] + (["guardian"] if consent.get("requires_guardian") else []),
        "profile_fields": [
            {"key": f["key"], "type": _FIELD_TYPE.get(f["type"], "text"), "required": bool(f.get("required")),
             "options": [o["value"] if isinstance(o, dict) else o for o in f.get("options") or []]}
            for f in app.get("profile_fields") or []],
        "assessment_templates": {assessment.get("template_id", "baseline"): {
            "questions": min(100, questions), "timed_minutes": assessment.get("duration_minutes") if assessment.get("timed") else None}},
        "activity_minutes": {_ACTIVITY.get(a["type"], a["type"]): a["minutes"] for a in enabled
                             if a.get("minutes") and _ACTIVITY.get(a["type"], a["type"]) in activities},
    }


def to_backend_questions(content: dict) -> list[dict]:
    out = []
    for q in content.get("questions") or []:
        ids = [o["id"] for o in q["options"]]
        out.append({"node": q["node"], "type": "mcq", "difficulty": max(1, min(5, int(q.get("difficulty", 1)))),
                    "language": q.get("language", "en"), "prompt": q["stem"], "options": [o["text"] for o in q["options"]],
                    "answer": ids.index(q["answer"]), "explanation": q.get("explanation")})
    return out


def content_availability(content: dict) -> list[str]:
    """Which (activity, topic) pairs have content, e.g. 'quiz:aptitude.quant' (same rule as the app's contract)."""
    pairs = set()
    for kind, key in (("quiz", "questions"), ("lesson", "lessons"), ("code", "coding_problems"), ("conversation", "interview_sets"),
                      ("conversation", "roleplay_scenarios"), ("conversation", "tutor_scenarios"), ("speaking", "speaking_prompts")):
        for item in content.get(key) or []:
            if item.get("node"):
                pairs.add(f"{kind}:{item['node']}")
    return sorted(pairs)


def project_app_manifest(app: dict, status: str, availability: list[str]) -> dict:
    """What a learner's app receives (contract: GET /packs/{id}/manifest). Never answer keys, prompts or admin settings."""
    sc, plan, consent, assessment = app["scoring"], app["plan_templates"], app["consent_requirements"], app["assessment"]
    return {
        "packId": app["pack_id"], "version": app["version"], "status": status,
        "displayName": app["display_name"], "description": app.get("description"), "safetyProfile": app["safety_profile"],
        "tone": app.get("tone"), "languages": app["languages"], "defaultLanguage": app.get("default_language", "en"),
        "theme": app.get("theme") or {}, "goalTypes": app["goal_types"],
        "taxonomy": [{"code": t["code"], "parentCode": t.get("parent_code"), "type": t["type"], "level": t.get("level"),
                      "translations": t["translations"]} for t in app["taxonomy"]],
        "levels": app.get("levels"),
        "activities": [{"type": a["type"], "minutes": a.get("minutes"), "priority": a.get("priority", "P0"),
                        "settings": dict(a.get("settings") or {})} for a in app["activities"] if a.get("enabled", True)],
        "assessment": {"templateId": assessment["template_id"], "timed": assessment["timed"],
                       "durationMinutes": assessment.get("duration_minutes"), "startRule": assessment.get("start_rule")},
        "scoring": {"method": sc["method"], "formulaVersion": sc.get("formula_version"), "weights": sc.get("readiness_weights"),
                    "weakThreshold": sc.get("weak_threshold"), "strongThreshold": sc.get("strong_threshold"),
                    "levelOrder": sc.get("level_order"), "minAttemptsMedium": sc.get("min_attempts_medium"),
                    "minAttemptsHigh": sc.get("min_attempts_high")},
        "plan": {"allowedDailyMinutes": plan["allowed_daily_minutes"], "defaultDailyMinutes": plan["default_daily_minutes"]},
        "labels": app.get("labels") or {},
        "consent": {"version": consent["version"], "requiresGuardian": consent["requires_guardian"],
                    "ageBandRequired": consent["age_band_required"], "allowedAgeBands": consent["allowed_age_bands"],
                    "minorAgeBands": consent.get("minor_age_bands") or []},
        "profileFields": app.get("profile_fields") or [],
        "featureFlags": app.get("feature_flags") or {},
        "contentAvailability": availability,
    }


def read_app_pack(directory: str | pathlib.Path) -> tuple[dict, dict]:
    d = pathlib.Path(directory)
    manifest = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
    content = json.loads((d / "content.json").read_text(encoding="utf-8")) if (d / "content.json").exists() else {}
    if (d / "prompts.json").exists():          # AI system prompts travel (encrypted) with the content
        content["prompts"] = json.loads((d / "prompts.json").read_text(encoding="utf-8"))
    return manifest, content
