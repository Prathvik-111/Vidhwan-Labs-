# Deploy on Render (free)

One Render web service runs the website, the learning app, the API and the Nodemailer mail service; one free
Render Postgres holds the data. Everything is defined in `render.yaml` (repository root).

## What you need

- A GitHub account with access to this repository.
- A Render account (render.com, sign up with GitHub; the free plan needs no card).
- For email: the Gmail address and its 16-letter **app password** (Google Account → Security → 2-Step Verification → App passwords).

## Steps

1. Render dashboard → **New** → **Blueprint** → connect GitHub → choose this repository and the branch to deploy (`main`).
2. Render reads `render.yaml` and lists `vidhwan-labs` (web) and `vidhwan-db` (Postgres). Fill in the values it asks for:
   | Name | Value |
   |---|---|
   | `SMTP_USER` | your Gmail address |
   | `SMTP_PASS` | the Gmail app password |
   | `MAIL_FROM` | `Vidhwan Labs <your Gmail address>` |
   | `ADMIN_EMAIL` / `ADMIN_PASSWORD` | the first platform admin (password ≥ 10 characters) |
   | `AI_API_KEY` | a Groq key, or `none` (built-in answers are used) |
   | `BREVO_API_KEY` | `none` (only needed if Gmail is blocked, see below) |
3. Click **Apply**. The first build takes about 5–10 minutes. Open `https://vidhwan-labs.onrender.com` (Render shows the exact address).
4. Sign in with the admin account, or sign up as a learner: the confirmation email and sign-in codes come from your Gmail.

Every push to the deployed branch redeploys automatically. Database changes and learning packs are applied on start.

## If emails do not arrive

Render's free web services block outgoing SMTP (ports 25, 465, 587). If sign-up emails never arrive and the
service log shows `smtp_verify_failed`, switch to Brevo's HTTPS API (free, 300 emails/day):

1. brevo.com → Settings → Senders → add and verify your Gmail; Settings → SMTP & API → API keys → generate one.
2. Render → `vidhwan-labs` → Environment: set `BREVO_API_KEY` to the key → Save (it redeploys and switches to Brevo by itself).
3. `MAIL_FROM` must be the sender you verified in Brevo.

## After deploying

- Every start syncs packs: each workspace gets the newest published version of its packs, and personal
  (self-signup) workspaces get every pack in `PERSONAL_WORKSPACE_PACKS` (placement, adult_english, school), so
  accounts created earlier see new packs too.
- Website contact-form messages appear in the app under **Admin → Website enquiries** (platform admins only),
  with a notification in the header bell.

## Free-tier limits

- The service sleeps after ~15 minutes without visits; the next visit takes about a minute.
- The free database expires 30 days after creation (14-day grace). For a permanent free database, create one on
  Neon and set `DATABASE_OWNER_URL` to its connection string (its owner role can create the app role).
- Uploaded resumes are stored on the service's temporary disk and disappear on redeploy.
- Coding practice uses the built-in runner (`LOCAL_CODE_RUNNER`, on by default here): Python, C++ and Java run
  inside the service as the unprivileged `nobody` user with CPU, memory, output, file and process limits and an
  empty environment (it cannot read the app's secrets). Outbound network is blocked only if the platform allows
  network namespaces; the start log says which (`[start] code runner: ...`), and the app only shows "no network"
  when it is really blocked. Set `JUDGE0_BASE_URL` to use Judge0 instead (required in production).
- The service runs in `staging` mode: production mode additionally requires S3 storage, a ClamAV scanner and Judge0.

## Tested

The exact image (`deploy/render/Dockerfile`) was built and run against a fresh Postgres 16 whose owner is not a
superuser (like Render's), with a local mail catcher in place of Gmail: all migrations applied, packs loaded, the
admin was created, restarts were clean, and the full browser journey (`JOURNEY_APP=<url> node
scripts/real-stack/journey.mjs`) passed 12/12. Run the same journey against the live URL after deploying (it needs
a mail inbox it can read, so against Render check the emails by hand).
