# Changelog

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
