import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, '../../..');
const migrationsDir = join(repoRoot, 'supabase/migrations');

function readAllMigrations(): Array<{ name: string; sql: string }> {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(join(migrationsDir, name), 'utf8')
    }));
}

describe('Supabase SQL Migrations & RLS Security Audit', () => {
  const migrations = readAllMigrations();
  const combinedSql = migrations.map((m) => m.sql).join('\n\n');

  it('has ordered, timestamped Supabase migration files', () => {
    expect(migrations.length).toBeGreaterThanOrEqual(3);
    for (const m of migrations) {
      expect(m.name).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
    }
    const names = migrations.map((m) => m.name);
    expect(names).toEqual([...names].sort());
  });

  it('creates all required VaultS3 + Clerk B2B tables with strict constraints', () => {
    const expectedTables = [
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
    ];
    for (const table of expectedTables) {
      expect(combinedSql).toContain(`CREATE TABLE IF NOT EXISTS public.${table}`);
    }
    expect(combinedSql).toContain('idx_backup_runs_one_active_per_tenant');
    expect(combinedSql).toContain('idx_restore_jobs_one_exec_per_dry_run');
    expect(combinedSql).toContain('chk_restore_execute_confirmed');
    expect(combinedSql).toContain('chk_user_sessions_revoked_at');
    expect(combinedSql).toContain('chk_tenants_clerk_org_id_format');
  });

  it('enables AND forces Row-Level Security and revokes client role access on every table', () => {
    const rlsSql = migrations.find((m) => m.name.includes('rls_hardening'))?.sql ?? '';
    expect(rlsSql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(rlsSql).toContain('FORCE ROW LEVEL SECURITY');
    expect(rlsSql).toContain('REVOKE ALL ON TABLE public.%I FROM PUBLIC');
    expect(rlsSql).toContain('REVOKE ALL ON TABLE public.%I FROM anon');
    expect(rlsSql).toContain('REVOKE ALL ON TABLE public.%I FROM authenticated');
    expect(rlsSql).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM service_role');

    const executableSql = combinedSql.replace(/--.*$/gm, '');
    // Never grant privileges to client/public roles
    expect(executableSql).not.toMatch(/GRANT\s+[^;]*\bTO\s+(anon|authenticated|public)\b/i);
    // Never create wide-open USING (true) policies
    expect(executableSql).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    // Default privileges locked down
    expect(rlsSql).toContain('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC');
  });

  it('pins empty search_path on every PostgreSQL function and protects audit_logs + last owner', () => {
    const functionDefs = combinedSql.match(/CREATE\s+OR\s+REPLACE\s+FUNCTION[\s\S]*?\$\$;/gi) ?? [];
    expect(functionDefs.length).toBeGreaterThanOrEqual(4);
    for (const fn of functionDefs) {
      expect(fn).toMatch(/SET\s+search_path\s*=\s*''/i);
    }

    expect(combinedSql).toContain('trg_audit_logs_immutable_update');
    expect(combinedSql).toContain('trg_audit_logs_immutable_delete');
    expect(combinedSql).toContain('trg_org_members_last_owner');
  });

  it('closes PostgREST Data API and Supabase built-in Auth in supabase/config.toml', () => {
    const configToml = readFileSync(join(repoRoot, 'supabase/config.toml'), 'utf8');
    expect(configToml).toMatch(/\[api\][\s\S]*?enabled\s*=\s*false/);
    expect(configToml).toMatch(/\[auth\][\s\S]*?enabled\s*=\s*false/);
    expect(configToml).toMatch(/enable_signup\s*=\s*false/);
  });

  it('keeps backend schema.sql in sync with Clerk B2B tables', () => {
    const schemaSql = readFileSync(join(repoRoot, 'packages/backend/src/db/schema.sql'), 'utf8');
    expect(schemaSql).toContain('clerk_org_id');
    expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS organization_members');
    expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS user_sessions');
    expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS webhook_events');
  });
});
