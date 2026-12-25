import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { encryptSecret, type AlertChannel, type Soc2ReportData, type SnapshotManifest } from '@vaults3/shared';
import { evaluateAnomalyGuard } from '../src/services/anomaly-guard.js';
import { AlertDispatcher, validateWebhookUrl } from '../src/services/alerts.js';
import { generateSoc2VerificationPdf } from '../src/services/soc2-pdf.js';
import { SnapshotBrowserService } from '../src/services/snapshot-browser.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';

const MASTER_KEY = crypto.randomBytes(32).toString('hex');

describe('Anomaly Guard', () => {
  it('returns non-triggered on first baseline run', () => {
    const res = evaluateAnomalyGuard(null, { issuesCount: 100, attachmentsCount: 25 }, 5);
    expect(res.triggered).toBe(false);
    expect(res.severity).toBe('none');
    expect(res.drops).toHaveLength(0);
  });

  it('does not trigger when drop is exactly at threshold (<= 5%)', () => {
    const res = evaluateAnomalyGuard(
      { issuesCount: 100, attachmentsCount: 20 },
      { issuesCount: 95, attachmentsCount: 19 },
      5
    );
    expect(res.triggered).toBe(false);
  });

  it('triggers high severity alert when total issue drop exceeds threshold', () => {
    const res = evaluateAnomalyGuard(
      { issuesCount: 100, attachmentsCount: 20 },
      { issuesCount: 90, attachmentsCount: 20 },
      5
    );
    expect(res.triggered).toBe(true);
    expect(res.severity).toBe('high');
    expect(res.drops).toHaveLength(1);
    expect(res.drops[0]?.scope).toBe('total_issues');
    expect(res.drops[0]?.dropPct).toBe(10);
  });

  it('detects per-project mass deletion even when overall total stays flat', () => {
    const res = evaluateAnomalyGuard(
      {
        issuesCount: 200,
        attachmentsCount: 50,
        projects: [
          { projectKey: 'CORE', issuesCount: 100, attachmentsCount: 30 },
          { projectKey: 'OPS', issuesCount: 100, attachmentsCount: 20 }
        ]
      },
      {
        issuesCount: 210,
        attachmentsCount: 52,
        projects: [
          { projectKey: 'CORE', issuesCount: 60, attachmentsCount: 10 },
          { projectKey: 'OPS', issuesCount: 150, attachmentsCount: 42 }
        ]
      },
      5
    );
    expect(res.triggered).toBe(true);
    expect(res.drops.some((d) => d.projectKey === 'CORE' && d.scope === 'project_issues')).toBe(true);
    expect(res.drops.some((d) => d.projectKey === 'CORE' && d.scope === 'project_attachments')).toBe(true);
  });

  it('handles zero baseline counts without divide-by-zero', () => {
    const res = evaluateAnomalyGuard({ issuesCount: 0, attachmentsCount: 0 }, { issuesCount: 0, attachmentsCount: 0 }, 5);
    expect(res.triggered).toBe(false);
  });
});

describe('Alert Dispatcher & SSRF Guard', () => {
  it('blocks file://, localhost, metadata IP, and RFC1918 private addresses', () => {
    expect(() => validateWebhookUrl('file:///etc/passwd')).toThrow();
    expect(() => validateWebhookUrl('http://hooks.example.com/hook')).toThrow(/HTTPS/i);
    expect(() => validateWebhookUrl('https://localhost:8443/hook')).toThrow(/SSRF/i);
    expect(() => validateWebhookUrl('https://127.0.0.1/hook')).toThrow(/SSRF/i);
    expect(() => validateWebhookUrl('https://169.254.169.254/latest/meta-data')).toThrow(/SSRF/i);
    expect(() => validateWebhookUrl('https://10.0.0.1/hook')).toThrow(/SSRF/i);
    expect(() => validateWebhookUrl('https://172.16.0.5/hook')).toThrow(/SSRF/i);
    expect(() => validateWebhookUrl('https://192.168.1.10/hook')).toThrow(/SSRF/i);
    expect(validateWebhookUrl('https://hooks.slack.com/services/T1/B1/X1').hostname).toBe('hooks.slack.com');
  });

  it('dispatches Slack, Teams, Webhook, and Email channels with decrypted targets', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    const mockEmail = { send: vi.fn(async () => undefined) };

    const dispatcher = new AlertDispatcher({
      masterEncryptionKey: MASTER_KEY,
      fetchImpl: mockFetch,
      emailSender: mockEmail
    });

    const mkChannel = (
      id: string,
      channelType: AlertChannel['channelType'],
      target: string
    ): { channel: AlertChannel; encryptedTarget: Buffer } => {
      const encryptedTarget = encryptSecret(target, MASTER_KEY);
      return {
        channel: {
          id,
          tenantId: 't-1',
          channelType,
          targetEncrypted: encryptedTarget,
          notifyOnSuccess: false,
          notifyOnFailure: true,
          notifyOnAnomaly: true,
          createdAt: new Date().toISOString()
        },
        encryptedTarget
      };
    };

    const channels = [
      mkChannel('c1', 'slack', 'https://hooks.slack.com/services/T1/B1/ABC'),
      mkChannel('c2', 'teams', 'https://outlook.office.com/webhook/abc'),
      mkChannel('c3', 'webhook', 'https://alerts.acme.example/vaults3'),
      mkChannel('c4', 'email', 'secops@acme.example')
    ];

    const anomalyResults = await dispatcher.dispatchEvent(channels, {
      tenantId: 't-1',
      eventType: 'anomaly_detected',
      severity: 'high',
      title: 'Mass-Deletion Anomaly',
      message: 'CORE dropped 25%',
      occurredAt: new Date().toISOString()
    });

    expect(anomalyResults).toHaveLength(4);
    expect(anomalyResults.every((r) => r.delivered)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockEmail.send).toHaveBeenCalledTimes(1);

    // backup_success skipped when notifyOnSuccess=false
    const successResults = await dispatcher.dispatchEvent(channels, {
      tenantId: 't-1',
      eventType: 'backup_success',
      severity: 'info',
      title: 'OK',
      message: 'OK',
      occurredAt: new Date().toISOString()
    });
    expect(successResults).toHaveLength(0);
  });

  it('refuses SSRF webhook target without invoking fetchImpl', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const dispatcher = new AlertDispatcher({
      masterEncryptionKey: MASTER_KEY,
      fetchImpl: mockFetch
    });

    const encrypted = encryptSecret('https://169.254.169.254/latest/meta-data', MASTER_KEY);
    const res = await dispatcher.dispatchToChannel(
      {
        id: 'c-ssrf',
        tenantId: 't-1',
        channelType: 'webhook',
        targetEncrypted: encrypted,
        notifyOnSuccess: true,
        notifyOnFailure: true,
        notifyOnAnomaly: true,
        createdAt: new Date().toISOString()
      },
      encrypted,
      {
        tenantId: 't-1',
        eventType: 'test',
        severity: 'info',
        title: 'Test',
        message: 'Test',
        occurredAt: new Date().toISOString()
      }
    );

    expect(res.delivered).toBe(false);
    expect(res.error).toMatch(/SSRF/i);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('SOC 2 Verification PDF Generator', () => {
  it('generates a valid PDF buffer with %PDF- magic header and %%EOF trailer', async () => {
    const report: Soc2ReportData = {
      certificateId: 'VS3-AABBCCDDEEFF',
      generatedAt: '2026-12-25T12:00:00.000Z',
      cloudId: 'cloud-soc2-test',
      siteUrl: 'https://acme.atlassian.net',
      planTier: 'standard',
      storageProvider: 'aws_s3',
      bucketName: 'acme-jira-backups',
      region: 'us-east-1',
      encryptionVerified: true,
      versioningVerified: true,
      leastPrivilegeNoDeleteConfirmed: true,
      lastStorageVerifiedAt: '2026-12-25T11:00:00.000Z',
      scheduleEnabled: true,
      cronExpression: '0 2 * * *',
      timezone: 'UTC',
      anomalyDropThresholdPct: 5,
      ninetyDayTotalRuns: 90,
      ninetyDaySuccessfulRuns: 90,
      ninetyDaySuccessRatePct: 100,
      lastSuccessfulBackupAt: '2026-12-25T02:15:00.000Z',
      lastRestoreTestAt: '2026-12-20T10:00:00.000Z',
      totalProtectedIssues: 4820,
      dedupSavingsPct: 78.4,
      recentManifests: [
        {
          runId: 'run-12345678-abcd',
          completedAt: '2026-12-25T02:15:00.000Z',
          issuesCount: 4820,
          manifestKey: 'vaults3-jira/snapshots/2026-12-25/manifest.json',
          manifestSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
        }
      ]
    };

    const pdf = await generateSoc2VerificationPdf(report);
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.byteLength).toBeGreaterThan(1500);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdf.subarray(pdf.byteLength - 16).toString('ascii')).toContain('%%EOF');
  });
});

describe('Snapshot Browser Service', () => {
  it('streams manifest and searches gzipped JSONL issues directly from storage', async () => {
    const storage = new MemoryStorageAdapter();
    const manifestKey = 'vaults3-jira/snapshots/2026-12-25_run1/manifest.json';

    const manifest: SnapshotManifest = {
      schemaVersion: '1.0',
      runId: 'run1',
      cloudId: 'c1',
      siteUrl: 'https://acme.atlassian.net',
      triggerType: 'manual',
      startedAt: '2026-12-25T01:00:00.000Z',
      completedAt: '2026-12-25T01:05:00.000Z',
      prefix: 'vaults3-jira/',
      snapshotDir: 'vaults3-jira/snapshots/2026-12-25_run1/',
      projectsCount: 1,
      issuesCount: 2,
      attachmentsNewCount: 1,
      attachmentsDedupedCount: 0,
      bytesUploaded: 1024,
      metadataFiles: {
        projects: 'vaults3-jira/snapshots/2026-12-25_run1/metadata/projects.json',
        fields: 'vaults3-jira/snapshots/2026-12-25_run1/metadata/fields.json',
        issuetypes: 'vaults3-jira/snapshots/2026-12-25_run1/metadata/issuetypes.json',
        boardsSprints: 'vaults3-jira/snapshots/2026-12-25_run1/metadata/boards_sprints.json'
      },
      metadataChecksums: {},
      projects: [
        {
          projectKey: 'CORE',
          projectName: 'Core Platform',
          issueCount: 2,
          commentCount: 0,
          worklogCount: 0,
          changelogCount: 0,
          attachmentCount: 1,
          files: {
            issues: 'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/issues.jsonl.gz',
            comments: 'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/comments.jsonl.gz',
            worklogs: 'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/worklogs.jsonl.gz',
            changelogs: 'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/changelogs.jsonl.gz',
            attachmentsIndex: 'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/attachments_index.json'
          },
          checksums: {}
        }
      ]
    };

    const issuesJsonl = [
      JSON.stringify({
        id: '1001',
        key: 'CORE-1',
        fields: {
          project: { key: 'CORE' },
          issuetype: { name: 'Bug' },
          summary: 'Fix SSO login timeout',
          status: { name: 'In Progress' },
          updated: '2026-12-24T10:00:00.000Z',
          attachment: [{ id: 'a1' }]
        }
      }),
      JSON.stringify({
        id: '1002',
        key: 'CORE-2',
        fields: {
          project: { key: 'CORE' },
          issuetype: { name: 'Story' },
          summary: 'Add billing invoice export',
          status: { name: 'Done' },
          updated: '2026-12-20T10:00:00.000Z',
          attachment: []
        }
      })
    ].join('\n');

    await storage.putObject(manifestKey, JSON.stringify(manifest), 'application/json');
    await storage.putObject(
      'vaults3-jira/snapshots/2026-12-25_run1/metadata/projects.json',
      JSON.stringify({
        projects: [{ key: 'CORE', name: 'Core Platform' }],
        priorities: []
      }),
      'application/json'
    );
    await storage.putObject(
      'vaults3-jira/snapshots/2026-12-25_run1/projects/CORE/issues.jsonl.gz',
      gzipSync(Buffer.from(issuesJsonl, 'utf8')),
      'application/gzip'
    );

    const browser = new SnapshotBrowserService();
    const projects = await browser.listProjects(storage, manifestKey);
    expect(projects).toEqual([{ key: 'CORE', name: 'Core Platform' }]);

    const res = await browser.searchIssues(storage, {
      manifestKey,
      query: 'SSO',
      projectKey: 'CORE'
    });

    expect(res.totalScanned).toBe(2);
    expect(res.totalMatched).toBe(1);
    expect(res.results[0]?.key).toBe('CORE-1');
    expect(res.results[0]?.attachmentsCount).toBe(1);
  });
});
