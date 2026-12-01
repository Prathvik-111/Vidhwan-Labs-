// API client implementing the client consumption contract (contract §6):
// /api/v1 base, X-Request-Id on every call, Idempotency-Key on writes, cookie credentials,
// one refresh on 401, envelope parsing, and branching on error *codes* only.
import { logger, trackProductEvent } from "./observability.js";
import { uuid } from "../shared/validation.js";

const configuredBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? "").trim();
export const usingMockApi = !configuredBaseUrl;
const DEFAULT_TIMEOUT_MS = 15000;

export class ApiError extends Error {
  constructor({ message, status, code, fieldErrors, details, requestId, retryAfter }) {
    super(message || code || "Request failed");
    this.name = "ApiError";
    this.status = status;
    this.code = code || "INTERNAL_ERROR";
    this.fieldErrors = fieldErrors || {};
    this.details = details || {};
    this.requestId = requestId || null;
    this.retryAfter = retryAfter ?? null;
  }
}

const FALLBACK_CODES = { 400: "VALIDATION_ERROR", 401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT", 422: "VALIDATION_ERROR", 429: "RATE_LIMITED", 503: "INTERNAL_ERROR" };

// ---------------------------------------------------------------- transport
let fetchImplPromise = null;
let overrideFetch = null;
// Endpoints that work without a session (sign-in, invitation lookup, public forms): never short-circuit them.
const PUBLIC_PATH = /^\/?(auth|public|invites)\//;
const loadMock = import.meta.env.VITE_API_BASE_URL ? null : () => import("../mock-server/index.js");
export function setFetchImplementation(fn) { overrideFetch = fn; }

async function getFetch() {
  if (overrideFetch) return overrideFetch;
  if (!usingMockApi) return (...args) => fetch(...args);
  // Gated on the raw compile-time constant so a real-API build drops the mock (and the pack content and
  // answer keys bundled with it) from the output entirely.
  if (!loadMock) throw new Error("The in-browser mock API is not part of this build.");
  fetchImplPromise ??= loadMock().then((module) => module.mockFetch);
  return fetchImplPromise;
}

function buildUrl(path, query) {
  const clean = String(path).replace(/^\/+/, "");
  // VITE_API_BASE_URL may be a full origin, or "/" when the API is served from the same address as the site.
  const apiRoot = /^https?:\/\//i.test(configuredBaseUrl) ? configuredBaseUrl : `${globalThis.location?.origin ?? ""}${configuredBaseUrl}`;
  const base = usingMockApi ? "http://mock.local/api/v1/" : `${apiRoot.replace(/\/+$/, "").replace(/\/api\/v1$/, "")}/api/v1/`;
  const url = new URL(clean, base);
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  return url.toString();
}

// ---------------------------------------------------------------- tenant/pack context + cache
const context = { tenantId: null, packId: null };
const inflight = new Set();
const cache = new Map();
const listeners = new Set();
let onUnauthenticated = () => {};

export function setUnauthenticatedHandler(handler) { onUnauthenticated = handler; }
export function getApiContext() { return { ...context }; }

/** Switching tenant or pack cancels in-flight requests and clears tenant-scoped cache (contract §3). */
export function setApiContext(next) {
  const changed = next.tenantId !== context.tenantId || next.packId !== context.packId;
  if (!changed) return;
  for (const controller of inflight) if (controller.tenantScoped) { controller.abort(); inflight.delete(controller); }
  cache.clear();
  context.tenantId = next.tenantId ?? null;
  context.packId = next.packId ?? null;
  for (const listener of listeners) listener();
}

export function clearApiState() {
  for (const controller of inflight) controller.abort();
  inflight.clear();
  cache.clear();
  context.tenantId = null;
  context.packId = null;
  for (const listener of listeners) listener();
}

export function subscribeContext(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export const cacheKey = (key) => `${context.tenantId ?? "-"}|${context.packId ?? "-"}|${key}`;
export function readCache(key) { return cache.get(cacheKey(key)); }
export function writeCache(key, value) { cache.set(cacheKey(key), value); }
export function invalidate(prefix) {
  const scoped = cacheKey(prefix);
  for (const key of [...cache.keys()]) if (key.startsWith(scoped)) cache.delete(key);
}

// ---------------------------------------------------------------- access token (memory only)
// The API authenticates with a short-lived Bearer token returned in the body of login / OTP / refresh.
// It is kept in memory only (never storage, so injected scripts cannot lift it from there); after a
// reload the first 401 triggers a refresh through the httpOnly refresh cookie, which issues a new one.
let accessToken = null;
export function setAccessToken(token) { accessToken = typeof token === "string" && token ? token : null; }
export function clearAccessToken() { accessToken = null; }
function rememberToken(data) { if (typeof data?.accessToken === "string") setAccessToken(data.accessToken); }

// ---------------------------------------------------------------- refresh (single flight)
let refreshing = null;
async function refreshOnce() {
  refreshing ??= (async () => {
    const doFetch = await getFetch();
    const response = await doFetch(buildUrl("auth/refresh"), { method: "POST", credentials: "include", headers: { Accept: "application/json", "X-Request-Id": `web-${uuid()}`, "Idempotency-Key": `refresh-${uuid()}` } });
    if (!response.ok) { clearAccessToken(); return false; }
    try { rememberToken((await response.json())?.data); } catch { /* body is optional for cookie-only backends */ }
    return true;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// ---------------------------------------------------------------- request
/**
 * @param {string} path relative to /api/v1
 * @param {object} [options]
 * @param {"GET"|"POST"|"PUT"|"PATCH"|"DELETE"} [options.method]
 * @param {any} [options.body] JSON body, or ArrayBuffer/Blob for uploads
 * @param {object} [options.query]
 * @param {string} [options.idempotencyKey] pass the SAME key when retrying the same write
 * @param {boolean} [options.tenant=true] send X-Tenant-Id
 * @param {boolean} [options.notifyUnauthenticated=true] call the global sign-out handler after a failed refresh
 * @param {AbortSignal} [options.signal]
 */
export async function apiRequest(path, options = {}) {
  const { method = "GET", body, query, idempotencyKey, tenant = true, signal, timeoutMs = DEFAULT_TIMEOUT_MS, notifyUnauthenticated = true, _retried = false } = options;
  const upper = method.toUpperCase();
  const requestId = `web-${uuid()}`;
  // After a reload the access token (memory only) is gone: get a new one from the refresh cookie first,
  // instead of letting every first request fail with 401. Single flight, so parallel queries share it.
  let preRefreshed = false;
  if (!usingMockApi && !accessToken && !_retried && !PUBLIC_PATH.test(String(path))) {
    const renewed = await refreshOnce().catch(() => false);
    preRefreshed = true;
    if (!renewed && !accessToken) {
      // No session at all (signed out, or the refresh cookie expired): answer locally instead of sending a
      // request that can only fail with 401.
      if (notifyUnauthenticated) onUnauthenticated();
      throw new ApiError({ status: 401, code: "UNAUTHENTICATED", requestId });
    }
  }
  const headers = new Headers({ Accept: "application/json", "X-Request-Id": requestId });
  if (tenant && context.tenantId) headers.set("X-Tenant-Id", context.tenantId);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  if (upper !== "GET") headers.set("Idempotency-Key", idempotencyKey ?? uuid());
  const isBinary = body instanceof ArrayBuffer || (typeof Blob !== "undefined" && body instanceof Blob);
  if (body !== undefined && !isBinary) headers.set("Content-Type", "application/json");

  const controller = new AbortController();
  controller.tenantScoped = Boolean(tenant && context.tenantId);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), timeoutMs);
  inflight.add(controller);

  let response;
  try {
    const doFetch = await getFetch();
    response = await doFetch(buildUrl(path, query), { method: upper, headers, credentials: "include", body: body === undefined ? undefined : isBinary ? body : JSON.stringify(body), signal: controller.signal });
  } catch (error) {
    const aborted = controller.signal.aborted && !(controller.signal.reason instanceof DOMException && controller.signal.reason.name === "TimeoutError");
    const code = aborted ? "ABORTED" : "NETWORK_ERROR";
    if (!aborted) { logger.warn("api_network_error", { route: path, requestId }); trackProductEvent("api_error_code", { code }); }
    throw new ApiError({ status: 0, code, requestId, message: error?.message });
  } finally {
    clearTimeout(timer);
    inflight.delete(controller);
    signal?.removeEventListener("abort", onAbort);
  }

  if (response.status === 204) return { data: null, meta: { requestId: response.headers.get("X-Request-Id") ?? requestId }, status: 204 };

  let payload = null;
  const text = await response.text();
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }

  if (response.status === 401 && !_retried && !String(path).startsWith("auth/")) {
    const ok = !preRefreshed && await refreshOnce().catch(() => false);
    if (ok) return apiRequest(path, { ...options, _retried: true });
    if (notifyUnauthenticated) onUnauthenticated();
    throw new ApiError({ status: 401, code: "UNAUTHENTICATED", requestId: payload?.meta?.requestId ?? requestId });
  }

  if (!response.ok || payload?.error) {
    const error = payload?.error ?? {};
    const retryHeader = response.headers.get("Retry-After");
    const apiError = new ApiError({
      status: response.status,
      code: error.code ?? FALLBACK_CODES[response.status] ?? (response.status >= 500 ? "INTERNAL_ERROR" : "VALIDATION_ERROR"),
      message: error.message,
      fieldErrors: error.fieldErrors,
      details: error.details,
      requestId: payload?.meta?.requestId ?? requestId,
      retryAfter: retryHeader ? Number(retryHeader) : error.details?.retryAfterSeconds ?? null,
    });
    if (response.status === 401 && _retried && notifyUnauthenticated) onUnauthenticated();
    logger.warn("api_error", { route: path, status: response.status, code: apiError.code, requestId: apiError.requestId });
    trackProductEvent("api_error_code", { code: apiError.code });
    throw apiError;
  }

  if (String(path).startsWith("auth/")) rememberToken(payload?.data);
  return { data: payload?.data ?? null, meta: payload?.meta ?? { requestId }, status: response.status };
}

export const api = {
  get: (path, options) => apiRequest(path, { ...options, method: "GET" }),
  post: (path, body, options) => apiRequest(path, { ...options, method: "POST", body }),
  put: (path, body, options) => apiRequest(path, { ...options, method: "PUT", body }),
  patch: (path, body, options) => apiRequest(path, { ...options, method: "PATCH", body }),
  del: (path, body, options) => apiRequest(path, { ...options, method: "DELETE", body }),
};
