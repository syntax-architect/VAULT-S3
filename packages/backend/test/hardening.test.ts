import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { sha256Hex, type SnapshotManifest } from '@vaults3/shared';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FitVerifier } from '../src/auth/fit-verifier.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';
import { SlidingWindowRateLimiter } from '../src/middleware/rate-limit.js';

const TEST_SECRET = new TextEncoder().encode('hardening-fit-secret-key-must-be-32bytes!!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/hardening-vaults3';
const MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signFit(cloudId: string, siteUrl = 'https://acme.atlassian.net'): Promise<string> {
  return new SignJWT({
    app: { id: TEST_APP_ID },
    context: { cloudId, siteUrl, accountId: `admin-${cloudId}` }
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setAudience(TEST_APP_ID)
    .setExpirationTime('15m')
    .sign(TEST_SECRET);
}

function makeTestConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    MASTER_ENCRYPTION_KEY: MASTER_KEY,
    VAULTS3_AWS_ACCOUNT_ID: '123456789012',
    FORGE_APP_ID: TEST_APP_ID,
    ...overrides
  });
}

describe('VaultS3 v3 Hardening, Security & Integrity', () => {
  it('sets strict security headers and propagates/generates X-Request-Id', async () => {
    const app = await buildServer({
      config: makeTestConfig(),
      repository: new InMemoryRepository(),
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID })
    });

    const resAuto = await app.inject({ method: 'GET', url: '/healthz' });
    expect(resAuto.statusCode).toBe(200);
    expect(resAuto.headers['x-content-type-options']).toBe('nosniff');
    expect(resAuto.headers['x-frame-options']).toBe('DENY');
    expect(resAuto.headers['referrer-policy']).toBe('no-referrer');
    expect(resAuto.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(resAuto.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=(), payment=()');
    expect(resAuto.headers['strict-transport-security']).toBeUndefined();
    expect(typeof resAuto.headers['x-request-id']).toBe('string');
    expect((resAuto.headers['x-request-id'] as string).length).toBeGreaterThan(8);

    const resCustom = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'trace-req-42' }
    });
    expect(resCustom.headers['x-request-id']).toBe('trace-req-42');

    await app.close();

    // Verify HSTS is enabled strictly in production mode
    const prodApp = await buildServer({
      config: makeTestConfig({ NODE_ENV: 'production' }),
      repository: new InMemoryRepository(),
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID })
    });
    const prodRes = await prodApp.inject({ method: 'GET', url: '/healthz' });
    expect(prodRes.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains; preload');
    expect(prodRes.headers['content-security-policy']).toContain("default-src 'none'");
    expect(prodRes.headers['cross-origin-opener-policy']).toBe('same-origin');
    await prodApp.close();
  });

  it('serves /readyz 200 when healthy and 503 degraded without leaking errors', async () => {
    const repo = new InMemoryRepository();
    const app = await buildServer({
      config: makeTestConfig(),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID })
    });

    const okRes = await app.inject({ method: 'GET', url: '/readyz' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({
      status: 'ok',
      storageMode: 'memory',
      queueMode: 'inline'
    });

    // Simulate DB outage — must return 503 without leaking credentials or stack traces
    const spy = vi.spyOn(repo, 'listTenants').mockRejectedValueOnce(new Error('postgres://secret@db:5432 refused'));
    const failRes = await app.inject({ method: 'GET', url: '/readyz' });
    expect(failRes.statusCode).toBe(503);
    expect(failRes.json()).toMatchObject({ status: 'degraded' });
    expect(failRes.body).not.toContain('secret');
    expect(failRes.body).not.toContain('postgres://');
    spy.mockRestore();

    await app.close();
  });

  it('enforces per-tenant sliding-window rate limits with 429 and Retry-After', async () => {
    const app = await buildServer({
      config: makeTestConfig(),
      repository: new InMemoryRepository(),
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      rateLimit: {
        enabled: true,
        windowMs: 60_000,
        generalMaxRequests: 5,
        heavyMaxRequests: 2
      }
    });

    const tokenA = await signFit('rl-tenant-a');
    const tokenB = await signFit('rl-tenant-b');
    const headersA = { authorization: `Bearer ${tokenA}` };
    const headersB = { authorization: `Bearer ${tokenB}` };

    // Heavy route allows 2 requests, then returns 429 + Retry-After
    const pdf1 = await app.inject({ method: 'GET', url: '/api/v1/compliance/soc2-pdf', headers: headersA });
    const pdf2 = await app.inject({ method: 'GET', url: '/api/v1/compliance/soc2-pdf', headers: headersA });
    const pdf3 = await app.inject({ method: 'GET', url: '/api/v1/compliance/soc2-pdf', headers: headersA });
    expect(pdf1.statusCode).toBe(200);
    expect(pdf2.statusCode).toBe(200);
    expect(pdf3.statusCode).toBe(429);
    expect(Number(pdf3.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(pdf3.json()).toMatchObject({ error: 'rate_limit_exceeded' });

    // General bucket is still available for Tenant A up to 5 total requests
    const gen4 = await app.inject({ method: 'GET', url: '/api/v1/runs', headers: headersA });
    const gen5 = await app.inject({ method: 'GET', url: '/api/v1/runs', headers: headersA });
    const gen6 = await app.inject({ method: 'GET', url: '/api/v1/runs', headers: headersA });
    expect(gen4.statusCode).toBe(200);
    expect(gen5.statusCode).toBe(200);
    expect(gen6.statusCode).toBe(429);

    // Tenant B is completely isolated from Tenant A's burst
    const resB = await app.inject({ method: 'GET', url: '/api/v1/runs', headers: headersB });
    expect(resB.statusCode).toBe(200);

    await app.close();
  });

  it('bounds tracked keys in SlidingWindowRateLimiter memory map', () => {
    let now = 1_000_000;
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 5,
      windowMs: 1_000,
      maxKeys: 100,
      nowFn: () => now
    });

    for (let i = 0; i < 150; i += 1) {
      limiter.check(`tenant-${i}`);
    }
    expect(limiter.getTrackedKeyCount()).toBeLessThanOrEqual(100);

    now += 2_000;
    // Trigger periodic cleanup
    for (let i = 0; i < 256; i += 1) {
      limiter.check('active-tenant');
    }
    expect(limiter.getTrackedKeyCount()).toBe(1);
  });

  it('returns 409 Conflict when triggering a backup while another run is queued or running', async () => {
    const repo = new InMemoryRepository();
    const app = await buildServer({
      config: makeTestConfig(),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      resolveStorageAdapter: () => new MemoryStorageAdapter()
    });

    const token = await signFit('dup-guard-tenant');
    const authHeaders = { authorization: `Bearer ${token}` };

    await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: authHeaders,
      payload: {
        provider: 'aws_s3',
        bucketName: 'dup-guard-bucket',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::111122223333:role/VaultS3Role'
      }
    });

    const tenant = await repo.getTenantByCloudId('dup-guard-tenant');
    expect(tenant).not.toBeNull();

    const activeRun = await repo.createBackupRun(tenant!.id, {
      triggerType: 'manual',
      status: 'running'
    });

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/runs/trigger',
      headers: authHeaders,
      payload: { fullBackup: true }
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json()).toMatchObject({
      error: 'backup_already_running',
      activeRunId: activeRun.id
    });

    // Also blocks when queued
    await repo.updateBackupRun(tenant!.id, activeRun.id, { status: 'queued' });
    const queuedDupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/runs/trigger',
      headers: authHeaders,
      payload: { fullBackup: false }
    });
    expect(queuedDupRes.statusCode).toBe(409);
    expect(queuedDupRes.json()).toMatchObject({
      error: 'backup_already_running',
      activeRunId: activeRun.id
    });

    await app.close();
  });

  it('verifies snapshot integrity and catches tampered or missing objects', async () => {
    const repo = new InMemoryRepository();
    const storage = new MemoryStorageAdapter({ bucketName: 'integrity-bucket' });
    const app = await buildServer({
      config: makeTestConfig(),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      resolveStorageAdapter: () => storage
    });

    const tokenA = await signFit('integrity-tenant-a');
    const tokenB = await signFit('integrity-tenant-b');
    const headersA = { authorization: `Bearer ${tokenA}` };
    const headersB = { authorization: `Bearer ${tokenB}` };

    await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: headersA,
      payload: {
        provider: 'aws_s3',
        bucketName: 'integrity-bucket',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::111122223333:role/VaultS3Role'
      }
    });

    const tenantA = await repo.getTenantByCloudId('integrity-tenant-a');
    const run = await repo.createBackupRun(tenantA!.id, { triggerType: 'manual', status: 'completed' });

    const snapDir = `vaults3-jira/snapshots/2026-12-25_${run.id}/`;
    const projectsMetaKey = `${snapDir}metadata/projects.json`;
    const issuesKey = `${snapDir}projects/CORE/issues.jsonl.gz`;
    const manifestKey = `${snapDir}manifest.json`;

    const projectsBuf = Buffer.from(JSON.stringify({ projects: [{ key: 'CORE', name: 'Core' }] }), 'utf8');
    const issuesBuf = gzipSync(Buffer.from('{"id":"1","key":"CORE-1","fields":{"summary":"Clean"}}\n', 'utf8'));

    await storage.putObject(projectsMetaKey, projectsBuf, 'application/json');
    await storage.putObject(issuesKey, issuesBuf, 'application/gzip');

    const manifest: SnapshotManifest = {
      schemaVersion: '1.0',
      runId: run.id,
      cloudId: 'integrity-tenant-a',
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
      bytesUploaded: projectsBuf.byteLength + issuesBuf.byteLength,
      metadataFiles: {
        projects: projectsMetaKey,
        fields: `${snapDir}metadata/fields.json`,
        issuetypes: `${snapDir}metadata/issuetypes.json`,
        boardsSprints: `${snapDir}metadata/boards_sprints.json`
      },
      metadataChecksums: {
        [projectsMetaKey]: sha256Hex(projectsBuf)
      },
      projects: [
        {
          projectKey: 'CORE',
          projectName: 'Core',
          issueCount: 1,
          commentCount: 0,
          worklogCount: 0,
          changelogCount: 0,
          attachmentCount: 0,
          files: {
            issues: issuesKey,
            comments: `${snapDir}projects/CORE/comments.jsonl.gz`,
            worklogs: `${snapDir}projects/CORE/worklogs.jsonl.gz`,
            changelogs: `${snapDir}projects/CORE/changelogs.jsonl.gz`,
            attachmentsIndex: `${snapDir}projects/CORE/attachments_index.json`
          },
          checksums: {
            [issuesKey]: sha256Hex(issuesBuf)
          }
        }
      ]
    };

    const manifestJson = JSON.stringify(manifest, null, 2);
    const manifestSha256 = sha256Hex(manifestJson);
    await storage.putObject(manifestKey, manifestJson, 'application/json');

    await repo.updateBackupRun(tenantA!.id, run.id, {
      s3ManifestKey: manifestKey,
      manifestSha256,
      issuesCount: 1
    });

    // 1. Intact snapshot passes
    const intactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/snapshots/${run.id}/verify-integrity`,
      headers: headersA
    });
    expect(intactRes.statusCode).toBe(200);
    expect(intactRes.json()).toMatchObject({
      runId: run.id,
      verified: true,
      checkedFiles: 3,
      mismatchedFiles: [],
      missingFiles: [],
      manifestHashMatches: true
    });

    // 2. Cross-tenant verification blocked
    const crossTenantRes = await app.inject({
      method: 'POST',
      url: `/api/v1/snapshots/${run.id}/verify-integrity`,
      headers: headersB
    });
    expect(crossTenantRes.statusCode).toBe(404);

    // 3. Tamper with an S3 artifact — verifier detects exact mismatch
    await storage.putObject(issuesKey, Buffer.from('corrupted-payload', 'utf8'), 'application/gzip');
    const tamperedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/snapshots/${run.id}/verify-integrity`,
      headers: headersA
    });
    expect(tamperedRes.statusCode).toBe(200);
    const tamperedBody = tamperedRes.json() as {
      verified: boolean;
      manifestHashMatches: boolean;
      mismatchedFiles: Array<{ key: string }>;
    };
    expect(tamperedBody.verified).toBe(false);
    expect(tamperedBody.manifestHashMatches).toBe(true);
    expect(tamperedBody.mismatchedFiles).toHaveLength(1);
    expect(tamperedBody.mismatchedFiles[0]?.key).toBe(issuesKey);

    // 4. Audit log records both outcomes
    const auditLogs = await repo.listAuditLogs(tenantA!.id, 20);
    const actions = auditLogs.map((l) => l.action);
    expect(actions).toContain('snapshot.integrity_verified');
    expect(actions).toContain('snapshot.integrity_failed');

    // 5. Tamper with manifest.json itself
    await storage.putObject(manifestKey, manifestJson + '\n', 'application/json');
    const tamperedManifestRes = await app.inject({
      method: 'POST',
      url: `/api/v1/snapshots/${run.id}/verify-integrity`,
      headers: headersA
    });
    expect(tamperedManifestRes.json()).toMatchObject({
      verified: false,
      manifestHashMatches: false
    });

    await app.close();
  });
});
