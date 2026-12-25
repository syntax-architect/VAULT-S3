import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FitVerifier } from '../src/auth/fit-verifier.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';
import { JiraV3Client, type JiraFetchFn, type JiraFetchResponse } from '../src/jira/index.js';

const TEST_SECRET = new TextEncoder().encode('e2e-fit-secret-signing-key-must-be-32bytes!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/e2e-vaults3';
const MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signFit(cloudId: string, siteUrl: string): Promise<string> {
  return new SignJWT({
    app: { id: TEST_APP_ID },
    context: { cloudId, siteUrl, accountId: 'admin-e2e' }
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setAudience(TEST_APP_ID)
    .setExpirationTime('15m')
    .sign(TEST_SECRET);
}

function jsonResponse(body: unknown, status = 200): JiraFetchResponse {
  const raw = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => raw,
    arrayBuffer: async () => Buffer.from(raw, 'utf8').buffer
  };
}

function createMockJiraClient(siteUrl: string): JiraV3Client {
  const mockFetch: JiraFetchFn = async (url, init) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (path === '/rest/api/3/project/search') {
      return jsonResponse({ values: [{ id: '1', key: 'CORE', name: 'Core' }], isLast: true });
    }
    if (path === '/rest/api/3/issuetype') {
      return jsonResponse([{ id: '10001', name: 'Task', subtask: false }]);
    }
    if (path === '/rest/api/3/field') {
      return jsonResponse([{ id: 'summary', name: 'Summary', custom: false }]);
    }
    if (path === '/rest/api/3/priority') {
      return jsonResponse([{ id: '3', name: 'Medium' }]);
    }
    if (path === '/rest/api/3/status') {
      return jsonResponse([{ id: '1', name: 'To Do' }]);
    }
    if (path === '/rest/api/3/resolution') {
      return jsonResponse([]);
    }
    if (path === '/rest/api/3/issueLinkType') {
      return jsonResponse({ issueLinkTypes: [] });
    }
    if (path === '/rest/agile/1.0/board') {
      return jsonResponse({ values: [], isLast: true });
    }
    if (path === '/rest/api/3/search/approximate-count' && method === 'POST') {
      return jsonResponse({ count: 1 });
    }
    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      return jsonResponse({ issues: [{ id: '101' }] });
    }
    if (path === '/rest/api/3/issue/bulkfetch' && method === 'POST') {
      return jsonResponse({
        issues: [
          {
            id: '101',
            key: 'CORE-1',
            fields: {
              project: { id: '1', key: 'CORE', name: 'Core' },
              issuetype: { id: '10001', name: 'Task', subtask: false },
              summary: 'Recoverable production issue',
              description: {
                type: 'doc',
                version: 1,
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }]
              },
              status: { id: '1', name: 'To Do' },
              priority: { id: '3', name: 'Medium' },
              labels: ['critical'],
              updated: '2026-12-24T12:00:00.000Z',
              comment: { comments: [], total: 0 },
              worklog: { worklogs: [], total: 0 },
              attachment: []
            },
            changelog: { histories: [], total: 0 }
          }
        ]
      });
    }
    if (path === '/rest/api/3/issue/CORE-1' && method === 'GET') {
      // Live issue was accidentally overwritten — dry-run diff should flag update!
      return jsonResponse({
        id: '101',
        key: 'CORE-1',
        fields: {
          project: { id: '1', key: 'CORE', name: 'Core' },
          issuetype: { id: '10001', name: 'Task', subtask: false },
          summary: 'Accidentally wiped summary',
          description: null,
          status: { id: '1', name: 'To Do' },
          priority: { id: '3', name: 'Medium' },
          labels: [],
          updated: '2026-12-25T10:00:00.000Z'
        }
      });
    }
    if (path === '/rest/api/3/issue/CORE-1' && method === 'PUT') {
      return jsonResponse({}, 204);
    }
    if (path === '/rest/api/3/issue' && method === 'POST') {
      return jsonResponse({ id: '202', key: 'CORE-2' }, 201);
    }

    return jsonResponse({}, 200);
  };

  return new JiraV3Client({
    baseUrl: siteUrl,
    getAuthHeader: () => 'Bearer mock-jira-token',
    fetchImpl: mockFetch,
    sleepFn: async () => undefined
  });
}

describe('VaultS3 Backend API End-to-End', () => {
  it('completes onboarding -> connect -> verify -> backup -> search -> dry-run -> execute -> alerts -> SOC 2 PDF', async () => {
    const repository = new InMemoryRepository();
    const memoryStorage = new MemoryStorageAdapter({
      bucketName: 'acme-jira-byos',
      prefix: 'vaults3-jira/',
      encryptionEnabled: true,
      versioningEnabled: true
    });
    const mockAlertFetch = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));

    const config = loadConfig({
      NODE_ENV: 'test',
      MASTER_ENCRYPTION_KEY: MASTER_KEY,
      VAULTS3_AWS_ACCOUNT_ID: '123456789012',
      FORGE_APP_ID: TEST_APP_ID
    });

    const app = await buildServer({
      config,
      repository,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      resolveStorageAdapter: () => memoryStorage,
      resolveJiraClient: ({ siteUrl }) => createMockJiraClient(siteUrl),
      fetchImpl: mockAlertFetch
    });

    // 1. Unauthenticated /healthz works; /api/v1/* rejects missing JWT
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: 'ok', queueMode: 'inline' });

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/tenant/overview' });
    expect(unauth.statusCode).toBe(401);

    const token = await signFit('cloud-e2e-1', 'https://acme.atlassian.net');
    const authHeaders = { authorization: `Bearer ${token}` };

    // 2. Onboarding links generate unique ExternalId + CloudFormation URL
    const onboarding = await app.inject({
      method: 'GET',
      url: '/api/v1/storage/onboarding-links?bucketName=acme-jira-byos&region=us-west-2',
      headers: authHeaders
    });
    expect(onboarding.statusCode).toBe(200);
    const onboardingBody = onboarding.json() as { externalId: string; awsCloudFormationUrl: string };
    expect(onboardingBody.externalId.startsWith('vs3_')).toBe(true);
    expect(onboardingBody.awsCloudFormationUrl).toContain('console.aws.amazon.com/cloudformation');
    expect(onboardingBody.awsCloudFormationUrl).toContain(onboardingBody.externalId);

    // 3. Reject static AWS keys on aws_s3 connect (strict schema)
    const badConnect = await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: authHeaders,
      payload: {
        provider: 'aws_s3',
        bucketName: 'acme-jira-byos',
        region: 'us-west-2',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::987654321098:role/VaultS3Role',
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE'
      }
    });
    expect(badConnect.statusCode).toBe(400);

    // 4. Connect valid AWS S3 IAM Role
    const connect = await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: authHeaders,
      payload: {
        provider: 'aws_s3',
        bucketName: 'acme-jira-byos',
        region: 'us-west-2',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::987654321098:role/VaultS3Role'
      }
    });
    expect(connect.statusCode).toBe(200);
    expect(connect.json()).not.toHaveProperty('connection.encryptedSecretBlob');

    // 5. Verify storage connection
    const verify = await app.inject({
      method: 'POST',
      url: '/api/v1/storage/verify',
      headers: authHeaders
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json()).toMatchObject({
      verification: {
        encryptionVerified: true,
        versioningVerified: true,
        writeVerified: true,
        noDeleteConfirmed: true
      }
    });

    // 6. Update schedule
    const schedule = await app.inject({
      method: 'PUT',
      url: '/api/v1/schedules',
      headers: authHeaders,
      payload: {
        enabled: true,
        cronExpression: '0 2 * * *',
        timezone: 'UTC',
        projectFilter: ['CORE'],
        includeAttachments: true,
        anomalyDropThresholdPct: 5
      }
    });
    expect(schedule.statusCode).toBe(200);

    // 7. Trigger manual backup
    const trigger = await app.inject({
      method: 'POST',
      url: '/api/v1/runs/trigger',
      headers: authHeaders,
      payload: { fullBackup: true }
    });
    expect(trigger.statusCode).toBe(200);
    const run = (trigger.json() as { run: { id: string; status: string; issuesCount: number; manifestSha256: string } }).run;
    expect(run.status).toBe('completed');
    expect(run.issuesCount).toBe(1);
    expect(run.manifestSha256).toMatch(/^[a-f0-9]{64}$/);

    // 8. Overview KPIs
    const overview = await app.inject({
      method: 'GET',
      url: '/api/v1/tenant/overview',
      headers: authHeaders
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({
      storageConnected: true,
      storageVerified: true,
      kpis: {
        lastBackupStatus: 'completed',
        totalProtectedIssues: 1,
        health30dPct: 100
      }
    });

    // 9. Snapshot manifest & live search
    const manifestRes = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/${run.id}/manifest`,
      headers: authHeaders
    });
    expect(manifestRes.statusCode).toBe(200);

    const searchRes = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/${run.id}/search?q=Recoverable&project=CORE`,
      headers: authHeaders
    });
    expect(searchRes.statusCode).toBe(200);
    expect((searchRes.json() as { totalMatched: number; results: Array<{ key: string }> }).totalMatched).toBe(1);
    expect((searchRes.json() as { results: Array<{ key: string }> }).results[0]?.key).toBe('CORE-1');

    // 10. Dry-Run Restore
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
    const dryRunPayload = dryRunRes.json() as {
      job: { id: string; status: string };
      report: { summary: { toUpdate: number; estimatedApiWrites: number } };
    };
    expect(dryRunPayload.job.status).toBe('awaiting_confirmation');
    expect(dryRunPayload.report.summary.toUpdate).toBe(1);
    expect(dryRunPayload.report.summary.estimatedApiWrites).toBeGreaterThan(0);

    // 11. Execute REJECTED without dryRunConfirmed: true
    const unconfirmedExec = await app.inject({
      method: 'POST',
      url: `/api/v1/restores/${dryRunPayload.job.id}/execute`,
      headers: authHeaders,
      payload: { dryRunConfirmed: false }
    });
    expect(unconfirmedExec.statusCode).toBe(400);

    // 12. Execute SUCCEEDS with dryRunConfirmed: true
    const confirmedExec = await app.inject({
      method: 'POST',
      url: `/api/v1/restores/${dryRunPayload.job.id}/execute`,
      headers: authHeaders,
      payload: { dryRunConfirmed: true }
    });
    expect(confirmedExec.statusCode).toBe(200);
    expect((confirmedExec.json() as { result: { status: string; itemsRestored: number } }).result.status).toBe('completed');

    // 13. Re-executing already confirmed dry-run job returns 409 Conflict
    const repeatExec = await app.inject({
      method: 'POST',
      url: `/api/v1/restores/${dryRunPayload.job.id}/execute`,
      headers: authHeaders,
      payload: { dryRunConfirmed: true }
    });
    expect(repeatExec.statusCode).toBe(409);

    // 14. Alerts CRUD + Test dispatch
    const createAlert = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts',
      headers: authHeaders,
      payload: {
        channelType: 'slack',
        target: 'https://hooks.slack.com/services/T1/B1/TEST',
        notifyOnSuccess: true
      }
    });
    expect(createAlert.statusCode).toBe(201);
    const createdAlert = (createAlert.json() as { channel: { id: string; hasTarget: boolean } }).channel;
    expect(createdAlert.hasTarget).toBe(true);
    expect(createdAlert).not.toHaveProperty('targetEncrypted');

    const testAlert = await app.inject({
      method: 'POST',
      url: `/api/v1/alerts/${createdAlert.id}/test`,
      headers: authHeaders
    });
    expect(testAlert.statusCode).toBe(200);
    expect((testAlert.json() as { delivery: { delivered: boolean } }).delivery.delivered).toBe(true);
    expect(mockAlertFetch).toHaveBeenCalledTimes(1);

    const deleteAlert = await app.inject({
      method: 'DELETE',
      url: `/api/v1/alerts/${createdAlert.id}`,
      headers: authHeaders
    });
    expect(deleteAlert.statusCode).toBe(200);

    // 15. SOC 2 Verification PDF
    const pdfRes = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/soc2-pdf',
      headers: authHeaders
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toBe('application/pdf');
    expect(pdfRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // 16. Audit logs recorded cleanly
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: authHeaders
    });
    expect(auditRes.statusCode).toBe(200);
    const actions = (auditRes.json() as { logs: Array<{ action: string }> }).logs.map((l) => l.action);
    expect(actions).toContain('storage.connected');
    expect(actions).toContain('storage.verified');
    expect(actions).toContain('backup.completed');
    expect(actions).toContain('restore.executed');
    expect(actions).toContain('compliance.soc2_pdf_exported');

    await app.close();
  });
});
