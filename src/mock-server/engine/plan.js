// Rule-based daily plan engine (spec E6). AI never decides what goes in the plan.
import { topicNodes } from "./mastery.js";

export class PlanConfigurationError extends Error {
  constructor(message, details) {
    super(message);
    this.code = "PLAN_CONFIGURATION_INVALID";
    this.details = details;
  }
}

export function selectTemplate(manifest, dailyMinutes) {
  const block = manifest.plan_templates;
  if (!block.allowed_daily_minutes.includes(dailyMinutes)) {
    throw new PlanConfigurationError("Daily minutes not offered by this pack", { allowed: block.allowed_daily_minutes });
  }
  const exact = block.templates.find((template) => template.minutes === dailyMinutes);
  if (exact) return exact;
  const fitting = block.templates.filter((template) => template.minutes <= dailyMinutes).sort((a, b) => b.minutes - a.minutes)[0];
  if (!fitting) throw new PlanConfigurationError("No plan template fits the selected time", { allowed: block.allowed_daily_minutes });
  return fitting;
}

function activityConfig(manifest, type) {
  return manifest.activities.find((activity) => activity.type === type && activity.enabled !== false);
}

/**
 * @param {object} input
 * @param {object} input.manifest
 * @param {Record<string, {value:number, attempts:number}>} input.mastery
 * @param {number} input.dailyMinutes
 * @param {string[]} [input.carryOver] node codes skipped/failed recently (reschedule quietly)
 * @param {string[]} [input.recentNodes] node codes already practised today (avoid repeats)
 * @param {Set<string>} [input.availableContent] node codes that have content for their activity
 * @returns {{templateId:string, totalMinutes:number, items:Array}}
 */
export function generatePlan({ manifest, mastery, dailyMinutes, carryOver = [], recentNodes = [], availableContent }) {
  const template = selectTemplate(manifest, dailyMinutes);
  const block = manifest.plan_templates;
  const domainActivity = block.activity_for_domain ?? {};
  const candidates = [];

  for (const node of topicNodes(manifest)) {
    const activityType = domainActivity[node.parent_code];
    const activity = activityType && activityConfig(manifest, activityType);
    if (!activity) continue;
    if (availableContent && !availableContent.has(`${activityType}:${node.code}`)) continue;
    const entry = mastery[node.code];
    const priority = carryOver.includes(node.code)
      ? -1 // rescheduled items come first, quietly
      : entry ? entry.value : 55; // not-yet-practised sits between weak and strong
    candidates.push({ node, activityType, activity, entry, priority });
  }

  candidates.sort((a, b) => a.priority - b.priority || (a.entry?.attempts ?? 0) - (b.entry?.attempts ?? 0) || a.node.code.localeCompare(b.node.code));

  const items = [];
  let total = 0;
  const maxItems = template.max_items ?? 4;
  const usedNodes = new Set(recentNodes);

  const pushItem = (candidate, activityType = candidate.activityType, minutes = candidate.activity.minutes) => {
    const reason = carryOver.includes(candidate.node.code)
      ? { code: "rescheduled", node: candidate.node.code }
      : candidate.entry
        ? { code: candidate.entry.value < manifest.scoring.weak_threshold ? "weak_topic" : "keep_practising", node: candidate.node.code, mastery: Math.round(candidate.entry.value) }
        : { code: "not_started", node: candidate.node.code };
    items.push({ activityType, nodeCode: candidate.node.code, minutes, reason });
    total += minutes;
    usedNodes.add(candidate.node.code);
  };

  // Optional warm-up lesson for the weakest node, if the pack declares one and it fits.
  const warmupType = block.warmup_activity;
  const warmup = warmupType && activityConfig(manifest, warmupType);
  if (warmup && candidates.length && (!availableContent || availableContent.has(`${warmupType}:${candidates[0].node.code}`))) {
    if (warmup.minutes <= dailyMinutes) pushItem(candidates[0], warmupType, warmup.minutes);
  }

  // Mix packs alternate activity types (adult English); others take weakest-first.
  const mix = block.mix ?? null;
  let mixIndex = 0;
  const pool = candidates.filter((candidate) => !usedNodes.has(candidate.node.code) || mix);

  let guard = 0;
  while (items.length < maxItems && guard < 200) {
    guard += 1;
    let candidate;
    if (mix) {
      const wanted = mix[mixIndex % mix.length];
      mixIndex += 1;
      candidate = pool.find((item) => !usedNodes.has(item.node.code) && (item.activityType === wanted || (wanted === "speaking" && item.activityType === "conversation")));
      if (wanted === "speaking" && candidate && activityConfig(manifest, "speaking")) {
        const speaking = activityConfig(manifest, "speaking");
        if (total + speaking.minutes <= dailyMinutes && (!availableContent || availableContent.has(`speaking:${candidate.node.code}`))) {
          pushItem(candidate, "speaking", speaking.minutes);
          continue;
        }
      }
      if (!candidate) candidate = pool.find((item) => !usedNodes.has(item.node.code));
    } else {
      candidate = pool.find((item) => !usedNodes.has(item.node.code));
    }
    if (!candidate) break;
    if (total + candidate.activity.minutes > dailyMinutes) {
      usedNodes.add(candidate.node.code);
      continue;
    }
    pushItem(candidate);
  }

  if (!items.length) {
    throw new PlanConfigurationError("No activity fits the selected daily minutes", { allowed: block.allowed_daily_minutes });
  }

  return { templateId: template.id, totalMinutes: total, dailyMinutes, items };
}

/** Learner-local calendar date (YYYY-MM-DD) from the profile timezone, never the browser default. */
export function localDate(timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
