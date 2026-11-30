# Vidhwan mail service

Internal service that sends Vidhwan's transactional email through **Nodemailer**. Only the FastAPI backend calls it; it must never be reachable from the internet.

| Template | Sent when | Data |
|---|---|---|
| `verify_email` | signup, resend | `link`, `expiresMinutes` |
| `password_reset` | forgot password | `link`, `expiresMinutes` |
| `login_otp` | "Email me a sign-in code" | `code` (6 digits), `expiresMinutes` |
| `login_alert` | sign-in from a browser the account hasn't used before | `time`, `device`, `method`, `resetLink` |

## Run locally

```bash
cp .env.example .env
```

Fill in your SMTP provider, and put the same `MAIL_SERVICE_SECRET` in `../backend/.env`. Then:

```bash
npm install
```

```bash
npm start
```

Or start the whole stack, including this service, from `../backend` with `docker compose up -d`.

## API

`POST /v1/send` with body `{"template": "...", "to": "...", "data": {...}}` and two headers:

- `X-Mail-Timestamp`: Unix seconds; requests more than 5 minutes off are rejected.
- `X-Mail-Signature`: hex HMAC-SHA256 of `"<timestamp>.<raw body>"` using `MAIL_SERVICE_SECRET`.

| Status | Meaning |
|---|---|
| 200 | sent |
| 401 | bad or missing signature |
| 413 | body over 16 KB |
| 422 | invalid recipient or template data (the response names the field) |
| 502 | the SMTP server refused or was unreachable |

`GET /healthz` is unauthenticated, for probes.

## Security properties

- **Signatures:** every request is signed and time-boxed, so a captured request can't be replayed or altered.
- **Recipients:** the `to` address is validated, which blocks header injection and multiple recipients.
- **Escaping:** every template value is HTML-escaped. Free-text values are flattened to one line.
- **Links:** every link must be HTTPS and start with an origin listed in `MAIL_LINK_ORIGINS`. Plain HTTP is allowed only for localhost.
- **Logs:** no recipient addresses, codes or links; only the template name, outcome and SMTP response code.
- **Code privacy:** sign-in codes are never put in the subject line, because subjects appear on lock screens.

## Test

```bash
npm test
```

The tests use Node's built-in test runner and a fake transport, so they need no SMTP server and no network.
