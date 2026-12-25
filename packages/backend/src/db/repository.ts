import crypto from 'node:crypto';
import pg from 'pg';
import {
  generateExternalId,
  type AlertChannel,
  type AlertChannelType,
  type AuditLogEntry,
  type AuthProvider,
  type BackupCheckpoint,
  type BackupRun,
  type BackupSchedule,
  type BackupStatus,
  type BackupTriggerType,
  type DryRunDiffReport,
  type MemberStatus,
  type OrganizationMember,
  type OrgRole,
  type PlanTier,
  type RestoreJob,
  type RestoreJobStatus,
  type RestoreMode,
  type RestoreScopeType,
  type SessionStatus,
  type StorageConnection,
  type StorageProvider,
  type StorageVerificationResult,
  type Tenant,
  type UserSession
} from '@vaults3/shared';

const { Pool } = pg;

export interface StorageConnectionRecord extends StorageConnection {
  noDeleteConfirmed: boolean;
}

export interface RestoreJobRecord extends RestoreJob {
  dryRunConfirmed: boolean;
  sourceDryRunJobId?: string | null;
}

export interface EnsureTenantInput {
  cloudId: string;
  siteUrl: string;
  clerkOrgId?: string | null;
  planTier?: PlanTier;
  licensedUsers?: number;
}

export interface UpsertMemberInput {
  clerkUserId: string;
  email: string;
  displayName: string;
  role: OrgRole;
  status?: MemberStatus;
  lastLoginAt?: string | null;
  /** When true, existing role/status in DB are authoritative (prevents stale JWT re-escalation). */
  preserveExistingRole?: boolean;
}

export interface UpsertSessionInput {
  memberId?: string | null;
  actorAccountId: string;
  externalSessionId: string;
  authProvider: AuthProvider;
  ipHash?: string | null;
  userAgentSummary?: string | null;
  expiresAt?: string | null;
}

export interface UpsertStorageInput {
  provider: StorageProvider;
  bucketName: string;
  region?: string | null;
  prefix: string;
  awsRoleArn?: string | null;
  awsExternalId?: string;
  encryptedSecretBlob?: Buffer | null;
}

export interface UpsertScheduleInput {
  enabled: boolean;
  cronExpression: string;
  timezone: string;
  projectFilter: string[];
  includeAttachments: boolean;
  anomalyDropThresholdPct: number;
}

export interface CreateBackupRunInput {
  triggerType: BackupTriggerType;
  status?: BackupStatus;
  startedAt?: string | null;
}

export interface UpdateBackupRunPatch {
  status?: BackupStatus;
  s3ManifestKey?: string | null;
  manifestSha256?: string | null;
  projectsCount?: number;
  issuesCount?: number;
  attachmentsNewCount?: number;
  attachmentsDedupedCount?: number;
  bytesUploaded?: number;
  anomalyTriggered?: boolean;
  errorSummary?: string | null;
  checkpointJson?: BackupCheckpoint | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface CreateRestoreJobInput {
  sourceRunId: string;
  mode: RestoreMode;
  scopeType: RestoreScopeType;
  targetProjectKey?: string | null;
  dryRunDiffSummary?: (DryRunDiffReport['summary'] & { warnings?: string[] }) | null;
  dryRunConfirmed?: boolean;
  sourceDryRunJobId?: string | null;
  status: RestoreJobStatus;
  createdByAccountId: string;
}

export interface UpdateRestoreJobPatch {
  status?: RestoreJobStatus;
  dryRunDiffSummary?: (DryRunDiffReport['summary'] & { warnings?: string[] }) | null;
  dryRunConfirmed?: boolean;
  itemsRestored?: number;
  itemsFailed?: number;
  completedAt?: string | null;
}

export interface CreateAlertChannelInput {
  channelType: AlertChannelType;
  targetEncrypted: Buffer;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnAnomaly: boolean;
}

export interface AppendAuditLogInput {
  actorAccountId: string;
  action: string;
  resourceType: AuditLogEntry['resourceType'];
  resourceId?: string | null;
  details?: Record<string, string | number | boolean | null>;
}

/**
 * Strictly tenant-scoped metadata repository.
 * Every query method (except tenant lookup/bootstrap and scheduler enumeration)
 * requires an explicit tenantId verified from Atlassian's FIT JWT.
 * Zero customer Jira payloads or PII are stored in any table.
 */
export interface TenantRepository {
  ensureTenant(input: EnsureTenantInput): Promise<Tenant>;
  getTenantByCloudId(cloudId: string): Promise<Tenant | null>;
  getTenantByClerkOrgId(clerkOrgId: string): Promise<Tenant | null>;
  getTenantById(tenantId: string): Promise<Tenant | null>;
  listTenants(): Promise<Tenant[]>;

  upsertMember(tenantId: string, input: UpsertMemberInput): Promise<OrganizationMember>;
  getMemberById(tenantId: string, memberId: string): Promise<OrganizationMember | null>;
  getMemberByClerkUserId(tenantId: string, clerkUserId: string): Promise<OrganizationMember | null>;
  listMembers(tenantId: string): Promise<OrganizationMember[]>;
  updateMemberRole(tenantId: string, memberId: string, role: OrgRole): Promise<OrganizationMember | null>;
  updateMemberStatus(tenantId: string, memberId: string, status: MemberStatus): Promise<OrganizationMember | null>;
  countActiveOwners(tenantId: string): Promise<number>;
  suspendMemberAcrossTenants?(clerkUserId: string): Promise<number>;

  upsertSession(tenantId: string, input: UpsertSessionInput): Promise<UserSession>;
  getSessionById(tenantId: string, sessionId: string): Promise<UserSession | null>;
  getSessionByExternalId(externalSessionId: string): Promise<UserSession | null>;
  listSessionsForTenant(tenantId: string, limit?: number): Promise<UserSession[]>;
  listSessionsForActor(tenantId: string, actorAccountId: string, limit?: number): Promise<UserSession[]>;
  revokeSession(
    tenantId: string,
    sessionId: string,
    options?: { reason?: string | null; revokedByMemberId?: string | null }
  ): Promise<UserSession | null>;
  revokeSessionByExternalId(externalSessionId: string, reason?: string | null): Promise<UserSession | null>;
  revokeAllSessionsForMember(
    tenantId: string,
    memberId: string,
    options?: { reason?: string | null; revokedByMemberId?: string | null }
  ): Promise<number>;

  recordWebhookEventIfNew(provider: 'clerk', eventId: string, eventType: string): Promise<boolean>;

  getOrCreateExternalId(tenantId: string): Promise<string>;
  upsertStorageConnection(tenantId: string, input: UpsertStorageInput): Promise<StorageConnectionRecord>;
  getStorageConnection(tenantId: string): Promise<StorageConnectionRecord | null>;
  updateStorageVerification(
    tenantId: string,
    result: StorageVerificationResult
  ): Promise<StorageConnectionRecord | null>;

  getSchedule(tenantId: string): Promise<BackupSchedule | null>;
  upsertSchedule(tenantId: string, input: UpsertScheduleInput): Promise<BackupSchedule>;

  createBackupRun(tenantId: string, input: CreateBackupRunInput): Promise<BackupRun>;
  createBackupRunIfIdle?(
    tenantId: string,
    input: CreateBackupRunInput
  ): Promise<{ created: true; run: BackupRun } | { created: false; activeRun: BackupRun | null }>;
  updateBackupRun(tenantId: string, runId: string, patch: UpdateBackupRunPatch): Promise<BackupRun | null>;
  getBackupRun(tenantId: string, runId: string): Promise<BackupRun | null>;
  listBackupRuns(tenantId: string, limit?: number): Promise<BackupRun[]>;
  getLastCompletedBackupRun(tenantId: string, excludeRunId?: string): Promise<BackupRun | null>;

  createRestoreJob(tenantId: string, input: CreateRestoreJobInput): Promise<RestoreJobRecord>;
  claimDryRunForExecution?(tenantId: string, dryRunJobId: string): Promise<RestoreJobRecord | null>;
  updateRestoreJob(
    tenantId: string,
    restoreJobId: string,
    patch: UpdateRestoreJobPatch
  ): Promise<RestoreJobRecord | null>;
  getRestoreJob(tenantId: string, restoreJobId: string): Promise<RestoreJobRecord | null>;
  listRestoreJobs(tenantId: string, limit?: number): Promise<RestoreJobRecord[]>;

  createAlertChannel(tenantId: string, input: CreateAlertChannelInput): Promise<AlertChannel>;
  getAlertChannel(tenantId: string, channelId: string): Promise<AlertChannel | null>;
  listAlertChannels(tenantId: string): Promise<AlertChannel[]>;
  deleteAlertChannel(tenantId: string, channelId: string): Promise<boolean>;

  appendAuditLog(tenantId: string, input: AppendAuditLogInput): Promise<AuditLogEntry>;
  listAuditLogs(tenantId: string, limit?: number): Promise<AuditLogEntry[]>;

  ping?(): Promise<void>;
  close?(): Promise<void>;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapTenantRow(row: Record<string, unknown>): Tenant {
  return {
    id: String(row.id),
    cloudId: String(row.cloud_id),
    siteUrl: String(row.site_url),
    clerkOrgId: row.clerk_org_id ? String(row.clerk_org_id) : null,
    planTier: row.plan_tier as PlanTier,
    licensedUsers: Number(row.licensed_users),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at as Date | string) ?? new Date().toISOString()
  };
}

function mapMemberRow(row: Record<string, unknown>): OrganizationMember {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    clerkUserId: String(row.clerk_user_id),
    email: String(row.email),
    displayName: String(row.display_name),
    role: row.role as OrgRole,
    status: row.status as MemberStatus,
    lastLoginAt: toIso(row.last_login_at as Date | string | null),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at as Date | string) ?? new Date().toISOString()
  };
}

function mapSessionRow(row: Record<string, unknown>): UserSession {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    memberId: row.member_id ? String(row.member_id) : null,
    actorAccountId: String(row.actor_account_id),
    externalSessionId: String(row.external_session_id),
    authProvider: row.auth_provider as AuthProvider,
    ipHash: row.ip_hash ? String(row.ip_hash) : null,
    userAgentSummary: row.user_agent_summary ? String(row.user_agent_summary) : null,
    status: row.status as SessionStatus,
    revokedReason: row.revoked_reason ? String(row.revoked_reason) : null,
    revokedByMemberId: row.revoked_by_member_id ? String(row.revoked_by_member_id) : null,
    lastSeenAt: toIso(row.last_seen_at as Date | string) ?? new Date().toISOString(),
    expiresAt: toIso(row.expires_at as Date | string | null),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString(),
    revokedAt: toIso(row.revoked_at as Date | string | null)
  };
}

function mapStorageRow(row: Record<string, unknown>): StorageConnectionRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    provider: row.provider as StorageProvider,
    bucketName: String(row.bucket_name),
    region: row.region ? String(row.region) : null,
    prefix: String(row.prefix),
    awsRoleArn: row.aws_role_arn ? String(row.aws_role_arn) : null,
    awsExternalId: String(row.aws_external_id),
    encryptedSecretBlob: row.encrypted_secret_blob ? Buffer.from(row.encrypted_secret_blob as Uint8Array) : null,
    encryptionVerified: Boolean(row.encryption_verified),
    versioningVerified: Boolean(row.versioning_verified),
    noDeleteConfirmed: Boolean(row.no_delete_confirmed),
    lastVerifiedAt: toIso(row.last_verified_at as Date | string | null),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString()
  };
}

function mapScheduleRow(row: Record<string, unknown>): BackupSchedule {
  const filter = Array.isArray(row.project_filter) ? row.project_filter.map(String) : [];
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    enabled: Boolean(row.enabled),
    cronExpression: String(row.cron_expression),
    timezone: String(row.timezone),
    projectFilter: filter,
    includeAttachments: Boolean(row.include_attachments),
    anomalyDropThresholdPct: Number(row.anomaly_drop_threshold_pct),
    updatedAt: toIso(row.updated_at as Date | string) ?? new Date().toISOString()
  };
}

function mapBackupRunRow(row: Record<string, unknown>): BackupRun {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    triggerType: row.trigger_type as BackupTriggerType,
    status: row.status as BackupStatus,
    s3ManifestKey: row.s3_manifest_key ? String(row.s3_manifest_key) : null,
    manifestSha256: row.manifest_sha256 ? String(row.manifest_sha256) : null,
    projectsCount: Number(row.projects_count ?? 0),
    issuesCount: Number(row.issues_count ?? 0),
    attachmentsNewCount: Number(row.attachments_new_count ?? 0),
    attachmentsDedupedCount: Number(row.attachments_deduped_count ?? 0),
    bytesUploaded: Number(row.bytes_uploaded ?? 0),
    anomalyTriggered: Boolean(row.anomaly_triggered),
    errorSummary: row.error_summary ? String(row.error_summary) : null,
    checkpointJson: (row.checkpoint_json as BackupCheckpoint | null) ?? null,
    startedAt: toIso(row.started_at as Date | string | null),
    completedAt: toIso(row.completed_at as Date | string | null),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString()
  };
}

function mapRestoreJobRow(row: Record<string, unknown>): RestoreJobRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    sourceRunId: String(row.source_run_id),
    mode: row.mode as RestoreMode,
    scopeType: row.scope_type as RestoreScopeType,
    targetProjectKey: row.target_project_key ? String(row.target_project_key) : null,
    dryRunDiffSummary: (row.dry_run_diff_summary as RestoreJob['dryRunDiffSummary']) ?? null,
    dryRunConfirmed: Boolean(row.dry_run_confirmed),
    sourceDryRunJobId: row.source_dry_run_job_id ? String(row.source_dry_run_job_id) : null,
    status: row.status as RestoreJobStatus,
    itemsRestored: Number(row.items_restored ?? 0),
    itemsFailed: Number(row.items_failed ?? 0),
    createdByAccountId: String(row.created_by_account_id),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString(),
    completedAt: toIso(row.completed_at as Date | string | null)
  };
}

function mapAlertChannelRow(row: Record<string, unknown>): AlertChannel {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    channelType: row.channel_type as AlertChannelType,
    targetEncrypted: Buffer.from(row.target_encrypted as Uint8Array),
    notifyOnSuccess: Boolean(row.notify_on_success),
    notifyOnFailure: Boolean(row.notify_on_failure),
    notifyOnAnomaly: Boolean(row.notify_on_anomaly),
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString()
  };
}

function mapAuditLogRow(row: Record<string, unknown>): AuditLogEntry {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    actorAccountId: String(row.actor_account_id),
    action: String(row.action),
    resourceType: row.resource_type as AuditLogEntry['resourceType'],
    resourceId: row.resource_id ? String(row.resource_id) : null,
    details: (row.metadata as AuditLogEntry['details']) ?? {},
    createdAt: toIso(row.created_at as Date | string) ?? new Date().toISOString()
  };
}

export class PostgresRepository implements TenantRepository {
  private readonly pool: pg.Pool;

  constructor(databaseUrlOrPool: string | pg.Pool) {
    if (typeof databaseUrlOrPool === 'string') {
      const requiresSsl =
        /[?&]sslmode=(require|verify-full|verify-ca)\b/i.test(databaseUrlOrPool) ||
        /\.supabase\.(co|com)\b/i.test(databaseUrlOrPool) ||
        process.env.NODE_ENV === 'production';
      this.pool = new Pool({
        connectionString: databaseUrlOrPool,
        max: 20,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
        statement_timeout: 15_000,
        ...(requiresSsl ? { ssl: { rejectUnauthorized: true } } : {})
      });
    } else {
      this.pool = databaseUrlOrPool;
    }
  }

  public async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  public async ensureTenant(input: EnsureTenantInput): Promise<Tenant> {
    const res = await this.pool.query(
      `INSERT INTO tenants (cloud_id, site_url, clerk_org_id, plan_tier, licensed_users)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cloud_id) DO UPDATE
         SET site_url = EXCLUDED.site_url,
             clerk_org_id = COALESCE(EXCLUDED.clerk_org_id, tenants.clerk_org_id),
             updated_at = now()
       RETURNING *`,
      [
        input.cloudId,
        input.siteUrl,
        input.clerkOrgId ?? null,
        input.planTier ?? 'free',
        input.licensedUsers ?? 10
      ]
    );
    return mapTenantRow(res.rows[0] as Record<string, unknown>);
  }

  public async getTenantByCloudId(cloudId: string): Promise<Tenant | null> {
    const res = await this.pool.query(`SELECT * FROM tenants WHERE cloud_id = $1 LIMIT 1`, [cloudId]);
    return res.rows[0] ? mapTenantRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getTenantByClerkOrgId(clerkOrgId: string): Promise<Tenant | null> {
    const res = await this.pool.query(`SELECT * FROM tenants WHERE clerk_org_id = $1 LIMIT 1`, [clerkOrgId]);
    return res.rows[0] ? mapTenantRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getTenantById(tenantId: string): Promise<Tenant | null> {
    const res = await this.pool.query(`SELECT * FROM tenants WHERE id = $1 LIMIT 1`, [tenantId]);
    return res.rows[0] ? mapTenantRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listTenants(): Promise<Tenant[]> {
    const res = await this.pool.query(`SELECT * FROM tenants ORDER BY created_at ASC`);
    return res.rows.map((r) => mapTenantRow(r as Record<string, unknown>));
  }

  public async upsertMember(tenantId: string, input: UpsertMemberInput): Promise<OrganizationMember> {
    const res = await this.pool.query(
      `INSERT INTO organization_members (tenant_id, clerk_user_id, email, display_name, role, status, last_login_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, clerk_user_id) DO UPDATE
         SET email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             role = CASE WHEN $8::boolean THEN organization_members.role ELSE EXCLUDED.role END,
             last_login_at = COALESCE(EXCLUDED.last_login_at, organization_members.last_login_at),
             updated_at = now()
       RETURNING *`,
      [
        tenantId,
        input.clerkUserId,
        input.email,
        input.displayName,
        input.role,
        input.status ?? 'active',
        input.lastLoginAt ?? null,
        Boolean(input.preserveExistingRole)
      ]
    );
    return mapMemberRow(res.rows[0] as Record<string, unknown>);
  }

  public async getMemberById(tenantId: string, memberId: string): Promise<OrganizationMember | null> {
    const res = await this.pool.query(
      `SELECT * FROM organization_members WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, memberId]
    );
    return res.rows[0] ? mapMemberRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getMemberByClerkUserId(tenantId: string, clerkUserId: string): Promise<OrganizationMember | null> {
    const res = await this.pool.query(
      `SELECT * FROM organization_members WHERE tenant_id = $1 AND clerk_user_id = $2 LIMIT 1`,
      [tenantId, clerkUserId]
    );
    return res.rows[0] ? mapMemberRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listMembers(tenantId: string): Promise<OrganizationMember[]> {
    const res = await this.pool.query(
      `SELECT * FROM organization_members WHERE tenant_id = $1 ORDER BY created_at ASC`,
      [tenantId]
    );
    return res.rows.map((r) => mapMemberRow(r as Record<string, unknown>));
  }

  public async updateMemberRole(
    tenantId: string,
    memberId: string,
    role: OrgRole
  ): Promise<OrganizationMember | null> {
    const res = await this.pool.query(
      `UPDATE organization_members
       SET role = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [tenantId, memberId, role]
    );
    return res.rows[0] ? mapMemberRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async updateMemberStatus(
    tenantId: string,
    memberId: string,
    status: MemberStatus
  ): Promise<OrganizationMember | null> {
    const res = await this.pool.query(
      `UPDATE organization_members
       SET status = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [tenantId, memberId, status]
    );
    return res.rows[0] ? mapMemberRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async countActiveOwners(tenantId: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT count(*)::int AS cnt FROM organization_members
       WHERE tenant_id = $1 AND role = 'owner' AND status = 'active'`,
      [tenantId]
    );
    return Number((res.rows[0] as Record<string, unknown>)?.cnt ?? 0);
  }

  public async suspendMemberAcrossTenants(clerkUserId: string): Promise<number> {
    const res = await this.pool.query(
      `WITH updated AS (
         UPDATE organization_members
         SET status = 'suspended', updated_at = now()
         WHERE clerk_user_id = $1 AND status <> 'suspended'
         RETURNING id, tenant_id
       )
       UPDATE user_sessions us
       SET status = 'revoked',
           revoked_reason = 'user_deleted_in_clerk',
           revoked_at = now()
       FROM updated u
       WHERE us.member_id = u.id AND us.status = 'active'`,
      [clerkUserId]
    );
    return res.rowCount ?? 0;
  }

  public async upsertSession(tenantId: string, input: UpsertSessionInput): Promise<UserSession> {
    const res = await this.pool.query(
      `INSERT INTO user_sessions (
         tenant_id, member_id, actor_account_id, external_session_id,
         auth_provider, ip_hash, user_agent_summary, status, last_seen_at, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', now(), $8)
       ON CONFLICT (external_session_id) DO UPDATE
         SET last_seen_at = now(),
             ip_hash = COALESCE(EXCLUDED.ip_hash, user_sessions.ip_hash),
             user_agent_summary = COALESCE(EXCLUDED.user_agent_summary, user_sessions.user_agent_summary),
             expires_at = COALESCE(EXCLUDED.expires_at, user_sessions.expires_at)
       RETURNING *`,
      [
        tenantId,
        input.memberId ?? null,
        input.actorAccountId,
        input.externalSessionId,
        input.authProvider,
        input.ipHash ?? null,
        input.userAgentSummary ?? null,
        input.expiresAt ?? null
      ]
    );
    return mapSessionRow(res.rows[0] as Record<string, unknown>);
  }

  public async getSessionById(tenantId: string, sessionId: string): Promise<UserSession | null> {
    const res = await this.pool.query(
      `SELECT * FROM user_sessions WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, sessionId]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getSessionByExternalId(externalSessionId: string): Promise<UserSession | null> {
    const res = await this.pool.query(
      `SELECT * FROM user_sessions WHERE external_session_id = $1 LIMIT 1`,
      [externalSessionId]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listSessionsForTenant(tenantId: string, limit = 100): Promise<UserSession[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      `SELECT * FROM user_sessions WHERE tenant_id = $1 ORDER BY last_seen_at DESC LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => mapSessionRow(r as Record<string, unknown>));
  }

  public async listSessionsForActor(
    tenantId: string,
    actorAccountId: string,
    limit = 50
  ): Promise<UserSession[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const res = await this.pool.query(
      `SELECT * FROM user_sessions
       WHERE tenant_id = $1 AND actor_account_id = $2
       ORDER BY last_seen_at DESC LIMIT $3`,
      [tenantId, actorAccountId, safeLimit]
    );
    return res.rows.map((r) => mapSessionRow(r as Record<string, unknown>));
  }

  public async revokeSession(
    tenantId: string,
    sessionId: string,
    options: { reason?: string | null; revokedByMemberId?: string | null } = {}
  ): Promise<UserSession | null> {
    const res = await this.pool.query(
      `UPDATE user_sessions
       SET status = 'revoked',
           revoked_reason = COALESCE($3, revoked_reason),
           revoked_by_member_id = COALESCE($4, revoked_by_member_id),
           revoked_at = COALESCE(revoked_at, now())
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [tenantId, sessionId, options.reason ?? null, options.revokedByMemberId ?? null]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async revokeSessionByExternalId(
    externalSessionId: string,
    reason?: string | null
  ): Promise<UserSession | null> {
    const res = await this.pool.query(
      `UPDATE user_sessions
       SET status = 'revoked',
           revoked_reason = COALESCE($2, revoked_reason),
           revoked_at = COALESCE(revoked_at, now())
       WHERE external_session_id = $1
       RETURNING *`,
      [externalSessionId, reason ?? null]
    );
    return res.rows[0] ? mapSessionRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async revokeAllSessionsForMember(
    tenantId: string,
    memberId: string,
    options: { reason?: string | null; revokedByMemberId?: string | null } = {}
  ): Promise<number> {
    const res = await this.pool.query(
      `UPDATE user_sessions
       SET status = 'revoked',
           revoked_reason = COALESCE($3, revoked_reason),
           revoked_by_member_id = COALESCE($4, revoked_by_member_id),
           revoked_at = now()
       WHERE tenant_id = $1 AND member_id = $2 AND status = 'active'`,
      [tenantId, memberId, options.reason ?? null, options.revokedByMemberId ?? null]
    );
    return res.rowCount ?? 0;
  }

  public async recordWebhookEventIfNew(
    provider: 'clerk',
    eventId: string,
    eventType: string
  ): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO webhook_events (provider, event_id, event_type)
       VALUES ($1, $2, $3)
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING id`,
      [provider, eventId, eventType]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async getOrCreateExternalId(tenantId: string): Promise<string> {
    const existing = await this.getStorageConnection(tenantId);
    if (existing?.awsExternalId) {
      return existing.awsExternalId;
    }
    const externalId = generateExternalId();
    const res = await this.pool.query(
      `INSERT INTO storage_connections (tenant_id, provider, bucket_name, prefix, aws_external_id)
       VALUES ($1, 'aws_s3', 'pending-onboarding', 'vaults3-jira/', $2)
       RETURNING aws_external_id`,
      [tenantId, externalId]
    );
    return String((res.rows[0] as Record<string, unknown>).aws_external_id);
  }

  public async upsertStorageConnection(
    tenantId: string,
    input: UpsertStorageInput
  ): Promise<StorageConnectionRecord> {
    const existing = await this.getStorageConnection(tenantId);
    const externalId = input.awsExternalId ?? existing?.awsExternalId ?? generateExternalId();

    if (existing) {
      const res = await this.pool.query(
        `UPDATE storage_connections
         SET provider = $2,
             bucket_name = $3,
             region = $4,
             prefix = $5,
             aws_role_arn = $6,
             aws_external_id = $7,
             encrypted_secret_blob = $8,
             encryption_verified = false,
             versioning_verified = false,
             no_delete_confirmed = false,
             last_verified_at = NULL
         WHERE tenant_id = $1 AND id = $9
         RETURNING *`,
        [
          tenantId,
          input.provider,
          input.bucketName,
          input.region ?? null,
          input.prefix,
          input.awsRoleArn ?? null,
          externalId,
          input.encryptedSecretBlob ?? null,
          existing.id
        ]
      );
      return mapStorageRow(res.rows[0] as Record<string, unknown>);
    }

    const res = await this.pool.query(
      `INSERT INTO storage_connections (
         tenant_id, provider, bucket_name, region, prefix,
         aws_role_arn, aws_external_id, encrypted_secret_blob
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        tenantId,
        input.provider,
        input.bucketName,
        input.region ?? null,
        input.prefix,
        input.awsRoleArn ?? null,
        externalId,
        input.encryptedSecretBlob ?? null
      ]
    );
    return mapStorageRow(res.rows[0] as Record<string, unknown>);
  }

  public async getStorageConnection(tenantId: string): Promise<StorageConnectionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM storage_connections WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] ? mapStorageRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async updateStorageVerification(
    tenantId: string,
    result: StorageVerificationResult
  ): Promise<StorageConnectionRecord | null> {
    const res = await this.pool.query(
      `UPDATE storage_connections
       SET encryption_verified = $2,
           versioning_verified = $3,
           no_delete_confirmed = $4,
           last_verified_at = $5
       WHERE tenant_id = $1
       RETURNING *`,
      [
        tenantId,
        result.encryptionVerified,
        result.versioningVerified,
        result.noDeleteConfirmed,
        result.checkedAt ?? new Date().toISOString()
      ]
    );
    return res.rows[0] ? mapStorageRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getSchedule(tenantId: string): Promise<BackupSchedule | null> {
    const res = await this.pool.query(
      `SELECT * FROM backup_schedules WHERE tenant_id = $1 LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] ? mapScheduleRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async upsertSchedule(tenantId: string, input: UpsertScheduleInput): Promise<BackupSchedule> {
    const res = await this.pool.query(
      `INSERT INTO backup_schedules (
         tenant_id, enabled, cron_expression, timezone,
         project_filter, include_attachments, anomaly_drop_threshold_pct, updated_at
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, now())
       ON CONFLICT (tenant_id) DO UPDATE
         SET enabled = EXCLUDED.enabled,
             cron_expression = EXCLUDED.cron_expression,
             timezone = EXCLUDED.timezone,
             project_filter = EXCLUDED.project_filter,
             include_attachments = EXCLUDED.include_attachments,
             anomaly_drop_threshold_pct = EXCLUDED.anomaly_drop_threshold_pct,
             updated_at = now()
       RETURNING *`,
      [
        tenantId,
        input.enabled,
        input.cronExpression,
        input.timezone,
        JSON.stringify(input.projectFilter),
        input.includeAttachments,
        input.anomalyDropThresholdPct
      ]
    );
    return mapScheduleRow(res.rows[0] as Record<string, unknown>);
  }

  public async createBackupRun(tenantId: string, input: CreateBackupRunInput): Promise<BackupRun> {
    const res = await this.pool.query(
      `INSERT INTO backup_runs (tenant_id, trigger_type, status, started_at)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [tenantId, input.triggerType, input.status ?? 'queued', input.startedAt ?? null]
    );
    return mapBackupRunRow(res.rows[0] as Record<string, unknown>);
  }

  public async createBackupRunIfIdle(
    tenantId: string,
    input: CreateBackupRunInput
  ): Promise<{ created: true; run: BackupRun } | { created: false; activeRun: BackupRun | null }> {
    try {
      const run = await this.createBackupRun(tenantId, input);
      return { created: true, run };
    } catch (err) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === '23505') {
        const activeRes = await this.pool.query(
          `SELECT * FROM backup_runs
           WHERE tenant_id = $1 AND status IN ('queued', 'running')
           ORDER BY created_at DESC LIMIT 1`,
          [tenantId]
        );
        return {
          created: false,
          activeRun: activeRes.rows[0]
            ? mapBackupRunRow(activeRes.rows[0] as Record<string, unknown>)
            : null
        };
      }
      throw err;
    }
  }

  public async updateBackupRun(
    tenantId: string,
    runId: string,
    patch: UpdateBackupRunPatch
  ): Promise<BackupRun | null> {
    const res = await this.pool.query(
      `UPDATE backup_runs
       SET status = COALESCE($3, status),
           s3_manifest_key = CASE WHEN $4::boolean THEN $5 ELSE s3_manifest_key END,
           manifest_sha256 = CASE WHEN $6::boolean THEN $7 ELSE manifest_sha256 END,
           projects_count = COALESCE($8, projects_count),
           issues_count = COALESCE($9, issues_count),
           attachments_new_count = COALESCE($10, attachments_new_count),
           attachments_deduped_count = COALESCE($11, attachments_deduped_count),
           bytes_uploaded = COALESCE($12, bytes_uploaded),
           anomaly_triggered = COALESCE($13, anomaly_triggered),
           error_summary = CASE WHEN $14::boolean THEN $15 ELSE error_summary END,
           checkpoint_json = CASE WHEN $16::boolean THEN $17::jsonb ELSE checkpoint_json END,
           started_at = CASE WHEN $18::boolean THEN $19::timestamptz ELSE started_at END,
           completed_at = CASE WHEN $20::boolean THEN $21::timestamptz ELSE completed_at END
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [
        tenantId,
        runId,
        patch.status ?? null,
        patch.s3ManifestKey !== undefined,
        patch.s3ManifestKey ?? null,
        patch.manifestSha256 !== undefined,
        patch.manifestSha256 ?? null,
        patch.projectsCount ?? null,
        patch.issuesCount ?? null,
        patch.attachmentsNewCount ?? null,
        patch.attachmentsDedupedCount ?? null,
        patch.bytesUploaded ?? null,
        patch.anomalyTriggered ?? null,
        patch.errorSummary !== undefined,
        patch.errorSummary ?? null,
        patch.checkpointJson !== undefined,
        patch.checkpointJson !== undefined ? JSON.stringify(patch.checkpointJson) : null,
        patch.startedAt !== undefined,
        patch.startedAt ?? null,
        patch.completedAt !== undefined,
        patch.completedAt ?? null
      ]
    );
    return res.rows[0] ? mapBackupRunRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getBackupRun(tenantId: string, runId: string): Promise<BackupRun | null> {
    const res = await this.pool.query(
      `SELECT * FROM backup_runs WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, runId]
    );
    return res.rows[0] ? mapBackupRunRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listBackupRuns(tenantId: string, limit = 50): Promise<BackupRun[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      `SELECT * FROM backup_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => mapBackupRunRow(r as Record<string, unknown>));
  }

  public async getLastCompletedBackupRun(
    tenantId: string,
    excludeRunId?: string
  ): Promise<BackupRun | null> {
    if (excludeRunId) {
      const res = await this.pool.query(
        `SELECT * FROM backup_runs
         WHERE tenant_id = $1 AND status = 'completed' AND id <> $2
         ORDER BY completed_at DESC NULLS LAST, created_at DESC
         LIMIT 1`,
        [tenantId, excludeRunId]
      );
      return res.rows[0] ? mapBackupRunRow(res.rows[0] as Record<string, unknown>) : null;
    }
    const res = await this.pool.query(
      `SELECT * FROM backup_runs
       WHERE tenant_id = $1 AND status = 'completed'
       ORDER BY completed_at DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] ? mapBackupRunRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async createRestoreJob(
    tenantId: string,
    input: CreateRestoreJobInput
  ): Promise<RestoreJobRecord> {
    const res = await this.pool.query(
      `INSERT INTO restore_jobs (
         tenant_id, source_run_id, mode, scope_type, target_project_key,
         dry_run_diff_summary, dry_run_confirmed, source_dry_run_job_id,
         status, created_by_account_id
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
       RETURNING *`,
      [
        tenantId,
        input.sourceRunId,
        input.mode,
        input.scopeType,
        input.targetProjectKey ?? null,
        JSON.stringify(input.dryRunDiffSummary ?? null),
        input.dryRunConfirmed ?? false,
        input.sourceDryRunJobId ?? null,
        input.status,
        input.createdByAccountId
      ]
    );
    return mapRestoreJobRow(res.rows[0] as Record<string, unknown>);
  }

  public async claimDryRunForExecution(
    tenantId: string,
    dryRunJobId: string
  ): Promise<RestoreJobRecord | null> {
    const res = await this.pool.query(
      `UPDATE restore_jobs
       SET dry_run_confirmed = true,
           status = 'queued'
       WHERE tenant_id = $1
         AND id = $2
         AND mode = 'dry_run'
         AND status = 'awaiting_confirmation'
       RETURNING *`,
      [tenantId, dryRunJobId]
    );
    return res.rows[0] ? mapRestoreJobRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async updateRestoreJob(
    tenantId: string,
    restoreJobId: string,
    patch: UpdateRestoreJobPatch
  ): Promise<RestoreJobRecord | null> {
    const res = await this.pool.query(
      `UPDATE restore_jobs
       SET status = COALESCE($3, status),
           dry_run_diff_summary = CASE WHEN $4::boolean THEN $5::jsonb ELSE dry_run_diff_summary END,
           dry_run_confirmed = COALESCE($6, dry_run_confirmed),
           items_restored = COALESCE($7, items_restored),
           items_failed = COALESCE($8, items_failed),
           completed_at = CASE WHEN $9::boolean THEN $10::timestamptz ELSE completed_at END
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [
        tenantId,
        restoreJobId,
        patch.status ?? null,
        patch.dryRunDiffSummary !== undefined,
        patch.dryRunDiffSummary !== undefined ? JSON.stringify(patch.dryRunDiffSummary) : null,
        patch.dryRunConfirmed ?? null,
        patch.itemsRestored ?? null,
        patch.itemsFailed ?? null,
        patch.completedAt !== undefined,
        patch.completedAt ?? null
      ]
    );
    return res.rows[0] ? mapRestoreJobRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async getRestoreJob(
    tenantId: string,
    restoreJobId: string
  ): Promise<RestoreJobRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM restore_jobs WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, restoreJobId]
    );
    return res.rows[0] ? mapRestoreJobRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listRestoreJobs(tenantId: string, limit = 50): Promise<RestoreJobRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      `SELECT * FROM restore_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => mapRestoreJobRow(r as Record<string, unknown>));
  }

  public async createAlertChannel(
    tenantId: string,
    input: CreateAlertChannelInput
  ): Promise<AlertChannel> {
    const res = await this.pool.query(
      `INSERT INTO alert_channels (
         tenant_id, channel_type, target_encrypted,
         notify_on_success, notify_on_failure, notify_on_anomaly
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        tenantId,
        input.channelType,
        input.targetEncrypted,
        input.notifyOnSuccess,
        input.notifyOnFailure,
        input.notifyOnAnomaly
      ]
    );
    return mapAlertChannelRow(res.rows[0] as Record<string, unknown>);
  }

  public async getAlertChannel(tenantId: string, channelId: string): Promise<AlertChannel | null> {
    const res = await this.pool.query(
      `SELECT * FROM alert_channels WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, channelId]
    );
    return res.rows[0] ? mapAlertChannelRow(res.rows[0] as Record<string, unknown>) : null;
  }

  public async listAlertChannels(tenantId: string): Promise<AlertChannel[]> {
    const res = await this.pool.query(
      `SELECT * FROM alert_channels WHERE tenant_id = $1 ORDER BY created_at DESC`,
      [tenantId]
    );
    return res.rows.map((r) => mapAlertChannelRow(r as Record<string, unknown>));
  }

  public async deleteAlertChannel(tenantId: string, channelId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM alert_channels WHERE tenant_id = $1 AND id = $2`,
      [tenantId, channelId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async appendAuditLog(
    tenantId: string,
    input: AppendAuditLogInput
  ): Promise<AuditLogEntry> {
    const res = await this.pool.query(
      `INSERT INTO audit_logs (
         tenant_id, actor_account_id, action, resource_type, resource_id, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING *`,
      [
        tenantId,
        input.actorAccountId,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        JSON.stringify(input.details ?? {})
      ]
    );
    return mapAuditLogRow(res.rows[0] as Record<string, unknown>);
  }

  public async listAuditLogs(tenantId: string, limit = 100): Promise<AuditLogEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const res = await this.pool.query(
      `SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => mapAuditLogRow(r as Record<string, unknown>));
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * Deterministic in-memory TenantRepository for unit tests, integration tests,
 * and zero-dependency local dev preview. Enforces strict tenantId scoping.
 */
export class InMemoryRepository implements TenantRepository {
  private readonly tenants = new Map<string, Tenant>();
  private readonly tenantIdByCloudId = new Map<string, string>();
  private readonly tenantIdByClerkOrgId = new Map<string, string>();
  private readonly members = new Map<string, OrganizationMember>();
  private readonly sessions = new Map<string, UserSession>();
  private readonly sessionIdByExternalId = new Map<string, string>();
  private readonly webhookEvents = new Set<string>();
  private readonly storage = new Map<string, StorageConnectionRecord>();
  private readonly schedules = new Map<string, BackupSchedule>();
  private readonly runs = new Map<string, BackupRun>();
  private readonly restores = new Map<string, RestoreJobRecord>();
  private readonly alertChannels = new Map<string, AlertChannel>();
  private readonly auditLogs: AuditLogEntry[] = [];

  private clone<T>(value: T): T {
    return structuredClone(value);
  }

  private cloneStorage(conn: StorageConnectionRecord): StorageConnectionRecord {
    return {
      ...conn,
      encryptedSecretBlob: conn.encryptedSecretBlob ? Buffer.from(conn.encryptedSecretBlob) : null
    };
  }

  private cloneChannel(channel: AlertChannel): AlertChannel {
    return {
      ...channel,
      targetEncrypted: Buffer.from(channel.targetEncrypted)
    };
  }

  public async ensureTenant(input: EnsureTenantInput): Promise<Tenant> {
    const now = new Date().toISOString();
    const existingId = this.tenantIdByCloudId.get(input.cloudId);
    if (existingId) {
      const existing = this.tenants.get(existingId)!;
      const updated: Tenant = {
        ...existing,
        siteUrl: input.siteUrl,
        clerkOrgId: input.clerkOrgId ?? existing.clerkOrgId ?? null,
        updatedAt: now
      };
      this.tenants.set(existingId, updated);
      if (updated.clerkOrgId) {
        this.tenantIdByClerkOrgId.set(updated.clerkOrgId, updated.id);
      }
      return this.clone(updated);
    }

    const tenant: Tenant = {
      id: crypto.randomUUID(),
      cloudId: input.cloudId,
      siteUrl: input.siteUrl,
      clerkOrgId: input.clerkOrgId ?? null,
      planTier: input.planTier ?? 'free',
      licensedUsers: input.licensedUsers ?? 10,
      createdAt: now,
      updatedAt: now
    };
    this.tenants.set(tenant.id, tenant);
    this.tenantIdByCloudId.set(tenant.cloudId, tenant.id);
    if (tenant.clerkOrgId) {
      this.tenantIdByClerkOrgId.set(tenant.clerkOrgId, tenant.id);
    }
    return this.clone(tenant);
  }

  public async getTenantByCloudId(cloudId: string): Promise<Tenant | null> {
    const id = this.tenantIdByCloudId.get(cloudId);
    if (!id) return null;
    const t = this.tenants.get(id);
    return t ? this.clone(t) : null;
  }

  public async getTenantByClerkOrgId(clerkOrgId: string): Promise<Tenant | null> {
    const id = this.tenantIdByClerkOrgId.get(clerkOrgId);
    if (!id) return null;
    const t = this.tenants.get(id);
    return t ? this.clone(t) : null;
  }

  public async getTenantById(tenantId: string): Promise<Tenant | null> {
    const t = this.tenants.get(tenantId);
    return t ? this.clone(t) : null;
  }

  public async listTenants(): Promise<Tenant[]> {
    return Array.from(this.tenants.values()).map((t) => this.clone(t));
  }

  public async upsertMember(tenantId: string, input: UpsertMemberInput): Promise<OrganizationMember> {
    const now = new Date().toISOString();
    const existing = Array.from(this.members.values()).find(
      (m) => m.tenantId === tenantId && m.clerkUserId === input.clerkUserId
    );
    if (existing) {
      const updated: OrganizationMember = {
        ...existing,
        email: input.email,
        displayName: input.displayName,
        role: input.preserveExistingRole ? existing.role : input.role,
        lastLoginAt: input.lastLoginAt ?? existing.lastLoginAt ?? null,
        updatedAt: now
      };
      this.members.set(existing.id, updated);
      return this.clone(updated);
    }
    const created: OrganizationMember = {
      id: crypto.randomUUID(),
      tenantId,
      clerkUserId: input.clerkUserId,
      email: input.email,
      displayName: input.displayName,
      role: input.role,
      status: input.status ?? 'active',
      lastLoginAt: input.lastLoginAt ?? null,
      createdAt: now,
      updatedAt: now
    };
    this.members.set(created.id, created);
    return this.clone(created);
  }

  public async getMemberById(tenantId: string, memberId: string): Promise<OrganizationMember | null> {
    const m = this.members.get(memberId);
    if (!m || m.tenantId !== tenantId) return null;
    return this.clone(m);
  }

  public async getMemberByClerkUserId(tenantId: string, clerkUserId: string): Promise<OrganizationMember | null> {
    const m = Array.from(this.members.values()).find(
      (entry) => entry.tenantId === tenantId && entry.clerkUserId === clerkUserId
    );
    return m ? this.clone(m) : null;
  }

  public async listMembers(tenantId: string): Promise<OrganizationMember[]> {
    return Array.from(this.members.values())
      .filter((m) => m.tenantId === tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => this.clone(m));
  }

  public async updateMemberRole(
    tenantId: string,
    memberId: string,
    role: OrgRole
  ): Promise<OrganizationMember | null> {
    const existing = this.members.get(memberId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const updated: OrganizationMember = {
      ...existing,
      role,
      updatedAt: new Date().toISOString()
    };
    this.members.set(memberId, updated);
    return this.clone(updated);
  }

  public async updateMemberStatus(
    tenantId: string,
    memberId: string,
    status: MemberStatus
  ): Promise<OrganizationMember | null> {
    const existing = this.members.get(memberId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const updated: OrganizationMember = {
      ...existing,
      status,
      updatedAt: new Date().toISOString()
    };
    this.members.set(memberId, updated);
    return this.clone(updated);
  }

  public async countActiveOwners(tenantId: string): Promise<number> {
    return Array.from(this.members.values()).filter(
      (m) => m.tenantId === tenantId && m.role === 'owner' && m.status === 'active'
    ).length;
  }

  public async suspendMemberAcrossTenants(clerkUserId: string): Promise<number> {
    let revokedCount = 0;
    const now = new Date().toISOString();
    for (const member of this.members.values()) {
      if (member.clerkUserId !== clerkUserId) continue;
      if (member.status !== 'suspended') {
        this.members.set(member.id, { ...member, status: 'suspended', updatedAt: now });
      }
      revokedCount += await this.revokeAllSessionsForMember(member.tenantId, member.id, {
        reason: 'user_deleted_in_clerk'
      });
    }
    return revokedCount;
  }

  public async upsertSession(tenantId: string, input: UpsertSessionInput): Promise<UserSession> {
    const now = new Date().toISOString();
    const existingId = this.sessionIdByExternalId.get(input.externalSessionId);
    if (existingId) {
      const existing = this.sessions.get(existingId)!;
      const updated: UserSession = {
        ...existing,
        lastSeenAt: now,
        ipHash: input.ipHash ?? existing.ipHash ?? null,
        userAgentSummary: input.userAgentSummary ?? existing.userAgentSummary ?? null,
        expiresAt: input.expiresAt ?? existing.expiresAt ?? null
      };
      this.sessions.set(existingId, updated);
      return this.clone(updated);
    }
    const created: UserSession = {
      id: crypto.randomUUID(),
      tenantId,
      memberId: input.memberId ?? null,
      actorAccountId: input.actorAccountId,
      externalSessionId: input.externalSessionId,
      authProvider: input.authProvider,
      ipHash: input.ipHash ?? null,
      userAgentSummary: input.userAgentSummary ?? null,
      status: 'active',
      revokedReason: null,
      revokedByMemberId: null,
      lastSeenAt: now,
      expiresAt: input.expiresAt ?? null,
      createdAt: now,
      revokedAt: null
    };
    this.sessions.set(created.id, created);
    this.sessionIdByExternalId.set(created.externalSessionId, created.id);
    return this.clone(created);
  }

  public async getSessionById(tenantId: string, sessionId: string): Promise<UserSession | null> {
    const s = this.sessions.get(sessionId);
    if (!s || s.tenantId !== tenantId) return null;
    return this.clone(s);
  }

  public async getSessionByExternalId(externalSessionId: string): Promise<UserSession | null> {
    const id = this.sessionIdByExternalId.get(externalSessionId);
    if (!id) return null;
    const s = this.sessions.get(id);
    return s ? this.clone(s) : null;
  }

  public async listSessionsForTenant(tenantId: string, limit = 100): Promise<UserSession[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return Array.from(this.sessions.values())
      .filter((s) => s.tenantId === tenantId)
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, safeLimit)
      .map((s) => this.clone(s));
  }

  public async listSessionsForActor(
    tenantId: string,
    actorAccountId: string,
    limit = 50
  ): Promise<UserSession[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    return Array.from(this.sessions.values())
      .filter((s) => s.tenantId === tenantId && s.actorAccountId === actorAccountId)
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, safeLimit)
      .map((s) => this.clone(s));
  }

  public async revokeSession(
    tenantId: string,
    sessionId: string,
    options: { reason?: string | null; revokedByMemberId?: string | null } = {}
  ): Promise<UserSession | null> {
    const existing = this.sessions.get(sessionId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const updated: UserSession = {
      ...existing,
      status: 'revoked',
      revokedReason: options.reason ?? existing.revokedReason ?? null,
      revokedByMemberId: options.revokedByMemberId ?? existing.revokedByMemberId ?? null,
      revokedAt: existing.revokedAt ?? new Date().toISOString()
    };
    this.sessions.set(sessionId, updated);
    return this.clone(updated);
  }

  public async revokeSessionByExternalId(
    externalSessionId: string,
    reason?: string | null
  ): Promise<UserSession | null> {
    const id = this.sessionIdByExternalId.get(externalSessionId);
    if (!id) return null;
    const existing = this.sessions.get(id)!;
    const updated: UserSession = {
      ...existing,
      status: 'revoked',
      revokedReason: reason ?? existing.revokedReason ?? null,
      revokedAt: existing.revokedAt ?? new Date().toISOString()
    };
    this.sessions.set(id, updated);
    return this.clone(updated);
  }

  public async revokeAllSessionsForMember(
    tenantId: string,
    memberId: string,
    options: { reason?: string | null; revokedByMemberId?: string | null } = {}
  ): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    for (const s of this.sessions.values()) {
      if (s.tenantId === tenantId && s.memberId === memberId && s.status === 'active') {
        this.sessions.set(s.id, {
          ...s,
          status: 'revoked',
          revokedReason: options.reason ?? s.revokedReason ?? null,
          revokedByMemberId: options.revokedByMemberId ?? s.revokedByMemberId ?? null,
          revokedAt: now
        });
        count += 1;
      }
    }
    return count;
  }

  public async recordWebhookEventIfNew(
    provider: 'clerk',
    eventId: string,
    _eventType: string
  ): Promise<boolean> {
    const exactKey = `${provider}:${eventId}`;
    if (this.webhookEvents.has(exactKey)) {
      return false;
    }
    this.webhookEvents.add(exactKey);
    return true;
  }

  public async getOrCreateExternalId(tenantId: string): Promise<string> {
    const existing = this.storage.get(tenantId);
    if (existing?.awsExternalId) {
      return existing.awsExternalId;
    }
    const created: StorageConnectionRecord = {
      id: crypto.randomUUID(),
      tenantId,
      provider: 'aws_s3',
      bucketName: 'pending-onboarding',
      region: 'us-east-1',
      prefix: 'vaults3-jira/',
      awsRoleArn: null,
      awsExternalId: generateExternalId(),
      encryptedSecretBlob: null,
      encryptionVerified: false,
      versioningVerified: false,
      noDeleteConfirmed: false,
      lastVerifiedAt: null,
      createdAt: new Date().toISOString()
    };
    this.storage.set(tenantId, created);
    return created.awsExternalId;
  }

  public async upsertStorageConnection(
    tenantId: string,
    input: UpsertStorageInput
  ): Promise<StorageConnectionRecord> {
    const existing = this.storage.get(tenantId);
    const record: StorageConnectionRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      tenantId,
      provider: input.provider,
      bucketName: input.bucketName,
      region: input.region ?? null,
      prefix: input.prefix,
      awsRoleArn: input.awsRoleArn ?? null,
      awsExternalId: input.awsExternalId ?? existing?.awsExternalId ?? generateExternalId(),
      encryptedSecretBlob: input.encryptedSecretBlob ? Buffer.from(input.encryptedSecretBlob) : null,
      encryptionVerified: false,
      versioningVerified: false,
      noDeleteConfirmed: false,
      lastVerifiedAt: null,
      createdAt: existing?.createdAt ?? new Date().toISOString()
    };
    this.storage.set(tenantId, record);
    return this.cloneStorage(record);
  }

  public async getStorageConnection(tenantId: string): Promise<StorageConnectionRecord | null> {
    const record = this.storage.get(tenantId);
    return record ? this.cloneStorage(record) : null;
  }

  public async updateStorageVerification(
    tenantId: string,
    result: StorageVerificationResult
  ): Promise<StorageConnectionRecord | null> {
    const existing = this.storage.get(tenantId);
    if (!existing) return null;
    const updated: StorageConnectionRecord = {
      ...existing,
      encryptionVerified: result.encryptionVerified,
      versioningVerified: result.versioningVerified,
      noDeleteConfirmed: result.noDeleteConfirmed,
      lastVerifiedAt: result.checkedAt ?? new Date().toISOString()
    };
    this.storage.set(tenantId, updated);
    return this.cloneStorage(updated);
  }

  public async getSchedule(tenantId: string): Promise<BackupSchedule | null> {
    const s = this.schedules.get(tenantId);
    return s ? this.clone(s) : null;
  }

  public async upsertSchedule(tenantId: string, input: UpsertScheduleInput): Promise<BackupSchedule> {
    const existing = this.schedules.get(tenantId);
    const schedule: BackupSchedule = {
      id: existing?.id ?? crypto.randomUUID(),
      tenantId,
      enabled: input.enabled,
      cronExpression: input.cronExpression,
      timezone: input.timezone,
      projectFilter: [...input.projectFilter],
      includeAttachments: input.includeAttachments,
      anomalyDropThresholdPct: input.anomalyDropThresholdPct,
      updatedAt: new Date().toISOString()
    };
    this.schedules.set(tenantId, schedule);
    return this.clone(schedule);
  }

  public async createBackupRun(tenantId: string, input: CreateBackupRunInput): Promise<BackupRun> {
    const run: BackupRun = {
      id: crypto.randomUUID(),
      tenantId,
      triggerType: input.triggerType,
      status: input.status ?? 'queued',
      s3ManifestKey: null,
      manifestSha256: null,
      projectsCount: 0,
      issuesCount: 0,
      attachmentsNewCount: 0,
      attachmentsDedupedCount: 0,
      bytesUploaded: 0,
      anomalyTriggered: false,
      errorSummary: null,
      checkpointJson: null,
      startedAt: input.startedAt ?? null,
      completedAt: null,
      createdAt: new Date().toISOString()
    };
    this.runs.set(run.id, run);
    return this.clone(run);
  }

  public async createBackupRunIfIdle(
    tenantId: string,
    input: CreateBackupRunInput
  ): Promise<{ created: true; run: BackupRun } | { created: false; activeRun: BackupRun | null }> {
    const active = Array.from(this.runs.values()).find(
      (r) => r.tenantId === tenantId && (r.status === 'queued' || r.status === 'running')
    );
    if (active) {
      return { created: false, activeRun: this.clone(active) };
    }
    const run = await this.createBackupRun(tenantId, input);
    return { created: true, run };
  }

  public async claimDryRunForExecution(
    tenantId: string,
    dryRunJobId: string
  ): Promise<RestoreJobRecord | null> {
    const existing = this.restores.get(dryRunJobId);
    if (
      !existing ||
      existing.tenantId !== tenantId ||
      existing.mode !== 'dry_run' ||
      existing.status !== 'awaiting_confirmation'
    ) {
      return null;
    }
    const claimed: RestoreJobRecord = {
      ...existing,
      dryRunConfirmed: true,
      status: 'queued'
    };
    this.restores.set(dryRunJobId, claimed);
    return this.clone(claimed);
  }

  public async updateBackupRun(
    tenantId: string,
    runId: string,
    patch: UpdateBackupRunPatch
  ): Promise<BackupRun | null> {
    const existing = this.runs.get(runId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const updated: BackupRun = {
      ...existing,
      ...patch,
      s3ManifestKey: patch.s3ManifestKey !== undefined ? patch.s3ManifestKey : existing.s3ManifestKey,
      manifestSha256: patch.manifestSha256 !== undefined ? patch.manifestSha256 : existing.manifestSha256,
      errorSummary: patch.errorSummary !== undefined ? patch.errorSummary : existing.errorSummary,
      checkpointJson: patch.checkpointJson !== undefined ? patch.checkpointJson : existing.checkpointJson,
      startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
      completedAt: patch.completedAt !== undefined ? patch.completedAt : existing.completedAt
    };
    this.runs.set(runId, updated);
    return this.clone(updated);
  }

  public async getBackupRun(tenantId: string, runId: string): Promise<BackupRun | null> {
    const run = this.runs.get(runId);
    if (!run || run.tenantId !== tenantId) return null;
    return this.clone(run);
  }

  public async listBackupRuns(tenantId: string, limit = 50): Promise<BackupRun[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return Array.from(this.runs.values())
      .filter((r) => r.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((r) => this.clone(r));
  }

  public async getLastCompletedBackupRun(
    tenantId: string,
    excludeRunId?: string
  ): Promise<BackupRun | null> {
    const match = Array.from(this.runs.values())
      .filter((r) => r.tenantId === tenantId && r.status === 'completed' && r.id !== excludeRunId)
      .sort((a, b) => (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt))[0];
    return match ? this.clone(match) : null;
  }

  public async createRestoreJob(
    tenantId: string,
    input: CreateRestoreJobInput
  ): Promise<RestoreJobRecord> {
    const job: RestoreJobRecord = {
      id: crypto.randomUUID(),
      tenantId,
      sourceRunId: input.sourceRunId,
      mode: input.mode,
      scopeType: input.scopeType,
      targetProjectKey: input.targetProjectKey ?? null,
      dryRunDiffSummary: input.dryRunDiffSummary ? this.clone(input.dryRunDiffSummary) : null,
      dryRunConfirmed: input.dryRunConfirmed ?? false,
      sourceDryRunJobId: input.sourceDryRunJobId ?? null,
      status: input.status,
      itemsRestored: 0,
      itemsFailed: 0,
      createdByAccountId: input.createdByAccountId,
      createdAt: new Date().toISOString(),
      completedAt: null
    };
    this.restores.set(job.id, job);
    return this.clone(job);
  }

  public async updateRestoreJob(
    tenantId: string,
    restoreJobId: string,
    patch: UpdateRestoreJobPatch
  ): Promise<RestoreJobRecord | null> {
    const existing = this.restores.get(restoreJobId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const updated: RestoreJobRecord = {
      ...existing,
      status: patch.status ?? existing.status,
      dryRunDiffSummary:
        patch.dryRunDiffSummary !== undefined
          ? patch.dryRunDiffSummary
            ? this.clone(patch.dryRunDiffSummary)
            : null
          : existing.dryRunDiffSummary,
      dryRunConfirmed: patch.dryRunConfirmed ?? existing.dryRunConfirmed,
      itemsRestored: patch.itemsRestored ?? existing.itemsRestored,
      itemsFailed: patch.itemsFailed ?? existing.itemsFailed,
      completedAt: patch.completedAt !== undefined ? patch.completedAt : existing.completedAt
    };
    this.restores.set(restoreJobId, updated);
    return this.clone(updated);
  }

  public async getRestoreJob(
    tenantId: string,
    restoreJobId: string
  ): Promise<RestoreJobRecord | null> {
    const job = this.restores.get(restoreJobId);
    if (!job || job.tenantId !== tenantId) return null;
    return this.clone(job);
  }

  public async listRestoreJobs(tenantId: string, limit = 50): Promise<RestoreJobRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return Array.from(this.restores.values())
      .filter((r) => r.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((r) => this.clone(r));
  }

  public async createAlertChannel(
    tenantId: string,
    input: CreateAlertChannelInput
  ): Promise<AlertChannel> {
    const channel: AlertChannel = {
      id: crypto.randomUUID(),
      tenantId,
      channelType: input.channelType,
      targetEncrypted: Buffer.from(input.targetEncrypted),
      notifyOnSuccess: input.notifyOnSuccess,
      notifyOnFailure: input.notifyOnFailure,
      notifyOnAnomaly: input.notifyOnAnomaly,
      createdAt: new Date().toISOString()
    };
    this.alertChannels.set(channel.id, channel);
    return this.cloneChannel(channel);
  }

  public async getAlertChannel(tenantId: string, channelId: string): Promise<AlertChannel | null> {
    const ch = this.alertChannels.get(channelId);
    if (!ch || ch.tenantId !== tenantId) return null;
    return this.cloneChannel(ch);
  }

  public async listAlertChannels(tenantId: string): Promise<AlertChannel[]> {
    return Array.from(this.alertChannels.values())
      .filter((c) => c.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => this.cloneChannel(c));
  }

  public async deleteAlertChannel(tenantId: string, channelId: string): Promise<boolean> {
    const ch = this.alertChannels.get(channelId);
    if (!ch || ch.tenantId !== tenantId) return false;
    return this.alertChannels.delete(channelId);
  }

  public async appendAuditLog(
    tenantId: string,
    input: AppendAuditLogInput
  ): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      id: crypto.randomUUID(),
      tenantId,
      actorAccountId: input.actorAccountId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      details: input.details ? this.clone(input.details) : {},
      createdAt: new Date().toISOString()
    };
    this.auditLogs.push(entry);
    return this.clone(entry);
  }

  public async listAuditLogs(tenantId: string, limit = 100): Promise<AuditLogEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    return this.auditLogs
      .filter((e) => e.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((e) => this.clone(e));
  }
}
