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

export interface SnapshotIntegrityResultDto {
  runId: string;
  verified: boolean;
  checkedFiles: number;
  mismatchedFiles: Array<{ key: string; expectedSha256: string; actualSha256: string }>;
  missingFiles: string[];
  manifestHashMatches: boolean;
  checkedAt: string;
}

export type DriftSeverity = 'critical' | 'warning' | 'info';
export type DriftChangeType = 'added' | 'removed' | 'modified';

export interface ConfigDriftItemDto {
  category: string;
  id: string;
  name: string;
  changeType: DriftChangeType;
  severity: DriftSeverity;
  summary: string;
  changedKeys?: string[];
}

export interface SnapshotIssueChangeDto {
  issueKey: string;
  projectKey: string;
  issueType: string;
  changeType: DriftChangeType;
  summary: string;
  previousSummary?: string;
  changedFields: string[];
  previousStatus?: string;
  currentStatus?: string;
}

export interface SnapshotCompareReportDto {
  baseRunId: string;
  targetRunId: string;
  baseCompletedAt: string;
  targetCompletedAt: string;
  generatedAt: string;
  summary: {
    issuesAdded: number;
    issuesRemoved: number;
    issuesModified: number;
    configAdded: number;
    configRemoved: number;
    configModified: number;
    criticalDriftCount: number;
    warningDriftCount: number;
  };
  issueChanges: SnapshotIssueChangeDto[];
  configDrift: ConfigDriftItemDto[];
  truncated: boolean;
}

export interface ComplianceControlItemDto {
  id: string;
  framework: 'SOC 2' | 'ISO 27001' | 'GDPR' | 'Ransomware';
  control: string;
  detail: string;
  status: 'pass' | 'warning' | 'fail';
}

export interface CompliancePostureDto {
  generatedAt: string;
  overallScorePct: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D';
  rpoRto: {
    targetRpoHours: number;
    measuredRpoHours: number | null;
    rpoCompliant: boolean;
    targetRtoMinutes: number;
    avgBackupDurationMinutes: number | null;
    maxBackupDurationMinutes: number | null;
    rtoBaselineHealthy: boolean;
    lastRestoreDrillAt: string | null;
    daysSinceLastRestoreDrill: number | null;
    restoreDrillHealthy: boolean;
  };
  health30dPct: number;
  health90dPct: number;
  dedupSavingsPct: number;
  totalProtectedIssues: number;
  configCoverageCategories: number;
  configCoverageTotal: number;
  controls: ComplianceControlItemDto[];
  auditEventsCount: number;
}

export interface AuditLogDto {
  id: string;
  actorAccountId: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  details?: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export type BillingPlanId = 'starter' | 'pro' | 'enterprise';
export type BillingCycleMonths = 1 | 3 | 6 | 12;

export interface BillingPlanDto {
  id: BillingPlanId;
  name: string;
  tagline: string;
  monthlyPriceUsd: number;
  includedUsers: number;
  recommended?: boolean;
  ctaLabel: string;
  features: string[];
  badge?: string;
}

export interface BillingCycleDto {
  months: BillingCycleMonths;
  label: string;
  shortLabel: string;
  discountPct: number;
  badge?: string;
}

export interface BillingPromoDto {
  code: string;
  label: string;
  description: string;
  discountPct: number;
  minCycleMonths: BillingCycleMonths | null;
  allowedPlans: BillingPlanId[] | null;
}

export interface PricingQuoteDto {
  planId: BillingPlanId;
  planName: string;
  cycleMonths: BillingCycleMonths;
  baseMonthlyUsd: number;
  subtotalUsd: number;
  cycleDiscountPct: number;
  cycleDiscountUsd: number;
  promoCode: string | null;
  promoDiscountPct: number;
  promoDiscountUsd: number;
  effectiveDiscountPct: number;
  totalUsd: number;
  effectiveMonthlyUsd: number;
  totalSavingsUsd: number;
  currency: 'USD';
  promoMessage?: string;
}

export interface BillingCatalogDto {
  currentPlanTier: string;
  licensedUsers: number;
  plans: BillingPlanDto[];
  cycles: BillingCycleDto[];
  promos: BillingPromoDto[];
  referralTerms: {
    referrerCreditUsd: number;
    friendDiscountPct: number;
  };
}

export interface ReferralSummaryDto {
  referralCode: string;
  referralUrl: string;
  referrerCreditUsd: number;
  friendDiscountPct: number;
  totalClicks: number;
  totalSignups: number;
  convertedCount: number;
  creditBalanceUsd: number;
  pendingCreditUsd: number;
  redeemedCode: string | null;
}
