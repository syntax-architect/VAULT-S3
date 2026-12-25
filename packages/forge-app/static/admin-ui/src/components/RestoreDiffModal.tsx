import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, CheckCircle2, History, ShieldCheck, X } from 'lucide-react';
import { api } from '../api/client';
import type { DryRunDiffReport, RestoreExecutionResult, RestoreScopeType } from '../types';
import { VAULT_EASE } from './MotionPrimitives';

interface RestoreDiffModalProps {
  open: boolean;
  sourceRunId: string;
  initialIssueKey?: string;
  initialScope?: RestoreScopeType;
  onClose: () => void;
  onExecuted: (result: RestoreExecutionResult) => void;
}

const SCOPES: Array<{ id: RestoreScopeType; label: string }> = [
  { id: 'single_issue', label: 'Single issue' },
  { id: 'jql_batch', label: 'JQL batch' },
  { id: 'project', label: 'Entire project' },
];

export const RestoreDiffModal: React.FC<RestoreDiffModalProps> = ({
  open,
  sourceRunId,
  initialIssueKey,
  initialScope,
  onClose,
  onExecuted,
}) => {
  const [scope, setScope] = useState<RestoreScopeType>(initialScope ?? 'single_issue');
  const [issueKey, setIssueKey] = useState(initialIssueKey ?? 'CORE-1842');
  const [jql, setJql] = useState('project = "CORE" AND updated >= -2d');
  const [targetProjectKey, setTargetProjectKey] = useState('CORE');

  const [report, setReport] = useState<DryRunDiffReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [fallbackUser, setFallbackUser] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RestoreExecutionResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setConfirmed(false);
    setError(null);
    setScope(initialScope ?? 'single_issue');
    if (initialIssueKey) setIssueKey(initialIssueKey);
  }, [open, initialIssueKey, initialScope]);

  const runDryRun = async (nextScope = scope) => {
    if (!sourceRunId) return;
    setLoading(true);
    setError(null);
    setConfirmed(false);
    setResult(null);
    try {
      const diff = await api.createDryRunRestore({
        sourceRunId,
        scopeType: nextScope,
        issueKey: nextScope === 'single_issue' ? issueKey.trim() : undefined,
        jql: nextScope === 'jql_batch' ? jql.trim() : undefined,
        projectKey: nextScope === 'project' ? targetProjectKey.trim() : undefined,
        targetProjectKey: nextScope === 'project' ? targetProjectKey.trim() : undefined,
      });
      setReport(diff);
      const initialSelection: Record<string, boolean> = {};
      for (const issue of diff.issues) {
        for (const f of issue.fields) {
          if (f.changed) {
            initialSelection[`${issue.issueKey}:${f.field}`] = f.recommended;
          }
        }
      }
      setSelected(initialSelection);
      if (diff.availableFallbackUsers[0]) {
        setFallbackUser(diff.availableFallbackUsers[0].accountId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compute dry-run diff.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && sourceRunId) {
      void runDryRun(scope);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceRunId, scope]);

  const selectedFieldsMap = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    for (const [k, checked] of Object.entries(selected)) {
      if (!checked) continue;
      const idx = k.indexOf(':');
      const key = k.slice(0, idx);
      const field = k.slice(idx + 1);
      if (!map[key]) map[key] = [];
      map[key].push(field);
    }
    return map;
  }, [selected]);

  const selectedCount = useMemo(
    () => Object.values(selectedFieldsMap).reduce((sum, list) => sum + list.length, 0),
    [selectedFieldsMap]
  );

  const toggleField = (key: string) => {
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleExecute = async () => {
    if (!report || !confirmed) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executeRestore({
        restoreJobId: report.restoreJobId,
        dryRunConfirmed: true,
        selectedFields: selectedFieldsMap,
        fallbackAssigneeAccountId: fallbackUser || undefined,
      });
      setResult(res);
      onExecuted(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore execution failed.');
    } finally {
      setExecuting(false);
    }
  };

  const hasDeactivatedAssignee = Boolean(
    report?.warnings.some((w) => w.code === 'deactivated_assignee')
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-modal-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: VAULT_EASE }}
          onClick={onClose}
          data-lenis-prevent
        >
          <motion.div
            className="modal-panel"
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="sheet-handle" aria-hidden="true" />
            <div className="modal-header">
              <div>
                <h2 className="modal-title" id="restore-modal-title">
                  Dry-run restore diff preview
                </h2>
                <p className="card-desc">
                  Inspect exact field differences from <span className="mono">{sourceRunId}</span> before writing to live Jira.
                </p>
              </div>
              <button type="button" className="btn-icon" onClick={onClose} aria-label="Close dialog">
                <X size={16} strokeWidth={1.6} />
              </button>
            </div>

            <div className="modal-body" data-lenis-prevent>
              {/* Scope tabs + counts */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div className="tab-bar" role="tablist" aria-label="Restore scope">
                  {SCOPES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`tab-btn ${scope === s.id ? 'active' : ''}`}
                      onClick={() => setScope(s.id)}
                    >
                      {scope === s.id && (
                        <motion.span
                          layoutId="restore-scope-pill"
                          className="tab-btn-bg"
                          transition={{ duration: 0.22, ease: VAULT_EASE }}
                        />
                      )}
                      <span className="tab-btn-label">{s.label}</span>
                    </button>
                  ))}
                </div>

                {report && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge badge-accent tabular">{report.createdCount} create</span>
                    <span className="badge badge-neutral tabular">{report.updatedCount} update</span>
                    <span className="badge badge-neutral tabular">{report.skippedCount} skip</span>
                    <span className="badge badge-warning tabular">
                      {report.estimatedApiWrites} API writes
                    </span>
                  </div>
                )}
              </div>

              {/* Scope inputs */}
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                {scope === 'single_issue' && (
                  <div className="field" style={{ flex: 1, minWidth: 200 }}>
                    <label className="field-label" htmlFor="diff-issue-key">Issue key</label>
                    <input
                      id="diff-issue-key"
                      className="input mono"
                      value={issueKey}
                      onChange={(e) => setIssueKey(e.target.value)}
                    />
                  </div>
                )}
                {scope === 'jql_batch' && (
                  <div className="field" style={{ flex: 1, minWidth: 240 }}>
                    <label className="field-label" htmlFor="diff-jql">Scoped JQL filter</label>
                    <input
                      id="diff-jql"
                      className="input mono"
                      value={jql}
                      onChange={(e) => setJql(e.target.value)}
                    />
                  </div>
                )}
                {scope === 'project' && (
                  <div className="field" style={{ flex: 1, minWidth: 200 }}>
                    <label className="field-label" htmlFor="diff-project">Target project key</label>
                    <input
                      id="diff-project"
                      className="input mono"
                      value={targetProjectKey}
                      onChange={(e) => setTargetProjectKey(e.target.value)}
                    />
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-touch"
                  onClick={() => runDryRun(scope)}
                  disabled={loading}
                >
                  {loading ? 'Refreshing…' : 'Refresh diff'}
                </button>
              </div>

              {error && (
                <div className="banner banner-danger">
                  <AlertTriangle size={16} strokeWidth={1.6} className="banner-icon" />
                  <div className="banner-body">
                    <div className="banner-title">Error</div>
                    <p className="banner-text">{error}</p>
                  </div>
                </div>
              )}

              {result ? (
                <div className="banner banner-accent">
                  <CheckCircle2 size={18} strokeWidth={1.6} className="banner-icon" />
                  <div className="banner-body">
                    <div className="banner-title">Restore completed</div>
                    <p className="banner-text tabular">
                      {result.summary} Executed {result.apiWritesExecuted} Jira REST API v3 write call(s).
                    </p>
                  </div>
                </div>
              ) : loading ? (
                <div className="empty-state">Comparing snapshot against live Jira Cloud…</div>
              ) : (
                report && (
                  <>
                    {report.warnings.length > 0 && (
                      <div className="banner banner-warning" style={{ flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
                          <AlertTriangle size={16} strokeWidth={1.6} className="banner-icon" />
                          <div className="banner-body">
                            <div className="banner-title">
                              Pre-restore warnings ({report.warnings.length})
                            </div>
                            <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                              {report.warnings.map((w, idx) => (
                                <li key={idx}>
                                  {w.message}{' '}
                                  {w.affectedIssues.length > 0 && (
                                    <span className="mono">({w.affectedIssues.join(', ')})</span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>

                        {hasDeactivatedAssignee && report.availableFallbackUsers.length > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', width: '100%' }}>
                            <label className="field-label" htmlFor="fallback-user">
                              Fallback assignee:
                            </label>
                            <select
                              id="fallback-user"
                              className="select"
                              style={{ flex: 1, minWidth: 220, maxWidth: 320 }}
                              value={fallbackUser}
                              onChange={(e) => setFallbackUser(e.target.value)}
                            >
                              {report.availableFallbackUsers.map((u) => (
                                <option key={u.accountId} value={u.accountId}>
                                  {u.displayName}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {report.issues.map((issue) => (
                      <div key={issue.issueKey} className="card" style={{ boxShadow: 'none' }}>
                        <div className="card-header" style={{ padding: '10px 14px', background: 'var(--bg-canvas)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong className="mono" style={{ color: 'var(--text-primary)' }}>
                              {issue.issueKey}
                            </strong>
                            <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                              {issue.summary}
                            </span>
                            <span className="badge badge-neutral">{issue.issueType}</span>
                            <span className={`badge ${issue.action === 'create' ? 'badge-accent' : 'badge-neutral'}`}>
                              {issue.action}
                            </span>
                          </div>
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {issue.commentsToRestore}c · {issue.attachmentsToRestore}a
                          </span>
                        </div>

                        {/* Desktop Side-by-Side Table */}
                        <div className="desktop-table-only table-wrap">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th style={{ width: 42 }} />
                                <th style={{ width: 170 }}>Field</th>
                                <th>Snapshot value</th>
                                <th>Current live value</th>
                              </tr>
                            </thead>
                            <tbody>
                              {issue.fields.map((f) => {
                                const key = `${issue.issueKey}:${f.field}`;
                                const isChecked = Boolean(selected[key]);
                                return (
                                  <tr key={key} className={isChecked ? 'row-selected' : ''}>
                                    <td>
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        disabled={!f.changed}
                                        aria-label={`Restore ${f.label} for ${issue.issueKey}`}
                                        onChange={() => toggleField(key)}
                                        style={{ accentColor: 'var(--accent)', width: 15, height: 15 }}
                                      />
                                    </td>
                                    <td>
                                      <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                                        {f.label}
                                      </span>
                                      {!f.changed && (
                                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Unchanged</div>
                                      )}
                                    </td>
                                    <td className={f.changed ? 'diff-snap' : 'diff-same'}>
                                      {f.snapshotValue}
                                    </td>
                                    <td className={f.changed ? 'diff-live' : 'diff-same'}>
                                      {f.currentLiveValue}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Mobile Stacked Thumb-Friendly Diff Cards */}
                        <div className="mobile-cards-only">
                          {issue.fields.map((f) => {
                            const key = `${issue.issueKey}:${f.field}`;
                            const isChecked = Boolean(selected[key]);
                            return (
                              <label
                                key={key}
                                className={`diff-mobile-card ${isChecked ? 'selected' : ''}`}
                                style={{ cursor: f.changed ? 'pointer' : 'default' }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      disabled={!f.changed}
                                      onChange={() => toggleField(key)}
                                      style={{ accentColor: 'var(--accent)', width: 18, height: 18 }}
                                    />
                                    <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                                      {f.label}
                                    </span>
                                  </div>
                                  {!f.changed && <span className="badge badge-neutral">Unchanged</span>}
                                </div>
                                <div className={f.changed ? 'diff-mobile-box diff-snap' : 'diff-mobile-box diff-same'}>
                                  <div style={{ fontSize: 10.5, opacity: 0.78, marginBottom: 2 }}>Snapshot</div>
                                  {f.snapshotValue}
                                </div>
                                <div className={f.changed ? 'diff-mobile-box diff-live' : 'diff-mobile-box diff-same'}>
                                  <div style={{ fontSize: 10.5, opacity: 0.78, marginBottom: 2 }}>Live Jira</div>
                                  {f.currentLiveValue}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </>
                )
              )}
            </div>

            <div className="modal-footer">
              {result ? (
                <>
                  <span className="badge badge-accent">Audit log recorded</span>
                  <button type="button" className="btn btn-primary btn-touch" onClick={onClose}>
                    Done
                  </button>
                </>
              ) : (
                <>
                  <label className="checkbox-row" style={{ maxWidth: 500 }}>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    <span>
                      I reviewed this dry-run diff ({selectedCount} selected change(s)) and confirm executing writes to live Jira Cloud.
                    </span>
                  </label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="badge badge-neutral">
                      <ShieldCheck size={12} strokeWidth={1.6} />
                      Dry-run gated
                    </span>
                    <button type="button" className="btn btn-secondary btn-touch" onClick={onClose}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-touch"
                      disabled={!confirmed || executing || selectedCount === 0 || !report}
                      onClick={handleExecute}
                    >
                      <History size={14} strokeWidth={1.6} />
                      {executing ? 'Executing…' : 'Execute restore'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
