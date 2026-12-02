#!/bin/sh
# Render start command: prepare the database, start the mail service on localhost, then serve API + website.
set -eu

blank() { case "${1:-}" in ""|none|None|NONE|-|skip) return 0 ;; *) return 1 ;; esac; }

# Public address: Render provides RENDER_EXTERNAL_URL (https://<service>.onrender.com).
export APP_PUBLIC_URL="${APP_PUBLIC_URL:-${RENDER_EXTERNAL_URL:-http://localhost:${PORT:-10000}}}"
export CORS_ORIGINS="${CORS_ORIGINS:-$APP_PUBLIC_URL}"
export STATIC_DIR="${STATIC_DIR:-/app/web}"

# Database: Render gives the owner connection string; the API itself connects as the restricted app role.
: "${DATABASE_OWNER_URL:?DATABASE_OWNER_URL is required}"
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD is required}"
export OWNER_DATABASE_URL="$DATABASE_OWNER_URL"
export DATABASE_URL="$(python -c '
import os, urllib.parse as u
p = u.urlsplit(os.environ["DATABASE_OWNER_URL"])
host = p.hostname + (f":{p.port}" if p.port else "")
pw = u.quote(os.environ["APP_DB_PASSWORD"], safe="")
print(u.urlunsplit((p.scheme, f"vidhwan_app:{pw}@{host}", p.path, p.query, "")))')"

# Encryption key: a stable Fernet key derived from a generated seed (Render generates plain base64 values).
if blank "${DATA_ENCRYPTION_KEY:-}"; then
  : "${SECRET_SEED:?SECRET_SEED is required}"
  export DATA_ENCRYPTION_KEY="$(python -c 'import base64, hashlib, os; print(base64.urlsafe_b64encode(hashlib.sha256(os.environ["SECRET_SEED"].encode()).digest()).decode())')"
fi

# AI is optional: without a key every AI step uses the built-in, content-grounded answers.
if blank "${AI_API_KEY:-}"; then export AI_PROVIDER=none AI_API_KEY=""; else export AI_PROVIDER=openai_compat; fi
# Email: a Brevo API key switches delivery to Brevo's HTTPS API (Render's free tier blocks SMTP ports);
# without one, Nodemailer sends through SMTP (Gmail).
if blank "${BREVO_API_KEY:-}"; then unset BREVO_API_KEY; export MAIL_TRANSPORT="${MAIL_TRANSPORT:-smtp}"; else export MAIL_TRANSPORT=brevo; fi

echo "[start] migrating database"
python scripts/migrate.py
for pack in placement school adult_english; do
  python scripts/load_pack.py "/app/apppacks/$pack" | grep -E "^(valid|published|NOT PUBLISHED)" || true
done
# Every workspace gets the newest version of the packs it uses; personal workspaces get every self-serve pack.
python scripts/sync_tenant_packs.py || echo "[start] pack sync failed (see above)"
if ! blank "${ADMIN_EMAIL:-}" && ! blank "${ADMIN_PASSWORD:-}"; then
  python scripts/create_platform_admin.py "$ADMIN_EMAIL" || echo "[start] platform admin not created (see above)"
fi

echo "[start] mail service on 127.0.0.1:8025 (transport: ${MAIL_TRANSPORT:-smtp})"
export MAIL_SERVICE_URL="http://127.0.0.1:8025"
if [ "$(id -u)" = "0" ]; then
  MAIL_LINK_ORIGINS="$APP_PUBLIC_URL" HOST=127.0.0.1 PORT=8025 setpriv --reuid=10001 --regid=10001 --clear-groups node /mail/src/index.js &
else
  MAIL_LINK_ORIGINS="$APP_PUBLIC_URL" HOST=127.0.0.1 PORT=8025 node /mail/src/index.js &
fi

# Coding practice: Judge0 if configured, otherwise the built-in runner (demo deploys).
export LOCAL_CODE_RUNNER="${LOCAL_CODE_RUNNER:-true}"
python -c 'from app.modules.learning import local_runner as r; print("[start] code runner:", "judge0" if __import__("os").environ.get("JUDGE0_BASE_URL") else ("built-in, languages " + ",".join(l for l in r.LANGS if r.supports(l)) + (", network blocked" if r.network_isolated() else ", network NOT blocked (platform does not allow it)") if r.available() else "unavailable (not running as root)"))' || true

echo "[start] serving $APP_PUBLIC_URL"
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}" --proxy-headers --forwarded-allow-ips='*'
