// In-browser implementation of the /api/v1 contract, exposed as a `fetch` function so the
// real API client (headers, status mapping, refresh, idempotency) runs unchanged against it.
// Used only when VITE_API_BASE_URL is empty. Never deployed as a backend.
import { errorResponse, fail, HttpError, idempotencyLookup, idempotencyStore, success } from "./core.js";
import { getDb, persist } from "./db.js";
import { authRoutes } from "./handlers/auth.js";
import { learnerRoutes } from "./handlers/learner.js";
import { activityRoutes } from "./handlers/activities.js";
import { operationsRoutes } from "./handlers/operations.js";
import { peopleRoutes } from "./handlers/people.js";
import { currentActor } from "./core.js";

const REQUIRES_IDEMPOTENCY = new Set(["POST /assessments/:id/submit", "POST /activities/code/:id/submit", "DELETE /me"]);
const NO_REPLAY = /^(POST|DELETE) \/auth\//;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

const table = Object.entries({ ...authRoutes, ...learnerRoutes, ...activityRoutes, ...operationsRoutes, ...peopleRoutes }).map(([signature, handler]) => {
  const [method, pattern] = signature.split(" ");
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, (match) => { keys.push(match.slice(1)); return "([^/]+)"; })}$`);
  return { method, pattern, signature, regex, keys, handler };
});

export const ROUTE_SIGNATURES = table.map((route) => route.signature);

function match(method, path) {
  let pathMatched = false;
  for (const route of table) {
    const result = route.regex.exec(path);
    if (!result) continue;
    pathMatched = true;
    if (route.method !== method) continue;
    return { route, params: Object.fromEntries(route.keys.map((key, index) => [key, decodeURIComponent(result[index + 1])])) };
  }
  return { route: null, pathMatched };
}

let latency = [60, 220];
export function setMockLatency(min, max = min) { latency = [min, max]; }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function mockFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url, "http://mock.local");
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers ?? {});
  const clientRequestId = headers.get("X-Request-Id");
  const requestId = clientRequestId && REQUEST_ID_RE.test(clientRequestId) ? clientRequestId : `srv-${Math.random().toString(36).slice(2, 12)}`;
  const path = url.pathname.replace(/^.*?\/api\/v1/, "").replace(/\/+$/, "") || "/";

  if (latency[1] > 0) await sleep(latency[0] + Math.random() * (latency[1] - latency[0]));
  if (init.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");

  try {
    const { route, params, pathMatched } = match(method, path);
    if (!route) throw pathMatched ? fail(405, "NOT_FOUND") : fail(404, "NOT_FOUND");

    let body = null;
    let rawBody = null;
    if (init.body instanceof ArrayBuffer) rawBody = init.body;
    else if (typeof Blob !== "undefined" && init.body instanceof Blob) rawBody = await init.body.arrayBuffer();
    else if (init.body instanceof Uint8Array) rawBody = init.body.buffer.slice(init.body.byteOffset, init.body.byteOffset + init.body.byteLength);
    else if (typeof init.body === "string" && init.body.length) {
      if ((headers.get("Content-Type") ?? "").includes("application/json")) {
        try { body = JSON.parse(init.body); } catch { throw fail(400, "VALIDATION_ERROR", { fieldErrors: { body: "invalid_json" } }); }
      } else rawBody = init.body;
    }

    let idem = null;
    if (method !== "GET" && !NO_REPLAY.test(`${method} ${path}`)) {
      let actorId = "anon";
      try { actorId = currentActor().user.id; } catch { /* public route */ }
      idem = idempotencyLookup({ actorId, method, route: `${route.signature}|${path}`, key: headers.get("Idempotency-Key"), body: body ?? (rawBody ? `bytes:${rawBody.byteLength}` : null), required: REQUIRES_IDEMPOTENCY.has(route.signature) });
      if (idem?.replay) return success(idem.replay.status, idem.replay.payload, requestId, { ...(idem.replay.meta ?? {}), idempotentReplay: true });
    }

    const result = await route.handler({ method, path, params, query: url.searchParams, headers, body, rawBody, requestId });
    if (idem?.scope && result.status < 500) { idempotencyStore(idem.scope, body ?? (rawBody ? `bytes:${rawBody.byteLength}` : null), result.status, result.data, result.meta); persist(); }
    return success(result.status, result.data ?? null, requestId, result.meta ?? {}, result.headers ?? {});
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error, requestId);
    if (import.meta.env?.DEV) console.error("[mock-api] unexpected", error); // opaque to the client
    return errorResponse(fail(500, "INTERNAL_ERROR"), requestId);
  }
}

export { getDb };
export { resetDb, clock, DEMO_PASSWORD, IDS } from "./db.js";
export { expireAccess, resetCookieJar } from "./core.js";
