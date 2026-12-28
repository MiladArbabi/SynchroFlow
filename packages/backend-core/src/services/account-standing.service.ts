// PLAN-ACCESS-01 B1 — the one reader of a shop's subscription for access decisions.
// The rule itself lives in @lasyncro/commercial-policy (resolveAccountStanding).

import type { Knex } from 'knex';
import { resolveAccountStanding } from '@lasyncro/commercial-policy';
import type { AccountStanding } from '@lasyncro/commercial-policy';

export interface ShopAccountStanding extends AccountStanding {
  /** False when the shop has no subscription row (treated as Basic). */
  hasSubscription: boolean;
  extraSeats: number;
}

/**
 * Must run in the caller's tenant-scoped transaction. Time comes from the
 * database, so every application machine ends access at the same moment.
 */
export async function readAccountStanding(
  trx: Knex.Transaction,
  shopId: number,
  options: { lock?: boolean | 'share' | 'update' } = {},
): Promise<ShopAccountStanding> {
  // Lock first, read second: the time must be taken after any wait for the lock.
  // 'share' lets readers of the plan run together and makes them wait for a plan change, and the reverse.
  if (options.lock === 'share') await trx('shop_subscriptions').where({ shop_id: shopId }).forShare().first('id');
  else if (options.lock) await trx('shop_subscriptions').where({ shop_id: shopId }).forUpdate().first('id');
  const row = await trx('shop_subscriptions')
    .where({ shop_id: shopId })
    .first(
      'tier', 'status', 'billing_provider', 'trial_ends_at', 'current_period_end', 'extra_seats',
      trx.raw('clock_timestamp() AS read_at'),
    );
  const standing = resolveAccountStanding(row && {
    tier: row.tier,
    status: row.status,
    billingProvider: row.billing_provider,
    trialEndsAt: row.trial_ends_at,
    currentPeriodEnd: row.current_period_end,
  }, row ? new Date(row.read_at) : new Date());
  return { ...standing, hasSubscription: row != null, extraSeats: Math.max(0, Number(row?.extra_seats ?? 0)) };
}
