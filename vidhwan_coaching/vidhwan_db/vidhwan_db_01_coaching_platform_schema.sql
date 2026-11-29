-- ============================================================================
-- Vidhwan Techno Solution / Vidhwan Labs - Coaching Platform PostgreSQL DDL
-- Contract: Database Contract (Implementation Baseline)
-- Product boundary: Coaching product database (separate from corporate website)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Core Identity, Tenancy & Membership Tables
-- ----------------------------------------------------------------------------

CREATE TABLE tenants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    type text NOT NULL CHECK (type IN ('college', 'school', 'ngo', 'company', 'personal')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
    settings_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX tenants_active_normalized_name_idx
    ON tenants (lower(btrim(name)))
    WHERE status <> 'archived';

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email_normalized text NOT NULL UNIQUE CHECK (email_normalized = lower(btrim(email_normalized)) AND char_length(email_normalized) <= 254),
    password_hash text NOT NULL,
    display_name text CHECK (display_name IS NULL OR (char_length(btrim(display_name)) BETWEEN 1 AND 100)),
    status text NOT NULL DEFAULT 'active',
    preferred_language text,
    age_band text,
    timezone text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    user_id uuid NOT NULL REFERENCES users(id),
    role text NOT NULL CHECK (role IN ('learner', 'coach', 'tenant_admin', 'platform_admin')),
    status text NOT NULL DEFAULT 'active',
    joined_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (tenant_id, user_id)
);

CREATE INDEX memberships_user_tenant_idx ON memberships (user_id, tenant_id);
CREATE INDEX memberships_tenant_status_idx ON memberships (tenant_id, status);

CREATE TABLE cohorts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    status text NOT NULL DEFAULT 'active',
    settings_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE UNIQUE INDEX cohorts_tenant_normalized_name_idx
    ON cohorts (tenant_id, lower(btrim(name)));

CREATE INDEX cohorts_tenant_status_idx ON cohorts (tenant_id, status);

CREATE TABLE cohort_memberships (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    cohort_id uuid NOT NULL REFERENCES cohorts(id),
    membership_id uuid NOT NULL REFERENCES memberships(id),
    cohort_role text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (cohort_id, membership_id)
);

CREATE INDEX cohort_memberships_tenant_cohort_idx ON cohort_memberships (tenant_id, cohort_id);
CREATE INDEX cohort_memberships_tenant_membership_idx ON cohort_memberships (tenant_id, membership_id);

CREATE TABLE consents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    user_id uuid NOT NULL REFERENCES users(id),
    safety_profile text NOT NULL CHECK (safety_profile IN ('adult_standard', 'minor_safe', 'sensitive')),
    consent_type text NOT NULL,
    status text NOT NULL CHECK (status IN ('granted', 'revoked', 'pending_guardian', 'expired')),
    consent_version text,
    guardian_relation text,
    evidence_ref text,
    granted_at timestamptz,
    revoked_at timestamptz,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX consents_tenant_user_idx ON consents (tenant_id, user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Packs, Taxonomy, Content & Learner Profiles
-- ----------------------------------------------------------------------------

CREATE TABLE pack_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_id uuid NOT NULL,
    version text NOT NULL,
    display_name text NOT NULL,
    audience text NOT NULL,
    safety_profile text NOT NULL CHECK (safety_profile IN ('adult_standard', 'minor_safe', 'sensitive')),
    languages text[] NOT NULL,
    goal_types text[] NOT NULL,
    taxonomy_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    activities_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    scoring_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    plan_templates_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    ai_limits_per_day jsonb NOT NULL DEFAULT '{}'::jsonb,
    labels_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    manifest_json jsonb NOT NULL,
    manifest_hash text NOT NULL,
    status text NOT NULL CHECK (status IN ('draft', 'validated', 'published', 'retired')),
    schema_version text NOT NULL,
    published_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (pack_id, version)
);

CREATE INDEX pack_versions_pack_status_idx ON pack_versions (pack_id, status);

CREATE TABLE tenant_packs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    enabled boolean NOT NULL DEFAULT false,
    limits_override_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    budget_override_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, pack_version_id)
);

CREATE INDEX tenant_packs_tenant_enabled_idx ON tenant_packs (tenant_id, enabled);

CREATE TABLE learner_pack_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    membership_id uuid NOT NULL REFERENCES memberships(id),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    goal text NOT NULL,
    daily_minutes integer NOT NULL CHECK (daily_minutes BETWEEN 5 AND 240),
    fields_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (tenant_id, membership_id, pack_version_id)
);

CREATE INDEX learner_pack_profiles_tenant_profile_idx ON learner_pack_profiles (tenant_id, id);
CREATE INDEX learner_pack_profiles_tenant_pack_idx ON learner_pack_profiles (tenant_id, pack_version_id);

CREATE TABLE taxonomy_nodes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    parent_id uuid REFERENCES taxonomy_nodes(id),
    code text NOT NULL,
    type text NOT NULL,
    depth integer NOT NULL CHECK (depth >= 0),
    translations_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (pack_version_id, code)
);

CREATE INDEX taxonomy_nodes_pack_parent_idx ON taxonomy_nodes (pack_version_id, parent_id);

CREATE TABLE questions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
    type text NOT NULL,
    difficulty text NOT NULL,
    language text NOT NULL,
    content_json jsonb NOT NULL,
    answer_key_encrypted text,
    status text NOT NULL CHECK (status IN ('draft', 'validated', 'published', 'retired')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX questions_pack_node_diff_lang_status_idx
    ON questions (pack_version_id, node_id, difficulty, language, status);

CREATE TABLE lessons (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
    language text NOT NULL,
    content_json jsonb NOT NULL,
    duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
    status text NOT NULL CHECK (status IN ('draft', 'validated', 'published', 'retired')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX lessons_pack_node_lang_status_idx
    ON lessons (pack_version_id, node_id, language, status);

-- ----------------------------------------------------------------------------
-- 3. Assessments, Attempts, Mastery, Plans & Activity Sessions
-- ----------------------------------------------------------------------------

CREATE TABLE assessments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
    template_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('draft', 'in_progress', 'submitted', 'expired', 'abandoned')),
    started_at timestamptz,
    expires_at timestamptz,
    submitted_at timestamptz,
    score_json jsonb,
    row_version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX assessments_profile_status_idx ON assessments (learner_pack_profile_id, status);
CREATE INDEX assessments_tenant_profile_idx ON assessments (tenant_id, learner_pack_profile_id);

CREATE UNIQUE INDEX assessments_one_active_per_profile_template_idx
    ON assessments (learner_pack_profile_id, template_id)
    WHERE status IN ('draft', 'in_progress');

CREATE TABLE assessment_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    assessment_id uuid NOT NULL REFERENCES assessments(id),
    question_id uuid NOT NULL REFERENCES questions(id),
    ordinal integer NOT NULL CHECK (ordinal >= 1),
    presented_json jsonb NOT NULL,
    answer_json jsonb,
    evaluated_json jsonb,
    client_sequence integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (assessment_id, ordinal)
);

CREATE INDEX assessment_items_tenant_assessment_idx ON assessment_items (tenant_id, assessment_id);

CREATE TABLE attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
    activity_type text NOT NULL,
    item_id uuid NOT NULL,
    response_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    result_json jsonb,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, learner_pack_profile_id, idempotency_key)
);

CREATE INDEX attempts_profile_finished_idx ON attempts (learner_pack_profile_id, finished_at);
CREATE INDEX attempts_tenant_profile_idx ON attempts (tenant_id, learner_pack_profile_id);

CREATE TABLE mastery (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
    node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
    value numeric(5,2) NOT NULL CHECK (value >= 0 AND value <= 100),
    confidence text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
    attempts_count integer NOT NULL DEFAULT 0 CHECK (attempts_count >= 0),
    formula_version text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (learner_pack_profile_id, node_id)
);

CREATE INDEX mastery_tenant_node_value_idx ON mastery (tenant_id, node_id, value);
CREATE INDEX mastery_tenant_profile_idx ON mastery (tenant_id, learner_pack_profile_id);

CREATE TABLE plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
    plan_date date NOT NULL,
    template_id text NOT NULL,
    status text NOT NULL,
    generated_reason_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (learner_pack_profile_id, plan_date)
);

CREATE INDEX plans_tenant_date_status_idx ON plans (tenant_id, plan_date, status);

CREATE TABLE plan_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    plan_id uuid NOT NULL REFERENCES plans(id),
    node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
    activity_type text NOT NULL,
    estimate_minutes integer NOT NULL CHECK (estimate_minutes > 0),
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'in_progress', 'completed', 'skipped', 'failed', 'superseded')),
    ordinal integer NOT NULL CHECK (ordinal >= 1),
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plan_id, ordinal)
);

CREATE INDEX plan_items_tenant_plan_idx ON plan_items (tenant_id, plan_id);

CREATE TABLE activity_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
    plan_item_id uuid REFERENCES plan_items(id),
    type text NOT NULL,
    config_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'queued', 'active', 'closed', 'limit_reached', 'blocked', 'failed')),
    started_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX activity_sessions_profile_type_status_idx ON activity_sessions (learner_pack_profile_id, type, status);
CREATE INDEX activity_sessions_tenant_profile_idx ON activity_sessions (tenant_id, learner_pack_profile_id);

CREATE TABLE code_submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    session_id uuid NOT NULL REFERENCES activity_sessions(id),
    language text NOT NULL,
    source_encrypted text NOT NULL,
    result_json jsonb,
    runtime_ms integer,
    memory_kb integer,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX code_submissions_tenant_session_idx ON code_submissions (tenant_id, session_id);

-- ----------------------------------------------------------------------------
-- 4. Partitioned Tables (Monthly Partitioning)
-- ----------------------------------------------------------------------------

CREATE TABLE conversation_turns (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    session_id uuid NOT NULL REFERENCES activity_sessions(id),
    turn_no integer NOT NULL CHECK (turn_no >= 1),
    learner_text_encrypted text NOT NULL,
    ai_json_encrypted text,
    rubric_json jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, created_at),
    UNIQUE (session_id, turn_no, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE ai_usage_logs (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    actor_hash text NOT NULL,
    feature text NOT NULL,
    model text NOT NULL,
    input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost numeric(12,6),
    currency_config_version text,
    cached boolean NOT NULL DEFAULT false,
    latency_ms integer,
    outcome text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX ai_usage_logs_tenant_pack_created_idx ON ai_usage_logs (tenant_id, pack_version_id, created_at);

CREATE TABLE speech_usage_logs (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
    actor_hash text NOT NULL,
    type text NOT NULL,
    seconds numeric(12,3) NOT NULL CHECK (seconds >= 0),
    cost numeric(12,6),
    currency_config_version text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX speech_usage_logs_tenant_pack_created_idx ON speech_usage_logs (tenant_id, pack_version_id, created_at);

CREATE TABLE audit_events (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    tenant_id uuid REFERENCES tenants(id),
    actor_id uuid,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id text,
    metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    ip_hash text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX audit_events_tenant_created_idx ON audit_events (tenant_id, created_at DESC);
CREATE INDEX audit_events_target_idx ON audit_events (target_type, target_id);

-- Helper function to create monthly partitions for partitioned tables
CREATE OR REPLACE FUNCTION create_monthly_partitions(p_start_month date, p_months_count integer)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    v_idx integer;
    v_start timestamptz;
    v_end timestamptz;
    v_suffix text;
    v_tbl text;
    v_tables text[] := ARRAY['conversation_turns', 'ai_usage_logs', 'speech_usage_logs', 'audit_events'];
BEGIN
    FOR v_idx IN 0..(p_months_count - 1) LOOP
        v_start := (date_trunc('month', p_start_month::timestamp) + (v_idx || ' month')::interval) AT TIME ZONE 'UTC';
        v_end := (date_trunc('month', p_start_month::timestamp) + ((v_idx + 1) || ' month')::interval) AT TIME ZONE 'UTC';
        v_suffix := to_char(v_start AT TIME ZONE 'UTC', 'YYYY_MM');

        FOREACH v_tbl IN ARRAY v_tables LOOP
            EXECUTE format(
                'CREATE TABLE IF NOT EXISTS %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
                v_tbl || '_' || v_suffix,
                v_tbl,
                v_start,
                v_end
            );
        END LOOP;
    END LOOP;
END;
$$;

-- Provision partitions covering 2026-10 through 2027-06
SELECT create_monthly_partitions(DATE '2026-10-01', 9);

-- ----------------------------------------------------------------------------
-- 5. Files & Idempotency Tracking
-- ----------------------------------------------------------------------------

CREATE TABLE files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    owner_membership_id uuid NOT NULL REFERENCES memberships(id),
    storage_key text NOT NULL UNIQUE,
    mime text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'uploading', 'processing', 'clean', 'rejected', 'deleted')),
    expires_at timestamptz,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_tenant_owner_scan_status_idx ON files (tenant_id, owner_membership_id, scan_status);
CREATE INDEX files_tenant_owner_deleted_idx ON files (tenant_id, owner_membership_id, deleted_at);

CREATE TABLE idempotency_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid REFERENCES tenants(id),
    actor_id uuid,
    route text NOT NULL,
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
    request_fingerprint text NOT NULL,
    response_json jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, actor_id, route, idempotency_key)
);

CREATE INDEX idempotency_keys_expires_idx ON idempotency_keys (expires_at);

-- ----------------------------------------------------------------------------
-- 6. Integrity Triggers: updated_at, Tenant Propagation & Immutability
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_tenants_updated_at BEFORE UPDATE ON tenants
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_memberships_updated_at BEFORE UPDATE ON memberships
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_cohorts_updated_at BEFORE UPDATE ON cohorts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_cohort_memberships_updated_at BEFORE UPDATE ON cohort_memberships
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_consents_updated_at BEFORE UPDATE ON consents
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_pack_versions_updated_at BEFORE UPDATE ON pack_versions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_tenant_packs_updated_at BEFORE UPDATE ON tenant_packs
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_learner_pack_profiles_updated_at BEFORE UPDATE ON learner_pack_profiles
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_taxonomy_nodes_updated_at BEFORE UPDATE ON taxonomy_nodes
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_questions_updated_at BEFORE UPDATE ON questions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_lessons_updated_at BEFORE UPDATE ON lessons
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_assessments_updated_at BEFORE UPDATE ON assessments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_assessment_items_updated_at BEFORE UPDATE ON assessment_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_attempts_updated_at BEFORE UPDATE ON attempts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_plans_updated_at BEFORE UPDATE ON plans
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_plan_items_updated_at BEFORE UPDATE ON plan_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_activity_sessions_updated_at BEFORE UPDATE ON activity_sessions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_code_submissions_updated_at BEFORE UPDATE ON code_submissions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_files_updated_at BEFORE UPDATE ON files
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Enforce tenant equality across parent-child relationships & pack version consistency
CREATE OR REPLACE FUNCTION enforce_tenant_and_pack_integrity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_parent_tenant uuid;
    v_cohort_tenant uuid;
    v_member_tenant uuid;
    v_profile_tenant uuid;
    v_profile_pack uuid;
    v_node_pack uuid;
    v_session_tenant uuid;
    v_plan_tenant uuid;
BEGIN
    IF TG_TABLE_NAME = 'cohort_memberships' THEN
        SELECT tenant_id INTO v_cohort_tenant FROM cohorts WHERE id = NEW.cohort_id;
        SELECT tenant_id INTO v_member_tenant FROM memberships WHERE id = NEW.membership_id;
        IF v_cohort_tenant IS DISTINCT FROM NEW.tenant_id OR v_member_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: cohort_memberships tenant must match cohort and membership tenant';
        END IF;

    ELSIF TG_TABLE_NAME = 'learner_pack_profiles' THEN
        SELECT tenant_id INTO v_member_tenant FROM memberships WHERE id = NEW.membership_id;
        IF v_member_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: learner_pack_profiles tenant must match membership tenant';
        END IF;

    ELSIF TG_TABLE_NAME = 'taxonomy_nodes' THEN
        IF NEW.parent_id IS NOT NULL THEN
            SELECT pack_version_id INTO v_node_pack FROM taxonomy_nodes WHERE id = NEW.parent_id;
            IF v_node_pack IS DISTINCT FROM NEW.pack_version_id THEN
                RAISE EXCEPTION 'PACK_MISMATCH: taxonomy_nodes parent must belong to same pack_version_id';
            END IF;
        END IF;

    ELSIF TG_TABLE_NAME IN ('questions', 'lessons') THEN
        SELECT pack_version_id INTO v_node_pack FROM taxonomy_nodes WHERE id = NEW.node_id;
        IF v_node_pack IS DISTINCT FROM NEW.pack_version_id THEN
            RAISE EXCEPTION 'PACK_MISMATCH: content node must belong to same pack_version_id';
        END IF;

    ELSIF TG_TABLE_NAME IN ('assessments', 'attempts', 'mastery', 'plans', 'activity_sessions') THEN
        SELECT tenant_id, pack_version_id INTO v_profile_tenant, v_profile_pack
        FROM learner_pack_profiles WHERE id = NEW.learner_pack_profile_id;
        IF v_profile_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: child record tenant_id must match learner_pack_profiles tenant_id';
        END IF;
        IF TG_TABLE_NAME = 'mastery' THEN
            SELECT pack_version_id INTO v_node_pack FROM taxonomy_nodes WHERE id = NEW.node_id;
            IF v_node_pack IS DISTINCT FROM v_profile_pack THEN
                RAISE EXCEPTION 'PACK_MISMATCH: mastery node must belong to profile pack_version_id';
            END IF;
        END IF;

    ELSIF TG_TABLE_NAME = 'assessment_items' THEN
        SELECT tenant_id INTO v_parent_tenant FROM assessments WHERE id = NEW.assessment_id;
        IF v_parent_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: assessment_items tenant_id must match assessment tenant_id';
        END IF;

    ELSIF TG_TABLE_NAME = 'plan_items' THEN
        SELECT tenant_id INTO v_plan_tenant FROM plans WHERE id = NEW.plan_id;
        IF v_plan_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: plan_items tenant_id must match plans tenant_id';
        END IF;

    ELSIF TG_TABLE_NAME IN ('code_submissions', 'conversation_turns') THEN
        SELECT tenant_id INTO v_session_tenant FROM activity_sessions WHERE id = NEW.session_id;
        IF v_session_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: session child tenant_id must match activity_sessions tenant_id';
        END IF;

    ELSIF TG_TABLE_NAME = 'files' THEN
        SELECT tenant_id INTO v_member_tenant FROM memberships WHERE id = NEW.owner_membership_id;
        IF v_member_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'TENANT_MISMATCH: files tenant_id must match owner_membership_id tenant_id';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_cohort_memberships_tenant BEFORE INSERT OR UPDATE ON cohort_memberships
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_learner_pack_profiles_tenant BEFORE INSERT OR UPDATE ON learner_pack_profiles
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_taxonomy_nodes_pack BEFORE INSERT OR UPDATE ON taxonomy_nodes
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_questions_pack BEFORE INSERT OR UPDATE ON questions
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_lessons_pack BEFORE INSERT OR UPDATE ON lessons
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_assessments_tenant BEFORE INSERT OR UPDATE ON assessments
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_assessment_items_tenant BEFORE INSERT OR UPDATE ON assessment_items
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_attempts_tenant BEFORE INSERT OR UPDATE ON attempts
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_mastery_tenant BEFORE INSERT OR UPDATE ON mastery
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_plans_tenant BEFORE INSERT OR UPDATE ON plans
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_plan_items_tenant BEFORE INSERT OR UPDATE ON plan_items
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_activity_sessions_tenant BEFORE INSERT OR UPDATE ON activity_sessions
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_code_submissions_tenant BEFORE INSERT OR UPDATE ON code_submissions
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_conversation_turns_tenant BEFORE INSERT OR UPDATE ON conversation_turns
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();
CREATE TRIGGER trg_files_tenant BEFORE INSERT OR UPDATE ON files
    FOR EACH ROW EXECUTE FUNCTION enforce_tenant_and_pack_integrity();

-- Enforce immutable published pack versions, append-only logs/audit/snapshots, and plan_item transitions
CREATE OR REPLACE FUNCTION enforce_immutability_and_transitions()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_TABLE_NAME = 'pack_versions' THEN
        IF OLD.status = 'published' THEN
            IF NEW.manifest_json IS DISTINCT FROM OLD.manifest_json
               OR NEW.manifest_hash IS DISTINCT FROM OLD.manifest_hash
               OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
               OR NEW.taxonomy_json IS DISTINCT FROM OLD.taxonomy_json
               OR NEW.activities_json IS DISTINCT FROM OLD.activities_json
               OR NEW.scoring_json IS DISTINCT FROM OLD.scoring_json
               OR NEW.plan_templates_json IS DISTINCT FROM OLD.plan_templates_json
               OR NEW.ai_limits_per_day IS DISTINCT FROM OLD.ai_limits_per_day
               OR NEW.labels_json IS DISTINCT FROM OLD.labels_json THEN
                RAISE EXCEPTION 'IMMUTABLE_PUBLISHED_PACK: published pack_versions manifest/content cannot be mutated';
            END IF;
        END IF;
        RETURN NEW;

    ELSIF TG_TABLE_NAME = 'assessment_items' THEN
        IF TG_OP = 'UPDATE' AND NEW.presented_json IS DISTINCT FROM OLD.presented_json THEN
            RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: assessment_items.presented_json is immutable';
        END IF;
        RETURN NEW;

    ELSIF TG_TABLE_NAME IN ('ai_usage_logs', 'speech_usage_logs', 'audit_events') THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: % rows cannot be deleted', TG_TABLE_NAME;
        END IF;
        IF TG_TABLE_NAME = 'audit_events' AND TG_OP = 'UPDATE' THEN
            RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: audit_events rows are append-only';
        END IF;
        RETURN NEW;

    ELSIF TG_TABLE_NAME = 'plan_items' AND TG_OP = 'UPDATE' THEN
        IF OLD.status IN ('completed', 'skipped', 'failed', 'superseded')
           AND NEW.status IS DISTINCT FROM OLD.status
           AND NEW.status <> 'superseded' THEN
            RAISE EXCEPTION 'INVALID_STATE_TRANSITION: cannot transition terminal plan_item status % to %', OLD.status, NEW.status;
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pack_versions_immutable BEFORE UPDATE ON pack_versions
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();
CREATE TRIGGER trg_assessment_items_immutable BEFORE UPDATE ON assessment_items
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();
CREATE TRIGGER trg_ai_usage_logs_append_only BEFORE DELETE ON ai_usage_logs
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();
CREATE TRIGGER trg_speech_usage_logs_append_only BEFORE DELETE ON speech_usage_logs
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();
CREATE TRIGGER trg_audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();
CREATE TRIGGER trg_plan_items_state_machine BEFORE UPDATE ON plan_items
    FOR EACH ROW EXECUTE FUNCTION enforce_immutability_and_transitions();

-- ----------------------------------------------------------------------------
-- 7. Row-Level Security (RLS) Enablement & Policies
-- ----------------------------------------------------------------------------

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cohort_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_pack_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mastery ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE code_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE files ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE speech_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;

-- Helper predicates using transaction-local settings:
-- SET LOCAL app.tenant_id = '<uuid>';
-- SET LOCAL app.actor_id  = '<uuid>';
-- SET LOCAL app.role      = 'learner' | 'coach' | 'tenant_admin' | 'platform_admin';

CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.tenant_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app_current_actor() RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.actor_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app_current_role() RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('app.role', true), ''), 'learner');
$$;

-- Tenants RLS
CREATE POLICY tenants_isolation_policy ON tenants
    USING (
        (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
        OR (id = app_current_tenant() AND app_current_role() IN ('learner', 'coach', 'tenant_admin'))
    )
    WITH CHECK (
        (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
        OR (id = app_current_tenant() AND app_current_role() = 'tenant_admin')
    );

-- Standard tenant_id scoped tables helper macro via explicit policies
DO $$
DECLARE
    v_tbl text;
    v_tables text[] := ARRAY[
        'memberships',
        'cohorts',
        'cohort_memberships',
        'consents',
        'tenant_packs',
        'learner_pack_profiles',
        'assessments',
        'assessment_items',
        'attempts',
        'mastery',
        'plans',
        'plan_items',
        'activity_sessions',
        'code_submissions',
        'conversation_turns',
        'files',
        'ai_usage_logs',
        'speech_usage_logs',
        'idempotency_keys'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I_tenant_rls ON %I', v_tbl, v_tbl);
        EXECUTE format(
            'CREATE POLICY %I_tenant_rls ON %I
             USING (
                 (app_current_role() = ''platform_admin'' AND app_current_actor() IS NOT NULL)
                 OR (tenant_id = app_current_tenant())
             )
             WITH CHECK (
                 (app_current_role() = ''platform_admin'' AND app_current_actor() IS NOT NULL)
                 OR (tenant_id = app_current_tenant())
             )',
            v_tbl, v_tbl
        );
    END LOOP;
END;
$$;

-- Audit events policy (tenant-scoped or platform_admin with actor_id)
CREATE POLICY audit_events_tenant_rls ON audit_events
    USING (
        (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
        OR (tenant_id = app_current_tenant())
    )
    WITH CHECK (
        (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
        OR (tenant_id = app_current_tenant())
    );

-- ----------------------------------------------------------------------------
-- 8. Reporting / Derived Views (Tenant-Safe)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW v_tenant_daily_ai_usage AS
SELECT
    tenant_id,
    pack_version_id,
    date_trunc('day', created_at AT TIME ZONE 'UTC')::date AS usage_day,
    feature,
    model,
    count(*) AS request_count,
    sum(input_tokens) AS total_input_tokens,
    sum(output_tokens) AS total_output_tokens,
    sum(cost) AS total_estimated_cost
FROM ai_usage_logs
WHERE (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
   OR tenant_id = app_current_tenant()
GROUP BY tenant_id, pack_version_id, date_trunc('day', created_at AT TIME ZONE 'UTC')::date, feature, model;

CREATE OR REPLACE VIEW v_learner_mastery_summary AS
SELECT
    m.tenant_id,
    m.learner_pack_profile_id,
    lpp.membership_id,
    lpp.pack_version_id,
    count(m.node_id) AS tracked_nodes,
    avg(m.value)::numeric(5,2) AS average_mastery,
    sum(m.attempts_count) AS total_attempts,
    max(m.updated_at) AS last_updated_at
FROM mastery m
JOIN learner_pack_profiles lpp ON lpp.id = m.learner_pack_profile_id
WHERE (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
   OR m.tenant_id = app_current_tenant()
GROUP BY m.tenant_id, m.learner_pack_profile_id, lpp.membership_id, lpp.pack_version_id;

CREATE OR REPLACE VIEW v_coach_cohort_learner_progress AS
SELECT
    cm.tenant_id,
    cm.cohort_id,
    coach_cm.membership_id AS coach_membership_id,
    learner_cm.membership_id AS learner_membership_id,
    lpp.id AS learner_pack_profile_id,
    lpp.pack_version_id,
    lpp.goal,
    lpp.daily_minutes,
    count(m.node_id) AS mastery_nodes_count,
    coalesce(avg(m.value), 0)::numeric(5,2) AS avg_mastery_score
FROM cohort_memberships cm
JOIN cohort_memberships coach_cm
    ON coach_cm.cohort_id = cm.cohort_id
   AND coach_cm.tenant_id = cm.tenant_id
   AND coach_cm.cohort_role = 'coach'
JOIN cohort_memberships learner_cm
    ON learner_cm.id = cm.id
   AND learner_cm.cohort_role = 'learner'
LEFT JOIN learner_pack_profiles lpp
    ON lpp.membership_id = learner_cm.membership_id
   AND lpp.tenant_id = cm.tenant_id
LEFT JOIN mastery m
    ON m.learner_pack_profile_id = lpp.id
   AND m.tenant_id = cm.tenant_id
WHERE (
        (app_current_role() = 'platform_admin' AND app_current_actor() IS NOT NULL)
        OR (
            cm.tenant_id = app_current_tenant()
            AND EXISTS (
                SELECT 1
                FROM memberships coach_m
                WHERE coach_m.id = coach_cm.membership_id
                  AND coach_m.user_id = app_current_actor()
                  AND coach_m.tenant_id = app_current_tenant()
                  AND coach_m.status = 'active'
            )
        )
      )
GROUP BY
    cm.tenant_id,
    cm.cohort_id,
    coach_cm.membership_id,
    learner_cm.membership_id,
    lpp.id,
    lpp.pack_version_id,
    lpp.goal,
    lpp.daily_minutes;
