// Mastery and readiness (spec Appendix B). Deterministic, configured from the pack manifest.
// mastery = Σ(score × difficultyWeight × recencyWeight) ÷ Σ(difficultyWeight × recencyWeight)

const DAY_MS = 24 * 60 * 60 * 1000;

export function confidenceFor(attempts, scoring) {
  if (attempts >= (scoring.min_attempts_high ?? 6)) return "high";
  if (attempts >= (scoring.min_attempts_medium ?? 3)) return "medium";
  return "low";
}

/**
 * @param {Array<{node:string, score:number, difficulty:number, at:string}>} responses score in [0,1]
 * @param {object} scoring pack manifest scoring block
 * @param {Date} now
 */
export function computeMastery(responses, scoring, now = new Date()) {
  const halfLife = scoring.recency_half_life_days ?? 14;
  const difficultyWeights = scoring.difficulty_weights ?? { 1: 1, 2: 1.5, 3: 2 };
  const byNode = new Map();
  for (const response of responses) {
    if (!byNode.has(response.node)) byNode.set(response.node, []);
    byNode.get(response.node).push(response);
  }
  const result = {};
  for (const [node, list] of byNode) {
    let numerator = 0;
    let denominator = 0;
    let lastAt = null;
    for (const response of list) {
      const ageDays = Math.max(0, (now.getTime() - new Date(response.at).getTime()) / DAY_MS);
      const recency = Math.pow(0.5, ageDays / halfLife);
      const difficulty = Number(difficultyWeights[String(response.difficulty)] ?? 1);
      const score = Math.min(1, Math.max(0, Number(response.score)));
      numerator += score * difficulty * recency;
      denominator += difficulty * recency;
      if (!lastAt || response.at > lastAt) lastAt = response.at;
    }
    const value = denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : 0;
    result[node] = {
      node,
      value,
      attempts: list.length,
      confidence: confidenceFor(list.length, scoring),
      formulaVersion: scoring.formula_version ?? "mastery-v1",
      updatedAt: lastAt,
    };
  }
  return result;
}

export function topicNodes(manifest) {
  return manifest.taxonomy.filter((node) => node.type === "topic");
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 };
const RANK_CONFIDENCE = ["low", "medium", "high"];

/** Domain-level aggregation: average of topic mastery values that have evidence. */
export function domainSummary(manifest, mastery) {
  const domains = manifest.taxonomy.filter((node) => node.type === "domain");
  return domains.map((domain) => {
    const topics = topicNodes(manifest).filter((node) => node.parent_code === domain.code);
    const withData = topics.map((topic) => mastery[topic.code]).filter(Boolean);
    const attempts = withData.reduce((sum, item) => sum + item.attempts, 0);
    const confidence = withData.length < topics.length
      ? "low"
      : RANK_CONFIDENCE[Math.min(...withData.map((item) => CONFIDENCE_RANK[item.confidence]))];
    return {
      code: domain.code,
      value: Math.round(mean(withData.map((item) => item.value)) * 10) / 10,
      coverage: topics.length ? withData.length / topics.length : 0,
      attempts,
      confidence: withData.length === 0 ? "low" : confidence,
    };
  });
}

/**
 * Consistency = 50% active-day ratio over the last 30 days + 50% plan completion ratio.
 */
export function consistencyScore({ activeDaysLast30 = 0, planItemsTerminal = 0, planItemsCompleted = 0 }) {
  const activeRatio = Math.min(1, activeDaysLast30 / 30);
  const completionRatio = planItemsTerminal ? planItemsCompleted / planItemsTerminal : 0;
  return Math.round((activeRatio * 0.5 + completionRatio * 0.5) * 1000) / 10;
}

/**
 * Readiness (weighted) or level progress, per manifest.scoring.method.
 * Always returns an explanation so the UI can show how it was derived (E9).
 */
export function computeReadiness(manifest, mastery, activity = {}) {
  const scoring = manifest.scoring;
  const domains = domainSummary(manifest, mastery);
  if (scoring.method === "level_progress") return computeLevel(manifest, mastery, domains);

  if (scoring.method === "readiness" && scoring.readiness_weights) {
    const weights = scoring.readiness_weights;
    const components = Object.entries(weights).map(([key, weight]) => {
      if (key === "consistency") {
        const value = consistencyScore(activity);
        return { key, weight, value, confidence: activity.planItemsTerminal >= 5 ? "medium" : "low" };
      }
      const domain = domains.find((item) => item.code === key);
      return { key, weight, value: domain?.value ?? 0, confidence: domain?.confidence ?? "low", coverage: domain?.coverage ?? 0 };
    });
    const totalWeight = components.reduce((sum, item) => sum + item.weight, 0) || 1;
    const score = Math.round((components.reduce((sum, item) => sum + item.weight * item.value, 0) / totalWeight) * 10) / 10;
    const confidence = RANK_CONFIDENCE[Math.min(...components.map((item) => CONFIDENCE_RANK[item.confidence]))];
    return {
      method: "readiness",
      score,
      confidence,
      components,
      domains,
      formulaVersion: scoring.formula_version,
      explanation: {
        code: "weighted_readiness",
        weights,
        note: "indicator_not_guarantee",
      },
    };
  }

  // mastery_overview: average of domain values, no single high-stakes score for minors.
  const withData = domains.filter((domain) => domain.coverage > 0);
  return {
    method: "mastery_overview",
    score: Math.round(mean(withData.map((domain) => domain.value)) * 10) / 10,
    confidence: withData.length < domains.length ? "low" : RANK_CONFIDENCE[Math.min(...withData.map((d) => CONFIDENCE_RANK[d.confidence]))],
    components: [],
    domains,
    formulaVersion: scoring.formula_version,
    explanation: { code: "average_topic_mastery", note: "indicator_not_guarantee" },
  };
}

export function computeLevel(manifest, mastery, domains = domainSummary(manifest, mastery)) {
  const scoring = manifest.scoring;
  const order = scoring.level_order ?? ["A1", "A2", "B1"];
  const pass = scoring.level_pass_mastery ?? 70;
  const topics = topicNodes(manifest);
  const perLevel = order.map((level) => {
    const nodes = topics.filter((node) => node.level === level);
    const withData = nodes.map((node) => mastery[node.code]).filter(Boolean);
    const value = Math.round(mean(withData.map((item) => item.value)) * 10) / 10;
    const coverage = nodes.length ? withData.length / nodes.length : 0;
    return { level, value, coverage, achieved: coverage >= 0.5 && value >= pass };
  });
  let current = order[0];
  for (const entry of perLevel) {
    if (entry.achieved) current = order[Math.min(order.indexOf(entry.level) + 1, order.length - 1)];
    else break;
  }
  const working = perLevel.find((entry) => entry.level === current);
  const attempts = Object.values(mastery).reduce((sum, item) => sum + item.attempts, 0);
  return {
    method: "level_progress",
    level: current,
    progressInLevel: working ? Math.min(100, Math.round((working.value / pass) * working.coverage * 100)) : 0,
    perLevel,
    confidence: confidenceFor(attempts, scoring),
    domains,
    formulaVersion: scoring.formula_version,
    explanation: { code: "level_progress", passMastery: pass, note: "indicator_not_guarantee" },
  };
}

export function weakAndStrong(manifest, mastery) {
  const weak = [];
  const strong = [];
  for (const node of topicNodes(manifest)) {
    const entry = mastery[node.code];
    if (!entry) continue;
    if (entry.value < manifest.scoring.weak_threshold) weak.push(entry);
    else if (entry.value >= manifest.scoring.strong_threshold) strong.push(entry);
  }
  weak.sort((a, b) => a.value - b.value);
  strong.sort((a, b) => b.value - a.value);
  return { weak, strong };
}
