-- 001_hardening.sql: database defence in depth (ENT-17, DB part).
--
-- Noviant reads and writes only through Prisma's direct connection (table owner) and
-- the Supabase service role, both of which bypass RLS. The anon/authenticated roles
-- behind Supabase's public REST/GraphQL API must not reach any table. This file:
--   1. enables Row Level Security on EVERY table in `public` (no policies = deny all
--      for non-owner, non-BYPASSRLS roles), including tables added later by re-running it;
--   2. revokes table, sequence and function privileges from anon/authenticated, now and
--      by default for future objects;
--   3. pins search_path on public.match_chunks (Supabase lint 0011
--      function_search_path_mutable) and stops anon/authenticated from calling it.
-- Nothing is dropped or moved (the `vector` extension stays in `public`).
--
-- Idempotent: safe to run any number of times, on Supabase and on plain Postgres
-- (where the Supabase roles do not exist the role-specific steps are skipped).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/sql/001_hardening.sql

-- 1. RLS on every table in public. The list documents the tables known today;
--    the loop also covers anything added since.
DO $$
DECLARE
  expected text[] := ARRAY[
    'workspaces', 'workspace_roles', 'users', 'sources', 'documents', 'document_chunks',
    'chat_sessions', 'chat_messages', 'dashboard_insights', 'dashboard_actions',
    'org_memories', 'memory_snapshots', 'workflows', 'workflow_activities', 'api_keys',
    'audit_logs', 'teams', '_TeamToUser', 'projects', 'project_source_links',
    'document_projects', 'notifications',
    -- Wave 1
    'sessions', 'oauth_states', 'rate_limits', 'notification_reads', 'jobs', 'sync_runs',
    'llm_usage'
  ];
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY expected LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE NOTICE 'hardening: table public.% not found (skipped)', t;
    END IF;
  END LOOP;

  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
    RAISE NOTICE 'hardening: enabled RLS on public.%', r.relname;
  END LOOP;
END
$$;

-- 2. No direct table access for the public API roles.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', role_name);
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', role_name);
      -- Future tables/sequences created by the migration role must not be granted either.
      BEGIN
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', role_name);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', role_name);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', role_name);
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'hardening: could not change default privileges for % (run as the schema owner)', role_name;
      END;
      RAISE NOTICE 'hardening: revoked public-schema privileges from %', role_name;
    ELSE
      RAISE NOTICE 'hardening: role % does not exist (not Supabase), skipped', role_name;
    END IF;
  END LOOP;
END
$$;

-- 3. match_chunks: fixed search_path, callable only by the server.
DO $$
DECLARE
  fn regprocedure;
  path text := 'public, pg_temp';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    path := 'public, extensions, pg_temp';
  END IF;

  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'match_chunks'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %s', fn, path);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM authenticated', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
    RAISE NOTICE 'hardening: secured %', fn;
  END LOOP;

  IF NOT FOUND THEN
    RAISE NOTICE 'hardening: public.match_chunks not present, skipped';
  END IF;
END
$$;
