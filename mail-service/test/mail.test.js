import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { createMailServer } from "../src/server.js";
import { sign } from "../src/signature.js";
import { render, TEMPLATE_NAMES } from "../src/templates.js";

const SECRET = "x".repeat(40);
const ENV = { MAIL_SERVICE_SECRET: SECRET, SMTP_HOST: "smtp.test", MAIL_FROM: "Vidhwan <no-reply@vidhwan.test>", MAIL_LINK_ORIGINS: "https://app.vidhwan.test" };
const CTX = { brandName: "Vidhwan Labs", linkOrigins: ["https://app.vidhwan.test"] };

describe("config", () => {
  test("accepts a complete configuration and derives TLS mode from the port", () => {
    assert.equal(loadConfig(ENV).smtp.secure, false);
    assert.equal(loadConfig({ ...ENV, SMTP_PORT: "465" }).smtp.secure, true);
  });
  test("rejects a short or placeholder secret, and missing SMTP settings", () => {
    assert.throws(() => loadConfig({ ...ENV, MAIL_SERVICE_SECRET: "short" }), /MAIL_SERVICE_SECRET/);
    assert.throws(() => loadConfig({ ...ENV, MAIL_SERVICE_SECRET: `replace-with-${"a".repeat(40)}` }), /MAIL_SERVICE_SECRET/);
    assert.throws(() => loadConfig({ ...ENV, SMTP_HOST: "" }), /SMTP_HOST/);
    assert.throws(() => loadConfig({ ...ENV, MAIL_FROM: "" }), /MAIL_FROM/);
    assert.throws(() => loadConfig({ ...ENV, MAIL_LINK_ORIGINS: "https://app.vidhwan.test/path" }), /bare origin/);
  });
});

describe("templates", () => {
  const link = "https://app.vidhwan.test/verify-email?token=abc";

  test("every template renders a subject, text and html", () => {
    const samples = {
      verify_email: { link, expiresMinutes: 1440 },
      password_reset: { link, expiresMinutes: 30 },
      invite: { link, organisation: "Demo College", role: "learner", expiresDays: 7 },
      login_otp: { code: "042913", expiresMinutes: 10 },
      login_alert: { time: "2026-11-30T10:00:00Z", device: "Chrome on Windows", method: "password", resetLink: "https://app.vidhwan.test/forgot-password" },
      corporate_enquiry: { name: "A Person", email: "person@example.com", phone: "", organisation: "Example College", enquiryType: "partnership", message: "We would like to discuss a student workshop." },
    };
    assert.deepEqual([...TEMPLATE_NAMES].sort(), Object.keys(samples).sort());
    for (const [name, data] of Object.entries(samples)) {
      const out = render(name, data, CTX);
      assert.ok(out.subject && out.text && out.html.startsWith("<!doctype html>"), name);
    }
  });

  test("durations read naturally", () => {
    assert.match(render("verify_email", { link, expiresMinutes: 1440 }, CTX).text, /expires in 24 hours/);
    assert.match(render("password_reset", { link, expiresMinutes: 30 }, CTX).text, /expires in 30 minutes/);
    assert.match(render("password_reset", { link, expiresMinutes: 60 }, CTX).text, /expires in 1 hour /);
  });

  test("the OTP is in the body but never in the subject (lock-screen previews)", () => {
    const out = render("login_otp", { code: "123456", expiresMinutes: 10 }, CTX);
    assert.ok(!out.subject.includes("123456"));
    assert.ok(out.text.includes("123456") && out.html.includes("123456"));
  });

  test("links must be https on an allowed origin", () => {
    for (const bad of ["javascript:alert(1)", "http://app.vidhwan.test/x", "https://evil.test/x", "not a url"]) {
      assert.throws(() => render("password_reset", { link: bad, expiresMinutes: 30 }, CTX), /link/, bad);
    }
    // plain-http localhost is allowed for local development when no allowlist is set
    assert.ok(render("password_reset", { link: "http://localhost:5173/reset-password?token=a", expiresMinutes: 30 }, { ...CTX, linkOrigins: [] }));
  });

  test("user-influenced text is escaped and flattened to one line", () => {
    const out = render("login_alert", {
      time: "2026-11-30T10:00:00Z", device: "<img src=x onerror=alert(1)>\r\nBcc: victim@x.test", method: "password",
      resetLink: "https://app.vidhwan.test/forgot-password",
    }, CTX);
    assert.ok(!out.html.includes("<img src=x"));
    assert.ok(out.html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(!out.text.includes("\r\nBcc:"));
  });

  test("corporate enquiry content is escaped before it reaches the admin inbox", () => {
    const out = render("corporate_enquiry", {
      name: "<img src=x>", email: "person@example.com", phone: "", organisation: "Example College",
      enquiryType: "partnership", message: "<script>alert(1)</script>",
    }, CTX);
    assert.ok(!out.html.includes("<img src=x>"));
    assert.ok(out.html.includes("&lt;img src=x&gt;"));
    assert.ok(!out.html.includes("<script>"));
  });

  test("bad input is rejected with the offending field", () => {
    assert.throws(() => render("login_otp", { code: "12345", expiresMinutes: 10 }, CTX), (e) => e.field === "code");
    assert.throws(() => render("verify_email", { link, expiresMinutes: 0 }, CTX), (e) => e.field === "expiresMinutes");
    assert.throws(() => render("nope", {}, CTX), (e) => e.field === "template");
    assert.throws(() => render("__proto__", {}, CTX), (e) => e.field === "template");
  });
});

describe("HTTP server", () => {
  const sent = [];
  const logs = [];
  let failNext = false;
  const transport = {
    async sendMail(message) {
      if (failNext) { failNext = false; throw Object.assign(new Error("535 auth failed"), { responseCode: 535 }); }
      sent.push(message);
      return { messageId: `<m${sent.length}@test>` };
    },
  };
  let server;
  let base;

  before(async () => {
    server = createMailServer({ config: loadConfig(ENV), transport, log: (entry) => logs.push(entry) });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (body, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000), raw } = {}) => {
    const payload = raw ?? JSON.stringify(body);
    return fetch(`${base}/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mail-timestamp": String(timestamp), "x-mail-signature": sign(secret, timestamp, payload) },
      body: payload,
    });
  };
  const otp = { template: "login_otp", to: "asha@example.com", data: { code: "654321", expiresMinutes: 10 } };

  test("health check needs no auth", async () => {
    const r = await fetch(`${base}/healthz`);
    assert.equal(r.status, 200);
  });

  test("a correctly signed request is delivered", async () => {
    const r = await post(otp);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, "sent");
    const last = sent.at(-1);
    assert.equal(last.to, "asha@example.com");
    assert.equal(last.from, "Vidhwan <no-reply@vidhwan.test>");
    assert.ok(last.text.includes("654321"));
  });

  test("wrong secret, stale timestamp, missing headers and tampered body are all rejected", async () => {
    const before = sent.length;
    assert.equal((await post(otp, { secret: "y".repeat(40) })).status, 401);
    assert.equal((await post(otp, { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
    assert.equal((await fetch(`${base}/v1/send`, { method: "POST", body: JSON.stringify(otp) })).status, 401);
    const ts = Math.floor(Date.now() / 1000);
    const tampered = await fetch(`${base}/v1/send`, {
      method: "POST",
      headers: { "x-mail-timestamp": String(ts), "x-mail-signature": sign(SECRET, ts, JSON.stringify(otp)) },
      body: JSON.stringify({ ...otp, to: "attacker@example.com" }),
    });
    assert.equal(tampered.status, 401);
    assert.equal(sent.length, before);
  });

  test("invalid recipients are rejected (header injection, multiple recipients)", async () => {
    for (const to of ["a@b.test\r\nBcc: c@d.test", "a@b.test, c@d.test", "no-at-sign", "<a@b.test>"]) {
      const r = await post({ ...otp, to });
      assert.equal(r.status, 422, to);
      assert.equal((await r.json()).field, "to");
    }
  });

  test("template validation errors come back as 422 with the field", async () => {
    const r = await post({ ...otp, data: { code: "abc", expiresMinutes: 10 } });
    assert.equal(r.status, 422);
    assert.equal((await r.json()).field, "code");
  });

  test("oversized and malformed bodies are rejected", async () => {
    assert.equal((await post(null, { raw: "{" })).status, 400);
    assert.equal((await post(null, { raw: JSON.stringify({ pad: "x".repeat(20_000) }) })).status, 413);
  });

  test("SMTP failure returns 502 and the log holds no address or code", async () => {
    failNext = true;
    const r = await post(otp);
    assert.equal(r.status, 502);
    const entry = logs.find((e) => e.event === "smtp_failed");
    assert.equal(entry.code, 535);
    assert.ok(!JSON.stringify(logs).includes("asha@example.com"));
    assert.ok(!JSON.stringify(logs).includes("654321"));
  });

  test("unknown routes and methods", async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/v1/send`)).status, 405);
  });
});

test("invite email escapes the organisation name and validates its fields", () => {
  const link = "https://app.vidhwan.test/invite/abc";
  const out = render("invite", { link, organisation: "<b>Evil</b> College", role: "coach", expiresDays: 7 }, CTX);
  assert.ok(!out.html.includes("<b>Evil</b>") && out.html.includes("&lt;b&gt;Evil&lt;/b&gt;"));
  assert.match(out.text, /as a coach/);
  assert.match(out.text, /expires in 7 days/);
  assert.throws(() => render("invite", { link, organisation: "X", role: "owner", expiresDays: 7 }, CTX), /role/);
  assert.throws(() => render("invite", { link, organisation: "X\nBcc: a@b.c", role: "learner", expiresDays: 7 }, CTX), /organisation/);
  assert.throws(() => render("invite", { link, organisation: "X", role: "learner", expiresDays: 99 }, CTX), /expiresDays/);
});
