import React from 'react';
import { ArrowRight, Check } from 'lucide-react';

interface CapabilitiesProps {
  onOpenConsole: (tab?: 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings') => void;
  onNavigate: (targetId: string) => void;
}

const METRICS = [
  { value: '0 bytes', label: 'Customer issue data stored on our servers' },
  { value: '70–90%', label: 'Lower S3 storage cost via SHA-256 deduplication' },
  { value: '70–75%', label: 'Lower price than Rewind and GitProtect' },
  { value: '< 3 min', label: 'One-click AWS CloudFormation setup' },
];

const ANOMALY_BARS = [
  { day: 'Dec 19', pct: 95, drop: false },
  { day: 'Dec 20', pct: 96, drop: false },
  { day: 'Dec 21', pct: 97, drop: false },
  { day: 'Dec 22', pct: 98, drop: false },
  { day: 'Dec 23', pct: 99, drop: false },
  { day: 'Dec 24', pct: 100, drop: false },
  { day: 'Dec 25', pct: 72, drop: true },
];

const RESTORE_PASSES = [
  'Epics and top-level parents',
  'Stories, tasks, and bugs',
  'Subtasks with remapped parents',
  'Issue links and remote links',
  'Comments with original author attribution and worklogs',
  'Attachments streamed from SHA-256 blobs',
  'Active and future sprint assignment',
];

export const MetricsBand: React.FC = () => (
  <section className="sv-metrics" aria-label="Key figures">
    <div className="sv-wrap">
      <div className="sv-metrics-row">
        {METRICS.map((m) => (
          <div key={m.value} className="sv-metric">
            <span className="sv-metric-num">{m.value}</span>
            <span className="sv-metric-label">{m.label}</span>
          </div>
        ))}
      </div>
    </div>
  </section>
);

export const CapabilitiesBento: React.FC<CapabilitiesProps> = () => (
  <section id="capabilities" className="sv-section">
    <div className="sv-wrap">
      <div className="sv-section-intro">
        <h2 className="sv-h2">Everything you need for backup audits and real recovery.</h2>
        <p className="sv-lead">
          No separate add-ons or enterprise tier walls. Every safeguard ships on the standard plan.
        </p>
      </div>

      {/* Feature Row 1 — open editorial split, no nested boxes */}
      <div className="sv-feature-row">
        <div className="sv-feature-copy">
          <h3 className="sv-h3">Mass-deletion alerts before bad scripts compound</h3>
          <p className="sv-body">
            Every full backup compares project issue and attachment counts against the prior run.
            When more than 5% disappears — from a bulk edit, broken automation, or malicious
            action — VaultS3 sends an immediate Slack, Microsoft Teams, email, or webhook alert.
          </p>
          <p className="sv-caption">Configurable threshold per site. Skipped on delta runs so quiet days never trigger false alarms.</p>
        </div>

        <div className="sv-feature-stage">
          <div className="sv-anomaly-meta">
            <span>Project CORE · daily count</span>
            <span className="sv-warn-text">5.0% alert threshold</span>
          </div>
          <div className="sv-bars">
            <div className="sv-bars-thresh" aria-hidden="true" />
            {ANOMALY_BARS.map((bar) => (
              <div key={bar.day} className="sv-bar-col">
                <div className="sv-bar-track">
                  <div
                    className={`sv-bar ${bar.drop ? 'is-drop' : ''}`}
                    style={{ height: `${bar.pct}%` }}
                  />
                </div>
                <span className="sv-bar-lbl">{bar.day.replace('Dec ', '')}</span>
              </div>
            ))}
          </div>
          <div className="sv-anomaly-foot">
            <span className="sv-warn-text">−8.78% detected Dec 25</span>
            <span className="sv-muted">3,120 → 2,846 issues</span>
          </div>
        </div>
      </div>

      {/* Feature Row 2 — reversed split */}
      <div className="sv-feature-row is-reverse">
        <div className="sv-feature-copy">
          <h3 className="sv-h3">Readable archives with no vendor lock-in</h3>
          <p className="sv-body">
            Your bucket stores plain gzipped JSONL files and raw content-addressed attachments
            alongside a human-readable README index. If you uninstall VaultS3 years later, every
            ticket, comment, and file stays accessible with standard CLI tools.
          </p>
          <p className="sv-caption">Supports AWS S3 (STS AssumeRole), Cloudflare R2 (zero egress), and Azure Blob Storage.</p>
        </div>

        <div className="sv-feature-stage sv-tree">
          <div className="sv-tree-line">
            <span className="sv-mono">vaults3-jira/README.txt</span>
            <span className="sv-muted">Recovery guide</span>
          </div>
          <div className="sv-tree-line">
            <span className="sv-mono">vaults3-jira/blobs/sha256/e3/e3b0c4…</span>
            <span className="sv-muted">Deduplicated binary</span>
          </div>
          <div className="sv-tree-line is-hi">
            <span className="sv-mono">snapshots/2026-12-25T02-00-00Z/manifest.json</span>
            <span className="sv-accent-text">SHA-256 checksums</span>
          </div>
          <div className="sv-tree-line">
            <span className="sv-mono">projects/CORE/issues.jsonl.gz</span>
            <span className="sv-muted">1 record per line</span>
          </div>
          <div className="sv-tree-line">
            <span className="sv-mono">projects/CORE/comments.jsonl.gz</span>
            <span className="sv-muted">Full pagination</span>
          </div>
        </div>
      </div>

      {/* Quiet 3-column typographic capability strip — zero boxes, zero pills */}
      <div className="sv-cap-cols">
        <div className="sv-cap-col">
          <h3 className="sv-h4">SOC 2 &amp; ISO 27001 proof PDF</h3>
          <p className="sv-body-sm">
            Export an auditor-ready PDF listing your backup schedule, 90-day success rate, S3
            encryption and versioning checks, last restore test, and manifest SHA-256 hashes.
          </p>
          <ul className="sv-check-list">
            <li><Check size={14} strokeWidth={1.75} /> Generated directly in Node.js</li>
            <li><Check size={14} strokeWidth={1.75} /> Zero raw Jira payloads included</li>
          </ul>
        </div>

        <div className="sv-cap-col">
          <h3 className="sv-h4">SHA-256 attachment deduplication</h3>
          <p className="sv-body-sm">
            Attachments are indexed by content hash and cached across runs with single-flight
            dedup, avoiding redundant uploads and cutting AWS S3 request and storage bills.
          </p>
          <div className="sv-dedup-inline">
            <div className="sv-dedup-inline-row">
              <span className="sv-mono">94.2% reused</span>
              <span className="sv-muted">18,412 / 18,459 blobs</span>
            </div>
            <div className="sv-dedup-track">
              <div className="sv-dedup-bar" style={{ width: '94.2%' }} />
            </div>
          </div>
        </div>

        <div className="sv-cap-col">
          <h3 className="sv-h4">Seven-pass topological restore</h3>
          <ol className="sv-pass-ordered">
            {RESTORE_PASSES.map((p, i) => (
              <li key={p}>
                <span className="sv-mono sv-muted">{i + 1}.</span>
                <span>{p}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  </section>
);

export const FinalCtaBand: React.FC<CapabilitiesProps> = ({
  onOpenConsole,
  onNavigate,
}) => (
  <section className="sv-cta">
    <div className="sv-wrap sv-cta-inner">
      <div>
        <h2 className="sv-cta-h2">Set up your S3 vault in under three minutes.</h2>
        <p className="sv-lead" style={{ marginTop: 12 }}>
          Free for up to 10 Jira Cloud users. Then $1.00 per user each month — annual plans pay for 10 months.
        </p>
      </div>
      <div className="sv-hero-actions">
        <button
          type="button"
          className="sv-btn sv-btn-primary sv-btn-lg"
          onClick={() => onOpenConsole('overview')}
        >
          Open live console
          <ArrowRight size={15} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="sv-btn sv-btn-secondary sv-btn-lg"
          onClick={() => onNavigate('security')}
        >
          Review IAM policy
        </button>
      </div>
    </div>
  </section>
);
