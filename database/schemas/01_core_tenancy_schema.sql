-- ============================================================================
-- Vidhwan Coaching Platform — Core Tenancy, Identity, Cohorts & Consents
-- Database Contract Section 4, 5, 10 & 14
-- PostgreSQL 15+ | UUID primary keys | UTC timestamptz | RLS enabled
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  name_normalized text NOT NULL,
  type text NOT NULL CHECK (type IN ('college', 'school', 'ngo', 'company', 'personal')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  settings_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX tenants_active_name_uidx
  ON tenants (name_normalized)
  WHERE status = 'active';

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_normalized text NOT NULL UNIQUE CHECK (char_length(email_normalized) <= 254),
  display_name text CHECK (display_name IS NULL OR char_length(trim(display_name)) BETWEEN 1 AND 100),
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deletion_requested', 'deleted')),
  preferred_language text NOT NULL DEFAULT 'en',
  age_band text,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('learner', 'coach', 'tenant_admin', 'platform_admin')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'suspended')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE INDEX memberships_user_tenant_idx ON memberships (user_id, tenant_id);

CREATE TABLE cohorts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  name_normalized text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  settings_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name_normalized)
);

ALTER TABLE cohorts ENABLE ROW LEVEL SECURITY;
CREATE INDEX cohorts_tenant_status_idx ON cohorts (tenant_id, status);

CREATE TABLE cohort_memberships (
  cohort_id uuid NOT NULL REFERENCES cohorts(id),
  membership_id uuid NOT NULL REFERENCES memberships(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  cohort_role text NOT NULL CHECK (cohort_role IN ('learner', 'coach')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_id, membership_id)
);

ALTER TABLE cohort_memberships ENABLE ROW LEVEL SECURITY;
CREATE INDEX cohort_memberships_tenant_member_idx ON cohort_memberships (tenant_id, membership_id);

-- Enforce cohort.tenant_id = membership.tenant_id = cohort_memberships.tenant_id
CREATE OR REPLACE FUNCTION verify_cohort_membership_tenant()
RETURNS trigger AS $$
DECLARE
  v_cohort_tenant uuid;
  v_member_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_cohort_tenant FROM cohorts WHERE id = NEW.cohort_id;
  SELECT tenant_id INTO v_member_tenant FROM memberships WHERE id = NEW.membership_id;
  IF v_cohort_tenant IS DISTINCT FROM NEW.tenant_id OR v_member_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'Cross-tenant cohort assignment denied';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_cohort_memberships_tenant_check
  BEFORE INSERT OR UPDATE ON cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION verify_cohort_membership_tenant();

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  safety_profile text NOT NULL CHECK (safety_profile IN ('adult_standard', 'minor_safe', 'sensitive')),
  consent_type text NOT NULL,
  consent_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('granted', 'revoked', 'pending_guardian', 'expired')),
  granted_at timestamptz,
  revoked_at timestamptz,
  evidence_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
CREATE INDEX consents_tenant_user_idx ON consents (tenant_id, user_id, created_at DESC);
