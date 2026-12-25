export type BillingPlanId = 'starter' | 'pro' | 'enterprise';
export type BillingCycleMonths = 1 | 3 | 6 | 12;

export interface BillingPlanSpec {
  id: BillingPlanId;
  name: string;
  tagline: string;
  monthlyPriceUsd: number;
  includedUsers: number;
  recommended?: boolean;
  ctaLabel: string;
  features: string[];
  badge?: string;
}

export interface BillingCycleSpec {
  months: BillingCycleMonths;
  label: string;
  shortLabel: string;
  discountPct: number;
  badge?: string;
}

export interface PromoCodeSpec {
  code: string;
  label: string;
  description: string;
  discountPct: number;
  minCycleMonths?: BillingCycleMonths;
  allowedPlans?: BillingPlanId[];
}

export interface PricingQuote {
  planId: BillingPlanId;
  planName: string;
  cycleMonths: BillingCycleMonths;
  baseMonthlyUsd: number;
  subtotalUsd: number;
  cycleDiscountPct: number;
  cycleDiscountUsd: number;
  promoCode: string | null;
  promoDiscountPct: number;
  promoDiscountUsd: number;
  effectiveDiscountPct: number;
  totalUsd: number;
  effectiveMonthlyUsd: number;
  totalSavingsUsd: number;
  currency: 'USD';
  promoMessage?: string;
}

export interface ReferralSummary {
  referralCode: string;
  referralUrl: string;
  referrerCreditUsd: number;
  friendDiscountPct: number;
  totalClicks: number;
  totalSignups: number;
  convertedCount: number;
  creditBalanceUsd: number;
  pendingCreditUsd: number;
  redeemedCode: string | null;
}

export const BILLING_PLANS: readonly BillingPlanSpec[] = [
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'Essential BYO-S3 backups for small teams getting protected fast.',
    monthlyPriceUsd: 29,
    includedUsers: 50,
    ctaLabel: 'Start Starter',
    features: [
      'Free forever for up to 10 Jira users',
      'Automated daily backups to your S3 / R2 / Azure',
      'Open JSONL.gz format (zero vendor lock-in)',
      '1-click single-issue dry-run diff & restore',
      'SHA-256 attachment deduplication',
      'Email failure alerts',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'Full protection, drift analysis & compliance reports for growing orgs.',
    monthlyPriceUsd: 79,
    includedUsers: 150,
    recommended: true,
    badge: 'Most Popular',
    ctaLabel: 'Start Pro',
    features: [
      'Everything in Starter',
      '4× daily schedules & custom cron windows',
      '12-category deep config backup (workflows, permissions, screens)',
      'Time-Machine Compare & Config Drift Analyzer',
      'Mass-deletion Anomaly Guard + Slack / Teams / Webhook alerts',
      '1-click SOC 2 PDF, CSV audit log & SIEM JSON export',
      'Portable offline air-gapped recovery bundles',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Maximum immutability, governance & SLA for regulated organizations.',
    monthlyPriceUsd: 199,
    includedUsers: 500,
    badge: 'Ransomware-Ready',
    ctaLabel: 'Contact / Start Enterprise',
    features: [
      'Everything in Pro',
      'S3 Object Lock (WORM) & BYOK AWS KMS verification',
      'Organization RBAC roles & instant session revocation',
      'Custom RPO/RTO SLA monitoring & quarterly drill tracking',
      'Dedicated onboarding & migration assistance',
      'Priority support response SLA',
    ],
  },
] as const;

export const BILLING_CYCLES: readonly BillingCycleSpec[] = [
  { months: 1, label: 'Monthly', shortLabel: '1 mo', discountPct: 0 },
  { months: 3, label: '3 Months', shortLabel: '3 mo', discountPct: 10, badge: 'Save 10%' },
  { months: 6, label: '6 Months', shortLabel: '6 mo', discountPct: 18, badge: 'Save 18%' },
  { months: 12, label: '12 Months', shortLabel: '12 mo', discountPct: 25, badge: 'Best Value · 25% Off' },
] as const;

export const CRAFTED_PROMO_CODES: Record<string, PromoCodeSpec> = {
  LAUNCH20: {
    code: 'LAUNCH20',
    label: 'Launch Special',
    description: '20% off your first billing cycle on any plan.',
    discountPct: 20,
  },
  SAVE15: {
    code: 'SAVE15',
    label: 'Smart Saver',
    description: '15% off any billing cycle.',
    discountPct: 15,
  },
  ANNUAL30: {
    code: 'ANNUAL30',
    label: 'Annual Founder Deal',
    description: '30% total savings when committing to a 12-month plan.',
    discountPct: 30,
    minCycleMonths: 12,
  },
  MIGRATE25: {
    code: 'MIGRATE25',
    label: 'Competitor Switch Offer',
    description: '25% off when switching from Rewind, Revyz, GitProtect, or HYCU.',
    discountPct: 25,
    allowedPlans: ['pro', 'enterprise'],
  },
  REF15: {
    code: 'REF15',
    label: 'Referral Welcome',
    description: '15% off for teams invited through a VaultS3 referral link.',
    discountPct: 15,
  },
};

export const REFERRAL_REWARD_CREDIT_USD = 25;
export const REFERRAL_FRIEND_DISCOUNT_PCT = 15;
const MAX_EFFECTIVE_DISCOUNT_PCT = 45;

export function getBillingPlan(planId: BillingPlanId): BillingPlanSpec {
  return BILLING_PLANS.find((p) => p.id === planId) ?? BILLING_PLANS[1]!;
}

export function getBillingCycle(cycleMonths: BillingCycleMonths): BillingCycleSpec {
  return BILLING_CYCLES.find((c) => c.months === cycleMonths) ?? BILLING_CYCLES[0]!;
}

function roundUsd(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * Generates a deterministic, URL-safe, human-friendly referral code for a tenant.
 * Format: VS3-XXXX-YYYY (never exposes raw secrets or emails).
 */
export function deriveReferralCode(seed: string): string {
  // Simple FNV-1a style 64-bit-ish mixer so this module works identically in Node AND browser.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (n: number, count: number): string => {
    let val = n >>> 0;
    let out = '';
    for (let i = 0; i < count; i += 1) {
      out += alphabet[val % alphabet.length];
      val = Math.floor(val / alphabet.length) ^ ((i + 1) * 7);
    }
    return out;
  };
  return `VS3-${pick(h1, 4)}-${pick(h2, 4)}`;
}

export function buildReferralUrl(code: string, origin = 'https://vaults3.app'): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  return `${safeOrigin}/?ref=${encodeURIComponent(code)}`;
}

export function isValidReferralCodeFormat(code: string): boolean {
  return /^VS3-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.trim().toUpperCase());
}

/**
 * Computes a transparent, capped pricing quote for any plan + cycle + promo/referral code.
 * Server calls this authoritatively so clients can never tamper with totals.
 */
export function calculatePricingQuote(params: {
  planId: BillingPlanId;
  cycleMonths: BillingCycleMonths;
  promoCode?: string | null;
}): PricingQuote {
  const plan = getBillingPlan(params.planId);
  const cycle = getBillingCycle(params.cycleMonths);
  const subtotalUsd = roundUsd(plan.monthlyPriceUsd * cycle.months);
  const cycleDiscountUsd = roundUsd(subtotalUsd * (cycle.discountPct / 100));
  const afterCycleUsd = roundUsd(subtotalUsd - cycleDiscountUsd);

  let appliedPromoCode: string | null = null;
  let promoDiscountPct = 0;
  let promoDiscountUsd = 0;
  let promoMessage: string | undefined;

  const rawCode = params.promoCode?.trim().toUpperCase();
  if (rawCode) {
    if (isValidReferralCodeFormat(rawCode)) {
      appliedPromoCode = rawCode;
      promoDiscountPct = REFERRAL_FRIEND_DISCOUNT_PCT;
      promoMessage = `Referral code applied (${REFERRAL_FRIEND_DISCOUNT_PCT}% off)!`;
    } else {
      const spec = CRAFTED_PROMO_CODES[rawCode];
      if (!spec) {
        promoMessage = `Promo code "${rawCode}" was not recognized.`;
      } else if (spec.minCycleMonths && cycle.months < spec.minCycleMonths) {
        promoMessage = `"${spec.code}" requires a ${spec.minCycleMonths}-month billing cycle.`;
      } else if (spec.allowedPlans && !spec.allowedPlans.includes(plan.id)) {
        promoMessage = `"${spec.code}" applies to ${spec.allowedPlans.join(' / ')} plans.`;
      } else {
        appliedPromoCode = spec.code;
        promoDiscountPct = spec.discountPct;
        promoMessage = `${spec.label} applied (${spec.discountPct}% off).`;
      }
    }
  }

  if (appliedPromoCode && promoDiscountPct > 0) {
    // Apply promo on top of cycle-discounted subtotal, capped safely at MAX_EFFECTIVE_DISCOUNT_PCT
    const tentativePromo = roundUsd(afterCycleUsd * (promoDiscountPct / 100));
    const maxTotalDiscount = roundUsd(subtotalUsd * (MAX_EFFECTIVE_DISCOUNT_PCT / 100));
    promoDiscountUsd = Math.max(0, Math.min(tentativePromo, roundUsd(maxTotalDiscount - cycleDiscountUsd)));
  }

  const totalSavingsUsd = roundUsd(cycleDiscountUsd + promoDiscountUsd);
  const totalUsd = roundUsd(Math.max(0, subtotalUsd - totalSavingsUsd));
  const effectiveMonthlyUsd = roundUsd(totalUsd / cycle.months);
  const effectiveDiscountPct = subtotalUsd > 0 ? Math.round((totalSavingsUsd / subtotalUsd) * 100) : 0;

  return {
    planId: plan.id,
    planName: plan.name,
    cycleMonths: cycle.months,
    baseMonthlyUsd: plan.monthlyPriceUsd,
    subtotalUsd,
    cycleDiscountPct: cycle.discountPct,
    cycleDiscountUsd,
    promoCode: appliedPromoCode,
    promoDiscountPct,
    promoDiscountUsd,
    effectiveDiscountPct,
    totalUsd,
    effectiveMonthlyUsd,
    totalSavingsUsd,
    currency: 'USD',
    ...(promoMessage ? { promoMessage } : {}),
  };
}
