import type { Readable } from 'node:stream';
import type {
  BackupCheckpoint,
  BackupTriggerType,
  DryRunDiffReport,
  DryRunIssueDiff,
  FieldDiffEntry,
  RestoreExecutionResult,
  RestoreScopeType,
  SnapshotManifest,
  SnapshotProjectEntry,
} from '@vaults3/shared';
import type { StorageAdapter } from '../storage/index.js';

export interface JiraLogger {
  debug?(message: string, meta?: Record<string, unknown>): void;
  info?(message: string, meta?: Record<string, unknown>): void;
  warn?(message: string, meta?: Record<string, unknown>): void;
  error?(message: string, meta?: Record<string, unknown>): void;
}

export interface JiraHeaders {
  get(name: string): string | null;
}

export interface JiraFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array | Readable;
  redirect?: 'follow' | 'manual' | 'error';
  signal?: AbortSignal;
}

export interface JiraFetchResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  headers: JiraHeaders;
  body?: ReadableStream<Uint8Array> | Readable | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type JiraFetchFn = (url: string, init?: JiraFetchInit) => Promise<JiraFetchResponse>;

export interface JiraClientOptions {
  baseUrl: string;
  getAuthHeader: () => string | Promise<string>;
  fetchImpl?: JiraFetchFn;
  maxConcurrency?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxRetryAfterMs?: number;
  recoverySuccessThreshold?: number;
  sleepFn?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  logger?: JiraLogger;
}

export interface JiraClientStats {
  requests: number;
  retries429: number;
  retries5xx: number;
  rateLimitWaitMs: number;
  currentConcurrency: number;
}

export interface BackupWarning {
  code: string;
  projectKey?: string;
  resourceId?: string;
  statusCode?: number;
  message: string;
}

export interface RestorePassCounts {
  pass1Epics: number;
  pass2Standard: number;
  pass3Subtasks: number;
  pass4Links: number;
  pass5CommentsWorklogs: number;
  pass6Attachments: number;
  pass7Sprints: number;
}

export interface RestoreExecutionResultWithStats extends RestoreExecutionResult {
  passCounts: RestorePassCounts;
  structuredWarnings: BackupWarning[];
}

export interface JiraUser {
  accountId: string;
  displayName: string;
  active: boolean;
  emailAddress?: string;
  accountType?: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  projectTypeKey?: string;
  style?: string;
  archived?: boolean;
  deleted?: boolean;
  lead?: JiraUser;
}

export interface JiraIssueType {
  id: string;
  name: string;
  description?: string;
  subtask: boolean;
  hierarchyLevel?: number;
}

export interface JiraFieldSchema {
  type?: string;
  items?: string;
  system?: string;
  custom?: string;
  customId?: number;
}

export interface JiraField {
  id: string;
  key?: string;
  name: string;
  custom: boolean;
  schema?: JiraFieldSchema;
}

export interface JiraPriority {
  id: string;
  name: string;
  description?: string;
  statusColor?: string;
}

export interface JiraStatus {
  id: string;
  name: string;
  description?: string;
  statusCategory?: {
    id?: number;
    key?: string;
    name?: string;
  };
}

export interface JiraResolution {
  id: string;
  name: string;
  description?: string;
}

export interface JiraIssueLinkType {
  id: string;
  name: string;
  inward: string;
  outward: string;
}

export interface JiraBoard {
  id: number;
  name: string;
  type: string;
  location?: {
    projectId?: number;
    projectKey?: string;
    projectName?: string;
  };
}

export interface JiraSprint {
  id: number;
  name: string;
  state: 'active' | 'future' | 'closed' | string;
  boardId?: number;
  startDate?: string;
  endDate?: string;
  completeDate?: string;
  goal?: string;
}

export interface JiraAttachment {
  id: string;
  filename: string;
  author?: JiraUser;
  created?: string;
  size: number;
  mimeType: string;
  content: string;
}

export interface JiraComment {
  id: string;
  author?: JiraUser;
  updateAuthor?: JiraUser;
  body: unknown;
  created: string;
  updated?: string;
  jsdPublic?: boolean;
}

export interface JiraWorklog {
  id: string;
  author?: JiraUser;
  updateAuthor?: JiraUser;
  comment?: unknown;
  created?: string;
  updated?: string;
  started: string;
  timeSpent?: string;
  timeSpentSeconds: number;
}

export interface JiraChangelogItem {
  field: string;
  fieldtype?: string;
  fieldId?: string;
  from?: string | null;
  fromString?: string | null;
  to?: string | null;
  toString?: string | null;
}

export interface JiraChangelogEntry {
  id: string;
  author?: JiraUser;
  created: string;
  items: JiraChangelogItem[];
}

export interface JiraIssueLink {
  id?: string;
  type: {
    id?: string;
    name: string;
    inward?: string;
    outward?: string;
  };
  inwardIssue?: { id?: string; key: string };
  outwardIssue?: { id?: string; key: string };
}

export interface JiraRemoteLink {
  id?: number;
  globalId?: string;
  application?: { type?: string; name?: string };
  relationship?: string;
  object: {
    url: string;
    title: string;
    summary?: string;
    icon?: { url16x16?: string; title?: string };
  };
}

export interface JiraIssueFields {
  summary?: string;
  description?: unknown;
  issuetype?: JiraIssueType;
  project?: { id?: string; key: string; name?: string };
  status?: JiraStatus;
  priority?: JiraPriority | null;
  resolution?: JiraResolution | null;
  assignee?: JiraUser | null;
  reporter?: JiraUser | null;
  labels?: string[];
  parent?: { id?: string; key: string; fields?: { issuetype?: { name?: string; subtask?: boolean } } };
  subtasks?: Array<{ id?: string; key: string }>;
  issuelinks?: JiraIssueLink[];
  attachment?: JiraAttachment[];
  comment?: {
    comments: JiraComment[];
    total: number;
    maxResults?: number;
    startAt?: number;
  };
  worklog?: {
    worklogs: JiraWorklog[];
    total: number;
    maxResults?: number;
    startAt?: number;
  };
  sprint?: JiraSprint | null;
  created?: string;
  updated?: string;
  [customFieldId: string]: unknown;
}

export interface JiraIssue {
  id: string;
  key: string;
  self?: string;
  fields: JiraIssueFields;
  changelog?: {
    histories: JiraChangelogEntry[];
    total: number;
    maxResults?: number;
    startAt?: number;
  };
  remoteLinks?: JiraRemoteLink[];
}

export interface AttachmentIndexEntry {
  attachmentId: string;
  issueKey: string;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
  blobKey: string;
  deduped: boolean;
}

export interface SnapshotBoardsSprints {
  boards: JiraBoard[];
  sprints: JiraSprint[];
}

export interface BackupProgressEvent {
  phase: 'metadata' | 'counting' | 'id_enum' | 'hydrating' | 'attachments' | 'writing' | 'completed';
  projectKey?: string;
  estimatedTotal?: number;
  processedCount?: number;
  attachmentsNewCount?: number;
  attachmentsDedupedCount?: number;
}

export interface BackupEngineOptions {
  runId: string;
  cloudId: string;
  siteUrl: string;
  client: import('./client.js').JiraV3Client;
  storage: StorageAdapter;
  triggerType?: BackupTriggerType;
  projectKeys?: string[];
  includeAttachments?: boolean;
  attachmentConcurrency?: number;
  lastSuccessAt?: string | null;
  previousAttachmentIndex?: Record<string, string>;
  checkpoint?: BackupCheckpoint | null;
  resumeCheckpoint?: BackupCheckpoint | null;
  previousProjectEntries?: SnapshotProjectEntry[];
  signal?: AbortSignal;
  now?: Date;
  onCheckpoint?: (checkpoint: BackupCheckpoint) => void | Promise<void>;
  onProgress?: (event: BackupProgressEvent) => void | Promise<void>;
  logger?: JiraLogger;
}

export interface BackupEngineResult {
  status: 'completed' | 'partial';
  warnings: BackupWarning[];
  warningsCount: number;
  manifest: SnapshotManifest;
  manifestKey: string;
  manifestSha256: string;
  snapshotDir: string;
  projectsCount: number;
  issuesCount: number;
  attachmentsNewCount: number;
  attachmentsDedupedCount: number;
  bytesUploaded: number;
  checkpoint: BackupCheckpoint;
  attachmentIdToSha256: Record<string, string>;
  perProjectCounts: Record<string, { issues: number; attachments: number }>;
}

export interface RestoreDryRunOptions {
  client: import('./client.js').JiraV3Client;
  storage: StorageAdapter;
  manifestKey: string;
  sourceRunId?: string;
  scopeType: RestoreScopeType;
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
  fallbackAssigneeAccountId?: string;
  logger?: JiraLogger;
}

export interface RestoreExecuteOptions {
  client: import('./client.js').JiraV3Client;
  storage: StorageAdapter;
  manifestKey: string;
  sourceRunId?: string;
  scopeType: RestoreScopeType;
  dryRunConfirmed: boolean;
  dryRunReport?: DryRunDiffReport;
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
  fallbackAssigneeAccountId?: string;
  selectedFieldsByIssue?: Record<string, string[]>;
  userMappings?: Record<string, string>;
  signal?: AbortSignal;
  logger?: JiraLogger;
}

export type {
  BackupCheckpoint,
  BackupTriggerType,
  DryRunDiffReport,
  DryRunIssueDiff,
  FieldDiffEntry,
  RestoreExecutionResult,
  RestoreScopeType,
  SnapshotManifest,
  SnapshotProjectEntry,
};
