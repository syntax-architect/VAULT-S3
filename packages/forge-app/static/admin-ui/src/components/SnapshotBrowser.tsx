import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, ChevronUp, History, Search } from 'lucide-react';
import { api } from '../api/client';
import type { BackupRunDto, SnapshotIssueItem, SnapshotManifestDto } from '../types';
import { FadeRise, SectionHeader, ShaChip, VAULT_EASE } from './MotionPrimitives';

interface SnapshotBrowserProps {
  runs: BackupRunDto[];
  initialRunId?: string | null;
  onOpenRestoreIssue: (runId: string, issueKey: string) => void;
  onOpenRestoreSnapshot: (runId: string) => void;
}

export const SnapshotBrowser: React.FC<SnapshotBrowserProps> = ({
  runs,
  initialRunId,
  onOpenRestoreIssue,
  onOpenRestoreSnapshot,
}) => {
  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId ?? runs[0]?.id ?? '');
  const [manifest, setManifest] = useState<SnapshotManifestDto | null>(null);
  const [issues, setIssues] = useState<SnapshotIssueItem[]>([]);
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  useEffect(() => {
    if (initialRunId) setSelectedRunId(initialRunId);
  }, [initialRunId]);

  useEffect(() => {
    if (!selectedRunId && runs[0]?.id) setSelectedRunId(runs[0].id);
  }, [runs, selectedRunId]);

  useEffect(() => {
    if (!selectedRunId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.getSnapshotManifest(selectedRunId),
      api.searchSnapshot(selectedRunId, query, projectFilter),
    ])
      .then(([m, items]) => {
        if (!cancelled) {
          setManifest(m);
          setIssues(items);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRunId, query, projectFilter]);

  const filteredRuns = dateFilter ? runs.filter((r) => r.createdAt.startsWith(dateFilter)) : runs;
  const maxIssues = Math.max(...(manifest?.projects.map((p) => p.issueCount) ?? [1]), 1);

  return (
    <div className="stack">
      <SectionHeader
        title="Snapshots"
        subtitle="Streamed live in memory from your bucket. Search issues by key, summary, or project."
        actions={
          selectedRunId ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onOpenRestoreSnapshot(selectedRunId)}
            >
              <History size={15} strokeWidth={1.6} />
              Restore snapshot
            </button>
          ) : undefined
        }
      />

      <FadeRise className="split-layout">
        {/* Left: Snapshot Timeline */}
        <div className="card">
          <div className="card-header" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <h2 className="card-title tabular">Snapshots ({filteredRuns.length})</h2>
            <input
              type="date"
              className="input mono"
              aria-label="Filter snapshots by date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
          </div>
          <div className="snapshot-list" data-lenis-prevent>
            {filteredRuns.length === 0 ? (
              <div className="empty-state">No snapshots match this date.</div>
            ) : (
              filteredRuns.map((run) => (
                <button
                  key={run.id}
                  type="button"
                  className={`snapshot-item ${selectedRunId === run.id ? 'active' : ''}`}
                  onClick={() => setSelectedRunId(run.id)}
                >
                  <div className="snapshot-top">
                    <span className="snapshot-date">
                      {run.createdAt.slice(0, 10)} {run.createdAt.slice(11, 16)}
                    </span>
                    <span
                      className={`badge ${
                        run.status === 'completed'
                          ? 'badge-accent'
                          : run.status === 'partial'
                            ? 'badge-warning'
                            : 'badge-danger'
                      }`}
                    >
                      {run.status}
                    </span>
                  </div>
                  <div className="snapshot-meta tabular">
                    <span>{run.issuesCount.toLocaleString()} issues</span>
                    <span>{run.projectsCount} projects</span>
                    {run.anomalyTriggered && (
                      <span style={{ color: 'var(--danger)', fontWeight: 500 }}>Anomaly</span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Right: Manifest Summary + Expandable Inspector + Issues */}
        <div className="card">
          {manifest && (
            <>
              <div className="meta-kv">
                <div>
                  <div className="kv-label">Issues protected</div>
                  <div className="kv-val mono">{manifest.totalIssues.toLocaleString()}</div>
                </div>
                <div>
                  <div className="kv-label">Dedup ratio</div>
                  <div className="kv-val mono" style={{ color: 'var(--accent)' }}>
                    {manifest.dedupSavingsPct.toFixed(1)}% saved
                  </div>
                </div>
                <div>
                  <div className="kv-label">New / reused blobs</div>
                  <div className="kv-val mono">
                    {manifest.attachmentsNewCount.toLocaleString()} / {manifest.attachmentsDedupedCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="kv-label">Manifest digest</div>
                  <ShaChip hash={manifest.manifestSha256} length={8} />
                </div>
              </div>

              <div
                style={{
                  padding: '8px 18px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                  {manifest.s3ManifestKey}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setInspectorOpen((v) => !v)}
                >
                  {inspectorOpen ? 'Hide' : 'Inspect'} manifest
                  {inspectorOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              </div>

              <AnimatePresence initial={false}>
                {inspectorOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.24, ease: VAULT_EASE }}
                    style={{ overflow: 'hidden' }}
                  >
                    <div className="manifest-drawer">
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                          gap: 12,
                        }}
                      >
                        {manifest.projects.map((p) => (
                          <div key={p.key} className="ledger-item">
                            <div className="ledger-row">
                              <div>
                                <span className="ledger-key">{p.key}</span>
                                <span className="ledger-name">{p.name}</span>
                              </div>
                              <span className="ledger-count">{p.issueCount.toLocaleString()}</span>
                            </div>
                            <div className="ledger-track">
                              <div
                                className="ledger-fill"
                                style={{ width: `${Math.round((p.issueCount / maxIssues) * 100)}%` }}
                              />
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              {p.dedupRatioPct.toFixed(1)}% dedup · {p.attachmentCount.toLocaleString()} attachments
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}

          {/* Filter Bar */}
          <div className="card-header" style={{ gap: 10 }}>
            <div className="input-icon-wrap" style={{ flex: 1, minWidth: 200 }}>
              <span className="input-icon">
                <Search size={15} strokeWidth={1.5} />
              </span>
              <input
                type="search"
                className="input"
                placeholder="Search issue key, summary, or assignee…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className="select"
              style={{ width: 175 }}
              aria-label="Filter by project"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="ALL">All projects</option>
              {(manifest?.projects ?? []).map((p) => (
                <option key={p.key} value={p.key}>
                  {p.key} — {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Summary</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Assignee</th>
                  <th>Items</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      Streaming snapshot index from bucket…
                    </td>
                  </tr>
                ) : issues.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      No matching issues found.
                    </td>
                  </tr>
                ) : (
                  issues.map((issue) => (
                    <tr key={issue.issueId}>
                      <td className="mono" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                        {issue.issueKey}
                      </td>
                      <td style={{ maxWidth: 300, color: 'var(--text-primary)' }}>
                        {issue.summary}
                      </td>
                      <td>
                        <span className="badge badge-neutral">{issue.issueType}</span>
                      </td>
                      <td>{issue.status}</td>
                      <td>
                        <span>{issue.assigneeName ?? 'Unassigned'}</span>
                        {!issue.assigneeActive && issue.assigneeName && (
                          <div style={{ fontSize: 11, color: 'var(--warning)' }}>Deactivated</div>
                        )}
                      </td>
                      <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                        {issue.commentsCount}c · {issue.attachmentsCount}a
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => onOpenRestoreIssue(selectedRunId, issue.issueKey)}
                        >
                          Restore
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </FadeRise>
    </div>
  );
};
