import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  GitCompare,
  History,
  Layers,
  ListChecks,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client';
import type { BackupRunDto, SnapshotCompareReportDto } from '../types';
import { FadeRise, SectionHeader, StaggerGroup, StaggerItem } from './MotionPrimitives';

interface CompareDriftProps {
  runs: BackupRunDto[];
  initialTargetRunId?: string | null;
  onOpenRestoreIssue: (runId: string, issueKey: string) => void;
}

type DiffView = 'drift' | 'issues';

function severityBadge(sev: 'critical' | 'warning' | 'info') {
  if (sev === 'critical') return <span className="badge badge-danger">Critical</span>;
  if (sev === 'warning') return <span className="badge badge-warning">Warning</span>;
  return <span className="badge badge-neutral">Info</span>;
}

function changeBadge(type: 'added' | 'removed' | 'modified') {
  if (type === 'removed') return <span className="badge badge-danger">Removed</span>;
  if (type === 'modified') return <span className="badge badge-warning">Modified</span>;
  return <span className="badge badge-accent">Added</span>;
}

export const CompareDrift: React.FC<CompareDriftProps> = ({
  runs,
  initialTargetRunId,
  onOpenRestoreIssue,
}) => {
  const usableRuns = runs.filter((r) => r.status === 'completed' || r.status === 'partial');
  const [baseRunId, setBaseRunId] = useState<string>(usableRuns[1]?.id ?? usableRuns[0]?.id ?? '');
  const [targetRunId, setTargetRunId] = useState<string>(
    initialTargetRunId ?? usableRuns[0]?.id ?? ''
  );
  const [report, setReport] = useState<SnapshotCompareReportDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<DiffView>('drift');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'critical' | 'warning' | 'info'>('all');

  useEffect(() => {
    if (initialTargetRunId) {
      setTargetRunId(initialTargetRunId);
      const other = usableRuns.find((r) => r.id !== initialTargetRunId);
      if (other) setBaseRunId(other.id);
    }
  }, [initialTargetRunId]);

  const runCompare = async () => {
    if (!baseRunId || !targetRunId) return;
    if (baseRunId === targetRunId) {
      toast.error('Select two different snapshots to compare.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.compareSnapshots(baseRunId, targetRunId);
      setReport(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Snapshot comparison failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (baseRunId && targetRunId && baseRunId !== targetRunId && !report) {
      void runCompare();
    }
  }, [baseRunId, targetRunId]);

  const filteredDrift =
    report?.configDrift.filter((d) => severityFilter === 'all' || d.severity === severityFilter) ?? [];

  return (
    <div className="stack">
      <SectionHeader
        title="Compare & Configuration Drift"
        subtitle="Time-machine diff across any two snapshots — catch silent workflow, permission scheme, custom field, and issue changes before they break production."
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={runCompare}
            disabled={loading || usableRuns.length < 2}
          >
            {loading ? <RefreshCw size={15} className="spin" /> : <GitCompare size={15} strokeWidth={1.6} />}
            {loading ? 'Comparing…' : 'Run diff'}
          </button>
        }
      />

      {/* Selector Bar */}
      <FadeRise className="card card-pad">
        {usableRuns.length < 2 ? (
          <div className="empty-state">
            Run at least two completed backups to unlock snapshot-to-snapshot comparison and drift analysis.
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
              gap: 12,
              alignItems: 'end',
            }}
          >
            <div className="field">
              <label className="field-label" htmlFor="compare-base-select">
                Base snapshot (earlier state)
              </label>
              <select
                id="compare-base-select"
                className="select mono"
                value={baseRunId}
                onChange={(e) => setBaseRunId(e.target.value)}
              >
                {usableRuns.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.createdAt.slice(0, 16).replace('T', ' ')} UTC · {r.issuesCount.toLocaleString()} issues ({r.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ paddingBottom: 8, color: 'var(--text-muted)' }}>
              <ArrowRight size={18} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="compare-target-select">
                Target snapshot (later state)
              </label>
              <select
                id="compare-target-select"
                className="select mono"
                value={targetRunId}
                onChange={(e) => setTargetRunId(e.target.value)}
              >
                {usableRuns.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.createdAt.slice(0, 16).replace('T', ' ')} UTC · {r.issuesCount.toLocaleString()} issues ({r.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </FadeRise>

      {report && (
        <>
          <StaggerGroup className="kpi-grid">
            <StaggerItem className="kpi-card">
              <div className="kpi-label">Critical config drift</div>
              <div
                className="kpi-value mono"
                style={{ color: report.summary.criticalDriftCount > 0 ? 'var(--danger)' : 'var(--accent)' }}
              >
                {report.summary.criticalDriftCount}
              </div>
              <div className="kpi-sub">Permission, security &amp; removed schemas</div>
            </StaggerItem>
            <StaggerItem className="kpi-card">
              <div className="kpi-label">Config changes</div>
              <div className="kpi-value mono">
                {report.summary.configAdded + report.summary.configModified + report.summary.configRemoved}
              </div>
              <div className="kpi-sub">
                +{report.summary.configAdded} · ~{report.summary.configModified} · -{report.summary.configRemoved}
              </div>
            </StaggerItem>
            <StaggerItem className="kpi-card">
              <div className="kpi-label">Issues deleted</div>
              <div
                className="kpi-value mono"
                style={{ color: report.summary.issuesRemoved > 0 ? 'var(--warning)' : 'var(--text-primary)' }}
              >
                {report.summary.issuesRemoved}
              </div>
              <div className="kpi-sub">
                {report.summary.issuesRemoved > 0
                  ? `Est. ~${Math.max(2, Math.ceil(report.summary.issuesRemoved * 1.4))}s to recover`
                  : 'Zero deletions detected'}
              </div>
            </StaggerItem>
            <StaggerItem className="kpi-card">
              <div className="kpi-label">Issues modified / added</div>
              <div className="kpi-value mono">
                {report.summary.issuesModified} / {report.summary.issuesAdded}
              </div>
              <div className="kpi-sub">Across all backed-up projects</div>
            </StaggerItem>
          </StaggerGroup>

          <FadeRise className="card">
            <div
              className="card-header"
              style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
            >
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${view === 'drift' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setView('drift')}
                >
                  <Layers size={13} />
                  Configuration drift ({report.configDrift.length})
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${view === 'issues' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setView('issues')}
                >
                  <ListChecks size={13} />
                  Issue changes ({report.issueChanges.length})
                </button>
              </div>

              {view === 'drift' && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['all', 'critical', 'warning', 'info'] as const).map((sev) => (
                    <button
                      key={sev}
                      type="button"
                      className={`btn btn-sm ${severityFilter === sev ? 'btn-secondary' : 'btn-ghost'}`}
                      onClick={() => setSeverityFilter(sev)}
                    >
                      {sev === 'all' ? 'All severities' : sev}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {view === 'drift' ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th>Category</th>
                      <th>Object</th>
                      <th>Change</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDrift.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="empty-state">
                          No configuration drift detected for this filter.
                        </td>
                      </tr>
                    ) : (
                      filteredDrift.map((item) => (
                        <tr key={`${item.category}-${item.id}`}>
                          <td>{severityBadge(item.severity)}</td>
                          <td className="mono">{item.category}</td>
                          <td style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{item.name}</td>
                          <td>{changeBadge(item.changeType)}</td>
                          <td style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>{item.summary}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Key</th>
                      <th>Change</th>
                      <th>Summary</th>
                      <th>Fields changed</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.issueChanges.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="empty-state">
                          Zero issue differences between these two snapshots.
                        </td>
                      </tr>
                    ) : (
                      report.issueChanges.map((item) => (
                        <tr key={item.issueKey}>
                          <td className="mono" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                            {item.issueKey}
                          </td>
                          <td>{changeBadge(item.changeType)}</td>
                          <td style={{ maxWidth: 360 }}>{item.summary}</td>
                          <td className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {item.changedFields.join(', ')}
                          </td>
                          <td>
                            {(item.changeType === 'removed' || item.changeType === 'modified') && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => onOpenRestoreIssue(report.baseRunId, item.issueKey)}
                              >
                                <History size={13} />
                                Restore from base
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {report.truncated && (
              <div
                style={{
                  padding: '10px 16px',
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  color: 'var(--text-muted)',
                  fontSize: 12,
                }}
              >
                <AlertTriangle size={14} />
                Showing first 250 entries per view; summary KPIs reflect exact full snapshot totals.
              </div>
            )}
          </FadeRise>
        </>
      )}
    </div>
  );
};
