import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  CreditCard,
  Database,
  FileCheck2,
  GitCompare,
  History,
  LayoutDashboard,
  X,
} from 'lucide-react';
import { VAULT_EASE } from './MotionPrimitives';

export type TourTabKey =
  | 'overview'
  | 'snapshots'
  | 'compare'
  | 'restore'
  | 'compliance'
  | 'setup'
  | 'settings'
  | 'access'
  | 'pricing';

interface TourStep {
  tab: TourTabKey;
  title: string;
  description: string;
  tip: string;
  icon: React.ReactNode;
}

const TOUR_STEPS: TourStep[] = [
  {
    tab: 'overview',
    title: 'Welcome to VaultS3',
    description:
      'VaultS3 backs up your Jira Cloud directly to your own AWS S3, Cloudflare R2, or Azure Blob bucket. We never store your issues, comments, or files on our servers.',
    tip: 'You can run a backup anytime or download a SOC 2 proof PDF from this dashboard.',
    icon: <LayoutDashboard size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'setup',
    title: '1. Connect your own storage (takes ~2 min)',
    description:
      'Use our 1-click AWS CloudFormation template or connect Cloudflare R2 / Azure Blob. VaultS3 uses least-privilege access without delete permission — so backups stay safe even from mistakes.',
    tip: 'Click "Verify connection" after connecting to confirm encryption, versioning & Object Lock.',
    icon: <Cloud size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'snapshots',
    title: '2. Browse & verify snapshots instantly',
    description:
      'Search any backed-up issue by key, summary, project, or assignee straight from your bucket. Repeat searches load from ephemeral RAM cache in milliseconds.',
    tip: 'Use "Verify SHA-256" for cryptographic proof or download a portable Offline Bundle anytime.',
    icon: <Database size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'compare',
    title: '3. Catch silent changes with Compare & Drift',
    description:
      'Pick any two snapshots to see exactly which workflows, permission schemes, custom fields, or issues were added, changed, or deleted — ranked by severity.',
    tip: 'Spot a deleted issue? Click "Restore from base" to jump straight to recovery.',
    icon: <GitCompare size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'restore',
    title: '4. Dry-run-first safe restore',
    description:
      'Never overwrite Jira blindly. Every restore previews exact field-by-field diffs, deactivated assignees, and missing fields before making a single write.',
    tip: 'Restore 1 issue, a JQL batch, or an entire project with full 7-pass dependency ordering.',
    icon: <History size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'compliance',
    title: '5. Audit-ready Compliance & SLA Center',
    description:
      'Track your real-time SOC 2, ISO 27001, GDPR & ransomware grade, measured RPO/RTO SLA, and immutable security audit trail — exportable as PDF, CSV, or SIEM JSON.',
    tip: 'Run a quick restore drill every 90 days to keep your grade at A+.',
    icon: <FileCheck2 size={20} strokeWidth={1.6} />,
  },
  {
    tab: 'pricing',
    title: '6. Flexible plans, discounts & referrals',
    description:
      'Switch between Monthly, 3, 6, or 12-month billing for automatic discounts up to 25% off, apply crafted promo codes, or share your referral link to give 15% off and earn $25 credit.',
    tip: 'Press ⌘K (or Ctrl+K) anytime to jump between views — or click "Tour" in the top bar whenever you want a refresher.',
    icon: <CreditCard size={20} strokeWidth={1.6} />,
  },
];

interface WalkthroughTourProps {
  open: boolean;
  stepIndex: number;
  onStepChange: (index: number) => void;
  onNavigateTab: (tab: TourTabKey) => void;
  onSkip: () => void;
  onComplete: () => void;
}

export const WalkthroughTour: React.FC<WalkthroughTourProps> = ({
  open,
  stepIndex,
  onStepChange,
  onNavigateTab,
  onSkip,
  onComplete,
}) => {
  const safeIndex = Math.max(0, Math.min(stepIndex, TOUR_STEPS.length - 1));
  const step = TOUR_STEPS[safeIndex]!;
  const isFirst = safeIndex === 0;
  const isLast = safeIndex === TOUR_STEPS.length - 1;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onSkip();
      } else if (e.key === 'ArrowRight') {
        if (isLast) onComplete();
        else {
          const next = safeIndex + 1;
          onStepChange(next);
          onNavigateTab(TOUR_STEPS[next]!.tab);
        }
      } else if (e.key === 'ArrowLeft' && !isFirst) {
        const prev = safeIndex - 1;
        onStepChange(prev);
        onNavigateTab(TOUR_STEPS[prev]!.tab);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, safeIndex, isFirst, isLast, onSkip, onComplete, onStepChange, onNavigateTab]);

  const go = (nextIdx: number) => {
    onStepChange(nextIdx);
    onNavigateTab(TOUR_STEPS[nextIdx]!.tab);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="vs3-tour-title"
          initial={{ opacity: 0, y: 18, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 14, scale: 0.98 }}
          transition={{ duration: 0.2, ease: VAULT_EASE }}
          style={{
            position: 'fixed',
            right: 20,
            bottom: 20,
            width: 'min(420px, calc(100vw - 32px))',
            zIndex: 90,
            background: 'var(--bg-surface)',
            border: '1px solid var(--accent)',
            borderRadius: 14,
            boxShadow: '0 18px 48px rgba(0, 0, 0, 0.35)',
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  background: 'var(--bg-raised)',
                  border: '1px solid var(--border-strong)',
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--accent)',
                  flexShrink: 0,
                }}
              >
                {step.icon}
              </span>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Quick Guide · Step {safeIndex + 1} of {TOUR_STEPS.length}
              </span>
            </div>

            <button
              type="button"
              className="btn-icon"
              style={{ width: 28, height: 28 }}
              onClick={onSkip}
              aria-label="Skip walkthrough"
              title="Skip tour (Esc)"
            >
              <X size={14} />
            </button>
          </div>

          {/* Progress Dots */}
          <div style={{ display: 'flex', gap: 5 }} aria-hidden="true">
            {TOUR_STEPS.map((s, idx) => (
              <button
                key={s.tab}
                type="button"
                onClick={() => go(idx)}
                style={{
                  height: 4,
                  flex: 1,
                  border: 0,
                  borderRadius: 999,
                  cursor: 'pointer',
                  padding: 0,
                  background:
                    idx <= safeIndex ? 'var(--accent)' : 'var(--border-subtle)',
                  transition: 'background 0.18s ease',
                }}
                aria-label={`Go to step ${idx + 1}: ${s.title}`}
              />
            ))}
          </div>

          {/* Body */}
          <div>
            <h3
              id="vs3-tour-title"
              style={{ margin: '2px 0 6px', fontSize: 15.5, fontWeight: 600, color: 'var(--text-primary)' }}
            >
              {step.title}
            </h3>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
              {step.description}
            </p>
            <div
              style={{
                marginTop: 10,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'var(--bg-raised)',
                border: '1px solid var(--border-subtle)',
                fontSize: 12,
                color: 'var(--text-secondary)',
              }}
            >
              <strong style={{ color: 'var(--accent)' }}>Tip:</strong> {step.tip}
            </div>
          </div>

          {/* Footer Controls */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onSkip}
            >
              Skip tour
            </button>

            <div style={{ display: 'flex', gap: 6 }}>
              {!isFirst && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => go(safeIndex - 1)}
                >
                  <ArrowLeft size={13} />
                  Back
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => (isLast ? onComplete() : go(safeIndex + 1))}
              >
                {isLast ? 'Finish' : 'Next'}
                {!isLast && <ArrowRight size={13} />}
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
