import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Cloud,
  Database,
  Globe,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  Search,
  Settings,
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
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  FadeRise,
  SectionHeader,
  StatusDot,
  VAULT_EASE,
  VaultMark,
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
const SetupWizard = lazy(() =>
  import('./components/SetupWizard').then((m) => ({ default: m.SetupWizard }))
);
const RestoreDiffModal = lazy(() =>
  import('./components/RestoreDiffModal').then((m) => ({ default: m.RestoreDiffModal }))
);
const SettingsAlerts = lazy(() =>
  import('./components/SettingsAlerts').then((m) => ({ default: m.SettingsAlerts }))
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);

type TabKey = 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings';
type RouteMode = 'showcase' | 'console';
type ThemeMode = 'dark' | 'light';

const TAB_LABELS: Record<TabKey, string> = {
  overview: 'Overview',
  snapshots: 'Snapshots',
  restore: 'Restore',
  setup: 'Storage setup',
  settings: 'Schedules & alerts',
};

const ViewSkeleton: React.FC<{ variant?: 'overview' | 'panel' | 'showcase' }> = ({
  variant = 'panel',
}) => {
  if (variant === 'showcase') {
    return (
      <div
        style={{
          minHeight: '100svh',
          background: 'var(--bg-canvas)',
          padding: '28px',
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
          <div className="skeleton-line" style={{ height: 56, width: '72%' }} />
          <div className="skeleton-line" style={{ height: 22, width: '52%' }} />
          <div className="skeleton-block" style={{ height: 280, marginTop: 24 }} />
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
            <div className="skeleton-line" style={{ height: 14, width: 320, maxWidth: '70vw' }} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div className="skeleton-line" style={{ height: 34, width: 108 }} />
            <div className="skeleton-line" style={{ height: 34, width: 140 }} />
          </div>
        </div>
        <div className="skeleton-kpi-row">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton-block" style={{ height: 102 }} />
          ))}
        </div>
        <div className="skeleton-chart-row">
          <div className="skeleton-block" style={{ height: 286 }} />
          <div className="skeleton-block" style={{ height: 286 }} />
        </div>
      </div>
    );
  }

  return (
    <div className="skeleton-stack" aria-busy="true" aria-label="Loading view">
      <div className="skeleton-header">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="skeleton-line" style={{ height: 24, width: 180 }} />
          <div className="skeleton-line" style={{ height: 14, width: 300, maxWidth: '70vw' }} />
        </div>
      </div>
      <div className="skeleton-block" style={{ height: 160 }} />
      <div className="skeleton-block" style={{ height: 260 }} />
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
  if (isForge) return 'console';
  const hash = window.location.hash.toLowerCase();
  if (hash.startsWith('#/console')) return 'console';
  return 'showcase';
}

export const App: React.FC = () => {
  const mode = api.mode();
  const isForge = mode === 'forge';

  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme(isForge));
  const [route, setRoute] = useState<RouteMode>(() => readInitialRoute(isForge));
  const [tab, setTab] = useState<TabKey>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkMounted, setCmdkMounted] = useState(false);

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

  // Global Cmd/Ctrl+K shortcut (loads CommandPalette lazily on first trigger)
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

  // Idle prefetch of Overview chunk when landing on Showcase so Console feels instant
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

  // Apply data-theme attribute & persist standalone choice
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

  // Sync route with window.location.hash
  useEffect(() => {
    if (isForge) return;
    const onHash = () => {
      const h = window.location.hash.toLowerCase();
      setRoute(h.startsWith('#/console') ? 'console' : 'showcase');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [isForge]);

  const navigateRoute = useCallback(
    (next: RouteMode, nextTab?: TabKey) => {
      if (next === 'console') prefetchOverview();
      if (nextTab) setTab(nextTab);
      setRoute(next);
      setSidebarOpen(false);
      if (!isForge) {
        window.location.hash = next === 'console' ? '#/console' : '#/showcase';
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [isForge, prefetchOverview]
  );

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Non-blocking refresh: keeps existing telemetry visible during updates
  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const showInitialLoader = !hasLoadedOnceRef.current && !opts?.silent;
    if (showInitialLoader) {
      setLoading(true);
    }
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
      if (showInitialLoader) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
    { key: 'restore', label: 'Restore', icon: <History size={16} strokeWidth={1.5} /> },
  ];

  const navConfig: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'setup', label: 'Storage setup', icon: <Cloud size={16} strokeWidth={1.5} /> },
    { key: 'settings', label: 'Schedules & alerts', icon: <Settings size={16} strokeWidth={1.5} /> },
  ];

  return (
    <ErrorBoundary scope="VaultS3" resetKey={route}>
      <AnimatePresence mode="wait">
        {route === 'showcase' && !isForge ? (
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
            {/* Mobile backdrop */}
            <div
              className={`sidebar-scrim ${sidebarOpen ? 'open' : ''}`}
              onClick={() => setSidebarOpen(false)}
              aria-hidden="true"
            />

            {/* Fixed 248px Sidebar */}
            <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="VaultS3 navigation">
              <div className="sidebar-header">
                <button
                  type="button"
                  className="brand-btn"
                  onClick={() => setTab('overview')}
                >
                  <span className="brand-mark-svg">
                    <VaultMark size={14} />
                  </span>
                  <span className="brand-wordmark">VaultS3</span>
                </button>
                {sidebarOpen && (
                  <button
                    type="button"
                    className="btn-icon"
                    style={{ width: 28, height: 28 }}
                    onClick={() => setSidebarOpen(false)}
                    aria-label="Close sidebar"
                  >
                    <X size={15} strokeWidth={1.5} />
                  </button>
                )}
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
                        onClick={() => {
                          setTab(item.key);
                          setSidebarOpen(false);
                        }}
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
                        onClick={() => {
                          setTab(item.key);
                          setSidebarOpen(false);
                        }}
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

                {!isForge && (
                  <div style={{ marginTop: 'auto' }}>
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
                  </div>
                )}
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

            {/* Main Content */}
            <div className="console-main-wrap">
              <header className="topbar">
                <div className="topbar-left">
                  <button
                    type="button"
                    className="btn-icon mobile-menu-btn"
                    onClick={() => setSidebarOpen(true)}
                    aria-label="Open navigation menu"
                  >
                    <Menu size={16} strokeWidth={1.5} />
                  </button>
                  <div className="breadcrumb">
                    <span>VaultS3</span>
                    <span style={{ color: 'var(--border-strong)' }}>/</span>
                    <strong>{TAB_LABELS[tab]}</strong>
                  </div>
                </div>

                <div className="topbar-right">
                  {mode === 'demo' && <span className="preview-chip">Preview mode</span>}
                  <span className="tenant-chip mono" title={overview?.tenant.cloudId ?? ''}>
                    <StatusDot tone="ok" />
                    {tenantHost}
                  </span>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={handleOpenCmdk}
                    title="Command palette (⌘K)"
                    aria-label="Open command palette"
                  >
                    <Search size={15} strokeWidth={1.5} />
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
                            onRunBackup={handleRunBackup}
                            onDownloadPdf={handleDownloadPdf}
                            onOpenSnapshots={(runId) => {
                              setFocusedSnapshotId(runId);
                              setTab('snapshots');
                            }}
                            onOpenRestore={(runId) => openRestoreModal(runId, { scope: 'single_issue' })}
                            onOpenSetup={() => setTab('setup')}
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
                                className="btn btn-primary btn-sm"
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
                                className="btn btn-secondary btn-sm"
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
                                className="btn btn-secondary btn-sm"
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
                            <div className="table-wrap">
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
                    </motion.div>
                  </AnimatePresence>
                </ErrorBoundary>
              </main>
            </div>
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
            />
          </Suspense>
        </ErrorBoundary>
      )}

      <Toaster position="bottom-right" theme={theme} richColors={false} />
    </ErrorBoundary>
  );
};
