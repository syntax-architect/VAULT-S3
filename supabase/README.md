# VaultS3 Supabase Migrations & Clerk B2B Setup

All database migrations are ready for **Supabase PostgreSQL 16** with strict Row-Level Security (RLS) hardening, append-only audit logs, last-owner anti-lockout triggers, and Clerk B2B session revocation.

## Migration Order

1. `supabase/migrations/20261225000001_initial_vaults3_schema.sql` — Base zero-custody metadata tables (`tenants`, `storage_connections`, `backup_schedules`, `backup_runs`, `restore_jobs`, `alert_channels`, `audit_logs`).
2. `supabase/migrations/20261225000002_clerk_b2b_auth_and_sessions.sql` — Adds `clerk_org_id` on `tenants`, `organization_members`, `user_sessions`, `webhook_events`, `updated_at` triggers, immutable `audit_logs` trigger, and last-owner anti-lockout trigger.
3. `supabase/migrations/20261225000003_supabase_rls_hardening.sql` — Enables and **forces** RLS on every table, revokes all privileges from `anon`/`authenticated`/`PUBLIC`, pins `search_path = ''` on all functions, and isolates `service_role` access via `app.current_tenant_id`.

## Applying Migrations

### Option A: Supabase CLI (Recommended)

```bash
supabase login
supabase link --project-ref <YOUR_PROJECT_REF>
supabase db push
```

### Option B: Supabase SQL Editor

Run the three files in exact timestamp order (`0001` → `0002` → `0003`).

### Option C: Backend Migration Script

```bash
DATABASE_URL="postgres://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=require" \
  npx tsx packages/backend/src/db/migrate.ts
```

## Security Guarantees

- **PostgREST Data API closed**: `supabase/config.toml` sets `api.enabled = false` and `auth.enabled = false`, and SQL revokes all rights from `anon` and `authenticated`.
- **Zero raw secrets/PII**: No raw JWTs, no raw IPs (`ip_hash` stores salted SHA-256), and zero Jira issue payloads ever enter Supabase.
- **Instant session revocation**: Revoking a session in `user_sessions` immediately rejects the Clerk JWT with `401` before its `exp` claim.
- **Append-only audit logs**: Both PostgreSQL privileges (`REVOKE UPDATE, DELETE`) and a `BEFORE UPDATE/DELETE` trigger block audit tampering.

## Clerk B2B Configuration

1. Enable **Organizations** in Clerk Dashboard and create roles: `owner`, `admin`, `operator`, `viewer`.
2. Set environment variables on your backend:
   - `CLERK_ISSUER` (e.g. `https://clerk.your-domain.com`)
   - `CLERK_JWKS_URL` (e.g. `https://clerk.your-domain.com/.well-known/jwks.json`)
   - `CLERK_AUTHORIZED_PARTIES` (comma-separated frontend origins, no `*` in production)
   - `CLERK_WEBHOOK_SECRET` (`whsec_...` from Clerk Webhooks)
3. Point a Clerk Webhook endpoint to `POST https://<your-backend>/api/v1/webhooks/clerk` subscribing to:
   - `session.revoked`, `session.ended`
   - `organizationMembership.created`, `organizationMembership.updated`, `organizationMembership.deleted`
   - `user.updated`, `user.deleted`
