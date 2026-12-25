-- VaultS3 PostgreSQL Metadata Schema (Zero Customer Payloads)
-- Strictly matches project.md Section 6.
-- NO customer Jira issues, comments, attachments, or PII are stored here.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cloud_id TEXT UNIQUE NOT NULL CHECK (char_length(cloud_id) BETWEEN 1 AND 128),
  site_url TEXT NOT NULL CHECK (site_url LIKE 'https://%'),
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'standard', 'annual', 'partner_nfr')),
  licensed_users INT NOT NULL DEFAULT 10 CHECK (licensed_users BETWEEN 1 AND 100000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('aws_s3', 'cloudflare_r2', 'azure_blob')),
  bucket_name TEXT NOT NULL CHECK (char_length(bucket_name) BETWEEN 3 AND 63),
  region TEXT,
  prefix TEXT NOT NULL DEFAULT 'vaults3-jira/' CHECK (char_length(prefix) BETWEEN 1 AND 200),
  aws_role_arn TEXT,
  aws_external_id TEXT NOT NULL CHECK (char_length(aws_external_id) >= 16), -- cryptographically random per tenant
  encrypted_secret_blob BYTEA,   -- only for R2/Azure; NULL for AWS STS AssumeRole
  encryption_verified BOOLEAN NOT NULL DEFAULT false,
  versioning_verified BOOLEAN NOT NULL DEFAULT false,
  no_delete_confirmed BOOLEAN NOT NULL DEFAULT false,
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_connections_tenant_id
  ON storage_connections (tenant_id);

CREATE TABLE IF NOT EXISTS backup_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  cron_expression TEXT NOT NULL DEFAULT '0 2 * * *' CHECK (char_length(cron_expression) BETWEEN 9 AND 100), -- daily 02:00 UTC
  timezone TEXT NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) BETWEEN 1 AND 64),
  project_filter JSONB NOT NULL DEFAULT '[]', -- empty = all projects
  include_attachments BOOLEAN NOT NULL DEFAULT true,
  anomaly_drop_threshold_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00 CHECK (anomaly_drop_threshold_pct BETWEEN 0.10 AND 100.00),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_backup_schedules_tenant_id
  ON backup_schedules (tenant_id);

CREATE TABLE IF NOT EXISTS backup_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
  s3_manifest_key TEXT,
  manifest_sha256 TEXT,
  projects_count INT NOT NULL DEFAULT 0 CHECK (projects_count >= 0),
  issues_count INT NOT NULL DEFAULT 0 CHECK (issues_count >= 0),
  attachments_new_count INT NOT NULL DEFAULT 0 CHECK (attachments_new_count >= 0),
  attachments_deduped_count INT NOT NULL DEFAULT 0 CHECK (attachments_deduped_count >= 0),
  bytes_uploaded BIGINT NOT NULL DEFAULT 0 CHECK (bytes_uploaded >= 0),
  anomaly_triggered BOOLEAN NOT NULL DEFAULT false,
  error_summary TEXT,
  checkpoint_json JSONB, -- resumable cursor for long runs (IDs/timestamps only, no payloads)
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_backup_runs_tenant_created
  ON backup_runs (tenant_id, created_at DESC);

-- Atomically prevents overlapping queued/running backup runs for the same tenant.
CREATE UNIQUE INDEX IF NOT EXISTS idx_backup_runs_one_active_per_tenant
  ON backup_runs (tenant_id)
  WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS restore_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_run_id UUID NOT NULL REFERENCES backup_runs(id),
  mode TEXT NOT NULL CHECK (mode IN ('dry_run', 'execute')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('single_issue', 'jql_batch', 'project')),
  target_project_key TEXT,
  dry_run_diff_summary JSONB, -- counts + warnings only (no raw PII)
  dry_run_confirmed BOOLEAN NOT NULL DEFAULT false,
  source_dry_run_job_id UUID REFERENCES restore_jobs(id),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_confirmation', 'completed', 'partial', 'failed')),
  items_restored INT NOT NULL DEFAULT 0 CHECK (items_restored >= 0),
  items_failed INT NOT NULL DEFAULT 0 CHECK (items_failed >= 0),
  created_by_account_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT chk_restore_execute_confirmed CHECK (mode <> 'execute' OR dry_run_confirmed = true)
);

CREATE INDEX IF NOT EXISTS idx_restore_jobs_tenant_created
  ON restore_jobs (tenant_id, created_at DESC);

-- Atomically prevents executing the same dry-run job twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_restore_jobs_one_exec_per_dry_run
  ON restore_jobs (source_dry_run_job_id)
  WHERE mode = 'execute' AND source_dry_run_job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS alert_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL CHECK (channel_type IN ('slack', 'teams', 'email', 'webhook')),
  target_encrypted BYTEA NOT NULL,
  notify_on_success BOOLEAN NOT NULL DEFAULT false,
  notify_on_failure BOOLEAN NOT NULL DEFAULT true,
  notify_on_anomaly BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_channels_tenant_id
  ON alert_channels (tenant_id);

-- Append-only security audit log (do not UPDATE or DELETE rows in application code).
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_account_id TEXT NOT NULL,
  action TEXT NOT NULL, -- e.g. 'storage.connected', 'backup.triggered', 'restore.executed', 'alert.created'
  resource_type TEXT NOT NULL CHECK (resource_type IN ('tenant', 'storage', 'schedule', 'backup', 'restore', 'alert', 'compliance')),
  resource_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}', -- strictly non-PII summary metadata only
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created
  ON audit_logs (tenant_id, created_at DESC);
