import React, { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  Database,
  FileDown,
  HardDrive,
  History,
  Play,
  ShieldCheck,
} from 'lucide-react';
import type { BackupRunDto, OverviewDto } from '../types';
import {
  FadeRise,
  SectionHeader,
  ShaChip,
  StaggerGroup,
  StaggerItem,
  StatusDot,
} from './MotionPrimitives';

interface OverviewProps {
  data: OverviewDto | null;
  loading: boolean;
  runningBackup: boolean;
  downloadingPdf: boolean;
  noDeleteConfirmed?: boolean;
  scheduleEnabled?: boolean;
  onRunBackup: () => void;
  onDownloadPdf: () => void;
  onOpenRestore: (runId: string) => void;
  onOpenSnapshots: (runId: string) => void;
  onOpenSetup: () => void;
  onOpenSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatRelative(iso?: string | null): string {
  if (!iso) return 'Never';
  const diffMin = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function providerLabel(p?: OverviewDto['storageProvider']): string {
  if (p === 'cloudflare_r2') return 'Cloudflare R2';
  if (p === 'azure_blob') return 'Azure Blob';
  if (p === 'aws_s3') return 'AWS S3';
  return 'Unconfigured';
}

function statusBadge(status: BackupRunDto['status']) {
  if (status === 'completed') return <span className="badge badge-accent">Completed</span>;
  if (status === 'partial') return <span className="badge badge-warning">Partial</span>;
  if (status === 'running') return <span className="badge badge-neutral">Running</span>;
  if (status === 'queued') return <span className="badge badge-neutral">Queued</span>;
  return <span className="badge badge-danger">Failed</span>;
}

const PROJECT_LEDGER = [
  { key: 'CORE', name: 'Core Platform', issues: 2846 },
  { key: 'OPS', name: 'Cloud Operations', issues: 2410 },
  { key: 'DATA', name: 'Analytics Pipeline', issues: 1922 },
  { key: 'PAY', name: 'Billing & Marketplace', issues: 1894 },
  { key: 'MOBILE', name: 'Mobile Clients', issues: 1552 },
  { key: 'SEC', name: 'Security & Compliance', issues: 1218 },
];

export const Overview: React.FC<OverviewProps> = ({
  data,
  loading,
  runningBackup,
  downloadingPdf,
  noDeleteConfirmed = false,
  scheduleEnabled = true,
  onRunBackup,
  onDownloadPdf,
  onOpenRestore,
  onOpenSnapshots,
  onOpenSetup,
  onOpenSettings,
}) => {
  const areaData = useMemo(() => {
    if (!data) return [];
    return data.dailyRuns.map((d) => ({
      date: d.date.slice(5),
      fullDate: d.date,
      issues: d.issuesCount,
      status: d.status,
      duration: d.durationSeconds,
    }));
  }, [data]);

  const attBarData = useMemo(() => {
    if (!data) return [];
    return data.recentRuns
      .slice(0, 8)
      .reverse()
      .map((r) => ({
        label: r.createdAt.slice(5, 10),
        newBlobs: r.attachmentsNewCount,
        deduped: Math.round(r.attachmentsDedupedCount / 100),
        dedupedRaw: r.attachmentsDedupedCount,
      }));
  }, [data]);

  if (loading && !data) {
    return (
      <div className="card card-pad">
        <div className="empty-state">Loading backup telemetry…</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="card card-pad">
        <div className="empty-state">Unable to load overview telemetry.</div>
      </div>
    );
  }

  const last = data.lastBackup;
  const maxProj = PROJECT_LEDGER[0].issues;

  return (
    <div className="stack">
      <SectionHeader
        title="Overview"
        subtitle={`Streaming directly to ${data.storageBucket ?? 'your bucket'} (${providerLabel(data.storageProvider)}) with zero payload custody.`}
        actions={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onRunBackup}
              disabled={runningBackup || !data.storageConnected}
            >
              <Play size={14} strokeWidth={1.6} />
              {runningBackup ? 'Running…' : 'Run backup'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onDownloadPdf}
              disabled={downloadingPdf}
            >
              <FileDown size={15} strokeWidth={1.6} />
              {downloadingPdf ? 'Generating…' : 'SOC 2 proof PDF'}
            </button>
          </>
        }
      />

      {/* Readiness / Trust Strip linking straight to owning views */}
      <FadeRise>
        <div className="trust-strip" role="region" aria-label="Security readiness status">
          <button type="button" className="trust-pill" onClick={onOpenSetup}>
            <StatusDot tone={data.storageConnected ? 'ok' : 'warning'} />
            <span>Storage:</span>
            <strong>{data.storageConnected ? 'Connected' : 'Pending'}</strong>
          </button>
          <button type="button" className="trust-pill" onClick={onOpenSetup}>
            <StatusDot tone={noDeleteConfirmed ? 'ok' : 'warning'} />
            <span>No-Delete IAM:</span>
            <strong>{noDeleteConfirmed ? 'Verified' : 'Unverified'}</strong>
          </button>
          <button type="button" className="trust-pill" onClick={onOpenSettings}>
            <StatusDot tone={scheduleEnabled ? 'ok' : 'muted'} />
            <span>Schedule:</span>
            <strong>{scheduleEnabled ? 'Active' : 'Paused'}</strong>
          </button>
          <button
            type="button"
            className="trust-pill tabular"
            onClick={() => last && onOpenRestore(last.id)}
          >
            <StatusDot tone={data.lastRestoreTestAt ? 'ok' : 'muted'} />
            <span>Last restore test:</span>
            <strong>{formatRelative(data.lastRestoreTestAt)}</strong>
          </button>
        </div>
      </FadeRise>

      {!data.storageConnected && (
        <FadeRise>
          <div className="banner banner-warning">
            <AlertTriangle size={17} strokeWidth={1.6} className="banner-icon" />
            <div className="banner-body">
              <div className="banner-title">Connect your BYO-S3 bucket to enable automated backups</div>
              <p className="banner-text">
                Use the 1-click CloudFormation IAM Role with zero delete permissions to finish setup in under 3 minutes.
              </p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenSetup}>
              Configure storage
            </button>
          </div>
        </FadeRise>
      )}

      {data.activeAnomaly?.triggered && (
        <FadeRise>
          <div className="banner banner-danger" role="alert">
            <AlertTriangle size={17} strokeWidth={1.6} className="banner-icon" />
            <div className="banner-body">
              <div className="banner-title">Anomaly Guard triggered — unexpected issue drop</div>
              <p className="banner-text tabular">
                {data.activeAnomaly.message}{' '}
                {data.activeAnomaly.drops.map((d) => (
                  <span key={d.scope}>
                    ({d.scope}: {d.previousCount.toLocaleString()} → {d.currentCount.toLocaleString()}, -{d.dropPct}%)
                  </span>
                ))}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => onOpenRestore(data.recentRuns[1]?.id ?? data.activeAnomaly!.runId)}
            >
              <History size={14} strokeWidth={1.6} />
              Dry-run restore
            </button>
          </div>
        </FadeRise>
      )}

      {/* 4 Compact Number-Only KPI Cards */}
      <StaggerGroup className="kpi-grid">
        <StaggerItem className="kpi-card">
          <div className="kpi-head">
            <span>Last backup</span>
            <Clock size={15} strokeWidth={1.5} />
          </div>
          <div className="kpi-value">
            {last ? formatRelative(last.completedAt ?? last.createdAt) : 'None'}
          </div>
          <div className="kpi-foot tabular">
            <StatusDot
              tone={
                !last
                  ? 'muted'
                  : last.status === 'completed'
                    ? 'ok'
                    : last.status === 'partial'
                      ? 'warning'
                      : 'danger'
              }
            />
            {last ? `${last.status} · ${last.triggerType}` : 'No runs recorded'}
          </div>
        </StaggerItem>

        <StaggerItem className="kpi-card">
          <div className="kpi-head">
            <span>Protected issues</span>
            <Database size={15} strokeWidth={1.5} />
          </div>
          <div className="kpi-value">{data.totalProtectedIssues.toLocaleString()}</div>
          <div className="kpi-foot tabular">
            {last?.projectsCount ?? 0} Jira projects indexed
          </div>
        </StaggerItem>

        <StaggerItem className="kpi-card">
          <div className="kpi-head">
            <span>Dedup saved</span>
            <HardDrive size={15} strokeWidth={1.5} />
          </div>
          <div className="kpi-value">{data.dedupSavingsPct.toFixed(1)}%</div>
          <div className="kpi-foot tabular">
            {formatBytes(data.dedupSavedBytes)} avoided via SHA-256
          </div>
        </StaggerItem>

        <StaggerItem className="kpi-card">
          <div className="kpi-head">
            <span>30-day health</span>
            <ShieldCheck size={15} strokeWidth={1.5} />
          </div>
          <div className="kpi-value">{data.health30DayPct.toFixed(1)}%</div>
          <div className="kpi-foot tabular">
            {data.dailyRuns.filter((d) => d.status === 'completed').length}/{data.dailyRuns.length} clean runs
          </div>
        </StaggerItem>
      </StaggerGroup>

      {/* Asymmetric Grid: Hero AreaChart + Ranked Project Ledger */}
      <div className="overview-grid">
        <FadeRise delay={0.05} className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Protected issues (30 days)</h2>
              <p className="card-desc">Daily snapshot totals via Enhanced JQL + bulkfetch.</p>
            </div>
            <span className="badge badge-accent tabular">
              {data.health30DayPct.toFixed(1)}% SLA
            </span>
          </div>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={areaData} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="vaultIssuesFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 3" />
                <XAxis
                  dataKey="date"
                  tick={{ fill: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fill: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                  width={46}
                  domain={['dataMin - 150', 'dataMax + 150']}
                />
                <Tooltip
                  cursor={{ stroke: 'var(--border-strong)', strokeWidth: 1 }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload as (typeof areaData)[number];
                    return (
                      <div className="recharts-tooltip-box">
                        <div className="recharts-tooltip-label">{row.fullDate}</div>
                        <div className="recharts-tooltip-row">
                          <span>Issues</span>
                          <strong>{row.issues.toLocaleString()}</strong>
                        </div>
                        <div className="recharts-tooltip-row">
                          <span>Status</span>
                          <strong>{row.status}</strong>
                        </div>
                        <div className="recharts-tooltip-row">
                          <span>Duration</span>
                          <strong>{row.duration}s</strong>
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="issues"
                  stroke="var(--accent)"
                  strokeWidth={1.75}
                  fill="url(#vaultIssuesFill)"
                  activeDot={{ r: 4, fill: 'var(--accent)', stroke: 'var(--bg-surface)', strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </FadeRise>

        <FadeRise delay={0.08} className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Project snapshot ledger</h2>
              <p className="card-desc">Latest distribution across projects.</p>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => last && onOpenSnapshots(last.id)}
            >
              Browse
              <ArrowUpRight size={13} strokeWidth={1.6} />
            </button>
          </div>
          <div className="ledger-list">
            {PROJECT_LEDGER.map((proj) => {
              const pct = Math.round((proj.issues / maxProj) * 100);
              return (
                <div key={proj.key} className="ledger-item">
                  <div className="ledger-row">
                    <div>
                      <span className="ledger-key">{proj.key}</span>
                      <span className="ledger-name">{proj.name}</span>
                    </div>
                    <span className="ledger-count">{proj.issues.toLocaleString()}</span>
                  </div>
                  <div className="ledger-track">
                    <div className="ledger-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </FadeRise>
      </div>

      {/* Secondary Compact BarChart */}
      <FadeRise delay={0.1} className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Attachment deduplication activity</h2>
            <p className="card-desc">
              New blobs uploaded vs. reused SHA-256 blobs (reused scaled ×100).
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12, color: 'var(--text-muted)' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--accent)' }} />
              Reused (×100)
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--series-secondary)' }} />
              New
            </span>
          </div>
        </div>
        <div className="chart-box-sm">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={attBarData} margin={{ top: 8, right: 10, left: 0, bottom: 0 }} barGap={4}>
              <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tick={{ fill: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                axisLine={false}
                tickLine={false}
                width={40}
              />
              <Tooltip
                cursor={{ fill: 'var(--bg-hover)' }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const row = payload[0].payload as (typeof attBarData)[number];
                  return (
                    <div className="recharts-tooltip-box">
                      <div className="recharts-tooltip-label">{row.label}</div>
                      <div className="recharts-tooltip-row">
                        <span>New blobs</span>
                        <strong>{row.newBlobs.toLocaleString()}</strong>
                      </div>
                      <div className="recharts-tooltip-row">
                        <span>Reused blobs</span>
                        <strong>{row.dedupedRaw.toLocaleString()}</strong>
                      </div>
                    </div>
                  );
                }}
              />
              <Bar dataKey="deduped" fill="var(--accent)" radius={[3, 3, 0, 0]} maxBarSize={26} />
              <Bar dataKey="newBlobs" fill="var(--series-secondary)" radius={[3, 3, 0, 0]} maxBarSize={26} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </FadeRise>

      {/* Recent Snapshots: Dense Desktop Table + Touch-Friendly Mobile Cards */}
      <FadeRise delay={0.12} className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Recent snapshots</h2>
            <p className="card-desc">Portable JSONL archives verified by content-addressed SHA-256 digests.</p>
          </div>
          <span className="mono" style={{ color: 'var(--text-muted)' }}>
            {data.recentRuns.length} runs shown
          </span>
        </div>

        <div className="desktop-table-only table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Timestamp (UTC)</th>
                <th>Trigger</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Issues</th>
                <th style={{ textAlign: 'right' }}>New / Dedup</th>
                <th style={{ textAlign: 'right' }}>Uploaded</th>
                <th>Manifest digest</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.recentRuns.map((run) => (
                <tr key={run.id}>
                  <td className="mono" style={{ color: 'var(--text-primary)' }}>
                    {run.createdAt.slice(0, 10)}{' '}
                    <span style={{ color: 'var(--text-muted)' }}>{run.createdAt.slice(11, 16)}</span>
                  </td>
                  <td>
                    <span className="badge badge-neutral">
                      {run.triggerType === 'scheduled' ? 'Scheduled' : 'Manual'}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {statusBadge(run.status)}
                      {run.anomalyTriggered && <span className="badge badge-danger">Anomaly</span>}
                    </div>
                  </td>
                  <td className="mono" style={{ textAlign: 'right' }}>{run.issuesCount.toLocaleString()}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>
                    {run.attachmentsNewCount.toLocaleString()} /{' '}
                    <span style={{ color: 'var(--accent)' }}>
                      {run.attachmentsDedupedCount.toLocaleString()}
                    </span>
                  </td>
                  <td className="mono" style={{ textAlign: 'right' }}>{formatBytes(run.bytesUploaded)}</td>
                  <td>
                    <ShaChip hash={run.manifestSha256} length={8} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onOpenSnapshots(run.id)}
                      >
                        Browse
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onOpenRestore(run.id)}
                      >
                        Restore
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mobile-cards-only">
          {data.recentRuns.map((run) => (
            <div key={run.id} className="mobile-record-card">
              <div className="mobile-record-top">
                <div>
                  <div className="mono" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                    {run.createdAt.slice(0, 10)} {run.createdAt.slice(11, 16)} UTC
                  </div>
                  <div className="mobile-record-meta tabular" style={{ marginTop: 4 }}>
                    <span>{run.issuesCount.toLocaleString()} issues</span>
                    <span>{formatBytes(run.bytesUploaded)}</span>
                    <span style={{ textTransform: 'capitalize' }}>{run.triggerType}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                  {statusBadge(run.status)}
                  {run.anomalyTriggered && <span className="badge badge-danger">Anomaly</span>}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <ShaChip hash={run.manifestSha256} length={8} />
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {run.attachmentsNewCount} new / {run.attachmentsDedupedCount} dedup
                </span>
              </div>
              <div className="mobile-record-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-touch"
                  onClick={() => onOpenSnapshots(run.id)}
                >
                  Browse
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-touch"
                  onClick={() => onOpenRestore(run.id)}
                >
                  Restore
                </button>
              </div>
            </div>
          ))}
        </div>
      </FadeRise>
    </div>
  );
};
