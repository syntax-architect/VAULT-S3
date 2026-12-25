import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type {
  ConfigDriftItem,
  DriftSeverity,
  SnapshotCompareReport,
  SnapshotIssueChange,
  SnapshotManifest
} from '@vaults3/shared';
import type { StorageAdapter } from '../storage/index.js';

const gunzipAsync = promisify(gunzip);

const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ISSUE_CHANGES = 250;
const MAX_CONFIG_DRIFT = 250;
const SAFE_PROJECT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

interface RawIssue {
  id?: string;
  key?: string;
  fields?: Record<string, unknown> & {
    project?: { key?: string };
    issuetype?: { name?: string };
    summary?: string;
    status?: { name?: string };
    priority?: { name?: string };
    assignee?: { accountId?: string; displayName?: string } | null;
    labels?: string[];
    description?: unknown;
    updated?: string;
  };
}

function getSnapDir(manifestKey: string): string {
  const idx = manifestKey.lastIndexOf('/');
  return idx >= 0 ? manifestKey.slice(0, idx + 1) : '';
}

function isSafeKey(key: string | undefined, allowedPrefix: string): key is string {
  if (!key || key.includes('..') || key.includes('\\') || /[\x00-\x1F\x7F]/.test(key) || key.startsWith('/')) {
    return false;
  }
  return allowedPrefix.length === 0 || key.startsWith(allowedPrefix);
}

async function readJsonSafe(storage: StorageAdapter, key: string | undefined, allowedPrefix: string): Promise<unknown> {
  if (!isSafeKey(key, allowedPrefix)) return null;
  try {
    const head = await storage.headObject(key);
    if (!head.exists) return null;
    const raw = await storage.getObject(key);
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
}

async function readIssuesMap(
  storage: StorageAdapter,
  manifest: SnapshotManifest,
  snapDir: string
): Promise<Map<string, { projectKey: string; issueType: string; summary: string; status: string; fingerprint: Record<string, string> }>> {
  const map = new Map<
    string,
    { projectKey: string; issueType: string; summary: string; status: string; fingerprint: Record<string, string> }
  >();

  const projects = (manifest.projects ?? []).filter((p) => SAFE_PROJECT_KEY_RE.test(p.projectKey));
  let cursor = 0;
  const workers = Array.from({ length: Math.min(6, Math.max(1, projects.length)) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= projects.length) return;
      const proj = projects[idx]!;
      const key = `${snapDir}projects/${proj.projectKey}/issues.jsonl.gz`;
      try {
        const head = await storage.headObject(key);
        if (!head.exists) continue;
        const gz = await storage.getObject(key);
        const decompressedBuf = (await gunzipAsync(gz, {
          maxOutputLength: MAX_DECOMPRESSED_BYTES
        })) as Buffer;
        const text = decompressedBuf.toString('utf8');
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let issue: RawIssue;
          try {
            issue = JSON.parse(trimmed) as RawIssue;
          } catch {
            continue;
          }
          const issueKey = String(issue.key ?? '');
          if (!issueKey) continue;
          const fields = issue.fields ?? {};
          const summary = String(fields.summary ?? '');
          const status = String(fields.status?.name ?? 'Unknown');
          const priority = String(fields.priority?.name ?? '');
          const assignee = String(fields.assignee?.accountId ?? fields.assignee?.displayName ?? '');
          const labels = Array.isArray(fields.labels) ? [...fields.labels].sort().join(',') : '';
          const description = fields.description ? JSON.stringify(fields.description) : '';
          map.set(issueKey, {
            projectKey: String(fields.project?.key ?? proj.projectKey),
            issueType: String(fields.issuetype?.name ?? 'Issue'),
            summary,
            status,
            fingerprint: {
              summary,
              status,
              priority,
              assignee,
              labels,
              description
            }
          });
        }
      } catch {
        // Skip unreadable project artifact safely
      }
    }
  });
  await Promise.all(workers);

  return map;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function extractItemId(item: Record<string, unknown>, fallbackIdx: number): string {
  if (typeof item.id === 'string' || typeof item.id === 'number') return String(item.id);
  if (typeof item.key === 'string') return item.key;
  if (typeof item.name === 'string') return item.name;
  return `idx-${fallbackIdx}`;
}

function extractItemName(item: Record<string, unknown>, id: string): string {
  if (typeof item.name === 'string' && item.name.trim()) return item.name.trim();
  if (typeof item.key === 'string' && item.key.trim()) return item.key.trim();
  if (typeof item.id === 'object' && item.id && typeof (item.id as { name?: unknown }).name === 'string') {
    return String((item.id as { name: string }).name);
  }
  return id;
}

function getSeverityForDrift(
  category: ConfigDriftItem['category'],
  changeType: ConfigDriftItem['changeType']
): DriftSeverity {
  if (
    category === 'permissionScheme' ||
    category === 'issueSecurityScheme'
  ) {
    return 'critical';
  }
  if (changeType === 'removed' && (category === 'project' || category === 'field' || category === 'workflow' || category === 'issueType')) {
    return 'critical';
  }
  if (category === 'workflow' || category === 'field' || category === 'screen' || category === 'screenScheme' || category === 'project' || category === 'issueType') {
    return 'warning';
  }
  return 'info';
}

function diffConfigList(
  category: ConfigDriftItem['category'],
  baseItems: unknown,
  targetItems: unknown
): ConfigDriftItem[] {
  const baseArr = Array.isArray(baseItems) ? (baseItems as Record<string, unknown>[]) : [];
  const targetArr = Array.isArray(targetItems) ? (targetItems as Record<string, unknown>[]) : [];

  const baseMap = new Map<string, Record<string, unknown>>();
  baseArr.forEach((item, idx) => {
    if (item && typeof item === 'object') {
      baseMap.set(extractItemId(item, idx), item);
    }
  });

  const targetMap = new Map<string, Record<string, unknown>>();
  targetArr.forEach((item, idx) => {
    if (item && typeof item === 'object') {
      targetMap.set(extractItemId(item, idx), item);
    }
  });

  const items: ConfigDriftItem[] = [];

  for (const [id, baseObj] of baseMap.entries()) {
    const name = extractItemName(baseObj, id);
    const targetObj = targetMap.get(id);
    if (!targetObj) {
      const severity = getSeverityForDrift(category, 'removed');
      items.push({
        category,
        id,
        name,
        changeType: 'removed',
        severity,
        summary: `${category} "${name}" existed in base snapshot and was removed.`
      });
      continue;
    }

    const baseSer = stableJson(baseObj);
    const targetSer = stableJson(targetObj);
    if (baseSer !== targetSer) {
      const allKeys = new Set([...Object.keys(baseObj), ...Object.keys(targetObj)]);
      const changedKeys: string[] = [];
      for (const k of allKeys) {
        if (stableJson(baseObj[k]) !== stableJson(targetObj[k])) {
          changedKeys.push(k);
        }
      }
      const severity = getSeverityForDrift(category, 'modified');
      items.push({
        category,
        id,
        name,
        changeType: 'modified',
        severity,
        summary: `${category} "${name}" changed (${changedKeys.slice(0, 4).join(', ')}${changedKeys.length > 4 ? ', ...' : ''}).`,
        changedKeys
      });
    }
  }

  for (const [id, targetObj] of targetMap.entries()) {
    if (baseMap.has(id)) continue;
    const name = extractItemName(targetObj, id);
    items.push({
      category,
      id,
      name,
      changeType: 'added',
      severity: category === 'permissionScheme' || category === 'issueSecurityScheme' ? 'warning' : 'info',
      summary: `${category} "${name}" was added after the base snapshot.`
    });
  }

  return items;
}

/**
 * Compares two Jira snapshots in-memory directly from customer BYO storage.
 * Zero customer data is persisted to VaultS3's database or disk.
 */
export class SnapshotCompareService {
  public async compare(
    storage: StorageAdapter,
    params: { baseManifestKey: string; targetManifestKey: string }
  ): Promise<SnapshotCompareReport> {
    const [baseRaw, targetRaw] = await Promise.all([
      storage.getObject(params.baseManifestKey),
      storage.getObject(params.targetManifestKey)
    ]);
    const baseManifest = JSON.parse(baseRaw.toString('utf8')) as SnapshotManifest;
    const targetManifest = JSON.parse(targetRaw.toString('utf8')) as SnapshotManifest;

    const baseDir = getSnapDir(params.baseManifestKey);
    const targetDir = getSnapDir(params.targetManifestKey);

    const [
      baseIssues,
      targetIssues,
      baseProjectsRaw,
      targetProjectsRaw,
      baseFields,
      targetFields,
      baseIssueTypes,
      targetIssueTypes,
      baseBoardsSprintsRaw,
      targetBoardsSprintsRaw,
      baseWorkflows,
      targetWorkflows,
      baseScreens,
      targetScreens,
      baseScreenSchemes,
      targetScreenSchemes,
      basePermSchemes,
      targetPermSchemes,
      baseNotifSchemes,
      targetNotifSchemes,
      baseFilters,
      targetFilters,
      baseDashboards,
      targetDashboards,
      baseSecSchemes,
      targetSecSchemes
    ] = await Promise.all([
      readIssuesMap(storage, baseManifest, baseDir),
      readIssuesMap(storage, targetManifest, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.projects, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.projects, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.fields, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.fields, baseDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.issuetypes, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.issuetypes, baseDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.boardsSprints, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.boardsSprints, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.workflows, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.workflows, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.screens, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.screens, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.screenSchemes, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.screenSchemes, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.permissionSchemes, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.permissionSchemes, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.notificationSchemes, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.notificationSchemes, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.filters, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.filters, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.dashboards, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.dashboards, targetDir),
      readJsonSafe(storage, baseManifest.metadataFiles?.issueSecuritySchemes, baseDir),
      readJsonSafe(storage, targetManifest.metadataFiles?.issueSecuritySchemes, targetDir)
    ]);

    const extractProjects = (raw: unknown) =>
      Array.isArray(raw) ? raw : (raw as { projects?: unknown[] } | null)?.projects ?? [];
    const extractField = (raw: unknown, key: 'boards' | 'sprints') =>
      ((raw as Record<string, unknown> | null)?.[key] as unknown[]) ?? [];

    // Issue-level diff
    const allIssueChanges: SnapshotIssueChange[] = [];
    let issuesAdded = 0;
    let issuesRemoved = 0;
    let issuesModified = 0;

    for (const [issueKey, baseIssue] of baseIssues.entries()) {
      const targetIssue = targetIssues.get(issueKey);
      if (!targetIssue) {
        issuesRemoved += 1;
        allIssueChanges.push({
          issueKey,
          projectKey: baseIssue.projectKey,
          issueType: baseIssue.issueType,
          changeType: 'removed',
          summary: baseIssue.summary,
          previousStatus: baseIssue.status,
          changedFields: ['issue_deleted']
        });
        continue;
      }

      const changedFields: string[] = [];
      for (const f of Object.keys(baseIssue.fingerprint)) {
        if (baseIssue.fingerprint[f] !== targetIssue.fingerprint[f]) {
          changedFields.push(f);
        }
      }
      if (changedFields.length > 0) {
        issuesModified += 1;
        allIssueChanges.push({
          issueKey,
          projectKey: targetIssue.projectKey,
          issueType: targetIssue.issueType,
          changeType: 'modified',
          summary: targetIssue.summary,
          previousSummary: baseIssue.summary !== targetIssue.summary ? baseIssue.summary : undefined,
          previousStatus: baseIssue.status,
          currentStatus: targetIssue.status,
          changedFields
        });
      }
    }

    for (const [issueKey, targetIssue] of targetIssues.entries()) {
      if (baseIssues.has(issueKey)) continue;
      issuesAdded += 1;
      allIssueChanges.push({
        issueKey,
        projectKey: targetIssue.projectKey,
        issueType: targetIssue.issueType,
        changeType: 'added',
        summary: targetIssue.summary,
        currentStatus: targetIssue.status,
        changedFields: ['issue_created']
      });
    }

    // Config-level drift across all 13 categories
    const allDrift: ConfigDriftItem[] = [
      ...diffConfigList('project', extractProjects(baseProjectsRaw), extractProjects(targetProjectsRaw)),
      ...diffConfigList('field', baseFields, targetFields),
      ...diffConfigList('issueType', baseIssueTypes, targetIssueTypes),
      ...diffConfigList('workflow', baseWorkflows, targetWorkflows),
      ...diffConfigList('screen', baseScreens, targetScreens),
      ...diffConfigList('screenScheme', baseScreenSchemes, targetScreenSchemes),
      ...diffConfigList('permissionScheme', basePermSchemes, targetPermSchemes),
      ...diffConfigList('notificationScheme', baseNotifSchemes, targetNotifSchemes),
      ...diffConfigList('filter', baseFilters, targetFilters),
      ...diffConfigList('dashboard', baseDashboards, targetDashboards),
      ...diffConfigList('issueSecurityScheme', baseSecSchemes, targetSecSchemes),
      ...diffConfigList('board', extractField(baseBoardsSprintsRaw, 'boards'), extractField(targetBoardsSprintsRaw, 'boards')),
      ...diffConfigList('sprint', extractField(baseBoardsSprintsRaw, 'sprints'), extractField(targetBoardsSprintsRaw, 'sprints'))
    ];

    const severityRank: Record<DriftSeverity, number> = { critical: 0, warning: 1, info: 2 };
    allDrift.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

    const configAdded = allDrift.filter((d) => d.changeType === 'added').length;
    const configRemoved = allDrift.filter((d) => d.changeType === 'removed').length;
    const configModified = allDrift.filter((d) => d.changeType === 'modified').length;
    const criticalDriftCount = allDrift.filter((d) => d.severity === 'critical').length;
    const warningDriftCount = allDrift.filter((d) => d.severity === 'warning').length;

    return {
      baseRunId: baseManifest.runId,
      targetRunId: targetManifest.runId,
      baseCompletedAt: baseManifest.completedAt,
      targetCompletedAt: targetManifest.completedAt,
      generatedAt: new Date().toISOString(),
      summary: {
        issuesAdded,
        issuesRemoved,
        issuesModified,
        configAdded,
        configRemoved,
        configModified,
        criticalDriftCount,
        warningDriftCount
      },
      issueChanges: allIssueChanges.slice(0, MAX_ISSUE_CHANGES),
      configDrift: allDrift.slice(0, MAX_CONFIG_DRIFT),
      truncated: allIssueChanges.length > MAX_ISSUE_CHANGES || allDrift.length > MAX_CONFIG_DRIFT
    };
  }
}
