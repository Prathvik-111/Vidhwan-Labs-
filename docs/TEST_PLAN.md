# Test plan (contract §7, spec §12.2)

| Layer | Suite | What it proves |
|---|---|---|
| Engine | `src/mock-server/engine/engine.test.js` | Appendix B mastery formula, confidence thresholds, readiness weights, level progress, plan ≤ daily minutes for every template of every pack, weakest-first + quiet rescheduling, profile-timezone dates, manifest validation fails closed, learner projection has no secrets, state machines, **22 adversarial prompts** for the minor-safe tutor, crisis detection (en/hi), PII redaction, output validation |
| API contract | `src/mock-server/contract.test.js` | Real `apiClient` against the API: generic login errors + lockout, non-enumerating signup, refresh-once, PATCH null/unknown/read-only rules, **cross-tenant denial**, other-learner denial, unassigned coach denial, role denial, tenant-admin scope, assessment sequence/stale write/submit-once/idempotent replay/expiry, idempotency-key reuse, plan transitions + versions, quiz key-based evaluation + cache, hint limits with Retry-After, solution gating, no hidden tests leaked, conversation replay/injection/outage retry, crisis escalation, guardian consent gate, audit cursor, usage aggregates, enquiry honeypot neutrality, deletion challenge + sign-out, OpenAPI covers every route |
| i18n | `src/coach/i18n.test.js` | Every key used exists; en and hi have identical keys; every API error/status code has a message |
| Components | `src/coach/components.test.jsx` | ManifestRenderer renders per locale and fails closed; permission matrix; error banner by code with request id and Retry-After; log redaction |
| E2E (Playwright) | `e2e/*.spec.js` | Dashboard, quiz, assessment resume + submit, coding queue + hints, interview conversation, AI-outage retry, learner forbidden on staff routes, deletion, Hindi onboarding, minor guardian gate, coach cohort scope + CSV export, usage console, tenant-admin scope, corporate SEO/H1, consent-gated analytics, enquiry flow, Labs status, noindex for samples/404, axe scans. `@mobile` tests also run at **360 px and 412 px** with a no-horizontal-scroll check |

Run: `npm test` and `npm run test:e2e` (CI runs both).

Manual checks still required before pilot: screen-reader pass (forms, timers, dialogs, charts), 200% zoom, slow-3G profile, keyboard-only walkthrough, native-speaker review of Hindi, real-device low-end Android test.
