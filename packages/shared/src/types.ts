export type StorageProvider = 'aws_s3' | 'cloudflare_r2' | 'azure_blob';

export type PlanTier = 'free' | 'standard' | 'annual' | 'partner_nfr';

export type BackupStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed';

export type BackupTriggerType = 'scheduled' | 'manual';

export type RestoreMode = 'dry_run' | 'execute';

export type RestoreScopeType = 'single_issue' | 'jql_batch' | 'project';

export type RestoreJobStatus = 'queued' | 'running' | 'awaiting_confirmation' | 'completed' | 'partial' | 'failed';

export type AlertChannelType = 'slack' | 'teams' | 'email' | 'webhook';

export type AuthProvider = 'clerk' | 'forge_fit';

export type OrgRole = 'owner' | 'admin' | 'operator' | 'viewer';

export type MemberStatus = 'active' | 'invited' | 'suspended';

export type SessionStatus = 'active' | 'revoked' | 'expired';

export type Permission =
  | 'overview:read'
  | 'runs:read'
  | 'runs:trigger'
  | 'snapshots:read'
  | 'snapshots:verify'
  | 'storage:read'
  | 'storage:manage'
  | 'storage:verify'
  | 'schedules:read'
  | 'schedules:manage'
  | 'restores:read'
  | 'restores:dry_run'
  | 'restores:execute'
  | 'alerts:read'
  | 'alerts:manage'
  | 'compliance:export'
  | 'audit:read'
  | 'sessions:own_manage'
  | 'members:read'
  | 'members:manage'
  | 'members:manage_owners'
  | 'sessions:org_manage';

export interface Tenant {
  id: string;
  cloudId: string;
  siteUrl: string;
  clerkOrgId?: string | null;
  planTier: PlanTier;
  licensedUsers: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationMember {
  id: string;
  tenantId: string;
  clerkUserId: string;
  email: string;
  displayName: string;
  role: OrgRole;
  status: MemberStatus;
  lastLoginAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserSession {
  id: string;
  tenantId: string;
  memberId?: string | null;
  actorAccountId: string;
  externalSessionId: string;
  authProvider: AuthProvider;
  ipHash?: string | null;
  userAgentSummary?: string | null;
  status: SessionStatus;
  revokedReason?: string | null;
  revokedByMemberId?: string | null;
  lastSeenAt: string;
  expiresAt?: string | null;
  createdAt: string;
  revokedAt?: string | null;
}

export interface UserSessionPublic {
  id: string;
  tenantId: string;
  memberId?: string | null;
  memberEmail?: string | null;
  memberDisplayName?: string | null;
  actorAccountId: string;
  authProvider: AuthProvider;
  userAgentSummary?: string | null;
  status: SessionStatus;
  revokedReason?: string | null;
  isCurrent: boolean;
  lastSeenAt: string;
  expiresAt?: string | null;
  createdAt: string;
  revokedAt?: string | null;
}

export interface StorageVerificationResult {
  encryptionVerified: boolean;
  versioningVerified: boolean;
  writeVerified: boolean;
  noDeleteConfirmed: boolean;
  error?: string;
  checkedAt?: string;
}

export interface StorageConnection {
  id: string;
  tenantId: string;
  provider: StorageProvider;
  bucketName: string;
  region?: string | null;
  prefix: string;
  awsRoleArn?: string | null;
  awsExternalId: string;
  encryptedSecretBlob?: Buffer | null;
  encryptionVerified: boolean;
  versioningVerified: boolean;
  lastVerifiedAt?: string | null;
  createdAt: string;
}

/** Redacted view safe to return over API responses (never includes secrets). */
export type StorageConnectionPublic = Omit<StorageConnection, 'encryptedSecretBlob'> & {
  hasEncryptedSecret: boolean;
};

export interface BackupSchedule {
  id: string;
  tenantId: string;
  enabled: boolean;
  cronExpression: string;
  timezone: string;
  projectFilter: string[];
  includeAttachments: boolean;
  anomalyDropThresholdPct: number;
  updatedAt: string;
}

export interface BackupCheckpoint {
  runId: string;
  phase: 'metadata' | 'projects' | 'attachments' | 'manifest' | 'completed';
  completedProjectKeys: string[];
  currentProjectKey?: string;
  nextPageToken?: string;
  projectsCount: number;
  issuesCount: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  updatedAt: string;
}

export interface BackupRun {
  id: string;
  tenantId: string;
  triggerType: BackupTriggerType;
  status: BackupStatus;
  s3ManifestKey?: string | null;
  manifestSha256?: string | null;
  projectsCount: number;
  issuesCount: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  anomalyTriggered: boolean;
  errorSummary?: string | null;
  checkpointJson?: BackupCheckpoint | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

export interface FieldDiffEntry {
  field: string;
  label: string;
  snapshotValue: string | null;
  liveValue: string | null;
  changed: boolean;
  warning?: string;
}

export interface DryRunIssueDiff {
  issueKey: string;
  issueType: string;
  action: 'create' | 'update' | 'skip';
  fields: FieldDiffEntry[];
  missingCustomFields: string[];
  deactivatedAssignee?: {
    accountId: string;
    displayName?: string;
  };
  deletedIssueType?: boolean;
  attachmentsToRestore: number;
  commentsToRestore: number;
  worklogsToRestore: number;
  warnings: string[];
}

export interface DryRunDiffReport {
  sourceRunId: string;
  scopeType: RestoreScopeType;
  targetProjectKey?: string;
  generatedAt: string;
  summary: {
    totalIssues: number;
    toCreate: number;
    toUpdate: number;
    toSkip: number;
    missingCustomFieldsCount: number;
    unmappedUsersCount: number;
    deletedIssueTypesCount: number;
    attachmentsCount: number;
    commentsCount: number;
    worklogsCount: number;
    estimatedApiWrites: number;
  };
  issues: DryRunIssueDiff[];
  warnings: string[];
}

export interface RestoreExecutionResult {
  sourceRunId: string;
  scopeType: RestoreScopeType;
  targetProjectKey?: string;
  status: 'completed' | 'partial' | 'failed';
  itemsRestored: number;
  itemsFailed: number;
  issueKeyMap: Record<string, string>;
  attachmentsRestored: number;
  commentsRestored: number;
  worklogsRestored: number;
  linksRestored: number;
  sprintsAssigned: number;
  warnings: string[];
  errors: Array<{ issueKey?: string; step: string; message: string }>;
  completedAt: string;
}

export interface RestoreJob {
  id: string;
  tenantId: string;
  sourceRunId: string;
  mode: RestoreMode;
  scopeType: RestoreScopeType;
  targetProjectKey?: string | null;
  dryRunDiffSummary?: DryRunDiffReport['summary'] & { warnings?: string[] } | null;
  status: RestoreJobStatus;
  itemsRestored: number;
  itemsFailed: number;
  createdByAccountId: string;
  createdAt: string;
  completedAt?: string | null;
}

export interface AlertChannel {
  id: string;
  tenantId: string;
  channelType: AlertChannelType;
  label?: string;
  targetEncrypted: Buffer;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnAnomaly: boolean;
  createdAt: string;
}

/** Redacted view safe for API responses (never includes webhook URLs or emails). */
export type AlertChannelPublic = Omit<AlertChannel, 'targetEncrypted'> & {
  hasTarget: boolean;
};

export interface AlertEvent {
  id?: string;
  tenantId: string;
  eventType: 'backup_success' | 'backup_failure' | 'backup_partial' | 'anomaly_detected' | 'test';
  severity: 'info' | 'warning' | 'high';
  title: string;
  message: string;
  runId?: string;
  metadata?: Record<string, string | number | boolean>;
  occurredAt: string;
}

export interface SnapshotProjectEntry {
  projectKey: string;
  projectName?: string;
  projectId?: string;
  issueCount: number;
  commentCount: number;
  worklogCount: number;
  changelogCount: number;
  attachmentCount: number;
  files: {
    issues: string;
    comments: string;
    worklogs: string;
    changelogs: string;
    attachmentsIndex: string;
  };
  checksums: Record<string, string>;
}

export interface SnapshotManifest {
  schemaVersion: string;
  runId: string;
  cloudId: string;
  siteUrl: string;
  triggerType: BackupTriggerType;
  incrementalSince?: string;
  startedAt: string;
  completedAt: string;
  prefix: string;
  snapshotDir: string;
  projectsCount: number;
  issuesCount: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  metadataFiles: {
    projects: string;
    fields: string;
    issuetypes: string;
    boardsSprints: string;
  };
  metadataChecksums: Record<string, string>;
  projects: SnapshotProjectEntry[];
}

export interface AuditLogEntry {
  id: string;
  tenantId: string;
  actorAccountId: string;
  action: string;
  resourceType:
    | 'tenant'
    | 'storage'
    | 'schedule'
    | 'backup'
    | 'restore'
    | 'alert'
    | 'compliance'
    | 'auth'
    | 'member'
    | 'session';
  resourceId?: string | null;
  details?: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface Soc2ReportData {
  certificateId: string;
  generatedAt: string;
  cloudId: string;
  siteUrl: string;
  planTier: PlanTier;
  storageProvider: StorageProvider;
  bucketName: string;
  region?: string | null;
  encryptionVerified: boolean;
  versioningVerified: boolean;
  leastPrivilegeNoDeleteConfirmed: boolean;
  lastStorageVerifiedAt?: string | null;
  scheduleEnabled: boolean;
  cronExpression: string;
  timezone: string;
  anomalyDropThresholdPct: number;
  ninetyDayTotalRuns: number;
  ninetyDaySuccessfulRuns: number;
  ninetyDaySuccessRatePct: number;
  lastSuccessfulBackupAt?: string | null;
  lastRestoreTestAt?: string | null;
  totalProtectedIssues: number;
  dedupSavingsPct: number;
  recentManifests: Array<{
    runId: string;
    completedAt: string;
    issuesCount: number;
    manifestKey: string;
    manifestSha256: string;
  }>;
}
