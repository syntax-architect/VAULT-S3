/**
 * Unified VaultS3 Admin UI API Client.
 *
 * Transport priority:
 *  1. Embedded Atlassian Forge Custom UI (`@forge/bridge` `invoke` injected
 *     on window or dynamically imported when running inside Jira Cloud).
 *  2. Direct HTTP fetch to `import.meta.env.VITE_API_URL` (for local backend dev).
 *  3. Interactive Preview/Demo Mode (clearly badged "Preview Mode") when opened
 *     standalone without Jira or a live backend URL.
 */

import type {
  AlertChannelDto,
  AuditLogDto,
  AuthMeDto,
  BackupRunDto,
  BackupScheduleDto,
  BillingCatalogDto,
  BillingCycleMonths,
  BillingPlanId,
  CompliancePostureDto,
  ConnectStoragePayload,
  CreateAlertChannelPayload,
  DryRunDiffReport,
  MemberStatus,
  OnboardingLinksDto,
  OrgMemberDto,
  OrgRole,
  OverviewDto,
  PricingQuoteDto,
  ReferralSummaryDto,
  RestoreExecutePayload,
  RestoreExecutionResult,
  RestoreHistoryDto,
  RestoreRequestPayload,
  SnapshotCompareReportDto,
  SnapshotIntegrityResultDto,
  SnapshotIssueItem,
  SnapshotManifestDto,
  StorageConnectionDto,
  StorageVerificationResult,
  UserSessionDto,
} from '../types';

export type ApiMode = 'forge' | 'http' | 'demo';

type ForgeInvokeFn = <T = unknown>(functionKey: string, payload?: Record<string, unknown>) => Promise<T>;

interface BridgeWindow {
  __forgeInvoke?: ForgeInvokeFn;
  __vaults3GetAuthToken?: () => Promise<string | null>;
  Clerk?: {
    session?: {
      getToken?: (options?: { template?: string }) => Promise<string | null>;
    } | null;
    signOut?: () => Promise<void>;
  };
  AP?: unknown;
}

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

async function getClerkAuthHeaders(): Promise<Record<string, string>> {
  const w = window as unknown as BridgeWindow;
  try {
    const token =
      typeof w.__vaults3GetAuthToken === 'function'
        ? await w.__vaults3GetAuthToken()
        : typeof w.Clerk?.session?.getToken === 'function'
          ? await w.Clerk.session.getToken()
          : null;
    if (token && token.trim().length > 0) {
      return {
        authorization: `Bearer ${token.trim()}`,
        'x-auth-provider': 'clerk',
      };
    }
  } catch {
    // Fail-closed: backend will reject unauthenticated requests with 401
  }
  return {};
}

function getForgeInvoke(): ForgeInvokeFn | null {
  const w = window as unknown as BridgeWindow;
  if (typeof w.__forgeInvoke === 'function') {
    return w.__forgeInvoke;
  }
  return null;
}

export function detectApiMode(): ApiMode {
  if (getForgeInvoke()) return 'forge';
  if (API_BASE) return 'http';
  return 'demo';
}

const HTTP_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      signal: init?.signal ?? controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

async function httpJson<T>(path: string, init?: RequestInit): Promise<T> {
  const authHeaders = await getClerkAuthHeaders();
  const res = await fetchWithTimeout(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...authHeaders,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { message?: string; error?: string };
      msg = err.message || err.error || msg;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Realistic Interactive Demo Store (Preview Mode)
// ---------------------------------------------------------------------------

function makeDaysAgoIso(daysAgo: number, hour = 2, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(hour, minute, 0, 0);
  return d.toISOString();
}

const DEMO_RUNS: BackupRunDto[] = [
  {
    id: 'run_20261225_0200',
    triggerType: 'scheduled',
    status: 'completed',
    s3ManifestKey: 'vaults3-jira/snapshots/2026-12-25T02-00-00Z_run_20261225_0200/manifest.json',
    manifestSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    projectsCount: 6,
    issuesCount: 11842,
    attachmentsNewCount: 47,
    attachmentsDedupedCount: 18412,
    bytesUploaded: 142_606_336,
    anomalyTriggered: true,
    anomalyMessage:
      'Project CORE issue count dropped from 3,120 to 2,846 (-8.78%), exceeding your 5.00% Anomaly Guard threshold.',
    startedAt: makeDaysAgoIso(0, 2, 0),
    completedAt: makeDaysAgoIso(0, 2, 4),
    createdAt: makeDaysAgoIso(0, 2, 0),
  },
  {
    id: 'run_20261224_0200',
    triggerType: 'scheduled',
    status: 'completed',
    s3ManifestKey: 'vaults3-jira/snapshots/2026-12-24T02-00-00Z_run_20261224_0200/manifest.json',
    manifestSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    projectsCount: 6,
    issuesCount: 12116,
    attachmentsNewCount: 63,
    attachmentsDedupedCount: 18349,
    bytesUploaded: 188_743_680,
    anomalyTriggered: false,
    startedAt: makeDaysAgoIso(1, 2, 0),
    completedAt: makeDaysAgoIso(1, 2, 5),
    createdAt: makeDaysAgoIso(1, 2, 0),
  },
  {
    id: 'run_20261223_1430',
    triggerType: 'manual',
    status: 'completed',
    s3ManifestKey: 'vaults3-jira/snapshots/2026-12-23T14-30-00Z_run_20261223_1430/manifest.json',
    manifestSha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
    projectsCount: 6,
    issuesCount: 12098,
    attachmentsNewCount: 12,
    attachmentsDedupedCount: 18337,
    bytesUploaded: 39_845_888,
    anomalyTriggered: false,
    startedAt: makeDaysAgoIso(2, 14, 30),
    completedAt: makeDaysAgoIso(2, 14, 32),
    createdAt: makeDaysAgoIso(2, 14, 30),
  },
  {
    id: 'run_20261222_0200',
    triggerType: 'scheduled',
    status: 'partial',
    s3ManifestKey: 'vaults3-jira/snapshots/2026-12-22T02-00-00Z_run_20261222_0200/manifest.json',
    manifestSha256: 'd4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35',
    projectsCount: 6,
    issuesCount: 12041,
    attachmentsNewCount: 51,
    attachmentsDedupedCount: 18286,
    bytesUploaded: 154_140_672,
    anomalyTriggered: false,
    errorSummary: '2 attachment downloads timed out after Jira 429 retry window; retried cleanly on next run.',
    startedAt: makeDaysAgoIso(3, 2, 0),
    completedAt: makeDaysAgoIso(3, 2, 8),
    createdAt: makeDaysAgoIso(3, 2, 0),
  },
  {
    id: 'run_20261221_0200',
    triggerType: 'scheduled',
    status: 'completed',
    s3ManifestKey: 'vaults3-jira/snapshots/2026-12-21T02-00-00Z_run_20261221_0200/manifest.json',
    manifestSha256: '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b',
    projectsCount: 6,
    issuesCount: 12019,
    attachmentsNewCount: 38,
    attachmentsDedupedCount: 18248,
    bytesUploaded: 112_459_776,
    anomalyTriggered: false,
    startedAt: makeDaysAgoIso(4, 2, 0),
    completedAt: makeDaysAgoIso(4, 2, 4),
    createdAt: makeDaysAgoIso(4, 2, 0),
  },
];

const DEMO_ISSUES: SnapshotIssueItem[] = [
  {
    issueId: '10492',
    issueKey: 'CORE-1842',
    projectKey: 'CORE',
    issueType: 'Story',
    summary: 'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
    status: 'In Progress',
    priority: 'High',
    assigneeName: 'Priya Nair',
    assigneeActive: false,
    commentsCount: 24,
    attachmentsCount: 3,
    updatedAt: makeDaysAgoIso(1, 18, 12),
  },
  {
    issueId: '10491',
    issueKey: 'CORE-1841',
    projectKey: 'CORE',
    issueType: 'Bug',
    summary: 'Webhook delivery retry skips exponential jitter on HTTP 503',
    status: 'In Review',
    priority: 'Highest',
    assigneeName: 'Daniel Park',
    assigneeActive: true,
    commentsCount: 11,
    attachmentsCount: 2,
    updatedAt: makeDaysAgoIso(1, 15, 44),
  },
  {
    issueId: '10480',
    issueKey: 'CORE-1830',
    projectKey: 'CORE',
    issueType: 'Epic',
    summary: 'Q1 2027 SOC 2 Type II Automated Evidence Pipeline',
    status: 'In Progress',
    priority: 'High',
    assigneeName: 'Hannah Brooks',
    assigneeActive: true,
    commentsCount: 31,
    attachmentsCount: 5,
    updatedAt: makeDaysAgoIso(2, 11, 20),
  },
  {
    issueId: '10510',
    issueKey: 'PAY-412',
    projectKey: 'PAY',
    issueType: 'Task',
    summary: 'Reconcile Marketplace annual proration invoices for EU VAT',
    status: 'Done',
    priority: 'Medium',
    assigneeName: 'Liam OConnor',
    assigneeActive: true,
    commentsCount: 6,
    attachmentsCount: 1,
    updatedAt: makeDaysAgoIso(2, 9, 5),
  },
  {
    issueId: '10518',
    issueKey: 'SEC-204',
    projectKey: 'SEC',
    issueType: 'Bug',
    summary: 'Rotate staging KMS envelope key before 90-day expiry window',
    status: 'To Do',
    priority: 'Highest',
    assigneeName: 'Priya Nair',
    assigneeActive: false,
    commentsCount: 8,
    attachmentsCount: 0,
    updatedAt: makeDaysAgoIso(3, 16, 48),
  },
  {
    issueId: '10522',
    issueKey: 'OPS-918',
    projectKey: 'OPS',
    issueType: 'Story',
    summary: 'Automate Fly.io read-replica failover drill runbook',
    status: 'In Progress',
    priority: 'Medium',
    assigneeName: 'Sofia Martinez',
    assigneeActive: true,
    commentsCount: 15,
    attachmentsCount: 4,
    updatedAt: makeDaysAgoIso(4, 10, 15),
  },
  {
    issueId: '10540',
    issueKey: 'DATA-309',
    projectKey: 'DATA',
    issueType: 'Subtask',
    summary: 'Backfill missing sprint velocity metrics for closed boards',
    status: 'Done',
    priority: 'Low',
    assigneeName: 'Daniel Park',
    assigneeActive: true,
    commentsCount: 4,
    attachmentsCount: 0,
    updatedAt: makeDaysAgoIso(5, 13, 30),
  },
  {
    issueId: '10555',
    issueKey: 'MOBILE-127',
    projectKey: 'MOBILE',
    issueType: 'Bug',
    summary: 'Offline draft comment lost when switching Jira Cloud sites',
    status: 'In Review',
    priority: 'High',
    assigneeName: 'Sofia Martinez',
    assigneeActive: true,
    commentsCount: 9,
    attachmentsCount: 2,
    updatedAt: makeDaysAgoIso(6, 17, 2),
  },
];

let demoStorage: StorageConnectionDto | null = {
  id: 'conn_aws_01',
  provider: 'aws_s3',
  bucketName: 'acme-jira-backups-prod',
  region: 'us-east-1',
  prefix: 'vaults3-jira/',
  awsRoleArn: 'arn:aws:iam::482910384712:role/VaultS3-JiraBackupRole-prod',
  awsExternalId: 'vs3_8f4c2a19d7b3e60294a5c1f8e2b7d410',
  encryptionVerified: true,
  versioningVerified: true,
  writeVerified: true,
  noDeleteConfirmed: true,
  lastVerifiedAt: makeDaysAgoIso(0, 1, 55),
  createdAt: makeDaysAgoIso(42, 10, 0),
};

let demoSchedule: BackupScheduleDto = {
  id: 'sched_01',
  enabled: true,
  cronExpression: '0 2 * * *',
  timezone: 'UTC',
  projectFilter: [],
  includeAttachments: true,
  anomalyDropThresholdPct: 5,
  updatedAt: makeDaysAgoIso(7, 14, 0),
};

let demoAlerts: AlertChannelDto[] = [
  {
    id: 'alt_slack_1',
    channelType: 'slack',
    label: '#infra-alerts',
    targetPreview: 'https://hooks.slack.com/services/T04.../B07.../••••',
    notifyOnSuccess: false,
    notifyOnFailure: true,
    notifyOnAnomaly: true,
    createdAt: makeDaysAgoIso(30, 9, 0),
  },
  {
    id: 'alt_email_1',
    channelType: 'email',
    label: 'Security & Compliance',
    targetPreview: 'sec-ops@acme.io',
    notifyOnSuccess: true,
    notifyOnFailure: true,
    notifyOnAnomaly: true,
    createdAt: makeDaysAgoIso(25, 11, 30),
  },
];

let demoRestores: RestoreHistoryDto[] = [
  {
    id: 'rst_hist_01',
    sourceRunId: 'run_20261224_0200',
    mode: 'execute',
    scopeType: 'single_issue',
    targetProjectKey: 'CORE',
    status: 'completed',
    itemsRestored: 1,
    itemsFailed: 0,
    createdByAccountId: '5b10ac8d82e05b22cc7d4ef5',
    createdAt: makeDaysAgoIso(12, 15, 22),
    completedAt: makeDaysAgoIso(12, 15, 23),
  },
];

const DEMO_FALLBACK_USERS = [
  { accountId: 'acc_hannah', displayName: 'Hannah Brooks (Engineering Lead)', email: 'hannah@acme.io' },
  { accountId: 'acc_daniel', displayName: 'Daniel Park (Staff Engineer)', email: 'daniel@acme.io' },
  { accountId: 'acc_sofia', displayName: 'Sofia Martinez (Jira Admin)', email: 'sofia@acme.io' },
];

function buildMinimalPdfBlob(lines: string[]): Blob {
  // Produces a genuine, minimal valid PDF 1.4 document with standard Helvetica font.
  const escapePdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamLines = [
    'BT',
    '/F1 16 Tf',
    '48 750 Td',
    `(VaultS3 SOC 2 / ISO 27001 Backup Verification Certificate) Tj`,
    '/F1 10 Tf',
    '0 -26 Td',
    ...lines.flatMap((line) => [`(${escapePdf(line)}) Tj`, '0 -16 Td']),
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${streamLines.length} >> stream\n${streamLines}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + '\n';
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Blob([pdf], { type: 'application/pdf' });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDailyRuns() {
  const daily: OverviewDto['dailyRuns'] = [];
  for (let i = 29; i >= 0; i--) {
    const date = makeDaysAgoIso(i, 2, 0).slice(0, 10);
    const status = i === 3 ? 'partial' : i === 18 ? 'failed' : 'completed';
    const baseIssues = 11400 + Math.round((29 - i) * 24) - (i === 0 ? 274 : 0);
    daily.push({
      date,
      runId: i < DEMO_RUNS.length ? DEMO_RUNS[i].id : `run_${date.replace(/-/g, '')}_0200`,
      status,
      issuesCount: baseIssues,
      durationSeconds: 185 + ((i * 19) % 140),
    });
  }
  return daily;
}

// ---------------------------------------------------------------------------
// Backend Response Envelope Normalizers (matches packages/backend/src/routes/api.ts)
// ---------------------------------------------------------------------------

function buildTerraformSnippet(accountId: string, externalId: string): string {
  return `module "vaults3_byos" {
  source  = "vaults3/jira-byos-s3/aws"
  version = "~> 1.0"

  bucket_name            = "your-org-jira-backups"
  vaults3_aws_account_id = "${accountId}"
  external_id            = "${externalId}"
  retention_days         = 365
}

output "role_arn"    { value = module.vaults3_byos.role_arn }
output "bucket_name" { value = module.vaults3_byos.bucket_name }`;
}

function buildStrictStorageConnectBody(payload: ConnectStoragePayload): Record<string, unknown> {
  if (payload.provider === 'aws_s3') {
    return {
      provider: 'aws_s3',
      bucketName: payload.bucketName,
      region: payload.region || 'us-east-1',
      prefix: payload.prefix || 'vaults3-jira/',
      awsRoleArn: payload.awsRoleArn,
    };
  }
  if (payload.provider === 'cloudflare_r2') {
    return {
      provider: 'cloudflare_r2',
      bucketName: payload.bucketName,
      region: payload.region || 'auto',
      prefix: payload.prefix || 'vaults3-jira/',
      accountId: payload.r2AccountId,
      accessKeyId: payload.r2AccessKeyId,
      secretAccessKey: payload.r2SecretAccessKey,
    };
  }
  return {
    provider: 'azure_blob',
    bucketName: payload.azureContainerName || payload.bucketName,
    region: payload.region || undefined,
    prefix: payload.prefix || 'vaults3-jira/',
    accountName: payload.azureAccountName,
    sasToken: payload.azureSasToken,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeOverview(raw: any): OverviewDto {
  if (raw && typeof raw.totalProtectedIssues === 'number' && Array.isArray(raw.dailyRuns)) {
    return raw as OverviewDto;
  }
  const recentRuns: BackupRunDto[] = Array.isArray(raw?.recentRuns) ? raw.recentRuns : [];
  const kpis = raw?.kpis ?? {};
  const lastBackup: BackupRunDto | null = recentRuns[0] ?? null;
  const dailyRuns = recentRuns
    .slice()
    .reverse()
    .map((r) => ({
      date: (r.completedAt ?? r.createdAt ?? '').slice(0, 10),
      runId: r.id,
      status: r.status,
      issuesCount: r.issuesCount ?? 0,
      durationSeconds:
        r.startedAt && r.completedAt
          ? Math.max(1, Math.round((Date.parse(r.completedAt) - Date.parse(r.startedAt)) / 1000))
          : 0,
    }));
  const active = raw?.activeAnomalyAlert;
  return {
    tenant: {
      id: raw?.tenant?.id ?? raw?.tenant?.cloudId ?? '',
      cloudId: raw?.tenant?.cloudId ?? '',
      siteUrl: raw?.tenant?.siteUrl ?? '',
      planTier: raw?.tenant?.planTier ?? 'free',
      licensedUsers: raw?.tenant?.licensedUsers ?? 10,
    },
    storageConnected: Boolean(raw?.storageConnected),
    storageProvider: raw?.storageProvider ?? null,
    storageBucket: raw?.storageBucket ?? null,
    lastBackup,
    totalProtectedIssues: Number(kpis.totalProtectedIssues ?? lastBackup?.issuesCount ?? 0),
    dedupSavingsPct: Number(kpis.dedupSavingsPct ?? 0),
    dedupSavedBytes: Number(raw?.dedupSavedBytes ?? 0),
    health30DayPct: Number(kpis.health30dPct ?? kpis.health30DayPct ?? 100),
    lastRestoreTestAt: kpis.lastRestoreTestAt ?? null,
    dailyRuns,
    activeAnomaly: active
      ? {
          triggered: true,
          severity: 'high',
          message: active.message ?? 'Anomaly Guard detected an unexpected drop in counts.',
          detectedAt: active.detectedAt ?? new Date().toISOString(),
          runId: active.runId ?? '',
          drops: Array.isArray(active.drops) ? active.drops : [],
        }
      : null,
    recentRuns,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeOnboardingLinks(raw: any): OnboardingLinksDto {
  const externalId = String(raw?.externalId ?? '');
  const accountId = String(raw?.vaultS3AwsAccountId ?? '');
  const providersRaw = raw?.supportedProviders ?? raw?.providers ?? ['aws_s3', 'cloudflare_r2', 'azure_blob'];
  const supportedProviders = (Array.isArray(providersRaw) ? providersRaw : []).map((p) =>
    typeof p === 'string' ? p : p?.id
  ) as OnboardingLinksDto['supportedProviders'];
  return {
    externalId,
    vaultS3AwsAccountId: accountId,
    templateUrl: String(raw?.templateUrl ?? raw?.cfTemplateUrl ?? ''),
    cloudFormationLaunchUrl: String(raw?.cloudFormationLaunchUrl ?? raw?.awsCloudFormationUrl ?? ''),
    terraformSnippet: raw?.terraformSnippet ?? buildTerraformSnippet(accountId, externalId),
    supportedProviders,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeManifest(raw: any, fallbackRunId: string): SnapshotManifestDto {
  const m = raw?.manifest ?? raw ?? {};
  const projects = Array.isArray(m.projects)
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      m.projects.map((p: any) => ({
        key: String(p.key ?? p.projectKey ?? ''),
        name: String(p.name ?? p.projectName ?? p.key ?? p.projectKey ?? ''),
        issueCount: Number(p.issueCount ?? 0),
        commentCount: Number(p.commentCount ?? 0),
        attachmentCount: Number(p.attachmentCount ?? 0),
        dedupRatioPct: Number(p.dedupRatioPct ?? 0),
      }))
    : [];
  const totalNew = Number(m.attachmentsNewCount ?? 0);
  const totalDedup = Number(m.attachmentsDedupedCount ?? 0);
  const totalAtt = Number(m.totalAttachments ?? totalNew + totalDedup);
  return {
    runId: String(m.runId ?? fallbackRunId),
    snapshotTimestamp: String(m.snapshotTimestamp ?? m.completedAt ?? ''),
    schemaVersion: String(m.schemaVersion ?? '1.0'),
    manifestSha256: String(m.manifestSha256 ?? Object.values(m.metadataChecksums ?? {})[0] ?? ''),
    s3ManifestKey: String(m.s3ManifestKey ?? (m.snapshotDir ? `${m.snapshotDir}manifest.json` : '')),
    totalIssues: Number(m.totalIssues ?? m.issuesCount ?? 0),
    totalComments: Number(
      m.totalComments ?? projects.reduce((acc: number, p: { commentCount: number }) => acc + p.commentCount, 0)
    ),
    totalAttachments: totalAtt,
    attachmentsNewCount: totalNew,
    attachmentsDedupedCount: totalDedup,
    bytesUploaded: Number(m.bytesUploaded ?? 0),
    dedupSavingsPct:
      typeof m.dedupSavingsPct === 'number'
        ? m.dedupSavingsPct
        : totalAtt > 0
          ? Number(((totalDedup / totalAtt) * 100).toFixed(1))
          : 0,
    projects,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeSearchResults(raw: any): SnapshotIssueItem[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.results) ? raw.results : [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return list.map((item: any) => ({
    issueId: String(item.issueId ?? item.id ?? ''),
    issueKey: String(item.issueKey ?? item.key ?? ''),
    projectKey: String(item.projectKey ?? ''),
    issueType: String(item.issueType ?? 'Issue'),
    summary: String(item.summary ?? ''),
    status: String(item.status ?? 'Unknown'),
    priority: String(item.priority ?? 'Medium'),
    assigneeName: item.assigneeName ?? item.assigneeDisplayName ?? null,
    assigneeActive: item.assigneeActive !== false,
    commentsCount: Number(item.commentsCount ?? 0),
    attachmentsCount: Number(item.attachmentsCount ?? 0),
    updatedAt: String(item.updatedAt ?? item.updated ?? ''),
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeDryRunReport(raw: any): DryRunDiffReport {
  const report = raw?.report ?? raw ?? {};
  const restoreJobId = String(raw?.job?.id ?? report?.restoreJobId ?? '');
  const summary = report?.summary ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const issues = (Array.isArray(report?.issues) ? report.issues : []).map((issue: any) => ({
    issueKey: String(issue.issueKey ?? ''),
    summary: String(issue.summary ?? issue.issueKey ?? ''),
    action: (issue.action ?? 'skip') as DryRunDiffReport['issues'][number]['action'],
    issueType: String(issue.issueType ?? 'Issue'),
    attachmentsToRestore: Number(issue.attachmentsToRestore ?? 0),
    commentsToRestore: Number(issue.commentsToRestore ?? 0),
    warnings: Array.isArray(issue.warnings) ? issue.warnings : [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fields: (Array.isArray(issue.fields) ? issue.fields : []).map((f: any) => ({
      field: String(f.field ?? ''),
      label: String(f.label ?? f.field ?? ''),
      snapshotValue: f.snapshotValue == null ? '(Empty)' : String(f.snapshotValue),
      currentLiveValue:
        f.currentLiveValue != null
          ? String(f.currentLiveValue)
          : f.liveValue == null
            ? '(Empty)'
            : String(f.liveValue),
      changed: Boolean(f.changed),
      recommended: typeof f.recommended === 'boolean' ? f.recommended : Boolean(f.changed),
    })),
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const warnings: DryRunDiffReport['warnings'] = (Array.isArray(report?.warnings) ? report.warnings : []).map((w: any) =>
    typeof w === 'string'
      ? {
          code: /assignee|deactivat|user/i.test(w)
            ? 'deactivated_assignee'
            : /custom/i.test(w)
              ? 'missing_custom_field'
              : /sprint/i.test(w)
                ? 'closed_sprint'
                : 'deleted_issue_type',
          severity: 'warning',
          message: w,
          affectedIssues: [],
        }
      : w
  );
  return {
    restoreJobId,
    sourceRunId: String(report.sourceRunId ?? ''),
    scopeType: report.scopeType ?? 'single_issue',
    targetProjectKey: report.targetProjectKey,
    createdCount: Number(report.createdCount ?? summary.toCreate ?? 0),
    updatedCount: Number(report.updatedCount ?? summary.toUpdate ?? 0),
    skippedCount: Number(report.skippedCount ?? summary.toSkip ?? 0),
    estimatedApiWrites: Number(report.estimatedApiWrites ?? summary.estimatedApiWrites ?? 0),
    estimatedAttachments: Number(report.estimatedAttachments ?? summary.attachmentsCount ?? 0),
    warnings,
    availableFallbackUsers: Array.isArray(report.availableFallbackUsers) ? report.availableFallbackUsers : [],
    issues,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeAlertChannel(raw: any): AlertChannelDto {
  const ch = raw?.channel ?? raw;
  return {
    id: String(ch.id),
    channelType: ch.channelType,
    label: String(ch.label ?? `${String(ch.channelType).toUpperCase()} channel`),
    targetPreview: String(ch.targetPreview ?? (ch.hasTarget ? 'Encrypted (AES-256-GCM)' : 'Not configured')),
    notifyOnSuccess: Boolean(ch.notifyOnSuccess),
    notifyOnFailure: Boolean(ch.notifyOnFailure),
    notifyOnAnomaly: Boolean(ch.notifyOnAnomaly),
    createdAt: String(ch.createdAt ?? ''),
  };
}

// ---------------------------------------------------------------------------
// Public API Client
// ---------------------------------------------------------------------------

export const api = {
  mode: detectApiMode,

  async getOverview(): Promise<OverviewDto> {
    const invoke = getForgeInvoke();
    if (invoke) return normalizeOverview(await invoke('getOverview'));
    if (API_BASE) return normalizeOverview(await httpJson('/api/v1/tenant/overview'));

    await sleep(180);
    const daily = buildDailyRuns();
    const okCount = daily.filter((r) => r.status === 'completed').length;
    const latest = DEMO_RUNS[0];
    return {
      tenant: {
        id: 'ten_acme_prod',
        cloudId: '8a42d10e-7b9c-4f21-a3d5-c9b2e1f0471a',
        siteUrl: 'https://acme-engineering.atlassian.net',
        planTier: 'standard',
        licensedUsers: 84,
      },
      storageConnected: Boolean(demoStorage),
      storageProvider: demoStorage?.provider ?? null,
      storageBucket: demoStorage?.bucketName ?? null,
      lastBackup: latest,
      totalProtectedIssues: latest.issuesCount,
      dedupSavingsPct: 84.6,
      dedupSavedBytes: 42_850_000_000,
      health30DayPct: Number(((okCount / daily.length) * 100).toFixed(1)),
      lastRestoreTestAt: demoRestores[0]?.completedAt ?? null,
      dailyRuns: daily,
      activeAnomaly: latest.anomalyTriggered
        ? {
            triggered: true,
            severity: 'high',
            message: latest.anomalyMessage ?? 'Issue count drop exceeded threshold.',
            detectedAt: latest.completedAt ?? latest.createdAt,
            runId: latest.id,
            drops: [
              { scope: 'Project CORE', previousCount: 3120, currentCount: 2846, dropPct: 8.78 },
            ],
          }
        : null,
      recentRuns: [...DEMO_RUNS],
    };
  },

  async getOnboardingLinks(): Promise<OnboardingLinksDto> {
    const invoke = getForgeInvoke();
    if (invoke) return normalizeOnboardingLinks(await invoke('getOnboardingLinks'));
    if (API_BASE) return normalizeOnboardingLinks(await httpJson('/api/v1/storage/onboarding-links'));

    const externalId = demoStorage?.awsExternalId ?? 'vs3_8f4c2a19d7b3e60294a5c1f8e2b7d410';
    const accountId = '719283746510';
    const templateUrl = 'https://vaults3-templates.s3.amazonaws.com/vaults3-byos-s3.yaml';
    const launchUrl =
      `https://console.aws.amazon.com/cloudformation/home#/stacks/create/review` +
      `?templateURL=${encodeURIComponent(templateUrl)}` +
      `&stackName=VaultS3-Jira-Backup` +
      `&param_VaultS3AwsAccountId=${encodeURIComponent(accountId)}` +
      `&param_ExternalId=${encodeURIComponent(externalId)}`;

    return {
      externalId,
      vaultS3AwsAccountId: accountId,
      templateUrl,
      cloudFormationLaunchUrl: launchUrl,
      supportedProviders: ['aws_s3', 'cloudflare_r2', 'azure_blob'],
      terraformSnippet: buildTerraformSnippet(accountId, externalId),
    };
  },

  async getStorageConnection(): Promise<StorageConnectionDto | null> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ connection?: StorageConnectionDto | null } | StorageConnectionDto | null>('getStorageConnection');
      return res && typeof res === 'object' && 'connection' in res ? (res.connection ?? null) : (res as StorageConnectionDto | null);
    }
    if (API_BASE) {
      const res = await httpJson<{ connection: StorageConnectionDto | null }>('/api/v1/storage');
      return res.connection ?? null;
    }
    return demoStorage ? { ...demoStorage } : null;
  },

  async connectStorage(payload: ConnectStoragePayload): Promise<StorageConnectionDto> {
    const body = buildStrictStorageConnectBody(payload);
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ connection?: StorageConnectionDto } | StorageConnectionDto>('connectStorage', body);
      return res && typeof res === 'object' && 'connection' in res && res.connection
        ? res.connection
        : (res as StorageConnectionDto);
    }
    if (API_BASE) {
      const res = await httpJson<{ connection: StorageConnectionDto }>('/api/v1/storage/connect', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return res.connection;
    }
    await sleep(350);
    demoStorage = {
      id: 'conn_custom_01',
      provider: payload.provider,
      bucketName: payload.bucketName || payload.azureContainerName || 'jira-backups',
      region: payload.region || (payload.provider === 'cloudflare_r2' ? 'auto' : 'us-east-1'),
      prefix: payload.prefix.endsWith('/') ? payload.prefix : `${payload.prefix}/`,
      awsRoleArn: payload.awsRoleArn ?? null,
      awsExternalId: demoStorage?.awsExternalId ?? 'vs3_8f4c2a19d7b3e60294a5c1f8e2b7d410',
      encryptionVerified: false,
      versioningVerified: false,
      writeVerified: false,
      noDeleteConfirmed: false,
      lastVerifiedAt: null,
      createdAt: new Date().toISOString(),
    };
    return { ...demoStorage };
  },

  async verifyStorage(): Promise<StorageVerificationResult> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ verification?: StorageVerificationResult } | StorageVerificationResult>('verifyStorage', {});
      return res && typeof res === 'object' && 'verification' in res && res.verification
        ? res.verification
        : (res as StorageVerificationResult);
    }
    if (API_BASE) {
      const res = await httpJson<{ verification: StorageVerificationResult }>('/api/v1/storage/verify', {
        method: 'POST',
        body: '{}',
      });
      return res.verification;
    }
    await sleep(650);
    const result: StorageVerificationResult = {
      encryptionVerified: true,
      versioningVerified: true,
      writeVerified: true,
      noDeleteConfirmed: true,
      checkedAt: new Date().toISOString(),
    };
    if (demoStorage) {
      demoStorage = {
        ...demoStorage,
        ...result,
        lastVerifiedAt: result.checkedAt,
      };
    }
    return result;
  },

  async triggerBackup(): Promise<BackupRunDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ run?: BackupRunDto } | BackupRunDto>('triggerBackup', { triggerType: 'manual' });
      return res && typeof res === 'object' && 'run' in res && res.run ? res.run : (res as BackupRunDto);
    }
    if (API_BASE) {
      const res = await httpJson<{ run: BackupRunDto }>('/api/v1/runs/trigger', {
        method: 'POST',
        body: JSON.stringify({ triggerType: 'manual' }),
      });
      return res.run;
    }
    await sleep(500);
    const now = new Date().toISOString();
    const newRun: BackupRunDto = {
      id: `run_${Date.now().toString(36)}`,
      triggerType: 'manual',
      status: 'completed',
      s3ManifestKey: `${demoStorage?.prefix ?? 'vaults3-jira/'}snapshots/${now.replace(/[:.]/g, '-')}/manifest.json`,
      manifestSha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
      projectsCount: 6,
      issuesCount: 11845,
      attachmentsNewCount: 4,
      attachmentsDedupedCount: 18459,
      bytesUploaded: 14_280_192,
      anomalyTriggered: false,
      startedAt: now,
      completedAt: now,
      createdAt: now,
    };
    DEMO_RUNS.unshift(newRun);
    return newRun;
  },

  async listRuns(): Promise<BackupRunDto[]> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ runs?: BackupRunDto[] } | BackupRunDto[]>('listRuns');
      return Array.isArray(res) ? res : (res?.runs ?? []);
    }
    if (API_BASE) {
      const res = await httpJson<{ runs: BackupRunDto[] }>('/api/v1/runs');
      return res.runs ?? [];
    }
    await sleep(120);
    return [...DEMO_RUNS];
  },

  async getSnapshotManifest(runId: string): Promise<SnapshotManifestDto> {
    const invoke = getForgeInvoke();
    if (invoke) return normalizeManifest(await invoke('getSnapshotManifest', { runId }), runId);
    if (API_BASE) {
      return normalizeManifest(
        await httpJson(`/api/v1/snapshots/${encodeURIComponent(runId)}/manifest`),
        runId
      );
    }
    await sleep(120);
    const run = DEMO_RUNS.find((r) => r.id === runId) ?? DEMO_RUNS[0];
    return {
      runId: run.id,
      snapshotTimestamp: run.completedAt ?? run.createdAt,
      schemaVersion: '1.0',
      manifestSha256: run.manifestSha256 ?? 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      s3ManifestKey: run.s3ManifestKey ?? 'vaults3-jira/snapshots/manifest.json',
      totalIssues: run.issuesCount,
      totalComments: 84_310,
      totalAttachments: run.attachmentsNewCount + run.attachmentsDedupedCount,
      attachmentsNewCount: run.attachmentsNewCount,
      attachmentsDedupedCount: run.attachmentsDedupedCount,
      bytesUploaded: run.bytesUploaded,
      dedupSavingsPct:
        run.attachmentsNewCount + run.attachmentsDedupedCount > 0
          ? Number(
              (
                (run.attachmentsDedupedCount /
                  (run.attachmentsNewCount + run.attachmentsDedupedCount)) *
                100
              ).toFixed(1)
            )
          : 0,
      projects: [
        { key: 'CORE', name: 'Core Platform', issueCount: 2846, commentCount: 28410, attachmentCount: 6210, dedupRatioPct: 91.4 },
        { key: 'PAY', name: 'Billing & Marketplace', issueCount: 1894, commentCount: 11200, attachmentCount: 3180, dedupRatioPct: 86.2 },
        { key: 'SEC', name: 'Security & Compliance', issueCount: 1218, commentCount: 8440, attachmentCount: 1940, dedupRatioPct: 88.9 },
        { key: 'OPS', name: 'Cloud Operations', issueCount: 2410, commentCount: 15890, attachmentCount: 3420, dedupRatioPct: 83.5 },
        { key: 'DATA', name: 'Analytics Pipeline', issueCount: 1922, commentCount: 11020, attachmentCount: 1810, dedupRatioPct: 79.8 },
        { key: 'MOBILE', name: 'Mobile Clients', issueCount: 1552, commentCount: 9350, attachmentCount: 1899, dedupRatioPct: 81.1 },
      ],
    };
  },

  async searchSnapshot(runId: string, q: string, project: string): Promise<SnapshotIssueItem[]> {
    const cleanProject = project === 'ALL' ? '' : project;
    const invoke = getForgeInvoke();
    if (invoke) {
      return normalizeSearchResults(
        await invoke('searchSnapshot', { runId, q, project: cleanProject })
      );
    }
    if (API_BASE) {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (cleanProject) params.set('project', cleanProject);
      return normalizeSearchResults(
        await httpJson(`/api/v1/snapshots/${encodeURIComponent(runId)}/search?${params.toString()}`)
      );
    }
    await sleep(100);
    const term = q.trim().toLowerCase();
    return DEMO_ISSUES.filter((item) => {
      if (project && project !== 'ALL' && item.projectKey !== project) return false;
      if (!term) return true;
      return (
        item.issueKey.toLowerCase().includes(term) ||
        item.summary.toLowerCase().includes(term) ||
        item.projectKey.toLowerCase().includes(term) ||
        (item.assigneeName ?? '').toLowerCase().includes(term)
      );
    });
  },

  async createDryRunRestore(payload: RestoreRequestPayload): Promise<DryRunDiffReport> {
    const invoke = getForgeInvoke();
    if (invoke) {
      return normalizeDryRunReport(
        await invoke('createDryRunRestore', payload as unknown as Record<string, unknown>)
      );
    }
    if (API_BASE) {
      return normalizeDryRunReport(
        await httpJson('/api/v1/restores/dry-run', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
      );
    }
    await sleep(420);
    const primaryKey = payload.issueKey || 'CORE-1842';
    const isSingle = payload.scopeType === 'single_issue';
    const isProject = payload.scopeType === 'project';

    const issues: DryRunDiffReport['issues'] = isSingle
      ? [
          {
            issueKey: primaryKey,
            summary:
              DEMO_ISSUES.find((i) => i.issueKey === primaryKey)?.summary ??
              'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
            action: 'update',
            issueType: 'Story',
            commentsToRestore: 2,
            attachmentsToRestore: 1,
            warnings: ['Original assignee Priya Nair is deactivated in Jira Cloud.'],
            fields: [
              {
                field: 'summary',
                label: 'Summary',
                snapshotValue: 'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
                currentLiveValue: 'Implement SSO SAML 2.0 assertion replay guard',
                changed: true,
                recommended: true,
              },
              {
                field: 'description',
                label: 'Description',
                snapshotValue:
                  'Enforce strict InResponseTo and assertion ID cache (TTL 15m) with Redis SETNX. Add audit log event on replay rejection.',
                currentLiveValue: '(Empty — cleared on 2026-12-25 14:12 UTC)',
                changed: true,
                recommended: true,
              },
              {
                field: 'priority',
                label: 'Priority',
                snapshotValue: 'High',
                currentLiveValue: 'Low',
                changed: true,
                recommended: true,
              },
              {
                field: 'assignee',
                label: 'Assignee',
                snapshotValue: 'Priya Nair (deactivated)',
                currentLiveValue: 'Unassigned',
                changed: true,
                recommended: false,
              },
              {
                field: 'status',
                label: 'Status',
                snapshotValue: 'In Progress',
                currentLiveValue: 'In Progress',
                changed: false,
                recommended: false,
              },
            ],
          },
        ]
      : [
          {
            issueKey: 'CORE-1842',
            summary: 'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
            action: 'update',
            issueType: 'Story',
            commentsToRestore: 2,
            attachmentsToRestore: 1,
            warnings: ['Deactivated assignee: Priya Nair'],
            fields: [
              {
                field: 'description',
                label: 'Description',
                snapshotValue: 'Enforce strict InResponseTo and assertion ID cache (TTL 15m).',
                currentLiveValue: '(Empty — overwritten)',
                changed: true,
                recommended: true,
              },
              {
                field: 'priority',
                label: 'Priority',
                snapshotValue: 'High',
                currentLiveValue: 'Low',
                changed: true,
                recommended: true,
              },
            ],
          },
          {
            issueKey: 'CORE-1845',
            summary: 'Migrate legacy audit webhook consumer to BullMQ queue',
            action: 'create',
            issueType: 'Task',
            commentsToRestore: 5,
            attachmentsToRestore: 2,
            warnings: [],
            fields: [
              {
                field: 'summary',
                label: 'Summary',
                snapshotValue: 'Migrate legacy audit webhook consumer to BullMQ queue',
                currentLiveValue: '(Deleted in live Jira)',
                changed: true,
                recommended: true,
              },
              {
                field: 'customfield_10042',
                label: 'Risk Classification (custom)',
                snapshotValue: 'Tier-1 Security',
                currentLiveValue: '(Field missing in target project)',
                changed: true,
                recommended: false,
              },
            ],
          },
          {
            issueKey: 'CORE-1841',
            summary: 'Webhook delivery retry skips exponential jitter on HTTP 503',
            action: 'skip',
            issueType: 'Bug',
            commentsToRestore: 0,
            attachmentsToRestore: 0,
            warnings: [],
            fields: [
              {
                field: 'status',
                label: 'Status',
                snapshotValue: 'In Review',
                currentLiveValue: 'In Review',
                changed: false,
                recommended: false,
              },
            ],
          },
        ];

    return {
      restoreJobId: `dry_${Date.now().toString(36)}`,
      sourceRunId: payload.sourceRunId,
      scopeType: payload.scopeType,
      targetProjectKey: payload.targetProjectKey ?? (isProject ? 'CORE' : undefined),
      createdCount: isSingle ? 0 : isProject ? 274 : 1,
      updatedCount: isSingle ? 1 : isProject ? 42 : 1,
      skippedCount: isSingle ? 0 : isProject ? 2530 : 1,
      estimatedApiWrites: isSingle ? 6 : isProject ? 1148 : 16,
      estimatedAttachments: isSingle ? 1 : isProject ? 89 : 3,
      availableFallbackUsers: DEMO_FALLBACK_USERS,
      warnings: [
        {
          code: 'deactivated_assignee',
          severity: 'warning',
          message: 'Deactivated assignee detected (Priya Nair). Choose a fallback Jira user to avoid unassigned issues.',
          affectedIssues: [isSingle ? primaryKey : 'CORE-1842'],
        },
        ...(isSingle
          ? []
          : [
              {
                code: 'missing_custom_field' as const,
                severity: 'warning' as const,
                message: 'Custom field "Risk Classification" (customfield_10042) is absent on the live screen scheme and will be appended to the issue description if skipped.',
                affectedIssues: ['CORE-1845'],
              },
            ]),
      ],
      issues,
    };
  },

  async executeRestore(payload: RestoreExecutePayload): Promise<RestoreExecutionResult> {
    if (payload.dryRunConfirmed !== true) {
      throw new Error('Explicit dry-run confirmation is required before executing restore.');
    }
    const invoke = getForgeInvoke();
    if (invoke) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw = await invoke<any>('executeRestore', payload as unknown as Record<string, unknown>);
      const r = raw?.result ?? raw;
      const job = raw?.job;
      return {
        restoreJobId: String(job?.id ?? payload.restoreJobId),
        status: r?.status ?? job?.status ?? 'completed',
        itemsRestored: Number(r?.itemsRestored ?? job?.itemsRestored ?? 0),
        itemsFailed: Number(r?.itemsFailed ?? job?.itemsFailed ?? 0),
        apiWritesExecuted: Number(r?.apiWritesExecuted ?? r?.itemsRestored ?? 0),
        completedAt: String(r?.completedAt ?? job?.completedAt ?? new Date().toISOString()),
        summary:
          r?.summary ??
          `Restored ${r?.itemsRestored ?? job?.itemsRestored ?? 0} issue(s) with ${r?.itemsFailed ?? job?.itemsFailed ?? 0} failure(s).`,
      };
    }
    if (API_BASE) {
      const { restoreJobId, ...body } = payload;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw = await httpJson<any>(
        `/api/v1/restores/${encodeURIComponent(restoreJobId)}/execute`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
      const r = raw?.result ?? raw;
      const job = raw?.job;
      return {
        restoreJobId: String(job?.id ?? restoreJobId),
        status: r?.status ?? job?.status ?? 'completed',
        itemsRestored: Number(r?.itemsRestored ?? job?.itemsRestored ?? 0),
        itemsFailed: Number(r?.itemsFailed ?? job?.itemsFailed ?? 0),
        apiWritesExecuted: Number(r?.apiWritesExecuted ?? r?.itemsRestored ?? 0),
        completedAt: String(r?.completedAt ?? job?.completedAt ?? new Date().toISOString()),
        summary:
          r?.summary ??
          `Restored ${r?.itemsRestored ?? job?.itemsRestored ?? 0} issue(s) with ${r?.itemsFailed ?? job?.itemsFailed ?? 0} failure(s).`,
      };
    }
    await sleep(650);
    const now = new Date().toISOString();
    const issueKeys = Object.keys(payload.selectedFields);
    const totalFields = Object.values(payload.selectedFields).reduce((sum, list) => sum + list.length, 0);
    const restoredCount = Math.max(1, issueKeys.length);
    demoRestores.unshift({
      id: payload.restoreJobId,
      sourceRunId: DEMO_RUNS[0].id,
      mode: 'execute',
      scopeType: restoredCount > 1 ? 'jql_batch' : 'single_issue',
      targetProjectKey: 'CORE',
      status: 'completed',
      itemsRestored: restoredCount,
      itemsFailed: 0,
      createdByAccountId: 'preview-admin',
      createdAt: now,
      completedAt: now,
    });
    return {
      restoreJobId: payload.restoreJobId,
      status: 'completed',
      itemsRestored: restoredCount,
      itemsFailed: 0,
      apiWritesExecuted: Math.max(2, totalFields + 1),
      completedAt: now,
      summary: `Restored ${restoredCount} issue(s) across ${totalFields} selected field(s) with zero errors.`,
    };
  },

  async listRestores(): Promise<RestoreHistoryDto[]> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ restores?: RestoreHistoryDto[] } | RestoreHistoryDto[]>('listRestores');
      return Array.isArray(res) ? res : (res?.restores ?? []);
    }
    if (API_BASE) {
      const res = await httpJson<{ restores: RestoreHistoryDto[] }>('/api/v1/restores');
      return res.restores ?? [];
    }
    return [...demoRestores];
  },

  async getSchedule(): Promise<BackupScheduleDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ schedule?: BackupScheduleDto } | BackupScheduleDto>('getSchedule');
      return res && typeof res === 'object' && 'schedule' in res && res.schedule
        ? res.schedule
        : (res as BackupScheduleDto);
    }
    if (API_BASE) {
      const res = await httpJson<{ schedule: BackupScheduleDto }>('/api/v1/schedules');
      return res.schedule;
    }
    return { ...demoSchedule };
  },

  async updateSchedule(payload: BackupScheduleDto): Promise<BackupScheduleDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ schedule?: BackupScheduleDto } | BackupScheduleDto>(
        'updateSchedule',
        payload as unknown as Record<string, unknown>
      );
      return res && typeof res === 'object' && 'schedule' in res && res.schedule
        ? res.schedule
        : (res as BackupScheduleDto);
    }
    if (API_BASE) {
      const res = await httpJson<{ schedule: BackupScheduleDto }>('/api/v1/schedules', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      return res.schedule;
    }
    await sleep(250);
    demoSchedule = { ...payload, updatedAt: new Date().toISOString() };
    return { ...demoSchedule };
  },

  async listAlerts(): Promise<AlertChannelDto[]> {
    const invoke = getForgeInvoke();
    if (invoke) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await invoke<any>('listAlerts');
      const list = Array.isArray(res) ? res : (res?.channels ?? []);
      return list.map(normalizeAlertChannel);
    }
    if (API_BASE) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await httpJson<any>('/api/v1/alerts');
      return (res?.channels ?? []).map(normalizeAlertChannel);
    }
    return [...demoAlerts];
  },

  async createAlert(payload: CreateAlertChannelPayload): Promise<AlertChannelDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      return normalizeAlertChannel(
        await invoke('createAlert', payload as unknown as Record<string, unknown>)
      );
    }
    if (API_BASE) {
      return normalizeAlertChannel(
        await httpJson('/api/v1/alerts', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
      );
    }
    await sleep(220);
    const masked =
      payload.channelType === 'email'
        ? payload.target
        : payload.target.slice(0, 32) + '••••';
    const created: AlertChannelDto = {
      id: `alt_${Date.now().toString(36)}`,
      channelType: payload.channelType,
      label: payload.label,
      targetPreview: masked,
      notifyOnSuccess: payload.notifyOnSuccess,
      notifyOnFailure: payload.notifyOnFailure,
      notifyOnAnomaly: payload.notifyOnAnomaly,
      createdAt: new Date().toISOString(),
    };
    demoAlerts = [...demoAlerts, created];
    return created;
  },

  async deleteAlert(alertId: string): Promise<void> {
    const invoke = getForgeInvoke();
    if (invoke) {
      await invoke('deleteAlert', { alertId });
      return;
    }
    if (API_BASE) {
      await httpJson(`/api/v1/alerts/${encodeURIComponent(alertId)}`, { method: 'DELETE' });
      return;
    }
    demoAlerts = demoAlerts.filter((a) => a.id !== alertId);
  },

  async testAlert(alertId: string): Promise<{ delivered: boolean; message: string }> {
    const invoke = getForgeInvoke();
    if (invoke) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await invoke<any>('testAlert', { alertId });
      const d = res?.delivery ?? res;
      return {
        delivered: Boolean(d?.delivered ?? d?.ok ?? true),
        message: String(d?.message ?? (d?.delivered ? 'Test alert delivered.' : 'Test alert failed.')),
      };
    }
    if (API_BASE) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await httpJson<any>(
        `/api/v1/alerts/${encodeURIComponent(alertId)}/test`,
        { method: 'POST', body: '{}' }
      );
      const d = res?.delivery ?? res;
      return {
        delivered: Boolean(d?.delivered ?? d?.ok ?? true),
        message: String(d?.message ?? (d?.delivered ? 'Test alert delivered.' : 'Test alert failed.')),
      };
    }
    await sleep(300);
    return { delivered: true, message: 'Test alert delivered (Preview Mode).' };
  },

  async downloadSoc2Pdf(): Promise<void> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ filename: string; contentType: string; base64: string }>('downloadSoc2Pdf');
      const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
      triggerBlobDownload(new Blob([bytes], { type: res.contentType || 'application/pdf' }), res.filename);
      return;
    }
    if (API_BASE) {
      const authHeaders = await getClerkAuthHeaders();
      const res = await fetchWithTimeout(`${API_BASE}/api/v1/compliance/soc2-pdf`, {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error(`Failed to download SOC 2 PDF (${res.status})`);
      const blob = await res.blob();
      triggerBlobDownload(blob, `vaults3-soc2-verification-${new Date().toISOString().slice(0, 10)}.pdf`);
      return;
    }
    const latest = DEMO_RUNS[0];
    const pdf = buildMinimalPdfBlob([
      `Generated: ${new Date().toISOString()}`,
      `Site URL: https://acme-engineering.atlassian.net`,
      `Cloud ID: 8a42d10e-7b9c-4f21-a3d5-c9b2e1f0471a`,
      `Storage Bucket: ${demoStorage?.bucketName ?? 'Not configured'} (${demoStorage?.provider ?? 'none'})`,
      `Encryption Verified: ${demoStorage?.encryptionVerified ? 'YES (AES-256)' : 'NO'}`,
      `Versioning Verified: ${demoStorage?.versioningVerified ? 'YES (Enabled)' : 'NO'}`,
      `Least-Privilege No-Delete IAM: ${demoStorage?.noDeleteConfirmed ? 'CONFIRMED (no s3:DeleteObject)' : 'PENDING'}`,
      `Backup Schedule: ${demoSchedule.cronExpression} (${demoSchedule.timezone})`,
      `30-Day Backup Health: 93.3% (28/30 completed)`,
      `Latest Snapshot Issues: ${latest.issuesCount.toLocaleString()}`,
      `Latest Manifest SHA-256: ${latest.manifestSha256 ?? 'n/a'}`,
      `Last Restore Drill: ${demoRestores[0]?.completedAt ?? 'n/a'}`,
      `Data Custody Guarantee: Zero customer Jira payloads stored on VaultS3 servers.`,
    ]);
    triggerBlobDownload(pdf, `vaults3-soc2-verification-${new Date().toISOString().slice(0, 10)}.pdf`);
  },

  async getMe(): Promise<AuthMeDto> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson<AuthMeDto>('/api/v1/auth/me');
    }
    return {
      authProvider: getForgeInvoke() ? 'forge_fit' : 'clerk',
      role: 'owner',
      permissions: ['overview:read', 'members:read', 'members:manage', 'members:manage_owners', 'sessions:org_manage'],
      user: {
        accountId: 'user_demo_owner',
        clerkUserId: 'user_demo_owner',
        email: 'hannah@acme.io',
        displayName: 'Hannah Brooks',
        memberId: 'mem_owner_1',
        status: 'active',
      },
      tenant: {
        id: 'ten_acme_prod',
        cloudId: '8a42d10e-7b9c-4f21-a3d5-c9b2e1f0471a',
        clerkOrgId: 'org_acme_demo',
        siteUrl: 'https://acme-engineering.atlassian.net',
        planTier: 'standard',
        licensedUsers: 84,
      },
      session: demoSessions[0] ?? null,
    };
  },

  async listMembers(): Promise<OrgMemberDto[]> {
    if (API_BASE && !getForgeInvoke()) {
      const res = await httpJson<{ members: OrgMemberDto[] }>('/api/v1/admin/members');
      return res.members;
    }
    return demoMembers.map((m) => ({ ...m }));
  },

  async updateMemberRole(memberId: string, role: OrgRole): Promise<OrgMemberDto> {
    if (API_BASE && !getForgeInvoke()) {
      const res = await httpJson<{ member: OrgMemberDto }>(`/api/v1/admin/members/${encodeURIComponent(memberId)}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      return res.member;
    }
    demoMembers = demoMembers.map((m) => (m.id === memberId ? { ...m, role, updatedAt: new Date().toISOString() } : m));
    return { ...demoMembers.find((m) => m.id === memberId)! };
  },

  async updateMemberStatus(memberId: string, status: Extract<MemberStatus, 'active' | 'suspended'>): Promise<{ member: OrgMemberDto; sessionsRevoked: number }> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson(`/api/v1/admin/members/${encodeURIComponent(memberId)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
    }
    let sessionsRevoked = 0;
    demoMembers = demoMembers.map((m) => (m.id === memberId ? { ...m, status, updatedAt: new Date().toISOString() } : m));
    if (status === 'suspended') {
      demoSessions = demoSessions.map((s) => {
        if (s.memberId === memberId && s.status === 'active') {
          sessionsRevoked += 1;
          return { ...s, status: 'revoked', revokedReason: 'member_suspended', revokedAt: new Date().toISOString() };
        }
        return s;
      });
    }
    return { member: { ...demoMembers.find((m) => m.id === memberId)! }, sessionsRevoked };
  },

  async listOrgSessions(): Promise<UserSessionDto[]> {
    if (API_BASE && !getForgeInvoke()) {
      const res = await httpJson<{ sessions: UserSessionDto[] }>('/api/v1/admin/sessions');
      return res.sessions;
    }
    return demoSessions.map((s) => ({ ...s }));
  },

  async revokeOrgSession(sessionId: string): Promise<UserSessionDto> {
    if (API_BASE && !getForgeInvoke()) {
      const res = await httpJson<{ session: UserSessionDto }>(`/api/v1/admin/sessions/${encodeURIComponent(sessionId)}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'revoked_by_admin' }),
      });
      return res.session;
    }
    demoSessions = demoSessions.map((s) =>
      s.id === sessionId ? { ...s, status: 'revoked', revokedReason: 'revoked_by_admin', revokedAt: new Date().toISOString() } : s
    );
    return { ...demoSessions.find((s) => s.id === sessionId)! };
  },

  async revokeAllMemberSessions(memberId: string): Promise<{ memberId: string; revokedCount: number }> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson(`/api/v1/admin/members/${encodeURIComponent(memberId)}/revoke-all-sessions`, {
        method: 'POST',
        body: '{}',
      });
    }
    let revokedCount = 0;
    demoSessions = demoSessions.map((s) => {
      if (s.memberId === memberId && s.status === 'active') {
        revokedCount += 1;
        return { ...s, status: 'revoked', revokedReason: 'revoked_all_by_admin', revokedAt: new Date().toISOString() };
      }
      return s;
    });
    return { memberId, revokedCount };
  },

  async logout(): Promise<void> {
    if (API_BASE && !getForgeInvoke()) {
      await httpJson('/api/v1/auth/logout', { method: 'POST', body: '{}' });
    }
    const w = window as unknown as BridgeWindow;
    if (typeof w.Clerk?.signOut === 'function') {
      await w.Clerk.signOut();
    }
  },

  async verifySnapshotIntegrity(runId: string): Promise<SnapshotIntegrityResultDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      return invoke<SnapshotIntegrityResultDto>('verifySnapshotIntegrity', { runId });
    }
    if (API_BASE) {
      return httpJson<SnapshotIntegrityResultDto>(
        `/api/v1/snapshots/${encodeURIComponent(runId)}/verify-integrity`,
        { method: 'POST', body: '{}' }
      );
    }
    await sleep(320);
    return {
      runId,
      verified: true,
      checkedFiles: 28,
      mismatchedFiles: [],
      missingFiles: [],
      manifestHashMatches: true,
      checkedAt: new Date().toISOString(),
    };
  },

  async compareSnapshots(baseRunId: string, targetRunId: string): Promise<SnapshotCompareReportDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      return invoke<SnapshotCompareReportDto>('compareSnapshots', { baseRunId, targetRunId });
    }
    if (API_BASE) {
      const qs = new URLSearchParams({ baseRunId, targetRunId }).toString();
      return httpJson<SnapshotCompareReportDto>(`/api/v1/snapshots/compare?${qs}`);
    }
    await sleep(350);
    const baseRun = DEMO_RUNS.find((r) => r.id === baseRunId) ?? DEMO_RUNS[1] ?? DEMO_RUNS[0];
    const targetRun = DEMO_RUNS.find((r) => r.id === targetRunId) ?? DEMO_RUNS[0];
    return {
      baseRunId: baseRun.id,
      targetRunId: targetRun.id,
      baseCompletedAt: baseRun.completedAt ?? baseRun.createdAt,
      targetCompletedAt: targetRun.completedAt ?? targetRun.createdAt,
      generatedAt: new Date().toISOString(),
      summary: {
        issuesAdded: 18,
        issuesRemoved: 3,
        issuesModified: 27,
        configAdded: 2,
        configRemoved: 1,
        configModified: 3,
        criticalDriftCount: 2,
        warningDriftCount: 2,
      },
      issueChanges: [
        {
          issueKey: 'CORE-1842',
          projectKey: 'CORE',
          issueType: 'Story',
          changeType: 'removed',
          summary: 'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
          previousStatus: 'In Progress',
          changedFields: ['issue_deleted'],
        },
        {
          issueKey: 'SEC-204',
          projectKey: 'SEC',
          issueType: 'Bug',
          changeType: 'removed',
          summary: 'Rotate staging KMS envelope key before 90-day expiry window',
          previousStatus: 'To Do',
          changedFields: ['issue_deleted'],
        },
        {
          issueKey: 'PAY-412',
          projectKey: 'PAY',
          issueType: 'Task',
          changeType: 'modified',
          summary: 'Reconcile Marketplace annual proration invoices for EU VAT',
          previousStatus: 'In Review',
          currentStatus: 'Done',
          changedFields: ['status', 'description'],
        },
        {
          issueKey: 'OPS-918',
          projectKey: 'OPS',
          issueType: 'Story',
          changeType: 'modified',
          summary: 'Automate Fly.io read-replica failover drill runbook',
          previousStatus: 'In Progress',
          currentStatus: 'In Progress',
          changedFields: ['priority', 'labels'],
        },
        {
          issueKey: 'CORE-1899',
          projectKey: 'CORE',
          issueType: 'Task',
          changeType: 'added',
          summary: 'Verify S3 Object Lock COMPLIANCE policy on prod bucket',
          currentStatus: 'To Do',
          changedFields: ['issue_created'],
        },
      ],
      configDrift: [
        {
          category: 'permissionScheme',
          id: '10000',
          name: 'Default Software Scheme',
          changeType: 'modified',
          severity: 'critical',
          summary: 'permissionScheme "Default Software Scheme" changed (permissions).',
          changedKeys: ['permissions'],
        },
        {
          category: 'field',
          id: 'customfield_10042',
          name: 'Customer SLA Tier',
          changeType: 'removed',
          severity: 'critical',
          summary: 'field "Customer SLA Tier" existed in base snapshot and was removed.',
        },
        {
          category: 'workflow',
          id: 'wf_eng_default',
          name: 'Engineering Delivery Workflow',
          changeType: 'modified',
          severity: 'warning',
          summary: 'workflow "Engineering Delivery Workflow" changed (transitions, statuses).',
          changedKeys: ['transitions', 'statuses'],
        },
        {
          category: 'screen',
          id: 'scr_102',
          name: 'CORE Edit Screen',
          changeType: 'modified',
          severity: 'warning',
          summary: 'screen "CORE Edit Screen" changed (tabs).',
          changedKeys: ['tabs'],
        },
        {
          category: 'filter',
          id: 'flt_221',
          name: 'SOC 2 Audit Issues',
          changeType: 'added',
          severity: 'info',
          summary: 'filter "SOC 2 Audit Issues" was added after the base snapshot.',
        },
        {
          category: 'dashboard',
          id: 'dash_14',
          name: 'Executive Reliability Board',
          changeType: 'added',
          severity: 'info',
          summary: 'dashboard "Executive Reliability Board" was added after the base snapshot.',
        },
      ],
      truncated: false,
    };
  },

  async exportOfflineBundle(runId: string): Promise<void> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const data = await invoke<Record<string, unknown>>('exportOfflineBundle', { runId });
      triggerBlobDownload(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        `vaults3-recovery-bundle-${runId.slice(0, 12)}.json`
      );
      return;
    }
    if (API_BASE) {
      const res = await fetchWithTimeout(`${API_BASE}/api/v1/snapshots/${encodeURIComponent(runId)}/export-bundle`);
      if (!res.ok) throw new Error(`Offline bundle export failed (${res.status})`);
      const blob = await res.blob();
      triggerBlobDownload(blob, `vaults3-recovery-bundle-${runId.slice(0, 12)}.json`);
      return;
    }
    const run = DEMO_RUNS.find((r) => r.id === runId) ?? DEMO_RUNS[0];
    const bundle = {
      format: 'vaults3-offline-recovery-bundle',
      schemaVersion: '1.1',
      exportedAt: new Date().toISOString(),
      runId: run.id,
      cloudId: '8a42d10e-7b9c-4f21-a3d5-c9b2e1f0471a',
      siteUrl: 'https://acme-engineering.atlassian.net',
      manifestSha256: run.manifestSha256,
      bundleSha256: 'a3b8c9d0e1f234567890abcdef1234567890abcdef1234567890abcdef123456',
      recoveryInstructions: [
        '1. Verify manifest integrity: sha256sum manifest.json',
        '2. Inspect issues offline: gunzip -c issues.jsonl.gz | jq .',
        '3. Map attachments via attachments_index.json -> blobs/sha256/<prefix>/<sha256>.',
      ],
    };
    triggerBlobDownload(
      new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
      `vaults3-recovery-bundle-${run.id.slice(0, 12)}.json`
    );
  },

  async getCompliancePosture(): Promise<CompliancePostureDto> {
    const invoke = getForgeInvoke();
    if (invoke) {
      return invoke<CompliancePostureDto>('getCompliancePosture');
    }
    if (API_BASE) {
      return httpJson<CompliancePostureDto>('/api/v1/compliance/posture');
    }
    await sleep(160);
    return {
      generatedAt: new Date().toISOString(),
      overallScorePct: 95,
      grade: 'A+',
      rpoRto: {
        targetRpoHours: 24,
        measuredRpoHours: 4.2,
        rpoCompliant: true,
        targetRtoMinutes: 60,
        avgBackupDurationMinutes: 4.1,
        maxBackupDurationMinutes: 7.8,
        rtoBaselineHealthy: true,
        lastRestoreDrillAt: demoRestores[0]?.completedAt ?? null,
        daysSinceLastRestoreDrill: 12,
        restoreDrillHealthy: true,
      },
      health30dPct: 93.3,
      health90dPct: 97.8,
      dedupSavingsPct: 84.6,
      totalProtectedIssues: DEMO_RUNS[0].issuesCount,
      configCoverageCategories: 12,
      configCoverageTotal: 12,
      auditEventsCount: 42,
      controls: [
        { id: 'zero_custody', framework: 'GDPR', control: 'Zero Customer Data Custody (BYOS)', detail: 'Jira payloads stream directly to customer-owned S3/R2/Azure; zero payloads in vendor DB.', status: 'pass' },
        { id: 'sse_encryption', framework: 'SOC 2', control: 'Encryption at Rest (AES-256 / KMS)', detail: 'Verified via cloud bucket encryption API probe.', status: 'pass' },
        { id: 'versioning', framework: 'Ransomware', control: 'Immutable Object Versioning', detail: 'Enabled on acme-jira-backups-prod to defeat overwrites.', status: 'pass' },
        { id: 'no_delete_iam', framework: 'Ransomware', control: 'Least-Privilege No-Delete IAM Policy', detail: 's3:DeleteObject intentionally omitted from IAM role.', status: 'pass' },
        { id: 'schedule_active', framework: 'ISO 27001', control: 'Automated Backup Policy Active', detail: 'Daily 02:00 UTC schedule active.', status: 'pass' },
        { id: 'rpo_sla', framework: 'SOC 2', control: 'RPO SLA Compliance (≤ 24h)', detail: 'Latest snapshot age is 4.2h.', status: 'pass' },
        { id: 'anomaly_guard', framework: 'Ransomware', control: 'Mass-Deletion Anomaly Guard', detail: 'Threshold set at 5.0% drop detection.', status: 'pass' },
        { id: 'sla_90d', framework: 'ISO 27001', control: '90-Day Backup Reliability (≥ 95%)', detail: 'Measured 90-day success rate: 97.8%.', status: 'pass' },
        { id: 'restore_drill', framework: 'SOC 2', control: 'Quarterly Restore Drill Freshness (≤ 90d)', detail: 'Last verified execute restore was 12 day(s) ago.', status: 'pass' },
        { id: 'sha256_integrity', framework: 'ISO 27001', control: 'Cryptographic SHA-256 Manifest Signing', detail: 'All manifests & artifacts content-hashed with constant-time verification.', status: 'pass' },
      ],
    };
  },

  async listAuditLogs(): Promise<AuditLogDto[]> {
    const invoke = getForgeInvoke();
    if (invoke) {
      const res = await invoke<{ logs?: AuditLogDto[] }>('listAuditLogs');
      return res?.logs ?? [];
    }
    if (API_BASE) {
      const res = await httpJson<{ logs: AuditLogDto[] }>('/api/v1/audit-logs?limit=100');
      return res.logs ?? [];
    }
    return [
      { id: 'aud_1', actorAccountId: 'system-scheduler', action: 'backup.completed', resourceType: 'backup', resourceId: 'run_20261225_0200', details: { issuesCount: 11842, anomalyTriggered: true }, createdAt: makeDaysAgoIso(0, 2, 4) },
      { id: 'aud_2', actorAccountId: 'acc_hannah', action: 'snapshot.integrity_verified', resourceType: 'backup', resourceId: 'run_20261225_0200', details: { verified: true, checkedFiles: 28 }, createdAt: makeDaysAgoIso(0, 3, 12) },
      { id: 'aud_3', actorAccountId: 'acc_sofia', action: 'storage.verified', resourceType: 'storage', resourceId: 'conn_aws_01', details: { encryptionVerified: true, versioningVerified: true, noDeleteConfirmed: true }, createdAt: makeDaysAgoIso(0, 1, 55) },
      { id: 'aud_4', actorAccountId: 'acc_daniel', action: 'compliance.soc2_pdf_exported', resourceType: 'compliance', resourceId: 'VS3-8F4C2A19', details: {}, createdAt: makeDaysAgoIso(1, 14, 10) },
      { id: 'aud_5', actorAccountId: 'acc_hannah', action: 'restore.executed', resourceType: 'restore', resourceId: 'rst_hist_01', details: { itemsRestored: 1, scopeType: 'single_issue' }, createdAt: makeDaysAgoIso(12, 15, 23) },
    ];
  },

  async getBillingCatalog(): Promise<BillingCatalogDto> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson<BillingCatalogDto>('/api/v1/billing/catalog');
    }
    return {
      currentPlanTier: 'standard',
      licensedUsers: 84,
      plans: [
        {
          id: 'starter',
          name: 'Starter',
          tagline: 'Essential BYO-S3 backups for small teams getting protected fast.',
          monthlyPriceUsd: 29,
          includedUsers: 50,
          ctaLabel: 'Start Starter',
          features: [
            'Free forever for up to 10 Jira users',
            'Automated daily backups to your S3 / R2 / Azure',
            'Open JSONL.gz format (zero vendor lock-in)',
            '1-click single-issue dry-run diff & restore',
            'SHA-256 attachment deduplication',
            'Email failure alerts',
          ],
        },
        {
          id: 'pro',
          name: 'Pro',
          tagline: 'Full protection, drift analysis & compliance reports for growing orgs.',
          monthlyPriceUsd: 79,
          includedUsers: 150,
          recommended: true,
          badge: 'Most Popular',
          ctaLabel: 'Start Pro',
          features: [
            'Everything in Starter',
            '4× daily schedules & custom cron windows',
            '12-category deep config backup (workflows, permissions, screens)',
            'Time-Machine Compare & Config Drift Analyzer',
            'Mass-deletion Anomaly Guard + Slack / Teams / Webhook alerts',
            '1-click SOC 2 PDF, CSV audit log & SIEM JSON export',
            'Portable offline air-gapped recovery bundles',
          ],
        },
        {
          id: 'enterprise',
          name: 'Enterprise',
          tagline: 'Maximum immutability, governance & SLA for regulated organizations.',
          monthlyPriceUsd: 199,
          includedUsers: 500,
          badge: 'Ransomware-Ready',
          ctaLabel: 'Contact / Start Enterprise',
          features: [
            'Everything in Pro',
            'S3 Object Lock (WORM) & BYOK AWS KMS verification',
            'Organization RBAC roles & instant session revocation',
            'Custom RPO/RTO SLA monitoring & quarterly drill tracking',
            'Dedicated onboarding & migration assistance',
            'Priority support response SLA',
          ],
        },
      ],
      cycles: [
        { months: 1, label: 'Monthly', shortLabel: '1 mo', discountPct: 0 },
        { months: 3, label: '3 Months', shortLabel: '3 mo', discountPct: 10, badge: 'Save 10%' },
        { months: 6, label: '6 Months', shortLabel: '6 mo', discountPct: 18, badge: 'Save 18%' },
        { months: 12, label: '12 Months', shortLabel: '12 mo', discountPct: 25, badge: 'Best Value · 25% Off' },
      ],
      promos: [
        { code: 'LAUNCH20', label: 'Launch Special', description: '20% off your first billing cycle on any plan.', discountPct: 20, minCycleMonths: null, allowedPlans: null },
        { code: 'SAVE15', label: 'Smart Saver', description: '15% off any billing cycle.', discountPct: 15, minCycleMonths: null, allowedPlans: null },
        { code: 'ANNUAL30', label: 'Annual Founder Deal', description: '30% off 12-month plans.', discountPct: 30, minCycleMonths: 12, allowedPlans: null },
        { code: 'MIGRATE25', label: 'Switch Offer', description: '25% off switching from Rewind, Revyz, GitProtect, or HYCU.', discountPct: 25, minCycleMonths: null, allowedPlans: ['pro', 'enterprise'] },
        { code: 'REF15', label: 'Referral Welcome', description: '15% off for invited teams.', discountPct: 15, minCycleMonths: null, allowedPlans: null },
      ],
      referralTerms: {
        referrerCreditUsd: 25,
        friendDiscountPct: 15,
      },
    };
  },

  async getPricingQuote(
    planId: BillingPlanId,
    cycleMonths: BillingCycleMonths,
    promoCode?: string
  ): Promise<PricingQuoteDto> {
    if (API_BASE && !getForgeInvoke()) {
      const res = await httpJson<{ quote: PricingQuoteDto }>('/api/v1/billing/quote', {
        method: 'POST',
        body: JSON.stringify({ planId, cycleMonths, promoCode }),
      });
      return res.quote;
    }
    const cat = await this.getBillingCatalog();
    const plan = cat.plans.find((p) => p.id === planId) ?? cat.plans[1]!;
    const cycle = cat.cycles.find((c) => c.months === cycleMonths) ?? cat.cycles[0]!;
    const subtotalUsd = Math.round(plan.monthlyPriceUsd * cycle.months * 100) / 100;
    const cycleDiscountUsd = Math.round(subtotalUsd * (cycle.discountPct / 100) * 100) / 100;
    const afterCycleUsd = subtotalUsd - cycleDiscountUsd;
    let applied: string | null = null;
    let promoPct = 0;
    let promoUsd = 0;
    let promoMessage: string | undefined;
    const clean = promoCode?.trim().toUpperCase();
    if (clean) {
      if (/^VS3-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(clean)) {
        applied = clean;
        promoPct = cat.referralTerms.friendDiscountPct;
        promoMessage = `Referral code applied (${promoPct}% off)!`;
      } else {
        const spec = cat.promos.find((p) => p.code === clean);
        if (!spec) promoMessage = `Promo code "${clean}" was not recognized.`;
        else if (spec.minCycleMonths && cycleMonths < spec.minCycleMonths) promoMessage = `"${spec.code}" requires a ${spec.minCycleMonths}-month cycle.`;
        else if (spec.allowedPlans && !spec.allowedPlans.includes(planId)) promoMessage = `"${spec.code}" applies to ${spec.allowedPlans.join(' / ')} plans.`;
        else {
          applied = spec.code;
          promoPct = spec.discountPct;
          promoMessage = `${spec.label} applied (${spec.discountPct}% off).`;
        }
      }
    }
    if (applied && promoPct > 0) {
      const tentative = Math.round(afterCycleUsd * (promoPct / 100) * 100) / 100;
      const cap = Math.round(subtotalUsd * 0.45 * 100) / 100;
      promoUsd = Math.max(0, Math.min(tentative, Math.round((cap - cycleDiscountUsd) * 100) / 100));
    }
    const totalSavingsUsd = Math.round((cycleDiscountUsd + promoUsd) * 100) / 100;
    const totalUsd = Math.max(0, Math.round((subtotalUsd - totalSavingsUsd) * 100) / 100);
    return {
      planId: plan.id,
      planName: plan.name,
      cycleMonths,
      baseMonthlyUsd: plan.monthlyPriceUsd,
      subtotalUsd,
      cycleDiscountPct: cycle.discountPct,
      cycleDiscountUsd,
      promoCode: applied,
      promoDiscountPct: promoPct,
      promoDiscountUsd: promoUsd,
      effectiveDiscountPct: subtotalUsd > 0 ? Math.round((totalSavingsUsd / subtotalUsd) * 100) : 0,
      totalUsd,
      effectiveMonthlyUsd: Math.round((totalUsd / cycleMonths) * 100) / 100,
      totalSavingsUsd,
      currency: 'USD',
      ...(promoMessage ? { promoMessage } : {}),
    };
  },

  async getReferralSummary(): Promise<ReferralSummaryDto> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson<ReferralSummaryDto>('/api/v1/billing/referral');
    }
    const redeemed = (() => {
      try {
        return window.localStorage.getItem('vaults3_demo_redeemed_ref');
      } catch {
        return null;
      }
    })();
    return {
      referralCode: 'VS3-ACME-7K2M',
      referralUrl: 'https://vaults3.app/?ref=VS3-ACME-7K2M',
      referrerCreditUsd: 25,
      friendDiscountPct: 15,
      totalClicks: 28,
      totalSignups: 6,
      convertedCount: 3,
      creditBalanceUsd: 75,
      pendingCreditUsd: 50,
      redeemedCode: redeemed,
    };
  },

  async redeemReferralCode(code: string): Promise<{ redeemed: boolean; code: string; friendDiscountPct: number; message: string }> {
    if (API_BASE && !getForgeInvoke()) {
      return httpJson('/api/v1/billing/referral/redeem', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
    }
    const cleaned = code.trim().toUpperCase();
    if (!/^VS3-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(cleaned)) {
      throw new Error('Invalid referral code format. Expected VS3-XXXX-YYYY.');
    }
    if (cleaned === 'VS3-ACME-7K2M') {
      throw new Error('You cannot redeem your own referral code.');
    }
    try {
      window.localStorage.setItem('vaults3_demo_redeemed_ref', cleaned);
    } catch {
      // ignore
    }
    return {
      redeemed: true,
      code: cleaned,
      friendDiscountPct: 15,
      message: `Referral code ${cleaned} applied — you unlocked 15% off!`,
    };
  },
};

let demoMembers: OrgMemberDto[] = [
  {
    id: 'mem_owner_1',
    tenantId: 'ten_acme_prod',
    clerkUserId: 'user_demo_owner',
    email: 'hannah@acme.io',
    displayName: 'Hannah Brooks',
    role: 'owner',
    status: 'active',
    lastLoginAt: makeDaysAgoIso(0, 8, 12),
    createdAt: makeDaysAgoIso(45, 9, 0),
    updatedAt: makeDaysAgoIso(0, 8, 12),
  },
  {
    id: 'mem_admin_2',
    tenantId: 'ten_acme_prod',
    clerkUserId: 'user_demo_admin',
    email: 'sofia@acme.io',
    displayName: 'Sofia Martinez',
    role: 'admin',
    status: 'active',
    lastLoginAt: makeDaysAgoIso(0, 6, 40),
    createdAt: makeDaysAgoIso(32, 11, 0),
    updatedAt: makeDaysAgoIso(2, 14, 0),
  },
  {
    id: 'mem_op_3',
    tenantId: 'ten_acme_prod',
    clerkUserId: 'user_demo_operator',
    email: 'daniel@acme.io',
    displayName: 'Daniel Park',
    role: 'operator',
    status: 'active',
    lastLoginAt: makeDaysAgoIso(1, 15, 22),
    createdAt: makeDaysAgoIso(20, 10, 0),
    updatedAt: makeDaysAgoIso(1, 15, 22),
  },
];

let demoSessions: UserSessionDto[] = [
  {
    id: 'ses_demo_1',
    tenantId: 'ten_acme_prod',
    memberId: 'mem_owner_1',
    memberEmail: 'hannah@acme.io',
    memberDisplayName: 'Hannah Brooks',
    actorAccountId: 'user_demo_owner',
    authProvider: 'clerk',
    userAgentSummary: 'Chrome 132 / macOS 15',
    status: 'active',
    isCurrent: true,
    lastSeenAt: makeDaysAgoIso(0, 8, 12),
    expiresAt: makeDaysAgoIso(-1, 8, 12),
    createdAt: makeDaysAgoIso(0, 6, 0),
  },
  {
    id: 'ses_demo_2',
    tenantId: 'ten_acme_prod',
    memberId: 'mem_admin_2',
    memberEmail: 'sofia@acme.io',
    memberDisplayName: 'Sofia Martinez',
    actorAccountId: 'user_demo_admin',
    authProvider: 'clerk',
    userAgentSummary: 'Firefox 133 / Windows 11',
    status: 'active',
    isCurrent: false,
    lastSeenAt: makeDaysAgoIso(0, 6, 40),
    expiresAt: makeDaysAgoIso(-1, 6, 40),
    createdAt: makeDaysAgoIso(1, 14, 15),
  },
];

function sanitizeFilename(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.{2,}/g, '.').slice(0, 128);
  return cleaned.length > 0 ? cleaned : 'vaults3-download.pdf';
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFilename(filename);
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
