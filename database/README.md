# Database Layer (`/database`)

PostgreSQL 15+ system-of-record specification, Row-Level Security (RLS) policies, forward-only migrations, reference seeds, and the shared **Canonical Interface Registry v1.0** implementing the **Vidhwan Database Contract**.

## Folder Structure

```text
database/
├── README.md                                  # This guide (setup, migrations, RLS tests, backup runbook)
├── contracts/
│   └── canonical_registry.ts                  # Shared TypeScript enums, envelope types & policy bounds (v1.0)
├── schemas/
│   ├── 01_core_tenancy_schema.sql             # tenants, users, memberships, cohorts, cohort_memberships, consents
│   ├── 02_pack_and_content_schema.sql         # pack_versions (immutable), tenant_packs, taxonomy_nodes, questions, lessons
│   ├── 03_learning_engine_schema.sql          # assessments, attempts, mastery, plans, plan_items, activity_sessions, partitioned conversation_turns
│   ├── 04_operations_and_audit_schema.sql     # files, monthly-partitioned ai_usage_logs, speech_usage_logs, append-only audit_events
│   └── 05_corporate_enquiries_schema.sql      # ISOLATED corporate_web.public_enquiries schema (separate database)
├── rls/
│   └── 01_tenant_rls_policies.sql             # FORCE ROW LEVEL SECURITY + SET LOCAL app.tenant_id / app.actor_id / app.role + Coach EXISTS cohort policy
├── migrations/
│   └── 20261128_001_initial_baseline.sql      # Initial migration orchestrator, monthly partitions & DB role split
└── seeds/
    └── 01_demo_packs_and_tenants.sql          # Reference tenants and cohorts for staging/local PostgreSQL
```

## Product Boundary Rule (Critical)

Per **Contract Governance §1**, the corporate website and the coaching product **never share a database**:
- `DATABASE_URL` connects exclusively to the coaching database (`01` through `04` + RLS).
- `CORPORATE_DATABASE_URL` connects exclusively to the isolated corporate enquiry database (`05_corporate_enquiries_schema.sql`).

## Local PostgreSQL Setup

1. Create two isolated PostgreSQL 15+ databases:
   ```bash
   createdb vidhwan_coaching
   createdb vidhwan_corporate
   ```
2. Apply schemas and RLS policies to the coaching database using the migrator owner role:
   ```bash
   psql "$DATABASE_URL" -f database/schemas/01_core_tenancy_schema.sql
   psql "$DATABASE_URL" -f database/schemas/02_pack_and_content_schema.sql
   psql "$DATABASE_URL" -f database/schemas/03_learning_engine_schema.sql
   psql "$DATABASE_URL" -f database/schemas/04_operations_and_audit_schema.sql
   psql "$DATABASE_URL" -f database/rls/01_tenant_rls_policies.sql
   psql "$DATABASE_URL" -f database/migrations/20261128_001_initial_baseline.sql
   psql "$DATABASE_URL" -f database/seeds/01_demo_packs_and_tenants.sql
   ```
3. Apply the isolated corporate schema to the corporate database:
   ```bash
   psql "$CORPORATE_DATABASE_URL" -f database/schemas/05_corporate_enquiries_schema.sql
   ```

## Verifying Row-Level Security (Release Blocker Gate)

Before any release, verify cross-tenant denial using the restricted `vidhwan_app` role (which does **not** own tables and does **not** have `BYPASSRLS`):

```sql
BEGIN;
SET LOCAL ROLE vidhwan_app;
SET LOCAL app.tenant_id = '11111111-1111-4111-8111-111111111111';
SET LOCAL app.actor_id  = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL app.role      = 'learner';

-- Must return 0 rows for any UUID belonging to another tenant:
SELECT count(*) FROM cohorts WHERE tenant_id = '22222222-2222-4222-8222-222222222222';
ROLLBACK;
```

## Backup, Partitioning & Retention Runbook

- **Monthly Partitions**: Create next-month partitions for `ai_usage_logs`, `speech_usage_logs`, `audit_events`, and `conversation_turns` 14 days before month boundary.
- **Immutability**: `pack_versions` raises an exception on mutation after `status = 'published'`. `audit_events` revokes `UPDATE` and `DELETE` from `vidhwan_app`.
- **Restore Verification**: Before production release, restore the latest encrypted backup to an isolated test instance and re-run the RLS cross-tenant denial verification suite.
