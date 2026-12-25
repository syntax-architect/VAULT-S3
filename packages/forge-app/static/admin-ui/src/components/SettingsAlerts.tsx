import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Bell, Check, Clock, Send, Trash2 } from 'lucide-react';
import type {
  AlertChannelDto,
  AlertChannelType,
  BackupScheduleDto,
  CreateAlertChannelPayload,
} from '../types';
import { FadeRise, SectionHeader, VAULT_EASE } from './MotionPrimitives';

interface SettingsAlertsProps {
  schedule: BackupScheduleDto | null;
  alerts: AlertChannelDto[];
  onSaveSchedule: (next: BackupScheduleDto) => Promise<void>;
  onCreateAlert: (payload: CreateAlertChannelPayload) => Promise<void>;
  onDeleteAlert: (id: string) => Promise<void>;
  onTestAlert: (id: string) => Promise<void>;
}

const PRESETS = [
  { label: 'Every 6h', cron: '0 */6 * * *' },
  { label: 'Every 12h', cron: '0 */12 * * *' },
  { label: 'Daily 02:00', cron: '0 2 * * *' },
  { label: 'Weekly Sun', cron: '0 2 * * 0' },
];

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
];

export const SettingsAlerts: React.FC<SettingsAlertsProps> = ({
  schedule,
  alerts,
  onSaveSchedule,
  onCreateAlert,
  onDeleteAlert,
  onTestAlert,
}) => {
  const [form, setForm] = useState<BackupScheduleDto>(
    schedule ?? {
      enabled: true,
      cronExpression: '0 2 * * *',
      timezone: 'UTC',
      projectFilter: [],
      includeAttachments: true,
      anomalyDropThresholdPct: 5,
    }
  );
  const [projectsText, setProjectsText] = useState((schedule?.projectFilter ?? []).join(', '));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [channelType, setChannelType] = useState<AlertChannelType>('slack');
  const [label, setLabel] = useState('');
  const [target, setTarget] = useState('');
  const [notifySuccess, setNotifySuccess] = useState(false);
  const [notifyFailure, setNotifyFailure] = useState(true);
  const [notifyAnomaly, setNotifyAnomaly] = useState(true);
  const [addingAlert, setAddingAlert] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  useEffect(() => {
    if (schedule) {
      setForm(schedule);
      setProjectsText(schedule.projectFilter.join(', '));
    }
  }, [schedule]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      const parsedProjects = projectsText
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean);
      await onSaveSchedule({ ...form, projectFilter: parsedProjects });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleAddAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !target.trim()) return;
    setAddingAlert(true);
    try {
      await onCreateAlert({
        channelType,
        label: label.trim(),
        target: target.trim(),
        notifyOnSuccess: notifySuccess,
        notifyOnFailure: notifyFailure,
        notifyOnAnomaly: notifyAnomaly,
      });
      setLabel('');
      setTarget('');
    } finally {
      setAddingAlert(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      await onTestAlert(id);
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="stack">
      <SectionHeader
        title="Schedules & alerts"
        subtitle="Configure automated snapshot cadence, Anomaly Guard thresholds, and encrypted alert destinations."
      />

      <FadeRise>
        <form className="card" onSubmit={handleSave}>
          <div className="card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Clock size={16} strokeWidth={1.5} style={{ color: 'var(--text-muted)' }} />
              <div>
                <h2 className="card-title">Backup schedule &amp; Anomaly Guard</h2>
                <p className="card-desc">Evaluated hourly by the Forge scheduled trigger dispatcher.</p>
              </div>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>Enabled</span>
            </label>
          </div>

          <div className="card-pad stack">
            <div className="field">
              <span className="field-label">Cadence preset</span>
              <div className="tab-bar" role="tablist" aria-label="Schedule cadence presets">
                {PRESETS.map((p) => (
                  <button
                    key={p.cron}
                    type="button"
                    className={`tab-btn ${form.cronExpression === p.cron ? 'active' : ''}`}
                    onClick={() => setForm({ ...form, cronExpression: p.cron })}
                  >
                    {form.cronExpression === p.cron && (
                      <motion.span
                        layoutId="schedule-preset-pill"
                        className="tab-btn-bg"
                        transition={{ duration: 0.22, ease: VAULT_EASE }}
                      />
                    )}
                    <span className="tab-btn-label">{p.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="cron-input">Cron expression</label>
                <input
                  id="cron-input"
                  className="input mono"
                  value={form.cronExpression}
                  onChange={(e) => setForm({ ...form, cronExpression: e.target.value })}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="tz-select">Timezone</label>
                <select
                  id="tz-select"
                  className="select"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                >
                  {TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="proj-filter">Project filter</label>
                <input
                  id="proj-filter"
                  className="input mono"
                  value={projectsText}
                  onChange={(e) => setProjectsText(e.target.value)}
                  placeholder="All projects (e.g. CORE, PAY)"
                />
                <span className="field-hint">Comma-separated Jira project keys.</span>
              </div>

              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label className="field-label" htmlFor="anomaly-range">
                    Anomaly Guard drop threshold
                  </label>
                  <span className="mono" style={{ color: 'var(--accent)', fontWeight: 500 }}>
                    {form.anomalyDropThresholdPct.toFixed(1)}%
                  </span>
                </div>
                <input
                  id="anomaly-range"
                  type="range"
                  min={1}
                  max={50}
                  step={0.5}
                  className="range-slider"
                  value={form.anomalyDropThresholdPct}
                  onChange={(e) =>
                    setForm({ ...form, anomalyDropThresholdPct: Number(e.target.value) })
                  }
                />
                <span className="field-hint">
                  Alerts immediately if issue or attachment counts drop more than this % vs. prior full run.
                </span>
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.includeAttachments}
                onChange={(e) => setForm({ ...form, includeAttachments: e.target.checked })}
              />
              <span>
                Include attachments (deduplicated via SHA-256 content addressing)
              </span>
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {savedNotice && (
                <span className="badge badge-accent">
                  <Check size={12} strokeWidth={2} />
                  Saved
                </span>
              )}
              <button type="submit" className="btn btn-primary btn-touch" disabled={saving}>
                <Check size={14} strokeWidth={1.8} />
                {saving ? 'Saving…' : 'Save schedule'}
              </button>
            </div>
          </div>
        </form>
      </FadeRise>

      <FadeRise delay={0.05} className="card">
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Bell size={16} strokeWidth={1.5} style={{ color: 'var(--text-muted)' }} />
            <div>
              <h2 className="card-title">Alert channels</h2>
              <p className="card-desc">Destinations are encrypted at rest with AES-256-GCM.</p>
            </div>
          </div>
        </div>

        {/* Desktop Table */}
        <div className="desktop-table-only table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Label</th>
                <th>Destination</th>
                <th>Triggers</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {alerts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="empty-state">
                    No alert channels configured yet.
                  </td>
                </tr>
              ) : (
                alerts.map((ch) => (
                  <tr key={ch.id}>
                    <td>
                      <span className="badge badge-neutral" style={{ textTransform: 'capitalize' }}>
                        {ch.channelType}
                      </span>
                    </td>
                    <td style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{ch.label}</td>
                    <td className="mono">{ch.targetPreview}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {ch.notifyOnAnomaly && <span className="badge badge-danger">Anomaly</span>}
                        {ch.notifyOnFailure && <span className="badge badge-warning">Failure</span>}
                        {ch.notifyOnSuccess && <span className="badge badge-accent">Success</span>}
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={testingId === ch.id}
                          onClick={() => handleTest(ch.id)}
                        >
                          <Send size={12} strokeWidth={1.6} />
                          {testingId === ch.id ? 'Sending…' : 'Test alert'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          aria-label={`Delete ${ch.label}`}
                          onClick={() => onDeleteAlert(ch.id)}
                        >
                          <Trash2 size={13} strokeWidth={1.6} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Alert Cards */}
        <div className="mobile-cards-only">
          {alerts.length === 0 ? (
            <div className="empty-state">No alert channels configured yet.</div>
          ) : (
            alerts.map((ch) => (
              <div key={ch.id} className="mobile-record-card">
                <div className="mobile-record-top">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{ch.label}</span>
                      <span className="badge badge-neutral" style={{ textTransform: 'capitalize' }}>
                        {ch.channelType}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                      {ch.targetPreview}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {ch.notifyOnAnomaly && <span className="badge badge-danger">Anomaly</span>}
                  {ch.notifyOnFailure && <span className="badge badge-warning">Failure</span>}
                  {ch.notifyOnSuccess && <span className="badge badge-accent">Success</span>}
                </div>
                <div className="mobile-record-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-touch"
                    disabled={testingId === ch.id}
                    onClick={() => handleTest(ch.id)}
                  >
                    <Send size={13} strokeWidth={1.6} />
                    {testingId === ch.id ? 'Sending…' : 'Test alert'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-touch"
                    onClick={() => onDeleteAlert(ch.id)}
                  >
                    <Trash2 size={13} strokeWidth={1.6} />
                    Remove
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <form
          onSubmit={handleAddAlert}
          style={{
            padding: '18px 20px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-canvas)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
            Add notification channel
          </div>
          <div className="form-grid-3">
            <div className="field">
              <label className="field-label" htmlFor="ch-type">Channel</label>
              <select
                id="ch-type"
                className="select"
                value={channelType}
                onChange={(e) => setChannelType(e.target.value as AlertChannelType)}
              >
                <option value="slack">Slack</option>
                <option value="teams">Microsoft Teams</option>
                <option value="email">Email</option>
                <option value="webhook">Webhook</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ch-label">Label</label>
              <input
                id="ch-label"
                className="input"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={channelType === 'email' ? 'Ops team' : '#jira-backups'}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ch-target">
                {channelType === 'email' ? 'Email address' : 'HTTPS webhook URL'}
              </label>
              <input
                id="ch-target"
                className="input mono"
                required
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={
                  channelType === 'email'
                    ? 'alerts@company.com'
                    : channelType === 'slack'
                      ? 'https://hooks.slack.com/services/...'
                      : 'https://...'
                }
              />
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={notifyAnomaly}
                  onChange={(e) => setNotifyAnomaly(e.target.checked)}
                />
                <span>Anomaly Guard</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={notifyFailure}
                  onChange={(e) => setNotifyFailure(e.target.checked)}
                />
                <span>Failure</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={notifySuccess}
                  onChange={(e) => setNotifySuccess(e.target.checked)}
                />
                <span>Success</span>
              </label>
            </div>
            <button type="submit" className="btn btn-primary btn-touch" disabled={addingAlert}>
              {addingAlert ? 'Adding…' : 'Add channel'}
            </button>
          </div>
        </form>
      </FadeRise>
    </div>
  );
};
