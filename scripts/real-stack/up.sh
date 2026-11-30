#!/bin/bash
# Real stack on one machine: Postgres (must already be running) + local SMTP sink + mail service + FastAPI + coach app.
# Requires: backend/.venv with requirements.txt + aiosmtpd, mail-service/node_modules, root node_modules.
# Env: OWNER_DATABASE_URL (default postgres:pgpass@127.0.0.1), APP_DB_PASSWORD (default apppass).
set -e
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd); RUN="$HERE/.run"
mkdir -p "$RUN/logs" "$RUN/inbox"
PY="$REPO/backend/.venv/bin/python"
export OWNER_DATABASE_URL=${OWNER_DATABASE_URL:-postgresql://postgres:pgpass@127.0.0.1:5432/vidhwan}
export APP_DB_PASSWORD=${APP_DB_PASSWORD:-apppass}
export DATABASE_URL=${DATABASE_URL:-postgresql://vidhwan_app:$APP_DB_PASSWORD@127.0.0.1:5432/vidhwan}
# Local-only secrets, generated once and kept out of git (.run/ is ignored).
if [ ! -f "$RUN/keys.env" ]; then
  $PY - > "$RUN/keys.env" <<'PYEOF'
import secrets
from cryptography.fernet import Fernet
print(f"MAIL_SERVICE_SECRET={secrets.token_urlsafe(36)}\nJWT_SECRET={secrets.token_urlsafe(48)}\nPSEUDONYM_KEY={secrets.token_urlsafe(24)}\nDATA_ENCRYPTION_KEY={Fernet.generate_key().decode()}")
PYEOF
fi
set -a; . "$RUN/keys.env"; set +a

( cd "$REPO/backend" && $PY scripts/migrate.py )
for p in placement school adult_english; do ( cd "$REPO/backend" && $PY scripts/load_pack.py "../packs/$p" | grep -E "^(valid|published|NOT PUBLISHED)" || true ); done

setsid nohup $PY "$HERE/smtp_sink.py" "$RUN/inbox" > "$RUN/logs/smtp.log" 2>&1 < /dev/null &
( cd "$REPO/mail-service" && SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_SECURE=false SMTP_REQUIRE_TLS=false \
  MAIL_FROM="Vidhwan Labs <no-reply@vidhwanlabs.test>" MAIL_LINK_ORIGINS=http://localhost:5175 PORT=8025 \
  setsid nohup node src/index.js > "$RUN/logs/mail.log" 2>&1 < /dev/null & )
( cd "$REPO/backend" && ENV=development COOKIE_SECURE=false CORS_ORIGINS=http://localhost:5175 MAIL_SERVICE_URL=http://127.0.0.1:8025 \
  APP_PUBLIC_URL=http://localhost:5175 AI_PROVIDER=none METRICS_ENABLED=false \
  setsid nohup .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 > "$RUN/logs/api.log" 2>&1 < /dev/null & )
( cd "$REPO" && VITE_API_BASE_URL=http://localhost:8000 setsid nohup npx vite --mode coach --port 5175 --strictPort > "$RUN/logs/vite.log" 2>&1 < /dev/null & )
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:8000/docs && curl -s -o /dev/null http://localhost:5175/login && break; sleep 0.5; done
echo "API http://127.0.0.1:8000  app http://localhost:5175  emails -> $RUN/inbox  logs -> $RUN/logs"
