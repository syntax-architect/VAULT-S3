import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Menu, Moon, Sun, X } from 'lucide-react';
import { BrandMark } from '../BrandMark';
import { ShaChip, VAULT_EASE } from './shared';

gsap.registerPlugin(ScrollTrigger, useGSAP);

interface HeroSectionProps {
  onOpenConsole: (tab?: 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings') => void;
  onNavigate: (targetId: string) => void;
  onDrawerToggle?: (open: boolean) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

const SPARKLINE_POINTS = [
  11210, 11260, 11290, 11340, 11395, 11410, 11468, 11510, 11525, 11570, 11618,
  11640, 11682, 11705, 11740, 11788, 11812, 11842,
];

function buildSparklinePaths(values: number[], width: number, height: number, padY: number) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const coords = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - padY - ((v - min) / span) * (height - padY * 2);
    return [x, y] as const;
  });
  const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;
  const last = coords[coords.length - 1];
  return { line, area, last };
}

const RECENT_RUN_ROWS = [
  { key: 'run_20261225_0200', detail: 's3://acme-jira-backups', size: '136 MB', ok: true, time: '02:00 UTC' },
  { key: 'run_20261224_0200', detail: 's3://acme-jira-backups', size: '180 MB', ok: true, time: 'Dec 24' },
  { key: 'run_20261223_1430', detail: 'Manual · CORE', size: '38 MB', ok: true, time: 'Dec 23' },
  { key: 'run_20261222_0200', detail: '2 retried attachments', size: '147 MB', ok: false, time: 'Dec 22' },
];

const NAV_ITEMS = [
  { id: 'pipeline', label: 'Architecture' },
  { id: 'capabilities', label: 'Features' },
  { id: 'diff-preview', label: 'Restore preview' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'faq', label: 'FAQ' },
];

export const HeroSection: React.FC<HeroSectionProps> = ({
  onOpenConsole,
  onNavigate,
  onDrawerToggle,
  theme,
  onToggleTheme,
}) => {
  const heroRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [previewView, setPreviewView] = useState<'overview' | 'anomaly' | 'diff'>('overview');

  const spark = buildSparklinePaths(SPARKLINE_POINTS, 560, 108, 12);

  const setDrawer = (next: boolean) => {
    setDrawerOpen(next);
    onDrawerToggle?.(next);
  };

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(false);
    };
    const onResize = () => {
      if (window.innerWidth > 820) setDrawer(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [drawerOpen]);

  useGSAP(
    () => {
      if (!frameRef.current || !heroRef.current) return;
      const mm = gsap.matchMedia();
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.fromTo(
          frameRef.current,
          { y: 20 },
          {
            y: 0,
            ease: 'none',
            force3D: true,
            scrollTrigger: {
              trigger: heroRef.current,
              start: 'top top',
              end: 'bottom 30%',
              scrub: true,
            },
          }
        );
      });
      return () => mm.revert();
    },
    { scope: heroRef }
  );

  const handleMobileLink = (id: string) => {
    setDrawer(false);
    window.setTimeout(() => onNavigate(id), 80);
  };

  return (
    <>
      <header className="sv-nav">
        <div className="sv-wrap sv-nav-inner">
          <button
            type="button"
            className="sv-brand"
            onClick={() => {
              setDrawer(false);
              onNavigate('top');
            }}
            aria-label="VaultS3 home"
          >
            <BrandMark size={22} showWordmark />
          </button>

          <nav className="sv-nav-links" aria-label="Primary sections">
            {NAV_ITEMS.slice(0, 4).map((item) => (
              <button
                key={item.id}
                type="button"
                className="sv-nav-link"
                onClick={() => onNavigate(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="sv-nav-actions">
            <button
              type="button"
              className="sv-icon-btn"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <Sun size={16} strokeWidth={1.6} /> : <Moon size={16} strokeWidth={1.6} />}
            </button>
            <button
              type="button"
              className="sv-btn sv-btn-primary sv-desktop-only"
              onClick={() => onOpenConsole('overview')}
            >
              Open console
            </button>
            <button
              type="button"
              className="sv-icon-btn sv-mobile-only"
              onClick={() => setDrawer(!drawerOpen)}
              aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={drawerOpen}
              aria-controls="sv-mobile-drawer"
            >
              {drawerOpen ? <X size={18} strokeWidth={1.6} /> : <Menu size={18} strokeWidth={1.6} />}
            </button>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              className="sv-drawer-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: VAULT_EASE }}
              onClick={() => setDrawer(false)}
              aria-hidden="true"
            />
            <motion.nav
              id="sv-mobile-drawer"
              className="sv-drawer"
              data-lenis-prevent
              aria-label="Mobile navigation"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: VAULT_EASE }}
            >
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="sv-drawer-link"
                  onClick={() => handleMobileLink(item.id)}
                >
                  <span>{item.label}</span>
                  <ArrowRight size={14} strokeWidth={1.5} className="sv-muted" />
                </button>
              ))}
              <div className="sv-drawer-foot">
                <button
                  type="button"
                  className="sv-btn sv-btn-primary sv-btn-lg sv-w-full"
                  onClick={() => {
                    setDrawer(false);
                    onOpenConsole('overview');
                  }}
                >
                  Open console
                </button>
              </div>
            </motion.nav>
          </>
        )}
      </AnimatePresence>

      <section id="top" ref={heroRef} className="sv-hero">
        <div className="sv-wrap">
          <div className="sv-hero-editorial">
            <div className="sv-hero-main">
              <p className="sv-hero-eyebrow">Atlassian Forge app for Jira Cloud</p>
              <h1 className="sv-hero-h1">
                Back up Jira Cloud directly to your own S3 bucket.
              </h1>
            </div>

            <div className="sv-hero-aside">
              <p className="sv-hero-lead">
                Atlassian shut down the legacy Backup API in March 2026 and limits native backups
                to Premium and Enterprise with 30-day retention. VaultS3 streams Standard, Premium,
                and Enterprise backups into your AWS S3, Cloudflare R2, or Azure Blob storage —
                we never store a single issue or attachment.
              </p>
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
                  Read IAM policy
                </button>
              </div>
            </div>
          </div>

          {/* Crisp, realistic product window — zero decorative chrome */}
          <div ref={frameRef} className="sv-product-frame" aria-label="VaultS3 console preview">
            <div className="sv-product-topbar">
              <div className="sv-product-site">
                <span className="sv-product-site-name">acme.atlassian.net</span>
                <span className="sv-product-sep">/</span>
                <span className="sv-muted">Backups</span>
              </div>
              <div className="sv-product-tabs" role="tablist" aria-label="Preview view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewView === 'overview'}
                  className={`sv-product-tab ${previewView === 'overview' ? 'is-active' : ''}`}
                  onClick={() => setPreviewView('overview')}
                >
                  Overview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewView === 'anomaly'}
                  className={`sv-product-tab ${previewView === 'anomaly' ? 'is-active' : ''}`}
                  onClick={() => setPreviewView('anomaly')}
                >
                  Alert
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewView === 'diff'}
                  className={`sv-product-tab ${previewView === 'diff' ? 'is-active' : ''}`}
                  onClick={() => setPreviewView('diff')}
                >
                  Restore diff
                </button>
              </div>
              <div className="sv-product-meta sv-desktop-only">
                <ShaChip
                  hash="e3b0c44298fc"
                  full="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
                />
              </div>
            </div>

            <div className="sv-product-body">
              {previewView === 'overview' && (
                <div key="overview" className="sv-preview-pane sv-fade-in">
                  <div className="sv-kpi-strip">
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Protected issues</span>
                      <span className="sv-kpi-num">11,842</span>
                      <span className="sv-kpi-note">6 projects</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Attachments reused</span>
                      <span className="sv-kpi-num sv-accent-text">94.2%</span>
                      <span className="sv-kpi-note">18,412 via SHA-256</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Last backup duration</span>
                      <span className="sv-kpi-num">4m 12s</span>
                      <span className="sv-kpi-note">Dec 25, 02:00 UTC</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">30-day success rate</span>
                      <span className="sv-kpi-num">96.7%</span>
                      <span className="sv-kpi-note">29 complete, 1 partial</span>
                    </div>
                  </div>

                  <div className="sv-product-split">
                    <div className="sv-product-pane">
                      <div className="sv-pane-head">
                        <span>Issues protected over 30 days</span>
                        <span className="sv-mono sv-muted">Incremental · daily</span>
                      </div>
                      <svg
                        className="sv-chart-svg"
                        viewBox="0 0 560 108"
                        preserveAspectRatio="none"
                        aria-label="Protected issues trend"
                      >
                        <defs>
                          <linearGradient id="svSparkGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--sc-accent)" stopOpacity="0.16" />
                            <stop offset="100%" stopColor="var(--sc-accent)" stopOpacity="0" />
                          </linearGradient>
                        </defs>
                        <line x1="0" y1="28" x2="560" y2="28" stroke="var(--sc-border-subtle)" strokeWidth="1" />
                        <line x1="0" y1="68" x2="560" y2="68" stroke="var(--sc-border-subtle)" strokeWidth="1" />
                        <path d={spark.area} fill="url(#svSparkGrad)" />
                        <path
                          d={spark.line}
                          fill="none"
                          stroke="var(--sc-accent)"
                          strokeWidth="1.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <circle cx={spark.last[0]} cy={spark.last[1]} r="3" fill="var(--sc-accent)" />
                      </svg>
                    </div>

                    <div className="sv-product-pane">
                      <div className="sv-pane-head">
                        <span>Recent snapshots</span>
                        <span className="sv-mono sv-muted">JSONL</span>
                      </div>
                      <div className="sv-ledger">
                        {RECENT_RUN_ROWS.map((row) => (
                          <div key={row.key} className="sv-ledger-row">
                            <div className="sv-ledger-left">
                              <span className={`sv-live-dot ${row.ok ? '' : 'is-warn'}`} aria-hidden="true" />
                              <span className="sv-ledger-id">{row.key}</span>
                            </div>
                            <span className="sv-ledger-meta">{row.size} · {row.time}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {previewView === 'anomaly' && (
                <div key="anomaly" className="sv-preview-pane sv-fade-in">
                  <div className="sv-alert-strip">
                    <div>
                      <div className="sv-alert-title">Mass-deletion alert triggered for project CORE</div>
                      <div className="sv-alert-sub">
                        Count dropped from 3,120 to 2,846 (−8.78%), above your 5.00% threshold. Slack and Teams notified.
                      </div>
                    </div>
                    <span className="sv-alert-badge">Investigate</span>
                  </div>
                  <div className="sv-kpi-strip">
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Previous run</span>
                      <span className="sv-kpi-num">3,120</span>
                      <span className="sv-kpi-note">Dec 24, 02:00 UTC</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Current run</span>
                      <span className="sv-kpi-num sv-warn-text">2,846</span>
                      <span className="sv-kpi-note">274 issues removed</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Configured limit</span>
                      <span className="sv-kpi-num">5.00%</span>
                      <span className="sv-kpi-note">Per-project check</span>
                    </div>
                    <div className="sv-kpi">
                      <span className="sv-kpi-label">Prior archive</span>
                      <span className="sv-kpi-num sv-accent-text">Immutable</span>
                      <span className="sv-kpi-note">No DeleteObject IAM</span>
                    </div>
                  </div>
                </div>
              )}

              {previewView === 'diff' && (
                <div key="diff" className="sv-preview-pane sv-fade-in">
                  <div className="sv-diff-preview-head">
                    <span className="sv-mono">CORE-1842</span>
                    <span className="sv-muted">2 API writes planned · 3 attachments staged</span>
                  </div>
                  <div className="sv-diff-preview-list">
                    <div className="sv-diff-preview-row">
                      <span className="sv-diff-f">Description</span>
                      <span className="sv-diff-old">Validate InResponseTo + NotOnOrAfter clock skew (±60s)…</span>
                      <span className="sv-diff-new is-del">Empty</span>
                    </div>
                    <div className="sv-diff-preview-row">
                      <span className="sv-diff-f">Priority</span>
                      <span className="sv-diff-old">High</span>
                      <span className="sv-diff-new">Lowest</span>
                    </div>
                    <div className="sv-diff-preview-row">
                      <span className="sv-diff-f">Assignee</span>
                      <span className="sv-diff-old">Hannah Brooks (fallback for Priya Nair)</span>
                      <span className="sv-diff-new">Unassigned</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
};
