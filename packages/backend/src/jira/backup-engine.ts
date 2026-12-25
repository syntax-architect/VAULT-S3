import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

const gzipAsync = promisify(gzip);
import type { Readable } from 'node:stream';
import { sha256Hex } from '@vaults3/shared';
import {
  blobKey,
  generateRecoveryReadme,
  manifestKey as buildManifestKey,
  metadataKey,
  normalizePrefix,
  projectFileKey,
  readmeKey,
  snapshotDir as buildSnapshotDir,
} from '../storage/index.js';
import { JiraApiError } from './client.js';
import type {
  AttachmentIndexEntry,
  BackupCheckpoint,
  BackupEngineOptions,
  BackupEngineResult,
  BackupWarning,
  JiraAttachment,
  JiraBoard,
  JiraChangelogEntry,
  JiraComment,
  JiraIssue,
  JiraProject,
  JiraSprint,
  JiraWorklog,
  SnapshotBoardsSprints,
  SnapshotManifest,
} from './types.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const SCHEMA_VERSION = '1.1';
const COMMENT_INLINE_LIMIT = 20;
const CHANGELOG_INLINE_LIMIT = 20;
const WORKLOG_INLINE_LIMIT = 20;
const DEFAULT_ATTACHMENT_CONCURRENCY = 4;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Backup operation aborted');
    err.name = 'AbortError';
    throw err;
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      throwIfAborted(signal);
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) {
        return;
      }
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

export function buildProjectJql(projectKey: string, lastSuccessAt?: string | null): string {
  const safeKey = projectKey.replace(/["\\]/g, '');
  if (lastSuccessAt) {
    const parsedMs = Date.parse(lastSuccessAt);
    if (!Number.isNaN(parsedMs)) {
      const minus5mIso = new Date(parsedMs - FIVE_MINUTES_MS).toISOString();
      return `project = "${safeKey}" AND updated >= "${minus5mIso}" ORDER BY id ASC`;
    }
  }
  return `project = "${safeKey}" ORDER BY id ASC`;
}

async function toJsonlGzip(records: unknown[]): Promise<Buffer> {
  if (records.length === 0) {
    return gzipAsync(Buffer.alloc(0));
  }
  const lines = records.map((rec) => JSON.stringify(rec)).join('\n') + '\n';
  return gzipAsync(Buffer.from(lines, 'utf8'));
}

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024; // 100 MB safety cap per buffered attachment

async function readStreamWithSha256(stream: Readable): Promise<{ buffer: Buffer; sha256: string }> {
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_ATTACHMENT_BYTES) {
      stream.destroy(new Error(`Attachment exceeds maximum allowed size (${MAX_ATTACHMENT_BYTES} bytes)`));
      throw new Error(`Attachment exceeds maximum allowed size (${MAX_ATTACHMENT_BYTES} bytes)`);
    }
    hash.update(buf);
    chunks.push(buf);
  }
  return {
    buffer: Buffer.concat(chunks),
    sha256: hash.digest('hex'),
  };
}

export async function runBackup(opts: BackupEngineOptions): Promise<BackupEngineResult> {
  const {
    runId,
    cloudId,
    siteUrl,
    client,
    storage,
    triggerType = 'manual',
    projectKeys,
    includeAttachments = true,
    attachmentConcurrency = DEFAULT_ATTACHMENT_CONCURRENCY,
    lastSuccessAt = null,
    previousAttachmentIndex = {},
    checkpoint: suppliedCheckpoint = null,
    resumeCheckpoint = null,
    previousProjectEntries = [],
    signal,
    now = new Date(),
    onCheckpoint,
    onProgress,
    logger,
  } = opts;

  const activeCheckpoint = suppliedCheckpoint ?? resumeCheckpoint ?? null;
  const warnings: BackupWarning[] = [];

  throwIfAborted(signal);

  const prefix = normalizePrefix(storage.prefix);
  const startedAt = now.toISOString();
  const incrementalSince = lastSuccessAt && !Number.isNaN(Date.parse(lastSuccessAt))
    ? new Date(Date.parse(lastSuccessAt) - FIVE_MINUTES_MS).toISOString()
    : undefined;
  const snapDir = buildSnapshotDir(prefix, startedAt, runId);
  const metadataChecksums: Record<string, string> = {};
  let bytesUploaded = activeCheckpoint?.bytesUploaded ?? 0;

  async function writeArtifact(
    key: string,
    payload: Buffer | string,
    contentType: string,
    bucket?: Record<string, string>,
  ): Promise<{ sha256: string; bytesWritten: number }> {
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    const sha256 = sha256Hex(buf);
    const res = await storage.putObject(key, buf, contentType, buf.byteLength);
    bytesUploaded += res.bytesWritten;
    if (bucket) {
      bucket[key] = sha256;
    }
    return { sha256, bytesWritten: res.bytesWritten };
  }

  // Ensure human-readable recovery README.txt exists at bucket prefix root
  const rKey = readmeKey(prefix);
  const readmeHead = await storage.headObject(rKey);
  if (!readmeHead.exists) {
    const readmeBody = generateRecoveryReadme({
      cloudId,
      siteUrl,
      generatedAt: startedAt,
      prefix,
    });
    const res = await storage.putObject(rKey, readmeBody, 'text/plain; charset=utf-8', Buffer.byteLength(readmeBody, 'utf8'));
    bytesUploaded += res.bytesWritten;
  }

  // Phase 1: Metadata
  await onProgress?.({ phase: 'metadata' });
  const [allProjects, issueTypes, fields, priorities, statuses, resolutions, issueLinkTypes, boards] =
    await Promise.all([
      client.getProjects(),
      client.getIssueTypes(),
      client.getFields(),
      client.getPriorities(),
      client.getStatuses(),
      client.getResolutions(),
      client.getIssueLinkTypes(),
      client.getBoards(),
    ]);

  const sprints: JiraSprint[] = [];
  await runWithConcurrency(
    boards as JiraBoard[],
    4,
    async (board) => {
      const boardSprints = await client.getSprints(board.id);
      sprints.push(...boardSprints);
    },
    signal,
  );

  const targetProjects: JiraProject[] =
    projectKeys && projectKeys.length > 0
      ? allProjects.filter((p) => projectKeys.includes(p.key))
      : allProjects;

  const boardsSprints: SnapshotBoardsSprints = { boards, sprints };

  // Optional deep configuration backup (graceful: never fails or degrades core backup if permission restricted)
  const skippedConfigCategories: string[] = [];
  const fetchConfigSafe = async (
    code: string,
    fn?: () => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>[]> => {
    if (typeof fn !== 'function') return [];
    try {
      const items = await fn();
      return Array.isArray(items) ? items : [];
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const statusCode = err instanceof JiraApiError ? err.status : undefined;
      skippedConfigCategories.push(code);
      logger?.warn?.('Optional configuration snapshot skipped', {
        code,
        ...(statusCode !== undefined ? { statusCode } : {}),
      });
      return [];
    }
  };

  const [
    workflows,
    screens,
    screenSchemes,
    permissionSchemes,
    notificationSchemes,
    filters,
    dashboards,
    issueSecuritySchemes,
  ] = await Promise.all([
    fetchConfigSafe('config_workflows', typeof client.getWorkflows === 'function' ? () => client.getWorkflows() : undefined),
    fetchConfigSafe('config_screens', typeof client.getScreens === 'function' ? () => client.getScreens() : undefined),
    fetchConfigSafe('config_screen_schemes', typeof client.getScreenSchemes === 'function' ? () => client.getScreenSchemes() : undefined),
    fetchConfigSafe('config_permission_schemes', typeof client.getPermissionSchemes === 'function' ? () => client.getPermissionSchemes() : undefined),
    fetchConfigSafe('config_notification_schemes', typeof client.getNotificationSchemes === 'function' ? () => client.getNotificationSchemes() : undefined),
    fetchConfigSafe('config_filters', typeof client.getFilters === 'function' ? () => client.getFilters() : undefined),
    fetchConfigSafe('config_dashboards', typeof client.getDashboards === 'function' ? () => client.getDashboards() : undefined),
    fetchConfigSafe('config_issue_security_schemes', typeof client.getIssueSecuritySchemes === 'function' ? () => client.getIssueSecuritySchemes() : undefined),
  ]);

  const projectsMetaKey = metadataKey(snapDir, 'projects.json');
  const fieldsMetaKey = metadataKey(snapDir, 'fields.json');
  const issueTypesMetaKey = metadataKey(snapDir, 'issuetypes.json');
  const boardsSprintsMetaKey = metadataKey(snapDir, 'boards_sprints.json');
  const workflowsMetaKey = metadataKey(snapDir, 'workflows.json');
  const screensMetaKey = metadataKey(snapDir, 'screens.json');
  const screenSchemesMetaKey = metadataKey(snapDir, 'screen_schemes.json');
  const permissionSchemesMetaKey = metadataKey(snapDir, 'permission_schemes.json');
  const notificationSchemesMetaKey = metadataKey(snapDir, 'notification_schemes.json');
  const filtersMetaKey = metadataKey(snapDir, 'filters.json');
  const dashboardsMetaKey = metadataKey(snapDir, 'dashboards.json');
  const issueSecuritySchemesMetaKey = metadataKey(snapDir, 'issue_security_schemes.json');

  await Promise.all([
    writeArtifact(
      projectsMetaKey,
      JSON.stringify({ projects: targetProjects, priorities, statuses, resolutions, issueLinkTypes }, null, 2),
      'application/json',
      metadataChecksums,
    ),
    writeArtifact(fieldsMetaKey, JSON.stringify(fields, null, 2), 'application/json', metadataChecksums),
    writeArtifact(issueTypesMetaKey, JSON.stringify(issueTypes, null, 2), 'application/json', metadataChecksums),
    writeArtifact(boardsSprintsMetaKey, JSON.stringify(boardsSprints, null, 2), 'application/json', metadataChecksums),
    writeArtifact(workflowsMetaKey, JSON.stringify(workflows, null, 2), 'application/json', metadataChecksums),
    writeArtifact(screensMetaKey, JSON.stringify(screens, null, 2), 'application/json', metadataChecksums),
    writeArtifact(screenSchemesMetaKey, JSON.stringify(screenSchemes, null, 2), 'application/json', metadataChecksums),
    writeArtifact(permissionSchemesMetaKey, JSON.stringify(permissionSchemes, null, 2), 'application/json', metadataChecksums),
    writeArtifact(notificationSchemesMetaKey, JSON.stringify(notificationSchemes, null, 2), 'application/json', metadataChecksums),
    writeArtifact(filtersMetaKey, JSON.stringify(filters, null, 2), 'application/json', metadataChecksums),
    writeArtifact(dashboardsMetaKey, JSON.stringify(dashboards, null, 2), 'application/json', metadataChecksums),
    writeArtifact(issueSecuritySchemesMetaKey, JSON.stringify(issueSecuritySchemes, null, 2), 'application/json', metadataChecksums),
  ]);

  // Resume state initialization (true checkpoint skipping + count carry-forward)
  const completedProjects = new Set<string>(activeCheckpoint?.completedProjectKeys ?? []);
  const attachmentIdToSha256: Record<string, string> = {
    ...previousAttachmentIndex,
  };
  const perProjectCounts: Record<string, { issues: number; attachments: number }> = {};
  const projectManifestEntries: SnapshotManifest['projects'] = [...previousProjectEntries];
  for (const prev of previousProjectEntries) {
    completedProjects.add(prev.projectKey);
    perProjectCounts[prev.projectKey] = {
      issues: prev.issueCount,
      attachments: prev.attachmentCount,
    };
  }

  let totalProjectsCount = Math.max(
    completedProjects.size,
    activeCheckpoint?.projectsCount ?? 0,
    projectManifestEntries.length,
  );
  let totalIssuesCount = activeCheckpoint?.issuesCount ?? previousProjectEntries.reduce((s, p) => s + p.issueCount, 0);
  let attachmentsNewCount = activeCheckpoint?.attachmentsNewCount ?? 0;
  let attachmentsDedupedCount = activeCheckpoint?.attachmentsDedupedCount ?? 0;

  // Single-flight SHA-256 deduplication across concurrent attachment workers
  const knownUploadedShas = new Set<string>();
  const inFlightUploads = new Map<string, Promise<{ alreadyExisted: boolean; bytesWritten: number }>>();

  let currentCheckpoint: BackupCheckpoint = {
    runId,
    phase: 'projects',
    completedProjectKeys: Array.from(completedProjects),
    projectsCount: totalProjectsCount,
    issuesCount: totalIssuesCount,
    attachmentsNewCount,
    attachmentsDedupedCount,
    bytesUploaded,
    updatedAt: new Date().toISOString(),
  };

  // Phase 2 & 3: Per-project crawl, hydration, bounded parallel attachment dedup, JSONL.gz writes
  for (const project of targetProjects) {
    throwIfAborted(signal);
    if (completedProjects.has(project.key)) {
      logger?.info?.('Skipping already checkpointed project', { projectKey: project.key });
      continue;
    }

    currentCheckpoint = {
      ...currentCheckpoint,
      phase: 'projects',
      currentProjectKey: project.key,
      bytesUploaded,
      updatedAt: new Date().toISOString(),
    };

    const jql = buildProjectJql(project.key, lastSuccessAt);

    // Progress estimation via approximate-count
    await onProgress?.({ phase: 'counting', projectKey: project.key });
    const estimatedTotal = await client.approximateCount(jql);
    logger?.info?.('Project crawl started', {
      projectKey: project.key,
      incremental: Boolean(lastSuccessAt),
      estimatedTotal,
    });

    // Stage 1: ID Enumeration via POST /rest/api/3/search/jql
    throwIfAborted(signal);
    await onProgress?.({ phase: 'id_enum', projectKey: project.key, estimatedTotal, processedCount: 0 });
    const issueIds = await client.searchIssueIds(jql, { maxResults: 5000 });

    // Stage 2: Parallel Hydration via POST /rest/api/3/issue/bulkfetch (batches of 100)
    throwIfAborted(signal);
    await onProgress?.({ phase: 'hydrating', projectKey: project.key, estimatedTotal, processedCount: 0 });
    const issues: JiraIssue[] = await client.bulkFetchIssues(issueIds);

    const commentRecords: Array<{ issueId: string; issueKey: string } & JiraComment> = [];
    const worklogRecords: Array<{ issueId: string; issueKey: string } & JiraWorklog> = [];
    const changelogRecords: Array<{ issueId: string; issueKey: string } & JiraChangelogEntry> = [];
    const attachmentTasks: Array<{ issueKey: string; attachment: JiraAttachment }> = [];
    const attachmentsIndex: AttachmentIndexEntry[] = [];

    for (const issue of issues) {
      throwIfAborted(signal);

      // Paginate comments if inline summary reports > 20
      const inlineCommentContainer = issue.fields.comment;
      let comments: JiraComment[] = inlineCommentContainer?.comments ?? [];
      if (
        (inlineCommentContainer?.total ?? 0) > COMMENT_INLINE_LIMIT &&
        (!inlineCommentContainer?.comments || comments.length < (inlineCommentContainer?.total ?? 0))
      ) {
        try {
          comments = await client.getAllComments(issue.id);
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          const statusCode = err instanceof JiraApiError ? err.status : undefined;
          warnings.push({
            code: 'comment_pagination_failed',
            projectKey: project.key,
            resourceId: issue.id,
            ...(statusCode !== undefined ? { statusCode } : {}),
            message: statusCode ? `Comment pagination failed (HTTP ${statusCode})` : 'Comment pagination failed',
          });
        }
      }
      for (const comment of comments) {
        commentRecords.push({ issueId: issue.id, issueKey: issue.key, ...comment });
      }
      if (issue.fields.comment) {
        issue.fields.comment = { ...issue.fields.comment, comments, total: comments.length };
      }

      // Paginate changelogs if inline summary reports > 20
      const inlineChangelog = issue.changelog;
      let histories: JiraChangelogEntry[] = inlineChangelog?.histories ?? [];
      if (
        (inlineChangelog?.total ?? 0) > CHANGELOG_INLINE_LIMIT &&
        (!inlineChangelog?.histories || histories.length < (inlineChangelog?.total ?? 0))
      ) {
        try {
          histories = await client.getAllChangelogs(issue.id);
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          const statusCode = err instanceof JiraApiError ? err.status : undefined;
          warnings.push({
            code: 'changelog_pagination_failed',
            projectKey: project.key,
            resourceId: issue.id,
            ...(statusCode !== undefined ? { statusCode } : {}),
            message: statusCode ? `Changelog pagination failed (HTTP ${statusCode})` : 'Changelog pagination failed',
          });
        }
      }
      for (const entry of histories) {
        changelogRecords.push({ issueId: issue.id, issueKey: issue.key, ...entry });
      }
      if (issue.changelog) {
        issue.changelog = { ...issue.changelog, histories, total: histories.length };
      }

      // Paginate worklogs if inline summary reports > 20
      const inlineWorklog = issue.fields.worklog;
      let worklogs: JiraWorklog[] = inlineWorklog?.worklogs ?? [];
      if ((inlineWorklog?.total ?? 0) > WORKLOG_INLINE_LIMIT && worklogs.length < (inlineWorklog?.total ?? 0)) {
        try {
          worklogs = await client.getAllWorklogs(issue.id);
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          const statusCode = err instanceof JiraApiError ? err.status : undefined;
          warnings.push({
            code: 'worklog_pagination_failed',
            projectKey: project.key,
            resourceId: issue.id,
            ...(statusCode !== undefined ? { statusCode } : {}),
            message: statusCode ? `Worklog pagination failed (HTTP ${statusCode})` : 'Worklog pagination failed',
          });
        }
      }
      for (const wl of worklogs) {
        worklogRecords.push({ issueId: issue.id, issueKey: issue.key, ...wl });
      }
      if (issue.fields.worklog) {
        issue.fields.worklog = { ...issue.fields.worklog, worklogs, total: worklogs.length };
      }

      if (includeAttachments && Array.isArray(issue.fields.attachment) && issue.fields.attachment.length > 0) {
        for (const att of issue.fields.attachment) {
          attachmentTasks.push({ issueKey: issue.key, attachment: att });
        }
      }
    }

    // Phase 3: Parallel bounded attachment pool with single-flight SHA-256 deduplication
    if (attachmentTasks.length > 0) {
      await onProgress?.({
        phase: 'attachments',
        projectKey: project.key,
        estimatedTotal: attachmentTasks.length,
        processedCount: 0,
        attachmentsNewCount,
        attachmentsDedupedCount,
      });

      const results: Array<AttachmentIndexEntry | null> = new Array(attachmentTasks.length).fill(null);

      await runWithConcurrency(
        attachmentTasks,
        attachmentConcurrency,
        async (task, index) => {
          const { issueKey, attachment: att } = task;
          try {
            const knownSha = attachmentIdToSha256[att.id];
            if (knownSha) {
              const existingKey = blobKey(prefix, knownSha);
              if (knownUploadedShas.has(knownSha) || (await storage.headObject(existingKey)).exists) {
                knownUploadedShas.add(knownSha);
                attachmentsDedupedCount += 1;
                results[index] = {
                  attachmentId: att.id,
                  issueKey,
                  filename: att.filename,
                  mimeType: att.mimeType || 'application/octet-stream',
                  size: att.size,
                  sha256: knownSha,
                  blobKey: existingKey,
                  deduped: true,
                };
                return;
              }
            }

            const stream = await client.downloadAttachmentStream(att.content);
            const { buffer, sha256 } = await readStreamWithSha256(stream);
            const targetBlobKey = blobKey(prefix, sha256);

            let deduped = false;
            if (knownUploadedShas.has(sha256)) {
              deduped = true;
              attachmentsDedupedCount += 1;
            } else {
              const existingFlight = inFlightUploads.get(sha256);
              if (existingFlight) {
                // Single-flight: wait for the winning uploader, never upload duplicate bytes twice
                await existingFlight;
                deduped = true;
                attachmentsDedupedCount += 1;
              } else {
                const uploadPromise = (async () => {
                  const head = await storage.headObject(targetBlobKey);
                  if (head.exists) {
                    knownUploadedShas.add(sha256);
                    return { alreadyExisted: true, bytesWritten: 0 };
                  }
                  const putRes = await storage.putObject(
                    targetBlobKey,
                    buffer,
                    att.mimeType || 'application/octet-stream',
                    buffer.byteLength,
                  );
                  knownUploadedShas.add(sha256);
                  return { alreadyExisted: false, bytesWritten: putRes.bytesWritten };
                })();

                inFlightUploads.set(sha256, uploadPromise);
                try {
                  const outcome = await uploadPromise;
                  if (outcome.alreadyExisted) {
                    deduped = true;
                    attachmentsDedupedCount += 1;
                  } else {
                    bytesUploaded += outcome.bytesWritten;
                    attachmentsNewCount += 1;
                  }
                } finally {
                  inFlightUploads.delete(sha256);
                }
              }
            }

            attachmentIdToSha256[att.id] = sha256;
            results[index] = {
              attachmentId: att.id,
              issueKey,
              filename: att.filename,
              mimeType: att.mimeType || 'application/octet-stream',
              size: buffer.byteLength,
              sha256,
              blobKey: targetBlobKey,
              deduped,
            };
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
              throw err;
            }
            const statusCode = err instanceof JiraApiError ? err.status : undefined;
            warnings.push({
              code: 'attachment_failed',
              projectKey: project.key,
              resourceId: att.id,
              ...(statusCode !== undefined ? { statusCode } : {}),
              message: statusCode ? `Attachment download failed (HTTP ${statusCode})` : 'Attachment download failed',
            });
            logger?.warn?.('Attachment skipped due to partial failure', {
              projectKey: project.key,
              attachmentId: att.id,
              ...(statusCode !== undefined ? { statusCode } : {}),
            });
          }
        },
        signal,
      );

      for (const entry of results) {
        if (entry) {
          attachmentsIndex.push(entry);
        }
      }
    }

    // Write project gzipped JSONL artifacts
    throwIfAborted(signal);
    await onProgress?.({
      phase: 'writing',
      projectKey: project.key,
      estimatedTotal,
      processedCount: issues.length,
      attachmentsNewCount,
      attachmentsDedupedCount,
    });

    const issuesKey = projectFileKey(snapDir, project.key, 'issues.jsonl.gz');
    const commentsKey = projectFileKey(snapDir, project.key, 'comments.jsonl.gz');
    const worklogsKey = projectFileKey(snapDir, project.key, 'worklogs.jsonl.gz');
    const changelogsKey = projectFileKey(snapDir, project.key, 'changelogs.jsonl.gz');
    const attachmentsIdxKey = projectFileKey(snapDir, project.key, 'attachments_index.json');
    const projectChecksums: Record<string, string> = {};

    const [issuesGz, commentsGz, worklogsGz, changelogsGz] = await Promise.all([
      toJsonlGzip(issues),
      toJsonlGzip(commentRecords),
      toJsonlGzip(worklogRecords),
      toJsonlGzip(changelogRecords),
    ]);

    await Promise.all([
      writeArtifact(issuesKey, issuesGz, 'application/gzip', projectChecksums),
      writeArtifact(commentsKey, commentsGz, 'application/gzip', projectChecksums),
      writeArtifact(worklogsKey, worklogsGz, 'application/gzip', projectChecksums),
      writeArtifact(changelogsKey, changelogsGz, 'application/gzip', projectChecksums),
      writeArtifact(
        attachmentsIdxKey,
        JSON.stringify(attachmentsIndex, null, 2),
        'application/json',
        projectChecksums,
      ),
    ]);

    totalIssuesCount += issues.length;
    perProjectCounts[project.key] = {
      issues: issues.length,
      attachments: attachmentsIndex.length,
    };

    projectManifestEntries.push({
      projectKey: project.key,
      projectName: project.name,
      projectId: project.id,
      issueCount: issues.length,
      commentCount: commentRecords.length,
      worklogCount: worklogRecords.length,
      changelogCount: changelogRecords.length,
      attachmentCount: attachmentsIndex.length,
      files: {
        issues: issuesKey,
        comments: commentsKey,
        worklogs: worklogsKey,
        changelogs: changelogsKey,
        attachmentsIndex: attachmentsIdxKey,
      },
      checksums: projectChecksums,
    });

    completedProjects.add(project.key);
    totalProjectsCount = Math.max(completedProjects.size, projectManifestEntries.length);
    currentCheckpoint = {
      runId,
      phase: 'projects',
      completedProjectKeys: Array.from(completedProjects),
      projectsCount: totalProjectsCount,
      issuesCount: totalIssuesCount,
      attachmentsNewCount,
      attachmentsDedupedCount,
      bytesUploaded,
      updatedAt: new Date().toISOString(),
    };
    await onCheckpoint?.(currentCheckpoint);

    logger?.info?.('Project backup completed', {
      projectKey: project.key,
      issuesCount: issues.length,
      attachmentsCount: attachmentsIndex.length,
    });
  }

  throwIfAborted(signal);
  const completedAt = new Date().toISOString();
  const status: 'completed' | 'partial' = warnings.length > 0 ? 'partial' : 'completed';
  const manifest: SnapshotManifest = {
    schemaVersion: SCHEMA_VERSION,
    runId,
    cloudId,
    siteUrl,
    triggerType,
    ...(incrementalSince ? { incrementalSince } : {}),
    startedAt,
    completedAt,
    prefix,
    snapshotDir: snapDir,
    projectsCount: totalProjectsCount,
    issuesCount: totalIssuesCount,
    attachmentsNewCount,
    attachmentsDedupedCount,
    bytesUploaded,
    metadataFiles: {
      projects: projectsMetaKey,
      fields: fieldsMetaKey,
      issuetypes: issueTypesMetaKey,
      boardsSprints: boardsSprintsMetaKey,
      workflows: workflowsMetaKey,
      screens: screensMetaKey,
      screenSchemes: screenSchemesMetaKey,
      permissionSchemes: permissionSchemesMetaKey,
      notificationSchemes: notificationSchemesMetaKey,
      filters: filtersMetaKey,
      dashboards: dashboardsMetaKey,
      issueSecuritySchemes: issueSecuritySchemesMetaKey,
    },
    metadataChecksums,
    configCounts: {
      workflows: workflows.length,
      screens: screens.length,
      screenSchemes: screenSchemes.length,
      permissionSchemes: permissionSchemes.length,
      notificationSchemes: notificationSchemes.length,
      filters: filters.length,
      dashboards: dashboards.length,
      issueSecuritySchemes: issueSecuritySchemes.length,
      fields: fields.length,
      issueTypes: issueTypes.length,
      boards: boards.length,
      sprints: sprints.length,
    },
    projects: projectManifestEntries,
  };

  const manifestJson = JSON.stringify(manifest, null, 2);
  const manifestKey = buildManifestKey(snapDir);
  const manifestSha256 = sha256Hex(manifestJson);
  const manifestPut = await storage.putObject(
    manifestKey,
    manifestJson,
    'application/json',
    Buffer.byteLength(manifestJson, 'utf8'),
  );
  bytesUploaded += manifestPut.bytesWritten;

  currentCheckpoint = {
    ...currentCheckpoint,
    phase: 'completed',
    bytesUploaded,
    updatedAt: completedAt,
  };

  await onProgress?.({
    phase: 'completed',
    processedCount: totalIssuesCount,
    attachmentsNewCount,
    attachmentsDedupedCount,
  });

  return {
    status,
    warnings,
    warningsCount: warnings.length,
    manifest,
    manifestKey,
    manifestSha256,
    snapshotDir: snapDir,
    projectsCount: totalProjectsCount,
    issuesCount: totalIssuesCount,
    attachmentsNewCount,
    attachmentsDedupedCount,
    bytesUploaded,
    checkpoint: currentCheckpoint,
    attachmentIdToSha256,
    perProjectCounts,
  };
}
