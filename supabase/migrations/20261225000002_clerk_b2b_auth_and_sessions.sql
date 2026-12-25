-- Migration 0002: Clerk B2B Authentication, RBAC Members, Session Revocation & Webhook Idempotency
-- Zero raw JWTs and zero raw IP addresses are stored.
-- All trigger functions pin search_path = '' to prevent search_path hijacking.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS clerk_org_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_clerk_org_id
  ON public.tenants (clerk_org_id)
  WHERE clerk_org_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_tenants_clerk_org_id_format'
      AND conrelid = 'public.tenants'::regclass
  ) THEN
    ALTER TABLE public.tenants
      ADD CONSTRAINT chk_tenants_clerk_org_id_format
      CHECK (clerk_org_id IS NULL OR clerk_org_id ~ '^org_[A-Za-z0-9_-]{2,120}$');
  END IF;
END $$;

-- Expand audit_logs resource_type CHECK constraint to include auth, member, session events.
ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_resource_type_check;

ALTER TABLE public.audit_logs
  ADD CONSTRAINT audit_logs_resource_type_check
  CHECK (resource_type IN (
    'tenant', 'storage', 'schedule', 'backup', 'restore',
    'alert', 'compliance', 'auth', 'member', 'session'
  ));

-- B2B Organization Members (synced from Clerk Organizations + JWT claims)
CREATE TABLE IF NOT EXISTS public.organization_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{2,120}$'),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 128),
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'admin', 'operator', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, clerk_user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_tenant_role
  ON public.organization_members (tenant_id, role, status);

CREATE INDEX IF NOT EXISTS idx_org_members_clerk_user_id
  ON public.organization_members (clerk_user_id);

-- Active & Revoked B2B User Sessions (enables instant server-side revocation before JWT exp)
CREATE TABLE IF NOT EXISTS public.user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  member_id UUID REFERENCES public.organization_members(id) ON DELETE SET NULL,
  actor_account_id TEXT NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 128),
  external_session_id TEXT NOT NULL UNIQUE CHECK (char_length(external_session_id) BETWEEN 4 AND 256),
  auth_provider TEXT NOT NULL CHECK (auth_provider IN ('clerk', 'forge_fit')),
  ip_hash TEXT CHECK (ip_hash IS NULL OR ip_hash ~ '^[a-f0-9]{64}$'),
  user_agent_summary TEXT CHECK (user_agent_summary IS NULL OR char_length(user_agent_summary) <= 200),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  revoked_reason TEXT CHECK (revoked_reason IS NULL OR char_length(revoked_reason) <= 240),
  revoked_by_member_id UUID REFERENCES public.organization_members(id) ON DELETE SET NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  CONSTRAINT chk_user_sessions_revoked_at CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_tenant_status
  ON public.user_sessions (tenant_id, status, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_sessions_member_status
  ON public.user_sessions (member_id, status);

-- Webhook Idempotency Ledger (prevents Svix / Clerk webhook replay attacks)
CREATE TABLE IF NOT EXISTS public.webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('clerk')),
  event_id TEXT NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 256),
  event_type TEXT NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 128),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_processed_at
  ON public.webhook_events (processed_at DESC);

-- Automatic updated_at maintenance trigger (safe empty search_path)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenants_updated_at ON public.tenants;
CREATE TRIGGER trg_tenants_updated_at
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_backup_schedules_updated_at ON public.backup_schedules;
CREATE TRIGGER trg_backup_schedules_updated_at
  BEFORE UPDATE ON public.backup_schedules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_org_members_updated_at ON public.organization_members;
CREATE TRIGGER trg_org_members_updated_at
  BEFORE UPDATE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Hard PostgreSQL-level append-only immutability for security audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are forbidden'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_update ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_update
  BEFORE UPDATE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_delete ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_delete
  BEFORE DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Database-level anti-lockout guard: prevent demoting/suspending/deleting the last active owner
CREATE OR REPLACE FUNCTION public.prevent_last_owner_loss()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  remaining_owners INT;
BEGIN
  IF (OLD.role = 'owner' AND OLD.status = 'active') THEN
    IF (TG_OP = 'DELETE') OR (NEW.role <> 'owner' OR NEW.status <> 'active') THEN
      SELECT count(*) INTO remaining_owners
      FROM public.organization_members
      WHERE tenant_id = OLD.tenant_id
        AND role = 'owner'
        AND status = 'active'
        AND id <> OLD.id;

      IF remaining_owners = 0 THEN
        RAISE EXCEPTION 'Cannot remove, suspend, or demote the last active owner'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_org_members_last_owner ON public.organization_members;
CREATE TRIGGER trg_org_members_last_owner
  BEFORE UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.prevent_last_owner_loss();
