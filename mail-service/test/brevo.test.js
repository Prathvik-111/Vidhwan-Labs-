import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrevoTransport, parseFrom } from "../src/brevo.js";
import { loadConfig } from "../src/config.js";

const SECRET = "s".repeat(40);

test("parses the sender in both forms", () => {
  assert.deepEqual(parseFrom("Vidhwan Labs <labs@gmail.com>"), { name: "Vidhwan Labs", email: "labs@gmail.com" });
  assert.deepEqual(parseFrom("\"Vidhwan Labs\" <labs@gmail.com>"), { name: "Vidhwan Labs", email: "labs@gmail.com" });
  assert.deepEqual(parseFrom("labs@gmail.com"), { email: "labs@gmail.com" });
  assert.throws(() => parseFrom("not an address"));
});

test("sends one transactional email with the API key header and no extra recipients", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ messageId: "<m1@brevo>" }), { status: 201 }); };
  const t = createBrevoTransport({ apiKey: "xkeysib-test-key-123456", fetchImpl });
  const info = await t.sendMail({ from: "Vidhwan Labs <labs@gmail.com>", to: "a@b.co", subject: "Hi", text: "plain", html: "<p>html</p>" });
  assert.equal(info.messageId, "<m1@brevo>");
  assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["api-key"], "xkeysib-test-key-123456");
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body, { sender: { name: "Vidhwan Labs", email: "labs@gmail.com" }, to: [{ email: "a@b.co" }], subject: "Hi", textContent: "plain", htmlContent: "<p>html</p>" });
});

test("a rejected key or failed send surfaces the HTTP status like an SMTP code", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ code: "unauthorized", message: "Key not found" }), { status: 401 });
  const t = createBrevoTransport({ apiKey: "xkeysib-bad-key-0000000", fetchImpl });
  await assert.rejects(t.verify(), (error) => error.responseCode === 401 && error.code === "unauthorized" && error.reason === "Key not found");
  await assert.rejects(t.sendMail({ from: "x@y.co", to: "a@b.co", subject: "s", text: "t", html: "h" }), (error) => error.responseCode === 401);
});

test("config: brevo needs a key but no SMTP host; smtp stays the default", () => {
  const base = { MAIL_SERVICE_SECRET: SECRET, MAIL_FROM: "Vidhwan Labs <labs@gmail.com>" };
  const brevo = loadConfig({ ...base, MAIL_TRANSPORT: "brevo", BREVO_API_KEY: "xkeysib-real-looking-key-1234" });
  assert.equal(brevo.transport, "brevo");
  assert.equal(brevo.brevo.apiKey, "xkeysib-real-looking-key-1234");
  assert.equal(loadConfig({ ...base, MAIL_TRANSPORT: "brevo", BREVO_API_KEY: "  xkeysib-real-looking-key-1234\n" }).brevo.apiKey, "xkeysib-real-looking-key-1234");
  assert.throws(() => loadConfig({ ...base, MAIL_TRANSPORT: "brevo" }), /BREVO_API_KEY/);
  assert.throws(() => loadConfig({ ...base, MAIL_TRANSPORT: "carrier-pigeon", BREVO_API_KEY: "x".repeat(30) }), /MAIL_TRANSPORT/);
  assert.throws(() => loadConfig(base), /SMTP_HOST/);
  assert.equal(loadConfig({ ...base, SMTP_HOST: "smtp.gmail.com" }).transport, "smtp");
});
