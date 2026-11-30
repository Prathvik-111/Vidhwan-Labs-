-- 001_init.sql  |  Vidhwan coaching engine: core schema, RLS, grants.
-- Runs as the schema OWNER (scripts/migrate.py). The app connects as vidhwan_app.

-- ---------- request context helpers (set per transaction by the app) ----------
CREATE OR REPLACE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION app_actor() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT COALESCE(NULLIF(current_setting('app.role', true), ''), 'none') $$;

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

-- ---------- identity (global, not tenant-owned) ----------
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_normalized text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  preferred_language text NOT NULL DEFAULT 'en',
  age_band text,
  timezone text NOT NULL DEFAULT 'UTC',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  refresh_hash text NOT NULL UNIQUE,
  prev_refresh_hash text,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX auth_sessions_prev_idx ON auth_sessions(prev_refresh_hash);

CREATE TABLE rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

CREATE TABLE deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','processing','completed','rejected_needs_support')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE UNIQUE INDEX deletion_one_active ON deletion_requests(user_id)
  WHERE status IN ('requested','processing');

-- ---------- tenancy ----------
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('college','school','ngo','company','personal')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  settings_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenants_name_unique ON tenants (lower(name))
  WHERE type <> 'personal' AND status = 'active';

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('learner','coach','tenant_admin','platform_admin')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX memberships_user_tenant_idx ON memberships(user_id, tenant_id);

CREATE TABLE cohorts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  settings_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX cohorts_name_unique ON cohorts(tenant_id, lower(name));

CREATE TABLE cohort_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  cohort_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  cohort_role text NOT NULL CHECK (cohort_role IN ('learner','coach')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cohort_id, membership_id),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES cohorts(tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES memberships(tenant_id, id)
);
CREATE INDEX cohort_memberships_member_idx ON cohort_memberships(membership_id);

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('learner','coach','tenant_admin')),
  email_normalized text,
  cohort_id uuid,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES cohorts(tenant_id, id)
);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  consent_type text NOT NULL CHECK (consent_type IN ('learner','guardian')),
  consent_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('granted','revoked','pending_guardian','expired')),
  evidence_ref text,
  recorded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);  -- append-only history; "current" = latest row per (user, type)
CREATE INDEX consents_lookup_idx ON consents(tenant_id, user_id, consent_type, created_at DESC);

-- ---------- packs (platform-level content, immutable once published) ----------
CREATE TABLE pack_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id text NOT NULL,
  version text NOT NULL,
  manifest_json jsonb NOT NULL,
  manifest_hash text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','published','retired')),
  schema_version integer NOT NULL DEFAULT 1,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_id, version)
);

CREATE OR REPLACE FUNCTION pack_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('published','retired') THEN
      RAISE EXCEPTION 'published pack versions are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('published','retired') AND (
       NEW.manifest_json IS DISTINCT FROM OLD.manifest_json OR NEW.manifest_hash <> OLD.manifest_hash
       OR NEW.pack_id <> OLD.pack_id OR NEW.version <> OLD.version OR NEW.schema_version <> OLD.schema_version) THEN
    RAISE EXCEPTION 'published pack versions are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'retired pack versions cannot be revived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pack_versions_guard_trg BEFORE UPDATE OR DELETE ON pack_versions
  FOR EACH ROW EXECUTE FUNCTION pack_versions_guard();

CREATE TABLE taxonomy_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  parent_id uuid REFERENCES taxonomy_nodes(id),
  code text NOT NULL,
  type text NOT NULL DEFAULT 'topic',
  depth integer NOT NULL,
  root_code text NOT NULL,
  activity text,
  ordinal integer NOT NULL DEFAULT 0,
  translations_json jsonb NOT NULL,
  UNIQUE (pack_version_id, code)
);
CREATE INDEX taxonomy_parent_idx ON taxonomy_nodes(pack_version_id, parent_id);

CREATE TABLE questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  type text NOT NULL CHECK (type IN ('mcq')),
  difficulty smallint NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  language text NOT NULL,
  content_json jsonb NOT NULL,
  answer_key_encrypted text NOT NULL,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','retired')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX questions_select_idx ON questions(pack_version_id, node_id, difficulty, language, status);

CREATE TABLE tenant_packs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  enabled boolean NOT NULL DEFAULT true,
  limits_override_json jsonb NOT NULL DEFAULT '{}',
  budget_override_json jsonb NOT NULL DEFAULT '{}',
  enabled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, pack_version_id)
);

-- ---------- learning data (all tenant-owned; composite FKs force tenant equality) ----------
CREATE TABLE learner_pack_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  membership_id uuid NOT NULL,
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  goal text NOT NULL,
  daily_minutes integer NOT NULL CHECK (daily_minutes BETWEEN 5 AND 240),
  fields_json jsonb NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, membership_id, pack_version_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES memberships(tenant_id, id)
);

CREATE TABLE assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  template_id text NOT NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('draft','in_progress','submitted','expired','abandoned')),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  submitted_at timestamptz,
  score_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
CREATE UNIQUE INDEX assessments_one_active ON assessments(learner_pack_profile_id, template_id)
  WHERE status = 'in_progress';
CREATE INDEX assessments_profile_idx ON assessments(learner_pack_profile_id, status);

CREATE TABLE assessment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  question_id uuid NOT NULL REFERENCES questions(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  difficulty smallint NOT NULL,
  ordinal integer NOT NULL,
  presented_json jsonb NOT NULL,     -- snapshot WITHOUT the answer key
  answer_json jsonb,
  client_sequence integer NOT NULL DEFAULT 0,
  is_correct boolean,
  answered_at timestamptz,
  UNIQUE (assessment_id, ordinal),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES assessments(tenant_id, id)
);

CREATE TABLE attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  learner_pack_profile_id uuid NOT NULL,
  activity_type text NOT NULL,
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  question_id uuid REFERENCES questions(id),
  assessment_id uuid,
  difficulty smallint NOT NULL,
  is_correct boolean NOT NULL,
  time_taken_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
-- DB-level guard: one scored attempt per question per assessment (no double scoring, ever)
CREATE UNIQUE INDEX attempts_once_per_assessment ON attempts(assessment_id, question_id)
  WHERE assessment_id IS NOT NULL;
CREATE INDEX attempts_profile_node_idx ON attempts(learner_pack_profile_id, node_id, created_at DESC);

CREATE TABLE mastery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  learner_pack_profile_id uuid NOT NULL,
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  value numeric(5,2) NOT NULL CHECK (value >= 0 AND value <= 100),
  confidence text NOT NULL CHECK (confidence IN ('low','medium','high')),
  attempts_count integer NOT NULL DEFAULT 0,
  formula_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_pack_profile_id, node_id),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
CREATE INDEX mastery_tenant_node_idx ON mastery(tenant_id, node_id, value);

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  learner_pack_profile_id uuid NOT NULL,
  plan_date date NOT NULL,                 -- learner-local calendar date
  template_id text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  generated_reason_json jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_pack_profile_id, plan_date),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
CREATE INDEX plans_tenant_date_idx ON plans(tenant_id, plan_date, status);

CREATE TABLE plan_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  node_id uuid REFERENCES taxonomy_nodes(id),
  activity_type text NOT NULL,
  estimate_minutes integer NOT NULL CHECK (estimate_minutes > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled','in_progress','completed','skipped','failed','superseded')),
  ordinal integer NOT NULL,
  version integer NOT NULL DEFAULT 1,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, ordinal),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES plans(tenant_id, id)
);

-- ---------- request safety, AI usage, audit ----------
CREATE TABLE idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_id uuid NOT NULL,
  route text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  response_status integer,
  response_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, actor_id, route, key)
);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  actor_id uuid,
  action text NOT NULL,
  target_type text,
  target_id text,
  metadata_json jsonb NOT NULL DEFAULT '{}',
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_tenant_time_idx ON audit_events(tenant_id, created_at DESC, id DESC);
CREATE INDEX audit_target_idx ON audit_events(target_type, target_id);

CREATE TABLE usage_counters (          -- atomic quota reservation (no Redis needed)
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  scope text NOT NULL,
  period text NOT NULL,
  count integer NOT NULL DEFAULT 0,
  cost numeric(12,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, scope, period)
);

CREATE TABLE ai_cache (                -- reusable, non-private outputs only (explanations, hints)
  cache_key text PRIMARY KEY,
  response_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_usage_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pack_version_id uuid REFERENCES pack_versions(id),
  actor_hash text NOT NULL,
  feature text NOT NULL,
  model text,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost numeric(12,6),
  cached boolean NOT NULL DEFAULT false,
  provider_called boolean NOT NULL DEFAULT false,
  latency_ms integer,
  outcome text NOT NULL,
  prompt_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE TABLE ai_usage_logs_default PARTITION OF ai_usage_logs DEFAULT;
CREATE INDEX ai_usage_tenant_pack_time_idx ON ai_usage_logs(tenant_id, pack_version_id, created_at);

CREATE OR REPLACE FUNCTION create_month_partition(d date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s date := date_trunc('month', d)::date;
BEGIN
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF ai_usage_logs FOR VALUES FROM (%L) TO (%L)',
                 'ai_usage_logs_' || to_char(s, 'YYYY_MM'), s, (s + interval '1 month')::date);
END $$;

-- ---------- updated_at triggers ----------
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['users','tenants','cohorts','learner_pack_profiles','assessments','plan_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()',
                   t || '_touch', t);
  END LOOP;
END $$;

-- ---------- ROW LEVEL SECURITY ----------
-- Generic rule: row.tenant_id must equal the transaction's app.tenant_id.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['cohorts','cohort_memberships','invites','consents','tenant_packs',
      'assessments','assessment_items','attempts','mastery','plans','plan_items',
      'idempotency_keys','usage_counters','ai_usage_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- tenants: visible if it is the active tenant, the actor is a member, or platform admin
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY; ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_scope ON tenants
  USING (id = app_tenant() OR app_role() = 'platform_admin'
         OR EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = tenants.id AND m.user_id = app_actor()))
  WITH CHECK (id = app_tenant());

-- memberships: rows of the active tenant, plus the actor's own rows in any tenant
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_scope ON memberships
  USING (tenant_id = app_tenant() OR user_id = app_actor())
  WITH CHECK (tenant_id = app_tenant());

-- learner profiles: owner, assigned coach (shared cohort), platform admin, or internal system jobs.
-- (Tenant admins deliberately do NOT see raw learner progress: aggregates only.)
ALTER TABLE learner_pack_profiles ENABLE ROW LEVEL SECURITY; ALTER TABLE learner_pack_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY profiles_scope ON learner_pack_profiles
  USING (tenant_id = app_tenant() AND (
      app_role() IN ('platform_admin','system')
      OR EXISTS (SELECT 1 FROM memberships m WHERE m.id = learner_pack_profiles.membership_id AND m.user_id = app_actor())
      OR (app_role() = 'coach' AND EXISTS (
            SELECT 1 FROM cohort_memberships cl
            JOIN cohort_memberships cc ON cc.cohort_id = cl.cohort_id AND cc.cohort_role = 'coach'
            JOIN memberships mc ON mc.id = cc.membership_id AND mc.user_id = app_actor()
            WHERE cl.membership_id = learner_pack_profiles.membership_id))))
  WITH CHECK (tenant_id = app_tenant());

-- audit: tenant rows by tenant; tenant-less (auth) events only by system / platform admin
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_scope ON audit_events
  USING (tenant_id = app_tenant() OR (tenant_id IS NULL AND app_role() IN ('system','platform_admin')))
  WITH CHECK (tenant_id = app_tenant() OR (tenant_id IS NULL AND app_role() IN ('system','platform_admin')));

-- pack content: readable by everyone, writable only by platform admin / system loader
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['pack_versions','taxonomy_nodes','questions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY read_all ON %I FOR SELECT USING (true)', t);
    EXECUTE format($f$CREATE POLICY write_admin_ins ON %I FOR INSERT WITH CHECK (app_role() IN ('platform_admin','system'))$f$, t);
  END LOOP;
END $$;
CREATE POLICY write_admin_upd ON pack_versions FOR UPDATE
  USING (app_role() IN ('platform_admin','system')) WITH CHECK (app_role() IN ('platform_admin','system'));

-- ---------- GRANTS: least privilege for the app role (no DELETE on history, no UPDATE on logs) ----------
GRANT USAGE ON SCHEMA public TO vidhwan_app;
GRANT SELECT, INSERT, UPDATE ON users, tenants, memberships, cohorts, invites, auth_sessions,
      tenant_packs, learner_pack_profiles, assessments, assessment_items, mastery, plans, plan_items,
      idempotency_keys, usage_counters, deletion_requests, pack_versions TO vidhwan_app;
GRANT SELECT, INSERT, DELETE ON cohort_memberships TO vidhwan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO vidhwan_app;
GRANT SELECT, INSERT ON consents, taxonomy_nodes, questions, attempts, audit_events, ai_cache, ai_usage_logs TO vidhwan_app;
GRANT EXECUTE ON FUNCTION app_tenant(), app_actor(), app_role() TO vidhwan_app;
