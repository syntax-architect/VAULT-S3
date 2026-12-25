import React, { useEffect } from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import {
  Cloud,
  CreditCard,
  Database,
  FileCheck2,
  FileDown,
  GitCompare,
  Globe,
  HelpCircle,
  History,
  LayoutDashboard,
  Moon,
  Play,
  Search,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { VAULT_EASE } from './MotionPrimitives';

type TabKey = 'overview' | 'snapshots' | 'compare' | 'restore' | 'compliance' | 'setup' | 'settings' | 'access' | 'pricing';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: 'dark' | 'light';
  onNavigate: (tab: TabKey) => void;
  onOpenShowcase: () => void;
  onRunBackup: () => void;
  onDownloadPdf: () => void;
  onOpenDryRun: () => void;
  onToggleTheme: () => void;
  onStartTour?: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onOpenChange,
  theme,
  onNavigate,
  onOpenShowcase,
  onRunBackup,
  onDownloadPdf,
  onOpenDryRun,
  onToggleTheme,
  onStartTour,
}) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="cmdk-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: VAULT_EASE }}
          onClick={() => onOpenChange(false)}
          data-lenis-prevent
        >
          <motion.div
            className="cmdk-dialog"
            initial={{ opacity: 0, y: 20, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ duration: 0.2, ease: VAULT_EASE }}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="sheet-handle" aria-hidden="true" />
            <Command label="VaultS3 Command Palette">
              <div className="cmdk-input-wrap">
                <Search size={16} strokeWidth={1.5} />
                <Command.Input placeholder="Jump to view or run action…" autoFocus />
                <button
                  type="button"
                  className="kbd-chip"
                  style={{ cursor: 'pointer' }}
                  onClick={() => onOpenChange(false)}
                >
                  Esc
                </button>
              </div>

              <Command.List data-lenis-prevent>
                <Command.Empty>No matching commands.</Command.Empty>

                <Command.Group heading="Navigation">
                  <Command.Item onSelect={() => run(() => onNavigate('overview'))}>
                    <span className="cmdk-item-left">
                      <LayoutDashboard size={15} strokeWidth={1.5} />
                      Overview
                    </span>
                    <span className="kbd-chip">1</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('snapshots'))}>
                    <span className="cmdk-item-left">
                      <Database size={15} strokeWidth={1.5} />
                      Snapshots
                    </span>
                    <span className="kbd-chip">2</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('compare'))}>
                    <span className="cmdk-item-left">
                      <GitCompare size={15} strokeWidth={1.5} />
                      Compare &amp; drift
                    </span>
                    <span className="kbd-chip">3</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('restore'))}>
                    <span className="cmdk-item-left">
                      <History size={15} strokeWidth={1.5} />
                      Restore
                    </span>
                    <span className="kbd-chip">4</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('compliance'))}>
                    <span className="cmdk-item-left">
                      <FileCheck2 size={15} strokeWidth={1.5} />
                      Compliance &amp; audit
                    </span>
                    <span className="kbd-chip">5</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('setup'))}>
                    <span className="cmdk-item-left">
                      <Cloud size={15} strokeWidth={1.5} />
                      Storage setup
                    </span>
                    <span className="kbd-chip">6</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('settings'))}>
                    <span className="cmdk-item-left">
                      <Settings size={15} strokeWidth={1.5} />
                      Schedules &amp; alerts
                    </span>
                    <span className="kbd-chip">7</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('access'))}>
                    <span className="cmdk-item-left">
                      <ShieldCheck size={15} strokeWidth={1.5} />
                      Access &amp; sessions
                    </span>
                    <span className="kbd-chip">8</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('pricing'))}>
                    <span className="cmdk-item-left">
                      <CreditCard size={15} strokeWidth={1.5} />
                      Pricing &amp; referrals
                    </span>
                    <span className="kbd-chip">9</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onOpenShowcase)}>
                    <span className="cmdk-item-left">
                      <Globe size={15} strokeWidth={1.5} />
                      Product showcase
                    </span>
                  </Command.Item>
                </Command.Group>

                <Command.Group heading="Actions">
                  {onStartTour && (
                    <Command.Item onSelect={() => run(onStartTour)}>
                      <span className="cmdk-item-left">
                        <HelpCircle size={15} strokeWidth={1.5} />
                        Start guided walkthrough
                      </span>
                    </Command.Item>
                  )}
                  <Command.Item onSelect={() => run(onRunBackup)}>
                    <span className="cmdk-item-left">
                      <Play size={15} strokeWidth={1.5} />
                      Run backup now
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onOpenDryRun)}>
                    <span className="cmdk-item-left">
                      <History size={15} strokeWidth={1.5} />
                      Open dry-run diff preview
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onDownloadPdf)}>
                    <span className="cmdk-item-left">
                      <FileDown size={15} strokeWidth={1.5} />
                      Download SOC 2 proof PDF
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onToggleTheme)}>
                    <span className="cmdk-item-left">
                      {theme === 'dark' ? (
                        <Sun size={15} strokeWidth={1.5} />
                      ) : (
                        <Moon size={15} strokeWidth={1.5} />
                      )}
                      Switch to {theme === 'dark' ? 'light' : 'dark'} theme
                    </span>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              <div className="cmdk-footer">
                <span>Arrow keys to navigate · Enter to run</span>
                <span className="mono">VaultS3</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
