// Files (resume review), coach reporting, admin console and the public enquiry endpoint.
import { clock, getDb, persist } from "../db.js";
import { notifyUsers } from "../notify.js";
import { audit, currentActor, fail, findOwned, forbidden, notFound, resolveTenant, validation } from "../core.js";
import { getPack, PACKS } from "../packs.js";
import { computeMastery, computeReadiness, weakAndStrong } from "../engine/mastery.js";
import { validateManifest } from "../engine/manifest.js";
import { canTransition } from "../engine/stateMachines.js";
import { callAi, simulate } from "../gateway.js";
import { activityStats, learnerResponses, packContext, tenantContext } from "./learner.js";
import { can } from "../../shared/permissions.js";
import { normalizeWhitespace, uuid, validateEmail, validateFreeText, validatePhone } from "../../shared/validation.js";

const ALLOWED_UPLOADS = { "application/pdf": [".pdf"] };

function setScan(file, next) {
  if (!canTransition("upload", file.scanStatus, next)) throw fail(409, "INVALID_STATE_TRANSITION", { details: { from: file.scanStatus, to: next } });
  file.scanStatus = next;
}

function projectFile(file) {
  return { id: file.id, fileName: file.fileName, mime: file.mime, sizeBytes: file.sizeBytes, scanStatus: file.scanStatus, createdAt: file.createdAt, analysis: file.analysis ?? null };
}

/** Very small PDF text sniff for the mock (real backend uses a proper extractor + malware scan). */
function sniffPdf(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  if (!text.startsWith("%PDF-")) return { ok: false, reason: "not_pdf" };
  if (/\/Encrypt\b/.test(text)) return { ok: false, reason: "encrypted" };
  const strings = [...text.matchAll(/\(([^()]{3,200})\)\s*Tj/g)].map((match) => match[1]).join("\n");
  const fallback = text.replace(/[^\x20-\x7E\n]/g, " ").replace(/\s{2,}/g, " ");
  return { ok: true, text: strings || fallback.slice(0, 4000) };
}

function coachScope(ctx, cohortId) {
  const db = getDb();
  const cohort = db.cohorts.find((item) => item.id === cohortId && item.tenantId === ctx.tenant.id);
  if (!cohort) throw notFound();
  if (ctx.role === "coach" && !cohort.coachIds.includes(ctx.actor.user.id)) throw notFound(); // unassigned coach sees nothing
  if (!can(ctx.role, "coach.cohorts.read")) throw forbidden();
  return cohort;
}

function cohortSummary(ctx, cohort, packId) {
  const db = getDb();
  const pack = getPack(packId);
  if (!pack) throw notFound();
  const manifest = pack.manifest;
  const rule = manifest.report_templates?.coach_cohort?.support_rule ?? { mastery_below: 40, min_weak_topics: 2, plan_completion_below: 0.3 };
  const learners = cohort.learnerIds.map((learnerId) => db.users.find((user) => user.id === learnerId)).filter((user) => user && user.status === "active").map((user) => {
    const mastery = computeMastery(learnerResponses(user.id, ctx.tenant.id, packId), manifest.scoring, clock.now());
    const stats = activityStats(user.id, ctx.tenant.id, packId);
    const readiness = computeReadiness(manifest, mastery, stats);
    const { weak } = weakAndStrong(manifest, mastery);
    const veryWeak = Object.values(mastery).filter((entry) => entry.value < rule.mastery_below);
    const reasons = [];
    if (veryWeak.length >= rule.min_weak_topics) reasons.push({ code: "low_mastery_topics", count: veryWeak.length, threshold: rule.mastery_below });
    if (stats.planCompletion7d !== null && stats.planCompletion7d < rule.plan_completion_below) reasons.push({ code: "low_plan_completion", value: Math.round(stats.planCompletion7d * 100) });
    if (stats.activeDaysLast7 === 0) reasons.push({ code: "inactive_7_days" });
    // Fairness: no gender, religion, caste, income or similar attributes are used anywhere.
    return {
      learnerId: user.id, displayName: user.displayName ?? "—", score: readiness.score ?? null, level: readiness.level ?? null, confidence: readiness.confidence,
      weakTopics: weak.slice(0, 3).map((entry) => entry.node), planCompletion7d: stats.planCompletion7d, activeDaysLast7: stats.activeDaysLast7, mastery, needsSupport: reasons,
    };
  });
  const topics = manifest.taxonomy.filter((node) => node.type === "topic");
  const topicAverages = topics.map((node) => {
    const values = learners.map((learner) => learner.mastery[node.code]?.value).filter((value) => value !== undefined);
    return { node: node.code, average: values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null, learners: values.length };
  });
  const bins = [[0, 40], [40, 60], [60, 75], [75, 101]].map(([low, high]) => ({ range: `${low}-${Math.min(high, 100)}`, count: learners.filter((learner) => learner.score !== null && learner.score >= low && learner.score < high).length }));
  const completions = learners.map((learner) => learner.planCompletion7d).filter((value) => value !== null);
  return {
    cohort: { id: cohort.id, name: cohort.name }, packId, learnerCount: learners.length, distribution: bins, topicAverages,
    planCompletion7d: completions.length ? Math.round((completions.reduce((sum, value) => sum + value, 0) / completions.length) * 100) / 100 : null,
    needsSupport: learners.filter((learner) => learner.needsSupport.length).map(({ learnerId, displayName, needsSupport }) => ({ learnerId, displayName, reasons: needsSupport })),
    learners: learners.map(({ mastery: _m, ...rest }) => rest),
    supportRule: rule, leaderboard: false,
  };
}

function toCsv(rows) {
  const escape = (value) => {
    const text = value === null || value === undefined ? "" : String(value);
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text; // CSV formula-injection guard
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((row) => row.map(escape).join(",")).join("\n");
}

function adminTenants(ctx) {
  const db = getDb();
  return ctx.actor.isPlatformAdmin ? db.tenants : db.tenants.filter((tenant) => tenant.id === ctx.tenant.id);
}

function usageAggregate(ctx, { tenantId, days = 30 }) {
  const db = getDb();
  const allowedTenants = new Set(adminTenants(ctx).map((tenant) => tenant.id));
  const since = new Date(clock.now().getTime() - days * 86400000).toISOString();
  const rows = db.aiUsage.filter((row) => allowedTenants.has(row.tenantId) && (!tenantId || row.tenantId === tenantId) && row.at >= since);
  const speech = db.speechUsage.filter((row) => allowedTenants.has(row.tenantId) && (!tenantId || row.tenantId === tenantId) && row.at >= since);
  const group = (keyFn) => {
    const map = new Map();
    for (const row of rows) {
      const key = keyFn(row);
      const entry = map.get(key) ?? { key, calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0, limitHits: 0, learners: new Set() };
      if (row.outcome === "ok") { entry.calls += 1; if (row.cached) entry.cachedCalls += 1; }
      if (row.outcome === "limit_hit" || row.outcome === "quota_exceeded") entry.limitHits += 1;
      entry.inputTokens += row.inputTokens;
      entry.outputTokens += row.outputTokens;
      entry.costMicros += row.costMicros;
      entry.learners.add(row.learnerPseudoId);
      map.set(key, entry);
    }
    return [...map.values()].map(({ learners, ...entry }) => ({ ...entry, activeLearners: learners.size, cacheHitRate: entry.calls ? Math.round((entry.cachedCalls / entry.calls) * 100) / 100 : 0 })).sort((a, b) => (a.key < b.key ? -1 : 1));
  };
  const totals = group(() => "all")[0] ?? { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0, limitHits: 0, activeLearners: 0, cacheHitRate: 0 };
  const month = clock.iso().slice(0, 7);
  const dayOfMonth = clock.now().getUTCDate();
  const daysInMonth = new Date(Date.UTC(clock.now().getUTCFullYear(), clock.now().getUTCMonth() + 1, 0)).getUTCDate();
  const budgets = adminTenants(ctx).filter((tenant) => !tenantId || tenant.id === tenantId).map((tenant) => {
    const spent = db.aiUsage.filter((row) => row.tenantId === tenant.id && row.at.startsWith(month)).reduce((sum, row) => sum + row.costMicros, 0);
    const budget = tenant.settings?.budgetMonthlyMicros ?? null;
    const projected = Math.round((spent / Math.max(1, dayOfMonth)) * daysInMonth);
    return { tenantId: tenant.id, tenantName: tenant.name, budgetMicros: budget, spentMicros: spent, projectedMicros: projected, flag: budget === null ? "no_budget" : spent >= budget ? "exceeded" : projected > budget ? "at_risk" : "ok" };
  });
  const tenantName = (id) => db.tenants.find((tenant) => tenant.id === id)?.name ?? id;
  return {
    windowDays: days, currency: "USD", costUnit: "micros",
    totals: { ...totals, speechSeconds: speech.reduce((sum, row) => sum + row.seconds, 0), costPerActiveLearnerMicros: totals.activeLearners ? Math.round(totals.costMicros / totals.activeLearners) : 0 },
    byTenant: group((row) => row.tenantId).map((entry) => ({ ...entry, label: tenantName(entry.key) })),
    byPack: group((row) => row.packId), byFeature: group((row) => row.feature), byModel: group((row) => row.model ?? "none"), byDay: group((row) => row.at.slice(0, 10)),
    budgets,
    projections: [100, 1000, 5000].map((learners) => ({ learners, monthlyCostMicros: totals.activeLearners ? Math.round((totals.costMicros / totals.activeLearners) * learners * (30 / days)) : 0 })),
  };
}

function requireAdmin(req, permission) {
  const ctx = tenantContext(req);
  if (!can(ctx.role, permission) && !ctx.actor.isPlatformAdmin) throw forbidden();
  if (ctx.actor.isPlatformAdmin) audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: `platform_admin.${permission}`, target: req.path });
  return ctx;
}

export const operationsRoutes = {
  // ---------------- files (P1 resume review)
  "POST /files/upload-init": (req) => {
    const ctx = packContext(req, req.body?.packId);
    const { fileName, mime, sizeBytes } = req.body ?? {};
    const settings = ctx.manifest.activities.find((activity) => activity.type === "file_review")?.settings;
    if (!settings) throw fail(409, "PACK_DISABLED");
    const fieldErrors = {};
    if (typeof fileName !== "string" || !fileName.trim() || fileName.length > 200) fieldErrors.fileName = "required";
    if (!settings.accept.includes(mime) || !ALLOWED_UPLOADS[mime]?.some((ext) => String(fileName).toLowerCase().endsWith(ext))) fieldErrors.mime = "unsupported_type";
    if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) fieldErrors.sizeBytes = "required";
    else if (sizeBytes > settings.max_bytes) fieldErrors.sizeBytes = "too_large";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors, { maxBytes: settings.max_bytes, accept: settings.accept });
    const file = { id: uuid(), tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: ctx.manifest.pack_id, fileName: fileName.trim(), mime, sizeBytes, scanStatus: "pending", storageKey: `tenant/${ctx.tenant.id}/files/${uuid()}`, createdAt: clock.iso() };
    file.scanStatus = "selected";
    setScan(file, "signing");
    getDb().files.push(file);
    persist();
    return { status: 201, data: { file: projectFile(file), upload: { url: `/files/${file.id}/content`, method: "PUT", expiresAt: new Date(clock.now().getTime() + 5 * 60000).toISOString() } } };
  },

  "PUT /files/:id/content": (req) => {
    const ctx = tenantContext(req);
    const file = findOwned(getDb().files, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (file.scanStatus !== "signing") throw fail(409, "INVALID_STATE_TRANSITION");
    setScan(file, "uploading");
    const bytes = req.rawBody instanceof ArrayBuffer ? new Uint8Array(req.rawBody) : new TextEncoder().encode(String(req.rawBody ?? ""));
    if (bytes.byteLength !== file.sizeBytes) { setScan(file, "rejected"); file.rejectReason = "size_mismatch"; persist(); return { status: 200, data: projectFile(file) }; }
    setScan(file, "processing");
    const sniff = sniffPdf(bytes);
    file.scanReadyAt = clock.now().getTime() + 900;
    file.pendingVerdict = sniff.ok ? "clean" : "rejected";
    file.extractedText = sniff.ok ? sniff.text : null; // private; never returned
    persist();
    return { status: 200, data: projectFile(file) };
  },

  "GET /files/:id": (req) => {
    const ctx = tenantContext(req);
    const file = findOwned(getDb().files, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (file.scanStatus === "processing" && clock.now().getTime() >= file.scanReadyAt) { setScan(file, file.pendingVerdict); persist(); }
    return { status: 200, data: projectFile(file) };
  },

  "GET /files": (req) => {
    const ctx = tenantContext(req);
    return { status: 200, data: getDb().files.filter((file) => file.userId === ctx.actor.user.id && file.tenantId === ctx.tenant.id && file.scanStatus !== "deleted").map(projectFile) };
  },

  "POST /files/:id/review": (req) => {
    const ctx = tenantContext(req);
    const file = findOwned(getDb().files, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (file.scanStatus !== "clean") throw fail(409, "INVALID_STATE_TRANSITION", { details: { scanStatus: file.scanStatus } });
    const pctx = packContext(req, file.packId);
    const jd = req.body?.jobDescription ? String(req.body.jobDescription).slice(0, 3000) : null;
    const result = callAi({ ctx: { ...pctx, user: pctx.actor.user, packId: pctx.manifest.pack_id }, feature: "resume_analysis", limitKey: "resume_analysis", input: { text: file.extractedText, jobDescription: jd }, simulate: simulate.resumeAnalysis });
    file.analysis = { ...result.output, createdAt: clock.iso() };
    persist();
    return { status: 200, data: projectFile(file) };
  },

  "DELETE /files/:id": (req) => {
    const ctx = tenantContext(req);
    const file = findOwned(getDb().files, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (file.scanStatus !== "deleted") { file.scanStatus = "deleted"; file.extractedText = null; file.analysis = null; }
    persist();
    return { status: 204 };
  },

  // ---------------- coach (assigned cohorts only)
  "GET /coach/cohorts": (req) => {
    const ctx = tenantContext(req);
    if (!can(ctx.role, "coach.cohorts.read")) throw forbidden();
    const cohorts = getDb().cohorts.filter((cohort) => cohort.tenantId === ctx.tenant.id && (ctx.role === "tenant_admin" || cohort.coachIds.includes(ctx.actor.user.id)));
    return { status: 200, data: cohorts.map((cohort) => ({ id: cohort.id, name: cohort.name, learnerCount: cohort.learnerIds.length, packs: ctx.tenant.enabledPacks })) };
  },

  "GET /coach/cohorts/:id/summary": (req) => {
    const ctx = tenantContext(req);
    const cohort = coachScope(ctx, req.params.id);
    const packId = req.query.get("packId") ?? ctx.tenant.enabledPacks[0];
    if (!ctx.tenant.enabledPacks.includes(packId)) throw notFound();
    return { status: 200, data: cohortSummary(ctx, cohort, packId) };
  },

  "POST /coach/reports/export": (req) => {
    const ctx = tenantContext(req);
    if (!can(ctx.role, "coach.reports.export")) throw forbidden();
    const cohort = coachScope(ctx, req.body?.cohortId);
    const packId = req.body?.packId ?? ctx.tenant.enabledPacks[0];
    if (req.body?.format !== "csv") throw validation({ format: "unsupported" });
    const summary = cohortSummary(ctx, cohort, packId);
    const csv = toCsv([["learner", "score_or_level", "confidence", "weak_topics", "plan_completion_7d", "needs_support"], ...summary.learners.map((learner) => [learner.displayName, learner.level ?? learner.score, learner.confidence, learner.weakTopics.join(" | "), learner.planCompletion7d === null ? "" : Math.round(learner.planCompletion7d * 100) + "%", learner.needsSupport.map((reason) => reason.code).join(" | ")])]);
    const record = { id: uuid(), tenantId: ctx.tenant.id, requestedBy: ctx.actor.user.id, kind: "cohort_report", status: "processing", readyAt: clock.now().getTime() + 800, fileName: `cohort-${cohort.name.replace(/\W+/g, "-").toLowerCase()}.csv`, csv, createdAt: clock.iso() };
    getDb().exports.push(record);
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "coach.report_export", target: cohort.id });
    persist();
    return { status: 202, data: { export: { id: record.id, status: record.status } }, meta: { location: `/exports/${record.id}` } };
  },

  "GET /exports/:id": (req) => {
    const ctx = tenantContext(req);
    const record = getDb().exports.find((item) => item.id === req.params.id && item.tenantId === ctx.tenant.id && item.requestedBy === ctx.actor.user.id);
    if (!record) throw notFound();
    if (record.status === "processing" && clock.now().getTime() >= record.readyAt) record.status = "ready";
    const data = { id: record.id, status: record.status, fileName: record.fileName };
    if (record.status === "ready") { data.downloadUrl = `data:text/csv;charset=utf-8,${encodeURIComponent(record.csv)}`; data.expiresAt = new Date(clock.now().getTime() + 10 * 60000).toISOString(); }
    return { status: 200, data };
  },

  // ---------------- admin console
  "GET /admin/tenants": (req) => {
    const ctx = requireAdmin(req, "admin.tenants.read");
    const db = getDb();
    return { status: 200, data: adminTenants(ctx).map((tenant) => ({ id: tenant.id, name: tenant.name, type: tenant.type, status: tenant.status, enabledPacks: tenant.enabledPacks, learnerCount: db.memberships.filter((m) => m.tenantId === tenant.id && m.role === "learner").length, cohortCount: db.cohorts.filter((cohort) => cohort.tenantId === tenant.id).length, budgetMonthlyMicros: tenant.settings?.budgetMonthlyMicros ?? null })) };
  },

  "PATCH /admin/tenants/:id": (req) => {
    const ctx = tenantContext(req);
    if (!ctx.actor.isPlatformAdmin) throw forbidden();
    const tenant = getDb().tenants.find((item) => item.id === req.params.id);
    if (!tenant) throw notFound();
    const status = req.body?.status;
    if (!["active", "suspended", "archived"].includes(status)) throw validation({ status: "invalid" });
    tenant.status = status;
    audit({ actor: ctx.actor, tenantId: tenant.id, action: "platform_admin.tenant.status", target: `${tenant.id}:${status}` });
    persist();
    return { status: 200, data: { id: tenant.id, status: tenant.status } };
  },

  "GET /admin/packs": (req) => {
    const ctx = requireAdmin(req, "admin.packs.read");
    const db = getDb();
    return { status: 200, data: Object.values(PACKS).map((pack) => ({ packId: pack.manifest.pack_id, displayName: pack.manifest.display_name, safetyProfile: pack.manifest.safety_profile, versions: db.packState[pack.manifest.pack_id] ?? [], enabledForTenant: ctx.tenant.enabledPacks.includes(pack.manifest.pack_id), contentReview: pack.content.review?.status ?? null, questionCount: pack.content.questions.length })) };
  },

  "POST /admin/packs/validate": (req) => {
    requireAdmin(req, "admin.packs.read");
    const result = validateManifest(req.body?.manifest, { content: req.body?.content });
    return { status: 200, data: result };
  },

  "POST /admin/tenants/:tenantId/packs/:packId": (req) => {
    const ctx = requireAdmin(req, "admin.packs.toggle");
    const db = getDb();
    if (!ctx.actor.isPlatformAdmin && req.params.tenantId !== ctx.tenant.id) throw notFound();
    const tenant = db.tenants.find((item) => item.id === req.params.tenantId);
    if (!tenant || !PACKS[req.params.packId]) throw notFound();
    if (typeof req.body?.enabled !== "boolean") throw validation({ enabled: "required" });
    tenant.enabledPacks = req.body.enabled ? [...new Set([...tenant.enabledPacks, req.params.packId])] : tenant.enabledPacks.filter((packId) => packId !== req.params.packId);
    audit({ actor: ctx.actor, tenantId: tenant.id, action: req.body.enabled ? "pack.enabled" : "pack.disabled", target: req.params.packId });
    persist();
    return { status: 200, data: { tenantId: tenant.id, enabledPacks: tenant.enabledPacks } };
  },

  "POST /admin/packs/:packId/versions/:version/status": (req) => {
    const ctx = tenantContext(req);
    if (!ctx.actor.isPlatformAdmin) throw forbidden();
    const versions = getDb().packState[req.params.packId];
    const entry = versions?.find((item) => item.version === req.params.version);
    if (!entry) throw notFound();
    const next = req.body?.status;
    const allowed = { draft: ["validated"], validated: ["published", "draft"], published: ["retired"], retired: [] };
    if (!allowed[entry.status]?.includes(next)) throw fail(409, "INVALID_STATE_TRANSITION", { details: { from: entry.status, to: next } });
    entry.status = next;
    entry[`${next}At`] = clock.iso();
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: `platform_admin.pack.${next}`, target: `${req.params.packId}@${req.params.version}` });
    persist();
    return { status: 200, data: entry };
  },

  "GET /admin/usage": (req) => {
    const ctx = requireAdmin(req, "admin.usage.read");
    const tenantId = req.query.get("tenantId") || null;
    if (tenantId && !adminTenants(ctx).some((tenant) => tenant.id === tenantId)) throw notFound();
    const days = Math.min(90, Math.max(1, Number(req.query.get("days") ?? 30)));
    return { status: 200, data: usageAggregate(ctx, { tenantId, days }) };
  },

  "POST /admin/usage/export": (req) => {
    const ctx = requireAdmin(req, "admin.usage.read");
    const aggregate = usageAggregate(ctx, { tenantId: req.body?.tenantId ?? null, days: 30 });
    const csv = toCsv([["date", "calls", "cached_calls", "input_tokens", "output_tokens", "cost_usd", "limit_hits", "active_learners"], ...aggregate.byDay.map((row) => [row.key, row.calls, row.cachedCalls, row.inputTokens, row.outputTokens, (row.costMicros / 1e6).toFixed(4), row.limitHits, row.activeLearners])]);
    const record = { id: uuid(), tenantId: ctx.tenant.id, requestedBy: ctx.actor.user.id, kind: "usage_report", status: "processing", readyAt: clock.now().getTime() + 800, fileName: `usage-report-${clock.iso().slice(0, 10)}.csv`, csv, createdAt: clock.iso() };
    getDb().exports.push(record);
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "admin.usage_export", target: record.id });
    persist();
    return { status: 202, data: { export: { id: record.id, status: record.status } }, meta: { location: `/exports/${record.id}` } };
  },

  "GET /admin/audit": (req) => {
    const ctx = requireAdmin(req, "admin.audit.read");
    const limitRaw = req.query.get("limit");
    const limit = limitRaw === null ? 25 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw validation({ limit: "out_of_range" });
    const cursor = req.query.get("cursor");
    const allowed = new Set(adminTenants(ctx).map((tenant) => tenant.id));
    const rows = getDb().audit.filter((row) => allowed.has(row.tenantId)).sort((a, b) => (a.at < b.at ? 1 : -1));
    let start = 0;
    if (cursor) {
      let decoded;
      try { decoded = JSON.parse(atob(cursor)); } catch { throw fail(400, "INVALID_CURSOR"); }
      start = rows.findIndex((row) => row.id === decoded?.after) + 1;
      if (start <= 0) throw fail(400, "INVALID_CURSOR");
    }
    const page = rows.slice(start, start + limit);
    const nextCursor = start + limit < rows.length ? btoa(JSON.stringify({ after: page[page.length - 1].id })) : null;
    const name = (id) => getDb().users.find((user) => user.id === id)?.displayName ?? "—";
    return { status: 200, data: page.map((row) => ({ ...row, actorName: name(row.actorId) })), meta: { cursor, nextCursor } };
  },

  // ---------------- mock-only developer toggles (never in a real API)
  "POST /dev/flags": (req) => {
    const actor = currentActor();
    if (!actor.isPlatformAdmin && !import.meta.env.DEV) throw forbidden();
    const db = getDb();
    for (const key of ["simulateAiOutage", "simulateSandboxOutage"]) if (typeof req.body?.[key] === "boolean") db.flags[key] = req.body[key];
    persist();
    return { status: 200, data: db.flags };
  },
  "GET /dev/flags": () => ({ status: 200, data: getDb().flags }),

  // ---------------- corporate enquiry (narrowly scoped public API; separate store)
  "POST /public/enquiries": (req) => {
    const body = req.body ?? {};
    const neutral = { status: 202, data: { status: "received" } };
    if (body.website) return neutral; // honeypot: same neutral response, nothing stored
    const fieldErrors = {};
    if (validateFreeText(body.name, { max: 100 })) fieldErrors.name = "required";
    const emailError = validateEmail(body.email);
    if (emailError) fieldErrors.email = emailError;
    const phoneError = validatePhone(body.phone);
    if (phoneError) fieldErrors.phone = phoneError;
    if (body.organisation && String(body.organisation).length > 150) fieldErrors.organisation = "too_long";
    if (!["ai_solutions", "student_training", "hr_consulting", "partnership", "other"].includes(body.enquiryType)) fieldErrors.enquiryType = "required";
    const messageError = validateFreeText(body.message, { min: 10, max: 2000 });
    if (messageError) fieldErrors.message = messageError === "required" ? "too_short" : messageError;
    if (body.privacyAccepted !== true) fieldErrors.privacyAccepted = "required";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    const recent = db.enquiries.filter((item) => item.email === body.email.trim().toLowerCase() && item.at > new Date(clock.now().getTime() - 60000).toISOString());
    if (recent.length >= 3) return neutral; // rate-limit policy stays neutral
    notifyUsers(db.memberships.filter((m) => m.role === "platform_admin").map((m) => m.userId), "enquiry_received",
      `New website enquiry from ${normalizeWhitespace(body.name).slice(0, 80)}`, null, "/app/admin/enquiries");
    db.enquiries.push({ id: uuid(), name: normalizeWhitespace(body.name), email: body.email.trim().toLowerCase(), phone: body.phone?.trim() || null, organisation: body.organisation?.trim() || null, enquiryType: body.enquiryType, message: String(body.message).trim(), privacyAcceptedAt: clock.iso(), at: clock.iso() });
    persist();
    return neutral;
  },

  // ---------------- website enquiries for platform admins (mirrors backend/app/modules/appapi/enquiries.py)
  "GET /admin/enquiries": (req) => {
    if (!currentActor().isPlatformAdmin) throw forbidden();
    const status = req.query?.get?.("status") ?? null;
    if (status && !ENQUIRY_STATUSES.includes(status)) throw validation({ status: "invalid" });
    const all = getDb().enquiries.map((item) => ({ ...item, status: item.status ?? "new" }));
    const rows = all.filter((item) => !status || item.status === status).sort((a, b) => b.at.localeCompare(a.at))
      .map((item) => ({ id: item.id, createdAt: item.at, status: item.status, name: item.name, organisation: item.organisation ?? "Website enquiry",
        enquiryType: item.enquiryType ?? "general", email: item.email, phone: item.phone, message: item.message }));
    const counts = Object.fromEntries(ENQUIRY_STATUSES.map((key) => [key, all.filter((item) => item.status === key).length]));
    return { status: 200, data: rows, meta: { counts } };
  },
  "PATCH /admin/enquiries/:id": (req) => {
    const actor = currentActor();
    if (!actor.isPlatformAdmin) throw forbidden();
    if (!ENQUIRY_STATUSES.includes(req.body?.status)) throw validation({ status: "invalid" });
    const item = getDb().enquiries.find((row) => row.id === req.params.id);
    if (!item) throw notFound();
    item.status = req.body.status;
    audit({ actor, tenantId: null, action: "enquiry.status_changed", target: item.id });
    persist();
    return { status: 200, data: { id: item.id, status: item.status } };
  },
};

const ENQUIRY_STATUSES = ["new", "contacted", "closed", "spam"];

// ---------------- in-app notifications (mirrors backend/app/modules/appapi/notifications.py)
const mine = (actor) => (getDb().notifications ?? []).filter((n) => n.userId === actor.user.id);
const projectNotification = (n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, read: Boolean(n.readAt), createdAt: n.createdAt });

Object.assign(operationsRoutes, {
  "GET /notifications": (req) => {
    const rows = mine(currentActor()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const limit = Math.min(50, Number(req.query?.get?.("limit")) || 20);
    return { status: 200, data: rows.slice(0, limit).map(projectNotification), meta: { unreadCount: rows.filter((n) => !n.readAt).length } };
  },
  "POST /notifications/read-all": () => {
    const rows = mine(currentActor()).filter((n) => !n.readAt);
    for (const n of rows) n.readAt = clock.iso();
    persist();
    return { status: 200, data: { updated: rows.length } };
  },
  "POST /notifications/:id/read": (req) => {
    const row = mine(currentActor()).find((n) => n.id === req.params.id);
    if (!row) throw notFound();
    row.readAt ??= clock.iso();
    persist();
    return { status: 200, data: projectNotification(row) };
  },
});

export { resolveTenant };
