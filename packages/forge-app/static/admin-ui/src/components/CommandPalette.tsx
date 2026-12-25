import React, { useEffect } from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import {
  Cloud,
  Database,
  FileDown,
  Globe,
  History,
  LayoutDashboard,
  Moon,
  Play,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { VAULT_EASE } from './MotionPrimitives';

type TabKey = 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings';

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
}) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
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
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -6 }}
            transition={{ duration: 0.18, ease: VAULT_EASE }}
            onClick={(e) => e.stopPropagation()}
          >
            <Command label="VaultS3 Command Palette">
              <div className="cmdk-input-wrap">
                <Search size={16} strokeWidth={1.5} />
                <Command.Input placeholder="Jump to view or run action…" autoFocus />
                <span className="kbd-chip">Esc</span>
              </div>

              <Command.List>
                <Command.Empty>No matching commands.</Command.Empty>

                <Command.Group heading="Navigation">
                  <Command.Item onSelect={() => run(() => onNavigate('overview'))}>
                    <span className="cmdk-item-left">
                      <LayoutDashboard size={15} strokeWidth={1.5} />
                      Overview
                    </span>
                    <span className="kbd-chip">G O</span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('snapshots'))}>
                    <span className="cmdk-item-left">
                      <Database size={15} strokeWidth={1.5} />
                      Snapshots
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('restore'))}>
                    <span className="cmdk-item-left">
                      <History size={15} strokeWidth={1.5} />
                      Restore
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('setup'))}>
                    <span className="cmdk-item-left">
                      <Cloud size={15} strokeWidth={1.5} />
                      Storage Setup
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(() => onNavigate('settings'))}>
                    <span className="cmdk-item-left">
                      <Settings size={15} strokeWidth={1.5} />
                      Schedules &amp; Alerts
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onOpenShowcase)}>
                    <span className="cmdk-item-left">
                      <Globe size={15} strokeWidth={1.5} />
                      View Product Showcase
                    </span>
                  </Command.Item>
                </Command.Group>

                <Command.Group heading="Actions">
                  <Command.Item onSelect={() => run(onRunBackup)}>
                    <span className="cmdk-item-left">
                      <Play size={15} strokeWidth={1.5} />
                      Run Backup Now
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onOpenDryRun)}>
                    <span className="cmdk-item-left">
                      <History size={15} strokeWidth={1.5} />
                      Open Dry-Run Diff Preview
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onDownloadPdf)}>
                    <span className="cmdk-item-left">
                      <FileDown size={15} strokeWidth={1.5} />
                      Download SOC 2 Proof PDF
                    </span>
                  </Command.Item>
                  <Command.Item onSelect={() => run(onToggleTheme)}>
                    <span className="cmdk-item-left">
                      {theme === 'dark' ? (
                        <Sun size={15} strokeWidth={1.5} />
                      ) : (
                        <Moon size={15} strokeWidth={1.5} />
                      )}
                      Switch to {theme === 'dark' ? 'Light' : 'Dark'} theme
                    </span>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              <div className="cmdk-footer">
                <span>Use arrow keys to navigate, Enter to run</span>
                <span className="mono">VaultS3 v2</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
