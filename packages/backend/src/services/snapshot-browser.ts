import { gunzipSync } from 'node:zlib';
import type { SnapshotManifest } from '@vaults3/shared';
import type { StorageAdapter } from '../storage/index.js';

export interface SnapshotSearchOptions {
  manifestKey: string;
  query?: string;
  projectKey?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export interface SnapshotSearchIssueHit {
  id: string;
  key: string;
  projectKey: string;
  issueType: string;
  summary: string;
  status: string;
  priority?: string;
  assigneeDisplayName?: string;
  updated?: string;
  attachmentsCount: number;
}

export interface SnapshotSearchResponse {
  manifestKey: string;
  runId: string;
  createdAt: string;
  totalScanned: number;
  totalMatched: number;
  results: SnapshotSearchIssueHit[];
}

interface RawSnapshotIssue {
  id?: string;
  key?: string;
  fields?: {
    project?: { key?: string };
    issuetype?: { name?: string };
    summary?: string;
    status?: { name?: string };
    priority?: { name?: string };
    assignee?: { displayName?: string; accountId?: string } | null;
    updated?: string;
    created?: string;
    attachment?: unknown[];
  };
}

const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB gzip-bomb guard
const SAFE_PROJECT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function getSnapshotDirFromManifestKey(manifestKey: string): string {
  const idx = manifestKey.lastIndexOf('/');
  return idx >= 0 ? manifestKey.slice(0, idx + 1) : '';
}

function extractSummaryFields(raw: RawSnapshotIssue, fallbackProjectKey: string): SnapshotSearchIssueHit {
  const fields = raw.fields ?? {};
  const projectKey = fields.project?.key ?? fallbackProjectKey;
  return {
    id: String(raw.id ?? ''),
    key: String(raw.key ?? ''),
    projectKey,
    issueType: fields.issuetype?.name ?? 'Issue',
    summary: String(fields.summary ?? ''),
    status: fields.status?.name ?? 'Unknown',
    priority: fields.priority?.name,
    assigneeDisplayName: fields.assignee?.displayName,
    updated: fields.updated ?? fields.created,
    attachmentsCount: Array.isArray(fields.attachment) ? fields.attachment.length : 0
  };
}

function parseJsonlGz(buffer: Buffer): RawSnapshotIssue[] {
  const decompressed = gunzipSync(buffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString('utf8');
  const records: RawSnapshotIssue[] = [];
  for (const line of decompressed.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as RawSnapshotIssue);
    } catch {
      // Skip malformed line without logging customer content
    }
  }
  return records;
}

/**
 * In-memory Snapshot Browser.
 * Streams manifest.json, metadata/projects.json, and projects/<KEY>/issues.jsonl.gz
 * directly from customer BYO storage. Zero issue payloads are persisted to DB or disk.
 */
export class SnapshotBrowserService {
  public async getManifest(storage: StorageAdapter, manifestKey: string): Promise<SnapshotManifest> {
    const raw = await storage.getObject(manifestKey);
    return JSON.parse(raw.toString('utf8')) as SnapshotManifest;
  }

  public async listProjects(
    storage: StorageAdapter,
    manifestKey: string
  ): Promise<Array<{ key: string; name?: string }>> {
    const snapshotDir = getSnapshotDirFromManifestKey(manifestKey);
    const projectsKey = `${snapshotDir}metadata/projects.json`;
    const exists = await storage.headObject(projectsKey);
    if (exists.exists) {
      const raw = await storage.getObject(projectsKey);
      const parsed = JSON.parse(raw.toString('utf8')) as
        | Array<{ key: string; name?: string }>
        | { projects?: Array<{ key: string; name?: string }> };
      if (Array.isArray(parsed)) {
        return parsed;
      }
      if (parsed && Array.isArray(parsed.projects)) {
        return parsed.projects;
      }
    }
    const manifest = await this.getManifest(storage, manifestKey);
    return manifest.projects.map((p) => ({ key: p.projectKey, name: p.projectName }));
  }

  public async searchIssues(
    storage: StorageAdapter,
    opts: SnapshotSearchOptions
  ): Promise<SnapshotSearchResponse> {
    const manifest = await this.getManifest(storage, opts.manifestKey);
    const snapshotDir = getSnapshotDirFromManifestKey(opts.manifestKey);
    const queryLower = opts.query?.trim().toLowerCase() ?? '';
    const filterProject = opts.projectKey?.trim().toUpperCase() || undefined;
    const fromTime = opts.dateFrom ? Date.parse(opts.dateFrom) : Number.NaN;
    const toTime = opts.dateTo ? Date.parse(opts.dateTo) : Number.NaN;
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);

    const projectKeys = manifest.projects
      .map((p) => p.projectKey)
      .filter((key) => !filterProject || key.toUpperCase() === filterProject);

    let totalScanned = 0;
    let totalMatched = 0;
    const results: SnapshotSearchIssueHit[] = [];

    for (const projKey of projectKeys) {
      if (!SAFE_PROJECT_KEY_RE.test(projKey)) continue;
      const issuesKey = `${snapshotDir}projects/${projKey}/issues.jsonl.gz`;
      const head = await storage.headObject(issuesKey);
      if (!head.exists) continue;

      const gzBuffer = await storage.getObject(issuesKey);
      const issues = parseJsonlGz(gzBuffer);

      for (const rawIssue of issues) {
        totalScanned += 1;
        const hit = extractSummaryFields(rawIssue, projKey);

        if (queryLower.length > 0) {
          const matchesQuery =
            hit.key.toLowerCase().includes(queryLower) ||
            hit.summary.toLowerCase().includes(queryLower) ||
            hit.projectKey.toLowerCase().includes(queryLower) ||
            hit.status.toLowerCase().includes(queryLower);
          if (!matchesQuery) continue;
        }

        if (!Number.isNaN(fromTime) || !Number.isNaN(toTime)) {
          const updatedTime = hit.updated ? Date.parse(hit.updated) : Number.NaN;
          if (Number.isNaN(updatedTime)) continue;
          if (!Number.isNaN(fromTime) && updatedTime < fromTime) continue;
          if (!Number.isNaN(toTime) && updatedTime > toTime) continue;
        }

        totalMatched += 1;
        if (results.length < limit) {
          results.push(hit);
        }
      }
    }

    return {
      manifestKey: opts.manifestKey,
      runId: manifest.runId,
      createdAt: manifest.completedAt,
      totalScanned,
      totalMatched,
      results
    };
  }
}
