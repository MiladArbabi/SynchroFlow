import type { Knex } from 'knex';
import { PENDING_SHOPIFY_ORDER_IDS_SQL } from '../shopify/orderUpdateReceipt.service.js';
import { currentFulfillmentSlaSql } from './fulfillmentSla.service.js';

/**
 * ORDER POOL: who can be in it, and in what order (PLAN-ACCESS-01).
 * One definition for the Order Pool, batch release and blocked-order recovery.
 * The SQL expects the aliases `o` (orders) and `ofs` (order_fulfillment_status).
 */

/**
 * SHOP-REVIEW-ORDER-POOL-READINESS-09: an order can be released only with at
 * least one line that has quantity > 0 and a mapped variant. SKU is deliberately
 * not tested: a mapped variant with `sku = null` is supported.
 */
export const HAS_USABLE_WMS_LINE_SQL = `EXISTS (
  SELECT 1
  FROM order_line_items li
  WHERE li.lasyncro_order_id = o.lasyncro_order_id
    AND li.quantity > 0
    AND li.lasyncro_variant_id IS NOT NULL
)`;

/**
 * SHOP-REVIEW-ORDER-INTAKE-CLASSIFICATION-10: an order with an unresolved intake
 * exception is not fully executable in the warehouse, so it is never ready.
 */
export const NO_ACTIVE_INTAKE_EXCEPTION_SQL = `NOT EXISTS (
  SELECT 1
  FROM order_intake_exceptions oie
  WHERE oie.lasyncro_order_id = o.lasyncro_order_id
    AND oie.resolved_at IS NULL
)`;

/** Batch release would take this order now, stock aside. Uses the same rules as `releaseBatch`. */
export const releasableOrder = (trx: Knex.Transaction, shopId: number) => trx.raw(`(ofs.status IN ('pending', 'processing')
  AND ${HAS_USABLE_WMS_LINE_SQL}
  AND ${NO_ACTIVE_INTAKE_EXCEPTION_SQL}
  AND NOT EXISTS (SELECT 1 FROM order_constraints oc WHERE oc.lasyncro_order_id = o.lasyncro_order_id AND oc.is_active)
  AND o.shopify_amendment_pending IS NULL
  AND o.lasyncro_order_id NOT IN (${PENDING_SHOPIFY_ORDER_IDS_SQL}))`, [shopId]);

/** Flagged orders, then SLA urgency, then oldest, then a stable tie-break. */
export function orderPoolRankingSql(fulfillmentSlaHours: number | null | undefined): string {
  const { rank } = currentFulfillmentSlaSql(fulfillmentSlaHours);
  return `ofs.is_priority_flagged DESC, ${rank} DESC, o.order_created_at ASC, o.lasyncro_order_id ASC`;
}

/**
 * Orders waiting for release, blocked or not. Being ready also needs a usable
 * line (HAS_USABLE_WMS_LINE_SQL) and no active block.
 */
export function ordersForPool(trx: Knex.Transaction, shopId: number): Knex.QueryBuilder {
  return trx('orders as o')
    .join('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
    .leftJoin('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'o.lasyncro_order_id')
    .where('o.shop_id', shopId)
    .whereIn('ofs.status', ['pending', 'processing'])
    .whereNull('pbo.lasyncro_order_id')
    .whereRaw(NO_ACTIVE_INTAKE_EXCEPTION_SQL);
}
