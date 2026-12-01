// Field rules shared by the client (to mirror server rules, contract §3 "Forms") and the
// mock API (which is authoritative). Bounds come from the canonical registry POLICY_BOUNDS.

export const POLICY_BOUNDS = Object.freeze({
  MIN_DAILY_MINUTES: 5,
  MAX_DAILY_MINUTES: 240,
  MAX_EMAIL_LENGTH: 254,
  MAX_DISPLAY_NAME_LENGTH: 100,
  MAX_COHORT_NAME_LENGTH: 120,
  MAX_CONVERSATION_CHARS: 1500,
  MAX_CODE_SOURCE_BYTES: 32768,
  MAX_ENQUIRY_MESSAGE: 2000,
  MIN_PASSWORD_LENGTH: 10,   // same as the API (backend app/core/fields.py Password)
  MAX_PASSWORD_LENGTH: 128,
});

export const SUPPORTED_LOCALES = Object.freeze([
  { code: "en", endonym: "English", dir: "ltr" },
  { code: "hi", endonym: "हिन्दी", dir: "ltr" },
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[\x21-\x7E]{8,128}$/;
const PHONE_RE = /^\+?[0-9][0-9 ()-]{5,19}$/;
const BCP47_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export function stripControl(value) {
  return String(value ?? "").replace(CONTROL_CHARS, "");
}

export function normalizeWhitespace(value) {
  return stripControl(value).replace(/\s+/g, " ").trim();
}

export function validateEmail(value) {
  const email = stripControl(value).trim();
  if (!email) return "required";
  if (email.length > POLICY_BOUNDS.MAX_EMAIL_LENGTH) return "too_long";
  if (!EMAIL_RE.test(email)) return "invalid_email";
  return null;
}

export function normalizeEmail(value) {
  return stripControl(value).trim().toLowerCase();
}

export function validatePassword(value, { minLength = POLICY_BOUNDS.MIN_PASSWORD_LENGTH } = {}) {
  const password = String(value ?? "");
  if (!password) return "required";
  if (password.length < minLength) return "password_too_short";
  if (password.length > POLICY_BOUNDS.MAX_PASSWORD_LENGTH) return "too_long";
  return null;
}

/** Advisory only (contract §11): never blocks submit on its own. */
export function passwordStrength(value) {
  const password = String(value ?? "");
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  return score <= 1 ? "weak" : score <= 3 ? "fair" : "strong";
}

export function validateDisplayName(value) {
  const name = normalizeWhitespace(value);
  if (!name) return "required";
  if ([...name].length > POLICY_BOUNDS.MAX_DISPLAY_NAME_LENGTH) return "too_long";
  return null;
}

export function validateDailyMinutes(value, allowed = []) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes)) return "required";
  if (minutes < POLICY_BOUNDS.MIN_DAILY_MINUTES || minutes > POLICY_BOUNDS.MAX_DAILY_MINUTES) return "out_of_range";
  if (allowed.length && !allowed.includes(minutes)) return "not_allowed";
  return null;
}

export function validateFreeText(value, { max = POLICY_BOUNDS.MAX_CONVERSATION_CHARS, min = 1 } = {}) {
  const text = stripControl(value).trim();
  if (text.length < min) return "required";
  if ([...text].length > max) return "too_long";
  return null;
}

export function validatePhone(value, { required = false } = {}) {
  const phone = stripControl(value).trim();
  if (!phone) return required ? "required" : null;
  if (!PHONE_RE.test(phone)) return "invalid_phone";
  return null;
}

export function validateLocale(value, supported = SUPPORTED_LOCALES.map((l) => l.code)) {
  if (!value || !BCP47_RE.test(value)) return "invalid_locale";
  if (!supported.includes(value)) return "unsupported_locale";
  return null;
}

export function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidIdempotencyKey(value) {
  return typeof value === "string" && IDEMPOTENCY_RE.test(value);
}

export function isValidTimezone(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function byteLength(value) {
  return new TextEncoder().encode(String(value ?? "")).length;
}

export function uuid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  // RFC 4122 v4 fallback
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
