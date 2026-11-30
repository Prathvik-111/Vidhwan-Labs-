-- ============================================================================
-- Vidhwan Coaching Platform — Pack Versions, Tenant Packs & Taxonomy Content
-- Database Contract Section 4, 7 & 14
-- Published pack manifests are strictly immutable.
-- ============================================================================

CREATE TABLE pack_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id text NOT NULL,
  version text NOT NULL,
  manifest_json jsonb NOT NULL,
  manifest_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'validated', 'published', 'retired')),
  schema_version text NOT NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_id, version)
);

-- Prevent mutation of published pack manifests
CREATE OR REPLACE FUNCTION enforce_published_pack_immutability()
RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'published' AND (
    NEW.manifest_json IS DISTINCT FROM OLD.manifest_json OR
    NEW.manifest_hash IS DISTINCT FROM OLD.manifest_hash OR
    NEW.version IS DISTINCT FROM OLD.version OR
    NEW.pack_id IS DISTINCT FROM OLD.pack_id
  ) THEN
    RAISE EXCEPTION 'Published pack_versions are immutable; create a superseding version';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pack_versions_immutable
  BEFORE UPDATE ON pack_versions
  FOR EACH ROW EXECUTE FUNCTION enforce_published_pack_immutability();

CREATE TABLE tenant_packs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  enabled boolean NOT NULL DEFAULT true,
  limits_override_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_override_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, pack_version_id)
);

ALTER TABLE tenant_packs ENABLE ROW LEVEL SECURITY;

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
  UNIQUE (tenant_id, membership_id, pack_version_id)
);

ALTER TABLE learner_pack_profiles ENABLE ROW LEVEL SECURITY;
CREATE INDEX learner_pack_profiles_tenant_member_idx
  ON learner_pack_profiles (tenant_id, membership_id);

CREATE TABLE taxonomy_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  parent_id uuid REFERENCES taxonomy_nodes(id),
  code text NOT NULL,
  type text NOT NULL CHECK (type IN ('domain', 'topic')),
  depth integer NOT NULL CHECK (depth >= 0 AND depth <= 6),
  translations_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_version_id, code)
);

CREATE INDEX taxonomy_nodes_pack_parent_idx ON taxonomy_nodes (pack_version_id, parent_id);

CREATE TABLE questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  type text NOT NULL CHECK (type IN ('mcq', 'numeric', 'code', 'rubric')),
  difficulty integer NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  language text NOT NULL DEFAULT 'en',
  content_json jsonb NOT NULL,
  answer_key_encrypted bytea,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- NOTE: Application learner projections MUST NEVER select answer_key_encrypted.
CREATE INDEX questions_lookup_idx
  ON questions (pack_version_id, node_id, difficulty, language, status);

CREATE TABLE lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  language text NOT NULL DEFAULT 'en',
  content_json jsonb NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX lessons_lookup_idx
  ON lessons (pack_version_id, node_id, language, status);


  CREATE OR REPLACE FUNCTION auto_enable_published_packs()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO tenant_packs (tenant_id, pack_version_id, enabled)
  SELECT NEW.id, pv.id, true
  FROM pack_versions pv
  WHERE pv.status = 'published'
  ON CONFLICT (tenant_id, pack_version_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_auto_enable_published_packs ON tenants;

CREATE TRIGGER trg_auto_enable_published_packs
AFTER INSERT ON tenants
FOR EACH ROW
EXECUTE FUNCTION auto_enable_published_packs();
