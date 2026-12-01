# Production runbook

## Required services

- PostgreSQL 15+ with encrypted backups and restore verification.
- Judge0-compatible sandbox with network disabled, CPU/memory/time limits and a private URL.
- OpenAI-compatible AI provider (Groq by default: `https://api.groq.com/openai/v1`) or another implementation registered in `app/modules/gateway/providers.py`.
- S3-compatible private object storage.
- The internal mail service (`mail-service/`, Nodemailer) plus an SMTP relay it can reach, for email verification, sign-in codes, password reset and login alerts.
- ClamAV daemon or virus-scan HTTP endpoint.
- Separate PostgreSQL database for public corporate enquiries.
- Metrics collector for `/metrics`.

## Environment gates

Set `ENV=production`. Production startup requires:

- distinct, strong `JWT_SECRET`, `PSEUDONYM_KEY`, and valid Fernet `DATA_ENCRYPTION_KEY` values; placeholders are rejected
- S3 object storage credentials and bucket
- `JUDGE0_BASE_URL`
- `MAIL_SERVICE_URL`, a `MAIL_SERVICE_SECRET` of 32+ characters (identical in the mail service), and an HTTPS `APP_PUBLIC_URL` for links in emails
- separate `CORPORATE_DATABASE_URL` and `CORPORATE_ENQUIRY_NOTIFICATION_EMAIL` for corporate enquiry storage and admin email notifications
- ClamAV or `VIRUS_SCAN_ENDPOINT`
- `AI_PROVIDER=openai_compat`, an HTTPS `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL_ECONOMY`
- HTTPS cookie settings and HTTPS-only `CORS_ORIGINS`

Secrets must come from the deployment secret manager. Do not commit `.env`.

## Kubernetes baseline (not deployed)

`deploy/k8s/backend.yaml` is a vendor-neutral starting point for the API only. It creates a
restricted namespace, a two-replica Deployment, an internal ClusterIP Service, CPU-based HPA
(2-5 replicas), and a PodDisruptionBudget. The image runs as UID 10001 with a read-only root
filesystem. The HPA requires a working Kubernetes Metrics Server. Resource requests/limits and
the 70% CPU target are initial sizing values, not measured capacity recommendations.

The production image installs runtime dependencies pinned and hash-checked from
`requirements-prod.lock`; refresh the lock from the reviewed ranges in `requirements-prod.txt`
using pip-tools in a Linux/Python 3.14 environment, then rebuild and test the image before release:

```bash
python -m pip install pip-tools
pip-compile --generate-hashes --resolver=backtracking \
  --output-file=requirements-prod.lock requirements-prod.txt
```

The developer `requirements.txt` uses flexible platform-aware ranges and adds pytest; it is not
installed in the production image. Refresh the pinned Python base-image digest in `Dockerfile`
through the same review/update process.

Before applying it:

1. Replace every `REPLACE_...` value and the example hostnames/origins. Build and scan the image,
   publish it to the registry, and pin the Deployment to an immutable image digest.
2. Provide `vidhwan-api-secrets` from the cluster's secret manager integration. Required keys:
   `DATABASE_URL` (restricted app role), `JWT_SECRET`, `PSEUDONYM_KEY`, `DATA_ENCRYPTION_KEY`,
   `CORPORATE_DATABASE_URL`, `CORPORATE_ENQUIRY_NOTIFICATION_EMAIL`, `AI_API_KEY`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY`.
   `OWNER_DATABASE_URL` must never be placed in this application Secret or API pod.
   `JUDGE0_API_KEY` is optional. Also provide `vidhwan-mail-secrets` with `MAIL_SERVICE_SECRET`,
   `SMTP_USER` and `SMTP_PASS`; both the API pods and the mail pods read `MAIL_SERVICE_SECRET` from it.
   Apply `deploy/k8s/mail-service.yaml`: its NetworkPolicy admits only the API pods, and it is never
   routed through the Gateway.
3. Configure a trusted ingress/gateway and TLS separately. The base manifest's Service is
   cluster-internal. Optional `deploy/k8s/gateway.yaml` uses the standard Gateway API, so first
   install Gateway API CRDs/controller and select the cluster's existing `GatewayClass`; provision
   the `vidhwan-tls` certificate Secret and update the hostname. It routes only `/api/v1`, leaving
   `/metrics`, `/healthz`, and `/readyz` private. Set `TRUSTED_PROXY_IPS` to only the actual
   ingress proxy address(es)/CIDR(s), never `*`, so client-IP rate limits cannot trust spoofed
   forwarding headers. Configure Prometheus discovery to scrape each API pod directly; these
   counters are process-local, and scraping the load-balanced Service would mix pod counters.
4. Provision and secure PostgreSQL, the separate corporate database, object storage, Judge0,
   AI, SMTP, and malware scanning independently. Publish SPF, DKIM and DMARC records for the `MAIL_FROM`
   domain, or verification and sign-in emails will land in spam. Run `scripts/migrate.py` once from a restricted
   migration runner with the owner credential; run `migrations/corporate/001_public_enquiries.sql` against the
   separate corporate database as its owner and grant the API role schema usage plus insert/id-select access.
   Migrations are not run by API replicas.
5. Budget database connections before raising the HPA maximum. At five replicas and the configured
   pool maximum of 10, API pools can open up to 50 connections, in addition to migrations,
   maintenance workers, monitoring, and administrative connections. Confirm the database or
   pooler has headroom and set `DB_STATEMENT_CACHE_SIZE=0` when using a transaction-mode pooler.
6. Confirm `JUDGE0_LANGUAGE_IDS` against the deployed Judge0 catalog. Tune
   `JUDGE0_PARALLEL_TESTS`, `JUDGE0_CPU_TIME_LIMIT_SECONDS`, and `JUDGE0_MEMORY_LIMIT_KB` to the
   provider's quotas and then load-test the combined API/runner path. Parallel-test limits are per
   API process, so the aggregate can reach the per-process limit multiplied by the number of replicas.

The current code-job dispatch is initiated by the API request after its database transaction commits.
It is not yet a durable worker with lease-based recovery; a process interruption can leave a job queued
or running without a complete Judge0 token set. Do not treat code execution as production-ready until a
separate recoverable worker is implemented and tested. The sample Placement challenges also need
subject-expert review before publication to learners.

The readiness probe checks PostgreSQL only; Judge0 and other optional services must have separate
health alerts so one provider outage does not evict healthy API replicas. Liveness checks only the
process. Rolling updates avoid surge replicas to keep the configured API connection ceiling
bounded. The manifest does not create database HA/backups, ingress/TLS, secret synchronization,
observability infrastructure, or external provider capacity.

AI quota reservations and cache entries are shared through PostgreSQL, but the AI circuit breaker
is per API process. With multiple replicas, each process can make provider attempts before its own
breaker opens; upstream provider quotas remain authoritative and must be sized for the replica cap.

## Migration and startup

1. Back up the current database.
2. Run `python scripts/migrate.py` with `OWNER_DATABASE_URL`.
3. Load and publish packs.
4. Start the application with `uvicorn --proxy-headers --forwarded-allow-ips=<proxy-ip>`.
5. Verify `/healthz`, `/readyz`, `/metrics`, authentication and RLS.

## Storage

Set `OBJECT_STORAGE_BACKEND=s3` and configure bucket/region/credentials. Upload-init creates a short-lived
signed PUT. Completion performs malware and checksum checks before the file becomes `clean`.

## Malware and PDF

Configure `CLAMAV_HOST`/`CLAMAV_PORT` or `VIRUS_SCAN_ENDPOINT`. The reviewer rejects cleanly if scanning is
unavailable in production. PDF review uses `pypdf` and rejects encrypted PDFs.

## Maintenance

Run `python scripts/maintenance.py` daily. It purges expired data, reconciles usage cost, processes deletion
requests and prepares audit/AI partitions.

## Backups

Run the backup command on a restricted backup runner with `age` and a `pg_dump` client at least as
new as the PostgreSQL server. Create an age identity in the deployment secret manager; set its
public recipient as `BACKUP_AGE_RECIPIENT` and keep the private identity out of the application host
and repository. Set `OWNER_DATABASE_URL`, `BACKUP_DIR`, and `BACKUP_AGE_RECIPIENT`, then run:

```bash
python scripts/backup.py
```

The script streams `pg_dump` directly into age and writes only `*.dump.age` files. It fails closed
if `age` or the recipient is unavailable. Keep the output directory on restricted, encrypted storage
and copy backups to an encrypted off-host location.

Restore an encrypted backup on a restricted host with the private identity available from the
secret manager:

```bash
age --decrypt --identity /run/secrets/backup-age-identity.txt \
  --output /secure-temp/vidhwan.dump /secure-backups/vidhwan.dump.age
pg_restore --exit-on-error --no-owner --dbname "$RESTORE_DATABASE_URL" /secure-temp/vidhwan.dump
```

The decrypted archive is sensitive: use an encrypted temporary volume and remove it after restore.
Quarterly or before major releases:

1. Restore the backup to an isolated database.
2. Run migrations and smoke tests.
3. Verify restricted `vidhwan_app` RLS cross-tenant reads fail.
4. Record the verification in `backup_verifications`.

Record only successful checks as verified, for example:

```sql
INSERT INTO backup_verifications (backup_name, restored_database, status, evidence_json)
VALUES (
  'vidhwan-<timestamp>.dump.age',
  '<isolated-database>',
  'verified',
  '{"archive_decrypted":true,"restore_smoke_test":true,"rls_checked":true}'::jsonb
);
```

## Monitoring

Alert on `/readyz` non-200, 5xx rate, provider outage/circuit breaker, sandbox outage,
quota exhaustion, deleted-session volume, malware rejection and reconciliation failures.
HTTP request latency histograms expose p95 per route, for example:

```promql
histogram_quantile(
  0.95,
  sum by (le, path) (rate(vidhwan_http_request_duration_seconds_bucket[5m]))
)
```

## Initial capacity baseline

The local Compose file is a development setup, not a production topology. It does not configure
API replicas, a load balancer, or autoscaling. Start capacity validation with the bounded local
readiness benchmark (Python standard library only):

```bash
python scripts/benchmark_readiness.py --requests 100 --concurrency 5
```

The benchmark accepts only `localhost` or a loopback IP and caps runs at 300 requests and
10 concurrent workers. It calls `GET /readyz`, which checks PostgreSQL. Optional services such as
Judge0 must be monitored independently so their outages do not remove otherwise healthy API pods
from service. It reports throughput, p50/p95/max latency and failures as JSON. It is an initial
dependency/readiness signal, **not** an API workload benchmark or a production capacity claim.
Do not point it at production.

For an authenticated, read-only API/database sample, set `BENCHMARK_BEARER_TOKEN` to a
short-lived local learner token and `BENCHMARK_TENANT_ID` to that learner's tenant ID in the
environment, then run:

```bash
python scripts/benchmark_readiness.py --scenario packs --requests 100 --concurrency 5
```

This calls `GET /api/v1/packs` with the tenant context and reports the same metrics. The token is
not accepted as a command-line argument and is not included in output. The route is read-only,
but this single workflow still does not represent overall application traffic or prove scaling.

Run against the local stack after migrations, then record the API/DB versions, host resources,
connection-pool settings and benchmark output for each run. Repeat with gradually increased
request counts and concurrency within the script's limits; investigate errors and latency growth
before increasing load. A public-launch decision still requires an authorized staging test of
representative authenticated workflows, multiple API replicas behind the intended load balancer,
database connection/pool monitoring, and independent measurements for Judge0, AI, SMTP, object
storage and malware scanning. Define acceptance thresholds from service SLOs before that test.

As a first **provisional staging gate**, target 300 successful authenticated `GET /api/v1/packs`
requests at 10 concurrent workers, p95 latency below 1 second, and no failed responses, while
keeping database connections below 70% of the database's configured client limit. These values
are proposed for initial qualification, not product SLOs or demonstrated results; revise them
against actual institutional traffic and user-facing latency requirements. The local script is
capped at the same 300 requests/10 workers and cannot validate HPA response, sustained load, or
provider throughput. Test those separately in an authorized staging cluster before public launch.

A local smoke run on 2026-11-30 used one API process and a disposable PostgreSQL 16 container on
the same development machine: 300 authenticated `GET /api/v1/packs` requests at concurrency 10
completed with 0 failures, 187.95 requests/second, p50 47.43 ms, p95 76.75 ms, and max 128.47 ms.
The host resource allocation was not recorded. This only verifies a local code/database path; do
not extrapolate it to multiple pods, managed PostgreSQL, institutional user counts, or production.

## Provider reconciliation

The maintenance worker reconciles tenant-month provider costs from `ai_usage_logs` into
`usage_counters` and writes `reconciliation_events`. Providers must not be called directly outside
`app/modules/gateway/service.py`.
