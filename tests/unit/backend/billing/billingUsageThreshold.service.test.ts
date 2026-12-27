import { persistBillingUsageThresholdAlert, selectHighestBillingUsageThresholdCrossed } from '../../../../apps/backend/src/services/billing/billingUsageThreshold.service';
import { activeOverageCutoff } from '../../../../apps/backend/src/services/billing/overageChargeWindow';

describe('D4 charging cutoff at packing and billing read time', () => {
  const saved = process.env.BILLING_OVERAGE_CHARGE_START_AT;
  const now = new Date('2026-12-27T12:00:00.000Z');
  afterEach(() => {
    if (saved === undefined) delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
    else process.env.BILLING_OVERAGE_CHARGE_START_AT = saved;
  });

  it.each([undefined, '', '2026-12-27', '2026-12-27T12:00:00+00:00', '2026-02-30T00:00:00Z',
    '2026-12-27T12:00:00.001Z'])('stays dormant for %s', cutoff => {
    if (cutoff === undefined) delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
    else process.env.BILLING_OVERAGE_CHARGE_START_AT = cutoff;
    expect(activeOverageCutoff(now)).toBeNull();
  });

  it.each(['2026-12-27T12:00:00Z', '2026-12-27T11:59:59.999Z'])('preserves the original cutoff %s', cutoff => {
    process.env.BILLING_OVERAGE_CHARGE_START_AT = cutoff;
    expect(activeOverageCutoff(now)).toBe(cutoff);
  });
});

describe('billing usage threshold selection', () => {
  it.each([
    ['below 60 has no notification relevance', 10, 59, 100, null],
    ['74 -> 75 => 75', 74, 75, 100, 75],
    ['74 -> 89 => 75', 74, 89, 100, 75],
    ['70 -> 90 => 90', 70, 90, 100, 90],
    ['70 -> 99 => 90', 70, 99, 100, 90],
    ['70 -> 100 => 100', 70, 100, 100, 100],
    ['70 -> 105 => 100', 70, 105, 100, 100],
    ['92 -> 100 => 100', 92, 100, 100, 100],
    ['100 -> 105 => none', 100, 105, 100, null],
    ['same-value/idempotent evaluation => none', 75, 75, 100, null],
    ['Starter/no allowance does not emit paid-usage thresholds', 0, 1, 0, null],
  ])('%s', (_name, previousProcessed, projectedProcessed, includedAllowance, expected) => {
    expect(selectHighestBillingUsageThresholdCrossed({
      previousProcessed,
      projectedProcessed,
      includedAllowance,
    })).toBe(expected);
  });
});

describe('D4 R6 — alert wording follows who is charged', () => {
  const alert = async (projectedProcessed: number, charged?: boolean) => {
    const insert: any = { onConflict: () => insert, ignore: () => insert, returning: async () => [{ id: 1 }] };
    const trx = (() => ({ insert: () => insert })) as any;
    return (await persistBillingUsageThresholdAlert(trx, {
      shopId: 1, tier: 'core', usagePeriodId: 1, previousProcessed: 1700, projectedProcessed, charged,
    }))?.body;
  };
  it.each([1800, 2000])('at %i orders a Shopify-billed shop sees the rate', async (used) => {
    expect(await alert(used, true)).toContain('Additional processed orders are charged at $0.08 each.');
  });
  it.each([1800, 2000])('at %i orders any other shop is told that nothing is added', async (used) => {
    expect(await alert(used)).toContain('Additional orders are counted, but not charged.');
    expect(await alert(used)).not.toContain('charged at');
  });
});
