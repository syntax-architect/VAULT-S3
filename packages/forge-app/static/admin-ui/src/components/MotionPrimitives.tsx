import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';

export const VAULT_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const FadeRise: React.FC<{
  children: React.ReactNode;
  delay?: number;
  className?: string;
  style?: React.CSSProperties;
  y?: number;
}> = ({ children, delay = 0, className, style, y = 10 }) => (
  <motion.div
    className={className}
    style={style}
    initial={{ opacity: 0, y }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.34, delay, ease: VAULT_EASE }}
  >
    {children}
  </motion.div>
);

export const StaggerGroup: React.FC<{
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ children, className, style }) => (
  <motion.div
    className={className}
    style={style}
    initial="hidden"
    animate="visible"
    variants={{
      hidden: {},
      visible: { transition: { staggerChildren: 0.04 } },
    }}
  >
    {children}
  </motion.div>
);

export const StaggerItem: React.FC<{
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ children, className, style }) => (
  <motion.div
    className={className}
    style={style}
    variants={{
      hidden: { opacity: 0, y: 8 },
      visible: { opacity: 1, y: 0, transition: { duration: 0.3, ease: VAULT_EASE } },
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
    return (
      <span className="mono" style={{ color: 'var(--text-muted)' }}>
        —
      </span>
    );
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
