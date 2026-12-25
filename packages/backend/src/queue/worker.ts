import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type {
  AlertEvent,
  BackupRun,
  BackupTriggerType,
  DryRunDiffReport,
  RestoreExecutionResult,
  RestoreScopeType,
  SnapshotManifest,
  StorageConnection
} from '@vaults3/shared';
import type { TenantRepository, RestoreJobRecord } from '../db/repository.js';
import { createStorageAdapter, type StorageAdapter } from '../storage/index.js';
import {
  JiraV3Client,
  runBackup,
  generateDryRunDiff,
  executeRestore
} from '../jira/index.js';
import {
  evaluateAnomalyGuard,
  type SnapshotMetricsInput
} from '../services/anomaly-guard.js';
import { AlertDispatcher, type AlertDispatchResult } from '../services/alerts.js';

export const QUEUE_NAMES = {
  BACKUP_RUN: 'vaults3-backup-run',
  RESTORE_JOB: 'vaults3-restore-job',
  ALERT_DISPATCH: 'vaults3-alert-dispatch'
} as const;

export interface BackupJobPayload {
  tenantId: string;
  cloudId: string;
  siteUrl: string;
  runId: string;
  triggerType: BackupTriggerType;
  projectKeys?: string[];
  includeAttachments?: boolean;
  fullBackup?: boolean;
  actorAccountId: string;
}

export interface RestoreJobPayload {
  tenantId: string;
  cloudId: string;
  siteUrl: string;
  restoreJobId: string;
  sourceDryRunJobId: string;
  sourceRunId: string;
  manifestKey: string;
  scopeType: RestoreScopeType;
  dryRunConfirmed: true;
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
  fallbackAssigneeAccountId?: string;
  selectedFieldsByIssue?: Record<string, string[]>;
  userMappings?: Record<string, string>;
  actorAccountId: string;
}

export interface AlertJobPayload {
  tenantId: string;
  event: AlertEvent;
}

export interface JobRunnerDeps {
  repository: TenantRepository;
  masterEncryptionKey: string;
  alertDispatcher: AlertDispatcher;
  resolveStorageAdapter?: (connection: StorageConnection) => StorageAdapter;
  resolveJiraClient?: (tenant: { tenantId: string; cloudId: string; siteUrl: string }) => JiraV3Client;
  redisUrl?: string | null;
}

export interface VaultS3JobQueue {
  readonly mode: 'bullmq' | 'inline';
  enqueueBackup(payload: BackupJobPayload): Promise<BackupRun | null>;
  enqueueRestore(payload: RestoreJobPayload): Promise<{
    job: RestoreJobRecord | null;
    result: RestoreExecutionResult | null;
  }>;
  enqueueAlert(payload: AlertJobPayload): Promise<AlertDispatchResult[]>;
  close(): Promise<void>;
}

function defaultResolveJiraClient(tenant: { cloudId: string; siteUrl: string }): JiraV3Client {
  return new JiraV3Client({
    baseUrl: tenant.siteUrl,
    getAuthHeader: () => {
      throw new Error(
        `No Jira appSystemToken/OAuth provider configured for cloudId ${tenant.cloudId}`
      );
    }
  });
}

async function loadPreviousMetrics(
  storage: StorageAdapter,
  previousRun: BackupRun | null
): Promise<SnapshotMetricsInput | null> {
  if (!previousRun) return null;
  const fallback: SnapshotMetricsInput = {
    issuesCount: previousRun.issuesCount,
    attachmentsCount: previousRun.attachmentsNewCount + previousRun.attachmentsDedupedCount
  };
  if (!previousRun.s3ManifestKey) {
    return fallback;
  }
  try {
    const raw = await storage.getObject(previousRun.s3ManifestKey);
    const manifest = JSON.parse(raw.toString('utf8')) as SnapshotManifest;
    return {
      issuesCount: manifest.issuesCount,
      attachmentsCount: manifest.attachmentsNewCount + manifest.attachmentsDedupedCount,
      projects: manifest.projects.map((p) => ({
        projectKey: p.projectKey,
        issuesCount: p.issueCount,
        attachmentsCount: p.attachmentCount
      }))
    };
  } catch {
    return fallback;
  }
}

export async function processAlertDispatchJob(
  deps: JobRunnerDeps,
  payload: AlertJobPayload
): Promise<AlertDispatchResult[]> {
  const channels = await deps.repository.listAlertChannels(payload.tenantId);
  if (channels.length === 0) {
    return [];
  }
  const entries = channels.map((channel) => ({
    channel,
    encryptedTarget: channel.targetEncrypted
  }));
  return deps.alertDispatcher.dispatchEvent(entries, payload.event);
}

export async function processBackupRunJob(
  deps: JobRunnerDeps,
  payload: BackupJobPayload
): Promise<BackupRun | null> {
  const { repository } = deps;
  const storageConn = await repository.getStorageConnection(payload.tenantId);
  if (!storageConn) {
    await repository.updateBackupRun(payload.tenantId, payload.runId, {
      status: 'failed',
      errorSummary: 'No storage connection configured for tenant',
      completedAt: new Date().toISOString()
    });
    return repository.getBackupRun(payload.tenantId, payload.runId);
  }

  const startedAt = new Date().toISOString();
  await repository.updateBackupRun(payload.tenantId, payload.runId, {
    status: 'running',
    startedAt
  });

  const storage = deps.resolveStorageAdapter
    ? deps.resolveStorageAdapter(storageConn)
    : createStorageAdapter(storageConn, { masterEncryptionKey: deps.masterEncryptionKey });

  const jiraClient = (deps.resolveJiraClient ?? defaultResolveJiraClient)({
    tenantId: payload.tenantId,
    cloudId: payload.cloudId,
    siteUrl: payload.siteUrl
  });

  const schedule = await repository.getSchedule(payload.tenantId);
  const previousRun = await repository.getLastCompletedBackupRun(payload.tenantId, payload.runId);

  try {
    const lastSuccessAt =
      !payload.fullBackup && previousRun?.completedAt ? previousRun.completedAt : null;

    const result = await runBackup({
      runId: payload.runId,
      cloudId: payload.cloudId,
      siteUrl: payload.siteUrl,
      client: jiraClient,
      storage,
      projectKeys:
        payload.projectKeys && payload.projectKeys.length > 0
          ? payload.projectKeys
          : schedule && schedule.projectFilter.length > 0
            ? schedule.projectFilter
            : undefined,
      includeAttachments: payload.includeAttachments ?? schedule?.includeAttachments ?? true,
      lastSuccessAt,
      onCheckpoint: async (checkpoint) => {
        await repository.updateBackupRun(payload.tenantId, payload.runId, {
          checkpointJson: checkpoint,
          projectsCount: checkpoint.projectsCount,
          issuesCount: checkpoint.issuesCount,
          attachmentsNewCount: checkpoint.attachmentsNewCount,
          attachmentsDedupedCount: checkpoint.attachmentsDedupedCount,
          bytesUploaded: checkpoint.bytesUploaded
        });
      }
    });

    const isIncrementalRun = lastSuccessAt !== null;
    const previousMetrics = isIncrementalRun
      ? null
      : await loadPreviousMetrics(storage, previousRun);
    const currentMetrics: SnapshotMetricsInput = {
      issuesCount: result.issuesCount,
      attachmentsCount: result.attachmentsNewCount + result.attachmentsDedupedCount,
      projects: Object.entries(result.perProjectCounts).map(([projectKey, counts]) => ({
        projectKey,
        issuesCount: counts.issues,
        attachmentsCount: counts.attachments
      }))
    };

    const thresholdPct = schedule?.anomalyDropThresholdPct ?? 5;
    // Incremental runs only contain issues updated since lastSuccessAt - 5m,
    // so drop comparison against a full snapshot baseline only applies to full runs.
    const anomaly = isIncrementalRun
      ? {
          triggered: false,
          severity: 'none' as const,
          message: 'Anomaly drop comparison skipped for incremental snapshot (delta-only counts).',
          thresholdPct,
          drops: []
        }
      : evaluateAnomalyGuard(previousMetrics, currentMetrics, thresholdPct);

    const completedAt = new Date().toISOString();
    const finalStatus = result.status === 'partial' ? 'partial' : 'completed';
    const updatedRun = await repository.updateBackupRun(payload.tenantId, payload.runId, {
      status: finalStatus,
      s3ManifestKey: result.manifestKey,
      manifestSha256: result.manifestSha256,
      projectsCount: result.projectsCount,
      issuesCount: result.issuesCount,
      attachmentsNewCount: result.attachmentsNewCount,
      attachmentsDedupedCount: result.attachmentsDedupedCount,
      bytesUploaded: result.bytesUploaded,
      anomalyTriggered: anomaly.triggered,
      errorSummary:
        finalStatus === 'partial'
          ? `${result.warningsCount} item warning(s) occurred during snapshot.`
          : null,
      checkpointJson: result.checkpoint,
      completedAt
    });

    await repository.appendAuditLog(payload.tenantId, {
      actorAccountId: payload.actorAccountId,
      action: finalStatus === 'partial' ? 'backup.completed_partial' : 'backup.completed',
      resourceType: 'backup',
      resourceId: payload.runId,
      details: {
        issuesCount: result.issuesCount,
        projectsCount: result.projectsCount,
        warningsCount: result.warningsCount,
        anomalyTriggered: anomaly.triggered
      }
    });

    if (anomaly.triggered) {
      await processAlertDispatchJob(deps, {
        tenantId: payload.tenantId,
        event: {
          tenantId: payload.tenantId,
          eventType: 'anomaly_detected',
          severity: 'high',
          title: 'Mass-Deletion Anomaly Detected',
          message: anomaly.message,
          runId: payload.runId,
          metadata: {
            thresholdPct: anomaly.thresholdPct,
            dropsCount: anomaly.drops.length
          },
          occurredAt: completedAt
        }
      });
    } else if (finalStatus === 'partial') {
      await processAlertDispatchJob(deps, {
        tenantId: payload.tenantId,
        event: {
          tenantId: payload.tenantId,
          eventType: 'backup_partial',
          severity: 'warning',
          title: 'Backup Completed with Warnings',
          message: `Snapshot ${payload.runId.slice(0, 8)} completed partially with ${result.warningsCount} warning(s) (${result.issuesCount} issues).`,
          runId: payload.runId,
          metadata: {
            issuesCount: result.issuesCount,
            projectsCount: result.projectsCount,
            warningsCount: result.warningsCount
          },
          occurredAt: completedAt
        }
      });
    } else {
      await processAlertDispatchJob(deps, {
        tenantId: payload.tenantId,
        event: {
          tenantId: payload.tenantId,
          eventType: 'backup_success',
          severity: 'info',
          title: 'Backup Completed Successfully',
          message: `Snapshot ${payload.runId.slice(0, 8)} completed (${result.issuesCount} issues across ${result.projectsCount} projects).`,
          runId: payload.runId,
          metadata: {
            issuesCount: result.issuesCount,
            projectsCount: result.projectsCount,
            attachmentsNewCount: result.attachmentsNewCount,
            attachmentsDedupedCount: result.attachmentsDedupedCount
          },
          occurredAt: completedAt
        }
      });
    }

    return updatedRun;
  } catch (err) {
    const safeMessage = (err instanceof Error ? err.message : 'Backup job failed').slice(0, 300);
    const failedAt = new Date().toISOString();
    const updatedRun = await repository.updateBackupRun(payload.tenantId, payload.runId, {
      status: 'failed',
      errorSummary: safeMessage,
      completedAt: failedAt
    });

    await repository.appendAuditLog(payload.tenantId, {
      actorAccountId: payload.actorAccountId,
      action: 'backup.failed',
      resourceType: 'backup',
      resourceId: payload.runId,
      details: {
        error: safeMessage
      }
    });

    await processAlertDispatchJob(deps, {
      tenantId: payload.tenantId,
      event: {
        tenantId: payload.tenantId,
        eventType: 'backup_failure',
        severity: 'high',
        title: 'Backup Run Failed',
        message: `Backup ${payload.runId.slice(0, 8)} failed: ${safeMessage}`,
        runId: payload.runId,
        occurredAt: failedAt
      }
    });

    return updatedRun;
  }
}

export async function processRestoreExecuteJob(
  deps: JobRunnerDeps,
  payload: RestoreJobPayload
): Promise<{ job: RestoreJobRecord | null; result: RestoreExecutionResult }> {
  if (payload.dryRunConfirmed !== true) {
    throw new Error('Restore execution strictly requires dryRunConfirmed: true');
  }

  const { repository } = deps;
  const storageConn = await repository.getStorageConnection(payload.tenantId);
  if (!storageConn) {
    throw new Error('No storage connection configured for tenant');
  }

  await repository.updateRestoreJob(payload.tenantId, payload.restoreJobId, {
    status: 'running'
  });

  const storage = deps.resolveStorageAdapter
    ? deps.resolveStorageAdapter(storageConn)
    : createStorageAdapter(storageConn, { masterEncryptionKey: deps.masterEncryptionKey });

  const jiraClient = (deps.resolveJiraClient ?? defaultResolveJiraClient)({
    tenantId: payload.tenantId,
    cloudId: payload.cloudId,
    siteUrl: payload.siteUrl
  });

  try {
    const result = await executeRestore({
      client: jiraClient,
      storage,
      manifestKey: payload.manifestKey,
      scopeType: payload.scopeType,
      dryRunConfirmed: true,
      targetIssueKey: payload.targetIssueKey,
      jqlFilter: payload.jqlFilter,
      targetProjectKey: payload.targetProjectKey,
      fallbackAssigneeAccountId: payload.fallbackAssigneeAccountId,
      selectedFieldsByIssue: payload.selectedFieldsByIssue,
      userMappings: payload.userMappings
    });

    const job = await repository.updateRestoreJob(payload.tenantId, payload.restoreJobId, {
      status: result.status,
      itemsRestored: result.itemsRestored,
      itemsFailed: result.itemsFailed,
      completedAt: result.completedAt
    });

    await repository.updateRestoreJob(payload.tenantId, payload.sourceDryRunJobId, {
      dryRunConfirmed: true,
      status: 'completed'
    });

    await repository.appendAuditLog(payload.tenantId, {
      actorAccountId: payload.actorAccountId,
      action: 'restore.executed',
      resourceType: 'restore',
      resourceId: payload.restoreJobId,
      details: {
        sourceRunId: payload.sourceRunId,
        sourceDryRunJobId: payload.sourceDryRunJobId,
        scopeType: payload.scopeType,
        itemsRestored: result.itemsRestored,
        itemsFailed: result.itemsFailed,
        status: result.status
      }
    });

    return { job, result };
  } catch (err) {
    const completedAt = new Date().toISOString();
    const safeMessage = (err instanceof Error ? err.message : 'Restore failed').slice(0, 300);
    await repository.updateRestoreJob(payload.tenantId, payload.restoreJobId, {
      status: 'failed',
      itemsFailed: 1,
      completedAt
    });

    await repository.appendAuditLog(payload.tenantId, {
      actorAccountId: payload.actorAccountId,
      action: 'restore.failed',
      resourceType: 'restore',
      resourceId: payload.restoreJobId,
      details: { error: safeMessage }
    });

    throw err;
  }
}

export async function runRestoreDryRun(
  deps: JobRunnerDeps,
  params: {
    tenantId: string;
    cloudId: string;
    siteUrl: string;
    sourceRunId: string;
    manifestKey: string;
    scopeType: RestoreScopeType;
    targetIssueKey?: string;
    jqlFilter?: string;
    targetProjectKey?: string;
    fallbackAssigneeAccountId?: string;
  }
): Promise<DryRunDiffReport> {
  const storageConn = await deps.repository.getStorageConnection(params.tenantId);
  if (!storageConn) {
    throw new Error('No storage connection configured for tenant');
  }
  const storage = deps.resolveStorageAdapter
    ? deps.resolveStorageAdapter(storageConn)
    : createStorageAdapter(storageConn, { masterEncryptionKey: deps.masterEncryptionKey });

  const jiraClient = (deps.resolveJiraClient ?? defaultResolveJiraClient)({
    tenantId: params.tenantId,
    cloudId: params.cloudId,
    siteUrl: params.siteUrl
  });

  return generateDryRunDiff({
    client: jiraClient,
    storage,
    manifestKey: params.manifestKey,
    scopeType: params.scopeType,
    targetIssueKey: params.targetIssueKey,
    jqlFilter: params.jqlFilter,
    targetProjectKey: params.targetProjectKey,
    fallbackAssigneeAccountId: params.fallbackAssigneeAccountId
  });
}

/**
 * In-process job runner used automatically when REDIS_URL is absent (tests / zero-Redis dev).
 */
export class InlineJobRunner implements VaultS3JobQueue {
  public readonly mode = 'inline' as const;

  constructor(private readonly deps: JobRunnerDeps) {}

  public async enqueueBackup(payload: BackupJobPayload): Promise<BackupRun | null> {
    return processBackupRunJob(this.deps, payload);
  }

  public async enqueueRestore(payload: RestoreJobPayload): Promise<{
    job: RestoreJobRecord | null;
    result: RestoreExecutionResult | null;
  }> {
    return processRestoreExecuteJob(this.deps, payload);
  }

  public async enqueueAlert(payload: AlertJobPayload): Promise<AlertDispatchResult[]> {
    return processAlertDispatchJob(this.deps, payload);
  }

  public async close(): Promise<void> {
    // No external connections to release
  }
}

/**
 * Production BullMQ + Redis queue & worker coordinator.
 */
export class BullMqJobCoordinator implements VaultS3JobQueue {
  public readonly mode = 'bullmq' as const;

  private readonly connection: Redis;
  private readonly backupQueue: Queue<BackupJobPayload>;
  private readonly restoreQueue: Queue<RestoreJobPayload>;
  private readonly alertQueue: Queue<AlertJobPayload>;
  private readonly workers: Worker[] = [];

  constructor(deps: JobRunnerDeps, redisUrl: string) {
    this.connection = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false
    });

    this.backupQueue = new Queue<BackupJobPayload>(QUEUE_NAMES.BACKUP_RUN, {
      connection: this.connection
    });
    this.restoreQueue = new Queue<RestoreJobPayload>(QUEUE_NAMES.RESTORE_JOB, {
      connection: this.connection
    });
    this.alertQueue = new Queue<AlertJobPayload>(QUEUE_NAMES.ALERT_DISPATCH, {
      connection: this.connection
    });

    this.workers.push(
      new Worker<BackupJobPayload>(
        QUEUE_NAMES.BACKUP_RUN,
        async (job: Job<BackupJobPayload>) => processBackupRunJob(deps, job.data),
        { connection: this.connection, concurrency: 2 }
      ),
      new Worker<RestoreJobPayload>(
        QUEUE_NAMES.RESTORE_JOB,
        async (job: Job<RestoreJobPayload>) => processRestoreExecuteJob(deps, job.data),
        { connection: this.connection, concurrency: 2 }
      ),
      new Worker<AlertJobPayload>(
        QUEUE_NAMES.ALERT_DISPATCH,
        async (job: Job<AlertJobPayload>) => processAlertDispatchJob(deps, job.data),
        { connection: this.connection, concurrency: 4 }
      )
    );
  }

  public async enqueueBackup(payload: BackupJobPayload): Promise<BackupRun | null> {
    await this.backupQueue.add('backup', payload, {
      jobId: payload.runId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 200
    });
    return null;
  }

  public async enqueueRestore(payload: RestoreJobPayload): Promise<{
    job: RestoreJobRecord | null;
    result: RestoreExecutionResult | null;
  }> {
    await this.restoreQueue.add('restore', payload, {
      jobId: payload.restoreJobId,
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 200
    });
    return { job: null, result: null };
  }

  public async enqueueAlert(payload: AlertJobPayload): Promise<AlertDispatchResult[]> {
    await this.alertQueue.add('alert', payload, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 200
    });
    return [];
  }

  public async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([
      this.backupQueue.close(),
      this.restoreQueue.close(),
      this.alertQueue.close()
    ]);
    await this.connection.quit();
  }
}

export function createJobQueue(deps: JobRunnerDeps): VaultS3JobQueue {
  if (deps.redisUrl && deps.redisUrl.trim().length > 0) {
    return new BullMqJobCoordinator(deps, deps.redisUrl.trim());
  }
  return new InlineJobRunner(deps);
}
