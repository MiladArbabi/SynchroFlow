// PLAN-ACCESS-01 B1 — one resolver turns the stored subscription into effective access (owner-ratified 2026-12-26).
import fs from 'fs';
import path from 'path';
import * as policy from '@lasyncro/commercial-policy';

const { CAPABILITY_REQUIREMENTS, PLAN_LIMITS, PLAN_PRICING_CENTS, PLAN_PROCESSED_ORDER_OVERAGE_CENTS, evaluateAccess, standardContextForTier } = policy;
const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
const END = new Date('2027-01-10T09:30:00.000Z');
const at = (ms: number) => new Date(END.getTime() + ms);
const standing = (row: Record<string, unknown> | null, now: Date) => (policy as any).resolveAccountStanding(row && {
  tier: 'growth', status: 'active', billingProvider: 'shopify', trialEndsAt: null, currentPeriodEnd: null, ...row,
}, now);

describe('PLAN-ACCESS-01 — plan values', () => {
  it('Basic includes 50 processed orders and has no price for more', () => {
    expect(PLAN_LIMITS.starter.shippedOrderCap).toBe(50);
    expect(PLAN_PROCESSED_ORDER_OVERAGE_CENTS.starter).toBeNull();
    expect(PLAN_PRICING_CENTS.starter).toBe(0);
    expect(PLAN_LIMITS.starter.seatLimit).toBe(0);
  });

  it('paid prices, allowances, seats and rates are unchanged', () => {
    const paid = (['core', 'growth', 'scale'] as const).map((tier) => [
      PLAN_PRICING_CENTS[tier], PLAN_LIMITS[tier].shippedOrderCap, PLAN_LIMITS[tier].seatLimit, PLAN_LIMITS[tier].historyDays, PLAN_PROCESSED_ORDER_OVERAGE_CENTS[tier]]);
    expect(paid).toEqual([[9900, 2000, 3, 90, 8], [24900, 7500, 10, 365, 6], [59900, 20000, 25, 730, 4]]);
  });

  // B2: Basic releases orders, and the limit is enforced where both release paths meet.
  it('Basic can release orders, and only releaseBatch decides how many', () => {
    expect(evaluateAccess(CAPABILITY_REQUIREMENTS['warehouse.operations'], standardContextForTier('starter')).allowed).toBe(true);
    const release = read('apps/backend/src/services/wms/pickBatch.service.ts');
    expect(release).toMatch(/lockLocationHierarchy\(trx, shopId\)[\s\S]*readOrderAdmission\(trx, shopId\)[\s\S]*recordOrderAdmissions\([\s\S]*reserveBatchInventory\(trx, \{/);
    for (const later of ['packScan', 'pickScan']) {
      expect(read(`apps/backend/src/services/wms/${later}.service.ts`)).not.toMatch(/orderAdmission|admitted_/);
    }
    expect(read('apps/backend/src/services/billing/packOrderMetering.service.ts')).not.toMatch(/SHIPPED_ORDER_CAP_REACHED/);
  });
});

describe('PLAN-ACCESS-01 — account standing', () => {
  it.each([
    ['trial', { status: 'trialing', trialEndsAt: END }],
    ['cancelled plan', { status: 'canceled', currentPeriodEnd: END }],
    ['cancelled Stripe plan', { status: 'canceled', billingProvider: 'stripe', currentPeriodEnd: END }],
    ['Shopify payment problem', { status: 'past_due', currentPeriodEnd: END }],
  ])('%s: access ends exactly at the stated time', (_name, row) => {
    expect(standing(row, at(-1))).toMatchObject({ planTier: 'growth', effectiveTier: 'growth', accessEndsAt: END });
    for (const ms of [0, 1]) expect(standing(row, at(ms))).toMatchObject({ planTier: 'growth', effectiveTier: 'starter', state: 'ended', accessEndsAt: END });
  });

  it.each([
    ['an active plan whose renewal is not confirmed yet', { status: 'active', currentPeriodEnd: END }, 'active'],
    ['an active plan with an old trial date', { status: 'active', trialEndsAt: END }, 'active'],
    ['a Stripe payment problem', { status: 'past_due', billingProvider: 'stripe', currentPeriodEnd: END }, 'payment_problem'],
    ['a payment problem without a confirmed end', { status: 'past_due' }, 'payment_problem'],
    ['a trial without an end date', { status: 'trialing' }, 'trial'],
    ['a cancelled plan without a confirmed end', { status: 'canceled' }, 'ending'],
  ])('%s keeps the paid plan', (_name, row, state) => {
    expect(standing(row, at(86_400_000))).toMatchObject({ effectiveTier: 'growth', state });
  });

  it('tells a merchant-facing surface why access will end', () => {
    expect(standing({ status: 'trialing', trialEndsAt: END }, at(-1)).state).toBe('trial');
    expect(standing({ status: 'canceled', currentPeriodEnd: END }, at(-1)).state).toBe('ending');
    expect(standing({ status: 'past_due', currentPeriodEnd: END }, at(-1)).state).toBe('payment_problem');
  });

  it.each(['trialing', 'active', 'past_due', 'canceled', 'unpaid'])('Basic stays Basic whatever its stored status (%s)', (status) => {
    expect(standing({ tier: 'starter', status, trialEndsAt: END, currentPeriodEnd: END }, at(1)))
      .toMatchObject({ planTier: 'starter', effectiveTier: 'starter', state: 'basic', accessEndsAt: null });
  });

  it('no subscription, or an unknown plan, is Basic', () => {
    expect(standing(null, END)).toMatchObject({ effectiveTier: 'starter', state: 'basic' });
    expect(standing({ tier: 'enterprise' }, END)).toMatchObject({ effectiveTier: 'starter', state: 'basic' });
  });

  it('accepts the date strings a driver can return', () => {
    expect(standing({ status: 'trialing', trialEndsAt: END.toISOString() }, at(0)).effectiveTier).toBe('starter');
  });
});

describe('PLAN-ACCESS-01 — every access decision uses the shared reader', () => {
  it.each([
    'packages/backend-core/src/services/effective-access.service.ts',
    'packages/backend-core/src/services/shop-resolution.service.ts',
    'apps/backend/src/services/billing/seat-capacity.service.ts',
  ])('%s', (file) => {
    const source = read(file);
    expect(source).toMatch(/readAccountStanding\(/);
    expect(source).not.toMatch(/trx\('shop_subscriptions'\)/);
  });
});
