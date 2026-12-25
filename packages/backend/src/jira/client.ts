import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type {
  JiraAttachment,
  JiraBoard,
  JiraChangelogEntry,
  JiraClientOptions,
  JiraClientStats,
  JiraComment,
  JiraFetchFn,
  JiraFetchInit,
  JiraFetchResponse,
  JiraField,
  JiraIssue,
  JiraIssueLinkType,
  JiraIssueType,
  JiraLogger,
  JiraPriority,
  JiraProject,
  JiraRemoteLink,
  JiraResolution,
  JiraSprint,
  JiraStatus,
  JiraUser,
  JiraWorklog,
} from './types.js';

export const BULKFETCH_BATCH_SIZE = 100;
export const SEARCH_JQL_DEFAULT_MAX_RESULTS = 5000;
export const DEFAULT_MAX_CONCURRENCY = 4;
export const DEFAULT_MAX_RETRIES = 5;
export const DEFAULT_BASE_BACKOFF_MS = 250;
export const DEFAULT_MAX_BACKOFF_MS = 30_000;
export const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;
export const DEFAULT_RECOVERY_THRESHOLD = 4;
export const SPRINT_ASSIGN_BATCH_SIZE = 50;

export class JiraApiError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(message: string, status: number, path: string) {
    super(message);
    this.name = 'JiraApiError';
    this.status = status;
    this.path = path;
  }
}

export class JiraPaginationLoopError extends Error {
  readonly tokenHint: string;

  constructor(message: string, tokenHint: string) {
    super(message);
    this.name = 'JiraPaginationLoopError';
    this.tokenHint = tokenHint;
  }
}

class DynamicConcurrencyLimiter {
  private readonly configuredMax: number;
  private readonly recoveryThreshold: number;
  private currentMax: number;
  private active = 0;
  private consecutiveSuccesses = 0;
  private readonly waiters: Array<() => void> = [];
  private maxObserved = 0;
  private rateLimitEvents = 0;

  constructor(maxConcurrency: number, recoveryThreshold: number) {
    this.configuredMax = Math.max(1, maxConcurrency);
    this.currentMax = this.configuredMax;
    this.recoveryThreshold = Math.max(1, recoveryThreshold);
  }

  async acquire(): Promise<void> {
    if (this.active < this.currentMax) {
      this.active += 1;
      if (this.active > this.maxObserved) {
        this.maxObserved = this.active;
      }
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active += 1;
    if (this.active > this.maxObserved) {
      this.maxObserved = this.active;
    }
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    this.drainWaiters();
  }

  onRateLimited(): void {
    this.rateLimitEvents += 1;
    this.currentMax = 1;
    this.consecutiveSuccesses = 0;
  }

  onSuccess(): void {
    if (this.currentMax >= this.configuredMax) {
      return;
    }
    this.consecutiveSuccesses += 1;
    if (this.consecutiveSuccesses >= this.recoveryThreshold) {
      this.consecutiveSuccesses = 0;
      this.currentMax = Math.min(this.configuredMax, this.currentMax + 1);
      this.drainWaiters();
    }
  }

  getStats(): {
    configuredMax: number;
    currentMax: number;
    active: number;
    maxObserved: number;
    rateLimitEvents: number;
  } {
    return {
      configuredMax: this.configuredMax,
      currentMax: this.currentMax,
      active: this.active,
      maxObserved: this.maxObserved,
      rateLimitEvents: this.rateLimitEvents,
    };
  }

  private drainWaiters(): void {
    while (this.active < this.currentMax && this.waiters.length > 0) {
      const next = this.waiters.shift();
      if (next) {
        next();
      }
    }
  }
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
  maxRetryAfterMs?: number,
): number | null {
  let parsed: number | null = null;
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      parsed = Math.ceil(seconds * 1000);
    }
  } else {
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
      parsed = Math.max(0, parsedDate - nowMs);
    }
  }
  if (parsed === null) {
    return null;
  }
  if (typeof maxRetryAfterMs === 'number' && Number.isFinite(maxRetryAfterMs) && maxRetryAfterMs >= 0) {
    return Math.min(parsed, maxRetryAfterMs);
  }
  return parsed;
}

function createAbortError(): Error {
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfSignalAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

async function sleepWithSignal(
  ms: number,
  sleepFn: (durationMs: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfSignalAborted(signal);
  if (!signal) {
    await sleepFn(ms);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    sleepFn(ms).then(
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safePathname(urlStr: string): string {
  try {
    return new URL(urlStr).pathname;
  } catch {
    return '<invalid-url>';
  }
}

function toNodeReadable(response: JiraFetchResponse, fallbackBuffer?: Buffer): Readable {
  const body = response.body;
  if (body instanceof Readable) {
    return body;
  }
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const webStream = body as ReadableStream<Uint8Array>;
    return Readable.fromWeb(webStream as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
  }
  if (fallbackBuffer) {
    return Readable.from(fallbackBuffer);
  }
  return Readable.from(Buffer.alloc(0));
}

function toAdfDocument(text: string): Record<string, unknown> {
  const lines = text.split(/\r?\n/);
  const content = lines.map((line) => ({
    type: 'paragraph',
    content: line.length > 0 ? [{ type: 'text', text: line }] : [],
  }));
  return {
    type: 'doc',
    version: 1,
    content,
  };
}

function prependBannerToBody(body: unknown, bannerText: string): unknown {
  if (typeof body === 'string') {
    return toAdfDocument(`${bannerText}\n\n${body}`);
  }
  if (body && typeof body === 'object' && (body as { type?: string }).type === 'doc') {
    const doc = body as { type: 'doc'; version?: number; content?: unknown[] };
    const existing = Array.isArray(doc.content) ? doc.content : [];
    return {
      type: 'doc',
      version: doc.version ?? 1,
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: bannerText,
              marks: [{ type: 'strong' }],
            },
          ],
        },
        ...existing,
      ],
    };
  }
  return toAdfDocument(`${bannerText}\n\n${body == null ? '' : String(body)}`);
}

export { prependBannerToBody, toAdfDocument };

const ALLOWED_ATLASSIAN_HOST_SUFFIXES = [
  '.atlassian.net',
  '.atlassian.com',
  '.atl-paas.net',
  '.jira.com'
];

/**
 * Validates that an outbound URL is safe to send Jira Authorization headers to.
 * Only permits the configured baseUrl origin or official HTTPS Atlassian domains.
 */
function assertSafeJiraAuthUrl(rawUrl: string, baseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new JiraApiError('Invalid Jira request URL', 400, '<invalid-url>');
  }

  let baseOrigin: string | null = null;
  let baseProtocol: string | null = null;
  try {
    const parsedBase = new URL(baseUrl);
    baseOrigin = parsedBase.origin;
    baseProtocol = parsedBase.protocol;
  } catch {
    baseOrigin = null;
  }

  if (parsed.username || parsed.password) {
    throw new JiraApiError('Blocked Jira URL with embedded credentials', 400, parsed.pathname);
  }

  if (baseOrigin && parsed.origin === baseOrigin && parsed.protocol === baseProtocol) {
    return parsed;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol === 'https:' &&
    (host === 'api.atlassian.com' ||
      host === 'media.atlassian.com' ||
      ALLOWED_ATLASSIAN_HOST_SUFFIXES.some((s) => host.endsWith(s)))
  ) {
    return parsed;
  }

  throw new JiraApiError('Blocked outbound Jira request to untrusted origin', 403, parsed.pathname);
}

function buildMultipartBody(
  filename: string,
  content: Buffer,
  mimeType: string,
): { body: Buffer; contentType: string } {
  const boundary = `----VaultS3Boundary${randomBytes(16).toString('hex')}`;
  const safeFilename = filename.replace(/[\r\n"]/g, '_');
  const safeMime = mimeType.replace(/[\r\n]/g, '') || 'application/octet-stream';
  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
      `Content-Type: ${safeMime}\r\n\r\n`,
    'utf8',
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([preamble, content, epilogue]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function readToBuffer(input: Buffer | Readable): Promise<Buffer> {
  if (Buffer.isBuffer(input)) {
    return input;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export class JiraV3Client {
  private readonly baseUrl: string;
  private readonly getAuthHeader: () => string | Promise<string>;
  private readonly fetchImpl: JiraFetchFn;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxRetryAfterMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly signal?: AbortSignal;
  private readonly logger?: JiraLogger;
  private readonly limiter: DynamicConcurrencyLimiter;
  private requestsCount = 0;
  private retries429Count = 0;
  private retries5xxCount = 0;
  private rateLimitWaitMsTotal = 0;

  constructor(options: JiraClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.getAuthHeader = options.getAuthHeader;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit) as Promise<JiraFetchResponse>);
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.signal = options.signal;
    this.logger = options.logger;
    this.limiter = new DynamicConcurrencyLimiter(
      options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
      options.recoverySuccessThreshold ?? DEFAULT_RECOVERY_THRESHOLD,
    );
  }

  getConcurrencyStats() {
    return this.limiter.getStats();
  }

  getStats(): JiraClientStats {
    return {
      requests: this.requestsCount,
      retries429: this.retries429Count,
      retries5xx: this.retries5xxCount,
      rateLimitWaitMs: this.rateLimitWaitMsTotal,
      currentConcurrency: this.limiter.getStats().currentMax,
    };
  }

  private async requestRaw(
    url: string,
    init: JiraFetchInit = {},
    opts: { includeAuth?: boolean; allowNotFound?: boolean } = {},
  ): Promise<JiraFetchResponse> {
    const includeAuth = opts.includeAuth ?? true;
    const allowNotFound = opts.allowNotFound ?? false;
    const path = safePathname(url);
    const effectiveSignal = init.signal ?? this.signal;

    throwIfSignalAborted(effectiveSignal);

    await this.limiter.acquire();
    try {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        throwIfSignalAborted(effectiveSignal);
        const headers: Record<string, string> = {
          Accept: 'application/json',
          ...(init.headers ?? {}),
        };
        if (includeAuth) {
          headers['Authorization'] = await this.getAuthHeader();
        }

        this.requestsCount += 1;
        const response = await this.fetchImpl(url, {
          ...init,
          headers,
          ...(effectiveSignal ? { signal: effectiveSignal } : {}),
        });

        if (response.status === 429 || response.status === 503) {
          if (response.status === 429) {
            this.limiter.onRateLimited();
            this.retries429Count += 1;
          } else {
            this.retries5xxCount += 1;
          }
          if (attempt >= this.maxRetries) {
            throw new JiraApiError(
              `Jira API rate limited (${response.status}) after ${this.maxRetries + 1} attempts`,
              response.status,
              path,
            );
          }
          const retryAfterMs = parseRetryAfterMs(
            response.headers.get('retry-after'),
            Date.now(),
            this.maxRetryAfterMs,
          );
          const expDelay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** attempt);
          const delayMs =
            retryAfterMs !== null
              ? Math.min(
                  this.maxRetryAfterMs,
                  retryAfterMs + Math.floor(Math.random() * Math.min(200, Math.max(10, retryAfterMs * 0.1))),
                )
              : Math.floor(expDelay * (0.5 + Math.random() * 0.5));

          this.rateLimitWaitMsTotal += delayMs;
          this.logger?.warn?.('Jira API retry scheduled', {
            path,
            status: response.status,
            attempt: attempt + 1,
            delayMs,
            retryAfterPresent: retryAfterMs !== null,
          });
          await sleepWithSignal(delayMs, this.sleepFn, effectiveSignal);
          continue;
        }

        if (response.status === 404 && allowNotFound) {
          this.limiter.onSuccess();
          return response;
        }

        if (!response.ok) {
          // Never include response body text in error messages (may contain customer PII)
          throw new JiraApiError(`Jira API request failed (${response.status})`, response.status, path);
        }

        this.limiter.onSuccess();
        return response;
      }

      throw new JiraApiError('Jira API request exhausted retries', 503, path);
    } finally {
      this.limiter.release();
    }
  }

  private async requestJson<T>(
    pathOrUrl: string,
    init: JiraFetchInit = {},
    opts: { allowNotFound?: boolean } = {},
  ): Promise<T> {
    const url = pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
      ? assertSafeJiraAuthUrl(pathOrUrl, this.baseUrl).toString()
      : `${this.baseUrl}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
    const response = await this.requestRaw(url, init, opts);
    if (response.status === 204 || (opts.allowNotFound && response.status === 404)) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  // ---------- Metadata ----------

  async getProjects(): Promise<JiraProject[]> {
    const results: JiraProject[] = [];
    let offset = 0;
    const pageSize = 50;

    while (true) {
      const page = await this.requestJson<
        JiraProject[] | { values?: JiraProject[]; isLast?: boolean; total?: number }
      >(`/rest/api/3/project/search?startAt=${offset}&maxResults=${pageSize}`);

      if (Array.isArray(page)) {
        return page;
      }
      const values = page.values ?? [];
      results.push(...values);
      if (page.isLast === true || values.length === 0) {
        break;
      }
      offset += values.length;
      if (typeof page.total === 'number' && results.length >= page.total) {
        break;
      }
    }
    return results;
  }

  async getIssueTypes(): Promise<JiraIssueType[]> {
    return (await this.requestJson<JiraIssueType[]>('/rest/api/3/issuetype')) ?? [];
  }

  async getFields(): Promise<JiraField[]> {
    return (await this.requestJson<JiraField[]>('/rest/api/3/field')) ?? [];
  }

  async getPriorities(): Promise<JiraPriority[]> {
    return (await this.requestJson<JiraPriority[]>('/rest/api/3/priority')) ?? [];
  }

  async getStatuses(): Promise<JiraStatus[]> {
    return (await this.requestJson<JiraStatus[]>('/rest/api/3/status')) ?? [];
  }

  async getResolutions(): Promise<JiraResolution[]> {
    return (await this.requestJson<JiraResolution[]>('/rest/api/3/resolution')) ?? [];
  }

  async getIssueLinkTypes(): Promise<JiraIssueLinkType[]> {
    const res = await this.requestJson<{ issueLinkTypes?: JiraIssueLinkType[] }>('/rest/api/3/issueLinkType');
    return res?.issueLinkTypes ?? [];
  }

  async getBoards(): Promise<JiraBoard[]> {
    const boards: JiraBoard[] = [];
    let offset = 0;
    const pageSize = 50;

    while (true) {
      const res = await this.requestJson<{ values?: JiraBoard[]; isLast?: boolean }>(
        `/rest/agile/1.0/board?startAt=${offset}&maxResults=${pageSize}`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) {
        break;
      }
      boards.push(...res.values);
      if (res.isLast === true) {
        break;
      }
      offset += res.values.length;
    }
    return boards;
  }

  async getSprints(boardId: number): Promise<JiraSprint[]> {
    const sprints: JiraSprint[] = [];
    let offset = 0;
    const pageSize = 50;

    while (true) {
      const res = await this.requestJson<{ values?: JiraSprint[]; isLast?: boolean }>(
        `/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/sprint?startAt=${offset}&maxResults=${pageSize}`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) {
        break;
      }
      sprints.push(...res.values);
      if (res.isLast === true) {
        break;
      }
      offset += res.values.length;
    }
    return sprints;
  }

  // ---------- Deep Configuration Backup APIs (optional / graceful) ----------

  async getWorkflows(): Promise<Record<string, unknown>[]> {
    const workflows: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/workflow/search?startAt=${offset}&maxResults=${pageSize}&expand=transitions,statuses`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      workflows.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && workflows.length >= res.total)) break;
      offset += res.values.length;
    }
    return workflows;
  }

  async getScreens(): Promise<Record<string, unknown>[]> {
    const screens: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 100;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/screens?startAt=${offset}&maxResults=${pageSize}`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      screens.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && screens.length >= res.total)) break;
      offset += res.values.length;
    }
    return screens;
  }

  async getScreenSchemes(): Promise<Record<string, unknown>[]> {
    const schemes: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/screenscheme?startAt=${offset}&maxResults=${pageSize}`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      schemes.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && schemes.length >= res.total)) break;
      offset += res.values.length;
    }
    return schemes;
  }

  async getPermissionSchemes(): Promise<Record<string, unknown>[]> {
    const res = await this.requestJson<{ permissionSchemes?: Record<string, unknown>[] }>(
      '/rest/api/3/permissionscheme?expand=permissions',
      {},
      { allowNotFound: true },
    );
    return Array.isArray(res?.permissionSchemes) ? res.permissionSchemes : [];
  }

  async getNotificationSchemes(): Promise<Record<string, unknown>[]> {
    const schemes: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/notificationscheme?startAt=${offset}&maxResults=${pageSize}&expand=all`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      schemes.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && schemes.length >= res.total)) break;
      offset += res.values.length;
    }
    return schemes;
  }

  async getFilters(): Promise<Record<string, unknown>[]> {
    const filters: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/filter/search?startAt=${offset}&maxResults=${pageSize}&expand=jql,owner,sharePermissions`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      filters.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && filters.length >= res.total)) break;
      offset += res.values.length;
    }
    return filters;
  }

  async getDashboards(): Promise<Record<string, unknown>[]> {
    const dashboards: Record<string, unknown>[] = [];
    let offset = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.requestJson<{ values?: Record<string, unknown>[]; isLast?: boolean; total?: number }>(
        `/rest/api/3/dashboard/search?startAt=${offset}&maxResults=${pageSize}&expand=description,owner,sharePermissions`,
        {},
        { allowNotFound: true },
      );
      if (!res || !Array.isArray(res.values) || res.values.length === 0) break;
      dashboards.push(...res.values);
      if (res.isLast === true || (typeof res.total === 'number' && dashboards.length >= res.total)) break;
      offset += res.values.length;
    }
    return dashboards;
  }

  async getIssueSecuritySchemes(): Promise<Record<string, unknown>[]> {
    const res = await this.requestJson<{ issueSecuritySchemes?: Record<string, unknown>[] }>(
      '/rest/api/3/issuesecurityschemes',
      {},
      { allowNotFound: true },
    );
    return Array.isArray(res?.issueSecuritySchemes) ? res.issueSecuritySchemes : [];
  }

  // ---------- 2026 Enhanced JQL Pipeline ----------

  async approximateCount(jql: string): Promise<number> {
    const res = await this.requestJson<{ count?: number }>('/rest/api/3/search/approximate-count', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql }),
    });
    return typeof res?.count === 'number' ? res.count : 0;
  }

  async searchIssueIds(jql: string, opts?: { maxResults?: number }): Promise<string[]> {
    const maxResults = Math.min(SEARCH_JQL_DEFAULT_MAX_RESULTS, Math.max(1, opts?.maxResults ?? SEARCH_JQL_DEFAULT_MAX_RESULTS));
    const seenTokens = new Set<string>();
    const seenIds = new Set<string>();
    const orderedIds: string[] = [];
    let nextPageToken: string | undefined;

    while (true) {
      const payload: {
        jql: string;
        fields: string[];
        maxResults: number;
        nextPageToken?: string;
      } = {
        jql,
        fields: ['id'],
        maxResults,
      };
      if (nextPageToken !== undefined) {
        payload.nextPageToken = nextPageToken;
      }

      const res = await this.requestJson<{
        issues?: Array<{ id?: string | number }>;
        nextPageToken?: string;
        isLast?: boolean;
      }>('/rest/api/3/search/jql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      for (const issue of res?.issues ?? []) {
        if (issue.id !== undefined && issue.id !== null) {
          const id = String(issue.id);
          if (!seenIds.has(id)) {
            seenIds.add(id);
            orderedIds.push(id);
          }
        }
      }

      const returnedToken = res?.nextPageToken;
      if (!returnedToken || res?.isLast === true) {
        break;
      }

      // Infinite-loop safeguard: abort if Jira repeats a pagination token
      if (seenTokens.has(returnedToken)) {
        const tokenHint = returnedToken.slice(0, 8);
        this.logger?.error?.('Pagination loop detected in search/jql', { tokenPrefix: tokenHint });
        throw new JiraPaginationLoopError(
          `Infinite pagination loop detected: repeated nextPageToken (${tokenHint}...)`,
          tokenHint,
        );
      }
      seenTokens.add(returnedToken);
      nextPageToken = returnedToken;
    }

    return orderedIds;
  }

  async bulkFetchIssues(issueIds: string[], fields?: string[]): Promise<JiraIssue[]> {
    if (issueIds.length === 0) {
      return [];
    }
    const batches: string[][] = [];
    for (let i = 0; i < issueIds.length; i += BULKFETCH_BATCH_SIZE) {
      batches.push(issueIds.slice(i, i + BULKFETCH_BATCH_SIZE));
    }

    const batchResults = await Promise.all(
      batches.map(async (batch) => {
        const payload: {
          issueIdsOrKeys: string[];
          fields: string[];
          expand: string[];
        } = {
          issueIdsOrKeys: batch,
          fields: fields && fields.length > 0 ? fields : ['*all'],
          expand: ['changelog'],
        };
        const res = await this.requestJson<{ issues?: JiraIssue[] }>('/rest/api/3/issue/bulkfetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        return res?.issues ?? [];
      }),
    );

    return batchResults.flat();
  }

  async getAllComments(issueId: string): Promise<JiraComment[]> {
    const comments: JiraComment[] = [];
    let offset = 0;
    const pageSize = 100;

    while (true) {
      const res = await this.requestJson<{
        comments?: JiraComment[];
        total?: number;
        maxResults?: number;
      }>(`/rest/api/3/issue/${encodeURIComponent(issueId)}/comment?startAt=${offset}&maxResults=${pageSize}`);

      const batch = res?.comments ?? [];
      comments.push(...batch);
      if (batch.length === 0) {
        break;
      }
      offset += batch.length;
      if (typeof res?.total === 'number' && comments.length >= res.total) {
        break;
      }
      if (typeof res?.total !== 'number' && batch.length < pageSize) {
        break;
      }
    }
    return comments;
  }

  async getAllChangelogs(issueId: string): Promise<JiraChangelogEntry[]> {
    const entries: JiraChangelogEntry[] = [];
    let offset = 0;
    const pageSize = 100;

    while (true) {
      const res = await this.requestJson<{
        values?: JiraChangelogEntry[];
        total?: number;
        isLast?: boolean;
      }>(`/rest/api/3/issue/${encodeURIComponent(issueId)}/changelog?startAt=${offset}&maxResults=${pageSize}`);

      const batch = res?.values ?? [];
      entries.push(...batch);
      if (res?.isLast === true || batch.length === 0) {
        break;
      }
      offset += batch.length;
      if (typeof res?.total === 'number' && entries.length >= res.total) {
        break;
      }
    }
    return entries;
  }

  async getAllWorklogs(issueId: string): Promise<JiraWorklog[]> {
    const worklogs: JiraWorklog[] = [];
    let offset = 0;
    const pageSize = 100;

    while (true) {
      const res = await this.requestJson<{
        worklogs?: JiraWorklog[];
        total?: number;
      }>(`/rest/api/3/issue/${encodeURIComponent(issueId)}/worklog?startAt=${offset}&maxResults=${pageSize}`);

      const batch = res?.worklogs ?? [];
      worklogs.push(...batch);
      if (batch.length === 0) {
        break;
      }
      offset += batch.length;
      if (typeof res?.total === 'number' && worklogs.length >= res.total) {
        break;
      }
      if (typeof res?.total !== 'number' && batch.length < pageSize) {
        break;
      }
    }
    return worklogs;
  }

  async getRemoteLinks(issueId: string): Promise<JiraRemoteLink[]> {
    const res = await this.requestJson<JiraRemoteLink[]>(
      `/rest/api/3/issue/${encodeURIComponent(issueId)}/remotelink`,
      {},
      { allowNotFound: true },
    );
    return Array.isArray(res) ? res : [];
  }

  async downloadAttachmentStream(contentUrl: string): Promise<Readable> {
    // Validate origin before attaching Authorization header (prevents SSRF & token exfiltration)
    const safeUrl = assertSafeJiraAuthUrl(contentUrl, this.baseUrl).toString();
    // Never log contentUrl (may contain presigned credentials or PII)
    const response = await this.requestRaw(safeUrl, {
      method: 'GET',
      headers: { Accept: '*/*' },
      redirect: 'error',
    });
    if (response.body) {
      return toNodeReadable(response);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    return Readable.from(buf);
  }

  // ---------- Issue & User Lookup ----------

  async getIssue(keyOrId: string, fields?: string[]): Promise<JiraIssue | null> {
    const qs = fields && fields.length > 0 ? `?fields=${encodeURIComponent(fields.join(','))}` : '';
    const res = await this.requestRaw(
      `${this.baseUrl}/rest/api/3/issue/${encodeURIComponent(keyOrId)}${qs}`,
      { method: 'GET' },
      { allowNotFound: true },
    );
    if (res.status === 404) {
      return null;
    }
    return (await res.json()) as JiraIssue;
  }

  async getUser(accountId: string): Promise<{ accountId: string; active: boolean; displayName: string } | null> {
    const res = await this.requestRaw(
      `${this.baseUrl}/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`,
      { method: 'GET' },
      { allowNotFound: true },
    );
    if (res.status === 404) {
      return null;
    }
    const data = (await res.json()) as JiraUser;
    return {
      accountId: data.accountId,
      active: Boolean(data.active),
      displayName: data.displayName ?? '',
    };
  }

  // ---------- Restore Write APIs ----------

  async createIssue(payload: Record<string, unknown>): Promise<{ id: string; key: string; self?: string }> {
    return await this.requestJson<{ id: string; key: string; self?: string }>('/rest/api/3/issue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async updateIssue(keyOrId: string, payload: Record<string, unknown>): Promise<void> {
    await this.requestJson<void>(`/rest/api/3/issue/${encodeURIComponent(keyOrId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async createIssueLink(payload: Record<string, unknown>): Promise<void> {
    await this.requestJson<void>('/rest/api/3/issueLink', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async createRemoteLink(keyOrId: string, payload: Record<string, unknown>): Promise<void> {
    await this.requestJson<void>(`/rest/api/3/issue/${encodeURIComponent(keyOrId)}/remotelink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async addComment(keyOrId: string, body: unknown): Promise<{ id?: string }> {
    const adfBody = typeof body === 'string' ? toAdfDocument(body) : body;
    return await this.requestJson<{ id?: string }>(`/rest/api/3/issue/${encodeURIComponent(keyOrId)}/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: adfBody }),
    });
  }

  async addWorklog(keyOrId: string, payload: Record<string, unknown>): Promise<{ id?: string }> {
    return await this.requestJson<{ id?: string }>(`/rest/api/3/issue/${encodeURIComponent(keyOrId)}/worklog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async uploadAttachment(
    keyOrId: string,
    filename: string,
    content: Buffer | Readable,
    mimeType: string,
  ): Promise<JiraAttachment[]> {
    const buffer = await readToBuffer(content);
    const { body, contentType } = buildMultipartBody(filename, buffer, mimeType);
    const res = await this.requestJson<JiraAttachment[]>(
      `/rest/api/3/issue/${encodeURIComponent(keyOrId)}/attachments`,
      {
        method: 'POST',
        headers: {
          'X-Atlassian-Token': 'no-check',
          'Content-Type': contentType,
        },
        body,
      },
    );
    return Array.isArray(res) ? res : [];
  }

  async assignIssuesToSprint(sprintId: number, issueKeys: string[]): Promise<void> {
    if (issueKeys.length === 0) {
      return;
    }
    for (let i = 0; i < issueKeys.length; i += SPRINT_ASSIGN_BATCH_SIZE) {
      const chunk = issueKeys.slice(i, i + SPRINT_ASSIGN_BATCH_SIZE);
      await this.requestJson<void>(`/rest/agile/1.0/sprint/${encodeURIComponent(String(sprintId))}/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issues: chunk }),
      });
    }
  }
}
