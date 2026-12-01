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
