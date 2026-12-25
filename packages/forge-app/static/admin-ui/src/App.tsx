import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  Cloud,
  CreditCard,
  Database,
  FileCheck2,
  GitCompare,
  Globe,
  HelpCircle,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  Play,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { api } from './api/client';
import type {
  AlertChannelDto,
  BackupScheduleDto,
  OnboardingLinksDto,
  OverviewDto,
  RestoreExecutionResult,
  RestoreHistoryDto,
  RestoreScopeType,
  StorageConnectionDto,
} from './types';
import type { LegalDocKey } from './components/legal/legalContent';
import { BrandIcon, BrandMark } from './components/BrandMark';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  FadeRise,
  SectionHeader,
  StatusDot,
  VAULT_EASE,
} from './components/MotionPrimitives';

const loadOverviewModule = () =>
  import('./components/Overview').then((m) => ({ default: m.Overview }));

const Overview = lazy(loadOverviewModule);
const ShowcasePage = lazy(() =>
  import('./components/showcase').then((m) => ({ default: m.ShowcasePage }))
);
const SnapshotBrowser = lazy(() =>
  import('./components/SnapshotBrowser').then((m) => ({ default: m.SnapshotBrowser }))
);
const CompareDrift = lazy(() =>
  import('./components/CompareDrift').then((m) => ({ default: m.CompareDrift }))
);
const ComplianceCenter = lazy(() =>
  import('./components/ComplianceCenter').then((m) => ({ default: m.ComplianceCenter }))
);
const SetupWizard = lazy(() =>
  import('./components/SetupWizard').then((m) => ({ default: m.SetupWizard }))
);
const RestoreDiffModal = lazy(() =>
  import('./components/RestoreDiffModal').then((m) => ({ default: m.RestoreDiffModal }))
);
const SettingsAlerts = lazy(() =>
  import('./components/SettingsAlerts').then((m) => ({ default: m.SettingsAlerts }))
);
const AccessControlPanel = lazy(() =>
  import('./components/AccessControlPanel').then((m) => ({ default: m.AccessControlPanel }))
);
const PricingPlans = lazy(() =>
  import('./components/PricingPlans').then((m) => ({ default: m.PricingPlans }))
);
const WalkthroughTour = lazy(() =>
  import('./components/WalkthroughTour').then((m) => ({ default: m.WalkthroughTour }))
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const LegalPage = lazy(() =>
  import('./components/legal/LegalPage').then((m) => ({ default: m.LegalPage }))
);

const TOUR_STORAGE_KEY = 'vaults3_tour_completed_v1';
const REF_STORAGE_KEY = 'vaults3_pending_ref';

type TabKey = 'overview' | 'snapshots' | 'compare' | 'restore' | 'compliance' | 'setup' | 'settings' | 'access' | 'pricing';
type RouteMode = 'showcase' | 'console' | 'legal';
type ThemeMode = 'dark' | 'light';

function parseLegalHash(hash: string): LegalDocKey {
  const lower = hash.toLowerCase();
  if (lower.includes('/terms')) return 'terms';
  if (lower.includes('/dpa')) return 'dpa';
  if (lower.includes('/security')) return 'security';
  if (lower.includes('/cookies')) return 'cookies';
  return 'privacy';
}

const TAB_LABELS: Record<TabKey, string> = {
  overview: 'Overview',
  snapshots: 'Snapshots',
  compare: 'Compare & drift',
  restore: 'Restore',
  compliance: 'Compliance & audit',
  setup: 'Storage setup',
  settings: 'Schedules & alerts',
  access: 'Access & sessions',
  pricing: 'Pricing & referrals',
};

const BOTTOM_NAV_ITEMS: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard size={19} strokeWidth={1.6} /> },
  { key: 'snapshots', label: 'Snapshots', icon: <Database size={19} strokeWidth={1.6} /> },
  { key: 'restore', label: 'Restore', icon: <History size={19} strokeWidth={1.6} /> },
  { key: 'setup', label: 'Setup', icon: <Cloud size={19} strokeWidth={1.6} /> },
  { key: 'settings', label: 'Alerts', icon: <Bell size={19} strokeWidth={1.6} /> },
];

const ViewSkeleton: React.FC<{ variant?: 'overview' | 'panel' | 'showcase' }> = ({
  variant = 'panel',
}) => {
  if (variant === 'showcase') {
    return (
      <div
        style={{
          minHeight: '100svh',
          background: 'var(--bg-canvas)',
          padding: '28px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 24,
        }}
        aria-busy="true"
        aria-label="Loading VaultS3 showcase"
      >
        <div className="skeleton-line" style={{ height: 48, width: '100%', maxWidth: 1180, margin: '0 auto' }} />
        <div style={{ maxWidth: 1180, width: '100%', margin: '48px auto 0', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="skeleton-line" style={{ height: 18, width: 220 }} />
          <div className="skeleton-line" style={{ height: 52, width: '74%' }} />
          <div className="skeleton-line" style={{ height: 22, width: '56%' }} />
          <div className="skeleton-block" style={{ height: 260, marginTop: 20 }} />
        </div>
      </div>
    );
  }

  if (variant === 'overview') {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label="Loading overview">
        <div className="skeleton-header">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="skeleton-line" style={{ height: 24, width: 140 }} />
            <div className="skeleton-line" style={{ height: 14, width: 280, maxWidth: '65vw' }} />
          </div>
        </div>
        <div className="skeleton-kpi-row">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton-block" style={{ height: 96 }} />
          ))}
        </div>
        <div className="skeleton-chart-row">
          <div className="skeleton-block" style={{ height: 260 }} />
          <div className="skeleton-block" style={{ height: 260 }} />
        </div>
      </div>
    );
  }

  return (
    <div className="skeleton-stack" aria-busy="true" aria-label="Loading view">
      <div className="skeleton-header">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="skeleton-line" style={{ height: 24, width: 170 }} />
          <div className="skeleton-line" style={{ height: 14, width: 260, maxWidth: '65vw' }} />
        </div>
      </div>
      <div className="skeleton-block" style={{ height: 150 }} />
      <div className="skeleton-block" style={{ height: 240 }} />
    </div>
  );
};

function readInitialTheme(isForge: boolean): ThemeMode {
  if (isForge) return 'light';
  try {
    const saved = window.localStorage.getItem('vaults3_theme');
    return saved === 'light' || saved === 'dark' ? saved : 'dark';
  } catch {
    return 'dark';
  }
}

function readInitialRoute(isForge: boolean): RouteMode {
  const hash = window.location.hash.toLowerCase();
  if (hash.startsWith('#/legal')) return 'legal';
  if (isForge) return 'console';
  if (hash.startsWith('#/console')) return 'console';
  return 'showcase';
}

export const App: React.FC = () => {
  const mode = api.mode();
  const isForge = mode === 'forge';

  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme(isForge));
  const [route, setRoute] = useState<RouteMode>(() => readInitialRoute(isForge));
  const [legalDoc, setLegalDoc] = useState<LegalDocKey>(() => parseLegalHash(window.location.hash));
  const [tab, setTab] = useState<TabKey>('overview');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkMounted, setCmdkMounted] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);

  // Capture ?ref=VS3-XXXX-YYYY referral code automatically on first visit
  useEffect(() => {
    try {
      const ref = new URLSearchParams(window.location.search).get('ref')?.trim().toUpperCase();
      if (ref && /^VS3-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(ref)) {
        window.localStorage.setItem(REF_STORAGE_KEY, ref);
        toast.success(`Referral code ${ref} captured — 15% off waiting in Pricing & plans!`);
      }
    } catch {
      // ignore storage/URL errors
    }
  }, []);

  // Show the guided walkthrough ONCE automatically for first-time Console visitors (never spammy)
  useEffect(() => {
    if (route !== 'console') return;
    try {
      if (window.localStorage.getItem(TOUR_STORAGE_KEY) !== '1') {
        const timer = window.setTimeout(() => setTourOpen(true), 600);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // ignore
    }
  }, [route]);

  const dismissTour = useCallback(() => {
    setTourOpen(false);
    try {
      window.localStorage.setItem(TOUR_STORAGE_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  const startTour = useCallback(() => {
    setTourStep(0);
    setTab('overview');
    if (route !== 'console') {
      setRoute('console');
      if (!isForge) window.location.hash = '#/console';
    }
    setTourOpen(true);
  }, [route, isForge]);

  const [overview, setOverview] = useState<OverviewDto | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingLinksDto | null>(null);
  const [connection, setConnection] = useState<StorageConnectionDto | null>(null);
  const [schedule, setSchedule] = useState<BackupScheduleDto | null>(null);
  const [alerts, setAlerts] = useState<AlertChannelDto[]>([]);
  const [restores, setRestores] = useState<RestoreHistoryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningBackup, setRunningBackup] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const [focusedSnapshotId, setFocusedSnapshotId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMounted, setModalMounted] = useState(false);
  const [modalRunId, setModalRunId] = useState('');
  const [modalIssueKey, setModalIssueKey] = useState<string | undefined>(undefined);
  const [modalScope, setModalScope] = useState<RestoreScopeType>('single_issue');

  const hasLoadedOnceRef = useRef(false);
  const prefetchedOverviewRef = useRef(false);

  const prefetchOverview = useCallback(() => {
    if (prefetchedOverviewRef.current) return;
    prefetchedOverviewRef.current = true;
    void loadOverviewModule();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkMounted(true);
        setCmdkOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (route !== 'showcase') {
      prefetchedOverviewRef.current = true;
      return;
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(prefetchOverview, { timeout: 1500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetchOverview, 700);
    return () => window.clearTimeout(timer);
  }, [route, prefetchOverview]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    if (!isForge) {
      try {
        window.localStorage.setItem('vaults3_theme', theme);
      } catch {
        // ignore storage errors
      }
    }
  }, [theme, isForge]);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.toLowerCase();
      if (h.startsWith('#/legal')) {
        setLegalDoc(parseLegalHash(h));
        setRoute('legal');
        return;
      }
      if (isForge) {
        setRoute('console');
        return;
      }
      setRoute(h.startsWith('#/console') ? 'console' : 'showcase');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [isForge]);

  const navigateRoute = useCallback(
    (next: RouteMode, nextTab?: TabKey, nextLegalDoc?: LegalDocKey) => {
      if (next === 'console') prefetchOverview();
      if (nextTab) setTab(nextTab);
      if (nextLegalDoc) setLegalDoc(nextLegalDoc);
      setRoute(next);
      setDrawerOpen(false);
      if (next === 'legal') {
        const docKey = nextLegalDoc ?? legalDoc;
        window.location.hash = `#/legal/${docKey}`;
        window.scrollTo({ top: 0, behavior: 'auto' });
        return;
      }
      if (!isForge) {
        window.location.hash = next === 'console' ? '#/console' : '#/showcase';
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [isForge, legalDoc, prefetchOverview]
  );

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const showInitialLoader = !hasLoadedOnceRef.current && !opts?.silent;
    if (showInitialLoader) setLoading(true);
    try {
      const [ov, links, conn, sched, al, rst] = await Promise.all([
        api.getOverview(),
        api.getOnboardingLinks(),
        api.getStorageConnection(),
        api.getSchedule(),
        api.listAlerts(),
        api.listRestores(),
      ]);
      hasLoadedOnceRef.current = true;
      setOverview(ov);
      setOnboarding(links);
      setConnection(conn);
      setSchedule(sched);
      setAlerts(al);
      setRestores(rst);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load VaultS3 status');
    } finally {
      if (showInitialLoader) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (route !== 'console') return;
    if (hasLoadedOnceRef.current) return;
    void loadAll();
  }, [route, loadAll]);

  const handleOpenCmdk = useCallback(() => {
    setCmdkMounted(true);
    setCmdkOpen(true);
  }, []);

  const handleRunBackup = async () => {
    setRunningBackup(true);
    try {
      const run = await api.triggerBackup();
      toast.success(`Snapshot ${run.id} completed (${run.issuesCount.toLocaleString()} issues)`);
      await loadAll({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Backup trigger failed');
    } finally {
      setRunningBackup(false);
    }
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      await api.downloadSoc2Pdf();
      toast.success('SOC 2 / ISO 27001 proof PDF downloaded');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PDF generation failed');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const openRestoreModal = (
    runId: string,
    opts?: { issueKey?: string; scope?: RestoreScopeType }
  ) => {
    setModalMounted(true);
    setModalRunId(runId);
    setModalIssueKey(opts?.issueKey);
    setModalScope(opts?.scope ?? 'single_issue');
    setModalOpen(true);
  };

  const handleRestoreExecuted = async (res: RestoreExecutionResult) => {
    toast.success(res.summary);
    const updated = await api.listRestores();
    setRestores(updated);
  };

  const tenantHost = overview?.tenant.siteUrl.replace(/^https?:\/\//, '') ?? 'connecting…';

  const navOperations: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'overview', label: 'Overview', icon: <LayoutDashboard size={16} strokeWidth={1.5} /> },
    { key: 'snapshots', label: 'Snapshots', icon: <Database size={16} strokeWidth={1.5} /> },
    { key: 'compare', label: 'Compare & drift', icon: <GitCompare size={16} strokeWidth={1.5} /> },
    { key: 'restore', label: 'Restore', icon: <History size={16} strokeWidth={1.5} /> },
  ];

  const navConfig: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'compliance', label: 'Compliance & audit', icon: <FileCheck2 size={16} strokeWidth={1.5} /> },
    { key: 'setup', label: 'Storage setup', icon: <Cloud size={16} strokeWidth={1.5} /> },
    { key: 'settings', label: 'Schedules & alerts', icon: <Settings size={16} strokeWidth={1.5} /> },
    { key: 'access', label: 'Access & sessions', icon: <ShieldCheck size={16} strokeWidth={1.5} /> },
    { key: 'pricing', label: 'Pricing & referrals', icon: <CreditCard size={16} strokeWidth={1.5} /> },
  ];

  return (
    <ErrorBoundary scope="VaultS3" resetKey={route}>
      <AnimatePresence mode="wait">
        {route === 'legal' ? (
          <motion.div
            key="legal-route"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: VAULT_EASE }}
          >
            <ErrorBoundary scope="Legal Center" resetKey={legalDoc}>
              <Suspense fallback={<ViewSkeleton variant="panel" />}>
                <LegalPage
                  activeDoc={legalDoc}
                  onSelectDoc={(docKey) => navigateRoute('legal', undefined, docKey)}
                  onBackShowcase={() => navigateRoute('showcase')}
                  onOpenConsole={() => navigateRoute('console', 'overview')}
                  theme={theme}
                  onToggleTheme={toggleTheme}
                  isForge={isForge}
                />
              </Suspense>
            </ErrorBoundary>
          </motion.div>
        ) : route === 'showcase' && !isForge ? (
          <motion.div
            key="showcase-route"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: VAULT_EASE }}
            onPointerEnter={prefetchOverview}
          >
            <ErrorBoundary scope="Product Showcase" resetKey={route}>
              <Suspense fallback={<ViewSkeleton variant="showcase" />}>
                <ShowcasePage
                  onOpenConsole={(targetTab) => navigateRoute('console', targetTab ?? 'overview')}
                  onOpenLegal={(docKey) => navigateRoute('legal', undefined, docKey)}
                  theme={theme}
                  onToggleTheme={toggleTheme}
                />
              </Suspense>
            </ErrorBoundary>
          </motion.div>
        ) : (
          <motion.div
            key="console-route"
            className="console-shell"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: VAULT_EASE }}
          >
            {/* Desktop Fixed 252px Sidebar */}
            <aside className="sidebar" aria-label="VaultS3 navigation">
              <div className="sidebar-header">
                <button
                  type="button"
                  className="brand-btn"
                  onClick={() => setTab('overview')}
                >
                  <BrandMark size={24} showWordmark subtitle="Jira Cloud" />
                </button>
              </div>

              <button
                type="button"
                className="sidebar-search-btn"
                onClick={handleOpenCmdk}
              >
                <span className="sidebar-search-left">
                  <Search size={14} strokeWidth={1.5} />
                  <span>Quick jump…</span>
                </span>
                <span className="kbd-chip">⌘K</span>
              </button>

              <nav className="sidebar-nav" data-lenis-prevent>
                <div>
                  <div className="nav-group-label">Operations</div>
                  <div className="nav-group-list">
                    {navOperations.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className={`sidebar-link ${tab === item.key ? 'active' : ''}`}
                        onClick={() => setTab(item.key)}
                      >
                        {tab === item.key && (
                          <motion.span
                            layoutId="sidebar-active-bar"
                            className="sidebar-link-indicator"
                            transition={{ duration: 0.22, ease: VAULT_EASE }}
                          />
                        )}
                        <span className="sidebar-link-icon">{item.icon}</span>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="nav-group-label">Configuration</div>
                  <div className="nav-group-list">
                    {navConfig.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className={`sidebar-link ${tab === item.key ? 'active' : ''}`}
                        onClick={() => setTab(item.key)}
                      >
                        {tab === item.key && (
                          <motion.span
                            layoutId="sidebar-active-bar"
                            className="sidebar-link-indicator"
                            transition={{ duration: 0.22, ease: VAULT_EASE }}
                          />
                        )}
                        <span className="sidebar-link-icon">{item.icon}</span>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <button
                    type="button"
                    className="sidebar-link"
                    onClick={() => navigateRoute('legal', undefined, 'privacy')}
                  >
                    <span className="sidebar-link-icon">
                      <FileCheck2 size={15} strokeWidth={1.5} />
                    </span>
                    <span>Legal &amp; privacy</span>
                  </button>
                  {!isForge && (
                    <button
                      type="button"
                      className="sidebar-link"
                      onClick={() => navigateRoute('showcase')}
                    >
                      <span className="sidebar-link-icon">
                        <Globe size={15} strokeWidth={1.5} />
                      </span>
                      <span>Product showcase</span>
                    </button>
                  )}
                </div>
              </nav>

              <div className="sidebar-footer">
                <div className="custody-card">
                  <div className="custody-row">
                    <StatusDot
                      tone={
                        overview?.activeAnomaly?.triggered
                          ? 'danger'
                          : overview?.storageConnected
                            ? 'ok'
                            : 'warning'
                      }
                    />
                    <span>
                      {overview?.storageConnected ? 'Zero-custody active' : 'Setup required'}
                    </span>
                  </div>
                  <div className="custody-sub mono">
                    {overview?.storageBucket ?? tenantHost}
                  </div>
                </div>
              </div>
            </aside>

            {/* Main Content Wrap */}
            <div className="console-main-wrap">
              {/* Desktop 56px Topbar */}
              <header className="topbar">
                <div className="topbar-left">
                  <div className="breadcrumb">
                    <span>VaultS3</span>
                    <span style={{ color: 'var(--border-strong)' }}>/</span>
                    <strong>{TAB_LABELS[tab]}</strong>
                  </div>
                  {mode === 'demo' && <span className="preview-chip">Preview mode</span>}
                </div>

                <div className="topbar-right">
                  <span className="sync-pill mono" title={overview?.tenant.cloudId ?? ''}>
                    <StatusDot tone={overview?.activeAnomaly?.triggered ? 'danger' : 'ok'} />
                    {tenantHost}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={startTour}
                    title="Open guided walkthrough"
                    aria-label="Open guided walkthrough"
                  >
                    <HelpCircle size={14} strokeWidth={1.6} />
                    Tour
                  </button>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={toggleTheme}
                    title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                    aria-label="Toggle color theme"
                  >
                    {theme === 'dark' ? (
                      <Sun size={15} strokeWidth={1.5} />
                    ) : (
                      <Moon size={15} strokeWidth={1.5} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleRunBackup}
                    disabled={runningBackup || !overview?.storageConnected}
                  >
                    <Play size={13} strokeWidth={1.7} />
                    {runningBackup ? 'Running…' : 'Run backup'}
                  </button>
                </div>
              </header>

              {/* Mobile Sticky Top Header (< 1024px) */}
              <header className="mobile-header">
                <div className="mobile-header-left">
                  <button
                    type="button"
                    className="brand-btn"
                    onClick={() => setTab('overview')}
                    aria-label="VaultS3 overview"
                  >
                    <BrandIcon size={24} />
                  </button>
                  <span className="mobile-header-title">{TAB_LABELS[tab]}</span>
                </div>
                <div className="mobile-header-actions">
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={handleOpenCmdk}
                    aria-label="Quick search"
                  >
                    <Search size={15} strokeWidth={1.6} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={startTour}
                    title="Open guided walkthrough"
                    aria-label="Open guided walkthrough"
                  >
                    <HelpCircle size={14} strokeWidth={1.6} />
                    Tour
                  </button>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={toggleTheme}
                    aria-label="Toggle color theme"
                  >
                    {theme === 'dark' ? (
                      <Sun size={15} strokeWidth={1.6} />
                    ) : (
                      <Moon size={15} strokeWidth={1.6} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setDrawerOpen(true)}
                    aria-label="Open tenant drawer"
                  >
                    <Menu size={16} strokeWidth={1.6} />
                  </button>
                </div>
              </header>

              <main className="console-content">
                <ErrorBoundary scope={TAB_LABELS[tab]} resetKey={tab}>
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={tab}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.18, ease: VAULT_EASE }}
                    >
                      {tab === 'overview' && (
                        <Suspense fallback={<ViewSkeleton variant="overview" />}>
                          <Overview
                            data={overview}
                            loading={loading}
                            runningBackup={runningBackup}
                            downloadingPdf={downloadingPdf}
                            noDeleteConfirmed={Boolean(connection?.noDeleteConfirmed)}
                            scheduleEnabled={schedule?.enabled ?? true}
                            onRunBackup={handleRunBackup}
                            onDownloadPdf={handleDownloadPdf}
                            onOpenSnapshots={(runId) => {
                              setFocusedSnapshotId(runId);
                              setTab('snapshots');
                            }}
                            onOpenRestore={(runId) => openRestoreModal(runId, { scope: 'single_issue' })}
                            onOpenSetup={() => setTab('setup')}
                            onOpenSettings={() => setTab('settings')}
                          />
                        </Suspense>
                      )}

                      {tab === 'snapshots' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <SnapshotBrowser
                            runs={overview?.recentRuns ?? []}
                            initialRunId={focusedSnapshotId}
                            onOpenRestoreIssue={(runId, key) =>
                              openRestoreModal(runId, { issueKey: key, scope: 'single_issue' })
                            }
                            onOpenRestoreSnapshot={(runId) => openRestoreModal(runId, { scope: 'project' })}
                            onOpenCompare={(runId) => {
                              setFocusedSnapshotId(runId);
                              setTab('compare');
                            }}
                          />
                        </Suspense>
                      )}

                      {tab === 'compare' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <CompareDrift
                            runs={overview?.recentRuns ?? []}
                            initialTargetRunId={focusedSnapshotId}
                            onOpenRestoreIssue={(runId, key) =>
                              openRestoreModal(runId, { issueKey: key, scope: 'single_issue' })
                            }
                          />
                        </Suspense>
                      )}

                      {tab === 'compliance' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <ComplianceCenter
                            downloadingPdf={downloadingPdf}
                            onDownloadPdf={handleDownloadPdf}
                          />
                        </Suspense>
                      )}

                      {tab === 'restore' && (
                        <div className="stack">
                          <SectionHeader
                            title="Restore"
                            subtitle="Every restore starts with a deterministic dry-run diff preview before executing writes."
                          />

                          <FadeRise className="provider-grid">
                            <div className="card card-pad stack" style={{ gap: 10 }}>
                              <div style={{ fontWeight: 500, fontSize: 14.5, color: 'var(--text-primary)' }}>
                                Single issue restore
                              </div>
                              <p className="card-desc">
                                Recover an accidentally wiped description, overwritten priority, or deleted ticket.
                              </p>
                              <button
                                type="button"
                                className="btn btn-primary btn-touch"
                                style={{ alignSelf: 'flex-start' }}
                                onClick={() =>
                                  openRestoreModal(overview?.recentRuns[0]?.id ?? '', {
                                    issueKey: 'CORE-1842',
                                    scope: 'single_issue',
                                  })
                                }
                              >
                                Open single-issue diff
                              </button>
                            </div>

                            <div className="card card-pad stack" style={{ gap: 10 }}>
                              <div style={{ fontWeight: 500, fontSize: 14.5, color: 'var(--text-primary)' }}>
                                JQL batch restore
                              </div>
                              <p className="card-desc">
                                Roll back a bounded JQL subset affected by a faulty script or bulk edit.
                              </p>
                              <button
                                type="button"
                                className="btn btn-secondary btn-touch"
                                style={{ alignSelf: 'flex-start' }}
                                onClick={() =>
                                  openRestoreModal(overview?.recentRuns[0]?.id ?? '', {
                                    scope: 'jql_batch',
                                  })
                                }
                              >
                                Open JQL batch diff
                              </button>
                            </div>

                            <div className="card card-pad stack" style={{ gap: 10 }}>
                              <div style={{ fontWeight: 500, fontSize: 14.5, color: 'var(--text-primary)' }}>
                                Entire project restore
                              </div>
                              <p className="card-desc">
                                7-pass topological recovery: Epics, Stories, Subtasks, Links, Comments, Attachments, Sprints.
                              </p>
                              <button
                                type="button"
                                className="btn btn-secondary btn-touch"
                                style={{ alignSelf: 'flex-start' }}
                                onClick={() =>
                                  openRestoreModal(overview?.recentRuns[0]?.id ?? '', {
                                    scope: 'project',
                                  })
                                }
                              >
                                Open project diff
                              </button>
                            </div>
                          </FadeRise>

                          <FadeRise delay={0.05} className="card">
                            <div className="card-header">
                              <h2 className="card-title">Restore audit history</h2>
                            </div>
                            <div className="desktop-table-only table-wrap">
                              <table className="data-table">
                                <thead>
                                  <tr>
                                    <th>Job ID</th>
                                    <th>Scope</th>
                                    <th>Project</th>
                                    <th>Status</th>
                                    <th>Restored / failed</th>
                                    <th>Completed (UTC)</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {restores.length === 0 ? (
                                    <tr>
                                      <td colSpan={6} className="empty-state">
                                        No restore jobs executed yet.
                                      </td>
                                    </tr>
                                  ) : (
                                    restores.map((r) => (
                                      <tr key={r.id}>
                                        <td className="mono" style={{ color: 'var(--text-primary)' }}>
                                          {r.id}
                                        </td>
                                        <td>
                                          <span className="badge badge-neutral">
                                            {r.scopeType.replace('_', ' ')}
                                          </span>
                                        </td>
                                        <td className="mono">{r.targetProjectKey ?? '—'}</td>
                                        <td>
                                          <span className="badge badge-accent">{r.status}</span>
                                        </td>
                                        <td className="mono">
                                          {r.itemsRestored} / {r.itemsFailed}
                                        </td>
                                        <td className="mono">
                                          {(r.completedAt ?? r.createdAt).slice(0, 16).replace('T', ' ')}
                                        </td>
                                      </tr>
                                    ))
                                  )}
                                </tbody>
                              </table>
                            </div>

                            <div className="mobile-cards-only">
                              {restores.length === 0 ? (
                                <div className="empty-state">No restore jobs executed yet.</div>
                              ) : (
                                restores.map((r) => (
                                  <div key={r.id} className="mobile-record-card">
                                    <div className="mobile-record-top">
                                      <span className="mono" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                                        {r.id}
                                      </span>
                                      <span className="badge badge-accent">{r.status}</span>
                                    </div>
                                    <div className="mobile-record-meta">
                                      <span style={{ textTransform: 'capitalize' }}>
                                        {r.scopeType.replace('_', ' ')}
                                      </span>
                                      {r.targetProjectKey && <span className="mono">{r.targetProjectKey}</span>}
                                      <span className="mono">
                                        {r.itemsRestored} ok / {r.itemsFailed} err
                                      </span>
                                      <span className="mono">
                                        {(r.completedAt ?? r.createdAt).slice(0, 16).replace('T', ' ')}
                                      </span>
                                    </div>
                                  </div>
                                ))
                              )}
                            </div>
                          </FadeRise>
                        </div>
                      )}

                      {tab === 'setup' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <SetupWizard
                            onboarding={onboarding}
                            connection={connection}
                            onConnect={async (payload) => {
                              const saved = await api.connectStorage(payload);
                              setConnection(saved);
                              return saved;
                            }}
                            onVerify={async () => {
                              const res = await api.verifyStorage();
                              await loadAll({ silent: true });
                              return res;
                            }}
                            onRunFirstBackup={async () => {
                              await handleRunBackup();
                              setTab('overview');
                            }}
                          />
                        </Suspense>
                      )}

                      {tab === 'settings' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <SettingsAlerts
                            schedule={schedule}
                            alerts={alerts}
                            onSaveSchedule={async (next) => {
                              const saved = await api.updateSchedule(next);
                              setSchedule(saved);
                              toast.success('Backup schedule and Anomaly Guard saved');
                            }}
                            onCreateAlert={async (payload) => {
                              const created = await api.createAlert(payload);
                              setAlerts((prev) => [...prev, created]);
                              toast.success(`Alert channel "${created.label}" added`);
                            }}
                            onDeleteAlert={async (id) => {
                              await api.deleteAlert(id);
                              setAlerts((prev) => prev.filter((a) => a.id !== id));
                              toast.success('Alert channel removed');
                            }}
                            onTestAlert={async (id) => {
                              const res = await api.testAlert(id);
                              toast.success(res.message);
                            }}
                          />
                        </Suspense>
                      )}

                      {tab === 'access' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <AccessControlPanel />
                        </Suspense>
                      )}

                      {tab === 'pricing' && (
                        <Suspense fallback={<ViewSkeleton variant="panel" />}>
                          <PricingPlans />
                        </Suspense>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </ErrorBoundary>
              </main>

              {/* Mobile Ergonomic Bottom Tab Bar (< 1024px) */}
              <nav className="bottom-nav" aria-label="Mobile navigation">
                {BOTTOM_NAV_ITEMS.map((item) => {
                  const active = tab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`bottom-nav-btn ${active ? 'active' : ''}`}
                      onClick={() => setTab(item.key)}
                      aria-current={active ? 'page' : undefined}
                    >
                      {active && (
                        <motion.span
                          layoutId="bottom-nav-indicator"
                          className="bottom-nav-indicator"
                          transition={{ duration: 0.22, ease: VAULT_EASE }}
                        />
                      )}
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Mobile Slide-Over Tenant Drawer */}
            <AnimatePresence>
              {drawerOpen && (
                <>
                  <motion.div
                    className="drawer-scrim"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18, ease: VAULT_EASE }}
                    onClick={() => setDrawerOpen(false)}
                  />
                  <motion.aside
                    className="mobile-drawer"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Tenant details"
                    initial={{ x: '100%' }}
                    animate={{ x: 0 }}
                    exit={{ x: '100%' }}
                    transition={{ duration: 0.24, ease: VAULT_EASE }}
                    data-lenis-prevent
                  >
                    <div className="mobile-drawer-head">
                      <BrandMark size={22} showWordmark />
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => setDrawerOpen(false)}
                        aria-label="Close drawer"
                      >
                        <X size={16} strokeWidth={1.6} />
                      </button>
                    </div>
                    <div className="mobile-drawer-body" data-lenis-prevent>
                      {mode === 'demo' && (
                        <span className="preview-chip" style={{ alignSelf: 'flex-start' }}>
                          Preview mode
                        </span>
                      )}

                      <div className="drawer-meta-card">
                        <div className="drawer-meta-row">
                          <span>Jira site</span>
                          <strong className="mono">{tenantHost}</strong>
                        </div>
                        <div className="drawer-meta-row">
                          <span>Plan tier</span>
                          <strong style={{ textTransform: 'capitalize' }}>
                            {overview?.tenant.planTier ?? 'standard'} · {overview?.tenant.licensedUsers ?? 0}u
                          </strong>
                        </div>
                        <div className="drawer-meta-row">
                          <span>Zero-custody bucket</span>
                          <strong className="mono">{overview?.storageBucket ?? 'Pending'}</strong>
                        </div>
                        <div className="drawer-meta-row">
                          <span>No-Delete IAM</span>
                          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <StatusDot tone={connection?.noDeleteConfirmed ? 'ok' : 'warning'} />
                            {connection?.noDeleteConfirmed ? 'Verified' : 'Pending'}
                          </strong>
                        </div>
                        <div className="drawer-meta-row">
                          <span>Alert channels</span>
                          <strong className="mono">{alerts.length}</strong>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="btn btn-primary btn-touch"
                        onClick={() => {
                          setDrawerOpen(false);
                          void handleRunBackup();
                        }}
                        disabled={runningBackup || !overview?.storageConnected}
                      >
                        <Play size={14} strokeWidth={1.7} />
                        {runningBackup ? 'Running…' : 'Run backup now'}
                      </button>

                      <button
                        type="button"
                        className="btn btn-secondary btn-touch"
                        onClick={() => navigateRoute('legal', undefined, 'privacy')}
                      >
                        <FileCheck2 size={15} strokeWidth={1.6} />
                        Legal &amp; privacy
                      </button>

                      {!isForge && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-touch"
                          onClick={() => navigateRoute('showcase')}
                        >
                          <Globe size={15} strokeWidth={1.6} />
                          View product showcase
                        </button>
                      )}
                    </div>
                  </motion.aside>
                </>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>

      {modalMounted && (
        <ErrorBoundary scope="Restore Diff" resetKey={String(modalOpen)} onReset={() => setModalOpen(false)}>
          <Suspense fallback={null}>
            <RestoreDiffModal
              open={modalOpen}
              sourceRunId={modalRunId}
              initialIssueKey={modalIssueKey}
              initialScope={modalScope}
              onClose={() => setModalOpen(false)}
              onExecuted={handleRestoreExecuted}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {cmdkMounted && (
        <ErrorBoundary scope="Command Palette" resetKey={String(cmdkOpen)} onReset={() => setCmdkOpen(false)}>
          <Suspense fallback={null}>
            <CommandPalette
              open={cmdkOpen}
              onOpenChange={setCmdkOpen}
              theme={theme}
              onNavigate={(nextTab) => {
                if (route !== 'console') {
                  navigateRoute('console', nextTab);
                } else {
                  setTab(nextTab);
                }
              }}
              onOpenShowcase={() => navigateRoute('showcase')}
              onRunBackup={() => void handleRunBackup()}
              onDownloadPdf={() => void handleDownloadPdf()}
              onOpenDryRun={() => {
                if (route !== 'console') navigateRoute('console', 'restore');
                openRestoreModal(overview?.recentRuns[0]?.id ?? '', { scope: 'single_issue' });
              }}
              onToggleTheme={toggleTheme}
              onStartTour={startTour}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      <Suspense fallback={null}>
        <WalkthroughTour
          open={tourOpen}
          stepIndex={tourStep}
          onStepChange={setTourStep}
          onNavigateTab={(nextTab) => setTab(nextTab)}
          onSkip={dismissTour}
          onComplete={() => {
            dismissTour();
            toast.success('Walkthrough complete! Click "Tour" in the top bar anytime to replay it.');
          }}
        />
      </Suspense>

      <Toaster position="bottom-right" theme={theme} richColors={false} />
    </ErrorBoundary>
  );
};
