-- Serve the coach app's contract from the real database (see docs/DECISIONS.md, ADR 12).

-- 1. The app's own pack manifest (canonical authoring format) is kept with each version, plus which
--    (activity, topic) pairs have content. Both are as immutable as manifest_json once published.
ALTER TABLE pack_versions ADD COLUMN app_manifest_json jsonb;
ALTER TABLE pack_versions ADD COLUMN app_content_availability text[] NOT NULL DEFAULT '{}';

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
       OR NEW.app_manifest_json IS DISTINCT FROM OLD.app_manifest_json
       OR NEW.app_content_availability IS DISTINCT FROM OLD.app_content_availability
       OR NEW.pack_id <> OLD.pack_id OR NEW.version <> OLD.version OR NEW.schema_version <> OLD.schema_version) THEN
    RAISE EXCEPTION 'published pack versions are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'retired pack versions cannot be revived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- 2. Learner display preference (Settings -> Text size).
ALTER TABLE users ADD COLUMN text_size text NOT NULL DEFAULT 'normal' CHECK (text_size IN ('normal', 'large'));

-- 3. onboarding_completed (added in 005) was never set. Accounts that existed before this release are
--    grandfathered as onboarded so nobody is sent back through onboarding.
UPDATE users SET onboarding_completed = true WHERE NOT onboarding_completed;
