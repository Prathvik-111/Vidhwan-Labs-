// Pack manifest validation (spec E3). Invalid packs fail closed with clear messages.

export const KNOWN_ACTIVITY_TYPES = ["quiz", "code", "conversation", "lesson", "reflection", "speaking", "file_review"];
export const SAFETY_PROFILES = ["adult_standard", "minor_safe", "sensitive"];
export const PACK_STATUSES = ["draft", "validated", "published", "retired"];
export const SCORING_METHODS = ["readiness", "mastery_overview", "level_progress"];
export const FIELD_TYPES = ["text", "select", "number"];

const SEMVER = /^\d+\.\d+\.\d+$/;
const CODE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

export function validateManifest(manifest, { content } = {}) {
  const errors = [];
  const err = (path, message) => errors.push({ path, message });

  if (!manifest || typeof manifest !== "object") return { valid: false, errors: [{ path: "$", message: "Manifest must be an object" }] };
  if (manifest.schema_version !== "1.0") err("schema_version", "Unsupported schema_version (expected \"1.0\")");
  if (!manifest.pack_id || !/^[a-z][a-z0-9_]{1,62}$/.test(manifest.pack_id)) err("pack_id", "pack_id must be lowercase snake_case");
  if (!SEMVER.test(manifest.version ?? "")) err("version", "version must be semantic (x.y.z)");
  if (!PACK_STATUSES.includes(manifest.status)) err("status", `status must be one of ${PACK_STATUSES.join(", ")}`);
  if (!SAFETY_PROFILES.includes(manifest.safety_profile)) err("safety_profile", `safety_profile must be one of ${SAFETY_PROFILES.join(", ")}`);

  const languages = Array.isArray(manifest.languages) ? manifest.languages : [];
  if (!languages.length) err("languages", "At least one language is required");
  if (!languages.includes("en")) err("languages", "English must be included as the final fallback language");
  if (manifest.default_language && !languages.includes(manifest.default_language)) err("default_language", "default_language must be listed in languages");

  const needsTranslation = (path, value) => {
    if (!value || typeof value !== "object") return err(path, "Translation object required");
    for (const language of languages) if (!value[language]) err(`${path}.${language}`, `Missing ${language} translation`);
  };
  needsTranslation("display_name", manifest.display_name);

  if (!Array.isArray(manifest.goal_types) || !manifest.goal_types.length) err("goal_types", "At least one goal type is required");
  else manifest.goal_types.forEach((goal, index) => { if (!goal.id) err(`goal_types[${index}].id`, "Goal id required"); needsTranslation(`goal_types[${index}].label`, goal.label); });

  const codes = new Set();
  if (!Array.isArray(manifest.taxonomy) || !manifest.taxonomy.length) err("taxonomy", "Taxonomy must not be empty");
  else {
    manifest.taxonomy.forEach((node, index) => {
      const path = `taxonomy[${index}]`;
      if (!CODE.test(node.code ?? "")) err(`${path}.code`, "Invalid node code");
      if (codes.has(node.code)) err(`${path}.code`, `Duplicate node code "${node.code}"`);
      codes.add(node.code);
      if (!["domain", "topic"].includes(node.type)) err(`${path}.type`, "type must be domain or topic");
      needsTranslation(`${path}.translations`, node.translations);
    });
    manifest.taxonomy.forEach((node, index) => {
      if (node.parent_code && !codes.has(node.parent_code)) err(`taxonomy[${index}].parent_code`, `Unknown parent "${node.parent_code}"`);
      if (node.type === "topic" && !node.parent_code) err(`taxonomy[${index}].parent_code`, "Topics need a parent domain");
    });
  }

  if (!Array.isArray(manifest.activities) || !manifest.activities.length) err("activities", "At least one activity is required");
  else manifest.activities.forEach((activity, index) => {
    if (!KNOWN_ACTIVITY_TYPES.includes(activity.type)) err(`activities[${index}].type`, `Unknown activity type "${activity.type}" (fail closed)`);
    if (!Number.isInteger(activity.minutes) || activity.minutes < 1) err(`activities[${index}].minutes`, "minutes must be a positive integer");
  });

  const scoring = manifest.scoring ?? {};
  if (!SCORING_METHODS.includes(scoring.method)) err("scoring.method", `method must be one of ${SCORING_METHODS.join(", ")}`);
  if (!scoring.formula_version) err("scoring.formula_version", "formula_version required");
  if (scoring.readiness_weights) {
    const sum = Object.values(scoring.readiness_weights).reduce((total, value) => total + Number(value), 0);
    if (Math.abs(sum - 1) > 0.001) err("scoring.readiness_weights", `Weights must sum to 1 (got ${sum.toFixed(2)})`);
    for (const key of Object.keys(scoring.readiness_weights)) if (key !== "consistency" && !codes.has(key)) err(`scoring.readiness_weights.${key}`, `Unknown domain "${key}"`);
  }
  if (scoring.method === "level_progress" && !Array.isArray(scoring.level_order)) err("scoring.level_order", "level_progress needs level_order");

  const plan = manifest.plan_templates ?? {};
  if (!Array.isArray(plan.allowed_daily_minutes) || !plan.allowed_daily_minutes.length) err("plan_templates.allowed_daily_minutes", "allowed_daily_minutes required");
  else plan.allowed_daily_minutes.forEach((minutes) => { if (minutes < 5 || minutes > 240) err("plan_templates.allowed_daily_minutes", "Each value must be 5-240"); });
  if (!plan.allowed_daily_minutes?.includes(plan.default_daily_minutes)) err("plan_templates.default_daily_minutes", "default must be one of allowed_daily_minutes");
  if (!Array.isArray(plan.templates) || !plan.templates.length) err("plan_templates.templates", "At least one template required");
  for (const [domain, type] of Object.entries(plan.activity_for_domain ?? {})) {
    if (!codes.has(domain)) err(`plan_templates.activity_for_domain.${domain}`, `Unknown domain "${domain}"`);
    if (!manifest.activities?.some((activity) => activity.type === type)) err(`plan_templates.activity_for_domain.${domain}`, `Activity "${type}" is not enabled`);
  }

  if (!manifest.ai_limits_per_day || typeof manifest.ai_limits_per_day !== "object") err("ai_limits_per_day", "AI limits must be configured");
  if (!manifest.labels?.en) err("labels.en", "English labels required");

  const consent = manifest.consent_requirements;
  if (!consent?.version) err("consent_requirements.version", "Consent version required");
  if (manifest.safety_profile === "minor_safe" && !consent?.requires_guardian) err("consent_requirements.requires_guardian", "minor_safe packs must require guardian consent");
  if (manifest.safety_profile === "minor_safe" && manifest.feature_flags?.leaderboards) err("feature_flags.leaderboards", "Leaderboards are not allowed in minor_safe packs");
  if (manifest.safety_profile === "minor_safe" && manifest.feature_flags?.open_chat) err("feature_flags.open_chat", "Open chat is not allowed in minor_safe packs");

  (manifest.profile_fields ?? []).forEach((field, index) => {
    if (!field.key) err(`profile_fields[${index}].key`, "key required");
    if (!FIELD_TYPES.includes(field.type)) err(`profile_fields[${index}].type`, `Unknown field type "${field.type}" (fail closed)`);
    if (field.type === "select" && !field.options?.length) err(`profile_fields[${index}].options`, "select needs options");
    needsTranslation(`profile_fields[${index}].label`, field.label);
  });

  if (content) {
    (content.questions ?? []).forEach((question, index) => {
      if (!codes.has(question.node)) err(`content.questions[${index}].node`, `Unknown node "${question.node}"`);
      if (!question.options?.some((option) => option.id === question.answer)) err(`content.questions[${index}].answer`, "Answer must match an option id");
    });
    if (manifest.assessment?.topic_codes) {
      for (const code of manifest.assessment.topic_codes) {
        if (!(content.questions ?? []).some((question) => question.node === code)) err("assessment.topic_codes", `No questions for assessment topic "${code}"`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/** Learner-safe projection: no prompts, answer keys, review notes or budgets (contract §8 pack workflow). */
export function projectManifest(manifest) {
  return {
    packId: manifest.pack_id,
    version: manifest.version,
    status: manifest.status,
    displayName: manifest.display_name,
    description: manifest.description,
    safetyProfile: manifest.safety_profile,
    tone: manifest.tone,
    languages: manifest.languages,
    defaultLanguage: manifest.default_language ?? "en",
    theme: manifest.theme ?? {},
    goalTypes: manifest.goal_types,
    taxonomy: manifest.taxonomy.map(({ code, parent_code: parentCode, type, level, translations }) => ({ code, parentCode, type, level: level ?? null, translations })),
    levels: manifest.levels ?? null,
    activities: manifest.activities.filter((activity) => activity.enabled !== false).map(({ type, minutes, settings, priority }) => ({ type, minutes, priority: priority ?? "P0", settings: settings ? { ...settings } : {} })),
    assessment: { templateId: manifest.assessment.template_id, timed: manifest.assessment.timed, durationMinutes: manifest.assessment.duration_minutes, startRule: manifest.assessment.start_rule },
    scoring: { method: manifest.scoring.method, formulaVersion: manifest.scoring.formula_version, weights: manifest.scoring.readiness_weights ?? null, weakThreshold: manifest.scoring.weak_threshold, strongThreshold: manifest.scoring.strong_threshold, levelOrder: manifest.scoring.level_order ?? null, minAttemptsMedium: manifest.scoring.min_attempts_medium, minAttemptsHigh: manifest.scoring.min_attempts_high },
    plan: { allowedDailyMinutes: manifest.plan_templates.allowed_daily_minutes, defaultDailyMinutes: manifest.plan_templates.default_daily_minutes },
    labels: manifest.labels,
    consent: { version: manifest.consent_requirements.version, requiresGuardian: manifest.consent_requirements.requires_guardian, ageBandRequired: manifest.consent_requirements.age_band_required, allowedAgeBands: manifest.consent_requirements.allowed_age_bands, minorAgeBands: manifest.consent_requirements.minor_age_bands ?? [] },
    profileFields: manifest.profile_fields ?? [],
    featureFlags: manifest.feature_flags ?? {},
  };
}
