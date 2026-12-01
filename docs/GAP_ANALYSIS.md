# Gap analysis — Internship repo vs. the three specifications

Sources: **Vidhwan Frontend Contract** (implementation baseline), **Website Strategy, Content & Implementation Blueprint**, **Multi-Purpose AI Coaching Platform — Developer Specification v2.0**.

## 1. Starting state (what was in the repo)

| Area | Found | Problem |
|---|---|---|
| Working tree `src/App.jsx` | Uncommitted rewrite | **Crashed on load** (`ArrowUpRight` not imported); class names and data shapes didn't match `index.css` / `mock-data`, so the original design was broken. |
| Last commit (`ecaca2a`) | Intact original UI | Coach app screens were static lists of hard-coded strings ("Simulated AI coach", disabled buttons). |
| API client | Basic `fetch` wrapper | Refresh call hit the wrong URL; error codes overwritten by status (409 → `CONFLICT` always, 429 → `QUOTA_EXCEEDED` always); no tenant header; random idempotency key per retry (defeats idempotency); mock adapter used string matching (`path.includes("/me")` matched everything under `/me…`). |
| Packs | 13-line JSON stubs | No taxonomy, scoring, plan templates, limits, consent, prompts or content. |
| i18n | 35 keys, unused | No screen used `t()`. |
| PWA | Plugin configured | Manifest icons didn't exist; manual `public/manifest.webmanifest` conflicted with the generated one. |
| CI | `.github/workflows/ci.yml` | Invalid YAML step (`name` and `uses` split into two steps); no e2e. |
| Tests | 3 tests, 1 failing | — |

## 2. What is implemented now

### Frontend Contract

| Contract section | Status | Where |
|---|---|---|
| §2 Two independently deployable apps | ✅ `vite build --mode corporate` / `--mode coach` produce separate bundles; corporate never ships coach code or calls the coach API | `vite.config.js`, `src/App.jsx` |
| §2 Corporate routes `/`, `/about`, `/labs`, `/learning`, `/hr-consulting`, `/insights`, `/insights/[slug]`, `/contact`, `/privacy`, `/terms` | ✅ | `src/corporate/` |
| §2 Labs space `/about`, `/products`, `/products/[slug]`, `/projects`, `/institutions` with distinct identity + parent attribution | ✅ (under `/labs/*`; can move to a Labs domain) | `src/corporate/pages.jsx` |
| §2 Coach public `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/invite/[token]`, `/legal/privacy`, `/legal/terms` | ✅ non-enumerating messages | `src/coach/pages/AuthPages.jsx` |
| §2 Learner `/app`, `/app/onboarding`, `/app/assessment/[id]`, `/app/plan`, `/app/activity/[type]/[sessionId]`, `/app/progress`, `/app/profile`, `/app/settings` | ✅ | `src/coach/pages/` |
| §2 Coach/admin `/app/coach`, `/app/admin`, `/tenants`, `/packs`, `/usage`, `/audit` — guarded in UI **and** API | ✅ | `Guards.jsx`, `mock-server/handlers/operations.js` |
| §3 Query cache keyed by tenant + pack; cancel in-flight + clear on switch | ✅ | `services/apiClient.js` |
| §3 Auth: cookie session, no tokens in storage, refresh once on 401 then sign out | ✅ | `apiClient.js`, `session.jsx` |
| §3 Optimistic writes only for benign UI; assessment/code/consent/deletion wait for canonical result | ✅ | all write paths |
| §3 Forms mirror server rules; field errors translated; no double submit; drafts preserved | ✅ | `shared/validation.js`, `ui.jsx` |
| §3 Design tokens, AA contrast, visible focus, 44 px targets | ✅ (axe scans in e2e) | `coach.css`, `corporate.css` |
| §3 i18n with fallback user → pack → English, `preferredLanguage` sent to AI | ✅ en + hi | `coach/i18n.js`, `coach/locales/` |
| §4 Onboarding (manifest fields, guardian gate, resume draft, < 3 min) | ✅ | `Onboarding.jsx` |
| §4 Assessment (timer only if timed, autosave w/ monotonic sequence, idempotent submit, immutable result) | ✅ | `AssessmentPages.jsx` |
| §4 Daily plan (≤ daily minutes, refetch on complete/skip, silent reschedule, no shaming copy) | ✅ | `LearnerPages.jsx`, `engine/plan.js` |
| §4 Quiz (API evaluates, cached explanation, no false "submitted" offline) | ✅ | `ActivityPages.jsx` |
| §4 Code (no execution in browser, queue status, hint ladder, solution after hint 3 + explicit request) | ✅ simulated sandbox | `sandbox.js` |
| §4 AI conversation (remaining turns, send blocked while pending, retry without duplicate turn) | ✅ | `ActivityPages.jsx` |
| §4 Voice (consent/permission fallback to text, cap enforced before recording, no audio upload, usage shown) | ✅ browser recognition | `ActivityPages.jsx` |
| §4 Dashboards (formula link, low-confidence badge, coach sees assigned cohorts only, no leaderboards) | ✅ | `learner.jsx`, `StaffPages.jsx` |
| §5 CMS shapes (page, insight, Labs product w/ status vocabulary, media consent, enquiry) | ✅ content module in CMS shape | `corporate/content.js` |
| §6 Envelope, `X-Request-Id`, `Idempotency-Key`, status handling 200–5xx | ✅ | `apiClient.js` |
| §7 Test matrix (e2e critical flows, 360 px + 412 px, keyboard/axe, authorization, analytics) | ✅ 26 Playwright tests, 82 unit/contract tests | `e2e/`, `src/**/*.test.*` |
| §8 Workflows (sign-up/invite, pack activation, assessment interruption, code, consent/deletion, enquiry) | ✅ | |
| §9 Components AppShell, ManifestRenderer (fail closed), AssessmentRunner, PlanList, AIConversation, UsageMeter, DataTableExport | ✅ | `src/coach/components/` |
| §10 Privacy-safe events + redacting logger + error reports | ✅ | `services/observability.js` |
| §11 Field handbook rules | ✅ | `shared/validation.js` |
| §12 State machines | ✅ | `engine/stateMachines.js` |
| §13 SEO (title/description/canonical/OG/H1), sitemap, robots, consent-gated GA4, drafts not indexed | ✅ | `Seo.jsx`, `scripts/generate-seo.mjs`, `analytics.js` |
| Registry D endpoints + E error codes | ✅ all implemented in the mock API, documented in `docs/openapi.yaml` | `mock-server/` |
| Integration gate: shared OpenAPI artifact checked in CI | ✅ test fails if a route is undocumented | `contract.test.js` |

### Developer Specification (engine stories E1–E11 and packs)

| Story | Status in this repo |
|---|---|
| E1 Tenants/roles/isolation + automated cross-tenant test | ✅ (mock API) — 3 tenants, 4 roles, cohorts; isolation tests in `contract.test.js` |
| E2 Onboarding/profile/consent/deletion | ✅ |
| E3 Pack framework: manifest schema, validation, versioning | ✅ validator + admin validate/publish/retire; packs in `packs/` |
| E4 Assessment engine | ✅ timed/untimed, resumable, double-submit safe, per-node report with evidence, retake rules & comparison |
| E5 Mastery (Appendix B formula, confidence, trend) | ✅ `engine/mastery.js` |
| E6 Plan engine | ✅ `engine/plan.js` |
| E7 Activity plug-ins (quiz, code, conversation; P1 lesson, reflection, file review, speaking) | ✅ one lifecycle in `handlers/activities.js` |
| E8 AI gateway (limits, routing, cache, logging, safety, retry → fallback) | ✅ simulated provider in `gateway.js` |
| E9 Dashboards (learner P0, coach P1) | ✅ |
| E10 Localisation & accessibility | ✅ en + hi; larger-text setting |
| E11 Admin usage console (per tenant/pack/feature/day, cache rate, limit hits, budget flags, export) | ✅ |
| Placement pack | ✅ config + seed content (see §3 below) |
| School proof pack | ✅ minor-safe, guardian consent, subject-restricted tutor, 22 adversarial-prompt test |
| Adult English proof pack | ✅ level progress, 10/15/30-min plans, role-play, speaking, shared-device PIN |
| Wellbeing hooks | ✅ `sensitive` safety profile accepted; crisis detection + helpline config in the gateway |

### Blueprint (public site)

Hero copy, three pillars with blueprint headlines/descriptions, Labs focus areas and innovation philosophy, Learning training areas / thinking programmes / methodology, all 7 HR services + approach + audiences, About vision/mission/values, Insights categories, contact form fields and enquiry types, footer content, privacy/terms drafts, credibility guardrails (no unverified products/clients/authors), SEO keyword themes.

## 3. Not done here (out of scope for a frontend repo, or needs the business)

| Item | Why / what's needed |
|---|---|
| Real backend (FastAPI), PostgreSQL + RLS | Separate repo/branch (`origin/database` has the schema). The mock API implements the same contract so the frontend can switch by setting `VITE_API_BASE_URL`. |
| Real LLM calls | Gateway behaviour is real; the provider is a deterministic simulator. Swap `simulate.*` for provider calls server-side. |
| Real code sandbox (Judge0 or equivalent) | Contract forbids execution in the browser; the mock sandbox only simulates verdicts. |
| Content volume (300 questions, 60 problems, 8 interview sets; 60 school Qs; 20 lessons/150 vocab/10 scenarios) | Seed content only (30 / 4 / 3; 15; 5 / 8 / 6). Every item needs subject-expert review. |
| Recorded audio for listening/vocabulary | `audio_ref` fields are `null`; transcripts shown. |
| Native-speaker review of Hindi | Required by spec E10 before pilots. |
| Pilots, surveys, AI evaluation with human raters, usage projections from real data | Process deliverables, not code. |
| Company facts (address, email, phone), founders' photos, verified authors/dates, product screenshots, domains | Render automatically once supplied via env/content (`company`, `insightArticles`, `labsProducts`). |
| Legal approval of privacy/terms | Pages are clearly marked as drafts. |
