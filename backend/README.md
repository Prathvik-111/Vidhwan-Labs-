# Vidhwan Coaching Platform: Backend (Phase 1)

FastAPI + PostgreSQL implementation of the **Backend/API Contract**, aligned with the Database and Frontend contracts.
One engine, many packs: nothing audience-specific is in the code; Placement is just `packs/placement_engineering/`.

## Quick start
```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env                       # then fill secrets (commands are inside the file)
docker compose up -d                       # local Postgres (or use your Supabase/Postgres URL)
python scripts/migrate.py                  # schema + RLS + restricted app role (uses OWNER_DATABASE_URL)
python scripts/create_platform_admin.py you@example.com
python scripts/load_pack.py packs/placement_engineering          # add --dry-run to only validate
uvicorn app.main:app --reload              # docs at http://localhost:8000/docs (disabled when ENV=production)
pytest                                     # needs the migrated database; 52 tests
```

## Module map (where each contract section lives)
| Module | Folder | Implements |
|---|---|---|
| Core | `app/core/` | envelopes, error registry, request id, idempotency, rate limit, RLS transactions, auth context, crypto |
| Auth + users | `app/modules/auth`, `users` | signup/login/refresh/logout, `/me`, consents, `DELETE /me` |
| Tenancy | `app/modules/tenants` | tenants, cohorts, members, invites, enable packs, audit feed |
| Packs | `app/modules/packs` | manifest schema, **pack loader** (`manifest.py`), publish (`service.py`), activation |
| Learning | `app/modules/learning` | assessments, mastery, readiness, **plan engine** (`planner.py`), progress |
| AI gateway | `app/modules/gateway` | limits, cache, validation, fallback, usage console, explanation endpoint |
| Schema | `migrations/001_init.sql` | tables, RLS policies, grants, partitions |

Pure logic (`mastery.py`, `planner.py`, `manifest.py`) has no database/AI dependency, so it is fast to test and easy to read.

## Security model (and why)
- **RLS is the real wall.** Every request runs in one transaction with `app.tenant_id / actor_id / role` set via `set_config(..., true)`. Policies compare `tenant_id` to it. The app role is not the owner and has no `BYPASSRLS`; tests talk to Postgres directly and prove cross-tenant reads/writes fail.
- **Tenant comes from verified membership**, never the body. `X-Tenant-Id` is only a hint checked against memberships; unknown and foreign tenants both return 404.
- **Composite foreign keys** `(tenant_id, id)` make cross-tenant links impossible even for buggy code.
- **Append-only history by privilege**: the app role has no UPDATE/DELETE on `audit_events`, `ai_usage_logs`, `attempts`, `consents`. Published pack versions are immutable via trigger.
- **Auth**: argon2id, 15-min JWT bound to a server-side session (logout/deletion revoke instantly), refresh token in an httpOnly SameSite=Strict cookie, rotation with **reuse detection** (replayed old token kills the session). Login/signup rate limits. Signup never reveals whether an email exists.
- **Answers never leave the server**: keys are Fernet-encrypted at rest, never selected into learner responses; explanations unlock only after submit.
- **Idempotency** on state-changing writes; `UNIQUE(assessment_id, question_id)` makes double scoring impossible at the DB level.
- **Key rotation**: `DATA_ENCRYPTION_KEY` accepts several comma-separated keys (first encrypts, all decrypt). Never lose the key: stored answer keys cannot be read without it.
- Opaque 500s (request id only), body-size cap, CSP/HSTS/nosniff headers, no secrets in code.

## AI gateway (cost-efficient by construction)
Order: pack-written explanation (free) → shared PostgreSQL cache (free) → atomic quota reservation → provider call with **no DB transaction held** → JSON schema + forbidden-claim validation (retry once) → reconcile real cost, cache, log. Failure releases the reservation and returns a safe fallback; 5 consecutive provider errors open a 30s **per-process** circuit breaker. Limits come from the pack manifest (overridable per tenant); budgets from tenant settings. No Redis needed: counters are atomic upserts in Postgres. Cache entries expire after 30 days by default (`AI_CACHE_TTL_SECONDS`) and `scripts/maintenance.py` removes them in bounded batches.

## Code sandbox
Set `JUDGE0_BASE_URL` and optionally `JUDGE0_API_KEY` to enable code submissions. The learner activity
loads version-bound challenges from `coding_problems.json`; `run` checks visible examples and `submit`
checks the pack test suite. Results are asynchronous and polled at `/api/v1/code-jobs/{id}`. Source,
private tests, harnesses and Judge0 tokens are encrypted at rest; hidden inputs and expected outputs
are not returned to learners. `JUDGE0_LANGUAGE_IDS` must match the configured Judge0 instance.
`JUDGE0_PARALLEL_TESTS` bounds simultaneous submissions and polls per API process, while the CPU and
memory settings bound each execution. The legacy `POST /api/v1/code/submissions` endpoint is also
available and requires an active profile and a node in that pack.

The Placement pack's four challenges are staging examples and have not been subject-expert reviewed.
No Judge0 service is configured in this workspace, so real execution and capacity have not been verified.
Job dispatch currently starts in the API request after the job is stored; add a separate durable worker
and recovery/lease handling before relying on this flow for production workloads.

## API (36 endpoints; full schema at `/docs`)
Auth `POST /auth/{signup,login,refresh,logout}` | Profile `GET/PATCH/DELETE /me`, `POST /consents` | Tenancy `GET/POST /tenants`, `GET/PATCH /tenants/{id}`, cohorts, members, invites, `POST /tenants/{id}/packs`, `GET /admin/audit-events` | Packs `GET /packs`, `GET /packs/{id}/versions`, `POST /admin/packs/{validate,publish}`, `POST /learners/me/packs/{id}/activate` | Learning `POST/GET /assessments`, `PATCH .../answers/{item}`, `POST .../submit`, `POST .../items/{item}/explanation`, `GET /mastery`, `GET /progress`, `POST /plans/generate`, `GET /plans/today`, `PATCH /plan-items/{id}` | Ops `GET /admin/usage`, `/healthz`, `/readyz`.

## Decisions to confirm with the team lead (deviations / additions)
1. **Signup returns `201 {"status":"registered"}` with no session** for new *and* existing emails (contract says "201 user/session" *and* "never reveal duplicate email"; both cannot hold). Client calls `/auth/login` next.
2. **Added routes the contract implies but does not list**: `POST /tenants/{id}/invites`, `GET /tenants/{id}/members`, `POST /tenants/{id}/packs`, `POST /consents`, `POST /assessments/{id}/items/{item}/explanation`.
3. **Taxonomy is a nested tree** in the manifest (Appendix A is illustrative); cycles are impossible by construction.
4. **Tenant admins get aggregates, not raw learner progress** (matrix says "aggregate / as policy"); coaches see only learners sharing a cohort, enforced in the DB policy on `learner_pack_profiles`.
5. **Pack upgrade = new learner profile per pack version** (per DB contract); carrying mastery across versions is a future explicit migration job (node codes are stable, so it is possible).
6. Personal workspace owner has role `tenant_admin` (one role per tenant) and can still learn.
7. `PATCH /me` accepts `ageBand` from a fixed list until manifests define it.

## Implemented platform capabilities
Code activity and Judge0 sandbox | AI interview/role-play conversations | password reset with SMTP delivery |
coach dashboard and CSV/PDF exports | encrypted resume/file uploads and guarded AI review | deletion worker |
speech usage | lessons | School and Adult English pack configurations | public corporate enquiries |
partitioned audit history | downstream learner RLS policies.

## Contract-aligned route coverage
Canonical contract routes for password reset, quiz/code/conversation activities, signed file upload lifecycle,
resume review, coach exports and public enquiries are registered; legacy routes remain for compatibility.

## Frontend and database branch alignment
The frontend `Frontend`, database `database`, and contract `db-schema-contract` branches are integrated as reference
implementations. Backend compatibility includes frontend auth aliases, manifest/packs routes, onboarding draft storage,
activity sessions, PIN/deletion challenge, consent revoke, file lifecycle, export jobs and admin route aliases.
Apply migration `005_frontend_contract_alignment.sql` before deploying code that exposes these routes.

## Production operations
See [PRODUCTION_RUNBOOK.md](PRODUCTION_RUNBOOK.md) for secret gates, migrations, S3 uploads, malware scanning,
PDF extraction, backups, monitoring and usage reconciliation.

## What the frontend developer needs from this backend
Send `Authorization: Bearer`, `X-Tenant-Id` (from `/me` memberships), `X-Request-Id`, and `Idempotency-Key` on writes (assessment start/submit, activate, consents, cohorts, publish, delete). Branch on `error.code`, never message text. Access token lives in memory; refresh uses the httpOnly cookie (`credentials: "include"`). Timestamps are UTC `...Z`; plan dates are learner-local `YYYY-MM-DD`.

## Operations
- Cron `python scripts/maintenance.py` daily (purges old idempotency keys/rate limits/sessions, expires assessments, creates AI-log partitions).
- Behind a proxy: `uvicorn --proxy-headers --forwarded-allow-ips=<proxy ip>` so rate limits use real client IPs.
- Supabase pooler (transaction mode): set `DB_STATEMENT_CACHE_SIZE=0`.
- Production: `ENV=production`, `COOKIE_SECURE=true`, HTTPS only, secrets from a secrets manager, rotate `JWT_SECRET` via deploy.
