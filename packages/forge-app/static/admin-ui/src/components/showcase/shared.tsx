import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export const VAULT_EASE = [0.22, 1, 0.36, 1] as const;

export const VaultS3Mark: React.FC<{ size?: number }> = ({ size = 22 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <path
      d="M12 2.25 4.25 6v6.25c0 4.65 3.3 8.85 7.75 9.9 4.45-1.05 7.75-5.25 7.75-9.9V6L12 2.25Z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <path
      d="M8.5 10.25h7M8.5 13.5h7"
      stroke="var(--sc-accent, #10b981)"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <rect
      x="9.5"
      y="6.75"
      width="5"
      height="1.6"
      rx="0.5"
      fill="currentColor"
      opacity="0.7"
    />
  </svg>
);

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
