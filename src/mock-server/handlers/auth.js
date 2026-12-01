import { clock, getDb, mockHash, persist } from "../db.js";
import { audit, currentActor, endSession, fail, refreshSession, revokeAllSessions, startSession, validation } from "../core.js";
import { PACKS } from "../packs.js";
import {
  isValidTimezone, POLICY_BOUNDS, normalizeEmail, normalizeWhitespace, validateDisplayName, validateEmail, validateLocale, validatePassword, uuid,
} from "../../shared/validation.js";

const LOCK_AFTER = 5;
const LOCK_SECONDS = 60;
const DELETION_CHALLENGE = "DELETE MY ACCOUNT";
const VERIFY_TTL_MS = 24 * 3600 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

// Persisted mock databases from before this feature lack these collections: create them lazily.
function authTokens(db) {
  db.authTokens ??= { verify: {}, otp: {} };
  return db.authTokens;
}

function deliver(db, to, template, data) {
  db.outbox ??= [];
  db.outbox.push({ id: uuid(), to, template, data, sentAt: clock.iso() });
  if (db.outbox.length > 50) db.outbox.splice(0, db.outbox.length - 50);
}

function issueVerification(db, user) {
  const tokens = authTokens(db).verify;
  for (const record of Object.values(tokens)) if (record.userId === user.id) record.usedAt ??= clock.iso();
  const token = `verify-${uuid()}`;
  tokens[token] = { userId: user.id, expiresAt: new Date(clock.now().getTime() + VERIFY_TTL_MS).toISOString(), usedAt: null };
  deliver(db, user.email, "verify_email", { link: `/verify-email?token=${encodeURIComponent(token)}` });
}

export function projectUser(user) {
  return {
    id: user.id, email: user.email, displayName: user.displayName, preferredLanguage: user.preferredLanguage,
    ageBand: user.ageBand, timezone: user.timezone, textSize: user.textSize ?? "normal", hasPin: Boolean(user.pinHash),
    onboardingComplete: Boolean(user.displayName && user.preferredLanguage && user.timezone),
  };
}

export function projectMemberships(userId) {
  const db = getDb();
  return db.memberships.filter((membership) => membership.userId === userId).map((membership) => {
    const tenant = db.tenants.find((item) => item.id === membership.tenantId);
    return {
      tenantId: tenant.id, tenantName: tenant.name, tenantType: tenant.type, tenantStatus: tenant.status, role: membership.role,
      enabledPacks: tenant.enabledPacks.filter((packId) => PACKS[packId]).map((packId) => ({ packId, displayName: PACKS[packId].manifest.display_name, safetyProfile: PACKS[packId].manifest.safety_profile })),
    };
  });
}

function credentialsFieldErrors(body) {
  const fieldErrors = {};
  const emailError = validateEmail(body?.email);
  if (emailError) fieldErrors.email = emailError;
  const passwordError = validatePassword(body?.password);
  if (passwordError) fieldErrors.password = passwordError;
  return fieldErrors;
}

function createPersonalWorkspace(db, user) {
  const tenant = { id: uuid(), name: "Personal workspace", type: "personal", status: "active", enabledPacks: ["placement", "adult_english", "school"], settings: { timezone: "Asia/Kolkata", country: "IN", allowedLocales: ["en", "hi"], budgetMonthlyMicros: 1_000_000 } };
  db.tenants.push(tenant);
  db.memberships.push({ tenantId: tenant.id, userId: user.id, role: "learner" });
}

export const authRoutes = {
  // Mirrors the real backend: always 201 with a status that depends only on the request, never a session.
  "POST /auth/signup": ({ body }) => {
    if (body && "tenantId" in body) throw validation({ tenantId: "not_allowed" });
    const fieldErrors = credentialsFieldErrors(body);
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    const email = normalizeEmail(body.email);
    let invite = null;
    if (body.inviteToken != null) {
      invite = db.invites.find((item) => item.token === body.inviteToken);
      if (!invite || invite.usedAt || invite.expiresAt < clock.iso()) throw fail(400, "INVALID_INVITE");
      const tenant = db.tenants.find((item) => item.id === invite.tenantId);
      if (!tenant || tenant.status !== "active") throw fail(400, "INVALID_INVITE");
    }
    const existing = db.users.find((user) => user.email === email);
    if (existing) {
      // Non-enumerating: same answer. An unverified owner who lost the first email gets a fresh link.
      if (existing.emailVerified === false && existing.status === "active") issueVerification(db, existing);
      persist();
      return { status: 201, data: { status: "verification_required" } };
    }
    const user = { id: uuid(), email, passwordHash: mockHash(body.password), displayName: null, preferredLanguage: null, ageBand: null, timezone: null, textSize: "normal", status: "active", pinHash: null, emailVerified: false, createdAt: clock.iso() };
    db.users.push(user);
    if (invite) {
      db.memberships.push({ tenantId: invite.tenantId, userId: user.id, role: invite.role });
      const cohort = db.cohorts.find((item) => item.id === invite.cohortId);
      if (cohort) cohort.learnerIds.push(user.id);
      invite.usedAt = clock.iso();
    } else {
      createPersonalWorkspace(db, user);
    }
    issueVerification(db, user);
    persist();
    return { status: 201, data: { status: "verification_required" } };
  },

  "POST /auth/verify-email": ({ body }) => {
    const db = getDb();
    const record = authTokens(db).verify[body?.token];
    if (!record || record.usedAt || record.expiresAt < clock.iso()) throw fail(404, "NOT_FOUND");
    record.usedAt = clock.iso();
    const user = db.users.find((item) => item.id === record.userId);
    if (user) user.emailVerified = true;
    persist();
    return { status: 200, data: { status: "verified" } };
  },

  "POST /auth/verify-email/resend": ({ body }) => {
    const error = validateEmail(body?.email);
    if (error) throw validation({ email: error });
    const db = getDb();
    const user = db.users.find((item) => item.email === normalizeEmail(body.email));
    if (user && user.status === "active" && user.emailVerified === false) { issueVerification(db, user); persist(); }
    return { status: 202, data: { status: "accepted" } };
  },

  "POST /auth/otp/request": ({ body }) => {
    const error = validateEmail(body?.email);
    if (error) throw validation({ email: error });
    const db = getDb();
    const user = db.users.find((item) => item.email === normalizeEmail(body.email));
    if (user && user.status === "active") {
      const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
      authTokens(db).otp[user.id] = { code, attempts: 0, expiresAt: new Date(clock.now().getTime() + OTP_TTL_MS).toISOString() };
      deliver(db, user.email, "login_otp", { code });
      persist();
    }
    return { status: 202, data: { status: "accepted" } };
  },

  "POST /auth/otp/verify": ({ body }) => {
    const fieldErrors = {};
    const emailError = validateEmail(body?.email);
    if (emailError) fieldErrors.email = emailError;
    if (!/^\d{6}$/.test(String(body?.code ?? ""))) fieldErrors.code = "invalid_code";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    const user = db.users.find((item) => item.email === normalizeEmail(body.email));
    const record = user && authTokens(db).otp[user.id];
    if (!record || record.expiresAt < clock.iso()) throw fail(401, "INVALID_CREDENTIALS");
    if (record.code !== body.code) {
      record.attempts += 1;
      if (record.attempts >= OTP_MAX_ATTEMPTS) delete authTokens(db).otp[user.id];
      persist();
      throw fail(401, "INVALID_CREDENTIALS");
    }
    delete authTokens(db).otp[user.id];
    if (user.status !== "active") throw fail(403, "ACCOUNT_SUSPENDED");
    user.emailVerified = true;
    startSession(user.id);
    persist();
    return { status: 200, data: { user: projectUser(user), memberships: projectMemberships(user.id) } };
  },

  // MOCK ONLY: stands in for the user's inbox so demos and e2e tests can follow emailed links/codes.
  "GET /dev/outbox": ({ query }) => {
    const db = getDb();
    const email = normalizeEmail(query?.get("email") ?? "");
    return { status: 200, data: { messages: (db.outbox ?? []).filter((item) => item.to === email).slice(-5).reverse() } };
  },

  "POST /auth/login": ({ body }) => {
    const fieldErrors = credentialsFieldErrors({ email: body?.email, password: body?.password ? "x".repeat(POLICY_BOUNDS.MIN_PASSWORD_LENGTH) : "" });
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const db = getDb();
    const email = normalizeEmail(body.email);
    const attempt = db.loginAttempts[email] ?? { count: 0, lockedUntil: 0 };
    const now = clock.now().getTime();
    if (attempt.lockedUntil > now) {
      const retry = Math.ceil((attempt.lockedUntil - now) / 1000);
      throw fail(429, "RATE_LIMITED", { headers: { "Retry-After": String(retry) }, details: { retryAfterSeconds: retry } });
    }
    const user = db.users.find((item) => item.email === email);
    if (!user || user.passwordHash !== mockHash(body.password)) {
      attempt.count += 1;
      if (attempt.count >= LOCK_AFTER) { attempt.lockedUntil = now + LOCK_SECONDS * 1000; attempt.count = 0; }
      db.loginAttempts[email] = attempt;
      persist();
      throw fail(401, "INVALID_CREDENTIALS");
    }
    if (user.status !== "active") throw fail(403, "ACCOUNT_SUSPENDED");
    delete db.loginAttempts[email];
    // Only after the correct password, as on the real backend. Seeded demo users have no flag = verified.
    if (user.emailVerified === false) throw fail(403, "EMAIL_NOT_VERIFIED");
    startSession(user.id);
    return { status: 200, data: { user: projectUser(user), memberships: projectMemberships(user.id) } };
  },

  "POST /auth/logout": () => { endSession(); return { status: 204 }; },

  "POST /auth/refresh": () => { refreshSession(); return { status: 200, data: { refreshed: true } }; },

  "POST /auth/forgot": ({ body }) => {
    const error = validateEmail(body?.email);
    if (error) throw validation({ email: error });
    const db = getDb();
    const user = db.users.find((item) => item.email === normalizeEmail(body.email));
    if (user && user.status === "active") {
      const token = `reset-${uuid()}`;
      db.resetTokens[token] = { email: user.email, expiresAt: new Date(clock.now().getTime() + 30 * 60000).toISOString() };
      deliver(db, user.email, "password_reset", { link: `/reset-password?token=${encodeURIComponent(token)}` });
      persist();
    }
    return { status: 202, data: { status: "accepted" } };
  },

  "POST /auth/reset": ({ body }) => {
    const db = getDb();
    const record = db.resetTokens[body?.token];
    const passwordError = validatePassword(body?.password);
    if (passwordError) throw validation({ password: passwordError });
    if (!record || record.expiresAt < clock.iso()) throw fail(400, "VALIDATION_ERROR", { fieldErrors: { token: "invalid_or_expired" } });
    const user = db.users.find((item) => item.email === record.email);
    if (user) { user.passwordHash = mockHash(body.password); user.emailVerified = true; revokeAllSessions(user.id); }
    delete db.resetTokens[body.token];
    persist();
    return { status: 200, data: { status: "password_updated" } };
  },

  "GET /invites/:token": ({ params }) => {
    const db = getDb();
    const invite = db.invites.find((item) => item.token === params.token);
    if (!invite || invite.usedAt || invite.expiresAt < clock.iso()) throw fail(400, "INVALID_INVITE");
    const tenant = db.tenants.find((item) => item.id === invite.tenantId);
    if (!tenant || tenant.status !== "active") throw fail(400, "INVALID_INVITE");
    return { status: 200, data: { tenantName: tenant.name, role: invite.role } };
  },

  "GET /me": () => {
    const { user } = currentActor();
    const db = getDb();
    const deletion = db.deletionRequests.find((item) => item.userId === user.id) ?? null;
    return { status: 200, data: { user: projectUser(user), memberships: projectMemberships(user.id), deletionRequest: deletion && { id: deletion.id, status: deletion.status, requestedAt: deletion.requestedAt } } };
  },

  "PATCH /me": ({ body }) => {
    const actor = currentActor();
    const allowed = ["displayName", "preferredLanguage", "ageBand", "timezone", "textSize"];
    const fieldErrors = {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw validation({ body: "invalid" });
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fieldErrors[key] = ["id", "email", "role"].includes(key) ? "read_only" : "unknown_field";
    for (const key of allowed) if (key in body && body[key] === null) fieldErrors[key] = "null_not_allowed";
    if (typeof body.displayName === "string") { const error = validateDisplayName(body.displayName); if (error) fieldErrors.displayName = error; }
    if ("preferredLanguage" in body && body.preferredLanguage !== null) { const error = validateLocale(body.preferredLanguage); if (error) fieldErrors.preferredLanguage = error; }
    if ("timezone" in body && body.timezone !== null && !isValidTimezone(body.timezone)) fieldErrors.timezone = "invalid_timezone";
    if ("ageBand" in body && body.ageBand !== null && !/^[0-9]{2}_([0-9]{2}|plus)$/.test(body.ageBand)) fieldErrors.ageBand = "invalid_age_band";
    if ("textSize" in body && body.textSize !== null && !["normal", "large"].includes(body.textSize)) fieldErrors.textSize = "invalid";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    const user = actor.user;
    const ageBandChanged = "ageBand" in body && body.ageBand !== user.ageBand && user.ageBand !== null;
    for (const key of allowed) if (key in body) user[key] = key === "displayName" ? normalizeWhitespace(body[key]) : body[key];
    if (ageBandChanged) {
      // Changed age band can require renewed consent (contract §11).
      const db = getDb();
      for (const consent of db.consents) if (consent.userId === user.id && consent.status === "granted") consent.status = "expired";
    }
    persist();
    return { status: 200, data: { user: projectUser(user), ageBandChanged, aiLanguageAppliesTo: "future_turns" } };
  },

  "GET /me/deletion-challenge": () => { currentActor(); return { status: 200, data: { challenge: DELETION_CHALLENGE } }; },

  "DELETE /me": ({ body }) => {
    const actor = currentActor();
    const db = getDb();
    const existing = db.deletionRequests.find((item) => item.userId === actor.user.id);
    if (existing) return { status: 202, data: { deletionRequest: existing } };
    if (body?.confirmation !== DELETION_CHALLENGE) throw validation({ confirmation: "challenge_mismatch" });
    const request = { id: uuid(), userId: actor.user.id, status: "requested", requestedAt: clock.iso() };
    db.deletionRequests.push(request);
    audit({ actor, tenantId: actor.memberships[0]?.tenantId, action: "account.deletion_requested", target: request.id });
    revokeAllSessions(actor.user.id);
    actor.user.status = "deletion_pending";
    actor.user.email = `deleted-${actor.user.id}@deactivated.invalid`;
    persist();
    return { status: 202, data: { deletionRequest: request } };
  },

  "POST /me/pin": ({ body }) => {
    const { user } = currentActor();
    if (!/^[0-9]{4,6}$/.test(String(body?.pin ?? ""))) throw validation({ pin: "invalid_pin" });
    user.pinHash = mockHash(`pin:${body.pin}`);
    persist();
    return { status: 204 };
  },
  "DELETE /me/pin": () => { const { user } = currentActor(); user.pinHash = null; persist(); return { status: 204 }; },
  "POST /me/pin/verify": ({ body }) => {
    const { user } = currentActor();
    if (!user.pinHash || user.pinHash !== mockHash(`pin:${body?.pin}`)) throw fail(401, "INVALID_CREDENTIALS");
    return { status: 200, data: { unlocked: true } };
  },
};
