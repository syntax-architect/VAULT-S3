import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Gift,
  Mail,
  Share2,
  Sparkles,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client';
import type {
  BillingCatalogDto,
  BillingCycleMonths,
  BillingPlanId,
  PricingQuoteDto,
  ReferralSummaryDto,
} from '../types';
import { FadeRise, SectionHeader, StaggerGroup, StaggerItem } from './MotionPrimitives';

const STORAGE_REF_KEY = 'vaults3_pending_ref';

function formatUsd(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: n % 1 === 0 ? 0 : 2,
  }).format(n);
}

function computeLocalQuote(
  catalog: BillingCatalogDto,
  planId: BillingPlanId,
  cycleMonths: BillingCycleMonths,
  promoInput: string
): PricingQuoteDto {
  const plan = catalog.plans.find((p) => p.id === planId) ?? catalog.plans[1]!;
  const cycle = catalog.cycles.find((c) => c.months === cycleMonths) ?? catalog.cycles[0]!;
  const subtotalUsd = Math.round(plan.monthlyPriceUsd * cycle.months * 100) / 100;
  const cycleDiscountUsd = Math.round(subtotalUsd * (cycle.discountPct / 100) * 100) / 100;
  const afterCycleUsd = subtotalUsd - cycleDiscountUsd;

  let promoCode: string | null = null;
  let promoDiscountPct = 0;
  let promoDiscountUsd = 0;
  let promoMessage: string | undefined;

  const cleaned = promoInput.trim().toUpperCase();
  if (cleaned) {
    if (/^VS3-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(cleaned)) {
      promoCode = cleaned;
      promoDiscountPct = catalog.referralTerms.friendDiscountPct;
      promoMessage = `Referral code applied (${promoDiscountPct}% off)!`;
    } else {
      const found = catalog.promos.find((p) => p.code === cleaned);
      if (!found) {
        promoMessage = `Promo code "${cleaned}" was not recognized.`;
      } else if (found.minCycleMonths && cycleMonths < found.minCycleMonths) {
        promoMessage = `"${found.code}" requires a ${found.minCycleMonths}-month cycle.`;
      } else if (found.allowedPlans && !found.allowedPlans.includes(planId)) {
        promoMessage = `"${found.code}" applies to ${found.allowedPlans.join(' / ')} plans.`;
      } else {
        promoCode = found.code;
        promoDiscountPct = found.discountPct;
        promoMessage = `${found.label} applied (${found.discountPct}% off).`;
      }
    }
  }

  if (promoCode && promoDiscountPct > 0) {
    const tentative = Math.round(afterCycleUsd * (promoDiscountPct / 100) * 100) / 100;
    const capTotal = Math.round(subtotalUsd * 0.45 * 100) / 100;
    promoDiscountUsd = Math.max(0, Math.min(tentative, Math.round((capTotal - cycleDiscountUsd) * 100) / 100));
  }

  const totalSavingsUsd = Math.round((cycleDiscountUsd + promoDiscountUsd) * 100) / 100;
  const totalUsd = Math.max(0, Math.round((subtotalUsd - totalSavingsUsd) * 100) / 100);
  const effectiveMonthlyUsd = Math.round((totalUsd / cycleMonths) * 100) / 100;
  const effectiveDiscountPct = subtotalUsd > 0 ? Math.round((totalSavingsUsd / subtotalUsd) * 100) : 0;

  return {
    planId: plan.id,
    planName: plan.name,
    cycleMonths,
    baseMonthlyUsd: plan.monthlyPriceUsd,
    subtotalUsd,
    cycleDiscountPct: cycle.discountPct,
    cycleDiscountUsd,
    promoCode,
    promoDiscountPct,
    promoDiscountUsd,
    effectiveDiscountPct,
    totalUsd,
    effectiveMonthlyUsd,
    totalSavingsUsd,
    currency: 'USD',
    promoMessage,
  };
}

export const PricingPlans: React.FC = () => {
  const [catalog, setCatalog] = useState<BillingCatalogDto | null>(null);
  const [referral, setReferral] = useState<ReferralSummaryDto | null>(null);
  const [cycleMonths, setCycleMonths] = useState<BillingCycleMonths>(12);
  const [promoDraft, setPromoDraft] = useState('');
  const [appliedPromo, setAppliedPromo] = useState('');
  const [redeemDraft, setRedeemDraft] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<PricingQuoteDto | null>(null);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let pendingRef = '';
    try {
      pendingRef = window.localStorage.getItem(STORAGE_REF_KEY) ?? '';
    } catch {
      pendingRef = '';
    }
    if (pendingRef) {
      setPromoDraft(pendingRef);
      setAppliedPromo(pendingRef);
      setRedeemDraft(pendingRef);
    }

    let cancelled = false;
    Promise.all([api.getBillingCatalog(), api.getReferralSummary()])
      .then(([cat, ref]) => {
        if (!cancelled) {
          setCatalog(cat);
          setReferral(ref);
          if (ref.redeemedCode && !pendingRef) {
            setPromoDraft(ref.redeemedCode);
            setAppliedPromo(ref.redeemedCode);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : 'Failed to load pricing');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const planQuotes = useMemo(() => {
    if (!catalog) return new Map<BillingPlanId, PricingQuoteDto>();
    const map = new Map<BillingPlanId, PricingQuoteDto>();
    for (const plan of catalog.plans) {
      map.set(plan.id, computeLocalQuote(catalog, plan.id, cycleMonths, appliedPromo));
    }
    return map;
  }, [catalog, cycleMonths, appliedPromo]);

  const handleApplyPromo = async (codeRaw?: string) => {
    const next = (codeRaw ?? promoDraft).trim().toUpperCase();
    setPromoDraft(next);
    setAppliedPromo(next);
    if (!next) return;
    try {
      const q = await api.getPricingQuote('pro', cycleMonths, next);
      if (q.promoCode) {
        toast.success(q.promoMessage ?? `Code ${q.promoCode} applied!`);
      } else if (q.promoMessage) {
        toast.error(q.promoMessage);
      }
    } catch {
      // local quote still gives instant feedback
    }
  };

  const handleSelectPlan = async (planId: BillingPlanId) => {
    try {
      const quote = await api.getPricingQuote(planId, cycleMonths, appliedPromo || undefined);
      setSelectedQuote(quote);
      toast.success(
        `${quote.planName} (${quote.cycleMonths} mo) selected — ${formatUsd(quote.totalUsd)} total (saved ${formatUsd(quote.totalSavingsUsd)})`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not calculate quote');
    }
  };

  const handleCopy = async (text: string, kind: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      toast.success(kind === 'code' ? 'Referral code copied!' : 'Referral link copied!');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error('Copy failed — please select and copy manually.');
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = redeemDraft.trim().toUpperCase();
    if (!cleaned) return;
    setRedeeming(true);
    try {
      const res = await api.redeemReferralCode(cleaned);
      setPromoDraft(res.code);
      setAppliedPromo(res.code);
      setReferral((prev) => (prev ? { ...prev, redeemedCode: res.code } : prev));
      try {
        window.localStorage.removeItem(STORAGE_REF_KEY);
      } catch {
        // ignore
      }
      toast.success(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Invalid referral code');
    } finally {
      setRedeeming(false);
    }
  };

  const sampleProQuote = planQuotes.get('pro');

  if (loading || !catalog) {
    return (
      <div className="stack">
        <SectionHeader
          title="Pricing & Plans"
          subtitle="Simple, predictable plans with generous multi-month discounts and referral rewards."
        />
        <div className="card card-pad empty-state">Loading plans &amp; offers…</div>
      </div>
    );
  }

  return (
    <div className="stack">
      <SectionHeader
        title="Pricing & Plans"
        subtitle="Simple, transparent pricing — keep 100% ownership of your Jira backups in your own S3, R2, or Azure bucket."
      />

      {/* Friendly Billing Cycle Switcher (1 / 3 / 6 / 12 months) */}
      <FadeRise className="card card-pad">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14.5, color: 'var(--text-primary)' }}>
              Choose your billing cycle
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Longer commitments unlock automatic crafted discounts — cancel anytime, zero lock-in.
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Billing cycle"
            style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
          >
            {catalog.cycles.map((c) => {
              const active = cycleMonths === c.months;
              return (
                <button
                  key={c.months}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setCycleMonths(c.months)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <span>{c.label}</span>
                  {c.discountPct > 0 && (
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: active ? 'rgba(255,255,255,0.22)' : 'var(--bg-raised)',
                      }}
                    >
                      -{c.discountPct}%
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Promo / Crafted Discount Row */}
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Tag size={14} style={{ color: 'var(--accent)' }} />
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Crafted offers:</span>
            {catalog.promos
              .filter((p) => p.code !== 'REF15')
              .map((promo) => (
                <button
                  key={promo.code}
                  type="button"
                  className={`chip-btn mono ${appliedPromo === promo.code ? 'active' : ''}`}
                  onClick={() => handleApplyPromo(promo.code)}
                  title={promo.description}
                >
                  {promo.code} (-{promo.discountPct}%)
                </button>
              ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="text"
              className="input mono"
              style={{ width: 170, height: 32, textTransform: 'uppercase' }}
              placeholder="Promo or referral code"
              value={promoDraft}
              onChange={(e) => setPromoDraft(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => handleApplyPromo()}
            >
              Apply
            </button>
            {appliedPromo && (
              <button
                type="button"
                className="btn-icon"
                style={{ width: 30, height: 30 }}
                aria-label="Remove promo code"
                onClick={() => {
                  setPromoDraft('');
                  setAppliedPromo('');
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {appliedPromo && sampleProQuote?.promoMessage && (
          <div
            className="mono"
            style={{
              fontSize: 12,
              color: sampleProQuote.promoCode ? 'var(--accent)' : 'var(--warning)',
            }}
          >
            {sampleProQuote.promoMessage}
          </div>
        )}
        </div>
      </FadeRise>

      {/* 3 Clear Plan Cards */}
      <StaggerGroup className="provider-grid">
        {catalog.plans.map((plan) => {
          const q = planQuotes.get(plan.id)!;
          const isPro = Boolean(plan.recommended);
          return (
            <StaggerItem key={plan.id} className="card card-pad">
              <div
                className="stack"
                style={{
                  gap: 14,
                  height: '100%',
                  borderRadius: 10,
                  padding: isPro ? 2 : 0,
                  outline: isPro ? '1px solid var(--accent)' : 'none',
                  outlineOffset: 16,
                  position: 'relative',
                }}
              >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 600, color: 'var(--text-primary)' }}>
                    {plan.name}
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Up to {plan.includedUsers} Jira users included
                  </div>
                </div>
                {plan.badge && (
                  <span className={`badge ${isPro ? 'badge-accent' : 'badge-neutral'}`}>
                    {isPro && <Sparkles size={11} style={{ marginRight: 4 }} />}
                    {plan.badge}
                  </span>
                )}
              </div>

              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {plan.tagline}
              </p>

              <div style={{ padding: '12px 0', borderTop: '1px solid var(--border-subtle)', borderBottom: '1px solid var(--border-subtle)' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <span className="mono" style={{ fontSize: 32, fontWeight: 600, color: 'var(--text-primary)' }}>
                    {formatUsd(q.effectiveMonthlyUsd)}
                  </span>
                  <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>/ month</span>
                  {q.effectiveDiscountPct > 0 && (
                    <span className="mono" style={{ fontSize: 13, color: 'var(--text-muted)', textDecoration: 'line-through' }}>
                      {formatUsd(q.baseMonthlyUsd)}
                    </span>
                  )}
                </div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                  {cycleMonths === 1
                    ? 'Billed monthly'
                    : `${formatUsd(q.totalUsd)} billed every ${cycleMonths} months`}
                  {q.totalSavingsUsd > 0 && (
                    <span style={{ color: 'var(--accent)', marginLeft: 6 }}>
                      · Save {formatUsd(q.totalSavingsUsd)} ({q.effectiveDiscountPct}% off)
                    </span>
                  )}
                </div>
              </div>

              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 9, flex: 1 }}>
                {plan.features.map((feat) => (
                  <li key={feat} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: 'var(--text-secondary)' }}>
                    <Check size={15} strokeWidth={2} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>

              <button
                type="button"
                className={`btn ${isPro ? 'btn-primary' : 'btn-secondary'}`}
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => handleSelectPlan(plan.id)}
              >
                {selectedQuote?.planId === plan.id && selectedQuote.cycleMonths === cycleMonths
                  ? 'Selected ✓'
                  : plan.ctaLabel}
              </button>
              </div>
            </StaggerItem>
          );
        })}
      </StaggerGroup>

      {/* Referral Program — Give 15%, Earn $25 Credit */}
      {referral && (
        <FadeRise className="card card-pad">
          <div className="stack" style={{ gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  background: 'var(--bg-raised)',
                  border: '1px solid var(--border-strong)',
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--accent)',
                  flexShrink: 0,
                }}
              >
                <Gift size={18} strokeWidth={1.7} />
              </div>
              <div>
                <h2 className="card-title" style={{ margin: 0 }}>
                  Refer a team — Give {referral.friendDiscountPct}% off, earn {formatUsd(referral.referrerCreditUsd)} credit
                </h2>
                <p style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  Share your link with another Jira admin. They get {referral.friendDiscountPct}% off instantly and you earn {formatUsd(referral.referrerCreditUsd)} in VaultS3 credit when they subscribe.
                </p>
              </div>
            </div>
            <span className="badge badge-accent">
              <Users size={12} style={{ marginRight: 4 }} />
              {referral.convertedCount} converted · {formatUsd(referral.creditBalanceUsd)} earned
            </span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 12,
            }}
          >
            {/* Code Box */}
            <div className="field">
              <label className="field-label">Your unique referral code</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  readOnly
                  className="input mono"
                  value={referral.referralCode}
                  aria-label="Your referral code"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleCopy(referral.referralCode, 'code')}
                >
                  {copiedKey === 'code' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'code' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {/* Shareable Link Box */}
            <div className="field">
              <label className="field-label">Your shareable referral link</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  readOnly
                  className="input mono"
                  value={referral.referralUrl}
                  aria-label="Your referral link"
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleCopy(referral.referralUrl, 'link')}
                >
                  {copiedKey === 'link' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'link' ? 'Copied' : 'Copy link'}
                </button>
              </div>
            </div>
          </div>

          {/* Share Shortcuts + Live Stats */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a
                className="btn btn-secondary btn-sm"
                href={`mailto:?subject=${encodeURIComponent('Try VaultS3 — zero-custody Jira Cloud backups')}&body=${encodeURIComponent(`Use my referral link to get ${referral.friendDiscountPct}% off VaultS3 (BYO-S3 Jira backups):\n\n${referral.referralUrl}\n\nReferral code: ${referral.referralCode}`)}`}
              >
                <Mail size={14} />
                Share via Email
              </a>
              <a
                className="btn btn-secondary btn-sm"
                target="_blank"
                rel="noopener noreferrer"
                href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(`We switched to VaultS3 for zero-custody BYO-S3 Jira Cloud backups. Get ${referral.friendDiscountPct}% off with my code ${referral.referralCode}: ${referral.referralUrl}`)}`}
              >
                <Share2 size={14} />
                Share on X
              </a>
            </div>

            <div className="mono" style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
              <span>Clicks: <strong style={{ color: 'var(--text-primary)' }}>{referral.totalClicks}</strong></span>
              <span>Signups: <strong style={{ color: 'var(--text-primary)' }}>{referral.totalSignups}</strong></span>
              <span>Credits: <strong style={{ color: 'var(--accent)' }}>{formatUsd(referral.creditBalanceUsd)}</strong></span>
            </div>
          </div>

          {/* Redeem a Friend's Code */}
          <form
            onSubmit={handleRedeem}
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {referral.redeemedCode ? (
                <>
                  Referral code <strong className="mono" style={{ color: 'var(--accent)' }}>{referral.redeemedCode}</strong> redeemed — {referral.friendDiscountPct}% welcome discount active!
                </>
              ) : (
                'Have a friend’s referral code? Redeem it once to unlock 15% off.'
              )}
            </div>
            {!referral.redeemedCode && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="input mono"
                  style={{ width: 170, height: 32, textTransform: 'uppercase' }}
                  placeholder="VS3-XXXX-YYYY"
                  value={redeemDraft}
                  onChange={(e) => setRedeemDraft(e.target.value)}
                />
                <button type="submit" className="btn btn-secondary btn-sm" disabled={redeeming}>
                  {redeeming ? 'Applying…' : 'Redeem'}
                </button>
              </div>
            )}
          </form>
          </div>
        </FadeRise>
      )}
    </div>
  );
};
