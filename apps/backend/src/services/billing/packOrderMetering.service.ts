// apps/backend/src/services/billing/packOrderMetering.service.ts

/**
 * SF-PACK-COMMERCIAL-B1 — PER-ORDER COMMERCIAL METERING AT PACK CLOSURE
 * ---------------------------------------------------------------------
 * The single authoritative commercial boundary for warehouse-processed
 * orders. Called ONLY by closeOrderPackIfComplete (packScan.service.ts), in
 * the same transaction, immediately after THIS call performed an order's
 * PACK_CLOSABLE_FROM → `packed` transition. Every Pack closure path — the
 * generic contents scan, the exact LSU free-scan and the legacy LSO invoice
 * scan — reaches it through that one closure, so they cannot diverge.
 *
 * Exactly once per order: the caller's conditional order_warehouse_status
 * transition (under the batch row lock) succeeds at most once per order, and
 * metering runs only on that success. Batch completion, legacy pack-complete
 * and Ship never meter. No historical backfill.
 *
 * Semantics carried over unchanged from the former batch-level metering in
 * httpCompletePack (MON-11 / MON-PPO-03 / MON-REM-01B-2 / MON-ALLOW-04 /
 * GH-1127), with a billable count of exactly one order:
 * - billable = an order_fulfillment_status row exists and is not cancelled;
 * - a commercially cancelled order is never packed or newly metered: the
 *   closure is refused and the whole transaction rolls back;
 * - an order WITHOUT its fulfillment-status row fails closed the same way
 *   (SF-PACK-COMMERCIAL-B1-CORRECTION-001 P2-1): it is never packed unmetered;
 * - getOrRotateOpenUsagePeriod takes the shop-scoped advisory lock, and the
 *   open usage row is pinned FOR UPDATE for the cap decision;
 * - PLAN-ACCESS-01 B2: packing never refuses a started order. Basic's limit is
 *   enforced only at release (orderAdmission.service.ts);
 * - an order started on Basic (orders.admitted_plan = 'starter'), and any order
 *   packed while the shop is on Basic, is recorded once and never charged. An
 *   order started on Basic also uses none of the paid allowance after an upgrade;
 * - Core/Growth/Scale: crossing the included allowance never blocks
 *   execution; each newly over-allowance order writes one immutable
 *   billing/overage domain_event (the 0062 trigger adds its outbox row);
 *   provider identity gaps are deferred to asynchronous delivery; an
 *   unsupported provider fails closed;
 * - the owner usage-threshold alert row is persisted in this transaction;
 *   its notification intent is returned for dispatch only after commit.
 *
 * Lock order (caller holds the pick_batches row lock first):
 *   pick_batches → order_warehouse_status → shop advisory → shop_usage_metrics.
 */
import { Knex } from 'knex';
import crypto from 'crypto';
import { getTierConfig } from '@lasyncro/backend-core/config/tiers.js';
import { readAccountStanding } from '@lasyncro/backend-core/services/account-standing.service.js';
import { getOrRotateOpenUsagePeriod } from '../../api/billing/usagePeriod.service.js';
import {
  persistBillingUsageThresholdAlert,
  type BillingUsageNotificationIntent,
} from './billingUsageThreshold.service.js';
import { activeOverageCutoff } from './overageChargeWindow.js';

export const PACK_ORDER_CANCELLED = 'PACK_ORDER_CANCELLED';
export const PACK_ORDER_FULFILLMENT_STATUS_MISSING = 'PACK_ORDER_FULFILLMENT_STATUS_MISSING';

/**
 * Only a confirmed paid cycle can carry a charge. A Shopify trial has none, and
 * a cycle that ended stays closed until its renewal is confirmed. Packing and
 * Billing use this one rule.
 */
export function isWithinPaidCycle(
  subscription: { current_period_start?: Date | string | null; current_period_end?: Date | string | null } | null | undefined,
  at: Date,
): boolean {
  return !!subscription?.current_period_start && !!subscription.current_period_end
    && at >= new Date(subscription.current_period_start) && at < new Date(subscription.current_period_end);
}

export class OverageBillingUnavailableError extends Error {
  constructor(
    readonly details: {
      tier: 'core' | 'growth' | 'scale';
      billingProvider: string | null;
    }
  ) {
    super('OVERAGE_BILLING_UNAVAILABLE');
    this.name = 'OverageBillingUnavailableError';
  }
}

export type PackOrderMeteringResult =
  | { metered: false; reason: 'not_billable' }
  | {
      metered: true;
      usagePeriodId: number;
      processedBefore: number;
      processedAfter: number;
      overageUnits: number;
      notification: BillingUsageNotificationIntent | null;
    };

/**
 * Orders started on Basic and recorded since `since`. They are part of
 * shop_usage_metrics.shipped_orders but never use a paid allowance.
 */
export async function countRecordedBasicOrders(
  trx: Knex.Transaction, shopId: number, since: Date | string, exceptOrderId?: string,
): Promise<number> {
  const query = trx('orders as o')
    .join('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'o.lasyncro_order_id')
    .where({ 'o.shop_id': shopId, 'o.admitted_plan': 'starter' })
    .where('ows.packed_at', '>=', since);
  if (exceptOrderId) query.whereNot('o.lasyncro_order_id', exceptOrderId);
  const [row] = await query.count<{ count: string }[]>('* as count');
  return Number(row.count);
}

/** Stable per-order, per-period provider idempotency key. */
export function orderOverageIdempotencyKey(
  shopId: number,
  usagePeriodId: number,
  lasyncroOrderId: string
): string {
  return (
    `ov_${shopId}_` +
    crypto
      .createHash('sha256')
      .update(`${usagePeriodId}:order:${lasyncroOrderId}`)
      .digest('hex')
      .slice(0, 32)
  );
}

/**
 * Meter one order that THIS transaction just transitioned to `packed`.
 * Throws on cancellation before the first committed Pack scan or an unsupported billing provider. Later cancellation preserves Pack. Caller must hold a transaction with
 * `app.current_tenant` set and the order's pick_batches row lock.
 */
export async function meterPackedOrder(
  trx: Knex.Transaction,
  input: { shopId: number; pickBatchId: string; lasyncroOrderId: string; occurredAt: Date }
): Promise<PackOrderMeteringResult> {
  const { shopId, pickBatchId, lasyncroOrderId, occurredAt } = input;

  const fulfillment = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('status');
  if (fulfillment?.status === 'cancelled') {
    // A cancellation after the first committed Pack scan is commercial evidence,
    // not a reason to undo the established parcel or its single closure meter.
    const firstPackScan = await trx('pack_scan_log')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, status: 'confirmed' })
      .first('scan_id');
    if (!firstPackScan) throw new Error(`${PACK_ORDER_CANCELLED}:${lasyncroOrderId}`);
  }
  if (!fulfillment) {
    // P2-1 fail-closed: never pack (and ship) an order that cannot be metered.
    // Plain read on purpose (no FOR SHARE): a canonical cancellation holds the
    // fulfillment row while waiting for this closure's batch lock.
    console.error('[PACK_ORDER_METERING][FULFILLMENT_STATUS_MISSING]', { shopId, pickBatchId, lasyncroOrderId });
    throw new Error(`${PACK_ORDER_FULFILLMENT_STATUS_MISSING}:${lasyncroOrderId}`);
  }

  const usagePeriod = await getOrRotateOpenUsagePeriod(trx, shopId, occurredAt, true);
  const usageRow = await trx('shop_usage_metrics')
    .where({ id: usagePeriod.id, shop_id: shopId })
    .whereNull('period_ends_at')
    .forUpdate()
    .first('shipped_orders');
  if (!usageRow) throw new Error('OPEN_USAGE_PERIOD_NOT_FOUND');

  const subscription = await trx('shop_subscriptions')
    .where({ shop_id: shopId })
    .first('billing_provider', 'stripe_customer_id', 'current_period_start', 'current_period_end');
  const { effectiveTier: tier, state } = await readAccountStanding(trx, shopId);
  const withinCycle = isWithinPaidCycle(subscription, occurredAt);
  const order = await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .first('admitted_plan');
  const startedOnBasic = order?.admitted_plan === 'starter';

  const processedBefore = Number(usageRow.shipped_orders ?? 0);
  const processedAfter = processedBefore + 1;
  let overageUnits = 0;
  let overagePayload: Record<string, unknown> | null = null;

  let notification: BillingUsageNotificationIntent | null = null;

  if (!startedOnBasic && withinCycle && (state === 'active' || state === 'ending') &&
      (tier === 'core' || tier === 'growth' || tier === 'scale')) {
    const { shippedOrderCap } = getTierConfig(tier);
    // The usage row lock above serializes this count with every other closure.
    const allowanceBefore = Math.max(0, processedBefore
      - await countRecordedBasicOrders(trx, shopId, usagePeriod.period_starts_at, lasyncroOrderId));
    const allowanceAfter = allowanceBefore + 1;
    overageUnits =
      Math.max(0, allowanceAfter - shippedOrderCap) - Math.max(0, allowanceBefore - shippedOrderCap);

    if (overageUnits > 0) {
      const provider = subscription?.billing_provider;
      const base = {
        overage_units: overageUnits,
        idempotency_key: orderOverageIdempotencyKey(shopId, usagePeriod.id, lasyncroOrderId),
        tier,
        included_allowance: shippedOrderCap,
        current_before: allowanceBefore,
        projected_after: allowanceAfter,
        usage_period_id: usagePeriod.id,
        // Events recorded while D4 is deferred cannot become chargeable
        // later by setting a retrospective cutoff.
        charge_starts_at: process.env.BILLING_OVERAGE_CHARGE_START_AT ?? null,
        // Delivery compares the start with the cycle Shopify reports.
        cycle_starts_at: subscription?.current_period_start ?? null,
        cycle_ends_at: subscription?.current_period_end ?? null,
        lasyncro_order_id: lasyncroOrderId,
        batch_id: pickBatchId,
      };
      if (provider === 'stripe') {
        overagePayload = {
          billing_provider: 'stripe',
          ...base,
          ...(subscription?.stripe_customer_id ? { stripe_customer_id: subscription.stripe_customer_id } : {}),
        };
      } else if (provider === 'shopify') {
        const installation = await trx('shopify_app_installations')
          .where({ shop_id: shopId })
          .whereNull('uninstalled_at')
          .first('shop_gid');
        overagePayload = {
          billing_provider: 'shopify',
          ...base,
          ...(installation?.shop_gid ? { shop_gid: installation.shop_gid } : {}),
        };
      } else {
        throw new OverageBillingUnavailableError({ tier, billingProvider: provider ?? null });
      }
    }

    notification = await persistBillingUsageThresholdAlert(trx, {
      shopId,
      tier,
      usagePeriodId: usagePeriod.id,
      previousProcessed: allowanceBefore,
      projectedProcessed: allowanceAfter,
      charged: subscription?.billing_provider === 'shopify' && !!activeOverageCutoff(occurredAt),
    });
  }

  const updated = await trx('shop_usage_metrics')
    .where({ id: usagePeriod.id, shop_id: shopId })
    .whereNull('period_ends_at')
    .increment('shipped_orders', 1);
  if (updated === 0) throw new Error('OPEN_USAGE_PERIOD_CHANGED');

  if (overagePayload) {
    // The domain-event trigger (migration 0062) creates exactly one outbox row.
    await trx('domain_events').insert({
      shop_id: shopId,
      event_type: 'billing/overage',
      event_payload: overagePayload,
      event_time: occurredAt,
      event_version: 1,
    });
  }

  console.info('[PACK_ORDER_METERED]', {
    shopId, pickBatchId, lasyncroOrderId, usagePeriodId: usagePeriod.id,
    processedBefore, processedAfter, overageUnits, tier,
  });

  return {
    metered: true,
    usagePeriodId: usagePeriod.id,
    processedBefore,
    processedAfter,
    overageUnits,
    notification,
  };
}
