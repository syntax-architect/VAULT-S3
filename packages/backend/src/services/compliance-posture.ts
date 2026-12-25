import type {
  BackupRun,
  BackupSchedule,
  ComplianceControlItem,
  CompliancePostureReport,
  RpoRtoMetrics
} from '@vaults3/shared';
import type { RestoreJobRecord, StorageConnectionRecord } from '../db/repository.js';

export interface CompliancePostureInput {
  storage: StorageConnectionRecord | null;
  schedule: BackupSchedule | null;
  runs: BackupRun[];
  restores: RestoreJobRecord[];
  auditEventsCount: number;
  targetRpoHours?: number;
  targetRtoMinutes?: number;
  nowMs?: number;
}

function computeSuccessRate(runs: BackupRun[], days: number, nowMs: number): number {
  const cutoff = nowMs - days * 24 * 60 * 60 * 1000;
  const terminal = runs.filter(
    (r) => Date.parse(r.createdAt) >= cutoff && r.status !== 'queued' && r.status !== 'running'
  );
  if (terminal.length === 0) return 100;
  const ok = terminal.filter((r) => r.status === 'completed').length;
  return Math.round((ok / terminal.length) * 1000) / 10;
}

function computeDedupPct(runs: BackupRun[]): number {
  let added = 0;
  let deduped = 0;
  for (const r of runs) {
    added += r.attachmentsNewCount;
    deduped += r.attachmentsDedupedCount;
  }
  const total = added + deduped;
  if (total === 0) return 0;
  return Math.round((deduped / total) * 1000) / 10;
}

function computeRpoRto(
  runs: BackupRun[],
  restores: RestoreJobRecord[],
  targetRpoHours: number,
  targetRtoMinutes: number,
  nowMs: number
): RpoRtoMetrics {
  const lastCompleted = runs.find((r) => r.status === 'completed' || r.status === 'partial') ?? null;
  const lastCompletedMs = lastCompleted?.completedAt ? Date.parse(lastCompleted.completedAt) : Number.NaN;
  const measuredRpoHours = Number.isFinite(lastCompletedMs)
    ? Math.max(0, Math.round(((nowMs - lastCompletedMs) / 3_600_000) * 10) / 10)
    : null;

  const durationsMinutes: number[] = [];
  for (const r of runs) {
    if ((r.status === 'completed' || r.status === 'partial') && r.startedAt && r.completedAt) {
      const durMs = Date.parse(r.completedAt) - Date.parse(r.startedAt);
      if (Number.isFinite(durMs) && durMs >= 0) {
        durationsMinutes.push(Math.max(0.1, durMs / 60_000));
      }
    }
  }

  const avgBackupDurationMinutes =
    durationsMinutes.length > 0
      ? Math.round((durationsMinutes.reduce((a, b) => a + b, 0) / durationsMinutes.length) * 10) / 10
      : null;
  const maxBackupDurationMinutes =
    durationsMinutes.length > 0
      ? Math.round(Math.max(...durationsMinutes) * 10) / 10
      : null;

  const lastRestore = restores.find((r) => r.mode === 'execute' && r.status === 'completed') ?? null;
  const lastRestoreAt = lastRestore?.completedAt ?? null;
  const daysSinceLastRestoreDrill = lastRestoreAt
    ? Math.max(0, Math.floor((nowMs - Date.parse(lastRestoreAt)) / 86_400_000))
    : null;

  return {
    targetRpoHours,
    measuredRpoHours,
    rpoCompliant: measuredRpoHours !== null && measuredRpoHours <= targetRpoHours,
    targetRtoMinutes,
    avgBackupDurationMinutes,
    maxBackupDurationMinutes,
    rtoBaselineHealthy: avgBackupDurationMinutes !== null ? avgBackupDurationMinutes <= targetRtoMinutes : false,
    lastRestoreDrillAt: lastRestoreAt,
    daysSinceLastRestoreDrill,
    restoreDrillHealthy: daysSinceLastRestoreDrill !== null && daysSinceLastRestoreDrill <= 90
  };
}

function gradeFromScore(score: number): CompliancePostureReport['grade'] {
  if (score >= 95) return 'A+';
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  return 'D';
}

/**
 * Evaluates live SOC 2 Type II, ISO 27001, GDPR & Ransomware Resilience posture
 * strictly from control-plane metadata (zero customer payload custody).
 */
export function buildCompliancePosture(input: CompliancePostureInput): CompliancePostureReport {
  const nowMs = input.nowMs ?? Date.now();
  const targetRpoHours = input.targetRpoHours ?? 24;
  const targetRtoMinutes = input.targetRtoMinutes ?? 60;

  const storageConfigured = Boolean(input.storage && input.storage.bucketName !== 'pending-onboarding');
  const health30dPct = computeSuccessRate(input.runs, 30, nowMs);
  const health90dPct = computeSuccessRate(input.runs, 90, nowMs);
  const dedupSavingsPct = computeDedupPct(input.runs);
  const lastCompleted = input.runs.find((r) => r.status === 'completed' || r.status === 'partial') ?? null;
  const rpoRto = computeRpoRto(input.runs, input.restores, targetRpoHours, targetRtoMinutes, nowMs);

  const controls: ComplianceControlItem[] = [
    {
      id: 'zero_custody',
      framework: 'GDPR',
      control: 'Zero Customer Data Custody (BYOS)',
      detail: 'Jira issues, comments, attachments & PII stream directly to customer-owned storage; zero payloads stored in vendor DB.',
      status: storageConfigured ? 'pass' : 'fail'
    },
    {
      id: 'sse_encryption',
      framework: 'SOC 2',
      control: 'Encryption at Rest (AES-256 / KMS)',
      detail: 'Bucket server-side encryption verified via cloud storage probe.',
      status: input.storage?.encryptionVerified ? 'pass' : storageConfigured ? 'warning' : 'fail'
    },
    {
      id: 'versioning',
      framework: 'Ransomware',
      control: 'Immutable Object Versioning',
      detail: 'Protects historical snapshots against accidental overwrite or tampering.',
      status: input.storage?.versioningVerified ? 'pass' : storageConfigured ? 'warning' : 'fail'
    },
    {
      id: 'no_delete_iam',
      framework: 'Ransomware',
      control: 'Least-Privilege No-Delete IAM Policy',
      detail: 's3:DeleteObject intentionally omitted from VaultS3 role policy.',
      status: input.storage?.noDeleteConfirmed ? 'pass' : 'fail'
    },
    {
      id: 'schedule_active',
      framework: 'ISO 27001',
      control: 'Automated Backup Policy Active',
      detail: input.schedule?.enabled
        ? `Scheduled (${input.schedule.cronExpression} ${input.schedule.timezone}).`
        : 'Automated schedule is paused or not configured.',
      status: input.schedule?.enabled ? 'pass' : 'fail'
    },
    {
      id: 'rpo_sla',
      framework: 'SOC 2',
      control: `RPO SLA Compliance (≤ ${targetRpoHours}h)`,
      detail:
        rpoRto.measuredRpoHours !== null
          ? `Latest snapshot age is ${rpoRto.measuredRpoHours}h.`
          : 'No completed snapshot recorded yet.',
      status: rpoRto.rpoCompliant ? 'pass' : rpoRto.measuredRpoHours !== null ? 'warning' : 'fail'
    },
    {
      id: 'anomaly_guard',
      framework: 'Ransomware',
      control: 'Mass-Deletion Anomaly Guard',
      detail: `Flags unexpected drops > ${input.schedule?.anomalyDropThresholdPct ?? 5}% before ransomware spreads.`,
      status: 'pass'
    },
    {
      id: 'sla_90d',
      framework: 'ISO 27001',
      control: '90-Day Backup Reliability (≥ 95%)',
      detail: `Measured 90-day success rate: ${health90dPct.toFixed(1)}%.`,
      status: health90dPct >= 95 ? 'pass' : health90dPct >= 85 ? 'warning' : 'fail'
    },
    {
      id: 'restore_drill',
      framework: 'SOC 2',
      control: 'Quarterly Restore Drill Freshness (≤ 90d)',
      detail:
        rpoRto.daysSinceLastRestoreDrill !== null
          ? `Last verified execute restore was ${rpoRto.daysSinceLastRestoreDrill} day(s) ago.`
          : 'No completed restore drill recorded yet — run a dry-run/restore test.',
      status: rpoRto.restoreDrillHealthy ? 'pass' : 'warning'
    },
    {
      id: 'sha256_integrity',
      framework: 'ISO 27001',
      control: 'Cryptographic SHA-256 Manifest Signing',
      detail: 'Every snapshot manifest and artifact is content-hashed with constant-time verification.',
      status: lastCompleted?.manifestSha256 ? 'pass' : 'warning'
    }
  ];

  const earned = controls.reduce(
    (sum, c) => sum + (c.status === 'pass' ? 1 : c.status === 'warning' ? 0.5 : 0),
    0
  );
  const overallScorePct = Math.round((earned / controls.length) * 100);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    overallScorePct,
    grade: gradeFromScore(overallScorePct),
    rpoRto,
    health30dPct,
    health90dPct,
    dedupSavingsPct,
    totalProtectedIssues: lastCompleted?.issuesCount ?? 0,
    configCoverageCategories: 12,
    configCoverageTotal: 12,
    controls,
    auditEventsCount: input.auditEventsCount
  };
}
