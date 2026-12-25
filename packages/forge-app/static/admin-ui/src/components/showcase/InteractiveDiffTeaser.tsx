import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { ShaChip, VAULT_EASE } from './shared';

interface InteractiveDiffTeaserProps {
  onOpenConsole: (tab?: 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings') => void;
}

interface DiffField {
  id: 'summary' | 'description' | 'priority' | 'assignee';
  label: string;
  snapshotValue: string;
  liveValue: string;
  isDeleted?: boolean;
}

const DIFF_FIELDS: DiffField[] = [
  {
    id: 'summary',
    label: 'Summary',
    snapshotValue: 'Implement SSO SAML 2.0 assertion replay guard for Enterprise orgs',
    liveValue: 'SSO SAML guard [overwritten by CSV import]',
  },
  {
    id: 'description',
    label: 'Description',
    snapshotValue: 'Validate InResponseTo + NotOnOrAfter clock skew (±60s) across 3 IdP tenants; attach test matrix v4.',
    liveValue: '(Empty — cleared during bulk edit)',
    isDeleted: true,
  },
  {
    id: 'priority',
    label: 'Priority',
    snapshotValue: 'High',
    liveValue: 'Lowest',
  },
  {
    id: 'assignee',
    label: 'Assignee',
    snapshotValue: 'Priya Nair (deactivated)',
    liveValue: 'Unassigned',
  },
];

const FALLBACK_USERS = [
  { id: 'acc_hannah', label: 'Hannah Brooks (Engineering Lead)' },
  { id: 'acc_daniel', label: 'Daniel Park (Staff Engineer)' },
  { id: 'acc_sofia', label: 'Sofia Martinez (Jira Admin)' },
  { id: 'unassigned', label: 'Leave unassigned' },
];

export const InteractiveDiffTeaser: React.FC<InteractiveDiffTeaserProps> = ({ onOpenConsole }) => {
  const [selected, setSelected] = useState<Record<DiffField['id'], boolean>>({
    summary: true,
    description: true,
    priority: true,
    assignee: true,
  });
  const [fallbackUser, setFallbackUser] = useState('acc_hannah');

  const toggleField = (id: DiffField['id']) => {
    setSelected((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectedCount = useMemo(
    () => DIFF_FIELDS.filter((f) => selected[f.id]).length,
    [selected]
  );

  // Deterministic write estimate: 1 batched issue PUT for standard fields + 1 extra call for fallback user mapping
  const estimatedWrites = useMemo(() => {
    const coreFieldsSelected = selected.summary || selected.description || selected.priority;
    let writes = coreFieldsSelected ? 1 : 0;
    if (selected.assignee) {
      writes += fallbackUser === 'unassigned' ? (coreFieldsSelected ? 0 : 1) : 1;
    }
    return writes;
  }, [selected, fallbackUser]);

  const fallbackLabel = FALLBACK_USERS.find((u) => u.id === fallbackUser)?.label ?? '';

  const getSnapDisplay = (field: DiffField) =>
    field.id === 'assignee' && fallbackUser !== 'unassigned'
      ? `${fallbackLabel.split(' (')[0]} (mapped from Priya Nair)`
      : field.id === 'assignee'
        ? 'Unassigned (skip deactivated user)'
        : field.snapshotValue;

  return (
    <section id="diff-preview" className="vs3-section">
      <div className="vs3-container">
        <div className="vs3-section-head">
          <span className="vs3-section-kicker">
            <span className="vs3-dot" aria-hidden="true" />
            <span>Dry-run diff preview</span>
          </span>
          <h2 className="vs3-section-title">
            Inspect every field before a single write runs.
          </h2>
          <p className="vs3-section-sub">
            Toggle fields below to test how VaultS3 computes safe, field-level restores and resolves
            deactivated assignees before touching your live Jira Cloud project.
          </p>
        </div>

        <div className="vs3-diff-card">
          <div className="vs3-diff-topbar">
            <div className="vs3-diff-title-group">
              <span className="vs3-diff-key">CORE-1842</span>
              <span className="vs3-diff-sub">Snapshot 2026-12-25 02:00 UTC vs Live Jira</span>
            </div>
            <ShaChip
              hash="9f86d081884c"
              full="9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
            />
          </div>

          <div className="vs3-diff-warning">
            <div className="vs3-diff-warning-left">
              <AlertTriangle size={15} strokeWidth={1.5} style={{ flexShrink: 0 }} />
              <span>
                Original assignee <strong>Priya Nair</strong> is deactivated. Choose a fallback user
                before restoring the Assignee field.
              </span>
            </div>
            <select
              className="vs3-select"
              value={fallbackUser}
              onChange={(e) => setFallbackUser(e.target.value)}
              aria-label="Fallback assignee for deactivated user"
            >
              {FALLBACK_USERS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </select>
          </div>

          {/* Desktop side-by-side table (> 680px) */}
          <div className="vs3-diff-table-wrap vs3-diff-desktop">
            <table className="vs3-diff-table">
              <thead>
                <tr>
                  <th style={{ width: 64 }}>Include</th>
                  <th style={{ width: 120 }}>Field</th>
                  <th>Snapshot (2026-12-25 02:00 UTC)</th>
                  <th>Live Jira (CORE-1842)</th>
                </tr>
              </thead>
              <tbody>
                {DIFF_FIELDS.map((field) => {
                  const isChecked = selected[field.id];
                  return (
                    <tr key={field.id} className={isChecked ? '' : 'is-unchecked'}>
                      <td>
                        <input
                          type="checkbox"
                          className="vs3-checkbox"
                          checked={isChecked}
                          onChange={() => toggleField(field.id)}
                          aria-label={`Include ${field.label} in restore`}
                        />
                      </td>
                      <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{field.label}</td>
                      <td>
                        <span className="vs3-val-snap">{getSnapDisplay(field)}</span>
                      </td>
                      <td>
                        <span className={`vs3-val-live ${field.isDeleted ? 'is-deleted' : ''}`}>
                          {field.liveValue}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile touch-friendly stacked diff cards (<= 680px) */}
          <div className="vs3-diff-mobile">
            {DIFF_FIELDS.map((field) => {
              const isChecked = selected[field.id];
              return (
                <label
                  key={field.id}
                  className={`vs3-diff-mcard ${isChecked ? 'is-checked' : 'is-unchecked'}`}
                >
                  <div className="vs3-diff-mcard-head">
                    <span className="vs3-diff-mcard-field">{field.label}</span>
                    <span className="vs3-diff-mcard-tap">
                      <span className="vs3-diff-mcard-status">
                        {isChecked ? 'Restore' : 'Skip'}
                      </span>
                      <input
                        type="checkbox"
                        className="vs3-checkbox"
                        checked={isChecked}
                        onChange={() => toggleField(field.id)}
                        aria-label={`Include ${field.label} in restore`}
                      />
                    </span>
                  </div>
                  <div className="vs3-diff-mcard-pair">
                    <div className="vs3-diff-mcard-block">
                      <span className="vs3-diff-mcard-label">Snapshot</span>
                      <span className="vs3-val-snap">{getSnapDisplay(field)}</span>
                    </div>
                    <div className="vs3-diff-mcard-block">
                      <span className="vs3-diff-mcard-label">Live Jira</span>
                      <span className={`vs3-val-live ${field.isDeleted ? 'is-deleted' : ''}`}>
                        {field.liveValue}
                      </span>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="vs3-diff-footer">
            <div className="vs3-diff-stats">
              <div className="vs3-diff-stat">
                <span className="vs3-diff-stat-label">Fields selected</span>
                <span className="vs3-diff-stat-num">
                  {selectedCount} / {DIFF_FIELDS.length}
                </span>
              </div>

              <div className="vs3-diff-stat">
                <span className="vs3-diff-stat-label">Estimated API writes</span>
                <div style={{ display: 'flex', alignItems: 'center', height: 24, overflow: 'hidden' }}>
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={estimatedWrites}
                      className="vs3-diff-stat-num vs3-diff-stat-num--accent"
                      initial={{ y: 14, opacity: 0 }}
                      animate={{ y: 0, opacity: 1 }}
                      exit={{ y: -14, opacity: 0 }}
                      transition={{ duration: 0.2, ease: VAULT_EASE }}
                    >
                      {estimatedWrites}
                    </motion.span>
                  </AnimatePresence>
                </div>
              </div>

              <div className="vs3-diff-stat">
                <span className="vs3-diff-stat-label">Attachments staged</span>
                <span className="vs3-diff-stat-num">3</span>
              </div>
            </div>

            <button
              type="button"
              className="vs3-btn vs3-btn--primary vs3-diff-cta"
              onClick={() => onOpenConsole('restore')}
            >
              <span>Try Full Restore Console</span>
              <ArrowRight size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
