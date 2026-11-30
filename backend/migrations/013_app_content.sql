-- The coach app's activities, served from the real database (ADR 12, slice 3).

-- 1. The app pack's full content (questions with answer keys, lessons, coding problems with hidden tests,
--    interview sets, speaking prompts). Encrypted with DATA_ENCRYPTION_KEY like every other answer key.
--    It may be filled in once on an already-published version (packs published before this release);
--    after that it is as immutable as the manifest.
ALTER TABLE pack_versions ADD COLUMN app_content_encrypted text;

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
       OR (OLD.app_content_encrypted IS NOT NULL AND NEW.app_content_encrypted IS DISTINCT FROM OLD.app_content_encrypted)
       OR NEW.pack_id <> OLD.pack_id OR NEW.version <> OLD.version OR NEW.schema_version <> OLD.schema_version) THEN
    RAISE EXCEPTION 'published pack versions are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'retired pack versions cannot be revived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- 2. Partial credit (code pass rate, interview rubric, speaking key words) feeds mastery as a 0..1 score.
--    NULL keeps the old meaning: is_correct counts as 1 or 0.
ALTER TABLE attempts ADD COLUMN score numeric(5,4) CHECK (score IS NULL OR (score >= 0 AND score <= 1));

-- 3. App assessments address items by the pack's stable question id.
ALTER TABLE assessment_items ALTER COLUMN question_id DROP NOT NULL;
ALTER TABLE assessment_items ADD COLUMN item_ref text;
ALTER TABLE attempts ADD COLUMN item_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS attempts_assessment_item_ref_uq ON attempts(assessment_id, item_ref)
  WHERE assessment_id IS NOT NULL AND item_ref IS NOT NULL;
