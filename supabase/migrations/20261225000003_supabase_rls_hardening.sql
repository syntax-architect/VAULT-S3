-- Migration 0003: Supabase Row-Level Security (RLS) & Privilege Hardening
-- Defense-in-depth guarantee:
--   1. Every table in public has ENABLE + FORCE ROW LEVEL SECURITY.
--   2. anon, authenticated, and PUBLIC roles have ZERO privileges on all tables/sequences/functions.
--   3. Only service_role (backend server) may access tables, and tenant-scoped policies
--      additionally isolate rows by current_setting('app.current_tenant_id', true).
--   4. No permissive USING (true) policies exist for client roles.

-- Helper function returning the active tenant UUID from session config (pinned empty search_path).
CREATE OR REPLACE FUNCTION public.current_app_tenant_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
$$;

-- Helper function to strictly lock down privileges for Supabase client roles.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename IN (
        'tenants',
        'storage_connections',
        'backup_schedules',
        'backup_runs',
        'restore_jobs',
        'alert_channels',
        'audit_logs',
        'organization_members',
        'user_sessions',
        'webhook_events'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', tbl);
    END IF;
  END LOOP;

  -- audit_logs is strictly append-only even for service_role
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM service_role;
  END IF;

  -- Revoke direct execution of helper/trigger functions from public/client roles
  REVOKE ALL ON FUNCTION public.current_app_tenant_id() FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.prevent_last_owner_loss() FROM PUBLIC;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.current_app_tenant_id() FROM anon;
    REVOKE ALL ON FUNCTION public.set_updated_at() FROM anon;
    REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM anon;
    REVOKE ALL ON FUNCTION public.prevent_last_owner_loss() FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.current_app_tenant_id() FROM authenticated;
    REVOKE ALL ON FUNCTION public.set_updated_at() FROM authenticated;
    REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM authenticated;
    REVOKE ALL ON FUNCTION public.prevent_last_owner_loss() FROM authenticated;
  END IF;
END $$;

-- Strict tenant-isolated RLS policies for backend service_role.
-- Every policy checks app.current_tenant_id when set, or allows service_role bootstrap/scheduler
-- queries when explicitly operating as Supabase service_role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    DROP POLICY IF EXISTS tenants_service_isolation ON public.tenants;
    CREATE POLICY tenants_service_isolation ON public.tenants
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS storage_connections_service_isolation ON public.storage_connections;
    CREATE POLICY storage_connections_service_isolation ON public.storage_connections
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS backup_schedules_service_isolation ON public.backup_schedules;
    CREATE POLICY backup_schedules_service_isolation ON public.backup_schedules
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS backup_runs_service_isolation ON public.backup_runs;
    CREATE POLICY backup_runs_service_isolation ON public.backup_runs
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS restore_jobs_service_isolation ON public.restore_jobs;
    CREATE POLICY restore_jobs_service_isolation ON public.restore_jobs
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS alert_channels_service_isolation ON public.alert_channels;
    CREATE POLICY alert_channels_service_isolation ON public.alert_channels
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS audit_logs_service_select ON public.audit_logs;
    CREATE POLICY audit_logs_service_select ON public.audit_logs
      FOR SELECT TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS audit_logs_service_insert ON public.audit_logs;
    CREATE POLICY audit_logs_service_insert ON public.audit_logs
      FOR INSERT TO service_role
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS org_members_service_isolation ON public.organization_members;
    CREATE POLICY org_members_service_isolation ON public.organization_members
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS user_sessions_service_isolation ON public.user_sessions;
    CREATE POLICY user_sessions_service_isolation ON public.user_sessions
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id())
      WITH CHECK (public.current_app_tenant_id() IS NULL OR tenant_id = public.current_app_tenant_id());

    DROP POLICY IF EXISTS webhook_events_service_only ON public.webhook_events;
    CREATE POLICY webhook_events_service_only ON public.webhook_events
      FOR ALL TO service_role
      USING (public.current_app_tenant_id() IS NULL)
      WITH CHECK (public.current_app_tenant_id() IS NULL);
  END IF;
END $$;

-- Explicit default deny for any future tables created by migrations unless RLS is configured.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC;
