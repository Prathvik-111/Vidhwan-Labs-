# Changelog
## [Unreleased]
### Security and operations hardening
- Production startup now rejects placeholder/duplicate secrets, invalid Fernet keys, non-HTTPS CORS origins, and incomplete AI provider configuration.
- PostgreSQL backups stream directly through age encryption and fail closed without an encryption recipient; migration, maintenance and backup scripts load the project `.env`.
- Added focused production-settings and encrypted-backup tests and documented encrypted restore verification.

### Added (Phase 1: backend foundation)
- Core: config, error/success envelopes, request ids, security headers, idempotency keys, Postgres rate limiter, RLS-aware transactions.
- Auth: signup (non-enumerating), login, rotating refresh tokens with reuse detection, logout, `/me`, consents, deletion request.
- Tenancy: tenants, cohorts, members, invites, pack enablement, audit feed. Row-level security + composite tenant FKs.
- Packs: manifest schema, pack loader/validator, immutable versions, learner activation.
- Learning: assessments (autosave, atomic submit), mastery, readiness, plan engine, plan-item transitions.
- AI gateway: shared cache, atomic quota/budget reservation, validation, fallback, circuit breaker, usage console API.
- 52 automated tests (unit + integration against real Postgres).

### Added (sandbox)
- Judge0-compatible code submission endpoint with encrypted source storage, RLS, idempotency and code activity attempts.

### Added (platform completion)
- Password reset flow, AI interviews, coach dashboard exports, lesson and speech APIs, learner file/resume review,
  public corporate enquiries, partitioned audit history, account-deletion maintenance worker and School/Adult English packs.
- Contract alignment: canonical quiz/code/conversation routes, password reset aliases, signed upload lifecycle,
  resume-review route, coach export routes and versioned public enquiry route.
- Frontend/database branch alignment: auth aliases, onboarding drafts, PIN/deletion challenge, consent revoke,
  manifest and learner-pack routes, activity session routes, export jobs and frontend/admin route aliases.
- Production infrastructure adapters: S3 signed storage, ClamAV/HTTP malware scanning, PDF extraction,
  SMTP configuration, Judge0 readiness checks, Prometheus-style metrics, usage reconciliation and backup tooling.
