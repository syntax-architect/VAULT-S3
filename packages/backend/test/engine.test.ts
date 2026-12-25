import { gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '@vaults3/shared';
import { MemoryStorageAdapter, blobKey, metadataKey, projectFileKey, readmeKey } from '../src/storage/index.js';
import {
  JiraPaginationLoopError,
  JiraV3Client,
  buildProjectJql,
  executeRestore,
  generateDryRunDiff,
  parseRetryAfterMs,
  runBackup,
  type JiraFetchFn,
  type JiraFetchInit,
  type JiraFetchResponse,
  type JiraIssue,
  type JiraLogger,
} from '../src/jira/index.js';

function makeResponse(
  body: unknown,
  opts: { status?: number; headers?: Record<string, string>; rawBuffer?: Buffer } = {},
): JiraFetchResponse {
  const status = opts.status ?? 200;
  const headerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    headerMap.set(k.toLowerCase(), v);
  }
  const headers = {
    get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
  };
  if (opts.rawBuffer) {
    const buf = opts.rawBuffer;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers,
      body: Readable.from(buf),
      json: async () => JSON.parse(buf.toString('utf8')),
      text: async () => buf.toString('utf8'),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
    };
  }
  const serialized = body === undefined ? '' : JSON.stringify(body);
  const buf = Buffer.from(serialized, 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    body: Readable.from(buf),
    json: async () => (serialized ? JSON.parse(serialized) : undefined),
    text: async () => serialized,
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
  };
}

interface RecordedCall {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  bodyJson?: unknown;
  rawBody?: Buffer | string;
}

function recordCall(url: string, init?: JiraFetchInit): RecordedCall {
  const u = new URL(url);
  let bodyJson: unknown;
  let rawBody: Buffer | string | undefined;
  if (typeof init?.body === 'string') {
    rawBody = init.body;
    try {
      bodyJson = JSON.parse(init.body);
    } catch {
      bodyJson = undefined;
    }
  } else if (Buffer.isBuffer(init?.body)) {
    rawBody = init.body;
  }
  return {
    url,
    path: u.pathname + u.search,
    method: init?.method ?? 'GET',
    headers: init?.headers ?? {},
    bodyJson,
    rawBody,
  };
}

function makeIssue(overrides: Partial<JiraIssue> & { id: string; key: string }): JiraIssue {
  return {
    id: overrides.id,
    key: overrides.key,
    fields: {
      summary: `Summary for ${overrides.key}`,
      description: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `Description for ${overrides.key}` }] }],
      },
      project: { id: '10000', key: overrides.key.split('-')[0]!, name: 'Core' },
      issuetype: { id: '10001', name: 'Story', subtask: false },
      status: { id: '1', name: 'In Progress' },
      priority: { id: '2', name: 'High' },
      labels: ['backend'],
      assignee: { accountId: 'acc-active', displayName: 'Active Dev', active: true },
      comment: { comments: [], total: 0 },
      worklog: { worklogs: [], total: 0 },
      attachment: [],
      issuelinks: [],
      ...(overrides.fields ?? {}),
    },
    changelog: overrides.changelog ?? { histories: [], total: 0 },
    remoteLinks: overrides.remoteLinks,
  };
}

function makeMetadataHandlers(projects = [{ id: '10000', key: 'CORE', name: 'Core Platform' }]) {
  return (path: string) => {
    if (path.startsWith('/rest/api/3/project/search')) {
      return makeResponse({ values: projects, isLast: true, total: projects.length });
    }
    if (path === '/rest/api/3/issuetype') {
      return makeResponse([
        { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { id: '10001', name: 'Story', subtask: false, hierarchyLevel: 0 },
        { id: '10002', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
      ]);
    }
    if (path === '/rest/api/3/field') {
      return makeResponse([
        { id: 'summary', name: 'Summary', custom: false },
        { id: 'customfield_10010', name: 'Customer Tier', custom: true, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } },
      ]);
    }
    if (path === '/rest/api/3/priority') return makeResponse([{ id: '2', name: 'High' }]);
    if (path === '/rest/api/3/status') return makeResponse([{ id: '1', name: 'In Progress' }]);
    if (path === '/rest/api/3/resolution') return makeResponse([{ id: '1', name: 'Done' }]);
    if (path === '/rest/api/3/issueLinkType') return makeResponse({ issueLinkTypes: [{ id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }] });
    if (path.startsWith('/rest/agile/1.0/board?') || path === '/rest/agile/1.0/board') {
      return makeResponse({ values: [{ id: 10, name: 'Core Board', type: 'scrum' }], isLast: true });
    }
    if (path.startsWith('/rest/agile/1.0/board/10/sprint')) {
      return makeResponse({
        values: [
          { id: 101, name: 'Sprint Active', state: 'active', boardId: 10 },
          { id: 99, name: 'Sprint Old', state: 'closed', boardId: 10 },
        ],
        isLast: true,
      });
    }
    return null;
  };
}

describe('JiraV3Client compliance & resilience', () => {
  it('Stage 1 calls POST /rest/api/3/search/jql with nextPageToken and NEVER uses removed search endpoint or startAt', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      calls.push(rec);
      const body = rec.bodyJson as { nextPageToken?: string; startAt?: unknown; fields?: string[]; maxResults?: number };
      expect(body.startAt).toBeUndefined();
      expect(body.fields).toEqual(['id']);
      expect(body.maxResults).toBe(5000);

      if (!body.nextPageToken) {
        return makeResponse({
          issues: [{ id: '1' }, { id: '2' }],
          nextPageToken: 'tok-page-2',
          isLast: false,
        });
      }
      if (body.nextPageToken === 'tok-page-2') {
        return makeResponse({
          issues: [{ id: '3' }, { id: '2' }], // duplicate ID deduped cleanly
          isLast: true,
        });
      }
      return makeResponse({ issues: [], isLast: true });
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer test-token-secret',
      fetchImpl,
    });

    const ids = await client.searchIssueIds('project = "CORE" ORDER BY id ASC');
    expect(ids).toEqual(['1', '2', '3']);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.method).toBe('POST');
      expect(new URL(c.url).pathname).toBe('/rest/api/3/search/jql');
      expect(new URL(c.url).pathname).not.toBe('/rest/api/3/' + 'search');
    }
  });

  it('aborts with JiraPaginationLoopError if nextPageToken repeats (infinite-loop safeguard)', async () => {
    let callCount = 0;
    const fetchImpl: JiraFetchFn = async () => {
      callCount += 1;
      return makeResponse({
        issues: [{ id: String(callCount) }],
        nextPageToken: 'stuck-token-xyz',
        isLast: false,
      });
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
    });

    await expect(client.searchIssueIds('project = "CORE" ORDER BY id ASC')).rejects.toThrow(
      JiraPaginationLoopError,
    );
    expect(callCount).toBe(2);
  });

  it('parses Retry-After header for seconds and HTTP-date formats', () => {
    expect(parseRetryAfterMs('3')).toBe(3000);
    expect(parseRetryAfterMs('0.5')).toBe(500);
    const future = new Date(Date.now() + 5000).toUTCString();
    const parsed = parseRetryAfterMs(future, Date.now());
    expect(parsed).not.toBeNull();
    expect(parsed!).toBeGreaterThanOrEqual(3000);
    expect(parsed!).toBeLessThanOrEqual(6000);
    expect(parseRetryAfterMs(null)).toBeNull();
  });

  it('honors 429 Retry-After backoff, reduces concurrency to 1, and recovers gradually', async () => {
    const sleepDurations: number[] = [];
    let attempt = 0;
    const fetchImpl: JiraFetchFn = async (url) => {
      if (url.includes('rate-limited-endpoint')) {
        attempt += 1;
        if (attempt === 1) {
          return makeResponse({ message: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '2' } });
        }
        return makeResponse({ count: 42 });
      }
      if (url.includes('unavailable-endpoint')) {
        attempt += 1;
        if (attempt === 3) {
          return makeResponse({ message: 'Service unavailable' }, { status: 503, headers: { 'Retry-After': '1' } });
        }
        return makeResponse({ count: 7 });
      }
      return makeResponse({ count: 1 });
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer secret-token',
      fetchImpl,
      maxConcurrency: 4,
      recoverySuccessThreshold: 2,
      sleepFn: async (ms) => {
        sleepDurations.push(ms);
      },
    });

    // Trigger 429
    const count1 = await (client as unknown as { requestJson<T>(p: string): Promise<T> }).requestJson<{ count: number }>(
      '/rate-limited-endpoint',
    );
    expect(count1.count).toBe(42);
    expect(sleepDurations[0]).toBeGreaterThanOrEqual(2000);
    // Reduced to 1 on 429 (1 success after retry isn't enough to hit threshold=2)
    expect(client.getConcurrencyStats().currentMax).toBe(1);
    expect(client.getConcurrencyStats().rateLimitEvents).toBe(1);

    // 503 honors Retry-After >= 1000ms and counts as another success -> recovers from 1 to 2
    const count2 = await (client as unknown as { requestJson<T>(p: string): Promise<T> }).requestJson<{ count: number }>(
      '/unavailable-endpoint',
    );
    expect(count2.count).toBe(7);
    expect(sleepDurations[1]).toBeGreaterThanOrEqual(1000);
    expect(client.getConcurrencyStats().currentMax).toBe(2);
  });
});

describe('runBackup (2026 two-stage crawler + SHA-256 attachment dedup)', () => {
  it('batches bulkfetch by 100, paginates >20 comments and changelogs, writes valid manifest & checkpoints, and logs zero PII', async () => {
    const bulkBatchSizes: number[] = [];
    const paginatedCommentIssues: string[] = [];
    const paginatedChangelogIssues: string[] = [];
    const searchJqlBodies: unknown[] = [];
    const logEntries: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    const logger: JiraLogger = {
      info: (msg, meta) => logEntries.push({ msg, meta }),
      warn: (msg, meta) => logEntries.push({ msg, meta }),
      error: (msg, meta) => logEntries.push({ msg, meta }),
    };

    const metaHandler = makeMetadataHandlers();
    const totalIssues = 235;
    const allIds = Array.from({ length: totalIssues }, (_, i) => String(1000 + i));

    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const meta = metaHandler(rec.path);
      if (meta) return meta;

      if (rec.path === '/rest/api/3/search/approximate-count') {
        return makeResponse({ count: totalIssues });
      }
      if (rec.path === '/rest/api/3/search/jql') {
        searchJqlBodies.push(rec.bodyJson);
        return makeResponse({ issues: allIds.map((id) => ({ id })), isLast: true });
      }
      if (rec.path === '/rest/api/3/issue/bulkfetch') {
        const body = rec.bodyJson as { issueIdsOrKeys: string[] };
        bulkBatchSizes.push(body.issueIdsOrKeys.length);
        const issues = body.issueIdsOrKeys.map((id) => {
          const isHeavy = id === '1000';
          return makeIssue({
            id,
            key: `CORE-${id}`,
            fields: {
              summary: `CONFIDENTIAL_SUMMARY_${id}`,
              description: `CONFIDENTIAL_DESC_${id}`,
              comment: isHeavy
                ? { comments: [{ id: 'c0', body: 'CONFIDENTIAL_COMMENT_BODY', created: '2026-12-01T00:00:00.000Z' }], total: 25 }
                : { comments: [], total: 0 },
              attachment: [],
            },
            changelog: isHeavy
              ? { histories: [{ id: 'ch0', created: '2026-12-01T00:00:00.000Z', items: [] }], total: 24 }
              : { histories: [], total: 0 },
          });
        });
        return makeResponse({ issues });
      }
      if (rec.path.startsWith('/rest/api/3/issue/1000/comment?')) {
        paginatedCommentIssues.push(rec.path);
        const urlObj = new URL(url);
        const startAt = Number(urlObj.searchParams.get('startAt') ?? '0');
        const count = startAt === 0 ? 25 : 0;
        return makeResponse({
          total: 25,
          comments: Array.from({ length: count }, (_, idx) => ({
            id: `c-${idx}`,
            author: { accountId: 'acc-1', displayName: 'Alice', active: true },
            body: `CONFIDENTIAL_COMMENT_${idx}`,
            created: `2026-12-01T00:${String(idx).padStart(2, '0')}:00.000Z`,
          })),
        });
      }
      if (rec.path.startsWith('/rest/api/3/issue/1000/changelog?')) {
        paginatedChangelogIssues.push(rec.path);
        return makeResponse({
          total: 24,
          isLast: true,
          values: Array.from({ length: 24 }, (_, idx) => ({
            id: `ch-${idx}`,
            created: `2026-12-01T01:${String(idx).padStart(2, '0')}:00.000Z`,
            items: [{ field: 'status', fromString: 'Open', toString: 'Done' }],
          })),
        });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const storage = new MemoryStorageAdapter({ prefix: 'vaults3-jira/' });
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer SUPER_SECRET_TOKEN_123',
      fetchImpl,
      logger,
    });

    const checkpoints: string[] = [];
    const result = await runBackup({
      runId: 'run-001',
      cloudId: 'cloud-abc',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
      logger,
      onCheckpoint: (cp) => {
        checkpoints.push(cp.completedProjectKeys.join(','));
      },
    });

    expect(bulkBatchSizes.sort((a, b) => b - a)).toEqual([100, 100, 35]);
    expect(paginatedCommentIssues).toHaveLength(1);
    expect(paginatedChangelogIssues).toHaveLength(1);
    expect(searchJqlBodies).toHaveLength(1);
    expect(result.issuesCount).toBe(235);
    expect(result.projectsCount).toBe(1);
    expect(checkpoints).toEqual(['CORE']);

    // Verify portable layout files exist
    expect(storage.hasKey(readmeKey('vaults3-jira/'))).toBe(true);
    expect(storage.hasKey(metadataKey(result.snapshotDir, 'projects.json'))).toBe(true);
    expect(storage.hasKey(metadataKey(result.snapshotDir, 'fields.json'))).toBe(true);
    expect(storage.hasKey(metadataKey(result.snapshotDir, 'issuetypes.json'))).toBe(true);
    expect(storage.hasKey(metadataKey(result.snapshotDir, 'boards_sprints.json'))).toBe(true);

    // Verify >20 comments & changelogs actually landed in gzipped JSONL
    const commentsBuf = await storage.getObject(projectFileKey(result.snapshotDir, 'CORE', 'comments.jsonl.gz'));
    const commentLines = gunzipSync(commentsBuf).toString('utf8').trim().split('\n');
    expect(commentLines).toHaveLength(25);

    const changelogsBuf = await storage.getObject(projectFileKey(result.snapshotDir, 'CORE', 'changelogs.jsonl.gz'));
    const changelogLines = gunzipSync(changelogsBuf).toString('utf8').trim().split('\n');
    expect(changelogLines).toHaveLength(24);

    // Verify manifest SHA-256 matches stored bytes exactly
    const storedManifestBuf = await storage.getObject(result.manifestKey);
    expect(sha256Hex(storedManifestBuf)).toBe(result.manifestSha256);

    // Verify zero PII or secret tokens leaked into logs
    const serializedLogs = JSON.stringify(logEntries);
    expect(serializedLogs).not.toContain('CONFIDENTIAL_SUMMARY');
    expect(serializedLogs).not.toContain('CONFIDENTIAL_DESC');
    expect(serializedLogs).not.toContain('CONFIDENTIAL_COMMENT');
    expect(serializedLogs).not.toContain('SUPER_SECRET_TOKEN_123');
  });

  it('deduplicates identical attachment bytes across runs using SHA-256 content addressing', async () => {
    const fileBytes = Buffer.from('same-binary-pdf-payload-for-dedup-test');
    const expectedSha = sha256Hex(fileBytes);
    let downloadCalls = 0;

    const metaHandler = makeMetadataHandlers();
    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const meta = metaHandler(rec.path);
      if (meta) return meta;

      if (rec.path === '/rest/api/3/search/approximate-count') return makeResponse({ count: 1 });
      if (rec.path === '/rest/api/3/search/jql') return makeResponse({ issues: [{ id: '1' }], isLast: true });
      if (rec.path === '/rest/api/3/issue/bulkfetch') {
        return makeResponse({
          issues: [
            makeIssue({
              id: '1',
              key: 'CORE-1',
              fields: {
                attachment: [
                  {
                    id: 'att-1',
                    filename: 'spec-v1.pdf',
                    size: fileBytes.byteLength,
                    mimeType: 'application/pdf',
                    content: 'https://example.atlassian.net/rest/api/3/attachment/content/secret?sig=do-not-log',
                  },
                  {
                    id: 'att-2', // different ID, identical bytes!
                    filename: 'spec-copy.pdf',
                    size: fileBytes.byteLength,
                    mimeType: 'application/pdf',
                    content: 'https://example.atlassian.net/rest/api/3/attachment/content/secret2?sig=do-not-log',
                  },
                ],
              },
            }),
          ],
        });
      }
      if (url.startsWith('https://example.atlassian.net/rest/api/3/attachment/content/secret')) {
        downloadCalls += 1;
        return makeResponse(undefined, { rawBuffer: fileBytes });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const storage = new MemoryStorageAdapter({ prefix: 'vaults3-jira/' });
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
    });

    const run1 = await runBackup({
      runId: 'run-dedup-1',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
    });
    expect(run1.attachmentsNewCount).toBe(1);
    expect(run1.attachmentsDedupedCount).toBe(1); // att-2 deduped by content SHA-256
    expect(storage.hasKey(blobKey('vaults3-jira/', expectedSha))).toBe(true);
    const downloadsAfterRun1 = downloadCalls;

    // Second run passing previousAttachmentIndex skips download AND upload entirely
    const run2 = await runBackup({
      runId: 'run-dedup-2',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
      previousAttachmentIndex: run1.attachmentIdToSha256,
    });
    expect(run2.attachmentsNewCount).toBe(0);
    expect(run2.attachmentsDedupedCount).toBe(2);
    expect(downloadCalls).toBe(downloadsAfterRun1); // zero re-downloads!
  });

  it('uses lastSuccessAt minus 5 minutes for incremental JQL', async () => {
    const lastSuccessAt = '2026-12-25T10:30:00.000Z';
    const expectedSince = '2026-12-25T10:25:00.000Z';
    expect(buildProjectJql('CORE', lastSuccessAt)).toBe(
      `project = "CORE" AND updated >= "${expectedSince}" ORDER BY id ASC`,
    );

    const capturedJql: string[] = [];
    const metaHandler = makeMetadataHandlers();
    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const meta = metaHandler(rec.path);
      if (meta) return meta;
      if (rec.path === '/rest/api/3/search/approximate-count') return makeResponse({ count: 0 });
      if (rec.path === '/rest/api/3/search/jql') {
        capturedJql.push((rec.bodyJson as { jql: string }).jql);
        return makeResponse({ issues: [], isLast: true });
      }
      return makeResponse({});
    };

    const storage = new MemoryStorageAdapter();
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
    });

    const result = await runBackup({
      runId: 'run-inc',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
      lastSuccessAt,
    });

    expect(capturedJql).toEqual([`project = "CORE" AND updated >= "${expectedSince}" ORDER BY id ASC`]);
    expect(result.manifest.incrementalSince).toBe(expectedSince);
  });
});

describe('Restore Engine (Dry-Run Diff + 7-Pass Topological Restore)', () => {
  async function createFullHierarchySnapshot() {
    const storage = new MemoryStorageAdapter({ prefix: 'vaults3-jira/' });
    const attachmentBytes = Buffer.from('diagram-png-bytes');

    const epic = makeIssue({
      id: '10',
      key: 'CORE-10',
      fields: {
        summary: 'Authentication Overhaul',
        issuetype: { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
        priority: { id: '1', name: 'Highest' },
        labels: ['security'],
        assignee: { accountId: 'acc-active', displayName: 'Active Dev', active: true },
        customfield_10010: 'Enterprise',
        customfield_99999: 'Old Removed Field Value',
      },
    });

    const story = makeIssue({
      id: '11',
      key: 'CORE-11',
      fields: {
        summary: 'Implement OAuth flow',
        issuetype: { id: '10001', name: 'Story', subtask: false, hierarchyLevel: 0 },
        parent: { key: 'CORE-10' },
        assignee: { accountId: 'acc-deactivated', displayName: 'Former Employee', active: false },
        sprint: { id: 101, name: 'Sprint Active', state: 'active' },
        issuelinks: [
          {
            type: { name: 'Blocks' },
            outwardIssue: { key: 'CORE-11' },
            inwardIssue: { key: 'CORE-12' },
          },
        ],
        comment: {
          total: 1,
          comments: [
            {
              id: 'c1',
              author: { accountId: 'acc-deactivated', displayName: 'Former Employee', active: false },
              body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original comment note' }] }] },
              created: '2026-12-20T09:15:00.000Z',
            },
          ],
        },
        worklog: {
          total: 1,
          worklogs: [
            {
              id: 'w1',
              author: { accountId: 'acc-active', displayName: 'Active Dev', active: true },
              started: '2026-12-20T10:00:00.000Z',
              timeSpentSeconds: 3600,
              comment: 'Worked on token exchange',
            },
          ],
        },
        attachment: [
          {
            id: 'att-99',
            filename: 'oauth-flow.png',
            size: attachmentBytes.byteLength,
            mimeType: 'image/png',
            content: 'https://example.atlassian.net/rest/api/3/attachment/content/att-99',
          },
        ],
      },
      remoteLinks: [
        {
          relationship: 'relates to',
          object: { url: 'https://docs.example/oauth', title: 'OAuth RFC Spec' },
        },
      ],
    });

    const subtask = makeIssue({
      id: '12',
      key: 'CORE-12',
      fields: {
        summary: 'Add PKCE verifier',
        issuetype: { id: '10002', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
        parent: { key: 'CORE-11' },
        sprint: { id: 99, name: 'Sprint Old', state: 'closed' },
      },
    });

    const backupMeta = (path: string) => {
      if (path === '/rest/api/3/field') {
        return makeResponse([
          { id: 'summary', name: 'Summary', custom: false },
          { id: 'customfield_10010', name: 'Customer Tier', custom: true, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } },
          { id: 'customfield_99999', name: 'Legacy Code', custom: true, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } },
        ]);
      }
      return makeMetadataHandlers()(path);
    };

    const backupFetch: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = backupMeta(rec.path);
      if (m) return m;
      if (rec.path === '/rest/api/3/search/approximate-count') return makeResponse({ count: 3 });
      if (rec.path === '/rest/api/3/search/jql') return makeResponse({ issues: [{ id: '10' }, { id: '11' }, { id: '12' }], isLast: true });
      if (rec.path === '/rest/api/3/issue/bulkfetch') return makeResponse({ issues: [epic, story, subtask] });
      if (url === 'https://example.atlassian.net/rest/api/3/attachment/content/att-99') return makeResponse(undefined, { rawBuffer: attachmentBytes });
      throw new Error(`Unexpected backup request: ${rec.path}`);
    };

    const backupClient = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl: backupFetch,
    });

    const backupResult = await runBackup({
      runId: 'run-hier',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client: backupClient,
      storage,
    });

    return { storage, manifestKey: backupResult.manifestKey, sourceRunId: backupResult.manifest.runId };
  }

  it('generateDryRunDiff detects changed fields, missing custom fields, deactivated assignees, and exact API write count', async () => {
    const { storage, manifestKey, sourceRunId } = await createFullHierarchySnapshot();

    const metaHandler = makeMetadataHandlers();
    const liveFetch: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;

      if (rec.path.startsWith('/rest/api/3/user?accountId=acc-deactivated')) {
        return makeResponse({ accountId: 'acc-deactivated', displayName: 'Former Employee', active: false });
      }
      if (rec.path.startsWith('/rest/api/3/user?accountId=acc-active')) {
        return makeResponse({ accountId: 'acc-active', displayName: 'Active Dev', active: true });
      }
      // Epic exists in live Jira with changed summary & priority
      if (rec.path === '/rest/api/3/issue/CORE-10') {
        return makeResponse(
          makeIssue({
            id: '10',
            key: 'CORE-10',
            fields: {
              summary: 'Changed Live Summary',
              issuetype: { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
              priority: { id: '3', name: 'Low' },
              labels: ['security'],
              assignee: { accountId: 'acc-active', displayName: 'Active Dev', active: true },
              customfield_10010: 'Enterprise',
            },
          }),
        );
      }
      // Story and Subtask deleted -> 404
      if (rec.path === '/rest/api/3/issue/CORE-11' || rec.path === '/rest/api/3/issue/CORE-12') {
        return makeResponse({ errorMessages: ['Issue not found'] }, { status: 404 });
      }
      throw new Error(`Unexpected live fetch: ${rec.path}`);
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl: liveFetch,
    });

    const diff = await generateDryRunDiff({
      client,
      storage,
      manifestKey,
      sourceRunId,
      scopeType: 'project',
      targetProjectKey: 'CORE',
      fallbackAssigneeAccountId: 'acc-fallback',
    });

    expect(diff.summary.totalIssues).toBe(3);
    expect(diff.summary.toUpdate).toBe(1);
    expect(diff.summary.toCreate).toBe(2);
    expect(diff.summary.toSkip).toBe(0);
    expect(diff.summary.missingCustomFieldsCount).toBe(1); // Legacy Code (customfield_99999)
    expect(diff.summary.unmappedUsersCount).toBe(1); // acc-deactivated

    // Exact API writes:
    // - CORE-10 update: 1
    // - CORE-11 create (1) + link (1) + remoteLink (1) + comment (1) + worklog (1) + attachment (1) = 6
    // - CORE-12 create (1) = 1
    // - Active Sprint 101 assignment: 1
    // Total = 9
    expect(diff.summary.estimatedApiWrites).toBe(9);

    const epicDiff = diff.issues.find((i) => i.issueKey === 'CORE-10')!;
    expect(epicDiff.action).toBe('update');
    expect(epicDiff.fields.find((f) => f.field === 'summary')?.changed).toBe(true);
    expect(epicDiff.fields.find((f) => f.field === 'priority')?.changed).toBe(true);
    expect(epicDiff.missingCustomFields).toContain('Legacy Code (customfield_99999)');

    const storyDiff = diff.issues.find((i) => i.issueKey === 'CORE-11')!;
    expect(storyDiff.deactivatedAssignee?.accountId).toBe('acc-deactivated');
    expect(storyDiff.warnings.some((w) => w.includes('acc-fallback'))).toBe(true);

    const subtaskDiff = diff.issues.find((i) => i.issueKey === 'CORE-12')!;
    expect(subtaskDiff.warnings.some((w) => w.toLowerCase().includes('closed'))).toBe(true);
  });

  it('executeRestore refuses to run without dryRunConfirmed: true', async () => {
    const { storage, manifestKey } = await createFullHierarchySnapshot();
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl: async () => {
        throw new Error('Should NEVER make any HTTP call when unconfirmed!');
      },
    });

    await expect(
      executeRestore({
        client,
        storage,
        manifestKey,
        scopeType: 'project',
        targetProjectKey: 'CORE',
        dryRunConfirmed: false,
      }),
    ).rejects.toThrow(/dryRunConfirmed/i);
  });

  it('executes strict 7-pass topological order with remapped keys, author banners, X-Atlassian-Token: no-check, and sprint handling', async () => {
    const { storage, manifestKey } = await createFullHierarchySnapshot();
    const executionOrder: string[] = [];
    const createdIssues: Array<{ oldLike: string; newKey: string; payload: Record<string, unknown> }> = [];
    let attachmentTokenHeader: string | undefined;
    let commentBodyJson: unknown;
    let linkPayloadJson: unknown;
    let sprintAssignedKeys: string[] = [];

    let nextId = 500;
    const metaHandler = makeMetadataHandlers();
    const liveFetch: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;

      if (rec.path.startsWith('/rest/api/3/user?accountId=acc-deactivated')) {
        return makeResponse({ accountId: 'acc-deactivated', displayName: 'Former Employee', active: false });
      }
      if (rec.path.startsWith('/rest/api/3/user?accountId=acc-active')) {
        return makeResponse({ accountId: 'acc-active', displayName: 'Active Dev', active: true });
      }
      if (rec.method === 'GET' && rec.path.startsWith('/rest/api/3/issue/CORE-')) {
        return makeResponse({ errorMessages: ['Not found'] }, { status: 404 });
      }
      if (rec.method === 'POST' && rec.path === '/rest/api/3/issue') {
        const body = rec.bodyJson as { fields: { summary: string; issuetype: { name: string }; parent?: { key: string }; assignee?: { accountId: string } } };
        const newKey = `REST-${nextId}`;
        nextId += 1;
        executionOrder.push(`create:${body.fields.issuetype.name}`);
        createdIssues.push({ oldLike: body.fields.summary, newKey, payload: body.fields as Record<string, unknown> });
        return makeResponse({ id: String(nextId), key: newKey }, { status: 201 });
      }
      if (rec.method === 'POST' && rec.path === '/rest/api/3/issueLink') {
        executionOrder.push('link:issue');
        linkPayloadJson = rec.bodyJson;
        return makeResponse(undefined, { status: 201 });
      }
      if (rec.method === 'POST' && rec.path.endsWith('/remotelink')) {
        executionOrder.push('link:remote');
        return makeResponse({ id: 77 }, { status: 201 });
      }
      if (rec.method === 'POST' && rec.path.endsWith('/comment')) {
        executionOrder.push('comment');
        commentBodyJson = rec.bodyJson;
        return makeResponse({ id: 'nc-1' }, { status: 201 });
      }
      if (rec.method === 'POST' && rec.path.endsWith('/worklog')) {
        executionOrder.push('worklog');
        return makeResponse({ id: 'nw-1' }, { status: 201 });
      }
      if (rec.method === 'POST' && rec.path.endsWith('/attachments')) {
        executionOrder.push('attachment');
        attachmentTokenHeader = rec.headers['X-Atlassian-Token'];
        return makeResponse([{ id: 'na-1', filename: 'oauth-flow.png' }], { status: 200 });
      }
      if (rec.method === 'POST' && rec.path === '/rest/agile/1.0/sprint/101/issue') {
        executionOrder.push('sprint:101');
        sprintAssignedKeys = (rec.bodyJson as { issues: string[] }).issues;
        return makeResponse(undefined, { status: 204 });
      }
      throw new Error(`Unexpected live restore request: ${rec.method} ${rec.path}`);
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl: liveFetch,
    });

    const result = await executeRestore({
      client,
      storage,
      manifestKey,
      scopeType: 'project',
      targetProjectKey: 'CORE',
      dryRunConfirmed: true,
      fallbackAssigneeAccountId: 'acc-fallback',
    });

    // Strict 7-pass order
    expect(executionOrder).toEqual([
      'create:Epic',
      'create:Story',
      'create:Subtask',
      'link:issue',
      'link:remote',
      'comment',
      'worklog',
      'attachment',
      'sprint:101',
    ]);

    expect(result.status).toBe('completed');
    expect(result.itemsRestored).toBe(3);
    expect(result.itemsFailed).toBe(0);
    expect(result.issueKeyMap).toEqual({
      'CORE-10': 'REST-500',
      'CORE-11': 'REST-501',
      'CORE-12': 'REST-502',
    });

    // Verify parent remapping & fallback assignee on Story & Subtask
    const storyPayload = createdIssues[1]!.payload as { parent?: { key: string }; assignee?: { accountId: string } };
    expect(storyPayload.parent?.key).toBe('REST-500');
    expect(storyPayload.assignee?.accountId).toBe('acc-fallback');

    const subtaskPayload = createdIssues[2]!.payload as { parent?: { key: string } };
    expect(subtaskPayload.parent?.key).toBe('REST-501');

    // Verify issue link used remapped keys
    expect(linkPayloadJson).toEqual({
      type: { name: 'Blocks' },
      outwardIssue: { key: 'REST-501' },
      inwardIssue: { key: 'REST-502' },
    });

    // Verify comment attribution banner preserves original author + ISO timestamp
    const commentStr = JSON.stringify(commentBodyJson);
    expect(commentStr).toContain('Former Employee');
    expect(commentStr).toContain('2026-12-20T09:15:00.000Z');
    expect(commentStr).toContain('Original comment note');

    // Verify attachment upload header
    expect(attachmentTokenHeader).toBe('no-check');

    // Verify active sprint assigned & closed sprint logged in warnings
    expect(sprintAssignedKeys).toEqual(['REST-501']);
    expect(result.warnings.some((w) => w.includes('Sprint Old') && w.toLowerCase().includes('closed'))).toBe(true);
  });

  it('supports selective field updates on existing issues', async () => {
    const { storage, manifestKey } = await createFullHierarchySnapshot();
    let updatedPayload: Record<string, unknown> | undefined;

    const metaHandler = makeMetadataHandlers();
    const liveFetch: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;
      if (rec.path.startsWith('/rest/api/3/user?')) {
        return makeResponse({ accountId: 'acc-active', displayName: 'Active Dev', active: true });
      }
      if (rec.method === 'GET' && rec.path === '/rest/api/3/issue/CORE-10') {
        return makeResponse(makeIssue({ id: '10', key: 'CORE-10', fields: { summary: 'Live summary', priority: { id: '3', name: 'Low' } } }));
      }
      if (rec.method === 'PUT' && rec.path === '/rest/api/3/issue/CORE-10') {
        updatedPayload = rec.bodyJson as Record<string, unknown>;
        return makeResponse(undefined, { status: 204 });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl: liveFetch,
    });

    const result = await executeRestore({
      client,
      storage,
      manifestKey,
      scopeType: 'single_issue',
      targetIssueKey: 'CORE-10',
      dryRunConfirmed: true,
      selectedFieldsByIssue: {
        'CORE-10': ['priority'],
      },
    });

    expect(result.itemsRestored).toBe(1);
    expect(updatedPayload).toEqual({
      fields: {
        priority: { name: 'Highest' },
      },
    });
  });
});

describe('VaultS3 v3 Reliability & Throughput Pass', () => {
  it('resumes from checkpoint, skips already-completed projects, and preserves total counts', async () => {
    const crawledProjects: string[] = [];
    const projects = [
      { id: '10000', key: 'CORE', name: 'Core Platform' },
      { id: '10001', key: 'OPS', name: 'Operations' },
    ];
    const metaHandler = makeMetadataHandlers(projects);

    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;

      if (rec.path === '/rest/api/3/search/approximate-count') {
        const jql = (rec.bodyJson as { jql: string }).jql;
        crawledProjects.push(jql);
        return makeResponse({ count: 2 });
      }
      if (rec.path === '/rest/api/3/search/jql') {
        return makeResponse({ issues: [{ id: '201' }, { id: '202' }], isLast: true });
      }
      if (rec.path === '/rest/api/3/issue/bulkfetch') {
        return makeResponse({
          issues: [
            makeIssue({ id: '201', key: 'OPS-201', fields: { project: { key: 'OPS' } } }),
            makeIssue({ id: '202', key: 'OPS-202', fields: { project: { key: 'OPS' } } }),
          ],
        });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const storage = new MemoryStorageAdapter();
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
    });

    const result = await runBackup({
      runId: 'run-resume-1',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
      checkpoint: {
        runId: 'run-resume-1',
        phase: 'projects',
        completedProjectKeys: ['CORE'],
        projectsCount: 1,
        issuesCount: 5,
        attachmentsNewCount: 2,
        attachmentsDedupedCount: 1,
        bytesUploaded: 1024,
        updatedAt: '2026-12-25T10:00:00.000Z',
      },
    });

    expect(crawledProjects).toHaveLength(1);
    expect(crawledProjects[0]).toContain('project = "OPS"');
    expect(crawledProjects[0]).not.toContain('CORE');
    expect(result.projectsCount).toBe(2);
    expect(result.issuesCount).toBe(7); // 5 carried forward + 2 from OPS
    expect(result.attachmentsNewCount).toBe(2);
    expect(result.attachmentsDedupedCount).toBe(1);
    expect(result.checkpoint.completedProjectKeys).toEqual(['CORE', 'OPS']);
    expect(result.status).toBe('completed');
  });

  it('single-flight parallel attachment dedup uploads identical content only ONCE across concurrent issues', async () => {
    const sharedBytes = Buffer.from('identical-content-across-4-concurrent-issues');
    const sharedSha = sha256Hex(sharedBytes);
    const expectedBlobKey = blobKey('vaults3-jira/', sharedSha);
    const metaHandler = makeMetadataHandlers();

    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;
      if (rec.path === '/rest/api/3/search/approximate-count') return makeResponse({ count: 4 });
      if (rec.path === '/rest/api/3/search/jql') {
        return makeResponse({ issues: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }], isLast: true });
      }
      if (rec.path === '/rest/api/3/issue/bulkfetch') {
        return makeResponse({
          issues: ['1', '2', '3', '4'].map((id) =>
            makeIssue({
              id,
              key: `CORE-${id}`,
              fields: {
                attachment: [
                  {
                    id: `att-${id}`,
                    filename: `dup-${id}.bin`,
                    size: sharedBytes.byteLength,
                    mimeType: 'application/octet-stream',
                    content: `https://example.atlassian.net/rest/api/3/attachment/content/${id}`,
                  },
                ],
              },
            }),
          ),
        });
      }
      if (url.startsWith('https://example.atlassian.net/rest/api/3/attachment/content/')) {
        // Tiny async stagger so concurrent workers race into single-flight upload
        await new Promise((r) => setTimeout(r, 5));
        return makeResponse(undefined, { rawBuffer: sharedBytes });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const storage = new MemoryStorageAdapter({ prefix: 'vaults3-jira/' });
    let blobPutCount = 0;
    const origPut = storage.putObject.bind(storage);
    storage.putObject = async (key, body, contentType, contentLength) => {
      if (key === expectedBlobKey) {
        blobPutCount += 1;
        // Delay first put so peer workers hit the in-flight promise
        await new Promise((r) => setTimeout(r, 15));
      }
      return origPut(key, body, contentType, contentLength);
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
      maxConcurrency: 4,
    });

    const result = await runBackup({
      runId: 'run-singleflight',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
      attachmentConcurrency: 4,
    });

    expect(blobPutCount).toBe(1);
    expect(result.attachmentsNewCount).toBe(1);
    expect(result.attachmentsDedupedCount).toBe(3);
    expect(result.status).toBe('completed');
  });

  it('isolates a single failing attachment (404), preserves remaining data, and marks status partial with PII-free warnings', async () => {
    const goodBytes = Buffer.from('healthy-attachment-bytes');
    const metaHandler = makeMetadataHandlers();

    const fetchImpl: JiraFetchFn = async (url, init) => {
      const rec = recordCall(url, init);
      const m = metaHandler(rec.path);
      if (m) return m;
      if (rec.path === '/rest/api/3/search/approximate-count') return makeResponse({ count: 1 });
      if (rec.path === '/rest/api/3/search/jql') return makeResponse({ issues: [{ id: '1' }], isLast: true });
      if (rec.path === '/rest/api/3/issue/bulkfetch') {
        return makeResponse({
          issues: [
            makeIssue({
              id: '1',
              key: 'CORE-1',
              fields: {
                summary: 'PRIVATE_SUMMARY_MUST_NOT_APPEAR_IN_WARNINGS',
                attachment: [
                  {
                    id: 'att-missing',
                    filename: 'secret-customer-file.pdf',
                    size: 123,
                    mimeType: 'application/pdf',
                    content: 'https://example.atlassian.net/rest/api/3/attachment/content/missing?sig=SECRET_SIG',
                  },
                  {
                    id: 'att-good',
                    filename: 'ok.txt',
                    size: goodBytes.byteLength,
                    mimeType: 'text/plain',
                    content: 'https://example.atlassian.net/rest/api/3/attachment/content/good',
                  },
                ],
              },
            }),
          ],
        });
      }
      if (url.startsWith('https://example.atlassian.net/rest/api/3/attachment/content/missing')) {
        return makeResponse({ errorMessages: ['Not found'] }, { status: 404 });
      }
      if (url.startsWith('https://example.atlassian.net/rest/api/3/attachment/content/good')) {
        return makeResponse(undefined, { rawBuffer: goodBytes });
      }
      throw new Error(`Unexpected request: ${rec.method} ${rec.path}`);
    };

    const storage = new MemoryStorageAdapter();
    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
    });

    const result = await runBackup({
      runId: 'run-partial',
      cloudId: 'cloud-1',
      siteUrl: 'https://example.atlassian.net',
      client,
      storage,
    });

    expect(result.status).toBe('partial');
    expect(result.issuesCount).toBe(1);
    expect(result.attachmentsNewCount).toBe(1);
    expect(result.warningsCount).toBe(1);
    expect(result.warnings[0]).toMatchObject({
      code: 'attachment_failed',
      projectKey: 'CORE',
      resourceId: 'att-missing',
      statusCode: 404,
    });

    // Zero PII / filename / presigned URL leaked in warnings
    const warnJson = JSON.stringify(result.warnings);
    expect(warnJson).not.toContain('secret-customer-file.pdf');
    expect(warnJson).not.toContain('SECRET_SIG');
    expect(warnJson).not.toContain('PRIVATE_SUMMARY');
  });

  it('clamps extreme Retry-After: 999999 header safely to maxRetryAfterMs and tracks safe telemetry in getStats()', async () => {
    const sleepDurations: number[] = [];
    let calls = 0;

    const fetchImpl: JiraFetchFn = async () => {
      calls += 1;
      if (calls === 1) {
        return makeResponse({ message: 'Slow down' }, { status: 429, headers: { 'Retry-After': '999999' } });
      }
      if (calls === 2) {
        return makeResponse({ message: 'Temp down' }, { status: 503, headers: { 'Retry-After': '999999' } });
      }
      return makeResponse({ count: 10 });
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer secret-token',
      fetchImpl,
      maxRetryAfterMs: 15_000,
      sleepFn: async (ms) => {
        sleepDurations.push(ms);
      },
    });

    expect(parseRetryAfterMs('999999', Date.now(), 15_000)).toBe(15_000);
    const count = await client.approximateCount('project = "CORE"');
    expect(count).toBe(10);
    expect(sleepDurations).toHaveLength(2);
    expect(sleepDurations[0]).toBeLessThanOrEqual(15_000);
    expect(sleepDurations[1]).toBeLessThanOrEqual(15_000);

    const stats = client.getStats();
    expect(stats.requests).toBe(3);
    expect(stats.retries429).toBe(1);
    expect(stats.retries5xx).toBe(1);
    expect(stats.rateLimitWaitMs).toBe(sleepDurations[0]! + sleepDurations[1]!);
    expect(stats.currentConcurrency).toBe(1);
  });

  it('cancels cleanly via AbortSignal without hanging (both mid-retry and pre-backup)', async () => {
    const controller = new AbortController();
    const fetchImpl: JiraFetchFn = async () => {
      return makeResponse({ message: 'Rate limited' }, { status: 429, headers: { 'Retry-After': '60' } });
    };

    const client = new JiraV3Client({
      baseUrl: 'https://example.atlassian.net',
      getAuthHeader: () => 'Bearer token',
      fetchImpl,
      signal: controller.signal,
      sleepFn: () => new Promise<void>(() => {
        // intentionally never resolves — AbortSignal must break out immediately!
      }),
    });

    const promise = client.approximateCount('project = "CORE"');
    setTimeout(() => controller.abort(), 10);
    await expect(promise).rejects.toThrow(/aborted/i);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      runBackup({
        runId: 'run-aborted',
        cloudId: 'cloud-1',
        siteUrl: 'https://example.atlassian.net',
        client,
        storage: new MemoryStorageAdapter(),
        signal: preAborted.signal,
      }),
    ).rejects.toThrow(/aborted/i);
  });
});
