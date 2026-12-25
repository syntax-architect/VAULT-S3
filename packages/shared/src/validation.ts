import { z } from 'zod';

export const authProviderSchema = z.enum(['clerk', 'forge_fit']);
export const orgRoleSchema = z.enum(['owner', 'admin', 'operator', 'viewer']);
export const memberStatusSchema = z.enum(['active', 'invited', 'suspended']);
export const sessionStatusSchema = z.enum(['active', 'revoked', 'expired']);

export const clerkOrgIdSchema = z
  .string()
  .trim()
  .min(4)
  .max(128)
  .regex(/^org_[A-Za-z0-9_-]{2,120}$/, 'Invalid Clerk organization ID');

export const clerkUserIdSchema = z
  .string()
  .trim()
  .min(4)
  .max(128)
  .regex(/^user_[A-Za-z0-9_-]{2,120}$/, 'Invalid Clerk user ID');

export const memberRoleUpdateSchema = z
  .object({
    role: orgRoleSchema,
  })
  .strict();

export const memberStatusUpdateSchema = z
  .object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export const sessionRevokeSchema = z
  .object({
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export const storageProviderSchema = z.enum(['aws_s3', 'cloudflare_r2', 'azure_blob']);
export const planTierSchema = z.enum(['free', 'standard', 'annual', 'partner_nfr']);
export const backupStatusSchema = z.enum(['queued', 'running', 'completed', 'partial', 'failed']);
export const restoreModeSchema = z.enum(['dry_run', 'execute']);
export const restoreScopeTypeSchema = z.enum(['single_issue', 'jql_batch', 'project']);
export const alertChannelTypeSchema = z.enum(['slack', 'teams', 'email', 'webhook']);

export const safeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'Invalid identifier format');

export const safeAwsRegionSchema = z
  .string()
  .trim()
  .regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/, 'Invalid AWS region');

/**
 * Strips path separators, quotes, and control chars so a filename is safe in
 * HTTP Content-Disposition headers and browser download prompts.
 */
export function sanitizeDownloadFilename(raw: string, fallback = 'download.bin'): string {
  const cleaned = raw
    .replace(/[\x00-\x1F\x7F/\\:"*?<>|]/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

const safePrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (val) => {
      if (/[\x00-\x1F\x7F\\]/.test(val)) return false;
      if (val.startsWith('/')) return false;
      const segments = val.split('/').filter(Boolean);
      return segments.length > 0 && segments.every((s) => s !== '.' && s !== '..');
    },
    'Prefix must not contain path traversal segments, leading slashes, backslashes, or control characters'
  )
  .default('vaults3-jira/');

const awsRoleArnSchema = z
  .string()
  .trim()
  .regex(/^arn:aws(?:-[a-z0-9-]+)?:iam::\d{12}:role\/[A-Za-z0-9+=,.@_\-/]+$/, 'Invalid AWS IAM Role ARN')
  .refine((val) => !val.includes('..'), 'Invalid AWS IAM Role ARN');

const ipv4BucketRe = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const bucketNameSchema = z
  .string()
  .trim()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/, 'Invalid bucket or container name')
  .refine((val) => !val.includes('..') && !ipv4BucketRe.test(val), 'Bucket name cannot contain consecutive dots or be an IP address');

export const tenantOnboardingSchema = z.object({
  cloudId: safeIdSchema,
  siteUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => {
      try {
        const parsed = new URL(u);
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
      } catch {
        return false;
      }
    }, 'siteUrl must be a valid HTTPS URL without embedded credentials'),
  planTier: planTierSchema.default('free'),
  licensedUsers: z.number().int().min(1).max(100000).default(10),
});

export const awsS3ConnectSchema = z
  .object({
    provider: z.literal('aws_s3'),
    bucketName: bucketNameSchema,
    region: safeAwsRegionSchema.default('us-east-1'),
    prefix: safePrefixSchema,
    awsRoleArn: awsRoleArnSchema,
  })
  .strict();

export const cloudflareR2ConnectSchema = z
  .object({
    provider: z.literal('cloudflare_r2'),
    bucketName: bucketNameSchema,
    region: z.string().trim().min(2).max(32).default('auto'),
    prefix: safePrefixSchema,
    accountId: z.string().trim().min(8).max(64).regex(/^[a-fA-F0-9]+$/, 'Invalid Cloudflare account ID'),
    accessKeyId: z.string().trim().min(8).max(128),
    secretAccessKey: z.string().trim().min(16).max(256),
  })
  .strict();

const azureBlobBaseSchema = z
  .object({
    provider: z.literal('azure_blob'),
    bucketName: bucketNameSchema,
    region: z.string().trim().min(2).max(64).optional(),
    prefix: safePrefixSchema,
    accountName: z.string().trim().min(3).max(24).regex(/^[a-z0-9]+$/, 'Invalid Azure storage account name'),
    sasToken: z.string().trim().min(10).max(1024).optional(),
    connectionString: z.string().trim().min(20).max(2048).optional(),
    accountKey: z.string().trim().min(16).max(256).optional(),
  })
  .strict();

export const azureBlobConnectSchema = azureBlobBaseSchema.refine(
  (data) => Boolean(data.sasToken || data.connectionString || data.accountKey),
  'Provide one of sasToken, connectionString, or accountKey for Azure Blob Storage'
);

export const storageConnectSchema = z
  .discriminatedUnion('provider', [
    awsS3ConnectSchema,
    cloudflareR2ConnectSchema,
    azureBlobBaseSchema,
  ])
  .superRefine((data, ctx) => {
    if (
      data.provider === 'azure_blob' &&
      !data.sasToken &&
      !data.connectionString &&
      !data.accountKey
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sasToken'],
        message: 'Provide one of sasToken, connectionString, or accountKey for Azure Blob Storage',
      });
    }
  });

const cronFieldRegex = /^(\*|\d{1,2}(?:-\d{1,2})?|\*\/\d{1,2})(?:,(\*|\d{1,2}(?:-\d{1,2})?|\*\/\d{1,2}))*$/;
const basicCronRegex = /^(\S+\s+){4}\S+$/;

function isValidCronExpression(expr: string): boolean {
  if (!basicCronRegex.test(expr) || expr.length > 100) return false;
  const fields = expr.split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((f) => cronFieldRegex.test(f));
}

export const scheduleUpdateSchema = z
  .object({
    enabled: z.boolean(),
    cronExpression: z
      .string()
      .trim()
      .refine(isValidCronExpression, 'Invalid 5-field cron expression'),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+){0,2}$/, 'Invalid timezone identifier')
      .default('UTC'),
    projectFilter: z
      .array(z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,20}$/, 'Invalid Jira project key'))
      .max(500)
      .default([]),
    includeAttachments: z.boolean().default(true),
    anomalyDropThresholdPct: z.number().min(0.1).max(100).default(5),
  })
  .strict();

export const manualBackupTriggerSchema = z
  .object({
    projectKeys: z
      .array(z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,20}$/, 'Invalid Jira project key'))
      .max(500)
      .optional(),
    includeAttachments: z.boolean().optional(),
    fullBackup: z.boolean().default(false),
    triggerType: z.enum(['manual', 'scheduled']).default('manual'),
    scheduledAt: z.string().datetime().optional(),
  })
  .strict();

const jiraIssueKeySchema = z.string().trim().regex(/^[A-Z][A-Z0-9_]*-\d+$/, 'Invalid Jira issue key');
const jiraProjectKeySchema = z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,20}$/, 'Invalid Jira project key');

/**
 * Validates that a JQL string is bounded, non-empty, free of dangerous control characters,
 * and within safe length limits (required for Jira Cloud 2026 Enhanced JQL API compliance).
 */
export function isSafeBoundedJql(jql: string): boolean {
  const trimmed = jql.trim();
  if (trimmed.length === 0 || trimmed.length > 2000) {
    return false;
  }
  // Reject control chars, null bytes, and statement separators
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F;]/.test(trimmed)) {
    return false;
  }
  // Reject completely unbounded ordering-only or wildcard queries
  if (/^ORDER\s+BY\b/i.test(trimmed)) {
    return false;
  }
  // Must contain at least one explicit bounding predicate
  return /\b(project|key|issuekey|issue|id|created|updated|parent|sprint|status|issuetype|labels|reporter|assignee)\b/i.test(
    trimmed
  );
}

export function validateSafeJql(jql: string): string {
  const trimmed = jql.trim();
  if (!isSafeBoundedJql(trimmed)) {
    throw new Error(
      'Unsafe or unbounded JQL: queries must include an explicit bounding clause (e.g., project, key, updated) and contain no control characters or semicolons'
    );
  }
  return trimmed;
}

/**
 * Builds a project-scoped, bounded JQL string conforming to the 2026 Enhanced JQL pipeline.
 */
export function buildProjectScopedJql(projectKey: string, updatedSinceIso?: string): string {
  const safeKey = jiraProjectKeySchema.parse(projectKey);
  if (updatedSinceIso) {
    const parsedDate = new Date(updatedSinceIso);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new Error(`Invalid updatedSinceIso timestamp: ${updatedSinceIso}`);
    }
    const formatted = parsedDate.toISOString().slice(0, 16).replace('T', ' ');
    return `project = "${safeKey}" AND updated >= "${formatted}" ORDER BY id ASC`;
  }
  return `project = "${safeKey}" ORDER BY id ASC`;
}

export const restoreDryRunRequestSchema = z
  .object({
    sourceRunId: z.string().trim().min(1).max(128),
    scopeType: restoreScopeTypeSchema,
    issueKey: jiraIssueKeySchema.optional(),
    jql: z.string().trim().max(2000).optional(),
    projectKey: jiraProjectKeySchema.optional(),
    targetProjectKey: jiraProjectKeySchema.optional(),
    fallbackAssigneeAccountId: z.string().trim().min(1).max(128).optional(),
    restoreComments: z.boolean().default(true),
    restoreWorklogs: z.boolean().default(true),
    restoreAttachments: z.boolean().default(true),
    restoreLinks: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType === 'single_issue' && !data.issueKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['issueKey'],
        message: 'issueKey is required when scopeType is single_issue',
      });
    }
    if (data.scopeType === 'jql_batch') {
      if (!data.jql || !isSafeBoundedJql(data.jql)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['jql'],
          message: 'A safe, bounded JQL filter is required when scopeType is jql_batch',
        });
      }
    }
    if (data.scopeType === 'project' && !data.projectKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['projectKey'],
        message: 'projectKey is required when scopeType is project',
      });
    }
  });

export const restoreExecuteRequestSchema = z
  .object({
    dryRunConfirmed: z.literal(true, {
      errorMap: () => ({ message: 'Restore execution requires explicit dryRunConfirmed: true' }),
    }),
    selectedFields: z
      .record(z.string().min(1).max(64), z.array(z.string().min(1).max(128)).max(200))
      .optional(),
    userMappings: z.record(z.string().min(1).max(128), z.string().min(1).max(128)).optional(),
    fallbackAssigneeAccountId: z.string().trim().min(1).max(128).optional(),
    targetProjectKey: jiraProjectKeySchema.optional(),
    restoreComments: z.boolean().default(true),
    restoreWorklogs: z.boolean().default(true),
    restoreAttachments: z.boolean().default(true),
    restoreLinks: z.boolean().default(true),
    restoreSprints: z.boolean().default(true),
  })
  .strict();

export const alertChannelCreateSchema = z
  .object({
    channelType: alertChannelTypeSchema,
    label: z.string().trim().min(1).max(80).optional(),
    target: z.string().trim().min(3).max(2048),
    notifyOnSuccess: z.boolean().default(false),
    notifyOnFailure: z.boolean().default(true),
    notifyOnAnomaly: z.boolean().default(true),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.channelType === 'email') {
      const emailCheck = z.string().email().max(254).safeParse(data.target);
      if (!emailCheck.success || /[\r\n]/.test(data.target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['target'],
          message: 'A valid email address is required for email alert channels',
        });
      }
    } else {
      let parsedUrl: URL | null = null;
      try {
        parsedUrl = new URL(data.target);
      } catch {
        parsedUrl = null;
      }
      if (
        !parsedUrl ||
        parsedUrl.protocol !== 'https:' ||
        parsedUrl.username ||
        parsedUrl.password ||
        !parsedUrl.hostname
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['target'],
          message: 'An HTTPS URL without embedded credentials is required for slack, teams, and webhook alert channels',
        });
      }
    }
  });

export type TenantOnboardingInput = z.infer<typeof tenantOnboardingSchema>;
export type StorageConnectInput = z.infer<typeof storageConnectSchema>;
export type ScheduleUpdateInput = z.infer<typeof scheduleUpdateSchema>;
export type ManualBackupTriggerInput = z.infer<typeof manualBackupTriggerSchema>;
export type RestoreDryRunRequestInput = z.infer<typeof restoreDryRunRequestSchema>;
export type RestoreExecuteRequestInput = z.infer<typeof restoreExecuteRequestSchema>;
export type AlertChannelCreateInput = z.infer<typeof alertChannelCreateSchema>;
export type MemberRoleUpdateInput = z.infer<typeof memberRoleUpdateSchema>;
export type MemberStatusUpdateInput = z.infer<typeof memberStatusUpdateSchema>;
export type SessionRevokeInput = z.infer<typeof sessionRevokeSchema>;
