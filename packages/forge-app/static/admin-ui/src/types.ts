export type StorageProvider = 'aws_s3' | 'cloudflare_r2' | 'azure_blob';
export type PlanTier = 'free' | 'standard' | 'annual' | 'partner_nfr';
export type BackupStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed';
export type RestoreScopeType = 'single_issue' | 'jql_batch' | 'project';
export type AlertChannelType = 'slack' | 'teams' | 'email' | 'webhook';

export interface TenantInfo {
  id: string;
  cloudId: string;
  siteUrl: string;
  planTier: PlanTier;
  licensedUsers: number;
}

export interface StorageVerificationResult {
  encryptionVerified: boolean;
  versioningVerified: boolean;
  writeVerified: boolean;
  noDeleteConfirmed: boolean;
  checkedAt: string;
  error?: string;
}

export interface StorageConnectionDto {
  id: string;
  provider: StorageProvider;
  bucketName: string;
  region?: string | null;
  prefix: string;
  awsRoleArn?: string | null;
  awsExternalId: string;
  encryptionVerified: boolean;
  versioningVerified: boolean;
  writeVerified?: boolean;
  noDeleteConfirmed?: boolean;
  lastVerifiedAt?: string | null;
  createdAt: string;
}

export interface OnboardingLinksDto {
  externalId: string;
  vaultS3AwsAccountId: string;
  cloudFormationLaunchUrl: string;
  templateUrl: string;
  terraformSnippet: string;
  supportedProviders: StorageProvider[];
}

export interface ConnectStoragePayload {
  provider: StorageProvider;
  bucketName: string;
  region?: string;
  prefix: string;
  awsRoleArn?: string;
  r2AccountId?: string;
  r2AccessKeyId?: string;
  r2SecretAccessKey?: string;
  azureAccountName?: string;
  azureContainerName?: string;
  azureSasToken?: string;
}

export interface BackupRunDto {
  id: string;
  triggerType: 'scheduled' | 'manual';
  status: BackupStatus;
  s3ManifestKey?: string | null;
  manifestSha256?: string | null;
  projectsCount: number;
  issuesCount: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  anomalyTriggered: boolean;
  anomalyMessage?: string | null;
  errorSummary?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

export interface AnomalyAlertSummary {
  triggered: boolean;
  severity: 'high' | 'medium';
  message: string;
  detectedAt: string;
  runId: string;
  drops: Array<{
    scope: string;
    previousCount: number;
    currentCount: number;
    dropPct: number;
  }>;
}

export interface OverviewDto {
  tenant: TenantInfo;
  storageConnected: boolean;
  storageProvider?: StorageProvider | null;
  storageBucket?: string | null;
  lastBackup: BackupRunDto | null;
  totalProtectedIssues: number;
  dedupSavingsPct: number;
  dedupSavedBytes: number;
  health30DayPct: number;
  lastRestoreTestAt?: string | null;
  dailyRuns: Array<{
    date: string;
    runId: string;
    status: BackupStatus;
    issuesCount: number;
    durationSeconds: number;
  }>;
  activeAnomaly: AnomalyAlertSummary | null;
  recentRuns: BackupRunDto[];
}

export interface BackupScheduleDto {
  id?: string;
  enabled: boolean;
  cronExpression: string;
  timezone: string;
  projectFilter: string[];
  includeAttachments: boolean;
  anomalyDropThresholdPct: number;
  updatedAt?: string;
}

export interface SnapshotProjectSummary {
  key: string;
  name: string;
  issueCount: number;
  commentCount: number;
  attachmentCount: number;
  dedupRatioPct: number;
}

export interface SnapshotManifestDto {
  runId: string;
  snapshotTimestamp: string;
  schemaVersion: string;
  manifestSha256: string;
  s3ManifestKey: string;
  totalIssues: number;
  totalComments: number;
  totalAttachments: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  dedupSavingsPct: number;
  projects: SnapshotProjectSummary[];
}

export interface SnapshotIssueItem {
  issueId: string;
  issueKey: string;
  projectKey: string;
  issueType: string;
  summary: string;
  status: string;
  priority: string;
  assigneeName: string | null;
  assigneeActive: boolean;
  commentsCount: number;
  attachmentsCount: number;
  updatedAt: string;
}

export interface FieldDiffEntry {
  field: string;
  label: string;
  snapshotValue: string;
  currentLiveValue: string;
  changed: boolean;
  recommended: boolean;
}

export interface DryRunIssueDiff {
  issueKey: string;
  summary: string;
  action: 'create' | 'update' | 'skip';
  issueType: string;
  fields: FieldDiffEntry[];
  warnings: string[];
  attachmentsToRestore: number;
  commentsToRestore: number;
}

export interface DryRunWarning {
  code: 'deactivated_assignee' | 'missing_custom_field' | 'closed_sprint' | 'deleted_issue_type';
  severity: 'warning' | 'info';
  message: string;
  affectedIssues: string[];
}

export interface DryRunDiffReport {
  restoreJobId: string;
  sourceRunId: string;
  scopeType: RestoreScopeType;
  targetProjectKey?: string;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  estimatedApiWrites: number;
  estimatedAttachments: number;
  warnings: DryRunWarning[];
  availableFallbackUsers: Array<{ accountId: string; displayName: string; email: string }>;
  issues: DryRunIssueDiff[];
}

export interface RestoreRequestPayload {
  sourceRunId: string;
  scopeType: RestoreScopeType;
  issueKey?: string;
  jql?: string;
  projectKey?: string;
  targetProjectKey?: string;
}

export interface RestoreExecutePayload {
  restoreJobId: string;
  dryRunConfirmed: true;
  selectedFields: Record<string, string[]>;
  fallbackAssigneeAccountId?: string;
  targetProjectKey?: string;
}

export interface RestoreExecutionResult {
  restoreJobId: string;
  status: 'completed' | 'partial' | 'failed';
  itemsRestored: number;
  itemsFailed: number;
  apiWritesExecuted: number;
  completedAt: string;
  summary: string;
}

export interface RestoreHistoryDto {
  id: string;
  sourceRunId: string;
  mode: 'dry_run' | 'execute';
  scopeType: RestoreScopeType;
  targetProjectKey?: string | null;
  status: string;
  itemsRestored: number;
  itemsFailed: number;
  createdByAccountId: string;
  createdAt: string;
  completedAt?: string | null;
}

export interface AlertChannelDto {
  id: string;
  channelType: AlertChannelType;
  label: string;
  targetPreview: string;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnAnomaly: boolean;
  createdAt: string;
}

export interface CreateAlertChannelPayload {
  channelType: AlertChannelType;
  label: string;
  target: string;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnAnomaly: boolean;
}

export type OrgRole = 'owner' | 'admin' | 'operator' | 'viewer';
export type MemberStatus = 'active' | 'invited' | 'suspended';
export type SessionStatus = 'active' | 'revoked' | 'expired';

export interface OrgMemberDto {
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

export interface UserSessionDto {
  id: string;
  tenantId: string;
  memberId?: string | null;
  memberEmail?: string | null;
  memberDisplayName?: string | null;
  actorAccountId: string;
  authProvider: 'clerk' | 'forge_fit';
  userAgentSummary?: string | null;
  status: SessionStatus;
  revokedReason?: string | null;
  isCurrent: boolean;
  lastSeenAt: string;
  expiresAt?: string | null;
  createdAt: string;
  revokedAt?: string | null;
}

export interface AuthMeDto {
  authProvider: 'clerk' | 'forge_fit';
  role: OrgRole;
  permissions: string[];
  user: {
    accountId: string;
    clerkUserId: string | null;
    email: string | null;
    displayName: string;
    memberId: string | null;
    status: MemberStatus;
  };
  tenant: TenantInfo & { clerkOrgId?: string | null };
  session: UserSessionDto | null;
}
