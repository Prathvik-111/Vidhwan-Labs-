// AI gateway (spec E8). Every AI call in the product goes through `callAi`. Features never call
// a provider directly. The "provider" here is a deterministic simulator grounded in pack content,
// so the full gateway behaviour (limits, cache, safety, logging, fallback) is testable offline.
import { clock, getDb, persist } from "./db.js";
import { fail, pseudonym, secondsUntilLocalMidnight } from "./core.js";
import { checkInput, checkOutput, DEFAULT_ESCALATION } from "./engine/safety.js";
import { uuid } from "../shared/validation.js";

export const MODEL_ROUTING = {
  routine: { model: "economy-llm-v1", inputMicrosPer1k: 75, outputMicrosPer1k: 300 },
  complex: { model: "standard-llm-v1", inputMicrosPer1k: 500, outputMicrosPer1k: 1500 },
};

const estimateTokens = (value) => Math.ceil(JSON.stringify(value ?? "").length / 4);

function startOfLocalDay(timezone) {
  return new Date(clock.now().getTime() - (86400 - secondsUntilLocalMidnight(timezone)) * 1000).toISOString();
}

export function usageToday({ tenantId, userId, packId, limitKey, timezone }) {
  const db = getDb();
  const since = startOfLocalDay(timezone);
  const pid = pseudonym(userId);
  return db.aiUsage.filter((row) => row.tenantId === tenantId && row.packId === packId && row.learnerPseudoId === pid && row.limitKey === limitKey && row.at >= since && row.outcome === "ok" && row.countsAgainstLimit !== false).length;
}

export function monthSpendMicros(tenantId) {
  const db = getDb();
  const month = clock.iso().slice(0, 7);
  return db.aiUsage.filter((row) => row.tenantId === tenantId && row.at.startsWith(month)).reduce((sum, row) => sum + row.costMicros, 0);
}

function log(entry) {
  const db = getDb();
  db.aiUsage.push({ id: uuid(), at: clock.iso(), ...entry });
  persist();
}

/**
 * @param {object} call
 * @param {{tenant:object, user:object, packId:string, manifest:object, prompts:object}} call.ctx
 * @param {string} call.feature  prompt feature key (pack prompts.json)
 * @param {string} call.limitKey manifest.ai_limits_per_day key
 * @param {object} call.input    grounded input (never includes PII)
 * @param {string|null} [call.learnerText] untrusted text to safety-check
 * @param {string|null} [call.cacheKey]
 * @param {(input:object)=>object} call.simulate deterministic provider stand-in
 * @param {boolean} [call.countsAgainstLimit=true]
 */
export function callAi({ ctx, feature, limitKey, input, learnerText = null, allowedTopics = null, cacheKey = null, simulate, countsAgainstLimit = true }) {
  const { tenant, user, packId, manifest, prompts } = ctx;
  const promptConfig = prompts.features[feature];
  if (!promptConfig) throw fail(500, "INTERNAL_ERROR");
  const tier = MODEL_ROUTING[promptConfig.model_tier] ?? MODEL_ROUTING.routine;
  const base = { tenantId: tenant.id, packId, feature, limitKey, learnerPseudoId: pseudonym(user.id), promptVersion: prompts.prompt_version, countsAgainstLimit };
  const limit = manifest.ai_limits_per_day?.[limitKey];

  // 1. Safety profile input checks first — crisis gets a human-directed response even when
  //    limits are exhausted, and nothing unsafe ever reaches a provider or consumes quota.
  if (learnerText !== null) {
    const verdict = checkInput(learnerText, { safetyProfile: manifest.safety_profile, allowedTopics });
    if (verdict.action !== "allow") {
      log({ ...base, model: null, inputTokens: 0, outputTokens: 0, costMicros: 0, cached: false, latencyMs: 0, outcome: `safety_${verdict.reason}`, countsAgainstLimit: false });
      if (verdict.action === "crisis") {
        const escalation = DEFAULT_ESCALATION[tenant.settings?.country ?? "IN"] ?? DEFAULT_ESCALATION.IN;
        return { safety: "crisis", output: { message: escalation.message, helplines: escalation.helplines }, cached: false, model: null };
      }
      return { safety: verdict.action, reason: verdict.reason, output: null, cached: false, model: null };
    }
    input = { ...input, learnerText: verdict.text };
  }

  // 2. Tenant monthly budget (hard stop)
  const budget = tenant.settings?.budgetMonthlyMicros;
  if (budget && monthSpendMicros(tenant.id) >= budget) {
    log({ ...base, model: null, inputTokens: 0, outputTokens: 0, costMicros: 0, cached: false, latencyMs: 0, outcome: "quota_exceeded" });
    throw fail(429, "QUOTA_EXCEEDED", { details: { scope: "tenant_budget" } });
  }

  // 3. Per-learner daily limit from the pack manifest
  if (countsAgainstLimit && Number.isInteger(limit)) {
    const used = usageToday({ tenantId: tenant.id, userId: user.id, packId, limitKey, timezone: user.timezone });
    if (used >= limit) {
      const retryAfter = secondsUntilLocalMidnight(user.timezone);
      log({ ...base, model: null, inputTokens: 0, outputTokens: 0, costMicros: 0, cached: false, latencyMs: 0, outcome: "limit_hit" });
      throw fail(429, "RATE_LIMITED", { headers: { "Retry-After": String(retryAfter) }, details: { feature: limitKey, limit, remaining: 0, retryAfterSeconds: retryAfter } });
    }
  }

  // 4. Cache
  const db = getDb();
  const fullCacheKey = cacheKey ? `${packId}|${prompts.prompt_version}|${feature}|${cacheKey}` : null;
  if (fullCacheKey && db.aiCache[fullCacheKey]) {
    log({ ...base, model: tier.model, inputTokens: 0, outputTokens: 0, costMicros: 0, cached: true, latencyMs: 3, outcome: "ok" });
    return { output: db.aiCache[fullCacheKey].output, cached: true, model: tier.model };
  }

  // 5. Provider call with one retry, then a defined fallback
  const started = performance.now();
  let output = null;
  for (let attempt = 0; attempt < 2 && output === null; attempt += 1) {
    if (db.flags.simulateAiOutage) continue;
    try {
      const candidate = simulate(input, attempt);
      if (checkOutput(candidate, promptConfig.output_schema)) output = candidate;
    } catch {
      output = null;
    }
  }
  const latencyMs = Math.round(performance.now() - started) + 400;
  if (output === null) {
    log({ ...base, model: tier.model, inputTokens: estimateTokens(input), outputTokens: 0, costMicros: 0, cached: false, latencyMs, outcome: "ai_unavailable", countsAgainstLimit: false });
    throw fail(503, "AI_UNAVAILABLE");
  }

  const inputTokens = estimateTokens(input) + Math.ceil(promptConfig.system.length / 4);
  const outputTokens = Math.min(estimateTokens(output), prompts.output_tokens_cap ?? 400);
  const costMicros = Math.round((inputTokens * tier.inputMicrosPer1k + outputTokens * tier.outputMicrosPer1k) / 1000);
  log({ ...base, model: tier.model, inputTokens, outputTokens, costMicros, cached: false, latencyMs, outcome: "ok" });
  if (fullCacheKey) db.aiCache[fullCacheKey] = { output, at: clock.iso() };
  return { output, cached: false, model: tier.model };
}

export function remainingFor({ tenantId, user, packId, manifest }) {
  const counters = Object.entries(manifest.ai_limits_per_day ?? {}).filter(([key]) => key !== "speaking_seconds").map(([key, limit]) => {
    const used = usageToday({ tenantId, userId: user.id, packId, limitKey: key, timezone: user.timezone });
    return { feature: key, limit, used, remaining: Math.max(0, limit - used) };
  });
  return counters;
}

// ---------------- simulated provider (deterministic, grounded, clearly labelled) ----------------
const STOP = new Set(["the", "a", "an", "of", "to", "and", "or", "is", "are", "in", "for", "on", "with", "as", "by", "be", "it", "that", "this", "at", "from"]);
const words = (text) => String(text).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word && !STOP.has(word));

export function coverage(answer, keyPoint) {
  const answerWords = new Set(words(answer));
  const pointWords = words(keyPoint).filter((word) => word.length > 3);
  if (!pointWords.length) return 0;
  const hits = pointWords.filter((word) => answerWords.has(word) || [...answerWords].some((a) => a.length > 4 && (a.startsWith(word.slice(0, 5)) || word.startsWith(a.slice(0, 5)))));
  return hits.length / pointWords.length;
}

export const simulate = {
  quizExplanation: ({ explanation, language }) => ({ explanation: language === "hi" ? `सरल शब्दों में: ${explanation}` : explanation }),
  codeHint: ({ hints, level }) => ({ hint: hints[level - 1] }),
  errorExplanation: ({ passed, total, loops }) => ({
    explanation: passed === total
      ? "All hidden tests passed. Try to explain your approach out loud as you would in an interview."
      : `Your solution passed ${passed} of ${total} hidden tests. Re-check edge cases such as empty input, a single element, negative numbers and duplicates — without changing the parts that already work.`,
    complexity: loops >= 2 ? "Nested loops suggest about O(n²) time. A hash map or a single pass may bring it to O(n)." : loops === 1 ? "A single pass is about O(n) time." : "No loops detected; check the time complexity of any built-in calls you use.",
  }),
  interviewTurn: ({ learnerText, keyPoints, followUpUsed }) => {
    const per = keyPoints.map((point) => coverage(learnerText, point));
    const covered = per.filter((value) => value >= 0.5).length;
    const ratio = keyPoints.length ? covered / keyPoints.length : 0;
    const length = words(learnerText).length;
    const sentences = String(learnerText).split(/[.!?]+/).filter((part) => part.trim().length > 3).length;
    const scores = {
      correctness: Math.min(5, Math.round(ratio * 5 + (length > 12 ? 0.5 : 0))),
      completeness: Math.min(5, Math.round(ratio * 5)),
      clarity: Math.max(1, Math.min(5, sentences >= 2 ? 4 : length > 8 ? 3 : 2)),
      depth: Math.min(5, Math.round(ratio * 3 + (length > 40 ? 2 : length > 20 ? 1 : 0))),
    };
    const missed = keyPoints.filter((_, index) => per[index] < 0.5);
    const feedback = missed.length === 0
      ? "Clear and complete. You covered the key ideas."
      : `Good start. To strengthen it, also mention: ${missed.slice(0, 2).join("; ")}.`;
    return { scores, feedback, follow_up: !followUpUsed && ratio < 0.5 && missed.length ? `Could you say a little more about ${missed[0]}?` : null, uncertain: length < 4 };
  },
  roleplayTurn: ({ learnerText, scenario, turnNo }) => {
    const corrections = [];
    const rules = [
      [/\bi\b/, "i", "I"],
      [/\b(he|she|it) don't\b/i, null, null],
      [/\bhow much price\b/i, "how much price", "How much is it?"],
      [/\bi am go\b/i, "I am go", "I am going"],
      [/\bmy name are\b/i, "my name are", "my name is"],
      [/\bi has\b/i, "I has", "I have"],
      [/\byesterday i go\b/i, "yesterday I go", "yesterday I went"],
    ];
    for (const [pattern, original, better] of rules) {
      if (corrections.length >= 2) break;
      const match = learnerText.match(pattern);
      if (!match) continue;
      if (!original) corrections.push({ original: match[0], better: `${match[1]} doesn't` });
      else corrections.push({ original, better });
    }
    const followUps = {
      ptm: ["Thank you for asking. Riya is doing well in reading. Would you like to know about her maths?", "She needs a little help with homework. Can you help her at home for 15 minutes?", "Thank you for coming today. Do you have any other questions?"],
      doctor: ["I see. Since when do you have this problem?", "Do you also have a fever or a cough?", "Please take this medicine after food. Come back if you do not feel better in three days."],
      shopping: ["This one is ₹800. It is very good quality.", "Okay, for you ₹700. Shall I pack it?", "Thank you! Please come again."],
      directions: ["The station is near. Go straight and then turn left.", "It is a five minute walk. Do you need a ticket also?", "The ticket counter is on the right side. Have a good day!"],
      introduce: ["Nice to meet you! Where do you live?", "That is lovely. What do you like to do in your free time?", "Thank you for sharing. Welcome to the group!"],
      job: ["Thank you. What work have you done before?", "What are your strengths?", "Good. Why do you want this job?"],
    };
    const lines = followUps[scenario.id] ?? ["Thank you. Please tell me more.", "I understand. What happened next?", "Thank you for practising with me!"];
    const praise = ["Well done — you are speaking clearly.", "Good try! Short sentences are perfect.", "Nice! You used useful words.", "Great effort. Keep going."];
    return { reply: lines[Math.min(turnNo - 1, lines.length - 1)], corrections, encouragement: praise[turnNo % praise.length] };
  },
  tutorTurn: ({ learnerText, lessons }) => {
    const lower = learnerText.toLowerCase();
    const lesson = lessons.find((item) => item.keywords.some((keyword) => lower.includes(keyword))) ?? lessons[0];
    return { reply: `Let's take it step by step. ${lesson.body.split(". ")[0]}. Try the first step yourself — what do you get?`, in_scope: true };
  },
  speakingFeedback: ({ transcript, keyWords }) => {
    const lower = transcript.toLowerCase();
    const found = keyWords.filter((word) => lower.includes(word.toLowerCase()));
    const ratio = keyWords.length ? found.length / keyWords.length : 0;
    return { clarity: ratio >= 0.8 ? "clear" : ratio >= 0.4 ? "mostly_clear" : "try_again", key_words_found: found, tip: ratio >= 0.8 ? "Lovely. Try saying it a little faster next time." : `Try to include: ${keyWords.filter((word) => !found.includes(word)).join(", ")}.` };
  },
  resumeAnalysis: ({ text, jobDescription }) => {
    const lower = text.toLowerCase();
    const expected = ["python", "java", "sql", "git", "data structures", "dbms", "operating systems", "communication", "projects"];
    const missing = expected.filter((skill) => !lower.includes(skill));
    const lines = text.split(/\n|\.\s/).map((line) => line.trim()).filter((line) => line.length > 20);
    const weak = lines.filter((line) => !/\d/.test(line) && !/(built|developed|designed|led|improved|created|implemented)/i.test(line)).slice(0, 3).map((line) => `Make this more specific with an action verb or a number: "${line.slice(0, 80)}"`);
    const formatting = [];
    if (text.length < 400) formatting.push("The resume text looks short. Check that sections for education, projects and skills are all present.");
    if (!/education/i.test(text)) formatting.push("Add a clear 'Education' heading.");
    if (!/project/i.test(text)) formatting.push("Add a 'Projects' section with 2–3 projects.");
    const jdWords = jobDescription ? [...new Set(words(jobDescription).filter((word) => word.length > 3))] : [];
    return { missing_skills: missing.slice(0, 5), weak_descriptions: weak, formatting, keyword_gaps: jdWords.filter((word) => !lower.includes(word)).slice(0, 8) };
  },
};
