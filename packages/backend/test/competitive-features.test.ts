import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { sha256Hex, type SnapshotManifest } from '@vaults3/shared';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FitVerifier } from '../src/auth/fit-verifier.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { AwsS3Adapter, MemoryStorageAdapter } from '../src/storage/index.js';
import { runBackup } from '../src/jira/backup-engine.js';
import { JiraApiError, type JiraV3Client } from '../src/jira/client.js';
import { buildCompliancePosture } from '../src/services/compliance-posture.js';
import { SnapshotBrowserService } from '../src/services/snapshot-browser.js';

const TEST_SECRET = new TextEncoder().encode('competitive-features-test-secret-32bytes!!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/competitive-vaults3';
const MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signFit(cloudId: string): Promise<string> {
  return new SignJWT({
    app: { id: TEST_APP_ID },
    context: { cloudId, siteUrl: 'https://acme.atlassian.net', accountId: `admin-${cloudId}` }
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setAudience(TEST_APP_ID)
    .setExpirationTime('15m')
    .sign(TEST_SECRET);
}

describe('VaultS3 Competitive Advantage Suite', () => {
  it('captures all 8 deep Jira configuration object types with SHA-256 checksums and tolerates partial config errors', async () => {
    const storage = new MemoryStorageAdapter();
    const mockClient = {
      getProjects: async () => [{ id: '1', key: 'CORE', name: 'Core' }],
      getIssueTypes: async () => [{ id: '1', name: 'Story', subtask: false }],
      getFields: async () => [{ id: 'customfield_10042', name: 'SLA Tier', custom: true }],
      getPriorities: async () => [],
      getStatuses: async () => [],
      getResolutions: async () => [],
      getIssueLinkTypes: async () => [],
      getBoards: async () => [{ id: 1, name: 'Core Board', type: 'scrum' }],
      getSprints: async () => [{ id: 10, name: 'Sprint 10', state: 'active' }],
      getWorkflows: async () => [{ id: { name: 'Engineering WF' }, transitions: [{ name: 'Done' }] }],
      getScreens: async () => [{ id: 101, name: 'CORE Screen' }],
      getScreenSchemes: async () => [{ id: 201, name: 'CORE Screen Scheme' }],
      getPermissionSchemes: async () => [{ id: 301, name: 'Default Scheme', permissions: [{ permission: 'BROWSE_PROJECTS' }] }],
      getNotificationSchemes: async () => {
        throw new JiraApiError('Forbidden', 403, '/rest/api/3/notificationscheme');
      },
      getFilters: async () => [{ id: '401', name: 'Open Bugs', jql: 'issuetype = Bug' }],
      getDashboards: async () => [{ id: '501', name: 'Exec Dashboard' }],
      getIssueSecuritySchemes: async () => [{ id: 601, name: 'Strict Sec Scheme' }],
      approximateCount: async () => 0,
      searchIssueIds: async () => [],
      bulkFetchIssues: async () => []
    } as unknown as JiraV3Client;

    const result = await runBackup({
      runId: 'run-deep-cfg',
      cloudId: 'c1',
      siteUrl: 'https://acme.atlassian.net',
      client: mockClient,
      storage,
      now: new Date('2026-12-25T02:00:00.000Z')
    });

    expect(result.manifest.schemaVersion).toBe('1.1');
    expect(result.manifest.configCounts).toMatchObject({
      workflows: 1,
      screens: 1,
      screenSchemes: 1,
      permissionSchemes: 1,
      notificationSchemes: 0,
      filters: 1,
      dashboards: 1,
      issueSecuritySchemes: 1,
      fields: 1,
      issueTypes: 1,
      boards: 1,
      sprints: 1
    });
    expect(result.manifest.metadataFiles.workflows).toBeDefined();
    expect(result.manifest.metadataFiles.permissionSchemes).toBeDefined();
    expect(result.manifest.metadataChecksums[result.manifest.metadataFiles.workflows!]).toMatch(/^[0-9a-f]{64}$/);
    // Notification scheme 403 was isolated gracefully without aborting or falsely degrading core backup
    expect(result.status).toBe('completed');
    expect(result.manifest.configCounts?.notificationSchemes).toBe(0);
  });

  it('compares two snapshots for issue changes & 13-category config drift, exports offline bundle, and enforces tenant isolation', async () => {
    const repo = new InMemoryRepository();
    const storage = new MemoryStorageAdapter({ bucketName: 'comp-bucket' });
    const app = await buildServer({
      config: loadConfig({
        NODE_ENV: 'test',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        FORGE_APP_ID: TEST_APP_ID,
        VAULTS3_AWS_ACCOUNT_ID: '123456789012',
        LOG_LEVEL: 'silent'
      }),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID }),
      resolveStorageAdapter: () => storage
    });

    const tokenA = await signFit('comp-tenant-a');
    const tokenB = await signFit('comp-tenant-b');
    const headersA = { authorization: `Bearer ${tokenA}` };
    const headersB = { authorization: `Bearer ${tokenB}` };

    await app.inject({
      method: 'POST',
      url: '/api/v1/storage/connect',
      headers: headersA,
      payload: {
        provider: 'aws_s3',
        bucketName: 'comp-bucket',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::123456789012:role/VaultS3'
      }
    });

    const tenantA = await repo.getTenantByCloudId('comp-tenant-a');
    const run1 = await repo.createBackupRun(tenantA!.id, { triggerType: 'scheduled', status: 'completed' });
    const run2 = await repo.createBackupRun(tenantA!.id, { triggerType: 'scheduled', status: 'completed' });

    const writeSnap = async (
      runId: string,
      ts: string,
      issues: object[],
      fields: object[],
      permSchemes: object[],
      workflows: object[]
    ) => {
      const dir = `vaults3-jira/snapshots/${ts}_${runId}/`;
      const issuesKey = `${dir}projects/CORE/issues.jsonl.gz`;
      const fieldsKey = `${dir}metadata/fields.json`;
      const permKey = `${dir}metadata/permission_schemes.json`;
      const wfKey = `${dir}metadata/workflows.json`;
      const projKey = `${dir}metadata/projects.json`;
      const manifestKey = `${dir}manifest.json`;

      const issuesGz = gzipSync(Buffer.from(issues.map((i) => JSON.stringify(i)).join('\n') + '\n', 'utf8'));
      const fieldsBuf = Buffer.from(JSON.stringify(fields));
      const permBuf = Buffer.from(JSON.stringify(permSchemes));
      const wfBuf = Buffer.from(JSON.stringify(workflows));
      const projBuf = Buffer.from(JSON.stringify({ projects: [{ id: '1', key: 'CORE', name: 'Core' }] }));

      await storage.putObject(issuesKey, issuesGz, 'application/gzip');
      await storage.putObject(fieldsKey, fieldsBuf, 'application/json');
      await storage.putObject(permKey, permBuf, 'application/json');
      await storage.putObject(wfKey, wfBuf, 'application/json');
      await storage.putObject(projKey, projBuf, 'application/json');

      const manifest: SnapshotManifest = {
        schemaVersion: '1.1',
        runId,
        cloudId: 'comp-tenant-a',
        siteUrl: 'https://acme.atlassian.net',
        triggerType: 'scheduled',
        startedAt: ts,
        completedAt: ts,
        prefix: 'vaults3-jira/',
        snapshotDir: dir,
        projectsCount: 1,
        issuesCount: issues.length,
        attachmentsNewCount: 1,
        attachmentsDedupedCount: 4,
        bytesUploaded: issuesGz.byteLength,
        metadataFiles: {
          projects: projKey,
          fields: fieldsKey,
          issuetypes: `${dir}metadata/issuetypes.json`,
          boardsSprints: `${dir}metadata/boards_sprints.json`,
          permissionSchemes: permKey,
          workflows: wfKey
        },
        metadataChecksums: {
          [fieldsKey]: sha256Hex(fieldsBuf),
          [permKey]: sha256Hex(permBuf),
          [wfKey]: sha256Hex(wfBuf)
        },
        projects: [
          {
            projectKey: 'CORE',
            issueCount: issues.length,
            commentCount: 0,
            worklogCount: 0,
            changelogCount: 0,
            attachmentCount: 0,
            files: {
              issues: issuesKey,
              comments: `${dir}projects/CORE/comments.jsonl.gz`,
              worklogs: `${dir}projects/CORE/worklogs.jsonl.gz`,
              changelogs: `${dir}projects/CORE/changelogs.jsonl.gz`,
              attachmentsIndex: `${dir}projects/CORE/attachments_index.json`
            },
            checksums: { [issuesKey]: sha256Hex(issuesGz) }
          }
        ]
      };
      const mJson = JSON.stringify(manifest);
      await storage.putObject(manifestKey, mJson, 'application/json');
      await repo.updateBackupRun(tenantA!.id, runId, {
        s3ManifestKey: manifestKey,
        manifestSha256: sha256Hex(mJson),
        issuesCount: issues.length,
        startedAt: ts,
        completedAt: ts
      });
    };

    await writeSnap(
      run1.id,
      '2026-12-24T02:00:00.000Z',
      [
        { key: 'CORE-1', fields: { project: { key: 'CORE' }, summary: 'Keep me', status: { name: 'To Do' } } },
        { key: 'CORE-2', fields: { project: { key: 'CORE' }, summary: 'Deleted issue', status: { name: 'Open' } } }
      ],
      [{ id: 'cf_1', name: 'SLA Tier' }],
      [{ id: 100, name: 'Default Perm', permissions: [{ perm: 'READ' }] }],
      [{ id: 'wf_1', name: 'Eng WF', steps: 3 }]
    );

    await writeSnap(
      run2.id,
      '2026-12-25T02:00:00.000Z',
      [
        { key: 'CORE-1', fields: { project: { key: 'CORE' }, summary: 'Updated title', status: { name: 'Done' } } },
        { key: 'CORE-3', fields: { project: { key: 'CORE' }, summary: 'Brand new', status: { name: 'To Do' } } }
      ],
      [],
      [{ id: 100, name: 'Default Perm', permissions: [{ perm: 'ADMIN' }] }],
      [{ id: 'wf_1', name: 'Eng WF', steps: 4 }]
    );

    // Compare snapshots
    const compareRes = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/compare?baseRunId=${run1.id}&targetRunId=${run2.id}`,
      headers: headersA
    });
    expect(compareRes.statusCode).toBe(200);
    const report = compareRes.json() as {
      summary: {
        issuesAdded: number;
        issuesRemoved: number;
        issuesModified: number;
        configRemoved: number;
        configModified: number;
        criticalDriftCount: number;
      };
      configDrift: Array<{ severity: string; category: string }>;
    };
    expect(report.summary.issuesAdded).toBe(1);
    expect(report.summary.issuesRemoved).toBe(1);
    expect(report.summary.issuesModified).toBe(1);
    expect(report.summary.configRemoved).toBe(1); // cf_1 removed
    expect(report.summary.configModified).toBe(2); // perm scheme + workflow
    expect(report.summary.criticalDriftCount).toBe(2); // perm scheme modified + field removed
    expect(report.configDrift[0]?.severity).toBe('critical');

    // Cross-tenant compare blocked
    const crossCompare = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/compare?baseRunId=${run1.id}&targetRunId=${run2.id}`,
      headers: headersB
    });
    expect(crossCompare.statusCode).toBe(404);

    // Offline recovery bundle export
    const exportRes = await app.inject({
      method: 'GET',
      url: `/api/v1/snapshots/${run2.id}/export-bundle`,
      headers: headersA
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-disposition']).toContain('attachment;');
    const bundle = exportRes.json() as {
      format: string;
      bundleSha256: string;
      configurations: { permissionSchemes?: unknown[]; workflows?: unknown[] };
    };
    expect(bundle.format).toBe('vaults3-offline-recovery-bundle');
    expect(bundle.bundleSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.configurations.permissionSchemes).toHaveLength(1);
    expect(bundle.configurations.workflows).toHaveLength(1);

    // Compliance posture endpoint
    const postureRes = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/posture',
      headers: headersA
    });
    expect(postureRes.statusCode).toBe(200);
    const posture = postureRes.json() as { overallScorePct: number; grade: string; controls: unknown[] };
    expect(posture.controls).toHaveLength(10);
    expect(posture.overallScorePct).toBeGreaterThanOrEqual(0);
    expect(['A+', 'A', 'B', 'C', 'D']).toContain(posture.grade);

    await app.close();
  });

  it('computes accurate compliance posture grades and RPO/RTO SLA metrics', () => {
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    const posture = buildCompliancePosture({
      storage: {
        id: 's1',
        tenantId: 't1',
        provider: 'aws_s3',
        bucketName: 'prod-bucket',
        region: 'us-east-1',
        prefix: 'vaults3-jira/',
        awsRoleArn: 'arn:aws:iam::123456789012:role/R',
        awsExternalId: 'vs3_ext_1234567890123456',
        encryptionVerified: true,
        versioningVerified: true,
        noDeleteConfirmed: true,
        lastVerifiedAt: '2026-12-25T10:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      schedule: {
        id: 'sch1',
        tenantId: 't1',
        enabled: true,
        cronExpression: '0 2 * * *',
        timezone: 'UTC',
        projectFilter: [],
        includeAttachments: true,
        anomalyDropThresholdPct: 5,
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      runs: [
        {
          id: 'r1',
          tenantId: 't1',
          triggerType: 'scheduled',
          status: 'completed',
          s3ManifestKey: 'k1',
          manifestSha256: 'a'.repeat(64),
          projectsCount: 2,
          issuesCount: 500,
          attachmentsNewCount: 10,
          attachmentsDedupedCount: 90,
          bytesUploaded: 1000,
          anomalyTriggered: false,
          startedAt: '2026-12-25T09:00:00.000Z',
          completedAt: '2026-12-25T09:06:00.000Z',
          createdAt: '2026-12-25T09:00:00.000Z'
        }
      ],
      restores: [
        {
          id: 'rst1',
          tenantId: 't1',
          sourceRunId: 'r1',
          mode: 'execute',
          scopeType: 'single_issue',
          dryRunConfirmed: true,
          status: 'completed',
          itemsRestored: 1,
          itemsFailed: 0,
          createdByAccountId: 'u1',
          createdAt: '2026-12-20T00:00:00.000Z',
          completedAt: '2026-12-20T00:01:00.000Z'
        }
      ],
      auditEventsCount: 12,
      nowMs: now
    });

    expect(posture.grade).toBe('A+');
    expect(posture.overallScorePct).toBe(100);
    expect(posture.rpoRto.measuredRpoHours).toBe(2.9);
    expect(posture.rpoRto.rpoCompliant).toBe(true);
    expect(posture.rpoRto.avgBackupDurationMinutes).toBe(6);
    expect(posture.rpoRto.daysSinceLastRestoreDrill).toBe(5);
    expect(posture.dedupSavingsPct).toBe(90);
  });

  it('probes S3 Object Lock (WORM) status and encryption algorithm in AwsS3Adapter.verifyConnection()', async () => {
    const adapter = new AwsS3Adapter({
      bucketName: 'worm-bucket',
      region: 'us-east-1',
      roleArn: 'arn:aws:iam::123456789012:role/VaultS3',
      externalId: 'vs3_valid_external_id_123456',
      stsAssumeRole: async () => ({
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'secret',
        sessionToken: 'token',
        expiration: new Date(Date.now() + 3600_000)
      }),
      s3ClientFactory: () => ({
        send: async (cmd: unknown) => {
          const name = (cmd as { constructor?: { name?: string } })?.constructor?.name;
          if (name === 'GetBucketEncryptionCommand') {
            return { ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: 'aws:kms' } }] } };
          }
          if (name === 'GetBucketVersioningCommand') {
            return { Status: 'Enabled' };
          }
          if (name === 'GetObjectLockConfigurationCommand') {
            return {
              ObjectLockConfiguration: {
                ObjectLockEnabled: 'Enabled',
                Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 90 } }
              }
            };
          }
          if (name === 'PutObjectCommand') {
            return { ETag: '"abc"' };
          }
          if (name === 'HeadObjectCommand') {
            return { ContentLength: 10, ETag: '"abc"' };
          }
          throw new Error(`Unexpected command: ${name}`);
        }
      })
    });

    const res = await adapter.verifyConnection();
    expect(res.encryptionVerified).toBe(true);
    expect(res.encryptionAlgorithm).toBe('aws:kms');
    expect(res.versioningVerified).toBe(true);
    expect(res.objectLockVerified).toBe(true);
    expect(res.objectLockMode).toBe('COMPLIANCE');
    expect(res.objectLockRetentionDays).toBe(90);
    expect(res.writeVerified).toBe(true);
    expect(res.noDeleteConfirmed).toBe(true);
  });

  it('caches snapshots in ephemeral RAM and searches by assignee without redundant S3 reads', async () => {
    const storage = new MemoryStorageAdapter({ bucketName: 'cache-bucket' });
    let getCount = 0;
    const origGet = storage.getObject.bind(storage);
    storage.getObject = async (key: string) => {
      getCount += 1;
      return origGet(key);
    };

    const dir = 'vaults3-jira/snapshots/s1/';
    const issuesKey = `${dir}projects/CORE/issues.jsonl.gz`;
    const manifestKey = `${dir}manifest.json`;
    const gz = gzipSync(
      Buffer.from(
        JSON.stringify({
          id: '1',
          key: 'CORE-42',
          fields: {
            project: { key: 'CORE' },
            summary: 'Speed optimization',
            status: { name: 'Done' },
            assignee: { displayName: 'Priya Nair' }
          }
        }) + '\n'
      )
    );
    await storage.putObject(issuesKey, gz, 'application/gzip');
    await storage.putObject(
      manifestKey,
      JSON.stringify({
        schemaVersion: '1.1',
        runId: 's1',
        cloudId: 'c1',
        siteUrl: 'https://acme.atlassian.net',
        triggerType: 'manual',
        startedAt: '2026-12-25T00:00:00Z',
        completedAt: '2026-12-25T00:01:00Z',
        prefix: 'vaults3-jira/',
        snapshotDir: dir,
        projectsCount: 1,
        issuesCount: 1,
        attachmentsNewCount: 0,
        attachmentsDedupedCount: 0,
        bytesUploaded: gz.byteLength,
        metadataFiles: { projects: '', fields: '', issuetypes: '', boardsSprints: '' },
        metadataChecksums: {},
        projects: [
          {
            projectKey: 'CORE',
            issueCount: 1,
            commentCount: 0,
            worklogCount: 0,
            changelogCount: 0,
            attachmentCount: 0,
            files: { issues: issuesKey, comments: '', worklogs: '', changelogs: '', attachmentsIndex: '' },
            checksums: {}
          }
        ]
      }),
      'application/json'
    );

    const browser = new SnapshotBrowserService();
    const first = await browser.searchIssues(storage, { manifestKey, query: 'priya' });
    expect(first.totalMatched).toBe(1);
    expect(first.results[0]?.key).toBe('CORE-42');
    expect(getCount).toBe(2); // 1 manifest + 1 issues.jsonl.gz

    const second = await browser.searchIssues(storage, { manifestKey, query: 'speed' });
    expect(second.totalMatched).toBe(1);
    expect(getCount).toBe(2); // 0 extra S3 reads — served from ephemeral RAM cache!
  });
});
