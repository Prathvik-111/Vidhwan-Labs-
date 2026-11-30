"""The coach app's readiness rules (port of src/mock-server/engine/mastery.js), applied to the app-format pack
manifest. Pure functions: `mastery` is {topic_code: {"node", "value", "attempts", "confidence", ...}}."""
from __future__ import annotations

RANK = {"low": 0, "medium": 1, "high": 2}
BY_RANK = ["low", "medium", "high"]


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _r1(v: float) -> float:
    return round(v * 10) / 10


def confidence_for(attempts: int, scoring: dict) -> str:
    if attempts >= scoring.get("min_attempts_high", 6):
        return "high"
    if attempts >= scoring.get("min_attempts_medium", 3):
        return "medium"
    return "low"


def topic_nodes(app: dict) -> list[dict]:
    return [n for n in app["taxonomy"] if n["type"] == "topic"]


def domain_summary(app: dict, mastery: dict) -> list[dict]:
    out = []
    for domain in (n for n in app["taxonomy"] if n["type"] == "domain"):
        topics = [t for t in topic_nodes(app) if t.get("parent_code") == domain["code"]]
        with_data = [mastery[t["code"]] for t in topics if t["code"] in mastery]
        if not with_data or len(with_data) < len(topics):
            confidence = "low"
        else:
            confidence = BY_RANK[min(RANK[m["confidence"]] for m in with_data)]
        out.append({"code": domain["code"], "value": _r1(_mean([m["value"] for m in with_data])),
                    "coverage": len(with_data) / len(topics) if topics else 0,
                    "attempts": sum(m["attempts"] for m in with_data), "confidence": confidence})
    return out


def consistency_score(stats: dict) -> float:
    """50% active-day ratio over the last 30 days + 50% plan completion ratio."""
    active = min(1.0, stats.get("activeDaysLast30", 0) / 30)
    terminal = stats.get("planItemsTerminal", 0)
    completion = stats.get("planItemsCompleted", 0) / terminal if terminal else 0.0
    return round((active * 0.5 + completion * 0.5) * 1000) / 10


def compute_level(app: dict, mastery: dict, domains: list[dict]) -> dict:
    sc = app["scoring"]
    order = sc.get("level_order") or ["A1", "A2", "B1"]
    passing = sc.get("level_pass_mastery", 70)
    topics = topic_nodes(app)
    per_level = []
    for level in order:
        nodes = [t for t in topics if t.get("level") == level]
        with_data = [mastery[t["code"]] for t in nodes if t["code"] in mastery]
        value = _r1(_mean([m["value"] for m in with_data]))
        coverage = len(with_data) / len(nodes) if nodes else 0
        per_level.append({"level": level, "value": value, "coverage": coverage,
                          "achieved": coverage >= 0.5 and value >= passing})
    current = order[0]
    for entry in per_level:
        if not entry["achieved"]:
            break
        current = order[min(order.index(entry["level"]) + 1, len(order) - 1)]
    working = next((e for e in per_level if e["level"] == current), None)
    attempts = sum(m["attempts"] for m in mastery.values())
    return {"method": "level_progress", "level": current,
            "progressInLevel": min(100, round(working["value"] / passing * working["coverage"] * 100)) if working else 0,
            "perLevel": per_level, "confidence": confidence_for(attempts, sc), "domains": domains,
            "formulaVersion": sc.get("formula_version"),
            "explanation": {"code": "level_progress", "passMastery": passing, "note": "indicator_not_guarantee"}}


def compute_readiness(app: dict, mastery: dict, stats: dict) -> dict:
    sc = app["scoring"]
    domains = domain_summary(app, mastery)
    if sc["method"] == "level_progress":
        return compute_level(app, mastery, domains)
    weights = sc.get("readiness_weights")
    if sc["method"] == "readiness" and weights:
        components = []
        for key, weight in weights.items():
            if key == "consistency":
                components.append({"key": key, "weight": weight, "value": consistency_score(stats),
                                   "confidence": "medium" if stats.get("planItemsTerminal", 0) >= 5 else "low"})
                continue
            d = next((x for x in domains if x["code"] == key), None)
            components.append({"key": key, "weight": weight, "value": d["value"] if d else 0,
                               "confidence": d["confidence"] if d else "low", "coverage": d["coverage"] if d else 0})
        total = sum(c["weight"] for c in components) or 1
        return {"method": "readiness", "score": _r1(sum(c["weight"] * c["value"] for c in components) / total),
                "confidence": BY_RANK[min(RANK[c["confidence"]] for c in components)], "components": components,
                "domains": domains, "formulaVersion": sc.get("formula_version"),
                "explanation": {"code": "weighted_readiness", "weights": weights, "note": "indicator_not_guarantee"}}
    with_data = [d for d in domains if d["coverage"] > 0]   # mastery_overview: no single high-stakes score for minors
    confidence = "low" if len(with_data) < len(domains) or not with_data else BY_RANK[min(RANK[d["confidence"]] for d in with_data)]
    return {"method": "mastery_overview", "score": _r1(_mean([d["value"] for d in with_data])), "confidence": confidence,
            "components": [], "domains": domains, "formulaVersion": sc.get("formula_version"),
            "explanation": {"code": "average_topic_mastery", "note": "indicator_not_guarantee"}}


def weak_and_strong(app: dict, mastery: dict) -> tuple[list[dict], list[dict]]:
    weak, strong = [], []
    for node in topic_nodes(app):
        entry = mastery.get(node["code"])
        if not entry:
            continue
        if entry["value"] < app["scoring"]["weak_threshold"]:
            weak.append(entry)
        elif entry["value"] >= app["scoring"]["strong_threshold"]:
            strong.append(entry)
    weak.sort(key=lambda e: e["value"])
    strong.sort(key=lambda e: -e["value"])
    return weak, strong


# ---------------------------------------------------------------- plan (port of src/mock-server/engine/plan.js)

class PlanConfigurationError(Exception):
    def __init__(self, details: dict):
        super().__init__("PLAN_CONFIGURATION_INVALID")
        self.details = details


def select_template(app: dict, daily_minutes: int) -> dict:
    block = app["plan_templates"]
    if daily_minutes not in block["allowed_daily_minutes"]:
        raise PlanConfigurationError({"allowed": block["allowed_daily_minutes"]})
    exact = next((t for t in block["templates"] if t["minutes"] == daily_minutes), None)
    if exact:
        return exact
    fitting = sorted((t for t in block["templates"] if t["minutes"] <= daily_minutes), key=lambda t: -t["minutes"])
    if not fitting:
        raise PlanConfigurationError({"allowed": block["allowed_daily_minutes"]})
    return fitting[0]


def _activity(app: dict, kind: str | None) -> dict | None:
    return next((a for a in app["activities"] if a["type"] == kind and a.get("enabled", True)), None) if kind else None


def generate_plan(app: dict, mastery: dict, daily_minutes: int, carry_over: list[str], available: set[str],
                  recent_nodes: list[str] | None = None) -> dict:
    """Items: [{activityType, nodeCode, minutes, reason}] (app activity names). Deterministic."""
    template = select_template(app, daily_minutes)
    block = app["plan_templates"]
    domain_activity = block.get("activity_for_domain") or {}
    candidates = []
    for node in topic_nodes(app):
        kind = domain_activity.get(node.get("parent_code"))
        activity = _activity(app, kind)
        if not activity or f"{kind}:{node['code']}" not in available:
            continue
        entry = mastery.get(node["code"])
        priority = -1 if node["code"] in carry_over else (entry["value"] if entry else 55)
        candidates.append({"node": node, "type": kind, "activity": activity, "entry": entry, "priority": priority})
    candidates.sort(key=lambda c: (c["priority"], (c["entry"] or {}).get("attempts", 0), c["node"]["code"]))

    items: list[dict] = []
    total = 0
    used = set(recent_nodes or [])
    max_items = template.get("max_items", 4)

    def push(c, kind=None, minutes=None):
        nonlocal total
        code = c["node"]["code"]
        if code in carry_over:
            reason = {"code": "rescheduled", "node": code}
        elif c["entry"]:
            v = c["entry"]["value"]
            reason = {"code": "weak_topic" if v < app["scoring"]["weak_threshold"] else "keep_practising", "node": code, "mastery": round(v)}
        else:
            reason = {"code": "not_started", "node": code}
        m = minutes if minutes is not None else c["activity"]["minutes"]
        items.append({"activityType": kind or c["type"], "nodeCode": code, "minutes": m, "reason": reason})
        total += m
        used.add(code)

    warmup_type = block.get("warmup_activity")
    warmup = _activity(app, warmup_type)
    if warmup and candidates and f"{warmup_type}:{candidates[0]['node']['code']}" in available and warmup["minutes"] <= daily_minutes:
        push(candidates[0], warmup_type, warmup["minutes"])

    mix = block.get("mix")
    mix_index = 0
    pool = [c for c in candidates if mix or c["node"]["code"] not in used]
    guard = 0
    while len(items) < max_items and guard < 200:
        guard += 1
        candidate = None
        if mix:
            wanted = mix[mix_index % len(mix)]
            mix_index += 1
            candidate = next((c for c in pool if c["node"]["code"] not in used and
                              (c["type"] == wanted or (wanted == "speaking" and c["type"] == "conversation"))), None)
            speaking = _activity(app, "speaking")
            if (wanted == "speaking" and candidate and speaking and total + speaking["minutes"] <= daily_minutes
                    and f"speaking:{candidate['node']['code']}" in available):
                push(candidate, "speaking", speaking["minutes"])
                continue
            if candidate is None:
                candidate = next((c for c in pool if c["node"]["code"] not in used), None)
        else:
            candidate = next((c for c in pool if c["node"]["code"] not in used), None)
        if candidate is None:
            break
        if total + candidate["activity"]["minutes"] > daily_minutes:
            used.add(candidate["node"]["code"])
            continue
        push(candidate)
    if not items:
        raise PlanConfigurationError({"allowed": block["allowed_daily_minutes"]})
    return {"templateId": template["id"], "totalMinutes": total, "dailyMinutes": daily_minutes, "items": items}
