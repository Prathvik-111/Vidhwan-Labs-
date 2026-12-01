# Deployment

## Builds

```bash
VITE_SITE_URL=https://<corporate-domain> VITE_COACH_APP_URL=https://<coach-domain> npm run build:corporate   # dist/corporate
VITE_API_BASE_URL=https://<api-domain> VITE_CORPORATE_URL=https://<corporate-domain> npm run build:coach       # dist/coach
```

Both are static SPAs: serve `index.html` for unknown paths. `dist/coach` includes the service worker (`sw.js`), which never caches `/api/*`.

## Headers

`public/_headers` (Netlify / Cloudflare Pages format) ships with both builds. Equivalent rules for other hosts:

- `Content-Security-Policy` — `default-src 'self'`; scripts from self (+ `https://www.googletagmanager.com` on corporate, only used after consent); styles/fonts from Google Fonts; `connect-src` self + API + GA endpoints; `frame-ancestors 'none'`.
- `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: microphone=(self)` on coach (speaking practice), `camera=(), geolocation=()`.
- Cache: hashed `/assets/*` → `public, max-age=31536000, immutable`; `index.html`, `sw.js`, `manifest.webmanifest` → `no-cache`.

## Domains

The blueprint suggests a corporate domain and a separate Labs domain (`vidhwanlabs.com`), both to be confirmed. Labs pages live under `/labs/*` and can be moved to the Labs domain by deploying the corporate build there with a redirect map.

## Release checklist (contract §10, §13)

- [ ] `npm run check` and `npm run test:e2e` green
- [ ] Error reporting (Sentry or equivalent) wired to `reportError` in `services/observability.js`
- [ ] CSP and cache headers verified on the deployed origin
- [ ] `sitemap.xml`, `robots.txt`, canonical URLs reviewed for the real domain
- [ ] GA4 ID set; consent banner verified; no PII in events
- [ ] Company details, legal pages and product status approved by the business
