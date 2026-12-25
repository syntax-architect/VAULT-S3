import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  alertChannelCreateSchema,
  buildCloudFormationLaunchUrl,
  encryptSecret,
  manualBackupTriggerSchema,
  restoreDryRunRequestSchema,
  restoreExecuteRequestSchema,
  safeAwsRegionSchema,
  safeIdSchema,
  sanitizeDownloadFilename,
  scheduleUpdateSchema,
  storageConnectSchema,
  type AlertChannel,
  type AlertChannelPublic,
  type BackupRun,
  type Soc2ReportData,
  type StorageConnection,
  type StorageConnectionPublic,
  type Tenant
} from '@vaults3/shared';
import type { AppConfig } from '../config.js';
import { FitAuthError, type FitVerifier, type VerifiedTenantAuth } from '../auth/fit-verifier.js';
import type { StorageConnectionRecord, TenantRepository } from '../db/repository.js';
import { createStorageAdapter, normalizePrefix, type StorageAdapter } from '../storage/index.js';
import type { JiraV3Client } from '../jira/index.js';
import { SnapshotBrowserService } from '../services/snapshot-browser.js';
import { SnapshotIntegrityVerifier } from '../services/snapshot-integrity.js';
import {
  isHeavyMutationRoute,
  TenantRateLimitGuard
} from '../middleware/rate-limit.js';
import { generateSoc2VerificationPdf } from '../services/soc2-pdf.js';
import { validateWebhookUrl, type AlertDispatcher } from '../services/alerts.js';
import {
  runRestoreDryRun,
  type VaultS3JobQueue
} from '../queue/worker.js';

declare module 'fastify' {
  interface FastifyRequest {
    tenantAuth?: VerifiedTenantAuth;
    tenant?: Tenant;
  }
}

export interface ApiRouteDeps {
  config: AppConfig;
  repository: TenantRepository;
  fitVerifier: FitVerifier;
  jobQueue: VaultS3JobQueue;
  alertDispatcher: AlertDispatcher;
  snapshotBrowser: SnapshotBrowserService;
  snapshotIntegrityVerifier?: SnapshotIntegrityVerifier;
  rateLimiter?: TenantRateLimitGuard;
  storageMode?: 'postgres' | 'memory';
  resolveStorageAdapter?: (connection: StorageConnection) => StorageAdapter;
  resolveJiraClient?: (tenant: { tenantId: string; cloudId: string; siteUrl: string }) => JiraV3Client;
}

interface EphemeralDryRunScope {
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
  fallbackAssigneeAccountId?: string;
  expiresAt: number;
}

const DRY_RUN_SCOPE_TTL_MS = 30 * 60 * 1000;
const DRY_RUN_SCOPE_MAX_ENTRIES = 1_000;
const MAX_ALERT_CHANNELS_PER_TENANT = 20;
const MAX_SEARCH_QUERY_LENGTH = 256;

function clampLimit(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, 1), max);
}

function pruneDryRunScopes(map: Map<string, EphemeralDryRunScope>, now = Date.now()): void {
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) {
      map.delete(k);
    }
  }
  while (map.size >= DRY_RUN_SCOPE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function redactStorageConnection(
  conn: StorageConnectionRecord
): StorageConnectionPublic & { noDeleteConfirmed: boolean } {
  const { encryptedSecretBlob, ...safe } = conn;
  return {
    ...safe,
    hasEncryptedSecret: Boolean(encryptedSecretBlob && encryptedSecretBlob.byteLength > 0)
  };
}

function redactAlertChannel(channel: AlertChannel): AlertChannelPublic {
  const { targetEncrypted, ...safe } = channel;
  return {
    ...safe,
    hasTarget: Boolean(targetEncrypted && targetEncrypted.byteLength > 0)
  };
}

function computeDedupSavingsPct(runs: BackupRun[]): number {
  let totalNew = 0;
  let totalDeduped = 0;
  for (const run of runs) {
    totalNew += run.attachmentsNewCount;
    totalDeduped += run.attachmentsDedupedCount;
  }
  const total = totalNew + totalDeduped;
  if (total === 0) return 0;
  return Math.round((totalDeduped / total) * 1000) / 10;
}

function computeHealthPct(runs: BackupRun[], days: number): {
  total: number;
  completed: number;
  ratePct: number;
} {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const recent = runs.filter((r) => Date.parse(r.createdAt) >= cutoff && r.status !== 'queued' && r.status !== 'running');
  if (recent.length === 0) {
    return { total: 0, completed: 0, ratePct: 100 };
  }
  const completed = recent.filter((r) => r.status === 'completed').length;
  return {
    total: recent.length,
    completed,
    ratePct: Math.round((completed / recent.length) * 1000) / 10
  };
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): void {
  const { config, repository, fitVerifier, jobQueue, snapshotBrowser } = deps;
  const snapshotIntegrityVerifier = deps.snapshotIntegrityVerifier ?? new SnapshotIntegrityVerifier();
  const rateLimiter = deps.rateLimiter ?? new TenantRateLimitGuard({ enabled: false });
  const storageMode = deps.storageMode ?? (config.databaseUrl ? 'postgres' : 'memory');

  // Ephemeral non-persisted scope map keyed strictly by `${tenantId}:${dryRunJobId}`
  // so single_issue/jql_batch scopes are never written to PostgreSQL.
  const dryRunScopes = new Map<string, EphemeralDryRunScope>();

  const getStorageForTenant = (conn: StorageConnection): StorageAdapter => {
    return deps.resolveStorageAdapter
      ? deps.resolveStorageAdapter(conn)
      : createStorageAdapter(conn, { masterEncryptionKey: config.masterEncryptionKey });
  };

  // Unauthenticated liveness probe
  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'vaults3-backend',
    queueMode: jobQueue.mode,
    timestamp: new Date().toISOString()
  }));

  // Unauthenticated readiness probe (checks repository connectivity without leaking credentials/stacks)
  app.get('/readyz', async (_req, reply) => {
    try {
      if (repository.ping) {
        await repository.ping();
      } else {
        await repository.listTenants();
      }
      return reply.code(200).send({
        status: 'ok',
        storageMode,
        queueMode: jobQueue.mode,
        timestamp: new Date().toISOString()
      });
    } catch {
      return reply.code(503).send({
        status: 'degraded',
        storageMode,
        queueMode: jobQueue.mode,
        timestamp: new Date().toISOString()
      });
    }
  });

  // Scoped plugin for all /api/v1/* endpoints — strict FIT JWT verification, tenant bootstrap & rate limiting
  app.register(
    async (api) => {
      api.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          const verified = await fitVerifier.verifyHeader(req.headers.authorization);
          req.tenantAuth = verified;
          req.tenant = await repository.ensureTenant({
            cloudId: verified.cloudId,
            siteUrl: verified.siteUrl
          });
        } catch (err) {
          const message = err instanceof FitAuthError ? err.message : 'Unauthorized';
          return reply.code(401).send({ error: 'unauthorized', message });
        }

        if (rateLimiter.enabled && req.tenant) {
          const isHeavy = isHeavyMutationRoute(req.method, req.url);
          const rl = rateLimiter.check(req.tenant.id, isHeavy);
          reply.header('x-ratelimit-limit', String(rl.limit));
          reply.header('x-ratelimit-remaining', String(rl.remaining));
          if (!rl.allowed) {
            reply.header('retry-after', String(rl.retryAfterSeconds));
            return reply.code(429).send({
              error: 'rate_limit_exceeded',
              message: 'Too many requests for this tenant. Retry after backoff.',
              retryAfterSeconds: rl.retryAfterSeconds
            });
          }
        }
      });

      const requireTenant = (req: FastifyRequest): { tenant: Tenant; auth: VerifiedTenantAuth } => {
        if (!req.tenant || !req.tenantAuth) {
          throw new FitAuthError('Missing verified tenant context');
        }
        return { tenant: req.tenant, auth: req.tenantAuth };
      };

      // ── Tenant Overview KPIs ─────────────────────────────────────────────
      api.get('/tenant/overview', async (req) => {
        const { tenant } = requireTenant(req);
        const [storage, schedule, runs, restores] = await Promise.all([
          repository.getStorageConnection(tenant.id),
          repository.getSchedule(tenant.id),
          repository.listBackupRuns(tenant.id, 100),
          repository.listRestoreJobs(tenant.id, 20)
        ]);

        const latestRun = runs[0] ?? null;
        const lastCompleted = runs.find((r) => r.status === 'completed') ?? null;
        const health30d = computeHealthPct(runs, 30);
        const dedupSavingsPct = computeDedupSavingsPct(runs);
        const activeAnomaly = runs.find((r) => r.anomalyTriggered) ?? null;
        const lastRestore = restores.find((r) => r.mode === 'execute' && r.status === 'completed') ?? null;

        return {
          tenant: {
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            planTier: tenant.planTier,
            licensedUsers: tenant.licensedUsers
          },
          storageConnected: Boolean(storage && storage.bucketName !== 'pending-onboarding'),
          storageVerified: Boolean(storage?.lastVerifiedAt && storage.encryptionVerified && storage.versioningVerified),
          kpis: {
            lastBackupStatus: latestRun?.status ?? 'none',
            lastBackupAt: latestRun?.completedAt ?? latestRun?.createdAt ?? null,
            totalProtectedIssues: lastCompleted?.issuesCount ?? 0,
            dedupSavingsPct,
            health30dPct: health30d.ratePct,
            runs30dTotal: health30d.total,
            runs30dCompleted: health30d.completed,
            lastRestoreTestAt: lastRestore?.completedAt ?? null
          },
          schedule,
          activeAnomalyAlert: activeAnomaly
            ? {
                runId: activeAnomaly.id,
                detectedAt: activeAnomaly.completedAt ?? activeAnomaly.createdAt,
                message: 'Anomaly Guard detected a significant drop in issue or attachment counts compared to the previous baseline.'
              }
            : null,
          recentRuns: runs.slice(0, 14)
        };
      });

      // ── Storage Onboarding Links (1-Click CloudFormation) ────────────────
      api.get('/storage/onboarding-links', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const externalId = await repository.getOrCreateExternalId(tenant.id);
        const query = req.query as { bucketName?: string; region?: string; retentionDays?: string };

        const regionCandidate = query.region?.trim() || 'us-east-1';
        const regionCheck = safeAwsRegionSchema.safeParse(regionCandidate);
        if (!regionCheck.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid AWS region parameter'
          });
        }

        const bucketName = query.bucketName?.trim() || undefined;
        if (bucketName && (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucketName) || bucketName.includes('..'))) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid bucketName parameter'
          });
        }

        const retentionNum = query.retentionDays ? Number.parseInt(query.retentionDays, 10) : undefined;
        const retentionDays =
          retentionNum !== undefined && Number.isInteger(retentionNum) && retentionNum >= 0 && retentionNum <= 36500
            ? retentionNum
            : 365;

        const awsCloudFormationUrl = buildCloudFormationLaunchUrl({
          templateUrl: config.cfTemplateUrl,
          externalId,
          vaultS3AwsAccountId: config.vaultS3AwsAccountId,
          bucketName,
          region: regionCheck.data,
          retentionDays
        });

        return {
          externalId,
          vaultS3AwsAccountId: config.vaultS3AwsAccountId,
          cfTemplateUrl: config.cfTemplateUrl,
          awsCloudFormationUrl,
          providers: [
            {
              id: 'aws_s3',
              name: 'Amazon S3',
              authModel: 'Cross-Account IAM Role (sts:AssumeRole + ExternalId)',
              recommended: true
            },
            {
              id: 'cloudflare_r2',
              name: 'Cloudflare R2',
              authModel: 'AES-256-GCM encrypted S3-compatible API token (zero egress fees)',
              recommended: false
            },
            {
              id: 'azure_blob',
              name: 'Azure Blob Storage',
              authModel: 'AES-256-GCM encrypted SAS token / connection string / account key',
              recommended: false
            }
          ]
        };
      });

      // ── Storage Connect / Verify / Read (Redacted) ───────────────────────
      api.get('/storage', async (req) => {
        const { tenant } = requireTenant(req);
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return { connection: null };
        }
        return { connection: redactStorageConnection(conn) };
      });

      api.post('/storage/connect', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const parsed = storageConnectSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid storage connection payload',
            issues: parsed.error.issues
          });
        }

        const input = parsed.data;
        const externalId = await repository.getOrCreateExternalId(tenant.id);
        const normalizedPrefix = normalizePrefix(input.prefix);

        let encryptedSecretBlob: Buffer | null = null;
        let awsRoleArn: string | null = null;
        let region: string | null = input.region ?? null;

        if (input.provider === 'aws_s3') {
          awsRoleArn = input.awsRoleArn;
          region = input.region;
        } else if (input.provider === 'cloudflare_r2') {
          encryptedSecretBlob = encryptSecret(
            JSON.stringify({
              accountId: input.accountId,
              accessKeyId: input.accessKeyId,
              secretAccessKey: input.secretAccessKey
            }),
            config.masterEncryptionKey
          );
          region = 'auto';
        } else if (input.provider === 'azure_blob') {
          encryptedSecretBlob = encryptSecret(
            JSON.stringify({
              accountName: input.accountName,
              ...(input.sasToken ? { sasToken: input.sasToken } : {}),
              ...(input.connectionString ? { connectionString: input.connectionString } : {}),
              ...(input.accountKey ? { accountKey: input.accountKey } : {})
            }),
            config.masterEncryptionKey
          );
        }

        const saved = await repository.upsertStorageConnection(tenant.id, {
          provider: input.provider,
          bucketName: input.bucketName,
          region,
          prefix: normalizedPrefix,
          awsRoleArn,
          awsExternalId: externalId,
          encryptedSecretBlob
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'storage.connected',
          resourceType: 'storage',
          resourceId: saved.id,
          details: {
            provider: saved.provider,
            bucketName: saved.bucketName,
            region: saved.region ?? null
          }
        });

        return reply.code(200).send({ connection: redactStorageConnection(saved) });
      });

      api.post('/storage/verify', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn || conn.bucketName === 'pending-onboarding') {
          return reply.code(400).send({
            error: 'storage_not_configured',
            message: 'Connect a storage destination before running verification'
          });
        }

        const adapter = getStorageForTenant(conn);
        const result = await adapter.verifyConnection();
        const checkedAt = result.checkedAt ?? new Date().toISOString();
        const updated = await repository.updateStorageVerification(tenant.id, {
          ...result,
          checkedAt
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'storage.verified',
          resourceType: 'storage',
          resourceId: conn.id,
          details: {
            encryptionVerified: result.encryptionVerified,
            versioningVerified: result.versioningVerified,
            writeVerified: result.writeVerified,
            noDeleteConfirmed: result.noDeleteConfirmed
          }
        });

        return {
          verification: { ...result, checkedAt },
          connection: updated ? redactStorageConnection(updated) : null
        };
      });

      // ── Schedules ────────────────────────────────────────────────────────
      api.get('/schedules', async (req) => {
        const { tenant } = requireTenant(req);
        const schedule = await repository.getSchedule(tenant.id);
        return {
          schedule: schedule ?? {
            id: null,
            tenantId: tenant.id,
            enabled: true,
            cronExpression: '0 2 * * *',
            timezone: 'UTC',
            projectFilter: [],
            includeAttachments: true,
            anomalyDropThresholdPct: 5,
            updatedAt: null
          }
        };
      });

      api.put('/schedules', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const parsed = scheduleUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid schedule configuration',
            issues: parsed.error.issues
          });
        }
        const saved = await repository.upsertSchedule(tenant.id, parsed.data);
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'schedule.updated',
          resourceType: 'schedule',
          resourceId: saved.id,
          details: {
            enabled: saved.enabled,
            cronExpression: saved.cronExpression,
            anomalyDropThresholdPct: saved.anomalyDropThresholdPct
          }
        });
        return { schedule: saved };
      });

      // ── Backup Runs ──────────────────────────────────────────────────────
      api.get('/runs', async (req) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { limit?: string };
        const limit = clampLimit(query.limit, 50, 200);
        const runs = await repository.listBackupRuns(tenant.id, limit);
        return { runs };
      });

      api.get('/runs/:runId', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run) {
          return reply.code(404).send({ error: 'not_found', message: 'Backup run not found' });
        }
        return { run };
      });

      api.post('/runs/trigger', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const parsed = manualBackupTriggerSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid backup trigger payload',
            issues: parsed.error.issues
          });
        }

        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn || conn.bucketName === 'pending-onboarding') {
          return reply.code(400).send({
            error: 'storage_not_configured',
            message: 'Connect a storage bucket before triggering a backup'
          });
        }

        const triggerType = parsed.data.triggerType;

        // Atomic Concurrent Backup Run Guard: prevents overlapping runs even under racing requests
        let run: BackupRun;
        if (repository.createBackupRunIfIdle) {
          const outcome = await repository.createBackupRunIfIdle(tenant.id, {
            triggerType,
            status: 'queued'
          });
          if (!outcome.created) {
            return reply.code(409).send({
              error: 'backup_already_running',
              message: 'A backup run is already queued or running for this tenant',
              activeRunId: outcome.activeRun?.id ?? null
            });
          }
          run = outcome.run;
        } else {
          const recentRuns = await repository.listBackupRuns(tenant.id, 25);
          const activeRun = recentRuns.find((r) => r.status === 'queued' || r.status === 'running');
          if (activeRun) {
            return reply.code(409).send({
              error: 'backup_already_running',
              message: 'A backup run is already queued or running for this tenant',
              activeRunId: activeRun.id
            });
          }
          run = await repository.createBackupRun(tenant.id, {
            triggerType,
            status: 'queued'
          });
        }

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'backup.triggered',
          resourceType: 'backup',
          resourceId: run.id,
          details: {
            triggerType,
            fullBackup: parsed.data.fullBackup
          }
        });

        const resultRun = await jobQueue.enqueueBackup({
          tenantId: tenant.id,
          cloudId: tenant.cloudId,
          siteUrl: tenant.siteUrl,
          runId: run.id,
          triggerType,
          projectKeys: parsed.data.projectKeys,
          includeAttachments: parsed.data.includeAttachments,
          fullBackup: parsed.data.fullBackup,
          actorAccountId: auth.accountId
        });

        return reply.code(jobQueue.mode === 'inline' ? 200 : 202).send({
          run: resultRun ?? run,
          queueMode: jobQueue.mode
        });
      });

      // ── Snapshot Browser (Live Stream from BYO Storage, Zero DB Custody) ─
      api.get('/snapshots/:runId/manifest', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot manifest not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }
        const adapter = getStorageForTenant(conn);
        const manifest = await snapshotBrowser.getManifest(adapter, run.s3ManifestKey);
        return { manifest };
      });

      api.get('/snapshots/:runId/search', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }
        const query = req.query as {
          q?: string;
          project?: string;
          from?: string;
          to?: string;
          limit?: string;
        };
        if (query.q && query.q.length > MAX_SEARCH_QUERY_LENGTH) {
          return reply.code(400).send({
            error: 'validation_error',
            message: `Search query exceeds maximum length of ${MAX_SEARCH_QUERY_LENGTH} characters`
          });
        }
        const limitNum = clampLimit(query.limit, 50, 200);
        const adapter = getStorageForTenant(conn);
        const response = await snapshotBrowser.searchIssues(adapter, {
          manifestKey: run.s3ManifestKey,
          query: query.q,
          projectKey: query.project,
          dateFrom: query.from,
          dateTo: query.to,
          limit: limitNum
        });
        return response;
      });

      // ── Snapshot Integrity Verifier (Streaming SHA-256 Audit) ────────────
      api.post('/snapshots/:runId/verify-integrity', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot manifest not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }

        const adapter = getStorageForTenant(conn);
        const result = await snapshotIntegrityVerifier.verifySnapshot(adapter, {
          runId: run.id,
          manifestKey: run.s3ManifestKey,
          expectedManifestSha256: run.manifestSha256
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: result.verified ? 'snapshot.integrity_verified' : 'snapshot.integrity_failed',
          resourceType: 'backup',
          resourceId: run.id,
          details: {
            verified: result.verified,
            checkedFiles: result.checkedFiles,
            mismatchedCount: result.mismatchedFiles.length,
            missingCount: result.missingFiles.length,
            manifestHashMatches: result.manifestHashMatches
          }
        });

        return reply.code(200).send(result);
      });

      // ── Granular Restore (Dry-Run First Strictly Enforced) ───────────────
      api.get('/restores', async (req) => {
        const { tenant } = requireTenant(req);
        const restores = await repository.listRestoreJobs(tenant.id, 50);
        return { restores };
      });

      api.post('/restores/dry-run', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const parsed = restoreDryRunRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid dry-run restore request',
            issues: parsed.error.issues
          });
        }

        const sourceRun = await repository.getBackupRun(tenant.id, parsed.data.sourceRunId);
        if (!sourceRun || !sourceRun.s3ManifestKey) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Source backup run not found for this tenant'
          });
        }

        const report = await runRestoreDryRun(
          {
            repository,
            masterEncryptionKey: config.masterEncryptionKey,
            alertDispatcher: deps.alertDispatcher,
            resolveStorageAdapter: deps.resolveStorageAdapter,
            resolveJiraClient: deps.resolveJiraClient
          },
          {
            tenantId: tenant.id,
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            sourceRunId: sourceRun.id,
            manifestKey: sourceRun.s3ManifestKey,
            scopeType: parsed.data.scopeType,
            targetIssueKey: parsed.data.issueKey,
            jqlFilter: parsed.data.jql,
            targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey,
            fallbackAssigneeAccountId: parsed.data.fallbackAssigneeAccountId
          }
        );

        // Persist ONLY summary counts & warnings — never raw issue diffs or PII
        const job = await repository.createRestoreJob(tenant.id, {
          sourceRunId: sourceRun.id,
          mode: 'dry_run',
          scopeType: parsed.data.scopeType,
          targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey ?? null,
          dryRunDiffSummary: {
            ...report.summary,
            warnings: report.warnings
          },
          dryRunConfirmed: false,
          status: 'awaiting_confirmation',
          createdByAccountId: auth.accountId
        });

        pruneDryRunScopes(dryRunScopes);
        dryRunScopes.set(`${tenant.id}:${job.id}`, {
          targetIssueKey: parsed.data.issueKey,
          jqlFilter: parsed.data.jql,
          targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey,
          fallbackAssigneeAccountId: parsed.data.fallbackAssigneeAccountId,
          expiresAt: Date.now() + DRY_RUN_SCOPE_TTL_MS
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'restore.dry_run_created',
          resourceType: 'restore',
          resourceId: job.id,
          details: {
            sourceRunId: sourceRun.id,
            scopeType: parsed.data.scopeType,
            estimatedApiWrites: report.summary.estimatedApiWrites
          }
        });

        return { job, report };
      });

      api.post('/restores/:restoreJobId/execute', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const { restoreJobId } = req.params as { restoreJobId: string };
        if (!safeIdSchema.safeParse(restoreJobId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid restoreJobId parameter' });
        }

        const parsed = restoreExecuteRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'dry_run_confirmation_required',
            message: 'Restore execution strictly requires explicit dryRunConfirmed: true',
            issues: parsed.error.issues
          });
        }

        const dryRunJob = await repository.getRestoreJob(tenant.id, restoreJobId);
        if (!dryRunJob) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Dry-run restore job not found for this tenant'
          });
        }
        if (dryRunJob.mode !== 'dry_run' || dryRunJob.status !== 'awaiting_confirmation') {
          return reply.code(409).send({
            error: 'invalid_restore_state',
            message: 'Restore execution requires an unexecuted dry-run job awaiting confirmation'
          });
        }

        const sourceRun = await repository.getBackupRun(tenant.id, dryRunJob.sourceRunId);
        if (!sourceRun || !sourceRun.s3ManifestKey) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Source snapshot manifest not found'
          });
        }

        // Security invariant: NEVER allow post-dry-run overrides of targetIssueKey or jqlFilter.
        // Only the scope locked during POST /restores/dry-run may be executed.
        const rawCachedScope = dryRunScopes.get(`${tenant.id}:${dryRunJob.id}`);
        const cachedScope =
          rawCachedScope && rawCachedScope.expiresAt > Date.now() ? rawCachedScope : undefined;

        if (
          (dryRunJob.scopeType === 'single_issue' && !cachedScope?.targetIssueKey) ||
          (dryRunJob.scopeType === 'jql_batch' && !cachedScope?.jqlFilter)
        ) {
          return reply.code(409).send({
            error: 'dry_run_expired',
            message: 'Dry-run preview scope has expired. Run a fresh dry-run preview before executing.'
          });
        }

        // Atomic CAS claim BEFORE creating/enqueueing the execute job so concurrent
        // or repeat calls are strictly rejected with 409 Conflict.
        if (repository.claimDryRunForExecution) {
          const claimed = await repository.claimDryRunForExecution(tenant.id, dryRunJob.id);
          if (!claimed) {
            return reply.code(409).send({
              error: 'invalid_restore_state',
              message: 'Dry-run job has already been confirmed or executed'
            });
          }
        } else {
          await repository.updateRestoreJob(tenant.id, dryRunJob.id, {
            dryRunConfirmed: true,
            status: 'queued'
          });
        }

        const execJob = await repository.createRestoreJob(tenant.id, {
          sourceRunId: sourceRun.id,
          mode: 'execute',
          scopeType: dryRunJob.scopeType,
          targetProjectKey: parsed.data.targetProjectKey ?? dryRunJob.targetProjectKey ?? null,
          dryRunDiffSummary: dryRunJob.dryRunDiffSummary ?? null,
          dryRunConfirmed: true,
          sourceDryRunJobId: dryRunJob.id,
          status: 'queued',
          createdByAccountId: auth.accountId
        });

        let outcome: Awaited<ReturnType<typeof jobQueue.enqueueRestore>>;
        try {
          outcome = await jobQueue.enqueueRestore({
            tenantId: tenant.id,
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            restoreJobId: execJob.id,
            sourceDryRunJobId: dryRunJob.id,
            sourceRunId: sourceRun.id,
            manifestKey: sourceRun.s3ManifestKey,
            scopeType: dryRunJob.scopeType,
            dryRunConfirmed: true,
            targetIssueKey: cachedScope?.targetIssueKey,
            jqlFilter: cachedScope?.jqlFilter,
            targetProjectKey:
              parsed.data.targetProjectKey ?? cachedScope?.targetProjectKey ?? dryRunJob.targetProjectKey ?? undefined,
            fallbackAssigneeAccountId:
              parsed.data.fallbackAssigneeAccountId ?? cachedScope?.fallbackAssigneeAccountId,
            selectedFieldsByIssue: parsed.data.selectedFields,
            userMappings: parsed.data.userMappings,
            actorAccountId: auth.accountId
          });
        } catch (err) {
          // Only rollback in BullMQ mode where enqueue failure guarantees zero Jira writes ran.
          if (jobQueue.mode === 'bullmq') {
            await repository.updateRestoreJob(tenant.id, dryRunJob.id, {
              dryRunConfirmed: false,
              status: 'awaiting_confirmation'
            });
          }
          throw err;
        }

        dryRunScopes.delete(`${tenant.id}:${dryRunJob.id}`);

        return reply.code(jobQueue.mode === 'inline' ? 200 : 202).send({
          job: outcome.job ?? execJob,
          result: outcome.result,
          queueMode: jobQueue.mode
        });
      });

      // ── Alert Channels ───────────────────────────────────────────────────
      api.get('/alerts', async (req) => {
        const { tenant } = requireTenant(req);
        const channels = await repository.listAlertChannels(tenant.id);
        return { channels: channels.map(redactAlertChannel) };
      });

      api.post('/alerts', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const parsed = alertChannelCreateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid alert channel payload',
            issues: parsed.error.issues
          });
        }

        const existingChannels = await repository.listAlertChannels(tenant.id);
        if (existingChannels.length >= MAX_ALERT_CHANNELS_PER_TENANT) {
          return reply.code(429).send({
            error: 'quota_exceeded',
            message: `Maximum of ${MAX_ALERT_CHANNELS_PER_TENANT} alert channels per tenant reached`
          });
        }

        if (parsed.data.channelType !== 'email') {
          try {
            validateWebhookUrl(parsed.data.target, config.allowPrivateWebhookUrls);
          } catch (err) {
            return reply.code(400).send({
              error: 'ssrf_blocked',
              message: err instanceof Error ? err.message : 'Webhook destination rejected by SSRF policy'
            });
          }
        }

        const encrypted = encryptSecret(parsed.data.target, config.masterEncryptionKey);
        const channel = await repository.createAlertChannel(tenant.id, {
          channelType: parsed.data.channelType,
          targetEncrypted: encrypted,
          notifyOnSuccess: parsed.data.notifyOnSuccess,
          notifyOnFailure: parsed.data.notifyOnFailure,
          notifyOnAnomaly: parsed.data.notifyOnAnomaly
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'alert.created',
          resourceType: 'alert',
          resourceId: channel.id,
          details: { channelType: channel.channelType }
        });

        return reply.code(201).send({ channel: redactAlertChannel(channel) });
      });

      api.delete('/alerts/:id', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const { id } = req.params as { id: string };
        if (!safeIdSchema.safeParse(id).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid alert channel ID' });
        }
        const deleted = await repository.deleteAlertChannel(tenant.id, id);
        if (!deleted) {
          return reply.code(404).send({ error: 'not_found', message: 'Alert channel not found' });
        }
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'alert.deleted',
          resourceType: 'alert',
          resourceId: id
        });
        return { deleted: true };
      });

      api.post('/alerts/:id/test', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { id } = req.params as { id: string };
        if (!safeIdSchema.safeParse(id).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid alert channel ID' });
        }
        const channel = await repository.getAlertChannel(tenant.id, id);
        if (!channel) {
          return reply.code(404).send({ error: 'not_found', message: 'Alert channel not found' });
        }
        const delivery = await deps.alertDispatcher.dispatchToChannel(
          channel,
          channel.targetEncrypted,
          {
            tenantId: tenant.id,
            eventType: 'test',
            severity: 'info',
            title: 'VaultS3 Test Alert',
            message: `Test notification for Jira Cloud site ${tenant.siteUrl}.`,
            occurredAt: new Date().toISOString()
          }
        );
        return { delivery };
      });

      // ── SOC 2 / ISO 27001 Verification PDF ───────────────────────────────
      api.get('/compliance/soc2-pdf', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const [storage, schedule, runs, restores] = await Promise.all([
          repository.getStorageConnection(tenant.id),
          repository.getSchedule(tenant.id),
          repository.listBackupRuns(tenant.id, 200),
          repository.listRestoreJobs(tenant.id, 50)
        ]);

        const health90d = computeHealthPct(runs, 90);
        const dedupSavingsPct = computeDedupSavingsPct(runs);
        const lastCompleted = runs.find((r) => r.status === 'completed') ?? null;
        const lastRestore = restores.find((r) => r.mode === 'execute' && r.status === 'completed') ?? null;
        const generatedAt = new Date().toISOString();
        const certificateId = `VS3-${crypto
          .createHash('sha256')
          .update(`${tenant.cloudId}:${generatedAt}`)
          .digest('hex')
          .slice(0, 12)
          .toUpperCase()}`;

        const reportData: Soc2ReportData = {
          certificateId,
          generatedAt,
          cloudId: tenant.cloudId,
          siteUrl: tenant.siteUrl,
          planTier: tenant.planTier,
          storageProvider: storage?.provider ?? 'aws_s3',
          bucketName: storage?.bucketName ?? 'not-configured',
          region: storage?.region ?? null,
          encryptionVerified: storage?.encryptionVerified ?? false,
          versioningVerified: storage?.versioningVerified ?? false,
          leastPrivilegeNoDeleteConfirmed: storage?.noDeleteConfirmed ?? false,
          lastStorageVerifiedAt: storage?.lastVerifiedAt ?? null,
          scheduleEnabled: schedule?.enabled ?? true,
          cronExpression: schedule?.cronExpression ?? '0 2 * * *',
          timezone: schedule?.timezone ?? 'UTC',
          anomalyDropThresholdPct: schedule?.anomalyDropThresholdPct ?? 5,
          ninetyDayTotalRuns: health90d.total,
          ninetyDaySuccessfulRuns: health90d.completed,
          ninetyDaySuccessRatePct: health90d.ratePct,
          lastSuccessfulBackupAt: lastCompleted?.completedAt ?? null,
          lastRestoreTestAt: lastRestore?.completedAt ?? null,
          totalProtectedIssues: lastCompleted?.issuesCount ?? 0,
          dedupSavingsPct,
          recentManifests: runs
            .filter((r) => r.status === 'completed' && r.s3ManifestKey && r.manifestSha256)
            .slice(0, 10)
            .map((r) => ({
              runId: r.id,
              completedAt: r.completedAt ?? r.createdAt,
              issuesCount: r.issuesCount,
              manifestKey: r.s3ManifestKey!,
              manifestSha256: r.manifestSha256!
            }))
        };

        const pdfBuffer = await generateSoc2VerificationPdf(reportData);

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'compliance.soc2_pdf_exported',
          resourceType: 'compliance',
          resourceId: certificateId
        });

        const pdfFilename = sanitizeDownloadFilename(`vaults3-soc2-${tenant.cloudId}.pdf`, 'vaults3-soc2.pdf');
        reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', `attachment; filename="${pdfFilename}"`)
          .header('cache-control', 'no-store');
        return reply.send(pdfBuffer);
      });

      // ── Audit Logs ───────────────────────────────────────────────────────
      api.get('/audit-logs', async (req) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { limit?: string };
        const limit = clampLimit(query.limit, 100, 500);
        const logs = await repository.listAuditLogs(tenant.id, limit);
        return { logs };
      });
    },
    { prefix: '/api/v1' }
  );
}
