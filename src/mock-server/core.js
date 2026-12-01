// Transport-level behaviour of the mock API: envelopes, error codes, auth, tenant context,
// idempotency and audit. Matches the canonical interface registry (contract §A-E).
import { clock, getDb, persist } from "./db.js";
import { isValidIdempotencyKey, uuid } from "../shared/validation.js";

export class HttpError extends Error {
  constructor(status, code, message, { fieldErrors, details, headers } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.details = details;
    this.headers = headers;
  }
}

export const SAFE_MESSAGES = {
  VALIDATION_ERROR: "Some fields need attention.",
  UNAUTHENTICATED: "Please sign in to continue.",
  FORBIDDEN: "You do not have access to this.",
  NOT_FOUND: "We could not find that.",
  CONFLICT: "This changed since you loaded it.",
  IDEMPOTENCY_KEY_REUSED: "This request was already used with different details.",
  STALE_WRITE: "A newer answer has already been saved.",
  INVALID_STATE_TRANSITION: "That action is not available right now.",
  PACK_VERSION_CONFLICT: "This learning pack was updated. Please reload.",
  PLAN_CONFIGURATION_INVALID: "That daily time is not available for this pack.",
  CONSENT_REQUIRED: "Consent is needed before continuing.",
  PACK_DISABLED: "This learning pack is not available right now.",
  RATE_LIMITED: "Please wait before trying again.",
  QUOTA_EXCEEDED: "This feature is unavailable for now.",
  ASSESSMENT_CLOSED: "This assessment is closed.",
  AI_UNAVAILABLE: "The AI coach is unavailable right now.",
  SANDBOX_UNAVAILABLE: "Code running is unavailable right now.",
  UNSUPPORTED_MEDIA: "This file type is not supported.",
  INVALID_CURSOR: "This list position is no longer valid.",
  INVALID_INVITE: "This invitation cannot be used.",
  INVALID_CREDENTIALS: "Email or password is incorrect.",
  ACCOUNT_SUSPENDED: "This account cannot sign in right now.",
  INTERNAL_ERROR: "Something went wrong on our side.",
};

export const fail = (status, code, options) => new HttpError(status, code, SAFE_MESSAGES[code] ?? "Request failed.", options);
export const notFound = () => fail(404, "NOT_FOUND");
export const forbidden = () => fail(403, "FORBIDDEN");
export const validation = (fieldErrors, details) => fail(422, "VALIDATION_ERROR", { fieldErrors, details });

export function json(status, body, headers = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

export function success(status, data, requestId, meta = {}, headers = {}) {
  if (status === 204) return new Response(null, { status: 204, headers });
  return json(status, { data, meta: { requestId, ...meta } }, headers);
}

export function errorResponse(error, requestId) {
  const body = { error: { code: error.code, message: error.message }, meta: { requestId } };
  if (error.fieldErrors && Object.keys(error.fieldErrors).length) body.error.fieldErrors = error.fieldErrors;
  if (error.details) body.error.details = error.details;
  return json(error.status, body, error.headers ?? {});
}

// ---- session ("httpOnly cookie" simulation; the client never sees or stores the id) ----
const SESSION_KEY = "vidhwan-mock-session"; // mock-only stand-in for a browser-managed cookie
const ACCESS_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
let cookieJar = null;

function readCookie() {
  if (cookieJar !== null) return cookieJar;
  try { cookieJar = sessionStorage.getItem(SESSION_KEY) || ""; } catch { cookieJar = ""; }
  return cookieJar;
}
function writeCookie(value) {
  cookieJar = value || "";
  try { if (value) sessionStorage.setItem(SESSION_KEY, value); else sessionStorage.removeItem(SESSION_KEY); } catch { /* private mode */ }
}
export function resetCookieJar() { cookieJar = ""; try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } }

export function startSession(userId) {
  const db = getDb();
  const previous = readCookie();
  if (previous) delete db.sessions[previous]; // session fixation protection: always rotate
  const sid = `s_${uuid()}`;
  const now = clock.now().getTime();
  db.sessions[sid] = { userId, createdAt: now, accessExpiresAt: now + ACCESS_TTL_MS, expiresAt: now + SESSION_TTL_MS };
  writeCookie(sid);
  persist({ immediate: true });
}

export function endSession() {
  const db = getDb();
  const sid = readCookie();
  if (sid) delete db.sessions[sid];
  writeCookie("");
  persist({ immediate: true });
}

export function revokeAllSessions(userId) {
  const db = getDb();
  for (const [sid, session] of Object.entries(db.sessions)) if (session.userId === userId) delete db.sessions[sid];
  writeCookie("");
  persist({ immediate: true });
}

export function refreshSession() {
  const db = getDb();
  const sid = readCookie();
  const session = sid && db.sessions[sid];
  const now = clock.now().getTime();
  if (!session || session.expiresAt < now) throw fail(401, "UNAUTHENTICATED");
  delete db.sessions[sid];
  const next = `s_${uuid()}`;
  db.sessions[next] = { ...session, accessExpiresAt: now + ACCESS_TTL_MS };
  writeCookie(next);
  persist({ immediate: true });
}

/** Test hook: force the access window to lapse so the client's single refresh path runs. */
export function expireAccess() {
  const db = getDb();
  const sid = readCookie();
  if (sid && db.sessions[sid]) db.sessions[sid].accessExpiresAt = 0;
}

export function currentActor() {
  const db = getDb();
  const sid = readCookie();
  const session = sid && db.sessions[sid];
  const now = clock.now().getTime();
  if (!session || session.expiresAt < now) throw fail(401, "UNAUTHENTICATED");
  if (session.accessExpiresAt < now) throw fail(401, "UNAUTHENTICATED", { details: { reason: "access_expired" } });
  const user = db.users.find((item) => item.id === session.userId);
  if (!user || user.status !== "active") throw fail(401, "UNAUTHENTICATED");
  const memberships = db.memberships.filter((item) => item.userId === user.id);
  return { user, memberships, isPlatformAdmin: memberships.some((item) => item.role === "platform_admin") };
}

/** Resolve the effective tenant from the explicit header; body tenant ids are ignored. */
export function resolveTenant(actor, headers) {
  const db = getDb();
  const tenantId = headers.get("X-Tenant-Id");
  if (!tenantId) throw validation({ "X-Tenant-Id": "required" });
  const tenant = db.tenants.find((item) => item.id === tenantId);
  const membership = actor.memberships.find((item) => item.tenantId === tenantId);
  if (!tenant || (!membership && !actor.isPlatformAdmin)) throw notFound();
  const role = membership?.role ?? "platform_admin";
  if (tenant.status === "suspended" && role !== "platform_admin") throw fail(403, "FORBIDDEN", { details: { reason: "tenant_suspended" } });
  return { tenant, role };
}

export function audit({ actor, tenantId, action, target, outcome = "ok" }) {
  const db = getDb();
  db.audit.push({ id: uuid(), at: clock.iso(), actorId: actor?.user?.id ?? null, actorRole: actor ? (actor.isPlatformAdmin ? "platform_admin" : actor.memberships.find((m) => m.tenantId === tenantId)?.role ?? null) : null, tenantId: tenantId ?? null, action, target, outcome });
}

// ---- idempotency (same actor + route + key + body => original response; different body => 409) ----
function fingerprint(body) {
  return JSON.stringify(body ?? null);
}

export function idempotencyLookup({ actorId, method, route, key, body, required }) {
  if (!key) {
    if (required) throw validation({ "Idempotency-Key": "required" });
    return null;
  }
  if (!isValidIdempotencyKey(key)) throw validation({ "Idempotency-Key": "invalid" });
  const db = getDb();
  const scope = `${actorId ?? "anon"}|${method}|${route}|${key}`;
  const stored = db.idempotency[scope];
  if (!stored) return { scope };
  if (stored.fingerprint !== fingerprint(body)) throw fail(409, "IDEMPOTENCY_KEY_REUSED");
  return { scope, replay: stored };
}

export function idempotencyStore(scope, body, status, payload, meta) {
  if (!scope) return;
  const db = getDb();
  db.idempotency[scope] = { fingerprint: fingerprint(body), status, payload, meta, at: clock.iso() };
}

export function pseudonym(userId) {
  let hash = 0;
  for (const ch of `pseudo:${userId}`) hash = (Math.imul(31, hash) + ch.charCodeAt(0)) | 0;
  return `lp_${(hash >>> 0).toString(36)}`;
}

export function findOwned(collection, id, { userId, tenantId }) {
  const item = collection.find((entry) => entry.id === id);
  if (!item || item.userId !== userId || item.tenantId !== tenantId) throw notFound();
  return item;
}

export function secondsUntilLocalMidnight(timezone) {
  const now = clock.now();
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return 86400 - (get("hour") * 3600 + get("minute") * 60 + get("second"));
}
