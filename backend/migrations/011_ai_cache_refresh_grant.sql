-- The gateway refreshes an expired cache entry in place (INSERT ... ON CONFLICT DO UPDATE), which needs UPDATE.
-- ai_cache holds only shared, non-private outputs (explanations, hints) and has no RLS.
GRANT UPDATE (response_json, expires_at) ON ai_cache TO vidhwan_app;
