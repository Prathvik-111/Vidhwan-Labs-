# Architectural decisions

## ADR 1 — Keep Vite + React (not Next.js)
**Status:** accepted. The contract allows "Next.js / React applications or workspaces". The existing design is a Vite SPA. Two build targets (`--mode corporate|coach`) give independent deployables without a rewrite. Trade-off: SEO relies on client rendering plus Helmet tags; if search indexing of the corporate site proves weak, pre-render the public routes (e.g. `vite-plugin-prerender`) or move corporate-web to Next.js — the components are framework-agnostic React.

## ADR 2 — Restore the committed design, discard the broken working-tree rewrite
**Status:** accepted. The uncommitted `App.jsx` crashed on load and no longer matched `index.css`. The committed version (`ecaca2a`) is the approved design; all new screens reuse its `platform-*` classes and tokens.

## ADR 3 — Mock API as a `fetch` implementation
**Status:** accepted. The real `apiClient` runs unchanged against `mockFetch`, so headers, refresh, idempotency and error mapping are tested for real. The mock is loaded via dynamic import only when `VITE_API_BASE_URL` is empty and is excluded from the service-worker precache.

## ADR 4 — Cookie sessions only
**Status:** accepted. No tokens in localStorage/sessionStorage (contract §3). localStorage holds only UI preferences (active tenant/pack, analytics choice). The mock simulates the cookie in sessionStorage for demo purposes only.

## ADR 5 — Deterministic simulated AI provider in the mock
**Status:** accepted. Gateway behaviour (limits, budget, cache, safety, logging, fallback) is real; outputs come from a deterministic simulator grounded in pack content, labelled "simulated" in the UI. Replace with provider calls server-side.

## ADR 6 — Browser speech recognition only
**Status:** accepted (spec §6.4). No audio leaves the device; seconds are capped per attempt and per day; text input is always available.

## ADR 7 — Corporate content in a CMS-shaped module
**Status:** accepted. `src/corporate/content.js` mirrors the CMS contract (status vocabulary, nullable authors/dates, media consent) so a headless CMS can replace it without touching components. Unverified facts stay `null` and are not rendered.

## ADR 8 — Email verification before first sign-in (contract deviation, needs sign-off)
**Status:** accepted by product owner; contract update pending. Backend API contract §5 / registry D say `POST /auth/signup` returns "201 user/session". Signup now returns `201 {"status": "verification_required"}` with no session, and `POST /auth/login` returns `403 EMAIL_NOT_VERIFIED` until the emailed link is opened. Reasons: prevents accounts on addresses the signer doesn't own, and makes password reset / login alerts trustworthy. Safeguards: the response depends only on the request (never on whether the email exists); `EMAIL_NOT_VERIFIED` is only returned after a correct password; accounts created before migration `010` are grandfathered; an invite pinned to the email, a password reset, or a sign-in code all count as proof of the address. `EMAIL_NOT_VERIFIED` is a new error code and must be added to the shared registry. Set `REQUIRE_EMAIL_VERIFICATION=false` to restore the contract behaviour.

## ADR 9 — Nodemailer in a separate internal service
**Status:** accepted. The API is Python; Nodemailer is Node. `mail-service/` is a small HTTP service the API calls with HMAC-signed requests (timestamped, 5-minute window). It owns the SMTP credentials and the email templates, validates every link against `MAIL_LINK_ORIGINS`, escapes all values, and logs no addresses, codes or links. It is never exposed publicly (k8s NetworkPolicy admits only API pods). The API queues sends in the background so responses don't reveal account existence through timing.

## ADR 10 — Sign-in codes and login alerts
**Status:** accepted. 6-digit codes expire after 10 minutes, are single-use, burn after 5 wrong attempts, and are stored as HMACs keyed by a server secret (a plain hash of a 6-digit code is trivially reversible). New-device detection uses a random httpOnly `device_id` cookie, not IP address (mobile IPs change constantly and would spam alerts). The first browser an account uses never triggers an alert.

## ADR 11 — AI: cheap model first, guardrails on both sides
**Status:** accepted. Provider: Groq (OpenAI-compatible endpoint), named in the developer spec's list of economical LLM APIs. `FEATURE_POLICY` in `gateway/service.py` fixes each feature's tier and token ceilings server-side: explanations, hints and interview turns run on the small model (`openai/gpt-oss-20b`) and escalate to the large one (`openai/gpt-oss-120b`) only when the small model's output fails validation; resume review starts on the large model. If the large model is rate-limited, the call degrades to the small one. Per-tier prices (`AI_COST_PER_1K_*_STRONG`) keep budgets accurate. Guardrails (`gateway/guardrails.py`): identifiers (email, phone, Aadhaar, PAN) are stripped before text leaves the server, learner text is fenced and defanged, a per-call canary detects system-prompt leaks, and outputs are checked for guarantee claims and scrubbed of emails (and links for minors). Failed calls still count their real token cost against the tenant budget, because the provider bills them.

_Update 2026-11-30:_ Groq retired the Llama 3.x models originally chosen (verified against `GET /openai/v1/models`). gpt-oss models reason before answering, so the provider sends `reasoning_effort` (`AI_REASONING_EFFORT=low`), which keeps every feature inside its token ceiling (measured: hints 70-80 tokens of 150, resume review 170-200 of 700). Groq's `400 json_validate_failed` (model output not valid JSON) is treated as invalid output and escalates, not as an outage that trips the circuit breaker.

## ADR 12 — The backend serves the coach app's contract; app-format packs are canonical
**Status:** accepted by product owner (2026-11-30). The coach app and the FastAPI backend were built separately: the app (and all its tests) ran only against its in-browser mock, whose routes and response shapes differ from the backend's on most endpoints, and the two used different pack formats (app JSON `packs/<id>/` vs backend YAML `backend/packs/<id>/`). Decision: the backend adopts the app's contract (`docs/openapi.yaml`; the mock handlers in `src/mock-server/handlers/` are the reference for response shapes), keeping its database, RLS, budgets and security.
- **Packs:** the app format is the authoring format. `scripts/load_pack.py ../packs/<id>` converts it with `app/modules/packs/app_format.py` into the backend `Manifest` (so the existing engines keep working) and stores the original as `pack_versions.app_manifest_json` (immutable, migration 012), which `GET /packs/{id}/manifest` projects for the app. Lossy internal mappings are documented in `app_format.py` (e.g. `mastery_overview` → equal-weight readiness internally; minor-safe packs never get open AI conversation in the backend activity list). The YAML packs remain loadable but are deprecated; do not publish a YAML and an app pack with the same `pack_id`.
- **Self-signup:** a personal workspace member is a `learner` (was `tenant_admin`), and the packs in `PERSONAL_WORKSPACE_PACKS` are enabled for it. Organisation admins come from invites.
- **Consent names:** the app's `profile` consent is stored as the backend's `learner` consent.
- **Guardian consent (open question for the owner):** the app lets a guardian confirm on the learner's device; the backend only accepts guardian consent recorded by an organisation admin with evidence. The stricter backend rule is kept until a decision on verifiable parental consent (DPDP Act) is made, so a minor cannot yet finish onboarding unaided.
- **Auth transport:** the app sends the access token as `Authorization: Bearer`, kept in memory only; reloads recover it through the httpOnly refresh cookie.
- **Status:** all four slices are done and verified on the real stack (FastAPI + Postgres + mail service, browser-driven): auth and onboarding; home (progress, the app's planner ported to `appapi/engine.py`, plan items, usage); assessments; every activity (quiz, lesson, code, conversation, speaking, reflection); resume review; coach and admin consoles. The contract lives in `backend/app/modules/appapi/` and is registered before the older routers, which still serve legacy YAML-pack sessions.
- **Pack content** (questions with answer keys, lessons, coding problems with hidden tests and Python, Java and C++17 harnesses, interview sets, prompts) is stored encrypted in `pack_versions.app_content_encrypted` (migration 013). Versions published before that are filled in once by `load_pack.py`; after that it is immutable. Change content by publishing a new version.
- **AI:** every AI step goes through the gateway with the pack's own prompt and daily limit (`AIRequest.limit_key`), and falls back to a deterministic, content-grounded answer when no provider is configured or a call fails, so the app works without AI. Learner text passes the app's safety checks first (crisis escalation, injection/abuse redirect, minor-safe contact blocking, tutor topic scope). Model output is also checked deterministically where a wrong claim would mislead (resume review never reports present skills or removed contact details as missing; hints never go beyond the authored hint).
- **Code execution** needs a Judge0 instance (`JUDGE0_BASE_URL`, optional `JUDGE0_API_KEY` for RapidAPI). Without one, run/submit report `unavailable` (retryable), never a wrong answer. The judging path is tested by executing every reference solution against its hidden tests; a live Judge0 call has not been verified yet.
- **Exports** are small CSVs built at request time, stored encrypted, and returned inline (`data:` URL) only to the person who asked, so a download never needs a bearer token in a link.
- **Builds:** a coach build with `VITE_API_BASE_URL` set contains no mock and no pack content (answer keys never reach the browser). A demo build without it does, by design.
- **Open for the owner:** guardian consent policy (above); verify AI prices; legal company name; a Judge0 instance for production.
