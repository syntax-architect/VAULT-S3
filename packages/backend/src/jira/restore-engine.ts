import { gunzipSync } from 'node:zlib';
import { metadataKey, projectFileKey } from '../storage/index.js';
import type { StorageAdapter } from '../storage/index.js';
import { JiraApiError, prependBannerToBody } from './client.js';
import type {
  AttachmentIndexEntry,
  BackupWarning,
  DryRunDiffReport,
  DryRunIssueDiff,
  FieldDiffEntry,
  JiraChangelogEntry,
  JiraComment,
  JiraField,
  JiraIssue,
  JiraIssueType,
  JiraSprint,
  JiraWorklog,
  RestoreDryRunOptions,
  RestoreExecuteOptions,
  RestoreExecutionResult,
  RestoreExecutionResultWithStats,
  RestorePassCounts,
  SnapshotBoardsSprints,
  SnapshotManifest,
} from './types.js';

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Restore operation aborted');
    err.name = 'AbortError';
    throw err;
  }
}

interface LoadedProjectData {
  issues: JiraIssue[];
  commentsByIssueKey: Map<string, JiraComment[]>;
  worklogsByIssueKey: Map<string, JiraWorklog[]>;
  changelogsByIssueKey: Map<string, JiraChangelogEntry[]>;
  attachmentsByIssueKey: Map<string, AttachmentIndexEntry[]>;
}

interface LoadedSnapshot {
  manifest: SnapshotManifest;
  fields: JiraField[];
  issueTypes: JiraIssueType[];
  sprintsById: Map<number, JiraSprint>;
  issues: JiraIssue[];
  commentsByIssueKey: Map<string, JiraComment[]>;
  worklogsByIssueKey: Map<string, JiraWorklog[]>;
  changelogsByIssueKey: Map<string, JiraChangelogEntry[]>;
  attachmentsByIssueKey: Map<string, AttachmentIndexEntry[]>;
}

const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB gzip-bomb guard

function parseJsonlGz<T>(buf: Buffer): T[] {
  if (buf.byteLength === 0) {
    return [];
  }
  const text = gunzipSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString('utf8').trim();
  if (!text) {
    return [];
  }
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

async function readJsonSafe<T>(storage: StorageAdapter, key: string, fallback: T): Promise<T> {
  const head = await storage.headObject(key);
  if (!head.exists) {
    return fallback;
  }
  const buf = await storage.getObject(key);
  return JSON.parse(buf.toString('utf8')) as T;
}

async function readJsonlGzSafe<T>(storage: StorageAdapter, key: string): Promise<T[]> {
  const head = await storage.headObject(key);
  if (!head.exists) {
    return [];
  }
  const buf = await storage.getObject(key);
  return parseJsonlGz<T>(buf);
}

function formatValueForDiff(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item : formatValueForDiff(item)))
      .sort()
      .join(', ');
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj['type'] === 'doc' && Array.isArray(obj['content'])) {
      return extractAdfText(obj).trim();
    }
    if (typeof obj['name'] === 'string') {
      return obj['name'];
    }
    if (typeof obj['displayName'] === 'string') {
      return obj['displayName'];
    }
    if (typeof obj['accountId'] === 'string') {
      return obj['accountId'];
    }
    if (typeof obj['key'] === 'string') {
      return obj['key'];
    }
    return JSON.stringify(obj);
  }
  return String(value);
}

function extractAdfText(node: unknown): string {
  if (!node || typeof node !== 'object') {
    return '';
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj['text'] === 'string') {
    return obj['text'];
  }
  if (Array.isArray(obj['content'])) {
    return obj['content'].map((child) => extractAdfText(child)).join(' ');
  }
  return '';
}

function fieldSignature(field: JiraField): string {
  const name = (field.name ?? '').trim().toLowerCase();
  const type = (field.schema?.custom ?? field.schema?.type ?? 'unknown').trim().toLowerCase();
  return `${name}::${type}`;
}

function buildCustomFieldMapping(
  snapshotFields: JiraField[],
  liveFields: JiraField[],
): {
  snapshotToLiveId: Map<string, string>;
  snapshotFieldById: Map<string, JiraField>;
  missingCustomFieldIds: Set<string>;
} {
  const liveBySig = new Map<string, JiraField>();
  const liveById = new Map<string, JiraField>();
  for (const lf of liveFields) {
    liveById.set(lf.id, lf);
    if (lf.custom) {
      liveBySig.set(fieldSignature(lf), lf);
    }
  }

  const snapshotToLiveId = new Map<string, string>();
  const snapshotFieldById = new Map<string, JiraField>();
  const missingCustomFieldIds = new Set<string>();

  for (const sf of snapshotFields) {
    snapshotFieldById.set(sf.id, sf);
    if (!sf.custom) {
      snapshotToLiveId.set(sf.id, sf.id);
      continue;
    }
    const sigMatch = liveBySig.get(fieldSignature(sf));
    if (sigMatch) {
      snapshotToLiveId.set(sf.id, sigMatch.id);
    } else if (liveById.has(sf.id) && fieldSignature(liveById.get(sf.id)!) === fieldSignature(sf)) {
      snapshotToLiveId.set(sf.id, sf.id);
    } else {
      missingCustomFieldIds.add(sf.id);
    }
  }

  return { snapshotToLiveId, snapshotFieldById, missingCustomFieldIds };
}

function matchesSimpleJql(issue: JiraIssue, jql: string): boolean {
  const trimmed = jql.trim();
  if (!trimmed) {
    return true;
  }
  // Support OR groups of AND clauses cleanly for offline snapshot scoping
  const orGroups = trimmed.split(/\s+OR\s+/i);
  return orGroups.some((group) => {
    const clauses = group.split(/\s+AND\s+/i);
    return clauses.every((clause) => {
      const c = clause.trim();
      if (!c) return true;

      const inMatch = c.match(/^(\w+)\s+IN\s*\(([^)]+)\)$/i);
      if (inMatch) {
        const field = inMatch[1]!.toLowerCase();
        const values = inMatch[2]!
          .split(',')
          .map((v) => v.trim().replace(/^["']|["']$/g, '').toLowerCase());
        return matchesFieldValues(issue, field, values);
      }

      const eqMatch = c.match(/^(\w+)\s*=\s*["']?([^"']+)["']?$/i);
      if (eqMatch) {
        const field = eqMatch[1]!.toLowerCase();
        const val = eqMatch[2]!.trim().toLowerCase();
        return matchesFieldValues(issue, field, [val]);
      }

      return true;
    });
  });
}

function matchesFieldValues(issue: JiraIssue, field: string, values: string[]): boolean {
  switch (field) {
    case 'project':
      return values.includes((issue.fields.project?.key ?? issue.key.split('-')[0] ?? '').toLowerCase());
    case 'key':
    case 'issuekey':
      return values.includes(issue.key.toLowerCase());
    case 'issuetype':
    case 'type':
      return values.includes((issue.fields.issuetype?.name ?? '').toLowerCase());
    case 'status':
      return values.includes((issue.fields.status?.name ?? '').toLowerCase());
    case 'priority':
      return values.includes((issue.fields.priority?.name ?? '').toLowerCase());
    case 'labels':
    case 'label':
      return (issue.fields.labels ?? []).some((l) => values.includes(l.toLowerCase()));
    default:
      return true;
  }
}

async function loadProjectData(
  storage: StorageAdapter,
  snapDir: string,
  projectKey: string,
): Promise<LoadedProjectData> {
  const issues = await readJsonlGzSafe<JiraIssue>(storage, projectFileKey(snapDir, projectKey, 'issues.jsonl.gz'));
  const comments = await readJsonlGzSafe<{ issueKey: string } & JiraComment>(
    storage,
    projectFileKey(snapDir, projectKey, 'comments.jsonl.gz'),
  );
  const worklogs = await readJsonlGzSafe<{ issueKey: string } & JiraWorklog>(
    storage,
    projectFileKey(snapDir, projectKey, 'worklogs.jsonl.gz'),
  );
  const changelogs = await readJsonlGzSafe<{ issueKey: string } & JiraChangelogEntry>(
    storage,
    projectFileKey(snapDir, projectKey, 'changelogs.jsonl.gz'),
  );
  const attachments = await readJsonSafe<AttachmentIndexEntry[]>(
    storage,
    projectFileKey(snapDir, projectKey, 'attachments_index.json'),
    [],
  );

  const commentsByIssueKey = new Map<string, JiraComment[]>();
  for (const c of comments) {
    const arr = commentsByIssueKey.get(c.issueKey) ?? [];
    arr.push(c);
    commentsByIssueKey.set(c.issueKey, arr);
  }
  const worklogsByIssueKey = new Map<string, JiraWorklog[]>();
  for (const w of worklogs) {
    const arr = worklogsByIssueKey.get(w.issueKey) ?? [];
    arr.push(w);
    worklogsByIssueKey.set(w.issueKey, arr);
  }
  const changelogsByIssueKey = new Map<string, JiraChangelogEntry[]>();
  for (const ch of changelogs) {
    const arr = changelogsByIssueKey.get(ch.issueKey) ?? [];
    arr.push(ch);
    changelogsByIssueKey.set(ch.issueKey, arr);
  }
  const attachmentsByIssueKey = new Map<string, AttachmentIndexEntry[]>();
  for (const att of attachments) {
    const arr = attachmentsByIssueKey.get(att.issueKey) ?? [];
    arr.push(att);
    attachmentsByIssueKey.set(att.issueKey, arr);
  }

  return {
    issues,
    commentsByIssueKey,
    worklogsByIssueKey,
    changelogsByIssueKey,
    attachmentsByIssueKey,
  };
}

async function loadScopedSnapshot(opts: {
  storage: StorageAdapter;
  manifestKey: string;
  scopeType: 'single_issue' | 'jql_batch' | 'project';
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
}): Promise<LoadedSnapshot> {
  const manifestBuf = await opts.storage.getObject(opts.manifestKey);
  const manifest = JSON.parse(manifestBuf.toString('utf8')) as SnapshotManifest;
  const snapDir = manifest.snapshotDir;

  const [fields, issueTypes, boardsSprints] = await Promise.all([
    readJsonSafe<JiraField[]>(opts.storage, metadataKey(snapDir, 'fields.json'), []),
    readJsonSafe<JiraIssueType[]>(opts.storage, metadataKey(snapDir, 'issuetypes.json'), []),
    readJsonSafe<SnapshotBoardsSprints>(opts.storage, metadataKey(snapDir, 'boards_sprints.json'), {
      boards: [],
      sprints: [],
    }),
  ]);

  const sprintsById = new Map<number, JiraSprint>();
  for (const s of boardsSprints.sprints ?? []) {
    sprintsById.set(s.id, s);
  }

  let projectKeysToLoad = manifest.projects.map((p) => p.projectKey);
  if (opts.scopeType === 'single_issue' && opts.targetIssueKey) {
    const inferred = opts.targetIssueKey.split('-')[0];
    if (inferred && projectKeysToLoad.includes(inferred)) {
      projectKeysToLoad = [inferred];
    }
  } else if (opts.scopeType === 'project' && opts.targetProjectKey) {
    if (projectKeysToLoad.includes(opts.targetProjectKey)) {
      projectKeysToLoad = [opts.targetProjectKey];
    }
  }

  const allIssues: JiraIssue[] = [];
  const commentsByIssueKey = new Map<string, JiraComment[]>();
  const worklogsByIssueKey = new Map<string, JiraWorklog[]>();
  const changelogsByIssueKey = new Map<string, JiraChangelogEntry[]>();
  const attachmentsByIssueKey = new Map<string, AttachmentIndexEntry[]>();

  for (const pk of projectKeysToLoad) {
    const data = await loadProjectData(opts.storage, snapDir, pk);
    allIssues.push(...data.issues);
    for (const [k, v] of data.commentsByIssueKey) commentsByIssueKey.set(k, v);
    for (const [k, v] of data.worklogsByIssueKey) worklogsByIssueKey.set(k, v);
    for (const [k, v] of data.changelogsByIssueKey) changelogsByIssueKey.set(k, v);
    for (const [k, v] of data.attachmentsByIssueKey) attachmentsByIssueKey.set(k, v);
  }

  let scopedIssues: JiraIssue[];
  if (opts.scopeType === 'single_issue') {
    scopedIssues = allIssues.filter((i) => i.key === opts.targetIssueKey);
  } else if (opts.scopeType === 'jql_batch' && opts.jqlFilter) {
    scopedIssues = allIssues.filter((i) => matchesSimpleJql(i, opts.jqlFilter!));
  } else if (opts.scopeType === 'project' && opts.targetProjectKey) {
    scopedIssues = allIssues.filter(
      (i) => (i.fields.project?.key ?? i.key.split('-')[0]) === opts.targetProjectKey,
    );
  } else {
    scopedIssues = allIssues;
  }

  // Fallback to inline comments/worklogs if sidecar maps didn't have entries
  for (const issue of scopedIssues) {
    if (!commentsByIssueKey.has(issue.key) && issue.fields.comment?.comments) {
      commentsByIssueKey.set(issue.key, issue.fields.comment.comments);
    }
    if (!worklogsByIssueKey.has(issue.key) && issue.fields.worklog?.worklogs) {
      worklogsByIssueKey.set(issue.key, issue.fields.worklog.worklogs);
    }
  }

  return {
    manifest,
    fields,
    issueTypes,
    sprintsById,
    issues: scopedIssues,
    commentsByIssueKey,
    worklogsByIssueKey,
    changelogsByIssueKey,
    attachmentsByIssueKey,
  };
}

function getIssueSprint(issue: JiraIssue, sprintsById: Map<number, JiraSprint>): JiraSprint | null {
  if (issue.fields.sprint && typeof issue.fields.sprint.id === 'number') {
    return sprintsById.get(issue.fields.sprint.id) ?? issue.fields.sprint;
  }
  for (const [key, value] of Object.entries(issue.fields)) {
    if (!key.startsWith('customfield_')) continue;
    if (Array.isArray(value) && value.length > 0) {
      const last = value[value.length - 1] as Record<string, unknown> | undefined;
      if (last && typeof last['id'] === 'number' && typeof last['state'] === 'string') {
        const sprintId = last['id'] as number;
        return sprintsById.get(sprintId) ?? (last as unknown as JiraSprint);
      }
    }
  }
  return null;
}

function isSubtaskIssue(issue: JiraIssue): boolean {
  if (issue.fields.issuetype?.subtask === true) {
    return true;
  }
  const typeName = (issue.fields.issuetype?.name ?? '').toLowerCase();
  return typeName === 'subtask' || typeName === 'sub-task';
}

function isEpicOrTopLevelParent(issue: JiraIssue, parentKeysOfStandardIssues: Set<string>): boolean {
  const typeName = (issue.fields.issuetype?.name ?? '').toLowerCase();
  if (typeName === 'epic' || (issue.fields.issuetype?.hierarchyLevel ?? 0) >= 1) {
    return true;
  }
  return parentKeysOfStandardIssues.has(issue.key);
}

function buildFieldDiffs(
  snapshotIssue: JiraIssue,
  liveIssue: JiraIssue | null,
  snapshotToLiveId: Map<string, string>,
  snapshotFieldById: Map<string, JiraField>,
): FieldDiffEntry[] {
  const standardChecks: Array<{ field: string; label: string; extract: (i: JiraIssue) => unknown }> = [
    { field: 'summary', label: 'Summary', extract: (i) => i.fields.summary },
    { field: 'description', label: 'Description', extract: (i) => i.fields.description },
    { field: 'status', label: 'Status', extract: (i) => i.fields.status?.name },
    { field: 'priority', label: 'Priority', extract: (i) => i.fields.priority?.name },
    { field: 'assignee', label: 'Assignee', extract: (i) => i.fields.assignee?.displayName ?? i.fields.assignee?.accountId },
    { field: 'labels', label: 'Labels', extract: (i) => i.fields.labels ?? [] },
    { field: 'parent', label: 'Parent', extract: (i) => i.fields.parent?.key },
  ];

  const diffs: FieldDiffEntry[] = [];
  for (const check of standardChecks) {
    const snapStr = formatValueForDiff(check.extract(snapshotIssue));
    const liveStr = liveIssue ? formatValueForDiff(check.extract(liveIssue)) : '';
    const changed = liveIssue ? snapStr !== liveStr : snapStr !== '';
    diffs.push({
      field: check.field,
      label: check.label,
      snapshotValue: snapStr || null,
      liveValue: liveIssue ? (liveStr || null) : null,
      changed,
    });
  }

  for (const [k, snapVal] of Object.entries(snapshotIssue.fields)) {
    if (!k.startsWith('customfield_') || snapVal === undefined || snapVal === null) {
      continue;
    }
    const liveFieldId = snapshotToLiveId.get(k);
    if (!liveFieldId) {
      continue;
    }
    const meta = snapshotFieldById.get(k);
    const snapStr = formatValueForDiff(snapVal);
    const liveStr = liveIssue ? formatValueForDiff(liveIssue.fields[liveFieldId]) : '';
    const changed = liveIssue ? snapStr !== liveStr : snapStr !== '';
    if (changed) {
      diffs.push({
        field: k,
        label: meta?.name ?? k,
        snapshotValue: snapStr || null,
        liveValue: liveIssue ? (liveStr || null) : null,
        changed: true,
      });
    }
  }

  return diffs;
}

export async function generateDryRunDiff(opts: RestoreDryRunOptions): Promise<DryRunDiffReport> {
  const { client, storage, manifestKey, scopeType, fallbackAssigneeAccountId } = opts;

  const snapshot = await loadScopedSnapshot({
    storage,
    manifestKey,
    scopeType,
    targetIssueKey: opts.targetIssueKey,
    jqlFilter: opts.jqlFilter,
    targetProjectKey: opts.targetProjectKey,
  });

  const [liveFields, liveIssueTypes] = await Promise.all([
    client.getFields(),
    client.getIssueTypes(),
  ]);

  const { snapshotToLiveId, snapshotFieldById, missingCustomFieldIds } = buildCustomFieldMapping(
    snapshot.fields,
    liveFields,
  );
  const liveIssueTypeNames = new Set(liveIssueTypes.map((t) => t.name.toLowerCase()));
  const userCache = new Map<string, { accountId: string; active: boolean; displayName: string } | null>();

  async function checkUserActive(accountId: string) {
    if (userCache.has(accountId)) {
      return userCache.get(accountId)!;
    }
    const user = await client.getUser(accountId);
    userCache.set(accountId, user);
    return user;
  }

  const issueDiffs: DryRunIssueDiff[] = [];
  const missingCustomFieldsSet = new Set<string>();
  const deletedIssueTypesSet = new Set<string>();
  const seenDeactivated = new Set<string>();
  const seenLinkSignatures = new Set<string>();
  const globalWarnings: string[] = [];
  const activeSprintsToAssign = new Set<number>();

  let createCount = 0;
  let updateCount = 0;
  let skipCount = 0;
  let totalAttachmentsCount = 0;
  let totalCommentsCount = 0;
  let totalWorklogsCount = 0;
  let estimatedApiWrites = 0;

  for (const issue of snapshot.issues) {
    const liveIssue = await client.getIssue(issue.key);
    const issueWarnings: string[] = [];
    const issueMissingCustomFields: string[] = [];
    let deactivatedAssignee: DryRunIssueDiff['deactivatedAssignee'];
    let deletedIssueType = false;

    // Check missing custom fields used by this issue
    for (const [k, v] of Object.entries(issue.fields)) {
      if (k.startsWith('customfield_') && v !== undefined && v !== null && missingCustomFieldIds.has(k)) {
        const label = snapshotFieldById.get(k)?.name ?? k;
        const formatted = `${label} (${k})`;
        missingCustomFieldsSet.add(formatted);
        issueMissingCustomFields.push(formatted);
        issueWarnings.push(`Missing custom field in live Jira: ${label}`);
      }
    }

    // Check deleted issue type
    const issueTypeName = issue.fields.issuetype?.name;
    if (issueTypeName && !liveIssueTypeNames.has(issueTypeName.toLowerCase())) {
      deletedIssueTypesSet.add(issueTypeName);
      deletedIssueType = true;
      issueWarnings.push(`Issue type "${issueTypeName}" no longer exists in live Jira`);
    }

    // Check deactivated assignee
    const assignee = issue.fields.assignee;
    if (assignee?.accountId) {
      const liveUser = await checkUserActive(assignee.accountId);
      if (!liveUser || !liveUser.active) {
        deactivatedAssignee = {
          accountId: assignee.accountId,
          displayName: assignee.displayName || assignee.accountId,
        };
        seenDeactivated.add(assignee.accountId);
        issueWarnings.push(
          fallbackAssigneeAccountId
            ? `Assignee "${assignee.displayName || assignee.accountId}" is inactive; fallback proposed: ${fallbackAssigneeAccountId}`
            : `Assignee "${assignee.displayName || assignee.accountId}" is inactive; needs fallback mapping`,
        );
      }
    }

    const fieldDiffs = buildFieldDiffs(issue, liveIssue, snapshotToLiveId, snapshotFieldById);
    const hasChanges = fieldDiffs.some((d) => d.changed);
    const action: 'create' | 'update' | 'skip' = !liveIssue
      ? 'create'
      : hasChanges
        ? 'update'
        : 'skip';

    const commentsCount = snapshot.commentsByIssueKey.get(issue.key)?.length ?? 0;
    const worklogsCount = snapshot.worklogsByIssueKey.get(issue.key)?.length ?? 0;
    const attachmentsCount = snapshot.attachmentsByIssueKey.get(issue.key)?.length ?? 0;

    if (action === 'create') {
      createCount += 1;
      totalCommentsCount += commentsCount;
      totalWorklogsCount += worklogsCount;
      totalAttachmentsCount += attachmentsCount;
      let uniqueLinksCount = 0;
      for (const link of issue.fields.issuelinks ?? []) {
        const origInward = link.inwardIssue?.key ?? issue.key;
        const origOutward = link.outwardIssue?.key ?? issue.key;
        const sig = `${link.type.name}|${origInward}|${origOutward}`;
        if (!seenLinkSignatures.has(sig)) {
          seenLinkSignatures.add(sig);
          uniqueLinksCount += 1;
        }
      }
      const remoteLinksCount = issue.remoteLinks?.length ?? 0;
      estimatedApiWrites += 1 + uniqueLinksCount + remoteLinksCount + commentsCount + worklogsCount + attachmentsCount;

      const sprint = getIssueSprint(issue, snapshot.sprintsById);
      if (sprint) {
        if (sprint.state === 'active' || sprint.state === 'future') {
          activeSprintsToAssign.add(sprint.id);
        } else {
          issueWarnings.push(`Historical sprint "${sprint.name}" is closed and will not be re-assigned`);
        }
      }
    } else if (action === 'update') {
      updateCount += 1;
      estimatedApiWrites += 1;
    } else {
      skipCount += 1;
    }

    issueDiffs.push({
      issueKey: issue.key,
      issueType: issueTypeName ?? 'Unknown',
      action,
      fields: fieldDiffs,
      missingCustomFields: issueMissingCustomFields,
      ...(deactivatedAssignee ? { deactivatedAssignee } : {}),
      ...(deletedIssueType ? { deletedIssueType } : {}),
      attachmentsToRestore: action === 'create' ? attachmentsCount : 0,
      commentsToRestore: action === 'create' ? commentsCount : 0,
      worklogsToRestore: action === 'create' ? worklogsCount : 0,
      warnings: issueWarnings,
    });
  }

  estimatedApiWrites += activeSprintsToAssign.size;

  if (missingCustomFieldsSet.size > 0) {
    globalWarnings.push(`Missing custom fields detected: ${Array.from(missingCustomFieldsSet).join(', ')}`);
  }
  if (deletedIssueTypesSet.size > 0) {
    globalWarnings.push(`Deleted issue types detected: ${Array.from(deletedIssueTypesSet).join(', ')}`);
  }
  if (seenDeactivated.size > 0) {
    globalWarnings.push(`${seenDeactivated.size} deactivated assignee(s) require fallback user mapping`);
  }

  return {
    sourceRunId: opts.sourceRunId ?? snapshot.manifest.runId,
    scopeType,
    ...(opts.targetProjectKey ? { targetProjectKey: opts.targetProjectKey } : {}),
    generatedAt: new Date().toISOString(),
    summary: {
      totalIssues: snapshot.issues.length,
      toCreate: createCount,
      toUpdate: updateCount,
      toSkip: skipCount,
      missingCustomFieldsCount: missingCustomFieldsSet.size,
      unmappedUsersCount: seenDeactivated.size,
      deletedIssueTypesCount: deletedIssueTypesSet.size,
      attachmentsCount: totalAttachmentsCount,
      commentsCount: totalCommentsCount,
      worklogsCount: totalWorklogsCount,
      estimatedApiWrites,
    },
    issues: issueDiffs,
    warnings: globalWarnings,
  };
}

function buildUpdateFieldsPayload(
  issue: JiraIssue,
  selectedFields: string[],
  snapshotToLiveId: Map<string, string>,
  resolvedAssigneeId: string | undefined,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const fieldName of selectedFields) {
    switch (fieldName) {
      case 'summary':
        if (issue.fields.summary !== undefined) fields['summary'] = issue.fields.summary;
        break;
      case 'description':
        if (issue.fields.description !== undefined) fields['description'] = issue.fields.description;
        break;
      case 'priority':
        if (issue.fields.priority?.name) fields['priority'] = { name: issue.fields.priority.name };
        break;
      case 'labels':
        if (Array.isArray(issue.fields.labels)) fields['labels'] = issue.fields.labels;
        break;
      case 'assignee':
        fields['assignee'] = resolvedAssigneeId ? { accountId: resolvedAssigneeId } : null;
        break;
      default:
        if (fieldName.startsWith('customfield_')) {
          const liveId = snapshotToLiveId.get(fieldName);
          if (liveId && issue.fields[fieldName] !== undefined) {
            fields[liveId] = issue.fields[fieldName];
          }
        }
        break;
    }
  }
  return fields;
}

function buildCreateFieldsPayload(
  issue: JiraIssue,
  targetProjectKey: string,
  snapshotToLiveId: Map<string, string>,
  resolvedAssigneeId: string | undefined,
  remappedParentKey: string | undefined,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    project: { key: targetProjectKey },
    summary: issue.fields.summary ?? `(Restored) ${issue.key}`,
  };
  if (issue.fields.issuetype?.name) {
    fields['issuetype'] = { name: issue.fields.issuetype.name };
  }
  if (issue.fields.description !== undefined) {
    fields['description'] = issue.fields.description;
  }
  if (issue.fields.priority?.name) {
    fields['priority'] = { name: issue.fields.priority.name };
  }
  if (Array.isArray(issue.fields.labels)) {
    fields['labels'] = issue.fields.labels;
  }
  if (resolvedAssigneeId) {
    fields['assignee'] = { accountId: resolvedAssigneeId };
  }
  if (remappedParentKey) {
    fields['parent'] = { key: remappedParentKey };
  }
  for (const [k, v] of Object.entries(issue.fields)) {
    if (!k.startsWith('customfield_') || v === undefined || v === null) {
      continue;
    }
    const liveId = snapshotToLiveId.get(k);
    if (liveId) {
      fields[liveId] = v;
    }
  }
  return fields;
}

export async function executeRestore(opts: RestoreExecuteOptions): Promise<RestoreExecutionResultWithStats> {
  // Hard enforcement of Dry-Run First rule
  if (opts.dryRunConfirmed !== true) {
    throw new Error(
      'Restore aborted: dryRunConfirmed must be true. Run generateDryRunDiff and obtain explicit confirmation first.',
    );
  }

  const {
    client,
    storage,
    manifestKey,
    scopeType,
    fallbackAssigneeAccountId,
    selectedFieldsByIssue = {},
    userMappings = {},
    signal,
    logger,
  } = opts;

  throwIfAborted(signal);

  const snapshot = await loadScopedSnapshot({
    storage,
    manifestKey,
    scopeType,
    targetIssueKey: opts.targetIssueKey,
    jqlFilter: opts.jqlFilter,
    targetProjectKey: opts.targetProjectKey,
  });

  const liveFields = await client.getFields();
  const { snapshotToLiveId } = buildCustomFieldMapping(snapshot.fields, liveFields);

  const userActiveCache = new Map<string, boolean>();
  async function resolveAssignee(accountId?: string): Promise<string | undefined> {
    if (!accountId) return undefined;
    if (userMappings[accountId]) return userMappings[accountId];
    let isActive = userActiveCache.get(accountId);
    if (isActive === undefined) {
      const user = await client.getUser(accountId);
      isActive = Boolean(user?.active);
      userActiveCache.set(accountId, isActive);
    }
    if (isActive) return accountId;
    return fallbackAssigneeAccountId;
  }

  // Classify issues into topological tiers
  const parentKeysOfStandardIssues = new Set<string>();
  for (const issue of snapshot.issues) {
    if (!isSubtaskIssue(issue) && issue.fields.parent?.key) {
      parentKeysOfStandardIssues.add(issue.fields.parent.key);
    }
  }

  const pass1Epics: JiraIssue[] = [];
  const pass2Standard: JiraIssue[] = [];
  const pass3Subtasks: JiraIssue[] = [];

  for (const issue of snapshot.issues) {
    if (isSubtaskIssue(issue)) {
      pass3Subtasks.push(issue);
    } else if (isEpicOrTopLevelParent(issue, parentKeysOfStandardIssues)) {
      pass1Epics.push(issue);
    } else {
      pass2Standard.push(issue);
    }
  }

  const keyMap: Record<string, string> = {};
  const createdIssueOldKeys = new Set<string>();
  const warnings: string[] = [];
  const structuredWarnings: BackupWarning[] = [];
  const errors: RestoreExecutionResult['errors'] = [];
  const passCounts: RestorePassCounts = {
    pass1Epics: 0,
    pass2Standard: 0,
    pass3Subtasks: 0,
    pass4Links: 0,
    pass5CommentsWorklogs: 0,
    pass6Attachments: 0,
    pass7Sprints: 0,
  };
  let itemsRestored = 0;
  let itemsFailed = 0;
  let linksRestored = 0;
  let commentsRestored = 0;
  let worklogsRestored = 0;
  let attachmentsRestored = 0;
  let sprintsAssigned = 0;

  async function restoreSingleIssue(issue: JiraIssue): Promise<boolean> {
    const projectKey = opts.targetProjectKey ?? issue.fields.project?.key ?? issue.key.split('-')[0] ?? 'REST';
    try {
      const resolvedAssignee = await resolveAssignee(issue.fields.assignee?.accountId);
      const liveIssue = await client.getIssue(issue.key);
      const selectedFields = selectedFieldsByIssue[issue.key];

      if (liveIssue && selectedFields) {
        if (selectedFields.length === 0) {
          return false;
        }
        const updateFields = buildUpdateFieldsPayload(issue, selectedFields, snapshotToLiveId, resolvedAssignee);
        await client.updateIssue(liveIssue.key, { fields: updateFields });
        keyMap[issue.key] = liveIssue.key;
        itemsRestored += 1;
        return true;
      }

      if (liveIssue && !selectedFields) {
        const updateFields = buildUpdateFieldsPayload(
          issue,
          ['summary', 'description', 'priority', 'labels', 'assignee'],
          snapshotToLiveId,
          resolvedAssignee,
        );
        await client.updateIssue(liveIssue.key, { fields: updateFields });
        keyMap[issue.key] = liveIssue.key;
        itemsRestored += 1;
        return true;
      }

      const rawParentKey = issue.fields.parent?.key;
      const remappedParentKey = rawParentKey ? (keyMap[rawParentKey] ?? rawParentKey) : undefined;
      const createPayload = {
        fields: buildCreateFieldsPayload(
          issue,
          projectKey,
          snapshotToLiveId,
          resolvedAssignee,
          remappedParentKey,
        ),
      };
      const created = await client.createIssue(createPayload);
      keyMap[issue.key] = created.key;
      createdIssueOldKeys.add(issue.key);
      itemsRestored += 1;
      return true;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      itemsFailed += 1;
      const statusCode = err instanceof JiraApiError ? err.status : undefined;
      const msg = err instanceof Error ? err.message : 'Unknown error';
      errors.push({ issueKey: issue.key, step: 'issue_create_or_update', message: msg });
      structuredWarnings.push({
        code: 'restore_issue_failed',
        resourceId: issue.key,
        ...(statusCode !== undefined ? { statusCode } : {}),
        message: statusCode ? `Issue restore failed (HTTP ${statusCode})` : 'Issue restore failed',
      });
      logger?.error?.('Failed restoring issue', { issueKey: issue.key });
      return false;
    }
  }

  // Pass 1: Epics & top-level parents
  throwIfAborted(signal);
  for (const issue of pass1Epics) {
    throwIfAborted(signal);
    if (await restoreSingleIssue(issue)) {
      passCounts.pass1Epics += 1;
    }
  }

  // Pass 2: Standard issues (Stories, Tasks, Bugs)
  throwIfAborted(signal);
  for (const issue of pass2Standard) {
    throwIfAborted(signal);
    if (await restoreSingleIssue(issue)) {
      passCounts.pass2Standard += 1;
    }
  }

  // Pass 3: Subtasks
  throwIfAborted(signal);
  for (const issue of pass3Subtasks) {
    throwIfAborted(signal);
    if (await restoreSingleIssue(issue)) {
      passCounts.pass3Subtasks += 1;
    }
  }

  // Pass 4: Issue Links & Remote Links (remapped via keyMap)
  throwIfAborted(signal);
  const seenLinkSignatures = new Set<string>();
  for (const issue of snapshot.issues) {
    throwIfAborted(signal);
    const newKey = keyMap[issue.key];
    if (!newKey || !createdIssueOldKeys.has(issue.key)) {
      continue;
    }

    for (const link of issue.fields.issuelinks ?? []) {
      const origInward = link.inwardIssue?.key ?? issue.key;
      const origOutward = link.outwardIssue?.key ?? issue.key;
      const inwardKey = keyMap[origInward] ?? origInward;
      const outwardKey = keyMap[origOutward] ?? origOutward;
      const sig = `${link.type.name}|${inwardKey}|${outwardKey}`;
      if (seenLinkSignatures.has(sig)) {
        continue;
      }
      seenLinkSignatures.add(sig);
      try {
        await client.createIssueLink({
          type: { name: link.type.name },
          inwardIssue: { key: inwardKey },
          outwardIssue: { key: outwardKey },
        });
        linksRestored += 1;
        passCounts.pass4Links += 1;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const statusCode = err instanceof JiraApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        warnings.push(`Failed creating link ${sig}: ${msg}`);
        structuredWarnings.push({
          code: 'restore_link_failed',
          resourceId: issue.key,
          ...(statusCode !== undefined ? { statusCode } : {}),
          message: statusCode ? `Issue link restore failed (HTTP ${statusCode})` : 'Issue link restore failed',
        });
      }
    }

    for (const remoteLink of issue.remoteLinks ?? []) {
      try {
        await client.createRemoteLink(newKey, {
          ...(remoteLink.globalId ? { globalId: remoteLink.globalId } : {}),
          ...(remoteLink.relationship ? { relationship: remoteLink.relationship } : {}),
          object: remoteLink.object,
        });
        linksRestored += 1;
        passCounts.pass4Links += 1;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const statusCode = err instanceof JiraApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        warnings.push(`Failed creating remote link on ${newKey}: ${msg}`);
        structuredWarnings.push({
          code: 'restore_remote_link_failed',
          resourceId: issue.key,
          ...(statusCode !== undefined ? { statusCode } : {}),
          message: statusCode ? `Remote link restore failed (HTTP ${statusCode})` : 'Remote link restore failed',
        });
      }
    }
  }

  // Pass 5: Comments (with original author + ISO timestamp attribution banner) & Worklogs
  throwIfAborted(signal);
  for (const issue of snapshot.issues) {
    throwIfAborted(signal);
    const newKey = keyMap[issue.key];
    if (!newKey || !createdIssueOldKeys.has(issue.key)) {
      continue;
    }

    const comments = [...(snapshot.commentsByIssueKey.get(issue.key) ?? [])].sort((a, b) =>
      a.created.localeCompare(b.created),
    );
    for (const comment of comments) {
      const authorLabel = comment.author?.displayName || comment.author?.accountId || 'Unknown author';
      const banner = `[Restored from backup — Original author: ${authorLabel} | ${comment.created}]`;
      const bodyWithBanner = prependBannerToBody(comment.body, banner);
      try {
        await client.addComment(newKey, bodyWithBanner);
        commentsRestored += 1;
        passCounts.pass5CommentsWorklogs += 1;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const statusCode = err instanceof JiraApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        warnings.push(`Failed restoring comment on ${newKey}: ${msg}`);
        structuredWarnings.push({
          code: 'restore_comment_failed',
          resourceId: comment.id,
          ...(statusCode !== undefined ? { statusCode } : {}),
          message: statusCode ? `Comment restore failed (HTTP ${statusCode})` : 'Comment restore failed',
        });
      }
    }

    const worklogs = snapshot.worklogsByIssueKey.get(issue.key) ?? [];
    for (const wl of worklogs) {
      const authorLabel = wl.author?.displayName || wl.author?.accountId || 'Unknown author';
      const banner = `[Restored worklog — Original author: ${authorLabel} | ${wl.started}]`;
      try {
        await client.addWorklog(newKey, {
          started: wl.started,
          timeSpentSeconds: wl.timeSpentSeconds,
          comment: prependBannerToBody(wl.comment ?? '', banner),
        });
        worklogsRestored += 1;
        passCounts.pass5CommentsWorklogs += 1;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const statusCode = err instanceof JiraApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        warnings.push(`Failed restoring worklog on ${newKey}: ${msg}`);
        structuredWarnings.push({
          code: 'restore_worklog_failed',
          resourceId: wl.id,
          ...(statusCode !== undefined ? { statusCode } : {}),
          message: statusCode ? `Worklog restore failed (HTTP ${statusCode})` : 'Worklog restore failed',
        });
      }
    }
  }

  // Pass 6: Attachments streamed from content-addressed blobs/sha256/...
  throwIfAborted(signal);
  for (const issue of snapshot.issues) {
    throwIfAborted(signal);
    const newKey = keyMap[issue.key];
    if (!newKey || !createdIssueOldKeys.has(issue.key)) {
      continue;
    }
    const attachments = snapshot.attachmentsByIssueKey.get(issue.key) ?? [];
    for (const att of attachments) {
      try {
        const stream = await storage.getObjectStream(att.blobKey);
        await client.uploadAttachment(newKey, att.filename, stream, att.mimeType || 'application/octet-stream');
        attachmentsRestored += 1;
        passCounts.pass6Attachments += 1;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const statusCode = err instanceof JiraApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        warnings.push(`Failed restoring attachment "${att.filename}" on ${newKey}: ${msg}`);
        structuredWarnings.push({
          code: 'restore_attachment_failed',
          resourceId: att.attachmentId,
          ...(statusCode !== undefined ? { statusCode } : {}),
          message: statusCode ? `Attachment restore failed (HTTP ${statusCode})` : 'Attachment restore failed',
        });
      }
    }
  }

  // Pass 7: Sprint Assignment (active/future sprints only; closed sprint historical note logged)
  throwIfAborted(signal);
  const sprintBuckets = new Map<number, string[]>();
  const closedSprintNotes = new Set<string>();
  for (const issue of snapshot.issues) {
    const newKey = keyMap[issue.key];
    if (!newKey || !createdIssueOldKeys.has(issue.key)) {
      continue;
    }
    const sprint = getIssueSprint(issue, snapshot.sprintsById);
    if (!sprint) continue;
    if (sprint.state === 'active' || sprint.state === 'future') {
      const list = sprintBuckets.get(sprint.id) ?? [];
      list.push(newKey);
      sprintBuckets.set(sprint.id, list);
    } else {
      const note = `Closed sprint "${sprint.name}" (ID ${sprint.id}) is historical and was not re-assigned`;
      if (!closedSprintNotes.has(note)) {
        closedSprintNotes.add(note);
        warnings.push(note);
        structuredWarnings.push({
          code: 'closed_sprint_skipped',
          resourceId: String(sprint.id),
          message: 'Closed historical sprint was not re-assigned',
        });
      }
    }
  }

  for (const [sprintId, issueKeys] of sprintBuckets.entries()) {
    throwIfAborted(signal);
    try {
      await client.assignIssuesToSprint(sprintId, issueKeys);
      sprintsAssigned += issueKeys.length;
      passCounts.pass7Sprints += issueKeys.length;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const statusCode = err instanceof JiraApiError ? err.status : undefined;
      const msg = err instanceof Error ? err.message : 'Unknown error';
      warnings.push(`Failed assigning ${issueKeys.length} issue(s) to sprint ${sprintId}: ${msg}`);
      structuredWarnings.push({
        code: 'restore_sprint_failed',
        resourceId: String(sprintId),
        ...(statusCode !== undefined ? { statusCode } : {}),
        message: statusCode ? `Sprint assignment failed (HTTP ${statusCode})` : 'Sprint assignment failed',
      });
    }
  }

  const status: RestoreExecutionResult['status'] =
    itemsFailed === 0 ? 'completed' : itemsRestored > 0 ? 'partial' : 'failed';

  return {
    sourceRunId: opts.sourceRunId ?? snapshot.manifest.runId,
    scopeType,
    ...(opts.targetProjectKey ? { targetProjectKey: opts.targetProjectKey } : {}),
    status,
    itemsRestored,
    itemsFailed,
    issueKeyMap: keyMap,
    attachmentsRestored,
    commentsRestored,
    worklogsRestored,
    linksRestored,
    sprintsAssigned,
    warnings,
    errors,
    passCounts,
    structuredWarnings,
    completedAt: new Date().toISOString(),
  };
}
