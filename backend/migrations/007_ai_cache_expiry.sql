ALTER TABLE ai_cache
    ADD COLUMN expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days');

CREATE INDEX ai_cache_expires_at_idx ON ai_cache(expires_at);
