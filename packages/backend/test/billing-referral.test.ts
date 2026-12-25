import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import {
  BILLING_CYCLES,
  BILLING_PLANS,
  calculatePricingQuote,
  deriveReferralCode,
  isValidReferralCodeFormat
} from '@vaults3/shared';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FitVerifier } from '../src/auth/fit-verifier.js';
import { InMemoryRepository } from '../src/db/repository.js';

const TEST_SECRET = new TextEncoder().encode('billing-referral-test-secret-32bytes!!!!');
const TEST_APP_ID = 'ari:cloud:ecosystem::app/billing-vaults3';
const MASTER_KEY = crypto.randomBytes(32).toString('hex');

async function signFit(cloudId: string): Promise<string> {
  return new SignJWT({
    app: { id: TEST_APP_ID },
    context: { cloudId, siteUrl: 'https://acme.atlassian.net', accountId: `acc-${cloudId}` }
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setAudience(TEST_APP_ID)
    .setExpirationTime('15m')
    .sign(TEST_SECRET);
}

describe('Billing Plans, Crafted Discounts & Referral Program', () => {
  it('exposes 3 plans and 4 billing cycles (1, 3, 6, 12 months) with progressive discounts', () => {
    expect(BILLING_PLANS).toHaveLength(3);
    expect(BILLING_PLANS.map((p) => p.id)).toEqual(['starter', 'pro', 'enterprise']);
    expect(BILLING_CYCLES.map((c) => c.months)).toEqual([1, 3, 6, 12]);
    expect(BILLING_CYCLES.map((c) => c.discountPct)).toEqual([0, 10, 18, 25]);
  });

  it('computes server-authoritative quotes with crafted promos, eligibility guards & safety cap', () => {
    const monthly = calculatePricingQuote({ planId: 'pro', cycleMonths: 1 });
    expect(monthly.totalUsd).toBe(79);
    expect(monthly.totalSavingsUsd).toBe(0);

    const annual = calculatePricingQuote({ planId: 'pro', cycleMonths: 12 });
    expect(annual.cycleDiscountPct).toBe(25);
    expect(annual.totalUsd).toBe(711);

    // ANNUAL30 rejected on monthly cycle
    const invalidAnnual = calculatePricingQuote({
      planId: 'pro',
      cycleMonths: 1,
      promoCode: 'ANNUAL30'
    });
    expect(invalidAnnual.promoCode).toBeNull();
    expect(invalidAnnual.promoMessage).toMatch(/12-month/i);

    // MIGRATE25 rejected on Starter
    const invalidMigrate = calculatePricingQuote({
      planId: 'starter',
      cycleMonths: 3,
      promoCode: 'MIGRATE25'
    });
    expect(invalidMigrate.promoCode).toBeNull();
    expect(invalidMigrate.promoMessage).toMatch(/pro/i);

    // Annual + ANNUAL30 capped safely at 45% max effective discount
    const stacked = calculatePricingQuote({
      planId: 'enterprise',
      cycleMonths: 12,
      promoCode: 'ANNUAL30'
    });
    expect(stacked.effectiveDiscountPct).toBeLessThanOrEqual(45);
    expect(stacked.totalUsd).toBeGreaterThan(0);

    // Referral code gives 15% off
    const refQuote = calculatePricingQuote({
      planId: 'pro',
      cycleMonths: 6,
      promoCode: 'VS3-ABCD-EF23'
    });
    expect(refQuote.promoCode).toBe('VS3-ABCD-EF23');
    expect(refQuote.promoDiscountPct).toBe(15);
  });

  it('serves catalog, quote, referral link, blocks self-referral & duplicate redemption', async () => {
    const repo = new InMemoryRepository();
    const app = await buildServer({
      config: loadConfig({
        NODE_ENV: 'test',
        MASTER_ENCRYPTION_KEY: MASTER_KEY,
        FORGE_APP_ID: TEST_APP_ID,
        VAULTS3_AWS_ACCOUNT_ID: '123456789012',
        LOG_LEVEL: 'silent'
      }),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: TEST_SECRET, expectedAppId: TEST_APP_ID })
    });

    const tokenA = await signFit('bill-tenant-a');
    const tokenB = await signFit('bill-tenant-b');
    const headersA = { authorization: `Bearer ${tokenA}` };
    const headersB = { authorization: `Bearer ${tokenB}` };

    const catalogRes = await app.inject({ method: 'GET', url: '/api/v1/billing/catalog', headers: headersA });
    expect(catalogRes.statusCode).toBe(200);
    expect((catalogRes.json() as { plans: unknown[] }).plans).toHaveLength(3);

    const quoteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/quote',
      headers: headersA,
      payload: { planId: 'pro', cycleMonths: 12, promoCode: 'LAUNCH20' }
    });
    expect(quoteRes.statusCode).toBe(200);
    expect((quoteRes.json() as { quote: { promoCode: string; totalUsd: number } }).quote.promoCode).toBe('LAUNCH20');

    const refA = (await app.inject({ method: 'GET', url: '/api/v1/billing/referral', headers: headersA })).json() as {
      referralCode: string;
      referralUrl: string;
    };
    expect(isValidReferralCodeFormat(refA.referralCode)).toBe(true);
    expect(refA.referralUrl).toContain(`ref=${encodeURIComponent(refA.referralCode)}`);
    expect(refA.referralCode).toBe(deriveReferralCode((await repo.getTenantByCloudId('bill-tenant-a'))!.id));

    // Self-referral blocked
    const selfRedeem = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/referral/redeem',
      headers: headersA,
      payload: { code: refA.referralCode }
    });
    expect(selfRedeem.statusCode).toBe(400);

    // Tenant B redeems Tenant A's code once -> 200, second attempt -> 409
    const redeem1 = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/referral/redeem',
      headers: headersB,
      payload: { code: refA.referralCode }
    });
    expect(redeem1.statusCode).toBe(200);

    const redeem2 = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/referral/redeem',
      headers: headersB,
      payload: { code: refA.referralCode }
    });
    expect(redeem2.statusCode).toBe(409);

    await app.close();
  });
});
