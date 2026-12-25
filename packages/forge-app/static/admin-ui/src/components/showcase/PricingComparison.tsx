import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Check, ChevronDown, Minus } from 'lucide-react';
import { VAULT_EASE } from './shared';

interface PricingComparisonProps {
  onLayoutChange?: () => void;
}

/**
 * Tiered monthly VaultS3 pricing per project.md:
 *   - <= 10 users: Free
 *   - 11–100 users: $1.00 / user / mo
 *   - 101–250 users: $0.80 / user / mo
 *   - 251–500 users: $0.60 / user / mo
 *   - Annual billing: 10 months (2 months free)
 */
function calcVaultS3Monthly(users: number): { monthly: number; breakdown: string } {
  if (users <= 10) {
    return { monthly: 0, breakdown: 'Free tier up to 10 Jira users' };
  }
  const b1 = Math.min(users, 100);
  const b2 = Math.max(0, Math.min(users, 250) - 100);
  const b3 = Math.max(0, users - 250);
  const monthly = b1 * 1.0 + b2 * 0.8 + b3 * 0.6;
  const parts: string[] = [];
  if (b1 > 0) parts.push(`${b1} × $1.00`);
  if (b2 > 0) parts.push(`${b2} × $0.80`);
  if (b3 > 0) parts.push(`${b3} × $0.60`);
  return { monthly, breakdown: parts.join(' + ') };
}

function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

const MATRIX_ROWS: Array<{
  feature: string;
  vaults3: string;
  rewind: string;
  gitprotect: string;
  native: string;
}> = [
  {
    feature: 'Jira Standard plan support',
    vaults3: 'Included',
    rewind: 'Included',
    gitprotect: 'Included',
    native: 'Locked out',
  },
  {
    feature: 'BYO S3 / R2 / Azure Blob',
    vaults3: 'Included',
    rewind: '$520/mo Adv tier',
    gitprotect: 'Included',
    native: 'Premium/Ent only',
  },
  {
    feature: 'Retention limit',
    vaults3: 'Your bucket policy',
    rewind: 'Plan-capped',
    gitprotect: 'Plan-capped',
    native: '30 days max',
  },
  {
    feature: 'Single-issue dry-run diff',
    vaults3: 'Included',
    rewind: 'Partial',
    gitprotect: 'No preview diff',
    native: 'Whole-app only',
  },
  {
    feature: 'SHA-256 attachment dedup',
    vaults3: 'Included',
    rewind: 'Vendor-managed',
    gitprotect: 'Vendor-managed',
    native: 'Not exposed',
  },
  {
    feature: 'SOC 2 / ISO 27001 proof PDF',
    vaults3: '1-click export',
    rewind: 'Not bundled',
    gitprotect: 'Enterprise tier',
    native: 'No',
  },
  {
    feature: 'Portable JSONL exit archive',
    vaults3: 'Included',
    rewind: 'Proprietary',
    gitprotect: 'Proprietary',
    native: 'Proprietary',
  },
];

const FAQ_ITEMS = [
  {
    q: 'What changed with Atlassian’s March 30, 2026 Backup API shutdown?',
    a: 'Atlassian permanently deactivated /rest/backup/1/export/runbackup, returning HTTP 403 ("This feature is only accessible from the UI"). Teams relying on cron/Python backup scripts lost automated backups overnight. VaultS3 uses the supported 2026 REST API v3 pipeline (POST /rest/api/3/search/jql + bulkfetch) natively through Atlassian Forge.',
  },
  {
    q: 'What does Zero Data Custody mean in practice?',
    a: 'Your Jira issues, comments, worklogs, and attachments never rest in our PostgreSQL database, Redis, or any vendor-owned S3 bucket. Our worker streams gzipped JSONL chunks and content-addressed blobs directly through memory into your storage bucket, keeping only run counts, audit logs, and manifest SHA-256 hashes.',
  },
  {
    q: 'Why is s3:DeleteObject omitted from the IAM policy?',
    a: 'Least-privilege immutability protects you against accidental misconfiguration or compromised credentials. VaultS3 only requests PutObject, GetObject, ListBucket, GetBucketVersioning, and GetEncryptionConfiguration. Lifecycle expiry and deletion stay strictly under your own AWS bucket policy.',
  },
  {
    q: 'Does VaultS3 work on Jira Cloud Standard plans?',
    a: 'Yes. Atlassian’s native Backup & Restore is restricted to Premium and Enterprise plans with a 30-day retention cap and whole-app restore only. VaultS3 installs on Jira Cloud Standard, Premium, and Enterprise with custom retention controlled by your own bucket.',
  },
  {
    q: 'What happens if we uninstall VaultS3 later?',
    a: 'Zero lock-in. Every snapshot in your bucket is stored as open, human-readable JSONL plus standard attachment files addressed by SHA-256 hash alongside a README.txt index. You can inspect, grep, or archive 100% of your Jira history without VaultS3 installed.',
  },
];

export const PricingComparison: React.FC<PricingComparisonProps> = ({ onLayoutChange }) => {
  const [users, setUsers] = useState(100);
  const [billing, setBilling] = useState<'monthly' | 'annual'>('annual');
  const [openFaq, setOpenFaq] = useState<number>(0);

  const sliderPct = ((users - 10) / (500 - 10)) * 100;

  const pricing = useMemo(() => {
    const v3 = calcVaultS3Monthly(users);
    const multiplier = billing === 'annual' ? 10 : 1;
    const vs3Display = v3.monthly * multiplier;
    const vs3Annual = v3.monthly * 10;

    // Published 100-user reference prices from project.md (scaled linearly outside 100u for transparency)
    const scale = users / 100;
    const rewindLowMonthly = Math.round(400 * scale);
    const rewindHighMonthly = Math.round(520 * scale);
    const gitProtectMonthly = Math.round(400 * scale);
    const hycuMonthly = Math.round(400 * scale);

    const periodMonths = billing === 'annual' ? 12 : 1;

    return {
      vs3Display,
      vs3Annual,
      breakdown: v3.breakdown,
      rewindDisplay: `${formatUsd(rewindLowMonthly * periodMonths)}–${formatUsd(rewindHighMonthly * periodMonths)}`,
      rewindSaveAnnual: rewindHighMonthly * 12 - vs3Annual,
      rewindLowSaveAnnual: rewindLowMonthly * 12 - vs3Annual,
      gitProtectDisplay: formatUsd(gitProtectMonthly * periodMonths),
      gitProtectSaveAnnual: gitProtectMonthly * 12 - vs3Annual,
      hycuDisplay: formatUsd(hycuMonthly * periodMonths),
      hycuSaveAnnual: hycuMonthly * 12 - vs3Annual,
      periodLabel: billing === 'annual' ? '/yr' : '/mo',
      isReference100: users === 100,
    };
  }, [users, billing]);

  return (
    <section id="pricing" className="vs3-section">
      <div className="vs3-container">
        <div className="vs3-section-head">
          <h2 className="vs3-section-title">
            Transparent pricing, no storage markup.
          </h2>
          <p className="vs3-section-sub">
            Legacy vendors charge $400–$520 a month for 100 users largely to cover S3 storage.
            Bring your own bucket and pick from Starter ($29/mo), Pro ($79/mo), or Enterprise ($199/mo) with 1, 3, 6 &amp; 12-month crafted discounts up to 25% off — plus 15% off &amp; $25 credit referrals.
          </p>
        </div>

        {/* 3 Plans Summary Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
            marginBottom: 24,
          }}
        >
          {[
            { name: 'Starter', price: '$29/mo', sub: 'Free ≤10 users · Daily BYO-S3 backups', badge: null },
            { name: 'Pro', price: '$79/mo', sub: '12-cat config · Compare & Drift · SOC 2 PDF', badge: 'Most Popular' },
            { name: 'Enterprise', price: '$199/mo', sub: 'WORM Object Lock · BYOK KMS · RBAC SLA', badge: 'Ransomware-Ready' },
          ].map((p) => (
            <div
              key={p.name}
              style={{
                padding: '16px 18px',
                borderRadius: 12,
                border: p.name === 'Pro' ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>{p.name}</strong>
                {p.badge && (
                  <span style={{ fontSize: 11, color: p.name === 'Pro' ? 'var(--accent)' : 'var(--text-muted)' }}>
                    {p.badge}
                  </span>
                )}
              </div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 600, color: 'var(--text-primary)' }}>
                {p.price}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{p.sub}</div>
            </div>
          ))}
        </div>

        <div className="vs3-pricing-controls">
          <div className="vs3-slider-group">
            <div className="vs3-slider-top">
              <label htmlFor="vs3-user-slider" className="vs3-slider-label">
                Licensed Jira Cloud users
              </label>
              <span className="vs3-slider-val">{users} users</span>
            </div>
            <input
              id="vs3-user-slider"
              type="range"
              className="vs3-range"
              min={10}
              max={500}
              step={5}
              value={users}
              onChange={(e) => setUsers(Number(e.target.value))}
              style={{
                background: `linear-gradient(to right, var(--sc-accent) 0%, var(--sc-accent) ${sliderPct}%, var(--sc-border-strong) ${sliderPct}%, var(--sc-border-strong) 100%)`,
              }}
            />
            <div className="vs3-slider-ticks">
              <span>10 (Free)</span>
              <span>100</span>
              <span>250</span>
              <span>500</span>
            </div>
          </div>

          <div className="vs3-tab-group vs3-billing-tabs" role="tablist" aria-label="Billing interval">
            <button
              type="button"
              role="tab"
              aria-selected={billing === 'monthly'}
              className={`vs3-tab-btn ${billing === 'monthly' ? 'is-active' : ''}`}
              onClick={() => setBilling('monthly')}
            >
              {billing === 'monthly' && (
                <motion.span
                  layoutId="vs3-billing-pill"
                  className="vs3-tab-indicator"
                  transition={{ duration: 0.2, ease: VAULT_EASE }}
                />
              )}
              <span style={{ position: 'relative', zIndex: 1 }}>Monthly</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billing === 'annual'}
              className={`vs3-tab-btn ${billing === 'annual' ? 'is-active' : ''}`}
              onClick={() => setBilling('annual')}
            >
              {billing === 'annual' && (
                <motion.span
                  layoutId="vs3-billing-pill"
                  className="vs3-tab-indicator"
                  transition={{ duration: 0.2, ease: VAULT_EASE }}
                />
              )}
              <span style={{ position: 'relative', zIndex: 1 }}>Annual (2 mo free)</span>
            </button>
          </div>
        </div>

        <div className="vs3-savings-banner">
          <div className="vs3-savings-left">
            <span>
              At <strong className="vs3-tabular">{users} users</strong>, VaultS3 saves{' '}
              <strong className="vs3-savings-amount">
                {formatUsd(pricing.rewindLowSaveAnnual)}–{formatUsd(pricing.rewindSaveAnnual)}
              </strong>{' '}
              per year compared with Rewind Backups.
            </span>
          </div>
          <span className="vs3-savings-meta">
            {billing === 'annual' ? 'Annual billing · 10 months price' : 'Switch to annual for 2 months free'}
          </span>
        </div>

        <div className="vs3-pricing-grid">
          <div className="vs3-price-card is-featured">
            <div className="vs3-price-vendor">
              <span>VaultS3</span>
            </div>
            <div className="vs3-price-amount">
              {pricing.vs3Display === 0 ? 'Free' : formatUsd(pricing.vs3Display)}
              {pricing.vs3Display > 0 && <span className="vs3-price-period">{pricing.periodLabel}</span>}
            </div>
            <p className="vs3-price-note">{pricing.breakdown}</p>
            <div className="vs3-price-delta vs3-price-delta--save">
              All features · zero upsell tiers
            </div>
          </div>

          <div className="vs3-price-card">
            <div className="vs3-price-vendor">
              <span>Rewind Backups</span>
            </div>
            <div className="vs3-price-amount" style={{ fontSize: 26 }}>
              {pricing.rewindDisplay}
              <span className="vs3-price-period">{pricing.periodLabel}</span>
            </div>
            <p className="vs3-price-note">
              Std / Adv ($520 Adv required for BYO-S3)
              {!pricing.isReference100 && ' · est. scaled from 100u'}
            </p>
            <div className="vs3-price-delta vs3-price-delta--save">
              Save {formatUsd(pricing.rewindLowSaveAnnual)}–{formatUsd(pricing.rewindSaveAnnual)}/yr
            </div>
          </div>

          <div className="vs3-price-card">
            <div className="vs3-price-vendor">
              <span>GitProtect</span>
            </div>
            <div className="vs3-price-amount" style={{ fontSize: 26 }}>
              {pricing.gitProtectDisplay}
              <span className="vs3-price-period">{pricing.periodLabel}</span>
            </div>
            <p className="vs3-price-note">
              Jira Cloud published 100u rate ($700 w/ Confluence)
              {!pricing.isReference100 && ' · est. scaled'}
            </p>
            <div className="vs3-price-delta vs3-price-delta--save">
              Save {formatUsd(pricing.gitProtectSaveAnnual)}/yr
            </div>
          </div>

          <div className="vs3-price-card">
            <div className="vs3-price-vendor">
              <span>HYCU</span>
            </div>
            <div className="vs3-price-amount" style={{ fontSize: 26 }}>
              {pricing.hycuDisplay}
              <span className="vs3-price-period">{pricing.periodLabel}</span>
            </div>
            <p className="vs3-price-note">
              $4/user/mo enterprise floor (BYOS-only)
              {!pricing.isReference100 && ' · est. scaled'}
            </p>
            <div className="vs3-price-delta vs3-price-delta--save">
              Save {formatUsd(pricing.hycuSaveAnnual)}/yr
            </div>
          </div>
        </div>

        {/* Desktop Hairline Feature Matrix (> 680px) */}
        <div className="vs3-matrix-wrap vs3-matrix-desktop">
          <table className="vs3-matrix">
            <thead>
              <tr>
                <th>Capability</th>
                <th className="is-col-featured">VaultS3</th>
                <th>Rewind</th>
                <th>GitProtect</th>
                <th>Atlassian Native</th>
              </tr>
            </thead>
            <tbody>
              {MATRIX_ROWS.map((row) => (
                <tr key={row.feature}>
                  <td>{row.feature}</td>
                  <td className="is-col-featured" style={{ color: 'var(--sc-text-primary)', fontWeight: 500 }}>
                    <span className="vs3-matrix-cell">
                      <Check size={14} strokeWidth={1.75} style={{ color: 'var(--sc-accent)' }} />
                      <span>{row.vaults3}</span>
                    </span>
                  </td>
                  <td>
                    <span className="vs3-matrix-cell">
                      <Minus size={13} strokeWidth={1.5} style={{ color: 'var(--sc-text-muted)' }} />
                      <span>{row.rewind}</span>
                    </span>
                  </td>
                  <td>
                    <span className="vs3-matrix-cell">
                      <Minus size={13} strokeWidth={1.5} style={{ color: 'var(--sc-text-muted)' }} />
                      <span>{row.gitprotect}</span>
                    </span>
                  </td>
                  <td>
                    <span className="vs3-matrix-cell">
                      <Minus size={13} strokeWidth={1.5} style={{ color: 'var(--sc-text-muted)' }} />
                      <span>{row.native}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile Stacked Feature Comparison Cards (<= 680px) */}
        <div className="vs3-matrix-mobile" aria-label="Feature comparison">
          {MATRIX_ROWS.map((row) => (
            <div key={row.feature} className="vs3-mmatrix-card">
              <div className="vs3-mmatrix-title">{row.feature}</div>
              <div className="vs3-mmatrix-rows">
                <div className="vs3-mmatrix-row is-featured">
                  <span className="vs3-mmatrix-vendor">VaultS3</span>
                  <span className="vs3-matrix-cell" style={{ color: 'var(--sc-accent)', fontWeight: 500 }}>
                    <Check size={13} strokeWidth={1.75} />
                    <span>{row.vaults3}</span>
                  </span>
                </div>
                <div className="vs3-mmatrix-row">
                  <span className="vs3-mmatrix-vendor">Rewind</span>
                  <span className="vs3-mmatrix-val">{row.rewind}</span>
                </div>
                <div className="vs3-mmatrix-row">
                  <span className="vs3-mmatrix-vendor">GitProtect</span>
                  <span className="vs3-mmatrix-val">{row.gitprotect}</span>
                </div>
                <div className="vs3-mmatrix-row">
                  <span className="vs3-mmatrix-vendor">Atlassian Native</span>
                  <span className="vs3-mmatrix-val">{row.native}</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Animated FAQ Accordion */}
        <div id="faq" className="vs3-faq-grid" style={{ scrollMarginTop: 84 }}>
          <div>
            <h3
              style={{
                margin: '0 0 10px',
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                color: 'var(--sc-text-primary)',
              }}
            >
              Architecture &amp; compliance questions
            </h3>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--sc-text-secondary)', lineHeight: 1.6 }}>
              Verified answers for Jira administrators, security reviewers, and SOC 2 auditors.
            </p>
          </div>

          <div className="vs3-faq-list">
            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className={`vs3-faq-item ${isOpen ? 'is-open' : ''}`}>
                  <button
                    type="button"
                    className="vs3-faq-trigger"
                    onClick={() => {
                      setOpenFaq(isOpen ? -1 : idx);
                      onLayoutChange?.();
                    }}
                    aria-expanded={isOpen}
                  >
                    <span>{item.q}</span>
                    <ChevronDown size={16} strokeWidth={1.5} className="vs3-faq-chevron" />
                  </button>
                  <div className={`vs3-faq-grid-reveal ${isOpen ? 'is-open' : ''}`}>
                    <div className="vs3-faq-content">
                      <p className="vs3-faq-answer">{item.a}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
