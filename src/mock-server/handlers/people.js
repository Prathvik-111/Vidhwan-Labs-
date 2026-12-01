// Organisation people management (invites, cohorts, cohort members) and accepting an invite with an existing
// account. Mirrors backend/app/modules/appapi/people.py and the tenant routes it builds on.
import { clock, getDb, persist } from "../db.js";
import { audit, currentActor, fail, notFound, validation } from "../core.js";
import { can } from "../../shared/permissions.js";
import { normalizeWhitespace, uuid, validateEmail } from "../../shared/validation.js";
import { tenantContext } from "./learner.js";

const ROLES = ["learner", "coach", "tenant_admin"];

function adminOf(req, tenantId) {
  const ctx = tenantContext(req);
  if (!can(ctx.role, "admin.people.manage")) throw fail(403, "FORBIDDEN");
  if (tenantId && tenantId !== ctx.tenant.id) throw notFound();
  return ctx;
}

function cohortIn(ctx, cohortId) {
  const cohort = getDb().cohorts.find((item) => item.id === cohortId && item.tenantId === ctx.tenant.id);
  if (!cohort) throw notFound();
  return cohort;
}

const person = (user) => ({ userId: user.id, displayName: user.displayName ?? null, email: user.email });

export const peopleRoutes = {
  "GET /tenants/:tenantId/members": (req) => {
    const ctx = adminOf(req, req.params.tenantId);
    const db = getDb();
    const rows = db.memberships.filter((m) => m.tenantId === ctx.tenant.id).map((m) => ({ ...person(db.users.find((u) => u.id === m.userId)), role: m.role }));
    return { status: 200, data: rows.sort((a, b) => String(a.displayName).localeCompare(String(b.displayName))) };
  },

  "GET /tenants/:tenantId/cohorts": (req) => {
    const ctx = adminOf(req, req.params.tenantId);
    const rows = getDb().cohorts.filter((c) => c.tenantId === ctx.tenant.id);
    return { status: 200, data: rows.map((c) => ({ id: c.id, name: c.name, status: c.status ?? "active", learnerCount: c.learnerIds.length, enabledPacks: c.enabledPacks ?? ctx.tenant.enabledPacks })) };
  },

  "POST /tenants/:tenantId/cohorts": (req) => {
    const ctx = adminOf(req, req.params.tenantId);
    const name = normalizeWhitespace(req.body?.name ?? "");
    if (!name || name.length > 120) throw validation({ name: "required" });
    const enabledPacks = Array.isArray(req.body?.enabledPacks) ? req.body.enabledPacks.filter((p) => ctx.tenant.enabledPacks.includes(p)) : [];
    const db = getDb();
    if (db.cohorts.some((c) => c.tenantId === ctx.tenant.id && c.name.toLowerCase() === name.toLowerCase())) throw fail(409, "CONFLICT");
    const cohort = { id: uuid(), tenantId: ctx.tenant.id, name, coachIds: [], learnerIds: [], status: "active", enabledPacks };
    db.cohorts.push(cohort);
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "cohort.created", target: cohort.id });
    persist();
    return { status: 201, data: { id: cohort.id, name, status: "active", learnerCount: 0, enabledPacks } };
  },

  "GET /cohorts/:id/members": (req) => {
    const ctx = adminOf(req);
    const cohort = cohortIn(ctx, req.params.id);
    const db = getDb();
    const rows = [...cohort.coachIds.map((id) => [id, "coach"]), ...cohort.learnerIds.map((id) => [id, "learner"])]
      .map(([id, role]) => ({ ...person(db.users.find((u) => u.id === id)), role }));
    return { status: 200, data: rows };
  },

  "POST /cohorts/:id/members": (req) => {
    const ctx = adminOf(req);
    const cohort = cohortIn(ctx, req.params.id);
    const { userId, role } = req.body ?? {};
    if (!["learner", "coach"].includes(role)) throw validation({ role: "invalid" });
    const db = getDb();
    const membership = db.memberships.find((m) => m.tenantId === ctx.tenant.id && m.userId === userId);
    if (!membership) throw notFound();
    if (role === "coach" && !["coach", "tenant_admin"].includes(membership.role)) throw validation({ role: "invalid" });
    const list = role === "coach" ? cohort.coachIds : cohort.learnerIds;
    if (cohort.coachIds.includes(userId) || cohort.learnerIds.includes(userId)) throw fail(409, "CONFLICT");
    list.push(userId);
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "cohort.member_added", target: cohort.id });
    persist();
    return { status: 201, data: { cohortId: cohort.id, userId, role } };
  },

  "DELETE /cohorts/:id/members/:userId": (req) => {
    const ctx = adminOf(req);
    const cohort = cohortIn(ctx, req.params.id);
    const before = cohort.coachIds.length + cohort.learnerIds.length;
    cohort.coachIds = cohort.coachIds.filter((id) => id !== req.params.userId);
    cohort.learnerIds = cohort.learnerIds.filter((id) => id !== req.params.userId);
    if (cohort.coachIds.length + cohort.learnerIds.length === before) throw notFound();
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "cohort.member_removed", target: cohort.id });
    persist();
    return { status: 204 };
  },

  "POST /tenants/:tenantId/invites": (req) => {
    const ctx = adminOf(req, req.params.tenantId);
    const { role, email, cohortId } = req.body ?? {};
    const days = req.body?.expiresInDays ?? 7;
    const fieldErrors = {};
    if (!ROLES.includes(role)) fieldErrors.role = "invalid";
    if (email != null && email !== "" && validateEmail(email)) fieldErrors.email = "invalid";
    if (!Number.isInteger(days) || days < 1 || days > 30) fieldErrors.expiresInDays = "out_of_range";
    if (cohortId && !getDb().cohorts.some((c) => c.id === cohortId && c.tenantId === ctx.tenant.id)) fieldErrors.cohortId = "invalid";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    if (ctx.tenant.type === "personal") throw notFound();
    const db = getDb();
    const token = `${ctx.tenant.id}.${uuid().replace(/-/g, "")}`;
    const expiresAt = new Date(clock.now().getTime() + days * 86400000).toISOString();
    const normalized = email ? String(email).trim().toLowerCase() : null;
    db.invites.push({ token, tenantId: ctx.tenant.id, role, cohortId: cohortId ?? null, email: normalized, expiresAt, usedAt: null });
    const inviteUrl = `${globalThis.location?.origin ?? "http://localhost:5173"}/invite/${token}`;
    if (normalized) {
      db.outbox ??= [];
      db.outbox.push({ id: uuid(), to: normalized, template: "invite", data: { link: inviteUrl, organisation: ctx.tenant.name, role, expiresDays: days }, sentAt: clock.iso() });
    }
    audit({ actor: ctx.actor, tenantId: ctx.tenant.id, action: "invite.created", target: role });
    persist();
    return { status: 201, data: { inviteToken: token, inviteUrl, role, email: normalized, cohortId: cohortId ?? null, expiresAt, emailSent: Boolean(normalized) } };
  },

  "POST /invites/:token/accept": (req) => {
    const actor = currentActor();
    const db = getDb();
    const invite = db.invites.find((item) => item.token === req.params.token);
    if (!invite || invite.usedAt || invite.expiresAt < clock.iso()) throw fail(400, "INVALID_INVITE");
    const tenant = db.tenants.find((item) => item.id === invite.tenantId);
    if (!tenant || tenant.status !== "active") throw fail(400, "INVALID_INVITE");
    if (invite.email && invite.email !== actor.user.email) throw fail(400, "INVALID_INVITE");
    if (db.memberships.some((m) => m.tenantId === tenant.id && m.userId === actor.user.id)) throw fail(409, "CONFLICT", { details: { reason: "already_member" } });
    db.memberships.push({ tenantId: tenant.id, userId: actor.user.id, role: invite.role });
    const cohort = db.cohorts.find((item) => item.id === invite.cohortId);
    if (cohort) (invite.role === "coach" ? cohort.coachIds : cohort.learnerIds).push(actor.user.id);
    invite.usedAt = clock.iso();
    audit({ actor, tenantId: tenant.id, action: "invite.accepted", target: invite.role });
    persist();
    return { status: 200, data: { tenantId: tenant.id, tenantName: tenant.name, role: invite.role } };
  },
};
