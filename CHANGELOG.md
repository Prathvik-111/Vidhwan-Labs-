# Changelog

## Unreleased — demo fixes (Render)

- Fixed: adults adding *Class 10 Maths* were asked for consent again and again (activation demanded guardian
  consent from everyone). Guardian consent now applies only to learners in the pack's minor age bands; minors
  still need it recorded by their organisation.
- Every pack is open to every adult age band; the header pack switcher lists activated packs and "Explore learning
  packs"; existing workspaces are synced to every self-serve pack and the newest pack versions at start-up.
- Coding practice works without Judge0: built-in runner for Python, C++ and Java (demo deploys only; refused in
  production). The app no longer claims "no network" unless it is enforced.
- Admin → Website enquiries: platform admins read and triage contact-form messages (row-level security).
- Notifications: a header bell for learners, coaches and admins (new enquiry, member joined, plan ready,
  results ready).

## [Unreleased]

### Added (2026-12-01)
- **People** page for organisation admins (`/app/admin/people`): invite learners, coaches or admins by email (the mail service sends an invitation with a link) or as a shareable one-time link, optionally straight into a cohort; create cohorts with their packs; add or remove cohort members; see everyone in the organisation. English and Hindi.
- Someone who already has an account (for example a student who signed up on their own) can sign in from an invitation and join the organisation (`POST /invites/{token}/accept`); they keep their personal workspace.
- `GET /cohorts/{id}/members`; the `invite` email template in the mail service.

### Fixed (2026-12-01)
- Invitations to a suspended organisation kept working (lookup, sign-up and accept now refuse them).
- Interview answers over 1000 characters were refused although the app allows 1500; the app accepted 8-9 character passwords the API refused (now 10 everywhere); the admin packs table widened the page on phones.
- Signed-out pages no longer send requests that can only fail with 401.

### Added (2026-11-30, later)
- The whole coach app runs on the real backend (ADR 12): learner home with the app's planner, assessments, quiz/lesson/code/conversation/speaking/reflection activities, resume review, coach console with CSV export, and the admin console (organisations, packs, AI usage, audit log). Migrations 013 (encrypted pack content, partial-credit scores) and 014 (file size follows the pack).
- Placement coding problems carry real hidden tests and Python/Java harnesses for Judge0.
- Changing daily minutes recalculates today's plan, keeping finished work.

### Fixed (2026-11-30, later)
- Real-API builds bundled the mock, including every answer key, hidden test and solution.
- Resume uploads: local uploads always 404'd, S3 uploads never completed, and the API container could not write its upload folder; uploads now go through the API, are scanned and stored encrypted on a persistent volume.
- CORS blocked `PUT` (resume upload, onboarding draft) for split-origin deployments.
- A Two Sum hidden test had two valid answers; the usage meter never counted conversation sessions or speaking time; pages started with failed 401 requests after a reload; system actions showed as "— (—)" in the audit log.

### Added (2026-11-30)
- Coach app design system v3 on its own class namespace (one stylesheet), redesigned learner home, responsive shell (sidebar → icon rail → bottom tabs), readable type (12px floor) on the public website, screenshots of every page in `docs/screenshots/`.
- Backend serves the app contract for sign-in and onboarding (ADR 12): app-format packs (`scripts/load_pack.py ../packs/<id>`), `GET /tenants/{id}/packs`, app manifest projection, `GET /consents`, `/me` fields (`textSize`, `onboardingComplete`, `tenantStatus`, `enabledPacks`, `deletionRequest`), activation `packVersion` / age-band checks; migration 012; `tests/test_app_contract.py`.
- Real-stack test harness (`scripts/real-stack/`): FastAPI + Postgres + mail service + local SMTP sink, driven by Playwright through signup, emailed verification link, emailed OTP sign-in, onboarding, password reset and new-device alert.

### Changed (2026-11-30)
- Brand is **Vidhwan Labs** across the app, emails, PWA manifest and public website (legal name configurable with `VITE_COMPANY_LEGAL_NAME`).
- AI gateway models: Groq retired the Llama 3.x models; now `openai/gpt-oss-20b` / `openai/gpt-oss-120b` with `AI_REASONING_EFFORT=low` (verified live).
- Self-signup users are learners in their personal workspace (were its tenant admin).

### Fixed (2026-11-30)
- The app never authenticated against the real API (no bearer token); every signed-in call failed.
- Signup returned 500 (interval parameters), the API failed to import on Python < 3.14, cache refresh lacked a grant (migration 011).
- Progress page crashed when opened before the pack manifest loaded; onboarding language choice reverted when the manifest arrived late; phone tab bar wrapped; duplicate "(optional)" on pack fields.
- Groq `json_validate_failed` was treated as an outage (tripping the circuit breaker) instead of invalid output.

### Added
- Email verification on signup (link, resend, 24 h expiry), sign-in with an emailed 6-digit code, password reset emails with a real link, and new-browser login alerts.
- `mail-service/`: internal Nodemailer service with signed requests, escaped templates, link allow-list, Dockerfile, k8s manifest + NetworkPolicy.
- Migration `010_email_auth.sql` (existing users grandfathered as verified).
- Frontend: check-your-email screen, `/verify-email`, `/login/code`, unverified-account handling on login, resend cooldowns, mock-mode demo inbox; English + Hindi; Playwright journeys on desktop and 360/412 px phones.
- AI gateway: Groq configuration, per-feature model tiers and token ceilings, cheap-first escalation, strong-model outage fallback, per-tier pricing, input redaction (email/phone/Aadhaar/PAN), prompt-leak canary, output scrubbing.

### Fixed
- Interview chat and resume review sent learner contact details to the AI provider unredacted, and inserted learner text into prompts without fencing it as untrusted data.
- Password-reset request had no rate limit; now limited per IP and per address.
- Frontend signup assumed a session was created at signup, which the real backend never did.

### Changed
- SMTP settings moved from the backend to the mail service (`SMTP_*` removed from backend config; `MAIL_SERVICE_URL`, `MAIL_SERVICE_SECRET`, `APP_PUBLIC_URL` added).
- `POST /auth/signup` returns `{"status": "verification_required" | "registered"}`; see ADR 8.

## [1.1.0] — 2026-11-29

### Fixed
- App crashed on load (`ArrowUpRight` undefined) and the uncommitted rewrite had broken the approved design; restored the committed UI as the base.
- API client: refresh hit the wrong URL, error codes were overwritten by HTTP status, idempotency keys changed on retry, no tenant header.
- PWA manifest referenced icons that did not exist; CI workflow YAML was invalid.
- Contact form helper text below AA contrast.

### Added — coach PWA (Frontend Contract + Developer Spec)
- Real screens for every contract route: auth (login, signup, forgot/reset, invite), onboarding with manifest-driven fields and guardian consent, assessment runner (timer, autosave with sequence, offline queue, idempotent submit, immutable result), daily plan, practice, quiz, lesson, code (sandbox job states, hint ladder, gated solution), AI conversation (interview / role-play / tutor), speaking (browser recognition, capped, text fallback), reflection, resume review (upload state machine), progress (formula + confidence), profile, settings (language, text size, goal/time, consents with impact, shared-device PIN, typed-confirmation deletion), coach dashboard, admin overview / tenants / packs / usage / audit.
- Session + tenant/pack context, scoped query cache, role-aware AppShell with offline banner and unsaved-work confirmation.
- English + Hindi translations for all coach UI; key-coverage test.
- Full pack files for Placement, School (minor-safe) and Adult English; deterministic engine (mastery, readiness, level progress, plan, manifest validation, state machines, safety).
- In-browser mock implementation of the `/api/v1` contract incl. AI gateway and simulated sandbox; `docs/openapi.yaml` generated from it.
- Separate `corporate` and `coach` build targets.

### Added — corporate site (Blueprint)
- Blueprint copy for hero, pillars, Learning, HR (7 services, approach, audiences), About (vision, mission, values), footer.
- Vidhwan Labs brand space: about, products (status vocabulary), product template page, projects, institutions.
- Insight article pages with share links; sample content marked noindex.
- Enquiry form with phone, organisation, five enquiry types, privacy acknowledgement, honeypot and neutral responses.
- Per-route SEO (title, description, canonical, Open Graph), generated sitemap/robots, consent-gated GA4, 404 page.

### Tests & docs
- 82 unit/contract/component tests, 26 Playwright tests (desktop, 360 px, 412 px, axe).
- Gap analysis, architecture, pack authoring guide, engine gap report, test plan, deployment, decisions.
