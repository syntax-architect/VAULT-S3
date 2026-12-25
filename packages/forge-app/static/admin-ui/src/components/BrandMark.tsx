import React from 'react';

export interface BrandMarkProps {
  size?: number;
  className?: string;
  showWordmark?: boolean;
  subtitle?: string;
}

/**
 * Geometric VaultS3 archival-vault shield enclosing 3 interlocking S3 strata
 * layers and a single Archival Emerald verification notch. Matches favicon.svg
 * pixel-for-pixel and adapts automatically via currentColor and --accent.
 */
export const BrandIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 24,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <rect
      x="1"
      y="1"
      width="30"
      height="30"
      rx="7"
      fill="var(--bg-surface, #111318)"
      stroke="var(--border-strong, rgba(244, 244, 245, 0.14))"
      strokeWidth="1"
    />
    <path
      d="M16 5.5L25 8.8V16.2C25 21.3 21.1 25.1 16 26.8C10.9 25.1 7 21.3 7 16.2V8.8L16 5.5Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path d="M11.1 12H20.9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M11.5 15.9H17.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M13 19.8H19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <rect x="18.6" y="14.9" width="2.6" height="2" rx="0.6" fill="var(--accent, #10B981)" />
  </svg>
);

/**
 * Complete VaultS3 brand lockup: crisp BrandIcon paired with tight-tracked
 * Inter 600 wordmark and optional subtle subtitle.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 24,
  className,
  showWordmark = false,
  subtitle,
}) => {
  const fontSize = Math.max(14, Math.round(size * 0.625));

  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: Math.max(8, Math.round(size * 0.36)),
        color: 'var(--text-primary, #F4F4F5)',
        lineHeight: 1,
        userSelect: 'none',
      }}
    >
      <BrandIcon size={size} />
      {showWordmark && (
        <span
          style={{
            display: 'inline-flex',
            flexDirection: 'column',
            gap: subtitle ? 3 : 0,
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontFamily: "var(--font-sans, 'Inter', -apple-system, BlinkMacSystemFont, sans-serif)",
              fontSize,
              fontWeight: 600,
              letterSpacing: '-0.03em',
              color: 'var(--text-primary, #F4F4F5)',
              lineHeight: 1,
            }}
          >
            VaultS3
          </span>
          {subtitle && (
            <span
              style={{
                fontFamily: "var(--font-mono, 'JetBrains Mono', ui-monospace, monospace)",
                fontSize: 10.5,
                fontWeight: 400,
                letterSpacing: '0em',
                color: 'var(--text-muted, #71717A)',
                lineHeight: 1,
                whiteSpace: 'nowrap',
              }}
            >
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
};
