import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';

export const VAULT_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const FadeRise: React.FC<{
  children: React.ReactNode;
  delay?: number;
  className?: string;
  y?: number;
}> = ({ children, delay = 0, className, y = 10 }) => (
  <motion.div
    className={className}
    initial={{ opacity: 0, y }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.36, delay, ease: VAULT_EASE }}
  >
    {children}
  </motion.div>
);

export const StaggerGroup: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className }) => (
  <motion.div
    className={className}
    initial="hidden"
    animate="visible"
    variants={{
      hidden: {},
      visible: { transition: { staggerChildren: 0.045 } },
    }}
  >
    {children}
  </motion.div>
);

export const StaggerItem: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className }) => (
  <motion.div
    className={className}
    variants={{
      hidden: { opacity: 0, y: 8 },
      visible: { opacity: 1, y: 0, transition: { duration: 0.32, ease: VAULT_EASE } },
    }}
  >
    {children}
  </motion.div>
);

export const StatusDot: React.FC<{
  tone?: 'ok' | 'warning' | 'danger' | 'muted';
  title?: string;
}> = ({ tone = 'ok', title }) => (
  <span
    className={`status-dot ${tone === 'ok' ? '' : tone}`}
    title={title}
    aria-hidden="true"
  />
);

export const ShaChip: React.FC<{
  hash?: string | null;
  length?: number;
}> = ({ hash, length = 8 }) => {
  const [copied, setCopied] = useState(false);

  if (!hash) {
    return <span className="mono" style={{ color: 'var(--text-muted)' }}>—</span>;
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      toast.success('Copied SHA-256 manifest digest');
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Clipboard unavailable');
    }
  };

  return (
    <button
      type="button"
      className={`sha-chip ${copied ? 'copied' : ''}`}
      onClick={handleCopy}
      title={`Copy full SHA-256: ${hash}`}
    >
      <span className="sha-chip-prefix">sha256:</span>
      <span>{hash.slice(0, length)}</span>
      {copied ? <Check size={11} strokeWidth={2} /> : <Copy size={11} strokeWidth={1.6} />}
    </button>
  );
};

export const SectionHeader: React.FC<{
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}> = ({ title, subtitle, actions }) => (
  <div className="page-header">
    <div>
      <h1 className="page-title">{title}</h1>
      {subtitle && <p className="page-subtitle">{subtitle}</p>}
    </div>
    {actions && <div className="header-actions">{actions}</div>}
  </div>
);

export const VaultMark: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M8 1.5 13.5 4.2v4.3c0 3.2-2.2 5.2-5.5 6-3.3-.8-5.5-2.8-5.5-6V4.2L8 1.5Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path
      d="M8 5.2v5.6M5.7 7.5 8 5.2l2.3 2.3"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
