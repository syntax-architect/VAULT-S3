import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, ChevronUp, Download, GitCompare, History, Search, ShieldCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client';
import type { BackupRunDto, SnapshotIntegrityResultDto, SnapshotIssueItem, SnapshotManifestDto } from '../types';
import { FadeRise, SectionHeader, ShaChip, VAULT_EASE } from './MotionPrimitives';

interface SnapshotBrowserProps {
  runs: BackupRunDto[];
  initialRunId?: string | null;
  onOpenRestoreIssue: (runId: string, issueKey: string) => void;
  onOpenRestoreSnapshot: (runId: string) => void;
  onOpenCompare?: (targetRunId: string) => void;
}

export const SnapshotBrowser: React.FC<SnapshotBrowserProps> = ({
  runs,
  initialRunId,
  onOpenRestoreIssue,
  onOpenRestoreSnapshot,
  onOpenCompare,
}) => {
  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId ?? runs[0]?.id ?? '');
  const [manifest, setManifest] = useState<SnapshotManifestDto | null>(null);
  const [issues, setIssues] = useState<SnapshotIssueItem[]>([]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<SnapshotIntegrityResultDto | null>(null);
  const [exporting, setExporting] = useState(false);

  // 220ms search debounce — eliminates redundant bucket scans on every keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const handleVerifyIntegrity = async () => {
    if (!selectedRunId) return;
    setVerifying(true);
    setVerifyResult(null);
    try {
      const res = await api.verifySnapshotIntegrity(selectedRunId);
      setVerifyResult(res);
      if (res.verified) {
        toast.success(`SHA-256 verified across ${res.checkedFiles} files.`);
      } else {
        toast.error(`Integrity alert: ${res.mismatchedFiles.length} mismatched, ${res.missingFiles.length} missing.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Integrity check failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleExportBundle = async () => {
    if (!selectedRunId) return;
    setExporting(true);
    try {
      await api.exportOfflineBundle(selectedRunId);
      toast.success('Portable offline recovery bundle downloaded');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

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
      api.searchSnapshot(selectedRunId, debouncedQuery, projectFilter),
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
  }, [selectedRunId, debouncedQuery, projectFilter]);

  const filteredRuns = dateFilter ? runs.filter((r) => r.createdAt.startsWith(dateFilter)) : runs;
  const maxIssues = Math.max(...(manifest?.projects.map((p) => p.issueCount) ?? [1]), 1);

  return (
    <div className="stack">
      <SectionHeader
        title="Snapshots"
        subtitle="Streamed live in memory from your bucket. Search issues by key, summary, or project."
        actions={
          selectedRunId ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleVerifyIntegrity}
                disabled={verifying}
              >
                <ShieldCheck size={14} strokeWidth={1.6} />
                {verifying ? 'Verifying…' : 'Verify SHA-256'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleExportBundle}
                disabled={exporting}
              >
                <Download size={14} strokeWidth={1.6} />
                {exporting ? 'Exporting…' : 'Offline bundle'}
              </button>
              {onOpenCompare && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onOpenCompare(selectedRunId)}
                >
                  <GitCompare size={14} strokeWidth={1.6} />
                  Compare / Drift
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onOpenRestoreSnapshot(selectedRunId)}
              >
                <History size={14} strokeWidth={1.6} />
                Restore snapshot
              </button>
            </div>
          ) : undefined
        }
      />

      {verifyResult && (
        <div
          className="card card-pad"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            borderColor: verifyResult.verified ? 'var(--accent)' : 'var(--danger)',
          }}
        >
          {verifyResult.verified ? (
            <ShieldCheck size={18} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          ) : (
            <ShieldAlert size={18} style={{ color: 'var(--danger)', flexShrink: 0 }} />
          )}
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 500, fontSize: 13.5, color: 'var(--text-primary)' }}>
              {verifyResult.verified
                ? `Cryptographic integrity verified (${verifyResult.checkedFiles} files matched SHA-256)`
                : `Integrity mismatch detected (${verifyResult.mismatchedFiles.length} corrupted, ${verifyResult.missingFiles.length} missing)`}
            </div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Manifest hash: {verifyResult.manifestHashMatches ? 'PASS' : 'MISMATCH'} · Checked {verifyResult.checkedAt.slice(0, 19).replace('T', ' ')} UTC
            </div>
          </div>
        </div>
      )}

      <FadeRise className="split-layout">
        {/* Snapshot Timeline (vertical desktop / horizontal scroll mobile) */}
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

        {/* Manifest Summary + Expandable Inspector + Issues */}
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
                  {manifest.dedupSavingsPct > 0 && manifest.bytesUploaded > 0 && (
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      ~${(((manifest.bytesUploaded / Math.max(0.05, 1 - manifest.dedupSavingsPct / 100)) * (manifest.dedupSavingsPct / 100) / 1e9) * 0.023 * 12).toFixed(2)}/yr S3 est.
                    </div>
                  )}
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
                  padding: '8px 16px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <span
                  className="mono"
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: 11.5,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: '100%',
                  }}
                >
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
                          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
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

          {/* Filter Bar with Horizontal Project Chips */}
          <div className="card-header" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div className="input-icon-wrap" style={{ width: '100%' }}>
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
            <div className="filter-scroll" role="tablist" aria-label="Filter by project">
              <button
                type="button"
                className={`chip-btn ${projectFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setProjectFilter('ALL')}
              >
                All projects
              </button>
              {(manifest?.projects ?? []).map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className={`chip-btn mono ${projectFilter === p.key ? 'active' : ''}`}
                  onClick={() => setProjectFilter(p.key)}
                >
                  {p.key}
                </button>
              ))}
            </div>
          </div>

          {/* Desktop Table */}
          <div className="desktop-table-only table-wrap">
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

          {/* Mobile Touch Cards */}
          <div className="mobile-cards-only">
            {loading ? (
              <div className="empty-state">Streaming snapshot index…</div>
            ) : issues.length === 0 ? (
              <div className="empty-state">No matching issues found.</div>
            ) : (
              issues.map((issue) => (
                <div key={issue.issueId} className="mobile-record-card">
                  <div className="mobile-record-top">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="mono" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                          {issue.issueKey}
                        </span>
                        <span className="badge badge-neutral">{issue.issueType}</span>
                      </div>
                      <div style={{ fontSize: 13.5, color: 'var(--text-primary)', marginTop: 4 }}>
                        {issue.summary}
                      </div>
                    </div>
                  </div>
                  <div className="mobile-record-meta">
                    <span>{issue.status}</span>
                    <span>
                      {issue.assigneeName ?? 'Unassigned'}
                      {!issue.assigneeActive && issue.assigneeName ? ' (deactivated)' : ''}
                    </span>
                    <span className="mono">
                      {issue.commentsCount}c · {issue.attachmentsCount}a
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <ShaChip hash={manifest?.manifestSha256} length={6} />
                    <button
                      type="button"
                      className="btn btn-secondary btn-touch"
                      onClick={() => onOpenRestoreIssue(selectedRunId, issue.issueKey)}
                    >
                      Restore
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </FadeRise>
    </div>
  );
};
