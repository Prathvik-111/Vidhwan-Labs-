# Vidhwan Techno Solutions — corporate website + AI coaching PWA

Frontend for two independently deployable apps, built to the **Vidhwan Frontend Contract**, the **Website Blueprint** and the **Multi-Purpose AI Coaching Platform Developer Specification v2.0**:

| App | What it is | Build |
|---|---|---|
| **corporate-web** | Public, content-led company site (Home, About, Vidhwan Labs, Learning, HR Consulting, Insights, Contact, legal) | `npm run build:corporate` → `dist/corporate` |
| **coach-pwa** | Authenticated, multi-tenant coaching app (learner, coach, tenant admin, platform admin), installable PWA | `npm run build:coach` → `dist/coach` |

`npm run dev` serves both on one origin for local work. See [`docs/GAP_ANALYSIS.md`](docs/GAP_ANALYSIS.md) for what each spec requires and where it is implemented.

## Quick start

```bash
npm install
npm run dev            # http://localhost:5173  (corporate at /, coach app at /login and /app)
```

With `VITE_API_BASE_URL` empty, the coach app talks to an **in-browser mock API** that implements the full `/api/v1` contract (tenancy, roles, idempotency, state machines, AI gateway limits, error codes). Data is seeded and kept in your browser's localStorage; clear site data to reset.

### Demo accounts (mock mode only — password `Demo@2026`)

| Email | Role / scenario |
|---|---|
| `learner@demo.test` | Placement learner with history (college tenant, Batch A) |
| `coach@demo.test` | Coach assigned to Batch A only |
| `admin@demo.test` | College tenant admin |
| `platform@demo.test` | Platform admin (all tenants, demo outage toggles in Settings) |
| `student@school.test` | School learner, not yet onboarded — needs guardian consent |
| `teacher@school.test` | School subject teacher |
| `english@ngo.test` | Adult English learner, not yet onboarded (try Hindi) |
| `mentor@ngo.test` | NGO mentor |

Invite link: `/invite/welcome-college-2026` · Reset link: `/reset-password?token=demo-reset-token`

## Scripts

| Command | Does |
|---|---|
| `npm run dev` / `dev:corporate` / `dev:coach` | Dev server for both / one target |
| `npm run build` / `build:corporate` / `build:coach` | Production builds (sitemap + robots generated first) |
| `npm run lint` | ESLint |
| `npm test` | Unit, component, i18n-coverage and API contract tests (Vitest) |
| `npm run test:e2e` | Playwright: critical flows, authorization, 360 px / 412 px phones, axe scans |
| `npm run check` | lint + test + build |
| `node scripts/generate-openapi.mjs` | Regenerate `docs/openapi.yaml` from the implemented routes |

## Configuration (`.env`, see `.env.example`)

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Coaching backend base URL. Empty = mock API. |
| `VITE_ENQUIRY_API_URL` | Public enquiry endpoint for the corporate site. Defaults to `/api/v1/public/enquiries`; set an absolute URL when the API is hosted separately. |
| `VITE_SITE_URL` | Canonical corporate origin (canonical tags, OG, sitemap). |
| `VITE_COACH_APP_URL` | Where the corporate site sends "Login / Sign up" (separate deployment). |
| `VITE_CORPORATE_URL` | Where the coach app links back to. |
| `VITE_GA_MEASUREMENT_ID` | GA4 ID — corporate only, loaded **only after consent**. |
| `VITE_COMPANY_ADDRESS` / `_EMAIL` / `_PHONE` | Shown only once set (confirmed details). |
| `VITE_RELEASE` | Release tag attached to error reports. |

## Project layout

```text
packs/                     Pack files (manifest, content, prompts) — one folder per audience
  placement/  school/  adult_english/
src/
  App.jsx                  Chooses corporate vs coach (build target or path)
  corporate/               Public site: site.jsx (original design), pages.jsx, content.js (CMS shape),
                           EnquiryForm, Seo, consent-gated analytics
  coach/                   Coaching PWA: CoachApp routes, state/ (session, query hooks), components/
                           (AppShell, ManifestRenderer, PlanList, UsageMeter, DataTableExport…),
                           pages/, locales/ (en, hi), coach.css
  services/                apiClient (contract §6), observability (redacting logger, events)
  shared/                  validation rules + permission matrix shared by UI and API
  mock-server/             In-browser /api/v1: handlers/, engine/ (mastery, plan, manifest,
                           state machines, safety), gateway (AI), sandbox (simulated)
e2e/                       Playwright specs
docs/                      Gap analysis, architecture, pack authoring, OpenAPI, decisions, tests
scripts/                   SEO + OpenAPI generators
```

## Connecting the real backend

Set `VITE_API_BASE_URL`. The client sends `X-Request-Id`, `X-Tenant-Id`, `Idempotency-Key`, uses `credentials: "include"` (httpOnly cookies) and expects the envelopes in [`docs/openapi.yaml`](docs/openapi.yaml). The mock-server engine (`src/mock-server/engine`) is the reference implementation of the deterministic rules the backend must own — scoring, plans, limits, safety pre-checks.

## Documentation

- [Gap analysis](docs/GAP_ANALYSIS.md) — spec → implementation map, and what's still needed from the business
- [Architecture](docs/ARCHITECTURE.md) — boundaries, state contract, permissions, localisation, AI usage controls
- [Pack authoring guide](docs/PACK_AUTHORING.md) — schema + Appendix F checklist
- [Engine gap report](docs/ENGINE_GAP_REPORT.md) — zero-code-change test results for School and Adult English
- [Test plan](docs/TEST_PLAN.md) · [Deployment](docs/DEPLOYMENT.md) · [Decisions](docs/DECISIONS.md) · [API contract](docs/openapi.yaml)
