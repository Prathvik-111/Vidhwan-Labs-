import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import en from "./locales/en.json";
import hi from "./locales/hi.json";

const flatten = (object, prefix = "") => Object.entries(object).flatMap(([key, value]) => (value && typeof value === "object" ? flatten(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
const files = (dir) => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : /\.(jsx?|tsx?)$/.test(name) && !name.includes(".test.") ? [path] : []; });

const enKeys = new Set(flatten(en));
const hiKeys = new Set(flatten(hi));
const source = files(join(process.cwd(), "src/coach")).map((path) => readFileSync(path, "utf8")).join("\n");

describe("localisation", () => {
  it("Hindi covers exactly the English keys (adding a language needs only a file)", () => {
    expect([...enKeys].filter((key) => !hiKeys.has(key))).toEqual([]);
    expect([...hiKeys].filter((key) => !enKeys.has(key))).toEqual([]);
  });

  it("every static key used in the coach app exists", () => {
    const used = [...source.matchAll(/\bt\(\s*"([a-zA-Z0-9_.]+)"/g)].map((match) => match[1]);
    expect(used.length).toBeGreaterThan(300);
    expect([...new Set(used)].filter((key) => !enKeys.has(key))).toEqual([]);
  });

  it("dynamic key families have every value the API can return", () => {
    const families = {
      "errors.": ["VALIDATION_ERROR", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "IDEMPOTENCY_KEY_REUSED", "STALE_WRITE", "INVALID_STATE_TRANSITION", "PACK_VERSION_CONFLICT", "PLAN_CONFIGURATION_INVALID", "CONSENT_REQUIRED", "PACK_DISABLED", "RATE_LIMITED", "QUOTA_EXCEEDED", "ASSESSMENT_CLOSED", "AI_UNAVAILABLE", "SANDBOX_UNAVAILABLE", "UNSUPPORTED_MEDIA", "INVALID_CURSOR", "INVALID_INVITE", "INVALID_CREDENTIALS", "ACCOUNT_SUSPENDED", "EMAIL_NOT_VERIFIED", "INTERNAL_ERROR", "NETWORK_ERROR"],
      "plan.status.": ["scheduled", "in_progress", "completed", "skipped", "failed", "superseded"],
      "assessment.status.": ["draft", "in_progress", "submitted", "expired", "abandoned"],
      "code.status.": ["created", "queued", "running", "passed", "failed", "timed_out", "cancelled", "unavailable"],
      "resume.state.": ["selected", "signing", "uploading", "processing", "clean", "rejected", "deleted"],
      "settings.consentStatus.": ["granted", "revoked", "pending_guardian", "expired"],
      "settings.deletion.": ["requested", "processing", "completed", "rejected_needs_support"],
      "roles.": ["learner", "coach", "tenant_admin", "platform_admin"],
      "activity.type.": ["quiz", "lesson", "code", "conversation", "speaking", "reflection", "file_review"],
      "plan.reason.": ["weak_topic", "keep_practising", "not_started", "rescheduled"],
      "conversation.kind.": ["reply", "redirect", "escalation", "blocked"],
    };
    const missing = Object.entries(families).flatMap(([prefix, values]) => values.map((value) => `${prefix}${value}`).filter((key) => !enKeys.has(key)));
    expect(missing).toEqual([]);
  });

  it("every field error code the API can emit has a message", () => {
    const apiSources = files(join(process.cwd(), "src/mock-server")).concat(files(join(process.cwd(), "src/shared"))).map((path) => readFileSync(path, "utf8")).join("\n");
    const codes = new Set([...apiSources.matchAll(/(?:fieldErrors\.[\w"[\]`${}.]+|\w+)\s*[:=]\s*"([a-z][a-z_]+)"/g)].map((match) => match[1]));
    const fieldCodes = [...codes].filter((code) => /^(required|invalid\w*|too_\w+|password_too_short|not_allowed\w*|out_of_range|unknown_field|read_only|null_not_allowed|must_be_true|challenge_mismatch|unsupported_\w+|stale_version|over_cap)$/.test(code));
    expect(fieldCodes.filter((code) => !enKeys.has(`errors.field.${code}`))).toEqual([]);
  });
});
