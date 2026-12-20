-- ============================================================================
-- PugyoLink Schema Hardening: Grant Table & Sequence Privileges to service_role
-- Fixes PostgreSQL 42501 ("permission denied for table ...") when backend
-- SupabaseStore queries tables directly using SUPABASE_SERVICE_ROLE_KEY.
-- ============================================================================

GRANT USAGE ON SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;
