// Generates docs/openapi.yaml from the implemented route table so the frontend, mock API and
// backend share one contract artifact (contract: "Integration release gate").
// Usage: node scripts/generate-openapi.mjs
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const dir = new URL("../src/mock-server/handlers/", import.meta.url);
const routes = readdirSync(dir).filter((name) => name.endsWith(".js")).flatMap((name) => {
  const source = readFileSync(new URL(name, dir), "utf8");
  return [...source.matchAll(/"(GET|POST|PUT|PATCH|DELETE) (\/[^"]+)":/g)].map(([, method, path]) => ({ method, path, file: name }));
}).filter((route) => !route.path.startsWith("/dev/"));

const IDEMPOTENT_REQUIRED = new Set(["POST /assessments/:id/submit", "POST /activities/code/:id/submit", "DELETE /me"]);
const PUBLIC = new Set(["POST /auth/signup", "POST /auth/login", "POST /auth/forgot", "POST /auth/reset", "POST /auth/refresh", "POST /auth/verify-email", "POST /auth/verify-email/resend", "POST /auth/otp/request", "POST /auth/otp/verify", "GET /invites/:token", "POST /public/enquiries"]);
const NO_TENANT = /^\/(auth|me|invites|public)(\/|$)/;

const REQUEST_BODIES = {
  "POST /auth/signup": { email: "string", password: "string", inviteToken: "string|null" },
  "POST /auth/login": { email: "string", password: "string" },
  "POST /auth/verify-email": { token: "string" },
  "POST /auth/verify-email/resend": { email: "string" },
  "POST /auth/otp/request": { email: "string" },
  "POST /auth/otp/verify": { email: "string", code: "string" },
  "POST /auth/forgot": { email: "string" },
  "POST /auth/reset": { token: "string", password: "string" },
  "PATCH /me": { displayName: "string?", preferredLanguage: "string?", ageBand: "string?", timezone: "string?", textSize: "string?" },
  "DELETE /me": { confirmation: "string" },
  "POST /learners/:learnerId/packs/:packId/activate": { goal: "string", dailyMinutes: "integer", fields: "object", consentVersion: "string", packVersion: "string?" },
  "POST /consents": { packId: "string", type: "string", version: "string", granted: "boolean", guardian: "object?" },
  "POST /assessments": { packId: "string", templateId: "string", clientTimezone: "string" },
  "POST /tenants/:tenantId/invites": { role: "string", email: "string?", cohortId: "string?", expiresInDays: "integer?" },
  "POST /tenants/:tenantId/cohorts": { name: "string", enabledPacks: "array?" },
  "POST /cohorts/:id/members": { userId: "string", role: "string" },
  "PATCH /assessments/:id/answers/:itemId": { answer: "string", clientSequence: "integer" },
  "POST /plans/generate": { packId: "string", date: "string|null" },
  "PATCH /plan-items/:id": { status: "string", expectedVersion: "integer", note: "string|null" },
  "POST /activities/:type/start": { packId: "string", planItemId: "string?", nodeCode: "string?", scenarioId: "string?" },
  "POST /activities/code/:id/run": { source: "string", language: "string" },
  "POST /activities/code/:id/submit": { source: "string", language: "string" },
  "POST /activities/conversation/:id/turn": { text: "string", clientTurnId: "string", preferredLanguage: "string|null" },
  "POST /files/upload-init": { packId: "string", fileName: "string", mime: "string", sizeBytes: "integer", checksum: "string|null" },
  "POST /public/enquiries": { name: "string", email: "string", phone: "string|null", organisation: "string|null", enquiryType: "string", message: "string", privacyAccepted: "boolean", website: "string" },
};

const toOpenApiPath = (path) => path.replace(/:([A-Za-z]+)/g, "{$1}");
const schemaFor = (shape) => {
  const properties = {};
  const required = [];
  for (const [key, type] of Object.entries(shape)) {
    const optional = type.endsWith("?");
    const base = type.replace("?", "");
    const [main, nullable] = base.split("|");
    properties[key] = { type: main, ...(nullable === "null" ? { nullable: true } : {}) };
    if (!optional) required.push(key);
  }
  return { type: "object", properties, ...(required.length ? { required } : {}) };
};

const lines = [];
const push = (indent, text) => lines.push(`${"  ".repeat(indent)}${text}`);
push(0, "openapi: 3.0.3");
push(0, "info:");
push(1, "title: Vidhwan coaching API (client contract)");
push(1, "version: 1.0.0");
push(1, "description: Generated from src/mock-server/handlers by scripts/generate-openapi.mjs. Envelope {data, meta:{requestId}}; errors {error:{code,message,fieldErrors?,details?}, meta:{requestId}}.");
push(0, "servers:");
push(1, "- url: /api/v1");
push(0, "components:");
push(1, "securitySchemes:");
push(2, "session: { type: apiKey, in: cookie, name: session }");
push(1, "parameters:");
push(2, "TenantId: { name: X-Tenant-Id, in: header, required: true, schema: { type: string, format: uuid } }");
push(2, "RequestId: { name: X-Request-Id, in: header, required: false, schema: { type: string } }");
push(2, "IdempotencyKey: { name: Idempotency-Key, in: header, required: true, schema: { type: string, minLength: 8, maxLength: 128 } }");
push(1, "schemas:");
push(2, "Success: { type: object, required: [data, meta], properties: { data: {}, meta: { type: object, required: [requestId], properties: { requestId: { type: string }, cursor: { type: string, nullable: true }, nextCursor: { type: string, nullable: true }, warnings: { type: array, items: { type: string } } } } } }");
push(2, "Error: { type: object, required: [error, meta], properties: { error: { type: object, required: [code, message], properties: { code: { type: string, enum: [VALIDATION_ERROR, UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, CONFLICT, IDEMPOTENCY_KEY_REUSED, STALE_WRITE, INVALID_STATE_TRANSITION, PACK_VERSION_CONFLICT, PLAN_CONFIGURATION_INVALID, CONSENT_REQUIRED, PACK_DISABLED, RATE_LIMITED, QUOTA_EXCEEDED, ASSESSMENT_CLOSED, AI_UNAVAILABLE, SANDBOX_UNAVAILABLE, UNSUPPORTED_MEDIA, INVALID_CURSOR, INVALID_INVITE, INVALID_CREDENTIALS, ACCOUNT_SUSPENDED, INTERNAL_ERROR] }, message: { type: string }, fieldErrors: { type: object, additionalProperties: { type: string } }, details: { type: object } } }, meta: { type: object, properties: { requestId: { type: string } } } } }");
push(1, "responses:");
push(2, "Error: { description: Error envelope, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }");
push(0, "security: [{ session: [] }]");
push(0, "paths:");

const byPath = new Map();
for (const route of routes) {
  const key = toOpenApiPath(route.path);
  if (!byPath.has(key)) byPath.set(key, []);
  byPath.get(key).push(route);
}
for (const [path, list] of [...byPath.entries()].sort()) {
  push(1, `${path}:`);
  for (const route of list) {
    const signature = `${route.method} ${route.path}`;
    push(2, `${route.method.toLowerCase()}:`);
    push(3, `operationId: ${route.method.toLowerCase()}${route.path.replace(/[/:{}-]+(\w)/g, (_, c) => c.toUpperCase())}`);
    push(3, `tags: [${route.file.replace(".js", "")}]`);
    if (PUBLIC.has(signature)) push(3, "security: []");
    const params = [];
    for (const [, name] of route.path.matchAll(/:([A-Za-z]+)/g)) params.push(`{ name: ${name}, in: path, required: true, schema: { type: string } }`);
    params.push("{ $ref: '#/components/parameters/RequestId' }");
    if (!NO_TENANT.test(route.path)) params.push("{ $ref: '#/components/parameters/TenantId' }");
    if (IDEMPOTENT_REQUIRED.has(signature)) params.push("{ $ref: '#/components/parameters/IdempotencyKey' }");
    push(3, "parameters:");
    for (const param of params) push(4, `- ${param}`);
    const body = REQUEST_BODIES[signature];
    if (body) push(3, `requestBody: { required: true, content: { application/json: { schema: ${JSON.stringify(schemaFor(body))} } } }`);
    push(3, "responses:");
    push(4, `"2XX": { description: Success envelope, content: { application/json: { schema: { $ref: '#/components/schemas/Success' } } } }`);
    push(4, "default: { $ref: '#/components/responses/Error' }");
  }
}

writeFileSync(new URL("../docs/openapi.yaml", import.meta.url), `${lines.join("\n")}\n`);
console.log(`openapi: ${routes.length} operations`);
