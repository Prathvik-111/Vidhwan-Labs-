// In-memory store for the mock API, seeded with two isolated tenants (plus an NGO tenant),
// cohorts, every role, and deterministic learner history. Mirrors the database branch entities.
import { PACKS } from "./packs.js";
import { uuid } from "../shared/validation.js";

export const DEMO_PASSWORD = "Demo@2026";
const STORAGE_KEY = "vidhwan-mock-db-v3";

export const clock = {
  offsetMs: 0,
  now() { return new Date(Date.now() + this.offsetMs); },
  iso() { return this.now().toISOString(); },
};

/** Mock-only password digest. A real backend uses a salted adaptive hash (argon2/bcrypt). */
export function mockHash(value) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const input = `vidhwan-mock-salt:${value}`;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const IDS = {
  tenantCollege: "11111111-1111-4111-8111-111111111111",
  tenantSchool: "22222222-2222-4222-8222-222222222222",
  tenantNgo: "55555555-5555-4555-8555-555555555555",
  cohortA: "33333333-3333-4333-8333-333333333333",
  cohortB: "66666666-6666-4666-8666-666666666666",
  cohortSchool: "44444444-4444-4444-8444-444444444444",
  cohortNgo: "77777777-7777-4777-8777-777777777777",
};

function emptyDb() {
  return {
    version: 3,
    tenants: [], cohorts: [], users: [], memberships: [], learnerPacks: [], consents: [], onboardingDrafts: {},
    packState: {}, assessments: [], responses: [], plans: [], planItems: [], activitySessions: [], codeJobs: [],
    conversationTurns: [], files: [], aiUsage: [], speechUsage: [], aiCache: {}, audit: [], deletionRequests: [],
    exports: [], invites: [], idempotency: {}, loginAttempts: {}, sessions: {}, resetTokens: {},
    enquiries: [], notifications: [], flags: { simulateAiOutage: false, simulateSandboxOutage: false },
  };
}

function addUser(db, { email, displayName, role, tenantId, cohortIds = [], ageBand = "18_24", preferredLanguage = "en", onboarded = true }) {
  const user = {
    id: uuid(), email, passwordHash: mockHash(DEMO_PASSWORD), displayName: onboarded ? displayName : null,
    preferredLanguage: onboarded ? preferredLanguage : null, ageBand: onboarded ? ageBand : null, timezone: onboarded ? "Asia/Kolkata" : null,
    textSize: "normal", status: "active", pinHash: null, createdAt: clock.iso(),
  };
  db.users.push(user);
  db.memberships.push({ tenantId, userId: user.id, role });
  for (const cohortId of cohortIds) {
    const cohort = db.cohorts.find((item) => item.id === cohortId);
    if (role === "coach") cohort.coachIds.push(user.id);
    else cohort.learnerIds.push(user.id);
  }
  return user;
}

function activate(db, user, tenantId, packId, { goal, dailyMinutes, fields }) {
  const manifest = PACKS[packId].manifest;
  db.consents.push({ id: uuid(), tenantId, userId: user.id, packId, type: "profile", version: manifest.consent_requirements.version, status: "granted", grantedAt: clock.iso() });
  db.learnerPacks.push({ id: uuid(), tenantId, userId: user.id, packId, packVersion: manifest.version, goal, dailyMinutes, fields, status: "active", activatedAt: clock.iso(), carryOver: [] });
}

/** Deterministic practice history so mastery, plans, coach and usage views are computed, not hard-coded. */
function seedHistory(db, user, tenantId, packId, seed, skill) {
  const pack = PACKS[packId];
  const random = seededRandom(seed);
  const now = clock.now().getTime();
  const topics = pack.manifest.taxonomy.filter((node) => node.type === "topic");
  for (let day = 24; day >= 1; day -= 1) {
    if (random() < 0.35) continue;
    const at = new Date(now - day * 86400000 + 10 * 3600000).toISOString();
    const picks = 3 + Math.floor(random() * 4);
    for (let i = 0; i < picks; i += 1) {
      const node = topics[Math.floor(random() * topics.length)];
      const bias = (skill + (node.code.length % 5) * 0.06 - 0.12);
      db.responses.push({ tenantId, userId: user.id, packId, node: node.code, score: random() < bias ? 1 : 0, difficulty: 1 + Math.floor(random() * 3), at, source: "seed" });
    }
    const terminal = random() < 0.75 ? "completed" : "skipped";
    db.planItems.push({ id: uuid(), tenantId, userId: user.id, packId, planId: null, date: at.slice(0, 10), activityType: "quiz", nodeCode: topics[0].code, minutes: 10, reason: { code: "keep_practising", node: topics[0].code }, status: terminal, version: 2, updatedAt: at });
  }
}

function seedUsage(db) {
  const random = seededRandom(42);
  const now = clock.now().getTime();
  const features = [
    ["placement", IDS.tenantCollege, "quiz_explanation", "economy-llm-v1", 120, 90],
    ["placement", IDS.tenantCollege, "code_hint", "economy-llm-v1", 260, 110],
    ["placement", IDS.tenantCollege, "interview_turn", "standard-llm-v1", 420, 260],
    ["school", IDS.tenantSchool, "quiz_explanation", "economy-llm-v1", 110, 80],
    ["school", IDS.tenantSchool, "tutor_turn", "economy-llm-v1", 200, 120],
    ["adult_english", IDS.tenantNgo, "roleplay_turn", "economy-llm-v1", 180, 120],
  ];
  for (let day = 29; day >= 1; day -= 1) {
    for (const [packId, tenantId, feature, model, inTok, outTok] of features) {
      const calls = Math.floor(random() * (packId === "placement" ? 14 : 6));
      for (let i = 0; i < calls; i += 1) {
        const cached = feature === "quiz_explanation" && random() < 0.55;
        const inputTokens = cached ? 0 : Math.round(inTok * (0.7 + random() * 0.6));
        const outputTokens = cached ? 0 : Math.round(outTok * (0.7 + random() * 0.6));
        const rate = model === "standard-llm-v1" ? [500, 1500] : [75, 300];
        db.aiUsage.push({
          id: uuid(), tenantId, packId, feature, model, inputTokens, outputTokens,
          costMicros: Math.round((inputTokens * rate[0] + outputTokens * rate[1]) / 1000), cached, latencyMs: cached ? 4 : 600 + Math.floor(random() * 900),
          learnerPseudoId: `lp_${Math.floor(random() * 40).toString(36)}`, at: new Date(now - day * 86400000 + i * 60000).toISOString(), outcome: random() < 0.03 ? "limit_hit" : "ok", seeded: true,
        });
      }
    }
    if (random() < 0.6) db.speechUsage.push({ id: uuid(), tenantId: IDS.tenantNgo, packId: "adult_english", type: "browser_recognition", seconds: Math.floor(random() * 240), costMicros: 0, at: new Date(now - day * 86400000).toISOString(), seeded: true });
  }
}

export function seed() {
  const db = emptyDb();
  db.tenants.push(
    { id: IDS.tenantCollege, name: "Vidhwan Partner College — Pilot", type: "college", status: "active", enabledPacks: ["placement"], settings: { timezone: "Asia/Kolkata", country: "IN", allowedLocales: ["en", "hi"], budgetMonthlyMicros: 25_000_000 } },
    { id: IDS.tenantSchool, name: "Vidhwan Learning Academy — School Pilot", type: "school", status: "active", enabledPacks: ["school"], settings: { timezone: "Asia/Kolkata", country: "IN", allowedLocales: ["en", "hi"], budgetMonthlyMicros: 5_000_000 } },
    { id: IDS.tenantNgo, name: "Community English Circle (NGO pilot)", type: "ngo", status: "active", enabledPacks: ["adult_english"], settings: { timezone: "Asia/Kolkata", country: "IN", allowedLocales: ["en", "hi"], budgetMonthlyMicros: 3_000_000 } },
  );
  db.cohorts.push(
    { id: IDS.cohortA, tenantId: IDS.tenantCollege, name: "2026 Engineering Placement Batch A", coachIds: [], learnerIds: [], status: "active" },
    { id: IDS.cohortB, tenantId: IDS.tenantCollege, name: "2026 Engineering Placement Batch B", coachIds: [], learnerIds: [], status: "active" },
    { id: IDS.cohortSchool, tenantId: IDS.tenantSchool, name: "Class 10-B Mathematics", coachIds: [], learnerIds: [], status: "active" },
    { id: IDS.cohortNgo, tenantId: IDS.tenantNgo, name: "Morning English Circle", coachIds: [], learnerIds: [], status: "active" },
  );

  const asha = addUser(db, { email: "learner@demo.test", displayName: "Asha Rao", role: "learner", tenantId: IDS.tenantCollege, cohortIds: [IDS.cohortA] });
  activate(db, asha, IDS.tenantCollege, "placement", { goal: "get_placed", dailyMinutes: 60, fields: { branch: "cse", graduation_year: "2027", target_role: "Software engineer" } });
  seedHistory(db, asha, IDS.tenantCollege, "placement", 7, 0.62);

  const cohortAPeers = [["Kiran Shetty", 0.38], ["Leena Pinto", 0.55], ["Rahul Menon", 0.7]];
  const cohortBPeers = [["Farah Khan", 0.6], ["Vikram Das", 0.33]];
  cohortAPeers.forEach(([name, skill], index) => {
    const user = addUser(db, { email: `peer${index + 1}@demo.test`, displayName: name, role: "learner", tenantId: IDS.tenantCollege, cohortIds: [IDS.cohortA] });
    activate(db, user, IDS.tenantCollege, "placement", { goal: "get_placed", dailyMinutes: 60, fields: { branch: "cse", graduation_year: "2027" } });
    seedHistory(db, user, IDS.tenantCollege, "placement", 100 + index, skill);
  });
  cohortBPeers.forEach(([name, skill], index) => {
    const user = addUser(db, { email: `peerb${index + 1}@demo.test`, displayName: name, role: "learner", tenantId: IDS.tenantCollege, cohortIds: [IDS.cohortB] });
    activate(db, user, IDS.tenantCollege, "placement", { goal: "improve_skill", dailyMinutes: 30, fields: { branch: "ece", graduation_year: "2026" } });
    seedHistory(db, user, IDS.tenantCollege, "placement", 200 + index, skill);
  });

  addUser(db, { email: "coach@demo.test", displayName: "Meera Iyer", role: "coach", tenantId: IDS.tenantCollege, cohortIds: [IDS.cohortA] });
  addUser(db, { email: "admin@demo.test", displayName: "Priya Nair", role: "tenant_admin", tenantId: IDS.tenantCollege });
  const platform = addUser(db, { email: "platform@demo.test", displayName: "Platform Owner", role: "platform_admin", tenantId: IDS.tenantCollege });

  addUser(db, { email: "teacher@school.test", displayName: "Anita Joshi", role: "coach", tenantId: IDS.tenantSchool, cohortIds: [IDS.cohortSchool] });
  addUser(db, { email: "student@school.test", displayName: null, role: "learner", tenantId: IDS.tenantSchool, cohortIds: [IDS.cohortSchool], onboarded: false });
  addUser(db, { email: "english@ngo.test", displayName: null, role: "learner", tenantId: IDS.tenantNgo, cohortIds: [IDS.cohortNgo], onboarded: false });
  addUser(db, { email: "mentor@ngo.test", displayName: "Sunita Kulkarni", role: "coach", tenantId: IDS.tenantNgo, cohortIds: [IDS.cohortNgo] });

  for (const packId of Object.keys(PACKS)) {
    db.packState[packId] = [{ version: PACKS[packId].manifest.version, status: "published", validatedAt: clock.iso(), publishedAt: clock.iso() }];
  }
  db.invites.push({ token: "welcome-college-2026", tenantId: IDS.tenantCollege, role: "learner", cohortId: IDS.cohortB, expiresAt: new Date(clock.now().getTime() + 30 * 86400000).toISOString(), usedAt: null });
  db.invites.push({ token: "expired-invite", tenantId: IDS.tenantCollege, role: "learner", cohortId: IDS.cohortB, expiresAt: new Date(clock.now().getTime() - 86400000).toISOString(), usedAt: null });
  db.resetTokens["demo-reset-token"] = { email: "learner@demo.test", expiresAt: new Date(clock.now().getTime() + 3600000).toISOString() };
  seedUsage(db);
  const ago = (hours) => new Date(clock.now().getTime() - hours * 3600000).toISOString();
  db.enquiries.push(
    { id: "e1111111-1111-4111-8111-111111111111", name: "Ravi Menon", email: "ravi@example.edu", phone: "+91 98450 11223", organisation: "Menon Institute of Technology", enquiryType: "student_training", message: "We'd like a 6-week placement bootcamp for about 120 final-year students. Could you share formats and dates?", privacyAcceptedAt: ago(5), at: ago(5), status: "new" },
    { id: "e2222222-2222-4222-8222-222222222222", name: "Farah Khan", email: "farah@example.com", phone: null, organisation: null, enquiryType: "hr_consulting", message: "Looking for help designing an appraisal process for a 40-person team.", privacyAcceptedAt: ago(30), at: ago(30), status: "contacted" },
  );
  db.notifications = [{ id: "n1111111-1111-4111-8111-111111111111", userId: platform.id, kind: "enquiry_received", title: "New website enquiry from Ravi Menon", body: "Student training · Menon Institute of Technology", link: "/app/admin/enquiries", readAt: null, createdAt: ago(5) }];
  return db;
}

function storage() {
  try {
    if (typeof localStorage === "undefined") return null;
    const probe = "__vidhwan_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

let current = null;
let persistEnabled = true;

export function getDb() {
  if (current) return current;
  const store = persistEnabled ? storage() : null;
  if (store) {
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.version === 3) current = parsed;
      }
    } catch {
      current = null;
    }
  }
  if (!current) {
    current = seed();
    persist();
  }
  return current;
}

let persistTimer = null;
function writeNow() {
  const store = persistEnabled ? storage() : null;
  clearTimeout(persistTimer);
  persistTimer = null;
  if (!store || !current) return;
  try { store.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* quota: mock only */ }
}

/** Debounced write; `immediate` for changes that must survive an instant reload (sessions). */
export function persist({ immediate = false } = {}) {
  if (!persistEnabled || !current) return;
  if (immediate) { writeNow(); return; }
  clearTimeout(persistTimer);
  persistTimer = setTimeout(writeNow, 50);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => { if (persistTimer) writeNow(); });
  document.addEventListener?.("visibilitychange", () => { if (document.visibilityState === "hidden" && persistTimer) writeNow(); });
}

export function resetDb({ persist: keep = true } = {}) {
  persistEnabled = keep;
  current = seed();
  if (keep) persist();
  return current;
}
