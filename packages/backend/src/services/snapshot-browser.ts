import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { SnapshotManifest } from '@vaults3/shared';
import type { StorageAdapter } from '../storage/index.js';

const gunzipAsync = promisify(gunzip);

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
const BROWSER_IO_CONCURRENCY = 6;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class EphemeralTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  public get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }
}

async function runBounded<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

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

async function parseJsonlGzAsync(buffer: Buffer): Promise<RawSnapshotIssue[]> {
  const decompressedBuf = (await gunzipAsync(buffer, {
    maxOutputLength: MAX_DECOMPRESSED_BYTES
  })) as Buffer;
  const decompressed = decompressedBuf.toString('utf8');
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
 * In-memory Snapshot Browser with ephemeral TTL caching & parallel project reads.
 * Zero issue payloads are ever persisted to DB or disk.
 */
export class SnapshotBrowserService {
  private readonly manifestCache = new EphemeralTtlCache<SnapshotManifest>();
  private readonly projectHitsCache = new EphemeralTtlCache<SnapshotSearchIssueHit[]>();

  private cacheKey(storage: StorageAdapter, key: string): string {
    return `${storage.provider}:${storage.bucketName}:${key}`;
  }

  public async getManifest(storage: StorageAdapter, manifestKey: string): Promise<SnapshotManifest> {
    const ck = this.cacheKey(storage, manifestKey);
    const cached = this.manifestCache.get(ck);
    if (cached) return cached;
    const raw = await storage.getObject(manifestKey);
    const parsed = JSON.parse(raw.toString('utf8')) as SnapshotManifest;
    this.manifestCache.set(ck, parsed);
    return parsed;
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

    const validProjectKeys = projectKeys.filter((projKey) => SAFE_PROJECT_KEY_RE.test(projKey));
    const perProjectHits = await runBounded(validProjectKeys, BROWSER_IO_CONCURRENCY, async (projKey) => {
      const issuesKey = `${snapshotDir}projects/${projKey}/issues.jsonl.gz`;
      const ck = this.cacheKey(storage, issuesKey);
      const cached = this.projectHitsCache.get(ck);
      if (cached) return cached;

      const head = await storage.headObject(issuesKey);
      if (!head.exists) return [];
      const gzBuffer = await storage.getObject(issuesKey);
      const rawIssues = await parseJsonlGzAsync(gzBuffer);
      const hits = rawIssues.map((raw) => extractSummaryFields(raw, projKey));
      this.projectHitsCache.set(ck, hits);
      return hits;
    });

    let totalScanned = 0;
    let totalMatched = 0;
    const results: SnapshotSearchIssueHit[] = [];

    for (const hits of perProjectHits) {
      for (const hit of hits) {
        totalScanned += 1;

        if (queryLower.length > 0) {
          const matchesQuery =
            hit.key.toLowerCase().includes(queryLower) ||
            hit.summary.toLowerCase().includes(queryLower) ||
            hit.projectKey.toLowerCase().includes(queryLower) ||
            hit.status.toLowerCase().includes(queryLower) ||
            (hit.assigneeDisplayName?.toLowerCase().includes(queryLower) ?? false);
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
