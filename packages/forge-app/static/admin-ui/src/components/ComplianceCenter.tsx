import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileDown,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client';
import type { AuditLogDto, ComplianceControlItemDto, CompliancePostureDto } from '../types';
import { FadeRise, SectionHeader, StaggerGroup, StaggerItem } from './MotionPrimitives';

interface ComplianceCenterProps {
  downloadingPdf: boolean;
  onDownloadPdf: () => void;
}

type FrameworkFilter = 'ALL' | ComplianceControlItemDto['framework'];

function controlBadge(status: ComplianceControlItemDto['status']) {
  if (status === 'pass') {
    return (
      <span className="badge badge-accent" style={{ gap: 4 }}>
        <CheckCircle2 size={12} /> Pass
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="badge badge-warning" style={{ gap: 4 }}>
        <AlertTriangle size={12} /> Review
      </span>
    );
  }
  return (
    <span className="badge badge-danger" style={{ gap: 4 }}>
      <ShieldAlert size={12} /> Action
    </span>
  );
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const ComplianceCenter: React.FC<ComplianceCenterProps> = ({
  downloadingPdf,
  onDownloadPdf,
}) => {
  const [posture, setPosture] = useState<CompliancePostureDto | null>(null);
  const [logs, setLogs] = useState<AuditLogDto[]>([]);
  const [framework, setFramework] = useState<FrameworkFilter>('ALL');
  const [auditQuery, setAuditQuery] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([api.getCompliancePosture(), api.listAuditLogs()])
      .then(([p, l]) => {
        if (!cancelled) {
          setPosture(p);
          setLogs(l);
        }
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : 'Failed to load compliance posture');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const exportAuditCsv = () => {
    const header = ['Timestamp (UTC)', 'Actor', 'Action', 'Resource Type', 'Resource ID', 'Details'];
    const rows = logs.map((l) => [
      l.createdAt,
      l.actorAccountId,
      l.action,
      l.resourceType,
      l.resourceId ?? '',
      JSON.stringify(l.details ?? {}),
    ]);
    const csv = [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vaults3-audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success('Audit log CSV exported');
  };

  const exportComplianceJson = () => {
    if (!posture) return;
    const payload = {
      format: 'vaults3-compliance-report',
      schemaVersion: '1.1',
      exportedAt: new Date().toISOString(),
      posture,
      auditLogs: logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vaults3-compliance-siem-${new Date().toISOString().slice(0, 10)}.json`;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success('SIEM / Vanta / Drata compliance JSON exported');
  };

  const filteredControls =
    posture?.controls.filter((c) => framework === 'ALL' || c.framework === framework) ?? [];

  const q = auditQuery.trim().toLowerCase();
  const filteredLogs = q
    ? logs.filter(
        (l) =>
          l.action.toLowerCase().includes(q) ||
          l.actorAccountId.toLowerCase().includes(q) ||
          l.resourceType.toLowerCase().includes(q) ||
          (l.resourceId ?? '').toLowerCase().includes(q)
      )
    : logs;

  return (
    <div className="stack">
      <SectionHeader
        title="Compliance, SLA & Audit"
        subtitle="Real-time SOC 2 Type II, ISO 27001, GDPR & ransomware resilience scorecard powered by zero-custody metadata."
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={exportComplianceJson} disabled={!posture}>
              <Download size={14} strokeWidth={1.6} />
              SIEM JSON
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={exportAuditCsv} disabled={logs.length === 0}>
              <Download size={14} strokeWidth={1.6} />
              Export audit CSV
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onDownloadPdf} disabled={downloadingPdf}>
              <FileDown size={14} strokeWidth={1.6} />
              {downloadingPdf ? 'Generating PDF…' : 'Download SOC 2 PDF'}
            </button>
          </div>
        }
      />

      {loading && !posture ? (
        <div className="card card-pad empty-state">Evaluating live compliance controls…</div>
      ) : (
        posture && (
          <>
            <StaggerGroup className="kpi-grid">
              <StaggerItem className="kpi-card">
                <div className="kpi-label">Resilience grade</div>
                <div className="kpi-value mono" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ShieldCheck size={20} />
                  {posture.grade} · {posture.overallScorePct}%
                </div>
                <div className="kpi-sub">{posture.controls.filter((c) => c.status === 'pass').length} / {posture.controls.length} controls passing</div>
              </StaggerItem>
              <StaggerItem className="kpi-card">
                <div className="kpi-label">Measured RPO</div>
                <div className="kpi-value mono" style={{ color: posture.rpoRto.rpoCompliant ? 'var(--accent)' : 'var(--warning)' }}>
                  {posture.rpoRto.measuredRpoHours !== null ? `${posture.rpoRto.measuredRpoHours}h` : '—'}
                </div>
                <div className="kpi-sub">SLA target ≤ {posture.rpoRto.targetRpoHours}h</div>
              </StaggerItem>
              <StaggerItem className="kpi-card">
                <div className="kpi-label">Avg backup duration</div>
                <div className="kpi-value mono">
                  {posture.rpoRto.avgBackupDurationMinutes !== null ? `${posture.rpoRto.avgBackupDurationMinutes}m` : '—'}
                </div>
                <div className="kpi-sub">90-day reliability: {posture.health90dPct.toFixed(1)}%</div>
              </StaggerItem>
              <StaggerItem className="kpi-card">
                <div className="kpi-label">Restore drill freshness</div>
                <div className="kpi-value mono" style={{ color: posture.rpoRto.restoreDrillHealthy ? 'var(--text-primary)' : 'var(--warning)' }}>
                  {posture.rpoRto.daysSinceLastRestoreDrill !== null ? `${posture.rpoRto.daysSinceLastRestoreDrill}d ago` : 'Pending'}
                </div>
                <div className="kpi-sub">Config coverage: {posture.configCoverageCategories}/{posture.configCoverageTotal} categories</div>
              </StaggerItem>
            </StaggerGroup>

            {/* Controls Matrix */}
            <FadeRise className="card">
              <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <h2 className="card-title">Security &amp; compliance controls matrix</h2>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['ALL', 'SOC 2', 'ISO 27001', 'GDPR', 'Ransomware'] as const).map((fw) => (
                    <button
                      key={fw}
                      type="button"
                      className={`btn btn-sm ${framework === fw ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => setFramework(fw)}
                    >
                      {fw === 'ALL' ? 'All frameworks' : fw}
                    </button>
                  ))}
                </div>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Framework</th>
                      <th>Control</th>
                      <th>Status</th>
                      <th>Verification detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredControls.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <span className="badge badge-neutral">{c.framework}</span>
                        </td>
                        <td style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{c.control}</td>
                        <td>{controlBadge(c.status)}</td>
                        <td style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>{c.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </FadeRise>

            {/* Immutable Audit Log Explorer */}
            <FadeRise className="card">
              <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <h2 className="card-title">Immutable security audit trail ({filteredLogs.length})</h2>
                <div style={{ position: 'relative', minWidth: 220 }}>
                  <Search
                    size={14}
                    style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}
                  />
                  <input
                    type="search"
                    className="input"
                    style={{ paddingLeft: 30, height: 32 }}
                    placeholder="Filter action, actor, resource…"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                  />
                </div>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Timestamp (UTC)</th>
                      <th>Action</th>
                      <th>Resource</th>
                      <th>Actor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="empty-state">
                          No audit log events match your filter.
                        </td>
                      </tr>
                    ) : (
                      filteredLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="mono">{log.createdAt.slice(0, 19).replace('T', ' ')}</td>
                          <td className="mono" style={{ color: 'var(--text-primary)' }}>
                            {log.action}
                          </td>
                          <td>
                            <span className="badge badge-neutral">{log.resourceType}</span>{' '}
                            {log.resourceId && (
                              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                {log.resourceId.slice(0, 14)}
                              </span>
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {log.actorAccountId}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </FadeRise>
          </>
        )
      )}
    </div>
  );
};
