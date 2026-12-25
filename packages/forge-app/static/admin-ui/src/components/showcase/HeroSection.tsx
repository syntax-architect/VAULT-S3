import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  CheckCircle2,
  FileCheck2,
  Fingerprint,
  GitBranch,
  Lock,
  Menu,
  Moon,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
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
  { key: 'run_20261225_0200', bucket: 's3://acme-jira-backups-prod', size: '136 MB', status: 'ok' as const, label: '02:00 UTC' },
  { key: 'run_20261224_0200', bucket: 's3://acme-jira-backups-prod', size: '180 MB', status: 'ok' as const, label: 'Dec 24' },
  { key: 'run_20261223_1430', bucket: 'manual · CORE', size: '38 MB', status: 'ok' as const, label: 'Dec 23' },
  { key: 'run_20261222_0200', bucket: '2 retried attachments', size: '147 MB', status: 'warn' as const, label: 'Dec 22' },
];

const NAV_ITEMS = [
  { id: 'pipeline', label: 'Pipeline', meta: '4-stage zero-custody flow' },
  { id: 'diff-preview', label: 'Dry-Run Diff', meta: 'Interactive restore sandbox' },
  { id: 'security', label: 'Security', meta: 'IAM policy & no-delete proof' },
  { id: 'pricing', label: 'Pricing', meta: '10–500 user calculator' },
  { id: 'faq', label: 'FAQ', meta: 'API shutdown & compliance' },
];

const TRUST_STRIP_ITEMS = [
  { icon: Lock, label: '0 B customer PII stored' },
  { icon: ShieldCheck, label: 'No s3:DeleteObject IAM' },
  { icon: Fingerprint, label: 'SHA-256 blob dedup' },
  { icon: GitBranch, label: '7-pass restore' },
  { icon: CheckCircle2, label: '2026 /search/jql API' },
  { icon: FileCheck2, label: 'SOC 2 proof PDF' },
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

  const spark = buildSparklinePaths(SPARKLINE_POINTS, 520, 92, 10);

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
          { y: 40, scale: 0.968 },
          {
            y: 0,
            scale: 1,
            ease: 'none',
            scrollTrigger: {
              trigger: heroRef.current,
              start: 'top top',
              end: 'bottom top',
              scrub: 0.55,
              invalidateOnRefresh: true,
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
      <header className="vs3-nav">
        <div className="vs3-container vs3-nav-inner">
          <button
            type="button"
            className="vs3-brand"
            onClick={() => {
              setDrawer(false);
              onNavigate('top');
            }}
            aria-label="VaultS3 home"
          >
            <BrandMark size={24} showWordmark />
            <span className="vs3-brand-ver">v2.0</span>
          </button>

          <nav className="vs3-nav-links" aria-label="Primary sections">
            {NAV_ITEMS.slice(0, 4).map((item) => (
              <button
                key={item.id}
                type="button"
                className="vs3-nav-link"
                onClick={() => onNavigate(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="vs3-nav-actions">
            <button
              type="button"
              className="vs3-btn vs3-btn--ghost vs3-btn--icon vs3-desktop-only"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <Sun size={16} strokeWidth={1.5} /> : <Moon size={16} strokeWidth={1.5} />}
            </button>
            <button
              type="button"
              className="vs3-btn vs3-btn--primary vs3-desktop-only"
              onClick={() => onOpenConsole('overview')}
            >
              <span>Open Console</span>
              <ArrowRight size={14} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              className="vs3-btn vs3-btn--ghost vs3-btn--icon vs3-mobile-only"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <Sun size={17} strokeWidth={1.5} /> : <Moon size={17} strokeWidth={1.5} />}
            </button>
            <button
              type="button"
              className="vs3-hamburger vs3-mobile-only"
              onClick={() => setDrawer(!drawerOpen)}
              aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={drawerOpen}
              aria-controls="vs3-mobile-drawer"
            >
              {drawerOpen ? <X size={19} strokeWidth={1.5} /> : <Menu size={19} strokeWidth={1.5} />}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              className="vs3-drawer-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: VAULT_EASE }}
              onClick={() => setDrawer(false)}
              aria-hidden="true"
            />
            <motion.nav
              id="vs3-mobile-drawer"
              className="vs3-drawer"
              data-lenis-prevent
              aria-label="Mobile navigation"
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.24, ease: VAULT_EASE }}
            >
              <div className="vs3-drawer-links">
                {NAV_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="vs3-drawer-link"
                    onClick={() => handleMobileLink(item.id)}
                  >
                    <span className="vs3-drawer-link-title">{item.label}</span>
                    <span className="vs3-drawer-link-meta">{item.meta}</span>
                  </button>
                ))}
              </div>

              <div className="vs3-drawer-divider" />

              <div className="vs3-drawer-controls">
                <button
                  type="button"
                  className="vs3-drawer-theme-btn"
                  onClick={onToggleTheme}
                >
                  <span>Appearance</span>
                  <span className="vs3-drawer-theme-val">
                    {theme === 'dark' ? (
                      <>
                        <Moon size={14} strokeWidth={1.5} />
                        <span>Obsidian</span>
                      </>
                    ) : (
                      <>
                        <Sun size={14} strokeWidth={1.5} />
                        <span>Porcelain</span>
                      </>
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  className="vs3-btn vs3-btn--primary vs3-btn--lg"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setDrawer(false);
                    onOpenConsole('overview');
                  }}
                >
                  <span>Open Live Console</span>
                  <ArrowRight size={15} strokeWidth={1.75} />
                </button>
              </div>
            </motion.nav>
          </>
        )}
      </AnimatePresence>

      <section id="top" ref={heroRef} className="vs3-hero">
        <div className="vs3-hero-dotgrid" aria-hidden="true" />
        <div className="vs3-hero-axis" aria-hidden="true" />

        <div className="vs3-container">
          <div className="vs3-hero-copy">
            <motion.div
              className="vs3-hero-meta"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: VAULT_EASE }}
            >
              <span className="vs3-dot" aria-hidden="true" />
              <span>Atlassian Forge · Zero Data Custody · Jira Cloud v3</span>
            </motion.div>

            <motion.h1
              className="vs3-hero-title"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.52, delay: 0.06, ease: VAULT_EASE }}
            >
              Your Jira backups, inside your own S3 vault.
            </motion.h1>

            <motion.p
              className="vs3-hero-sub"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.52, delay: 0.12, ease: VAULT_EASE }}
            >
              Atlassian retired the legacy Backup API in March 2026 and restricts native backups to
              Premium and Enterprise with a 30-day cap. VaultS3 streams Jira Standard and Enterprise
              snapshots directly into your AWS S3, Cloudflare R2, or Azure Blob bucket.
            </motion.p>

            <motion.div
              className="vs3-hero-cta"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.48, delay: 0.18, ease: VAULT_EASE }}
            >
              <button
                type="button"
                className="vs3-btn vs3-btn--primary vs3-btn--lg"
                onClick={() => onOpenConsole('overview')}
              >
                <span>Open Live Console</span>
                <ArrowRight size={15} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                className="vs3-btn vs3-btn--secondary vs3-btn--lg"
                onClick={() => onNavigate('security')}
              >
                <ShieldCheck size={15} strokeWidth={1.5} />
                <span>Inspect IAM Policy</span>
              </button>
            </motion.div>

            <motion.div
              className="vs3-hero-proofline"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.24, ease: VAULT_EASE }}
            >
              <span className="vs3-hero-proofitem">
                <Lock size={13} strokeWidth={1.5} />
                Zero s3:DeleteObject permission
              </span>
              <span className="vs3-hero-proofitem">
                <CheckCircle2 size={13} strokeWidth={1.5} />
                Dry-run diff before every write
              </span>
              <span className="vs3-hero-proofitem vs3-desktop-only">
                <span className="vs3-kbd">⌘K</span>
                Command palette inside console
              </span>
            </motion.div>
          </div>
        </div>

        {/* Real Miniature Console Preview rising from bottom edge */}
        <div className="vs3-container vs3-preview-stage">
          <div ref={frameRef} className="vs3-console-frame" aria-label="VaultS3 live console preview">
            <div className="vs3-console-chrome">
              <div className="vs3-console-chrome-left">
                <div className="vs3-window-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="vs3-console-url">acme.atlassian.net · vaults3-admin</span>
              </div>
              <div className="vs3-console-chrome-right">
                <ShaChip
                  hash="e3b0c44298fc"
                  full="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
                />
                <span className="vs3-hero-proofitem vs3-mono" style={{ fontSize: 11, color: 'var(--sc-text-secondary)' }}>
                  <span className="vs3-dot" />
                  <span>Verified</span>
                </span>
              </div>
            </div>

            <div className="vs3-console-body">
              <div className="vs3-mini-kpis">
                <div className="vs3-mini-kpi">
                  <span className="vs3-mini-kpi-label">Protected issues</span>
                  <span className="vs3-mini-kpi-value">11,842</span>
                  <span className="vs3-mini-kpi-sub">6 projects · v3 bulkfetch</span>
                </div>
                <div className="vs3-mini-kpi">
                  <span className="vs3-mini-kpi-label">Attachment dedup</span>
                  <span className="vs3-mini-kpi-value" style={{ color: 'var(--sc-accent)' }}>94.2%</span>
                  <span className="vs3-mini-kpi-sub">18,412 blobs reused</span>
                </div>
                <div className="vs3-mini-kpi">
                  <span className="vs3-mini-kpi-label">Last snapshot</span>
                  <span className="vs3-mini-kpi-value">4m 12s</span>
                  <span className="vs3-mini-kpi-sub">2026-12-25 02:00 UTC</span>
                </div>
                <div className="vs3-mini-kpi">
                  <span className="vs3-mini-kpi-label">30-day health</span>
                  <span className="vs3-mini-kpi-value">96.7%</span>
                  <span className="vs3-mini-kpi-sub">29 completed · 1 partial</span>
                </div>
              </div>

              <div className="vs3-mini-grid">
                <div className="vs3-mini-panel">
                  <div className="vs3-mini-panel-head">
                    <span className="vs3-mini-panel-title">Protected issue volume (30 days)</span>
                    <span className="vs3-mini-panel-meta">POST /search/jql</span>
                  </div>
                  <svg
                    className="vs3-sparkline-svg"
                    viewBox="0 0 520 92"
                    preserveAspectRatio="none"
                    aria-label="Protected issues trend over 30 days"
                  >
                    <defs>
                      <linearGradient id="vs3SparkFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--sc-accent)" stopOpacity="0.18" />
                        <stop offset="100%" stopColor="var(--sc-accent)" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <line x1="0" y1="24" x2="520" y2="24" stroke="var(--sc-border-subtle)" strokeWidth="1" />
                    <line x1="0" y1="56" x2="520" y2="56" stroke="var(--sc-border-subtle)" strokeWidth="1" />
                    <path d={spark.area} fill="url(#vs3SparkFill)" />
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

                <div className="vs3-mini-panel">
                  <div className="vs3-mini-panel-head">
                    <span className="vs3-mini-panel-title">Recent manifest ledger</span>
                    <span className="vs3-mini-panel-meta">JSONL · gzip</span>
                  </div>
                  <div className="vs3-mini-rows">
                    {RECENT_RUN_ROWS.map((row) => (
                      <div key={row.key} className="vs3-mini-row">
                        <div className="vs3-mini-row-left">
                          <span className={`vs3-dot ${row.status === 'warn' ? 'vs3-dot--warn' : ''}`} />
                          <span className="vs3-mini-row-key">{row.key}</span>
                          <span className="vs3-mini-row-meta">{row.bucket}</span>
                        </div>
                        <span className="vs3-mini-row-val">{row.size} · {row.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Zero-Custody Trust Strip */}
      <div className="vs3-trust-strip" role="region" aria-label="Security and architecture guarantees">
        <div className="vs3-container">
          <div className="vs3-trust-grid">
            {TRUST_STRIP_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.label} className="vs3-trust-item">
                  <Icon size={14} strokeWidth={1.5} className="vs3-trust-icon" />
                  <span>{item.label}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
};
