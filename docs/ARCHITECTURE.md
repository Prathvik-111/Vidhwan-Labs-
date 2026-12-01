# Architecture

```mermaid
flowchart LR
  subgraph Corporate["corporate-web (public)"]
    Site[Pages + CMS content] --> Enq[Enquiry client]
    Site --> GA[GA4 - after consent only]
  end
  subgraph Coach["coach-pwa (authenticated)"]
    UI[Screens] --> Session[Session + tenant/pack context]
    UI --> Client[apiClient: request id, tenant, idempotency, refresh-once]
    Session --> Client
  end
  Enq -->|POST /public/enquiries| EnquiryAPI[(Enquiry API - separate DB)]
  Client -->|/api/v1| Backend[(Coaching API)]
  Backend --> Engine[Deterministic engine: mastery, plans, limits]
  Backend --> Gateway[AI gateway: safety, limits, cache, routing, logs]
  Backend --> Sandbox[Isolated code sandbox]
  Client -. "VITE_API_BASE_URL empty" .-> Mock[In-browser mock API = same contract]
```

## Boundaries

- **Corporate ↔ coach:** separate builds; the corporate bundle contains no coach code and never calls `/api/v1`. It links out to `VITE_COACH_APP_URL`. Enquiries go to a narrow public endpoint with its own store (contract §1).
- **Engine ↔ packs:** everything audience-specific lives in `packs/<id>/` (taxonomy, questions, scoring weights, plan templates, limits, prompts, labels, consent). The engine reads configuration only (spec §2 principle 1).
- **Rules first, AI second:** correctness, scores, plans and limits are computed by `engine/` from data. The AI gateway only explains, hints, coaches and rubric-scores, and its output is schema-validated before use.

## State contract (contract §3)

| Concern | Implementation |
|---|---|
| Server state | `useApiQuery(key, path)` caches by `tenantId|packId|key`. `setApiContext()` aborts tenant-scoped in-flight requests and clears the cache on tenant/pack switch. |
| Auth | Session lives in an httpOnly cookie on the backend. The client never stores tokens. 401 → one `POST /auth/refresh` (single flight) → retry once → local sign-out. |
| Writes | `Idempotency-Key` on every write; the same key is reused when retrying the same submit (assessment, code, enquiry). Assessment answers carry a monotonic `clientSequence`. |
| Drafts | Assessment answers queue in `sessionStorage` while offline and drain on reconnect. Code and enquiry drafts are kept locally; nothing sensitive (passwords, consent state) is stored. |
| Unsaved work | Screens register drafts with `useUnsavedDraft`; switching tenant/pack asks first. |

## Permission matrix (spec E1)

| Permission | learner | coach | tenant_admin | platform_admin |
|---|:-:|:-:|:-:|:-:|
| Own learning data | ✓ | – | – | – |
| Coach dashboard / cohort summary | – | assigned cohorts | all cohorts in tenant | – |
| Cohort CSV export | – | assigned | ✓ | – |
| Admin console, usage, audit | – | – | own tenant | all tenants (audited) |
| Enable/disable packs for a tenant | – | – | own tenant | ✓ |
| Publish/retire pack versions, suspend tenants | – | – | – | ✓ |

Source of truth: `src/shared/permissions.js` (UI hides controls) and the handlers (API enforces). Cross-tenant and unassigned-cohort requests return `404 NOT_FOUND` so existence isn't revealed. Coaches never receive learner emails. Support flags never use personal attributes.

## Localisation (spec E10)

- All coach-app text is in `src/coach/locales/{en,hi}.json`. A test fails if any key used in code is missing, or if Hindi and English key sets differ. **Adding a language = add a JSON file + native-speaker review** (and list it in `SUPPORTED_LOCALES`).
- Pack text (taxonomy, goals, labels, lessons) carries per-language translations in the pack files.
- Fallback order: user preference → pack default → English. `preferredLanguage` is sent with AI turns; a language change applies to future turns.
- `<html lang dir>` is set from the active locale (RTL-ready).
- The corporate site is English content from the blueprint (CMS-led).

## AI usage control (spec §10)

| Control | Where |
|---|---|
| Per-learner daily limits per feature | `ai_limits_per_day` in each manifest; enforced before any provider call; `429 RATE_LIMITED` with `Retry-After` |
| Tenant monthly budget | `tenant.settings.budgetMonthlyMicros`; hard stop `429 QUOTA_EXCEEDED`; admin flags `at_risk` when projected over |
| Model routing | `prompts.json` `model_tier` → `MODEL_ROUTING` (economy vs standard) |
| Caching | Reusable outputs (quiz explanations, hint levels) cached per pack + prompt version; hit rate reported |
| Logging | Every call: tenant, pack, feature, model, tokens, cost (integer micro-USD), cached, latency, pseudonymous learner id |
| Safety | Crisis detection first (human-directed response even when limits are hit), prompt-injection redirect, minor-safe scope + contact blocking, PII redaction, output schema + HTML checks |
| Fallback | One retry, then `503 AI_UNAVAILABLE`; the learner's text is kept and the retry reuses the same `clientTurnId` |
| Speech | Browser recognition only; audio never uploaded; seconds capped per attempt and per day |
