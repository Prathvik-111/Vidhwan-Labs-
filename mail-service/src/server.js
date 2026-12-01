// HTTP surface:
//   GET  /healthz   -> 200 {"status":"ok"}          (no auth; for container probes)
//   POST /v1/send   -> 200 {"status":"sent","messageId"}  (signed requests only)
//
// Body: {"template": "<name>", "to": "<email>", "data": {...}}
// The service is internal-only: never publish its port to the internet.
import { createServer } from "node:http";
import { verify } from "./signature.js";
import { render, TemplateError } from "./templates.js";

const MAX_BODY_BYTES = 16 * 1024;
// Deliberately simple: one @, no whitespace, no angle brackets/commas (header injection, multiple recipients).
const EMAIL = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,63}$/;

function reply(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), "cache-control": "no-store" });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    // Past the limit, keep draining (and discarding) so the client receives the 413 instead of a reset socket.
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      else if (size > MAX_BODY_BYTES * 64) req.destroy();   // hard stop for a client that keeps streaming
    });
    req.on("end", () => {
      if (size > MAX_BODY_BYTES) reject(Object.assign(new Error("too large"), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

// Logs never contain the recipient address, codes or links: only the template and outcome.
function defaultLogger(entry) {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
}

export function createMailServer({ config, transport, log = defaultLogger, now = () => Math.floor(Date.now() / 1000) }) {
  const ctx = { brandName: config.brandName, linkOrigins: config.linkOrigins };

  return createServer(async (req, res) => {
    const requestId = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"].slice(0, 64) : undefined;
    try {
      if (req.method === "GET" && req.url === "/healthz") return reply(res, 200, { status: "ok" });
      if (req.url !== "/v1/send") return reply(res, 404, { error: "not_found" });
      if (req.method !== "POST") return reply(res, 405, { error: "method_not_allowed" });

      const raw = await readBody(req);
      if (!verify(config.secret, req.headers, raw, now())) {
        log({ level: "warn", event: "rejected_signature", requestId });
        return reply(res, 401, { error: "unauthorized" });
      }

      let body;
      try { body = JSON.parse(raw); } catch { return reply(res, 400, { error: "invalid_json" }); }
      const { template, to, data } = body ?? {};
      if (typeof to !== "string" || to.length > 254 || !EMAIL.test(to)) return reply(res, 422, { error: "invalid_field", field: "to" });

      let message;
      try {
        message = render(template, data, ctx);
      } catch (error) {
        if (error instanceof TemplateError) return reply(res, 422, { error: "invalid_field", field: error.field, reason: error.reason });
        throw error;
      }

      const started = Date.now();
      try {
        const info = await transport.sendMail({ from: config.from, to, subject: message.subject, text: message.text, html: message.html });
        log({ level: "info", event: "sent", template, requestId, ms: Date.now() - started });
        return reply(res, 200, { status: "sent", messageId: info?.messageId ?? null });
      } catch (error) {
        // SMTP error text can include server banners; log only the class + SMTP response code.
        log({ level: "error", event: "smtp_failed", template, requestId, code: error?.responseCode ?? error?.code ?? "unknown", reason: error?.reason, ms: Date.now() - started });
        return reply(res, 502, { error: "delivery_failed" });
      }
    } catch (error) {
      if (error?.status === 413) return reply(res, 413, { error: "too_large" });
      log({ level: "error", event: "internal_error", requestId, message: error?.message });
      if (!res.headersSent) reply(res, 500, { error: "internal_error" });
    }
  });
}
