"""Module: packs. The manifest schema + the validation rules of the pack loader.

A pack is DATA (YAML/JSON), never code. The engine interprets it, so a bad pack can only fail
validation, never crash or compromise the engine. Appendix A of the spec is illustrative; this is the
concrete schema (taxonomy is a nested tree, so cycles are impossible by construction)."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ...core.fields import Code, Locale

ACTIVITIES = ("quiz", "code", "ai_conversation", "lesson", "reflection", "file_review", "speaking")
SAFETY_PROFILES = ("adult_standard", "minor_safe", "sensitive")
MAX_DEPTH = 4
NonNeg = Annotated[float, Field(ge=0)]


class Node(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Code
    name: dict[str, str] = Field(min_length=1)       # locale -> display name
    type: str = "topic"
    activity: str | None = None                      # preferred practice activity for this node
    children: list["Node"] = []


class MasteryCfg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    formula_version: str = "v1"
    half_life_days: float = Field(default=14, gt=0)
    difficulty_weights: dict[int, float] = {1: 1.0, 2: 1.5, 3: 2.0, 4: 2.5, 5: 3.0}
    min_attempts: int = Field(default=5, ge=1)       # below this => confidence "low"
    high_attempts: int = Field(default=15, ge=1)


class Bands(BaseModel):
    strong: float = Field(default=70, ge=0, le=100)
    weak: float = Field(default=50, ge=0, le=100)


class Scoring(BaseModel):
    model_config = ConfigDict(extra="forbid")
    method: Literal["weighted_readiness", "level_progress"]
    weights: dict[str, NonNeg] = {}
    levels: list[str] = []
    mastery: MasteryCfg = MasteryCfg()
    bands: Bands = Bands()


class PlanTemplate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Code
    minutes: int = Field(ge=5, le=240)


class ProfileField(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Code
    type: Literal["text", "int", "bool", "enum"]
    required: bool = False
    options: list[str] = []
    max_length: int = Field(default=100, ge=1, le=500)


class AssessmentTemplate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    questions: int = Field(default=20, ge=1, le=100)
    timed_minutes: int | None = Field(default=None, ge=1, le=240)


class Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: int = 1
    pack_id: Code
    version: str = Field(pattern=r"^\d+\.\d+(\.\d+)?$")
    display_name: str = Field(min_length=1, max_length=120)
    audience: str
    safety_profile: Literal["adult_standard", "minor_safe", "sensitive"]
    languages: list[Locale] = Field(min_length=1)    # first = default language
    goal_types: list[Code] = Field(min_length=1)
    taxonomy: list[Node] = Field(min_length=1)
    activities: list[Literal["quiz", "code", "ai_conversation", "lesson", "reflection", "file_review", "speaking"]] = Field(min_length=1)
    scoring: Scoring
    plan_templates: list[PlanTemplate] = Field(min_length=1)
    ai_limits_per_day: dict[Code, int] = {}
    labels: dict[str, str]
    translations: dict[Locale, dict[str, str]] = {}   # label translations for non-default languages
    prompts: dict[str, str] = {}
    theme: dict[str, str] = {}
    tone: str | None = None
    streaks: Literal["off", "gentle", "standard"] = "standard"
    consent_requirements: list[Literal["learner", "guardian"]] = []
    profile_fields: list[ProfileField] = []
    assessment_templates: dict[Code, AssessmentTemplate] = {"baseline": AssessmentTemplate()}
    activity_minutes: dict[str, int] = {"quiz": 10, "code": 25, "lesson": 5, "ai_conversation": 15,
                                        "reflection": 5, "file_review": 10, "speaking": 10}


class QuestionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node: Code
    type: Literal["mcq"] = "mcq"
    difficulty: int = Field(ge=1, le=5)
    language: Locale
    prompt: str = Field(min_length=1, max_length=2000)
    options: list[str] = Field(min_length=2, max_length=6)
    answer: int = Field(ge=0)                        # index of the correct option (verified by a subject expert)
    explanation: str | None = Field(default=None, max_length=2000)


class PackValidationError(Exception):
    def __init__(self, errors: dict[str, str]):
        self.errors = errors
        super().__init__("pack validation failed")


@dataclass
class FlatNode:
    node: Node
    parent_code: str | None
    depth: int
    root_code: str
    path: str


@dataclass
class ValidatedPack:
    manifest: Manifest
    questions: list[QuestionIn]
    nodes: list[FlatNode]
    warnings: list[str] = field(default_factory=list)

    @property
    def manifest_json(self) -> dict:
        return self.manifest.model_dump(mode="json")

    @property
    def manifest_hash(self) -> str:
        return hashlib.sha256(json.dumps(self.manifest_json, sort_keys=True).encode()).hexdigest()


def _path(loc) -> str:
    out = ""
    for p in loc:
        out += f"[{p}]" if isinstance(p, int) else (f".{p}" if out else str(p))
    return out or "$"


def _pyd_errors(e: ValidationError, prefix: str = "") -> dict[str, str]:
    return {(prefix + _path(x["loc"])) if prefix else _path(x["loc"]): x["msg"] for x in e.errors()}


def flatten(nodes: list[Node], parent: str | None = None, depth: int = 0, root: str | None = None, path: str = "taxonomy") -> list[FlatNode]:
    out: list[FlatNode] = []
    for i, n in enumerate(nodes):
        p = f"{path}[{i}]"
        r = root or n.code
        out.append(FlatNode(n, parent, depth, r, p))
        out += flatten(n.children, n.code, depth + 1, r, p + ".children")
    return out


def validate_pack(manifest_raw: dict, questions_raw: list[dict] | None = None) -> ValidatedPack:
    """Structural checks (pydantic) then semantic checks. Collects ALL problems, path -> message."""
    try:
        m = Manifest.model_validate(manifest_raw)
    except ValidationError as e:
        raise PackValidationError(_pyd_errors(e))
    errors: dict[str, str] = {}
    flat = flatten(m.taxonomy)
    langs = m.languages
    if len(set(langs)) != len(langs):
        errors["languages"] = "duplicate languages"

    # taxonomy
    seen: dict[str, str] = {}
    for f in flat:
        if f.node.code in seen:
            errors[f.path + ".code"] = f"duplicate node code '{f.node.code}' (first at {seen[f.node.code]})"
        seen[f.node.code] = f.path
        if f.depth >= MAX_DEPTH:
            errors[f.path] = f"taxonomy deeper than {MAX_DEPTH} levels"
        missing = [l for l in langs if l not in f.node.name]
        if missing:
            errors[f.path + ".name"] = f"missing translations for {', '.join(missing)}"
        if f.node.activity and f.node.activity not in m.activities:
            errors[f.path + ".activity"] = f"activity '{f.node.activity}' is not enabled in this pack"
    roots = {f.node.code for f in flat if f.depth == 0}

    # scoring
    sc = m.scoring
    if sc.method == "weighted_readiness":
        total = round(sum(sc.weights.values()), 6)
        if not sc.weights:
            errors["scoring.weights"] = "weights are required for weighted_readiness"
        elif abs(total - 1.0) > 1e-6:
            errors["scoring.weights"] = f"scoring.weights sums to {total:.2f}, expected 1.00"
        bad = [k for k in sc.weights if k not in roots and k != "consistency"]
        if bad:
            errors["scoring.weights"] = f"unknown weight keys: {', '.join(bad)} (use top-level node codes or 'consistency')"
    elif not sc.levels:
        errors["scoring.levels"] = "levels are required for level_progress"
    if sc.mastery.high_attempts < sc.mastery.min_attempts:
        errors["scoring.mastery.high_attempts"] = "must be >= min_attempts"
    if sc.bands.weak > sc.bands.strong:
        errors["scoring.bands"] = "weak threshold cannot exceed strong threshold"

    # plan templates / activity minutes / limits
    ids = [t.id for t in m.plan_templates]
    if len(set(ids)) != len(ids):
        errors["plan_templates"] = "duplicate template ids"
    if len({t.minutes for t in m.plan_templates}) != len(m.plan_templates):
        errors["plan_templates"] = "two templates share the same minutes"
    for a, mins in m.activity_minutes.items():
        if a not in ACTIVITIES or mins < 1 or mins > 240:
            errors[f"activity_minutes.{a}"] = "unknown activity or minutes outside 1-240"
    for k, v in m.ai_limits_per_day.items():
        if v < 0:
            errors[f"ai_limits_per_day.{k}"] = "must be >= 0"

    # labels / translations
    for req in ("score_name", "coach_name"):
        if req not in m.labels:
            errors[f"labels.{req}"] = "required label"
    for l in langs[1:]:
        tr = m.translations.get(l, {})
        miss = [k for k in m.labels if k not in tr]
        if miss:
            errors[f"translations.{l}"] = f"missing label keys: {', '.join(miss)}"

    # safety
    if m.safety_profile == "minor_safe":
        if "ai_conversation" in m.activities:
            errors["activities"] = "minor_safe packs cannot enable open AI conversation"
        if "guardian" not in m.consent_requirements:
            errors["consent_requirements"] = "minor_safe packs must require guardian consent"
    if m.safety_profile == "sensitive":
        errors["safety_profile"] = "'sensitive' is a configuration hook only; not publishable in this release"

    # questions
    leaves = {f.node.code for f in flat if not f.node.children}
    qs: list[QuestionIn] = []
    counts: dict[tuple[str, str], int] = {}
    for i, raw in enumerate(questions_raw or []):
        try:
            q = QuestionIn.model_validate(raw)
        except ValidationError as e:
            errors.update(_pyd_errors(e, f"questions[{i}]."))
            continue
        qs.append(q)
        pre = f"questions[{i}]"
        if q.node not in leaves:
            errors[pre + ".node"] = f"'{q.node}' is not a leaf node of the taxonomy"
        if q.language not in langs:
            errors[pre + ".language"] = f"'{q.language}' is not an enabled language"
        if q.answer >= len(q.options):
            errors[pre + ".answer"] = "answer index is outside the options list"
        if q.difficulty not in sc.mastery.difficulty_weights:
            errors[pre + ".difficulty"] = "no difficulty weight configured for this level"
        counts[(q.node, q.language)] = counts.get((q.node, q.language), 0) + 1
    if errors:
        raise PackValidationError(errors)
    warnings = [f"node '{n}' has only {counts.get((n, langs[0]), 0)} question(s) in '{langs[0]}' (>=5 recommended)"
                for n in sorted(leaves) if counts.get((n, langs[0]), 0) < 5 and qs]
    return ValidatedPack(m, qs, flat, warnings)
