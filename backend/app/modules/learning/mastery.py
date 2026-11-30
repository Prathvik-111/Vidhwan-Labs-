"""Pure scoring functions (no DB, no AI). Deterministic and unit-tested: the formula and weights come from the
pack manifest, never from code."""
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from ..packs.manifest import MasteryCfg


@dataclass
class AttemptRow:
    difficulty: int
    is_correct: bool
    created_at: datetime
    score: float | None = None       # partial credit 0..1 (code pass rate, rubric); None => is_correct


def compute_mastery(attempts: list[AttemptRow], cfg: MasteryCfg, now: datetime) -> tuple[float, str]:
    """mastery = sum(credit * difficulty_w * recency_w) / sum(difficulty_w * recency_w), recency halves every N days."""
    num = den = 0.0
    for a in attempts:
        age_days = max(0.0, (now - a.created_at).total_seconds() / 86400)
        w = cfg.difficulty_weights.get(a.difficulty, 1.0) * 0.5 ** (age_days / cfg.half_life_days)
        den += w
        credit = (1.0 if a.is_correct else 0.0) if a.score is None else min(1.0, max(0.0, float(a.score)))
        num += w * credit
    value = round(100.0 * num / den, 2) if den else 0.0
    n = len(attempts)
    confidence = "low" if n < cfg.min_attempts else ("high" if n >= cfg.high_attempts else "medium")
    return value, confidence


def readiness(weights: dict[str, float], domain_scores: dict[str, float], consistency: float | None) -> dict:
    """Weighted readiness over top-level domains. Domains with no data are EXCLUDED and the remaining weights are
    renormalised, and the result says so (an indicator, never a guarantee)."""
    used, excluded = [], []
    for key, w in weights.items():
        v = consistency if key == "consistency" else domain_scores.get(key)
        (excluded if v is None else used).append((key, w, v))
    excluded = [k for k, _, _ in excluded]
    tw = sum(w for _, w, _ in used)
    score = round(sum(w * v for _, w, v in used) / tw, 1) if tw else None
    return {"score": score,
            "components": [{"key": k, "weight": w, "value": round(v, 1)} for k, w, v in used],
            "excluded": excluded,
            "confidence": "low" if excluded or not used else "ok",
            "explanation": "Weighted average of your topic mastery using the pack's published weights. Areas with no "
                           "practice yet are left out and the weights are rebalanced. This is an indicator, not a guarantee."}


def dec(v: float) -> Decimal:
    return Decimal(str(round(v, 2)))
