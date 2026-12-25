import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import {
  buildCloudFormationLaunchUrl,
  decryptSecret,
  encryptSecret,
  isWeakMasterKey,
  sanitizeDownloadFilename,
  scheduleUpdateSchema,
  sha256Hex,
  storageConnectSchema,
  type SnapshotManifest
} from '@vaults3/shared';
import { loadConfig } from '../src/config.js';
import { FitVerifier, FitAuthError } from '../src/auth/fit-verifier.js';
import { buildServer } from '../src/server.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';
import { validateWebhookUrl } from '../src/services/alerts.js';
import { SnapshotIntegrityVerifier } from '../src/services/snapshot-integrity.js';
import { SnapshotBrowserService } from '../src/services/snapshot-browser.js';
import { JiraV3Client } from '../src/jira/client.js';
import { CloudflareR2Adapter } from '../src/storage/cloudflare-r2.js';
import { AzureBlobAdapter } from '../src/storage/azure-blob.js';
import { processBackupRunJob } from '../src/queue/worker.js';
import { AlertDispatcher } from '../src/services/alerts.js';

const TEST_SECRET = new TextEncoder().encode('security-audit-fit-signing-key-32bytes!!!!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/sec-audit-vaults3';
const MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signFit(
  cloudId: string,
  opts: { exp?: boolean; siteUrl?: string; alg?: string } = {}
): Promise<string> {
  const jwt = new SignJWT({
    app: { id: TEST_APP_ID },
    context: {
      cloudId,
      siteUrl: opts.siteUrl ?? 'https://acme.atlassian.net',
      accountId: `acc-${cloudId}`
    }
  })
    .setProtectedHeader({ alg: opts.alg ?? 'HS256' })
    .setIssuedAt()
    .setAudience(TEST_APP_ID);

  if (opts.exp !== false) {
    jwt.setExpirationTime('10m');
  }
  return jwt.sign(TEST_SECRET);
}

describe('VaultS3 Comprehensive Security Audit Hardening', () => {
  it('rejects weak/all-zero master key and unsafe flags in production config', () => {
    expect(isWeakMasterKey('0'.repeat(64))).toBe(true);
    expect(isWeakMasterKey(MASTER_KEY)).toBe(false);

    expect(() =>
      loadConfig({ NODE_ENV: 'production', MASTER_ENCRYPTION_KEY: '0'.repeat(64) })
    ).toThrow(/weak\/all-zero/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        ALLOW_PRIVATE_WEBHOOK_URLS: 'true'
      })
    ).toThrow(/forbidden in production/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        JIRA_API_BASE_URL_OVERRIDE: 'https://evil.example'
      })
    ).toThrow(/forbidden in production/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        CORS_ORIGINS: '*'
      })
    ).toThrow(/wildcard/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        FORGE_JWKS_URL: 'http://insecure.example/jwks.json'
      })
    ).toThrow(/HTTPS/i);
  });

  it('supports optional AAD binding for AES-256-GCM secrets', () => {
    const blob = encryptSecret('super-secret', MASTER_KEY, 'tenant-a');
    expect(decryptSecret(blob, MASTER_KEY, 'tenant-a')).toBe('super-secret');
    expect(() => decryptSecret(blob, MASTER_KEY, 'tenant-b')).toThrow();
    expect(() => decryptSecret(blob, MASTER_KEY)).toThrow();
  });

  it('hardens CloudFormation URL, download filenames, storage prefixes, and cron validation', () => {
    expect(() =>
      buildCloudFormationLaunchUrl({
        templateUrl: 'https://vaults3.s3.amazonaws.com/template.yaml',
        externalId: 'vs3_valid_external_id_123456',
        vaultS3AwsAccountId: '123456789012',
        region: 'us-east-1&evil=1'
      })
    ).toThrow(/region/i);

    expect(sanitizeDownloadFilename('../../evil/report?.pdf')).toBe('evil-report-.pdf');

    expect(
      storageConnectSchema.safeParse({
        provider: 'aws_s3',
        bucketName: '192.168.1.1',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::123456789012:role/VaultS3'
      }).success
    ).toBe(false);

    expect(
      storageConnectSchema.safeParse({
        provider: 'aws_s3',
        bucketName: 'valid-bucket-name',
        region: 'us-east-1',
        prefix: '/leading-slash/',
        awsRoleArn: 'arn:aws:iam::123456789012:role/VaultS3'
      }).success
    ).toBe(false);

    expect(
      scheduleUpdateSchema.safeParse({
        enabled: true,
        cronExpression: 'bad cron expr here !',
        timezone: 'UTC'
      }).success
    ).toBe(false);

    expect(
      scheduleUpdateSchema.safeParse({
        enabled: true,
        cronExpression: '0 2 * * *',
        timezone: 'America/New_York'
      }).success
    ).toBe(true);
  });

  it('enforces FIT JWT exp claim, max length, and HTTPS-only siteUrl', async () => {
    const verifier = new FitVerifier({
      keyOrResolver: TEST_SECRET,
      expectedAppId: TEST_APP_ID
    });

    const noExp = await signFit('no-exp-tenant', { exp: false });
    await expect(verifier.verifyToken(noExp)).rejects.toBeInstanceOf(FitAuthError);

    const hugeToken = 'a'.repeat(9000);
    await expect(verifier.verifyToken(hugeToken)).rejects.toThrow(/maximum length/i);

    const httpSite = await signFit('http-site-tenant', { siteUrl: 'http://evil.example' });
    const auth = await verifier.verifyToken(httpSite);
    expect(auth.siteUrl).toBe('https://http-site-tenant.atlassian.net');

    expect(() =>
      new FitVerifier({
        jwksUrl: 'http://insecure.atlassian.net/.well-known/jwks.json',
        expectedAppId: TEST_APP_ID
      })
    ).toThrow(/HTTPS/i);
  });

  it('blocks expanded SSRF vectors (credentials, reserved IPv4/IPv6, hex-mapped IPv6)', () => {
    const blocked = [
      'https://user:pass@hooks.slack.com/services/a/b/c',
      'https://169.254.169.254/latest/meta-data/',
      'https://198.18.0.1/hook',
      'https://224.0.0.1/hook',
      'https://[::ffff:7f00:1]/hook',
      'https://[ff02::1]/hook',
      'https://[2001:db8::1]/hook',
      'https://metadata/computeMetadata/v1/',
      'http://hooks.slack.com/services/a/b/c'
    ];
    for (const url of blocked) {
      expect(() => validateWebhookUrl(url, false)).toThrow();
    }
    expect(validateWebhookUrl('https://hooks.slack.com/services/T1/B1/X1', false).hostname).toBe(
      'hooks.slack.com'
    );
  });

  it('prevents Jira Authorization header exfiltration and SSRF to untrusted origins', async () => {
    const client = new JiraV3Client({
      baseUrl: 'https://acme.atlassian.net',
      getAuthHeader: () => 'Bearer super-secret-jira-token',
      fetchImpl: async () => {
        throw new Error('Should never execute fetch for untrusted origin');
      }
    });

    await expect(
      client.downloadAttachmentStream('http://169.254.169.254/latest/meta-data/iam/security-credentials/')
    ).rejects.toThrow(/untrusted origin/i);

    await expect(
      client.downloadAttachmentStream('https://attacker.example/steal-token')
    ).rejects.toThrow(/untrusted origin/i);
  });

  it('rejects non-HTTPS or off-domain R2 endpoints and Azure SAS URLs', () => {
    expect(
      () =>
        new CloudflareR2Adapter({
          bucketName: 'my-bucket',
          accountId: '0123456789abcdef',
          accessKeyId: 'key12345678',
          secretAccessKey: 'secret12345678901234',
          endpoint: 'https://169.254.169.254/'
        })
    ).toThrow(/r2\.cloudflarestorage\.com/i);

    expect(
      () =>
        new AzureBlobAdapter({
          bucketName: 'my-container',
          credentials: {
            sasUrl: 'https://evil.example/container?sv=2024-01-01&sig=abc'
          }
        })
    ).toThrow(/blob\.core\.windows\.net/i);
  });

  it('blocks dry-run execute scope tampering, double execution, and invalid path params', async () => {
    const repo = new InMemoryRepository();
    const storage = new MemoryStorageAdapter({ bucketName: 'sec-bucket' });
    const fakeJira = {
      getIssueTypes: async () => [{ id: '1', name: 'Story', subtask: false }],
      getFields: async () => [],
      getProjects: async () => [{ id: '1', key: 'CORE', name: 'Core' }],
      getIssue: async () => ({
        id: '1',
        key: 'CORE-1',
        fields: { project: { key: 'CORE' }, issuetype: { name: 'Story' }, summary: 'Live' }
      }),
      getUser: async () => null,
      updateIssue: async () => undefined,
      createIssue: async () => ({ id: '2', key: 'CORE-2' })
    } as unknown as JiraV3Client;

    const app = await buildServer({
      config: loadConfig({
        NODE_ENV: 'production',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        FORGE_APP_ID: TEST_APP_ID,
        VAULTS3_AWS_ACCOUNT_ID: '123456789012',
        LOG_LEVEL: 'silent'
      }),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      resolveStorageAdapter: () => storage,
      resolveJiraClient: () => fakeJira
    });

    const token = await signFit('sec-tenant');
    const authHeaders = { authorization: `Bearer ${token}` };

    // Production CORS fails closed when CORS_ORIGINS is empty
    const preflight = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://evil.example' }
    });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();

    // Unknown route returns clean JSON 404 without reflecting path
    const notFound = await app.inject({ method: 'GET', url: '/nope/<script>alert(1)</script>' });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.body).not.toContain('<script>');

    // Invalid path param rejected with 400
    const badId = await app.inject({
      method: 'GET',
      url: '/api/v1/runs/bad!id$param',
      headers: authHeaders
    });
    expect(badId.statusCode).toBe(400);

    // Connect storage + seed snapshot
    await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: authHeaders,
      payload: {
        provider: 'aws_s3',
        bucketName: 'sec-bucket',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::123456789012:role/VaultS3'
      }
    });

    const tenant = await repo.getTenantByCloudId('sec-tenant');
    const run = await repo.createBackupRun(tenant!.id, { triggerType: 'manual', status: 'completed' });
    const snapDir = `vaults3-jira/snapshots/2026-12-25_${run.id}/`;
    const issuesBuf = gzipSync(Buffer.from('{"id":"1","key":"CORE-1","fields":{"summary":"Safe"}}\n', 'utf8'));
    const manifestKey = `${snapDir}manifest.json`;
    const manifest: SnapshotManifest = {
      schemaVersion: '1.0',
      runId: run.id,
      cloudId: 'sec-tenant',
      siteUrl: 'https://acme.atlassian.net',
      triggerType: 'manual',
      startedAt: '2026-12-25T02:00:00.000Z',
      completedAt: '2026-12-25T02:01:00.000Z',
      prefix: 'vaults3-jira/',
      snapshotDir: snapDir,
      projectsCount: 1,
      issuesCount: 1,
      attachmentsNewCount: 0,
      attachmentsDedupedCount: 0,
      bytesUploaded: issuesBuf.byteLength,
      metadataFiles: {
        projects: `${snapDir}metadata/projects.json`,
        fields: `${snapDir}metadata/fields.json`,
        issuetypes: `${snapDir}metadata/issuetypes.json`,
        boardsSprints: `${snapDir}metadata/boards_sprints.json`
      },
      metadataChecksums: {},
      projects: [
        {
          projectKey: 'CORE',
          issueCount: 1,
          commentCount: 0,
          worklogCount: 0,
          changelogCount: 0,
          attachmentCount: 0,
          files: {
            issues: `${snapDir}projects/CORE/issues.jsonl.gz`,
            comments: `${snapDir}projects/CORE/comments.jsonl.gz`,
            worklogs: `${snapDir}projects/CORE/worklogs.jsonl.gz`,
            changelogs: `${snapDir}projects/CORE/changelogs.jsonl.gz`,
            attachmentsIndex: `${snapDir}projects/CORE/attachments_index.json`
          },
          checksums: {
            [`${snapDir}projects/CORE/issues.jsonl.gz`]: sha256Hex(issuesBuf)
          }
        }
      ]
    };
    await storage.putObject(`${snapDir}projects/CORE/issues.jsonl.gz`, issuesBuf, 'application/gzip');
    await storage.putObject(manifestKey, JSON.stringify(manifest), 'application/json');
    await repo.updateBackupRun(tenant!.id, run.id, {
      s3ManifestKey: manifestKey,
      manifestSha256: sha256Hex(JSON.stringify(manifest))
    });

    // Reject SSRF webhook at creation time
    const ssrfAlert = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts',
      headers: authHeaders,
      payload: {
        channelType: 'webhook',
        target: 'https://169.254.169.254/latest/meta-data/'
      }
    });
    expect(ssrfAlert.statusCode).toBe(400);

    // Reject overly long search query
    const longSearch = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/${run.id}/search?q=${'x'.repeat(300)}`,
      headers: authHeaders
    });
    expect(longSearch.statusCode).toBe(400);

    // Create dry-run for CORE-1
    const dryRunRes = await app.inject({
      method: 'POST',
      url: '/api/v1/restores/dry-run',
      headers: authHeaders,
      payload: {
        sourceRunId: run.id,
        scopeType: 'single_issue',
        issueKey: 'CORE-1'
      }
    });
    expect(dryRunRes.statusCode).toBe(200);
    const dryRunId = (dryRunRes.json() as { job: { id: string } }).job.id;

    // Attempt to override targetIssueKey on execute (strict schema rejects post-dry-run scope tampering)
    const tamperRes = await app.inject({
      method: 'POST',
      url: `/api/v1/restores/${dryRunId}/execute`,
      headers: authHeaders,
      payload: {
        dryRunConfirmed: true,
        targetIssueKey: 'OTHER-999'
      }
    });
    expect(tamperRes.statusCode).toBe(400);

    // First valid execute succeeds, second concurrent/repeat execute returns 409
    const [exec1, exec2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/restores/${dryRunId}/execute`,
        headers: authHeaders,
        payload: { dryRunConfirmed: true }
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/restores/${dryRunId}/execute`,
        headers: authHeaders,
        payload: { dryRunConfirmed: true }
      })
    ]);
    const codes = [exec1.statusCode, exec2.statusCode].sort();
    expect(codes).toEqual([200, 409]);

    // Global error handler hides internal stack traces on unexpected errors
    const origGet = repo.getBackupRun.bind(repo);
    repo.getBackupRun = async () => {
      throw new Error('SECRET_DB_PASSWORD_LEAK');
    };
    const errRes = await app.inject({
      method: 'GET',
      url: `/api/v1/runs/${run.id}`,
      headers: authHeaders
    });
    repo.getBackupRun = origGet;
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).not.toContain('SECRET_DB_PASSWORD_LEAK');
    expect(errRes.json()).toMatchObject({ error: 'internal_error' });

    await app.close();
  });

  it('rejects path traversal artifact keys during integrity verification and snapshot browsing', async () => {
    const storage = new MemoryStorageAdapter();
    const manifestKey = 'vaults3-jira/snapshots/s1/manifest.json';
    const manifest = {
      schemaVersion: '1.0',
      runId: 'run-1',
      cloudId: 'c1',
      siteUrl: 'https://acme.atlassian.net',
      triggerType: 'manual',
      startedAt: '2026-12-25T00:00:00Z',
      completedAt: '2026-12-25T00:01:00Z',
      prefix: 'vaults3-jira/',
      snapshotDir: 'vaults3-jira/snapshots/s1/',
      projectsCount: 1,
      issuesCount: 0,
      attachmentsNewCount: 0,
      attachmentsDedupedCount: 0,
      bytesUploaded: 0,
      metadataFiles: { projects: '', fields: '', issuetypes: '', boardsSprints: '' },
      metadataChecksums: { '../../other-tenant/secret.json': 'a'.repeat(64) },
      projects: [{ projectKey: '../../etc', issueCount: 0, commentCount: 0, worklogCount: 0, changelogCount: 0, attachmentCount: 0, files: { issues: '', comments: '', worklogs: '', changelogs: '', attachmentsIndex: '' }, checksums: {} }]
    };
    const manifestJson = JSON.stringify(manifest);
    await storage.putObject(manifestKey, manifestJson, 'application/json');

    const verifier = new SnapshotIntegrityVerifier();
    const result = await verifier.verifySnapshot(storage, {
      runId: 'run-1',
      manifestKey,
      expectedManifestSha256: sha256Hex(manifestJson)
    });
    expect(result.verified).toBe(false);
    expect(result.missingFiles).toContain('../../other-tenant/secret.json');

    const browser = new SnapshotBrowserService();
    const searchRes = await browser.searchIssues(storage, { manifestKey });
    expect(searchRes.totalScanned).toBe(0);
  });

  it('preserves partial status in worker when backup warnings occur', async () => {
    const repo = new InMemoryRepository();
    const tenant = await repo.ensureTenant({ cloudId: 'partial-c', siteUrl: 'https://p.atlassian.net' });
    await repo.upsertStorageConnection(tenant.id, {
      provider: 'aws_s3',
      bucketName: 'partial-bucket',
      region: 'us-east-1',
      prefix: 'vaults3-jira/',
      awsRoleArn: 'arn:aws:iam::123456789012:role/VaultS3'
    });
    const run = await repo.createBackupRun(tenant.id, { triggerType: 'manual', status: 'queued' });

    const mockJira = {
      getProjects: async () => [{ id: '1', key: 'CORE', name: 'Core' }],
      getIssueTypes: async () => [],
      getFields: async () => [],
      getPriorities: async () => [],
      getStatuses: async () => [],
      getResolutions: async () => [],
      getIssueLinkTypes: async () => [],
      getBoards: async () => [],
      getSprints: async () => [],
      approximateCount: async () => 1,
      searchIssueIds: async () => ['100'],
      bulkFetchIssues: async () => [
        {
          id: '100',
          key: 'CORE-1',
          fields: {
            project: { key: 'CORE' },
            summary: 'With failing attachment',
            attachment: [{ id: 'att-1', filename: 'f.pdf', mimeType: 'application/pdf', size: 10, content: 'https://acme.atlassian.net/att/1' }]
          }
        }
      ],
      downloadAttachmentStream: async () => {
        throw new Error('HTTP 500');
      }
    } as unknown as JiraV3Client;

    const updated = await processBackupRunJob(
      {
        repository: repo,
        masterEncryptionKey: MASTER_KEY,
        alertDispatcher: new AlertDispatcher({ masterEncryptionKey: MASTER_KEY }),
        resolveStorageAdapter: () => new MemoryStorageAdapter(),
        resolveJiraClient: () => mockJira
      },
      {
        tenantId: tenant.id,
        cloudId: tenant.cloudId,
        siteUrl: tenant.siteUrl,
        runId: run.id,
        triggerType: 'manual',
        actorAccountId: 'acc-1'
      }
    );

    expect(updated?.status).toBe('partial');
    expect(updated?.errorSummary).toContain('warning');
  });
});
