"""Plan engine: a pure function of gaps, minutes and recent history. AI never decides the plan."""
from dataclasses import dataclass
from datetime import datetime


@dataclass
class NodeState:
    node_id: object
    code: str
    name: str
    activity: str | None
    value: float | None          # None => never practised / assessed
    updated_at: datetime | None


@dataclass
class Draft:
    node_id: object
    activity: str
    minutes: int
    reason: str
    score: float


def build_plan(nodes: list[NodeState], budget: int, activity_minutes: dict[str, int], enabled: list[str],
               recent: dict, now: datetime, max_items: int = 8) -> list[Draft]:
    """recent: node_id -> set of statuses from the last 3 days (completed/failed/skipped).
    Score = gap + staleness + adjustments; items are packed greedily into the learner's daily minutes."""
    default_act = "quiz" if "quiz" in enabled else enabled[0]
    scored: list[tuple[float, NodeState]] = []
    for n in nodes:
        gap = 0.6 if n.value is None else (100.0 - n.value) / 100.0
        stale = 0.0
        if n.updated_at is not None:
            stale = min((now - n.updated_at).total_seconds() / 86400 / 30.0, 0.3)
        st = recent.get(n.node_id, set())
        adj = (0.15 if "failed" in st else 0.0) - (0.10 if "completed" in st else 0.0)
        scored.append((gap + stale + adj, n))
    scored.sort(key=lambda t: (-t[0], t[1].code))   # deterministic tie-break

    items: list[Draft] = []
    used = 0
    for sc, n in scored:
        act = n.activity if n.activity in enabled else default_act
        mins = activity_minutes.get(act, 10)
        if used + mins > budget:
            continue                                 # try a shorter item further down the ranking
        reason = f"{n.name}: not assessed yet" if n.value is None else f"{n.name}: {n.value:.0f}%"
        items.append(Draft(n.node_id, act, mins, reason, round(sc, 3)))
        used += mins
        if len(items) >= max_items:
            break
    if not items and scored:                         # budget smaller than every activity: still give ONE item that fits
        sc, n = scored[0]
        act = n.activity if n.activity in enabled else default_act
        items.append(Draft(n.node_id, act, budget, f"{n.name}: quick practice", round(sc, 3)))
    assert sum(i.minutes for i in items) <= budget   # invariant: a plan never exceeds the learner's time
    return items
