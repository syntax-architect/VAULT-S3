import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export const VAULT_EASE = [0.22, 1, 0.36, 1] as const;

export const ShaChip: React.FC<{ hash: string; full?: string }> = ({ hash, full }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const value = full ?? hash;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(() => {
        // Clipboard access may be blocked in sandboxed frames
      });
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <button
      type="button"
      className="vs3-sha-chip"
      onClick={handleCopy}
      title={full ? `Copy SHA-256: ${full}` : `Copy ${hash}`}
      aria-label={`Copy SHA-256 hash ${hash}`}
    >
      <span>
        <span className="vs3-sha-prefix">sha256:</span>
        {hash}
      </span>
      {copied ? (
        <Check size={11} strokeWidth={1.75} style={{ color: 'var(--sc-accent)' }} />
      ) : (
        <Copy size={11} strokeWidth={1.5} style={{ color: 'var(--sc-text-muted)' }} />
      )}
    </button>
  );
};
