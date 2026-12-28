// apps/backend/src/services/wms/orderAdmission.service.ts

/**
 * PLAN-ACCESS-01 B2 — ORDER ADMISSION
 * -----------------------------------
 * An order is admitted when it is released for picking. `orders.admitted_plan`
 * and `orders.admitted_at` record the plan in force and the time. This is the
 * only place that counts Basic's monthly orders, for manual and automatic
 * release alike; picking, packing and shipping never check it.
 *
 * An admission is a place, not usage: the processed-order event at packing
 * (packOrderMetering.service.ts) stays the only usage record.
 */
import type { Knex } from 'knex';
import { standardLimits, type Tier } from '@lasyncro/commercial-policy';
import { readAccountStanding } from '@lasyncro/backend-core/services/account-standing.service.js';

export interface OrderAdmission {
  plan: Tier;
  admittedAt: Date;
  /** Basic's monthly limit; null when the plan has no limit at release. */
  limit: number | null;
  /** Places left before this release; Infinity when there is no limit. */
  remaining: number;
  /** When Basic's count starts again: the next UTC month. */
  resetsAt: Date;
}

/**
 * A release must hold lockLocationHierarchy(trx, shopId): releases of one shop
 * run one at a time, so two releases can never both take the last place.
 * Billing reads it without the lock, to show the places left.
 * The subscription row is read without a lock: this release simply follows the
 * plan in force now, and no lock-order dependency on plan changes is created.
 */
export async function readOrderAdmission(trx: Knex.Transaction, shopId: number): Promise<OrderAdmission> {
  const clock = await trx.raw(`
    SELECT now_at, date_trunc('month', now_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
      (date_trunc('month', now_at AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS resets_at
    FROM (SELECT clock_timestamp() AS now_at) AS clock`);
  const { now_at: admittedAt, month_start: monthStart, resets_at: resetsAt } = clock.rows[0];
  const { effectiveTier: plan } = await readAccountStanding(trx, shopId);
  if (plan !== 'starter') return { plan, admittedAt, limit: null, remaining: Infinity, resetsAt };

  const limit = standardLimits('starter').shippedOrderCap;
  const used = await trx('orders')
    .where({ shop_id: shopId, admitted_plan: 'starter' })
    .where('admitted_at', '>=', monthStart)
    .count<{ count: string }[]>('* as count');
  return { plan, admittedAt, limit, remaining: Math.max(0, limit - Number(used[0].count)), resetsAt };
}

/** Orders that already hold a place (returned to the queue by a Shopify edit) keep it. */
export async function recordOrderAdmissions(
  trx: Knex.Transaction, shopId: number, orderIds: string[], admission: OrderAdmission,
): Promise<void> {
  await trx('orders')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_order_id', orderIds)
    .whereNull('admitted_at')
    .update({ admitted_plan: admission.plan, admitted_at: admission.admittedAt });
}

/**
 * Return the places of orders whose work never began: a cancelled, unstarted
 * batch, or an order cancelled before its first pack scan. The caller holds the
 * `orders` row locks.
 */
export async function returnOrderAdmissions(
  trx: Knex.Transaction, shopId: number, orderIds: string[],
): Promise<void> {
  if (orderIds.length === 0) return;
  await trx('orders')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_order_id', orderIds)
    .whereNotNull('admitted_at')
    .update({ admitted_plan: null, admitted_at: null });
}
