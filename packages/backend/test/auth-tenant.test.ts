import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { FitAuthError, FitVerifier } from '../src/auth/fit-verifier.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const TEST_SECRET = new TextEncoder().encode('super-secret-fit-test-signing-key-32bytes!!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/test-vaults3-app';
const TEST_MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signTestFit(params: {
  cloudId?: string;
  siteUrl?: string;
  accountId?: string;
  appId?: string;
  expiresIn?: string;
  secret?: Uint8Array;
}): Promise<string> {
  const jwt = new SignJWT({
    app: { id: params.appId ?? TEST_APP_ID },
    context: {
      ...(params.cloudId !== undefined ? { cloudId: params.cloudId } : {}),
      siteUrl: params.siteUrl ?? 'https://acme.atlassian.net',
      accountId: params.accountId ?? 'acc-admin-1'
    }
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setAudience(params.appId ?? TEST_APP_ID)
    .setExpirationTime(params.expiresIn ?? '10m');

  return jwt.sign(params.secret ?? TEST_SECRET);
}

describe('FIT JWT verifier', () => {
  const verifier = new FitVerifier({
    keyOrResolver: TEST_SECRET,
    expectedAppId: TEST_APP_ID
  });

  it('verifies a valid FIT token and extracts cloudId, siteUrl, accountId', async () => {
    const token = await signTestFit({
      cloudId: 'cloud-alpha-111',
      siteUrl: 'https://alpha.atlassian.net',
      accountId: 'account-alpha'
    });

    const auth = await verifier.verifyHeader(`Bearer ${token}`);
    expect(auth.cloudId).toBe('cloud-alpha-111');
    expect(auth.siteUrl).toBe('https://alpha.atlassian.net');
    expect(auth.accountId).toBe('account-alpha');
    expect(auth.appId).toBe(TEST_APP_ID);
  });

  it('rejects missing or malformed Authorization header with 401 FitAuthError', async () => {
    await expect(verifier.verifyHeader(undefined)).rejects.toBeInstanceOf(FitAuthError);
    await expect(verifier.verifyHeader('Basic abc123')).rejects.toBeInstanceOf(FitAuthError);
    await expect(verifier.verifyHeader('Bearer ')).rejects.toBeInstanceOf(FitAuthError);
  });

  it('rejects expired FIT token', async () => {
    const token = await signTestFit({
      cloudId: 'cloud-expired',
      expiresIn: '-1m'
    });
    await expect(verifier.verifyToken(token)).rejects.toThrow(/expired/i);
  });

  it('rejects tampered signature', async () => {
    const wrongSecret = new TextEncoder().encode('wrong-secret-signing-key-value-32bytes!!!!');
    const token = await signTestFit({
      cloudId: 'cloud-tampered',
      secret: wrongSecret
    });
    await expect(verifier.verifyToken(token)).rejects.toThrow(/invalid/i);
  });

  it('rejects token missing cloudId claim', async () => {
    const token = await signTestFit({ cloudId: undefined });
    await expect(verifier.verifyToken(token)).rejects.toThrow(/cloudId/i);
  });

  it('rejects token with mismatched app ID / audience', async () => {
    const token = await signTestFit({
      cloudId: 'cloud-wrong-app',
      appId: 'ari:cloud:ecosystem::app/other-app'
    });
    await expect(verifier.verifyToken(token)).rejects.toBeInstanceOf(FitAuthError);
  });
});

describe('Strict cross-tenant isolation', () => {
  it('prevents Tenant B from reading, restoring, or deleting Tenant A resources', async () => {
    const repository = new InMemoryRepository();
    const fitVerifier = new FitVerifier({
      keyOrResolver: TEST_SECRET,
      expectedAppId: TEST_APP_ID
    });
    const config = loadConfig({
      NODE_ENV: 'test',
      MASTER_ENCRYPTION_KEY: TEST_MASTER_KEY,
      VAULTS3_AWS_ACCOUNT_ID: '123456789012',
      FORGE_APP_ID: TEST_APP_ID
    });

    const app = await buildServer({
      config,
      repository,
      fitVerifier,
      resolveStorageAdapter: () => new MemoryStorageAdapter()
    });

    const tokenA = await signTestFit({
      cloudId: 'tenant-cloud-a',
      siteUrl: 'https://tenant-a.atlassian.net',
      accountId: 'user-a'
    });
    const tokenB = await signTestFit({
      cloudId: 'tenant-cloud-b',
      siteUrl: 'https://tenant-b.atlassian.net',
      accountId: 'user-b'
    });

    // Tenant A connects storage, creates a backup run, dry-run job, and alert channel
    const connectA = await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        provider: 'aws_s3',
        bucketName: 'tenant-a-backups',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::111122223333:role/VaultS3BackupRole'
      }
    });
    expect(connectA.statusCode).toBe(200);

    const tenantA = await repository.getTenantByCloudId('tenant-cloud-a');
    expect(tenantA).not.toBeNull();
    const runA = await repository.createBackupRun(tenantA!.id, {
      triggerType: 'manual',
      status: 'completed'
    });
    await repository.updateBackupRun(tenantA!.id, runA.id, {
      s3ManifestKey: 'vaults3-jira/snapshots/s1/manifest.json',
      manifestSha256: 'abc123',
      issuesCount: 42
    });
    const dryRunA = await repository.createRestoreJob(tenantA!.id, {
      sourceRunId: runA.id,
      mode: 'dry_run',
      scopeType: 'single_issue',
      status: 'awaiting_confirmation',
      createdByAccountId: 'user-a'
    });

    const alertA = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        channelType: 'slack',
        target: 'https://hooks.slack.com/services/T000/B000/SECRET_A'
      }
    });
    expect(alertA.statusCode).toBe(201);
    const alertIdA = (alertA.json() as { channel: { id: string } }).channel.id;

    // Tenant B attempts cross-tenant reads & mutations
    const storageB = await app.inject({
      method: 'GET',
      url: '/api/v1/storage',
      headers: { authorization: `Bearer ${tokenB}` }
    });
    expect(storageB.statusCode).toBe(200);
    expect(storageB.json()).toEqual({ connection: null });

    const runFromB = await app.inject({
      method: 'GET',
      url: `/api/v1/runs/${runA.id}`,
      headers: { authorization: `Bearer ${tokenB}` }
    });
    expect(runFromB.statusCode).toBe(404);

    const runsListB = await app.inject({
      method: 'GET',
      url: '/api/v1/runs',
      headers: { authorization: `Bearer ${tokenB}` }
    });
    expect(runsListB.json()).toEqual({ runs: [] });

    const executeAFromB = await app.inject({
      method: 'POST',
      url: `/api/v1/restores/${dryRunA.id}/execute`,
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { dryRunConfirmed: true }
    });
    expect(executeAFromB.statusCode).toBe(404);

    const deleteAlertAFromB = await app.inject({
      method: 'DELETE',
      url: `/api/v1/alerts/${alertIdA}`,
      headers: { authorization: `Bearer ${tokenB}` }
    });
    expect(deleteAlertAFromB.statusCode).toBe(404);

    // Tenant A's alert still exists intact
    const alertsA = await app.inject({
      method: 'GET',
      url: '/api/v1/alerts',
      headers: { authorization: `Bearer ${tokenA}` }
    });
    expect((alertsA.json() as { channels: unknown[] }).channels).toHaveLength(1);

    await app.close();
  });
});
