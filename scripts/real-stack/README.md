# Real-stack journey

Runs the coach app against the **real** FastAPI + Postgres + mail service, with a local SMTP server that
captures every email, then drives a browser through the journey using links and codes read from those emails:
signup → confirmation email → verify → email OTP sign-in → onboarding → sign-out → password reset email →
new password → new-device alert email.

Requirements: Postgres running with the roles from `backend/README.md`; `backend/.venv` with
`requirements.txt` plus `pip install aiosmtpd`; `npm ci` in the root and `npm install` in `mail-service/`.
Linux/macOS, or WSL / Git Bash on Windows.

```bash
bash scripts/real-stack/up.sh          # migrates, publishes the app packs, starts all services
node scripts/real-stack/journey.mjs    # prints PASS/FAIL per step; screenshots in .run/shots
bash scripts/real-stack/down.sh
```

Secrets for this local stack are generated once into `scripts/real-stack/.run/keys.env` (git-ignored).
Packs are encrypted with that key, so use a fresh database (or keep the same `.run/`) between runs.
The stack uses its own database (`STACK_DB`, default `vidhwan_stack`), so the backend test suite never shares data or keys with it.

To try real AI, start with `AI_PROVIDER=openai_compat AI_BASE_URL=https://api.groq.com/openai/v1 AI_API_KEY=... AI_MODEL_ECONOMY=openai/gpt-oss-20b AI_MODEL_STRONG=openai/gpt-oss-120b AI_REASONING_EFFORT=low bash scripts/real-stack/up.sh`.
Without it every AI step uses the deterministic, content-grounded fallback. Coding practice needs `JUDGE0_BASE_URL` (and `JUDGE0_API_KEY` for RapidAPI); without it run/submit report "unavailable".
