import { clock, getDb, persist } from "../db.js";
import { notifyUsers } from "../notify.js";
import { audit, currentActor, fail, findOwned, forbidden, notFound, resolveTenant, validation } from "../core.js";
import { contentIndex, getPack, projectQuestion, questionById } from "../packs.js";
import { projectManifest } from "../engine/manifest.js";
import { computeMastery, computeReadiness, weakAndStrong } from "../engine/mastery.js";
import { generatePlan, localDate, PlanConfigurationError } from "../engine/plan.js";
import { canTransition, TERMINAL_PLAN_STATUSES } from "../engine/stateMachines.js";
import { remainingFor, usageToday } from "../gateway.js";
import { validateDailyMinutes, uuid } from "../../shared/validation.js";

// ---------- context helpers ----------
export function tenantContext(req) {
  const actor = currentActor();
  const { tenant, role } = resolveTenant(actor, req.headers);
  return { actor, tenant, role };
}

export function packContext(req, packId, { requireActive = true } = {}) {
  const ctx = tenantContext(req);
  const pack = getPack(packId);
  if (!pack) throw notFound();
  const db = getDb();
  const enabled = ctx.tenant.enabledPacks.includes(packId);
  const state = db.packState[packId]?.find((version) => version.version === pack.manifest.version);
  const learnerPack = db.learnerPacks.find((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === packId) ?? null;
  if (requireActive) {
    if (!enabled || state?.status !== "published") throw fail(409, "PACK_DISABLED");
    if (!learnerPack) throw fail(409, "CONSENT_REQUIRED", { details: { reason: "pack_not_activated" } });
    requireConsent(ctx, packId, pack.manifest);
  }
  return { ...ctx, pack, manifest: pack.manifest, learnerPack, prompts: pack.prompts };
}

export function requireConsent(ctx, packId, manifest) {
  const db = getDb();
  const consents = db.consents.filter((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === packId && item.status === "granted");
  const version = manifest.consent_requirements.version;
  if (!consents.some((item) => item.type === "profile" && item.version === version)) throw fail(409, "CONSENT_REQUIRED", { details: { type: "profile", version } });
  if (isMinor(ctx.actor.user, manifest) && !consents.some((item) => item.type === "guardian" && item.version === version)) throw fail(409, "CONSENT_REQUIRED", { details: { type: "guardian", version } });
}

export function isMinor(user, manifest) {
  return (manifest.consent_requirements.minor_age_bands ?? []).includes(user.ageBand);
}

export function learnerResponses(userId, tenantId, packId, until = null) {
  return getDb().responses.filter((row) => row.userId === userId && row.tenantId === tenantId && row.packId === packId && (!until || row.at <= until));
}

export function activityStats(userId, tenantId, packId) {
  const db = getDb();
  const since30 = new Date(clock.now().getTime() - 30 * 86400000).toISOString();
  const since7 = new Date(clock.now().getTime() - 7 * 86400000).toISOString();
  const responses = learnerResponses(userId, tenantId, packId).filter((row) => row.at >= since30);
  const activeDaysLast30 = new Set(responses.map((row) => row.at.slice(0, 10))).size;
  const activeDaysLast7 = new Set(responses.filter((row) => row.at >= since7).map((row) => row.at.slice(0, 10))).size;
  const items = db.planItems.filter((item) => item.userId === userId && item.tenantId === tenantId && item.packId === packId && item.status !== "superseded" && item.updatedAt >= since30);
  const terminal = items.filter((item) => TERMINAL_PLAN_STATUSES.has(item.status));
  const recentTerminal = terminal.filter((item) => item.updatedAt >= since7);
  return {
    activeDaysLast30, activeDaysLast7,
    planItemsTerminal: terminal.length, planItemsCompleted: terminal.filter((item) => item.status === "completed").length,
    planCompletion7d: recentTerminal.length ? recentTerminal.filter((item) => item.status === "completed").length / recentTerminal.length : null,
  };
}

export function recordResponses(ctx, rows, source) {
  const db = getDb();
  for (const row of rows) db.responses.push({ tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: ctx.manifest.pack_id, at: clock.iso(), source, ...row });
  persist();
}

function masteryFor(ctx, until) {
  return computeMastery(learnerResponses(ctx.actor.user.id, ctx.tenant.id, ctx.manifest.pack_id, until), ctx.manifest.scoring, until ? new Date(until) : clock.now());
}

// ---------- plan helpers ----------
export function projectPlanItem(item) {
  return { id: item.id, activityType: item.activityType, nodeCode: item.nodeCode, minutes: item.minutes, reason: item.reason, status: item.status, version: item.version, date: item.date };
}

export function ensurePlan(ctx, date) {
  const db = getDb();
  const userId = ctx.actor.user.id;
  const packId = ctx.manifest.pack_id;
  let plan = db.plans.find((item) => item.userId === userId && item.tenantId === ctx.tenant.id && item.packId === packId && item.date === date);
  if (plan) return plan;
  // Missed days reschedule silently: older open items are superseded (history only).
  const carryOver = new Set(ctx.learnerPack.carryOver ?? []);
  for (const item of db.planItems) {
    if (item.userId === userId && item.tenantId === ctx.tenant.id && item.packId === packId && item.date < date && !TERMINAL_PLAN_STATUSES.has(item.status)) {
      item.status = "superseded";
      item.version += 1;
      item.updatedAt = clock.iso();
      carryOver.add(item.nodeCode);
    }
  }
  const generated = generatePlan({ manifest: ctx.manifest, mastery: masteryFor(ctx), dailyMinutes: ctx.learnerPack.dailyMinutes, carryOver: [...carryOver], availableContent: contentIndex(ctx.pack) });
  plan = { id: uuid(), tenantId: ctx.tenant.id, userId, packId, date, templateId: generated.templateId, dailyMinutes: generated.dailyMinutes, createdAt: clock.iso(), itemIds: [] };
  for (const item of generated.items) {
    const row = { id: uuid(), tenantId: ctx.tenant.id, userId, packId, planId: plan.id, date, ...item, status: "scheduled", version: 1, updatedAt: clock.iso() };
    db.planItems.push(row);
    plan.itemIds.push(row.id);
  }
  db.plans.push(plan);
  ctx.learnerPack.carryOver = [];
  persist();
  return plan;
}

export function projectPlan(plan) {
  const db = getDb();
  const items = plan.itemIds.map((id) => db.planItems.find((item) => item.id === id)).filter(Boolean).map(projectPlanItem);
  return { id: plan.id, date: plan.date, dailyMinutes: plan.dailyMinutes, templateId: plan.templateId, totalMinutes: items.reduce((sum, item) => sum + item.minutes, 0), items };
}

export function transitionPlanItem(ctx, item, status) {
  if (!canTransition("planItem", item.status, status)) throw fail(409, "INVALID_STATE_TRANSITION", { details: { from: item.status, to: status } });
  item.status = status;
  item.version += 1;
  item.updatedAt = clock.iso();
  if (status === "skipped" || status === "failed") {
    ctx.learnerPack.carryOver = [...new Set([...(ctx.learnerPack.carryOver ?? []), item.nodeCode])];
  }
  persist();
  return item;
}

// ---------- assessment helpers ----------
function assessmentItems(pack) {
  const { assessment } = pack.manifest;
  const items = [];
  for (const code of assessment.topic_codes) {
    const pool = pack.content.questions.filter((question) => question.node === code);
    items.push(...pool.slice(0, assessment.items_per_topic ?? 1));
  }
  return items;
}

function expireIfNeeded(attempt) {
  if (attempt.status === "in_progress" && attempt.expiresAt && attempt.expiresAt < clock.iso()) {
    // Time is up: score what was saved (unanswered count as incorrect). Never regraded later.
    const pack = getPack(attempt.packId);
    attempt.status = "expired";
    attempt.report = { ...buildReport(pack, attempt), closedBy: "time_limit" };
    const db = getDb();
    for (const id of attempt.itemIds) {
      const question = questionById(pack, id);
      db.responses.push({ tenantId: attempt.tenantId, userId: attempt.userId, packId: attempt.packId, node: question.node, score: attempt.answers[id]?.answer === question.answer ? 1 : 0, difficulty: question.difficulty, at: clock.iso(), source: "assessment" });
    }
    persist();
  }
}

function projectAttempt(attempt, pack) {
  return {
    id: attempt.id, packId: attempt.packId, packVersion: attempt.packVersion, templateId: attempt.templateId, status: attempt.status,
    startedAt: attempt.startedAt, expiresAt: attempt.expiresAt, submittedAt: attempt.submittedAt ?? null, serverTime: clock.iso(),
    items: attempt.itemIds.map((id) => ({ ...projectQuestion(questionById(pack, id)), required: true })),
    answers: Object.fromEntries(Object.entries(attempt.answers).map(([itemId, value]) => [itemId, { answer: value.answer, clientSequence: value.clientSequence }])),
    lastSequence: attempt.lastSequence, report: attempt.report ?? null,
  };
}

function buildReport(pack, attempt) {
  const db = getDb();
  const { manifest } = pack;
  const perNode = {};
  for (const itemId of attempt.itemIds) {
    const question = questionById(pack, itemId);
    const correct = attempt.answers[itemId]?.answer === question.answer;
    perNode[question.node] ??= { node: question.node, correct: 0, total: 0 };
    perNode[question.node].total += 1;
    if (correct) perNode[question.node].correct += 1;
  }
  const nodes = Object.values(perNode).map((entry) => ({ ...entry, percent: Math.round((entry.correct / entry.total) * 100) }));
  const correct = nodes.reduce((sum, entry) => sum + entry.correct, 0);
  const total = nodes.reduce((sum, entry) => sum + entry.total, 0);
  const strong = nodes.filter((entry) => entry.percent >= manifest.scoring.strong_threshold).map((entry) => ({ node: entry.node, evidence: { correct: entry.correct, total: entry.total } }));
  const weak = nodes.filter((entry) => entry.percent < manifest.scoring.weak_threshold).map((entry) => ({ node: entry.node, evidence: { correct: entry.correct, total: entry.total } }));
  const previous = db.assessments.filter((item) => item.userId === attempt.userId && item.tenantId === attempt.tenantId && item.packId === attempt.packId && item.status === "submitted" && item.id !== attempt.id).sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1))[0];
  return {
    overall: { correct, total, percent: total ? Math.round((correct / total) * 100) : 0 },
    nodes, strong, weak,
    comparison: previous?.report ? { previousAttemptId: previous.id, previousPercent: previous.report.overall.percent, change: Math.round((correct / total) * 100) - previous.report.overall.percent } : null,
    formulaVersion: manifest.scoring.formula_version,
    scoredBy: "answer_key",
  };
}

// ---------- routes ----------
export const learnerRoutes = {
  "GET /tenants/:tenantId/packs": (req) => {
    const ctx = tenantContext({ ...req, headers: new Headers({ "X-Tenant-Id": req.params.tenantId }) });
    const db = getDb();
    const packs = ctx.tenant.enabledPacks.map((packId) => getPack(packId)).filter(Boolean).map((pack) => {
      const learnerPack = db.learnerPacks.find((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === pack.manifest.pack_id);
      const state = db.packState[pack.manifest.pack_id]?.find((version) => version.version === pack.manifest.version);
      return { packId: pack.manifest.pack_id, version: pack.manifest.version, status: state?.status ?? "published", displayName: pack.manifest.display_name, description: pack.manifest.description, safetyProfile: pack.manifest.safety_profile, activated: Boolean(learnerPack), learnerPack: learnerPack && { goal: learnerPack.goal, dailyMinutes: learnerPack.dailyMinutes, packVersion: learnerPack.packVersion } };
    });
    return { status: 200, data: packs };
  },

  "GET /packs/:packId/manifest": (req) => {
    const ctx = packContext(req, req.params.packId, { requireActive: false });
    if (!ctx.tenant.enabledPacks.includes(req.params.packId)) throw notFound();
    const state = getDb().packState[req.params.packId]?.find((version) => version.version === ctx.manifest.version);
    return { status: 200, data: { ...projectManifest(ctx.manifest), status: state?.status ?? "published", contentAvailability: [...contentIndex(ctx.pack)] } };
  },

  "GET /learners/me/onboarding-draft": (req) => {
    const ctx = tenantContext(req);
    const draft = getDb().onboardingDrafts[`${ctx.tenant.id}:${ctx.actor.user.id}`] ?? null;
    return { status: 200, data: draft };
  },

  "PUT /learners/me/onboarding-draft": (req) => {
    const ctx = tenantContext(req);
    const allowed = ["step", "packId", "goal", "dailyMinutes", "fields", "displayName", "preferredLanguage", "ageBand", "timezone"];
    const draft = Object.fromEntries(Object.entries(req.body ?? {}).filter(([key]) => allowed.includes(key)));
    getDb().onboardingDrafts[`${ctx.tenant.id}:${ctx.actor.user.id}`] = { ...draft, savedAt: clock.iso() };
    persist();
    return { status: 200, data: draft };
  },

  "GET /consents": (req) => {
    const ctx = tenantContext(req);
    const consents = getDb().consents.filter((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && (!req.query.get("packId") || item.packId === req.query.get("packId")));
    return { status: 200, data: consents.map(({ id, packId, type, version, status, grantedAt, revokedAt, guardian }) => ({ id, packId, type, version, status, grantedAt, revokedAt: revokedAt ?? null, guardian: guardian ? { relationship: guardian.relationship } : null })) };
  },

  "POST /consents": (req) => {
    const ctx = tenantContext(req);
    const { packId, type, version, granted } = req.body ?? {};
    const pack = getPack(packId);
    if (!pack || !ctx.tenant.enabledPacks.includes(packId)) throw notFound();
    let userId = ctx.actor.user.id;
    if (type === "guardian") {
      if (!["tenant_admin", "platform_admin"].includes(ctx.role)) throw forbidden();
      if (!req.body.userId) throw validation({ userId: "required" });
      userId = req.body.userId;
      if (!getDb().memberships.some((membership) => membership.tenantId === ctx.tenant.id && membership.userId === userId)) throw notFound();
    }
    const fieldErrors = {};
    if (!["profile", "guardian", "voice"].includes(type)) fieldErrors.type = "invalid";
    if (version !== pack.manifest.consent_requirements.version) fieldErrors.version = "stale_version";
    if (granted !== true) fieldErrors.granted = "must_be_true";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    for (const consent of db.consents) if (consent.userId === userId && consent.tenantId === ctx.tenant.id && consent.packId === packId && consent.type === type && consent.status === "granted") consent.status = "expired";
    const consent = { id: uuid(), tenantId: ctx.tenant.id, userId, packId, type, version, status: "granted", grantedAt: clock.iso() };
    db.consents.push(consent);
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: `consent.${type}.granted`, target: userId });
    persist();
    return { status: 201, data: { id: consent.id, userId, packId, type, version, status: consent.status, grantedAt: consent.grantedAt } };
  },

  "POST /consents/:id/revoke": (req) => {
    const ctx = tenantContext(req);
    const consent = findOwned(getDb().consents, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (consent.status !== "granted") throw fail(409, "INVALID_STATE_TRANSITION");
    consent.status = "revoked";
    consent.revokedAt = clock.iso();
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: `consent.${consent.type}.revoked`, target: consent.id });
    persist();
    return { status: 200, data: { id: consent.id, status: consent.status, revokedAt: consent.revokedAt } };
  },

  "POST /learners/:learnerId/packs/:packId/activate": (req) => {
    const ctx = packContext(req, req.params.packId, { requireActive: false });
    if (req.params.learnerId !== "me" && req.params.learnerId !== ctx.actor.user.id) throw fail(403, "FORBIDDEN");
    const { manifest } = ctx;
    const db = getDb();
    const state = db.packState[manifest.pack_id]?.find((version) => version.version === manifest.version);
    if (!ctx.tenant.enabledPacks.includes(manifest.pack_id) || state?.status !== "published") throw fail(409, "PACK_DISABLED");
    const body = req.body ?? {};
    if (body.packVersion && body.packVersion !== manifest.version) throw fail(409, "PACK_VERSION_CONFLICT", { details: { currentVersion: manifest.version } });
    const fieldErrors = {};
    if (!manifest.goal_types.some((goal) => goal.id === body.goal)) fieldErrors.goal = "invalid_goal";
    const minutesError = validateDailyMinutes(body.dailyMinutes, manifest.plan_templates.allowed_daily_minutes);
    if (minutesError) fieldErrors.dailyMinutes = minutesError;
    const fields = body.fields;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) fieldErrors.fields = "required";
    else {
      const declared = new Map((manifest.profile_fields ?? []).map((field) => [field.key, field]));
      for (const key of Object.keys(fields)) if (!declared.has(key)) fieldErrors[`fields.${key}`] = "unknown_field";
      for (const field of declared.values()) {
        const value = fields[field.key];
        if (field.required && (value === undefined || value === null || value === "")) fieldErrors[`fields.${field.key}`] = "required";
        else if (value != null && value !== "" && field.type === "select" && !field.options.some((option) => option.value === value)) fieldErrors[`fields.${field.key}`] = "invalid_option";
        else if (value != null && field.type === "text" && String(value).length > (field.max_length ?? 200)) fieldErrors[`fields.${field.key}`] = "too_long";
      }
    }
    if (manifest.consent_requirements.age_band_required && !manifest.consent_requirements.allowed_age_bands.includes(ctx.actor.user.ageBand)) fieldErrors.ageBand = "not_allowed_for_pack";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    if (body.consentVersion !== manifest.consent_requirements.version) throw fail(409, "CONSENT_REQUIRED", { details: { type: "profile", version: manifest.consent_requirements.version } });
    requireConsent(ctx, manifest.pack_id, manifest);
    let learnerPack = ctx.learnerPack;
    if (learnerPack) Object.assign(learnerPack, { goal: body.goal, dailyMinutes: body.dailyMinutes, fields, packVersion: manifest.version, status: "active" });
    else {
      learnerPack = { id: uuid(), tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: manifest.pack_id, packVersion: manifest.version, goal: body.goal, dailyMinutes: body.dailyMinutes, fields, status: "active", activatedAt: clock.iso(), carryOver: [] };
      db.learnerPacks.push(learnerPack);
    }
    delete db.onboardingDrafts[`${ctx.tenant.id}:${ctx.actor.user.id}`];
    persist();
    return { status: 201, data: { learnerPack: { packId: learnerPack.packId, goal: learnerPack.goal, dailyMinutes: learnerPack.dailyMinutes, packVersion: learnerPack.packVersion }, next: manifest.assessment?.start_rule === "assessment_first" ? "assessment" : "plan" } };
  },

  "PATCH /learners/me/packs/:packId": (req) => {
    const ctx = packContext(req, req.params.packId);
    const body = req.body ?? {};
    const fieldErrors = {};
    for (const key of Object.keys(body)) if (!["goal", "dailyMinutes"].includes(key)) fieldErrors[key] = "unknown_field";
    if ("goal" in body && !ctx.manifest.goal_types.some((goal) => goal.id === body.goal)) fieldErrors.goal = "invalid_goal";
    if ("dailyMinutes" in body) { const error = validateDailyMinutes(body.dailyMinutes, ctx.manifest.plan_templates.allowed_daily_minutes); if (error) fieldErrors.dailyMinutes = error; }
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors, { allowedDailyMinutes: ctx.manifest.plan_templates.allowed_daily_minutes });
    Object.assign(ctx.learnerPack, body);
    // Goal / time change triggers plan recalculation for today; history is preserved.
    const db = getDb();
    const today = localDate(ctx.actor.user.timezone);
    const plan = db.plans.find((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === ctx.manifest.pack_id && item.date === today);
    if (plan) {
      for (const id of plan.itemIds) { const item = db.planItems.find((row) => row.id === id); if (item && !TERMINAL_PLAN_STATUSES.has(item.status)) { item.status = "superseded"; item.version += 1; } }
      db.plans = db.plans.filter((item) => item.id !== plan.id);
    }
    persist();
    return { status: 200, data: { packId: ctx.learnerPack.packId, goal: ctx.learnerPack.goal, dailyMinutes: ctx.learnerPack.dailyMinutes } };
  },

  // ---- assessments ----
  "GET /assessments": (req) => {
    const ctx = tenantContext(req);
    const packId = req.query.get("packId");
    const db = getDb();
    const list = db.assessments.filter((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && (!packId || item.packId === packId));
    list.forEach(expireIfNeeded);
    const pack = packId && getPack(packId);
    const retake = pack?.manifest.assessment.retake;
    const submitted = list.filter((item) => item.status === "submitted");
    const last = submitted.sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1))[0];
    const availableAt = last && retake ? new Date(new Date(last.submittedAt).getTime() + retake.min_days_between * 86400000).toISOString() : null;
    return {
      status: 200,
      data: list.map((item) => ({ id: item.id, packId: item.packId, templateId: item.templateId, status: item.status, startedAt: item.startedAt, submittedAt: item.submittedAt ?? null, expiresAt: item.expiresAt, overallPercent: item.report?.overall.percent ?? null })),
      meta: { retake: retake ? { maxAttempts: retake.max_attempts, attemptsUsed: submitted.length, availableAt: availableAt && availableAt > clock.iso() ? availableAt : null } : null },
    };
  },

  "POST /assessments": (req) => {
    const ctx = packContext(req, req.body?.packId);
    const { manifest, pack } = ctx;
    const fieldErrors = {};
    if (req.body?.templateId !== manifest.assessment.template_id) fieldErrors.templateId = "invalid";
    if (!req.body?.clientTimezone) fieldErrors.clientTimezone = "required";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    const mine = db.assessments.filter((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === manifest.pack_id);
    mine.forEach(expireIfNeeded);
    const active = mine.find((item) => item.status === "in_progress");
    if (active) throw fail(409, "CONFLICT", { details: { reason: "active_attempt", location: `/assessments/${active.id}`, attemptId: active.id } });
    const submitted = mine.filter((item) => item.status === "submitted").sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1));
    const retake = manifest.assessment.retake;
    if (submitted.length >= retake.max_attempts) throw fail(409, "CONFLICT", { details: { reason: "retake_limit" } });
    if (submitted[0] && new Date(submitted[0].submittedAt).getTime() + retake.min_days_between * 86400000 > clock.now().getTime()) {
      throw fail(409, "CONFLICT", { details: { reason: "retake_too_soon", availableAt: new Date(new Date(submitted[0].submittedAt).getTime() + retake.min_days_between * 86400000).toISOString() } });
    }
    const items = assessmentItems(pack);
    const attempt = {
      id: uuid(), tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: manifest.pack_id, packVersion: manifest.version, templateId: manifest.assessment.template_id,
      status: "in_progress", startedAt: clock.iso(), expiresAt: manifest.assessment.timed ? new Date(clock.now().getTime() + manifest.assessment.duration_minutes * 60000).toISOString() : null,
      itemIds: items.map((item) => item.id), answers: {}, lastSequence: 0,
    };
    db.assessments.push(attempt);
    persist();
    return { status: 201, data: projectAttempt(attempt, pack) };
  },

  "GET /assessments/:id": (req) => {
    const ctx = tenantContext(req);
    const attempt = findOwned(getDb().assessments, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    expireIfNeeded(attempt);
    return { status: 200, data: projectAttempt(attempt, getPack(attempt.packId)) };
  },

  "PATCH /assessments/:id/answers/:itemId": (req) => {
    const ctx = tenantContext(req);
    const attempt = findOwned(getDb().assessments, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    expireIfNeeded(attempt);
    if (attempt.status !== "in_progress") throw fail(409, "ASSESSMENT_CLOSED", { details: { status: attempt.status } });
    if (!attempt.itemIds.includes(req.params.itemId)) throw notFound();
    const { answer, clientSequence } = req.body ?? {};
    const fieldErrors = {};
    if (answer === undefined || answer === null) fieldErrors.answer = "required";
    if (!Number.isInteger(clientSequence)) fieldErrors.clientSequence = "required";
    const question = questionById(getPack(attempt.packId), req.params.itemId);
    if (answer != null && !question.options.some((option) => option.id === answer)) fieldErrors.answer = "invalid_option";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    if (clientSequence <= attempt.lastSequence) throw fail(409, "STALE_WRITE", { details: { lastSequence: attempt.lastSequence } });
    attempt.answers[req.params.itemId] = { answer, clientSequence, savedAt: clock.iso() };
    attempt.lastSequence = clientSequence;
    persist();
    return { status: 200, data: { itemId: req.params.itemId, clientSequence, savedAt: attempt.answers[req.params.itemId].savedAt } };
  },

  "POST /assessments/:id/submit": (req) => {
    const ctx = tenantContext(req);
    const db = getDb();
    const attempt = findOwned(db.assessments, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    expireIfNeeded(attempt);
    if (attempt.status !== "in_progress") throw fail(409, "ASSESSMENT_CLOSED", { details: { status: attempt.status } });
    const unanswered = attempt.itemIds.filter((id) => !attempt.answers[id]);
    if (unanswered.length) throw validation({}, { unansweredItemIds: unanswered });
    const pctx = packContext(req, attempt.packId);
    attempt.status = "submitted"; // single atomic transition
    attempt.submittedAt = clock.iso();
    attempt.report = buildReport(pctx.pack, attempt);
    notifyUsers([ctx.actor.user.id], "results_ready", "Your assessment results are ready", "See your readiness score and the topics to work on next.", `/app/assessment/${attempt.id}`);
    recordResponses(pctx, attempt.itemIds.map((id) => { const question = questionById(pctx.pack, id); return { node: question.node, score: attempt.answers[id].answer === question.answer ? 1 : 0, difficulty: question.difficulty }; }), "assessment");
    persist();
    return { status: 200, data: projectAttempt(attempt, pctx.pack) };
  },

  // ---- progress ----
  "GET /learners/me/progress": (req) => {
    const ctx = packContext(req, req.query.get("packId"));
    const mastery = masteryFor(ctx);
    const stats = activityStats(ctx.actor.user.id, ctx.tenant.id, ctx.manifest.pack_id);
    const readiness = computeReadiness(ctx.manifest, mastery, stats);
    const { weak, strong } = weakAndStrong(ctx.manifest, mastery);
    const now = clock.now().getTime();
    const trend = [5, 4, 3, 2, 1, 0].map((weeksAgo) => {
      const until = new Date(now - weeksAgo * 7 * 86400000).toISOString();
      const snapshot = computeReadiness(ctx.manifest, masteryFor(ctx, until), stats);
      return { weekEnding: until.slice(0, 10), value: snapshot.score ?? snapshot.progressInLevel ?? 0, level: snapshot.level ?? null };
    });
    const all = learnerResponses(ctx.actor.user.id, ctx.tenant.id, ctx.manifest.pack_id);
    const counts = new Map();
    for (const row of all) counts.set(row.at.slice(0, 10), (counts.get(row.at.slice(0, 10)) ?? 0) + 1);
    const calendar = Array.from({ length: 126 }, (_, index) => {
      const date = new Date(now - (125 - index) * 86400000).toISOString().slice(0, 10);
      return { date, count: counts.get(date) ?? 0 };
    });
    const recent = getDb().activitySessions.filter((session) => session.userId === ctx.actor.user.id && session.tenantId === ctx.tenant.id && session.packId === ctx.manifest.pack_id)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 5)
      .map((session) => ({ id: session.id, type: session.type, status: session.status, nodeCode: session.data?.nodeCode ?? null, createdAt: session.createdAt }));
    return {
      status: 200,
      data: {
        calendar, recent,
        readiness, mastery: Object.values(mastery), weak, strong, trend,
        consistency: { activeDaysLast7: stats.activeDaysLast7, activeDaysLast30: stats.activeDaysLast30, planCompletion7d: stats.planCompletion7d, style: ctx.manifest.feature_flags?.streaks ?? "optional" },
        formula: { version: ctx.manifest.scoring.formula_version, method: ctx.manifest.scoring.method, minAttemptsMedium: ctx.manifest.scoring.min_attempts_medium, minAttemptsHigh: ctx.manifest.scoring.min_attempts_high, halfLifeDays: ctx.manifest.scoring.recency_half_life_days, weights: ctx.manifest.scoring.readiness_weights ?? null },
      },
    };
  },

  // ---- plans ----
  "POST /plans/generate": (req) => {
    const ctx = packContext(req, req.body?.packId);
    const date = req.body?.date ?? localDate(ctx.actor.user.timezone);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw validation({ date: "invalid_date" });
    try {
      return { status: 200, data: projectPlan(ensurePlan(ctx, date)) };
    } catch (error) {
      if (error instanceof PlanConfigurationError) throw fail(422, "PLAN_CONFIGURATION_INVALID", { details: error.details });
      throw error;
    }
  },

  "GET /plans/today": (req) => {
    const ctx = packContext(req, req.query.get("packId"));
    try {
      return { status: 200, data: projectPlan(ensurePlan(ctx, localDate(ctx.actor.user.timezone))) };
    } catch (error) {
      if (error instanceof PlanConfigurationError) throw fail(422, "PLAN_CONFIGURATION_INVALID", { details: error.details });
      throw error;
    }
  },

  "PATCH /plan-items/:id": (req) => {
    const ctx = tenantContext(req);
    const db = getDb();
    const item = findOwned(db.planItems, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    const { status, expectedVersion } = req.body ?? {};
    const fieldErrors = {};
    if (!["in_progress", "completed", "skipped", "failed"].includes(status)) fieldErrors.status = "invalid";
    if (!Number.isInteger(expectedVersion)) fieldErrors.expectedVersion = "required";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    if (expectedVersion !== item.version) throw fail(409, "CONFLICT", { details: { currentVersion: item.version, currentStatus: item.status } });
    const pctx = packContext(req, item.packId);
    transitionPlanItem(pctx, item, status);
    return { status: 200, data: projectPlanItem(item) };
  },

  // ---- usage ----
  "GET /usage/me": (req) => {
    const ctx = packContext(req, req.query.get("packId"));
    const db = getDb();
    const counters = remainingFor({ tenantId: ctx.tenant.id, user: ctx.actor.user, packId: ctx.manifest.pack_id, manifest: ctx.manifest });
    const sessionsLimit = ctx.manifest.ai_limits_per_day.conversation_sessions;
    if (sessionsLimit) {
      const used = todaysSessions(ctx, "conversation").length;
      const entry = counters.find((counter) => counter.feature === "conversation_sessions");
      if (entry) Object.assign(entry, { used, remaining: Math.max(0, sessionsLimit - used) });
    }
    const speakingLimit = ctx.manifest.ai_limits_per_day.speaking_seconds;
    if (speakingLimit) {
      const used = speakingSecondsToday(ctx);
      counters.push({ feature: "speaking_seconds", limit: speakingLimit, used, remaining: Math.max(0, speakingLimit - used) });
    }
    const budget = ctx.tenant.settings?.budgetMonthlyMicros;
    const month = clock.iso().slice(0, 7);
    const spent = db.aiUsage.filter((row) => row.tenantId === ctx.tenant.id && row.at.startsWith(month)).reduce((sum, row) => sum + row.costMicros, 0);
    return { status: 200, data: { period: "day", timezone: ctx.actor.user.timezone, resetsAt: nextLocalMidnight(ctx.actor.user.timezone), counters, restriction: budget && spent >= budget ? "quota_exceeded" : null } };
  },
};

export function todaysSessions(ctx, type) {
  const since = new Date(new Date(nextLocalMidnight(ctx.actor.user.timezone)).getTime() - 86400000).toISOString();
  return getDb().activitySessions.filter((session) => session.userId === ctx.actor.user.id && session.tenantId === ctx.tenant.id && session.packId === ctx.manifest.pack_id && session.type === type && session.createdAt >= since);
}

export function speakingSecondsToday(ctx) {
  const since = new Date(new Date(nextLocalMidnight(ctx.actor.user.timezone)).getTime() - 86400000).toISOString();
  return getDb().speechUsage.filter((row) => row.userId === ctx.actor.user.id && row.tenantId === ctx.tenant.id && row.at >= since).reduce((sum, row) => sum + row.seconds, 0);
}

export function nextLocalMidnight(timezone) {
  const now = clock.now();
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  const elapsed = get("hour") * 3600 + get("minute") * 60 + get("second");
  return new Date(now.getTime() + (86400 - elapsed) * 1000).toISOString();
}

export { usageToday };
