// Privacy-safe logging and telemetry (contract §10, §13).
// - Client logs redact Authorization, cookies, passwords, tokens, file names and AI message text.
// - Error reports carry only route, release, requestId, feature flag and a safe error code.
// - Coaching telemetry is pseudonymous and never used for behavioural advertising.
// - GA4 is corporate-site only and consent-gated (see corporate/analytics.js).

const REDACT_KEYS = ["password", "token", "authorization", "cookie", "secret", "pin", "filename", "file_name", "text", "message", "answer", "source", "code_body", "email", "phone", "transcript", "displayname", "name"];
const ALLOWED_KEYS = new Set(["route", "status", "code", "requestId", "release", "flag", "packId", "activityType", "step", "attemptId", "sessionId", "feature", "count", "online"]);

export const RELEASE = import.meta.env.VITE_RELEASE ?? "dev";

export function sanitizeLogData(data) {
  if (!data || typeof data !== "object") return data;
  const clone = Array.isArray(data) ? [] : {};
  for (const [key, value] of Object.entries(data)) {
    const lower = key.toLowerCase();
    if (REDACT_KEYS.some((needle) => lower.includes(needle)) && !ALLOWED_KEYS.has(key)) clone[key] = "[REDACTED]";
    else if (value && typeof value === "object") clone[key] = sanitizeLogData(value);
    else clone[key] = value;
  }
  return clone;
}

const sink = [];
export function getLogSink() { return sink; }

function write(level, message, meta) {
  const entry = { level, message, meta: sanitizeLogData(meta ?? {}), release: RELEASE, at: new Date().toISOString() };
  sink.push(entry);
  if (sink.length > 200) sink.shift();
  if (import.meta.env.MODE === "test") return;
  if (level === "error") console.error(`[${level}] ${message}`, entry.meta);
  else if (import.meta.env.DEV) console[level === "warn" ? "warn" : "info"](`[${level}] ${message}`, entry.meta);
}

export const logger = {
  info: (message, meta) => write("info", message, meta),
  warn: (message, meta) => write("warn", message, meta),
  error: (message, meta) => write("error", message, meta),
};

/** Error report: route, release, requestId, feature flag and safe code only. */
export function reportError(error, { route } = {}) {
  write("error", "client_error", { route: route ?? (typeof location !== "undefined" ? location.pathname : null), requestId: error?.requestId ?? null, code: error?.code ?? "CLIENT_EXCEPTION", flag: import.meta.env.VITE_FEATURE_FLAG ?? null });
}

const PRODUCT_EVENTS = new Set([
  "page_view", "onboarding_step_completed", "assessment_started", "assessment_submitted", "activity_started", "activity_completed",
  "api_error_code", "offline_entered", "offline_recovered",
]);

/** Pseudonymous product telemetry. Only listed events and allow-listed, non-content properties. */
export function trackProductEvent(name, properties = {}) {
  if (!PRODUCT_EVENTS.has(name)) return;
  const safe = Object.fromEntries(Object.entries(properties).filter(([key]) => ALLOWED_KEYS.has(key)));
  write("info", `event:${name}`, safe);
}
