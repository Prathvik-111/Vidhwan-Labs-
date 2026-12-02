// Real-stack journey: browser -> Vite app -> FastAPI -> Postgres; FastAPI -> mail-service (HMAC) -> SMTP -> sink.
// Every link and code used below is read from an email that was actually delivered over SMTP.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

// Defaults match scripts/real-stack/up.sh; override to test another deployment (e.g. the single Render service).
const APP = (process.env.JOURNEY_APP || "http://localhost:5175").replace(/\/+$/, "");
const API = (process.env.JOURNEY_API || (process.env.JOURNEY_APP ? APP : "http://localhost:8000")).replace(/\/+$/, "");
const INBOX = process.env.JOURNEY_INBOX || path.join(path.dirname(new URL(import.meta.url).pathname), ".run", "inbox");
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SHOTS = process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), ".run", "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const email = `learner.${Date.now()}@vidhwanlabs.test`;
const PW1 = "Correct-Horse-41";
const PW2 = "Battery-Staple-77";
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push(["PASS", name, Date.now() - t]); console.log("PASS", name); }
  catch (e) { await page.screenshot({ path: `${SHOTS}/FAILED-${results.length + 1}.png`, fullPage: true }).catch(() => {}); results.push(["FAIL", name, e.message.split("\n")[0]]); console.log("FAIL", name, e.message.split("\n").slice(0, 3).join(" | ")); throw e; }
};
const mailsFor = (to) => fs.readdirSync(INBOX).sort().map((f) => JSON.parse(fs.readFileSync(path.join(INBOX, f), "utf8"))).filter((m) => m.rcptTos.includes(to));
async function waitMail(to, match, after) {
  for (let i = 0; i < 60; i++) {
    const m = mailsFor(to).filter((x) => x.at * 1000 >= after && match(x));
    if (m.length) return m[m.length - 1];
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no email for ${to} matching ${match}`);
}
const linkIn = (m, pathPart) => { const u = (m.text + m.html).match(new RegExp(`${escapeRe(APP)}${pathPart}[^\\s"'<>]+`)); if (!u) throw new Error(`no ${pathPart} link in "${m.subject}"`); return u[0].replace(/&amp;/g, "&"); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await ctx.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(e.message));
try {
  let t0 = Date.now();
  await step("signup sends a verification email (no session yet)", async () => {
    await page.goto(`${APP}/signup`);
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PW1);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByText(/check your email|confirm/i).first().waitFor();
    await page.screenshot({ path: `${SHOTS}/01-signup-check-email.png` });
  });
  let verifyMail;
  await step("verification email delivered over SMTP with a link to the app", async () => {
    verifyMail = await waitMail(email, (m) => /confirm|verify/i.test(m.subject), t0);
    if (!/Vidhwan Labs/.test(verifyMail.from + verifyMail.html + verifyMail.text)) throw new Error("brand missing in email");
    console.log("   subject:", verifyMail.subject, "| from:", verifyMail.from);
  });
  await step("password login is refused until the email is confirmed", async () => {
    await page.goto(`${APP}/login`);
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PW1);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.getByText(/confirm your email/i).first().waitFor();
  });
  await step("opening the emailed link verifies the address", async () => {
    await page.goto(linkIn(verifyMail, "/verify-email"));
    await page.getByRole("heading", { name: /confirmed|verified/i }).waitFor();
    await page.screenshot({ path: `${SHOTS}/02-email-verified.png` });
  });
  await step("sign in with an emailed 6-digit code (OTP)", async () => {
    t0 = Date.now();
    await page.goto(`${APP}/login/code`);
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: /send code/i }).click();
    const m = await waitMail(email, (x) => /\b\d{6}\b/.test(x.text), t0);
    const code = m.text.match(/\b(\d{6})\b/)[1];
    console.log("   code email:", m.subject);
    await page.screenshot({ path: `${SHOTS}/03-otp-enter.png` });
    await page.getByLabel(/code/i).fill(code);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/\/app/, { timeout: 15000 });
    await page.locator("h1").first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
    await page.screenshot({ path: `${SHOTS}/04-signed-in.png` });
  });
  await step("onboarding: language, pack, about you, goal, consent -> first assessment", async () => {
    const cont = () => page.getByRole("button", { name: /^continue$/i }).click();
    const fillAll = async () => page.evaluate(() => {
      for (const sel of document.querySelectorAll("select")) if (!sel.value) { const o = [...sel.options].find((x) => x.value); if (o) { sel.value = o.value; sel.dispatchEvent(new Event("change", { bubbles: true })); } }
    });
    await page.goto(`${APP}/app`);
    await page.waitForURL(/\/app\/onboarding/, { timeout: 15000 });
    await page.getByRole("button", { name: "English" }).click(); await cont();
    await page.getByRole("button", { name: /Placement Preparation/ }).click(); await cont();
    await page.getByLabel("What should we call you?").fill("Riya Learner");
    await page.getByLabel("Age group").selectOption("18_24"); await fillAll(); await cont();
    await page.getByRole("button", { name: /Get placed/ }).click();
    await page.getByRole("button", { name: /60 min/ }).click();
    await fillAll();
    for (const input of await page.locator("input[type=text]:visible").all()) if (!(await input.inputValue())) await input.fill("Backend developer");
    await page.screenshot({ path: `${SHOTS}/05-onboarding-goal.png`, fullPage: true });
    await cont();
    await page.getByRole("checkbox").first().check();
    await page.screenshot({ path: `${SHOTS}/06-onboarding-consent.png`, fullPage: true });
    await page.getByRole("button", { name: /finish/i }).click();
    await page.waitForURL(/\/app\/(assessment|plan)/, { timeout: 15000 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `${SHOTS}/07-after-onboarding.png`, fullPage: true });
    console.log("   landed on:", page.url());
  });
  await step("the same code cannot be used twice", async () => {
    const m = mailsFor(email).filter((x) => /\b\d{6}\b/.test(x.text)).pop();
    const code = m.text.match(/\b(\d{6})\b/)[1];
    const r = await page.request.post(`${API}/api/v1/auth/otp/verify`, { data: { email, code }, failOnStatusCode: false });
    if (r.status() < 400) throw new Error(`reused code accepted: ${r.status()}`);
    console.log("   reuse ->", r.status(), (await r.json()).error?.code);
  });
  await step("sign out", async () => {
    await page.getByRole("button", { name: /sign out/i }).click();
    await page.waitForURL(/\/login/);
  });
  await step("forgot password emails a reset link; the new password works", async () => {
    t0 = Date.now();
    await page.goto(`${APP}/forgot-password`);
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: /send|reset/i }).click();
    const m = await waitMail(email, (x) => /reset/i.test(x.subject), t0);
    await page.goto(linkIn(m, "/reset-password"));
    await page.getByLabel(/new password/i).first().fill(PW2);
    const confirm = page.getByLabel(/confirm/i);
    if (await confirm.count()) await confirm.fill(PW2);
    await page.getByRole("button", { name: /password|save|reset/i }).last().click();
    await page.getByRole("heading", { name: /updated|changed|reset/i }).waitFor();
    await page.goto(`${APP}/login`);
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PW2);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/\/app/, { timeout: 15000 });
  });
  await step("old password no longer works", async () => {
    const r = await page.request.post(`${API}/api/v1/auth/login`, { data: { email, password: PW1 }, failOnStatusCode: false });
    if (r.status() !== 401) throw new Error(`old password status ${r.status()}`);
  });
  await step("signing in from a new browser sends a new-device alert", async () => {
    t0 = Date.now();
    const other = await browser.newContext();
    const p2 = await other.newPage();
    await p2.goto(`${APP}/login`);
    await p2.getByLabel("Email address").fill(email);
    await p2.getByLabel("Password", { exact: true }).fill(PW2);
    await p2.getByRole("button", { name: /sign in/i }).click();
    await p2.waitForURL(/\/app/, { timeout: 15000 });
    const m = await waitMail(email, (x) => /sign-in|new device|new browser|signed in/i.test(x.subject), t0);
    console.log("   alert:", m.subject);
    await other.close();
  });
  await step("learner home loads (readiness, plan, calendar)", async () => {
    await page.goto(`${APP}/app`);
    await page.locator("h1").first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
    await page.screenshot({ path: `${SHOTS}/05-after-login.png`, fullPage: true });
    const h = await page.locator("h1").first().textContent();
    console.log("   landed on:", page.url(), "|", h);
    if (/couldn't find/i.test(h)) throw new Error("learner home did not load");
  });
  const cont = () => page.getByRole("button", { name: /^continue$/i }).click();
  const pickFirstChoices = async () => {
    for (const set of await page.locator("fieldset.vc-choice-grid").all()) await set.locator("button[aria-pressed]").first().click();
    for (const sel of await page.locator("main select").all()) {
      if (await sel.inputValue()) continue;
      const values = await sel.locator("option").evaluateAll((opts) => opts.filter((o) => o.value && !o.disabled).map((o) => o.value));
      if (values.length) await sel.selectOption(values[0]);
    }
    for (const input of await page.locator("main input[type=text]:visible").all()) if (!(await input.inputValue())) await input.fill("Test");
  };
  await step("an adult adds Class 10 Maths from the pack switcher (consent -> activation, no guardian loop)", async () => {
    await page.goto(`${APP}/app`);
    const switcher = page.getByLabel("Switch learning pack");
    await switcher.waitFor({ timeout: 15000 });
    await switcher.selectOption({ label: "+ Explore learning packs" });
    await page.waitForURL(/addPack=1/);
    await page.getByRole("button", { name: /Maths/ }).click(); await cont();
    await page.getByRole("heading", { name: "About you" }).waitFor();
    await page.getByLabel("Age group").selectOption("25_34"); await cont();
    await page.getByRole("heading", { name: "Your goal and time" }).waitFor();
    await page.getByText("Board", { exact: true }).waitFor();
    await pickFirstChoices(); await cont();
    await page.getByRole("heading", { name: "Your consent" }).waitFor();
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /finish/i }).click();
    await page.waitForURL(/\/app\/(assessment|plan)/, { timeout: 15000 });
    const options = await page.getByLabel("Switch learning pack").locator("option").allTextContents();
    console.log("   switcher:", options.join(" | "));
    if (!options.some((o) => /Maths/.test(o)) || !options.some((o) => /Placement/.test(o))) throw new Error("both packs should be switchable");
  });
  await step("the notification bell shows the learner's own updates", async () => {
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.getByRole("dialog", { name: "Notifications" }).getByText(/is ready/).first().waitFor({ timeout: 10000 });
    await page.screenshot({ path: `${SHOTS}/08-notifications.png` });
    await page.keyboard.press("Escape");
  });
  await step("coding practice runs on the server: Two Sum passes every hidden test", async () => {
    const content = JSON.parse(fs.readFileSync(new URL("../../packs/placement/content.json", import.meta.url), "utf8"));
    const problem = content.coding_problems.find((x) => x.id === "two-sum");
    await page.getByLabel("Switch learning pack").selectOption({ label: "Placement Preparation" });
    await page.goto(`${APP}/app/practice`);
    await page.locator("section", { hasText: "Coding problems" }).getByRole("button", { name: "Arrays" }).click();
    await page.waitForURL(/\/activity\/code\//, { timeout: 15000 });
    const languages = (process.env.JOURNEY_LANGS || "python").split(",");
    for (const language of languages) {
      await page.locator("#code-language").selectOption(language);
      const head = problem.starter[language].split("\n").filter((l) => /^(#include|import |using namespace)/.test(l)).join("\n");
      await page.locator("#code-source").fill(`${head}\n${problem.solution[language]}`);
      await page.getByRole("button", { name: "Submit", exact: true }).click();
      const verdict = page.getByText(/^(Passed|Not passed yet|Unavailable|Time limit reached)$/).first();
      await verdict.waitFor({ timeout: 120000 });
      const text = await verdict.textContent();
      console.log(`   ${language}: ${text}`);
      if (text !== "Passed") throw new Error(`${language} solution was not accepted: ${text}`);
      if (languages.length > 1) { await page.goto(`${APP}/app/practice`); await page.locator("section", { hasText: "Coding problems" }).getByRole("button", { name: "Arrays" }).click(); await page.waitForURL(/\/activity\/code\//); }
    }
    await page.screenshot({ path: `${SHOTS}/09-code-passed.png`, fullPage: true });
  });
  if (process.env.JOURNEY_ADMIN_EMAIL) {
    await step("a website enquiry reaches the platform admin (bell + Admin > Website enquiries)", async () => {
      const who = `Journey Enquirer ${Date.now() % 100000}`;
      const site = await browser.newPage();
      await site.goto(`${APP}/contact`);
      const contact = await site.locator("form.contact-form").waitFor({ timeout: 8000 }).then(() => 1).catch(() => 0);
      if (contact) {          // the real website form (single-service deploy)
        await site.getByLabel("Full name").fill(who);
        await site.getByLabel("Email address").fill(`enquirer.${Date.now()}@example.com`);
        await site.getByLabel("Enquiry type").selectOption("student_training");
        await site.getByLabel("Your message").fill("We would like a placement bootcamp for our final-year students.");
        await site.locator("#enq-privacyAccepted").check();
        await site.getByRole("button", { name: /send message/i }).click();
        await site.getByText(/message received/i).waitFor({ timeout: 15000 });
      } else {                // dev stack: the website is not served here, post what the form posts
        const r = await site.request.post(`${API}/api/v1/public/enquiries`, { data: { name: who, email: `enquirer.${Date.now()}@example.com`, enquiryType: "student_training", message: "We would like a placement bootcamp for our final-year students.", privacyAccepted: true, website: "" } });
        if (r.status() !== 202) throw new Error(`enquiry ${r.status()}`);
      }
      console.log("   sent via", contact ? "the website contact form" : "the public enquiry API");
      await site.close();
      const admin = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
      await admin.goto(`${APP}/login`);
      await admin.getByLabel("Email address").fill(process.env.JOURNEY_ADMIN_EMAIL);
      await admin.getByLabel("Password", { exact: true }).fill(process.env.JOURNEY_ADMIN_PASSWORD);
      await admin.getByRole("button", { name: /sign in/i }).click();
      await admin.waitForURL(/\/app/);
      await admin.getByRole("button", { name: /Notifications, \d+ unread/ }).click();
      await admin.getByRole("button", { name: new RegExp(`New website enquiry from ${who}`) }).click();
      await admin.waitForURL(/\/app\/admin\/enquiries/);
      await admin.getByText(who).first().waitFor();
      await admin.screenshot({ path: `${SHOTS}/10-admin-enquiries.png`, fullPage: true });
      await admin.close();
    });
  }
} catch { /* reported below */ }
console.log("\nemails received for", email, ":", mailsFor(email).map((m) => m.subject));
console.log("page errors:", errors);
console.log(results.filter((r) => r[0] === "PASS").length, "passed,", results.filter((r) => r[0] === "FAIL").length, "failed");
await browser.close();
process.exit(results.some((r) => r[0] === "FAIL") ? 1 : 0);
