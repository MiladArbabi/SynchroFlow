import type { Knex } from 'knex';
import { orderReference } from '@lasyncro/shared';

/** Demand of an order Shopify never amended. */
export const UNAMENDED_ORDER_DEMAND_SQL = 'oru.quantity - oru.fulfilled_quantity';

/**
 * Shared operational demand expression.
 * Historical revenue quantities remain immutable.
 * Amended orders derive demand from canonical line commitments
 * and successful Shopify fulfillment evidence.
 *
 * Requires order_revenue_units aliased as oru.
 */
export const EFFECTIVE_ORDER_DEMAND_SQL = `
  CASE WHEN EXISTS (
    SELECT 1
    FROM orders o
    WHERE o.lasyncro_order_id = oru.lasyncro_order_id
      AND o.shopify_amendment_revision_hash IS NOT NULL
  ) THEN (
    SELECT SUM(GREATEST(
      l.quantity - COALESCE((
        SELECT SUM(f.quantity)
        FROM order_line_shopify_fulfillments f
        WHERE f.lasyncro_line_item_id = l.lasyncro_line_item_id
          AND f.lasyncro_order_id = l.lasyncro_order_id
          AND f.fulfillment_status = 'success'
      ), 0),
      0
    ))
    FROM order_line_items l
    WHERE l.lasyncro_order_id = oru.lasyncro_order_id
      AND l.lasyncro_variant_id = oru.lasyncro_variant_id
  )
  ELSE ${UNAMENDED_ORDER_DEMAND_SQL}
  END
`;

/**
 * Need of orders that are not released yet, blocked or not. A released order's
 * units already left Available, so counting it here would count them twice.
 * Orders without a fulfilment status, and part-fulfilled ones, still need stock.
 */
export function unreleasedDemand(trx: Knex.Transaction, shopId: number, variantIds?: string[]): Knex.QueryBuilder {
  return trx('order_revenue_units as oru')
    .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
    .leftJoin('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
    .where('o.shop_id', shopId)
    .modify(q => { if (variantIds) q.whereIn('oru.lasyncro_variant_id', variantIds); })
    .whereRaw(`(ofs.status IS NULL OR ofs.status NOT IN ('fulfilled', 'cancelled'))`)
    .whereNotExists(trx('pick_batch_orders as pbo').select(trx.raw('1')).whereRaw('pbo.lasyncro_order_id = o.lasyncro_order_id'));
}

/**
 * One row per waiting order and item, with only what is still needed. An order
 * has one revenue line per item (order_revenue_units_order_variant_unique).
 */
export function waitingOrderNeeds(trx: Knex.Transaction, shopId: number, variantIds?: string[]): Knex.QueryBuilder {
  const needs = (orders: Knex.QueryBuilder, needed: string) => orders.select(
    'oru.lasyncro_variant_id as variant_id', 'o.lasyncro_order_id as order_id', 'o.order_created_at as created_at',
    trx.raw(`${needed} AS needed`));
  // The amended rule costs a lookup per line, so only amended orders pay for it.
  return trx.from(
    needs(unreleasedDemand(trx, shopId, variantIds).whereNull('o.shopify_amendment_revision_hash'), UNAMENDED_ORDER_DEMAND_SQL)
      .unionAll([needs(unreleasedDemand(trx, shopId, variantIds).whereNotNull('o.shopify_amendment_revision_hash'), EFFECTIVE_ORDER_DEMAND_SQL)], true)
      .as('need'),
  ).where('needed', '>', 0);
}

export type WaitingDemand = { needed: number; orderCount: number; oldestOrderAt: Date | null };

/** Needed per item, for the given items or the whole shop. Items nobody waits for are absent. */
export async function readWaitingDemand(
  trx: Knex.Transaction, shopId: number, variantIds?: string[],
): Promise<Map<string, WaitingDemand>> {
  if (variantIds?.length === 0) return new Map();
  const rows: Array<{ variant_id: string; needed: string; order_count: string; oldest_order_at: Date | null }> =
    await waitingOrderNeeds(trx, shopId, variantIds).whereNotNull('variant_id').groupBy('variant_id')
      .select('variant_id', trx.raw('SUM(needed) AS needed, COUNT(*) AS order_count, MIN(created_at) AS oldest_order_at'));
  return new Map(rows.map((r) => [r.variant_id, {
    needed: Number(r.needed), orderCount: Number(r.order_count), oldestOrderAt: r.oldest_order_at,
  }]));
}

export async function getUnreleasedDemandByVariant(
  trx: Knex.Transaction, shopId: number, variantIds: string[],
): Promise<Map<string, number>> {
  return new Map([...await readWaitingDemand(trx, shopId, variantIds)].map(([id, demand]) => [id, demand.needed]));
}

export type WaitingOrder = {
  orderId: string; externalId: string | null; name: string | null; reference: string; needed: number;
};
export type WaitingOrders = { needed: number; orderCount: number; orders: WaitingOrder[] };

/**
 * The orders behind Needed, oldest first, for many items in one query. `limit`
 * bounds the orders listed per item; the totals always cover all of them.
 */
export async function readWaitingOrders(
  trx: Knex.Transaction, shopId: number, variantIds: string[], limit?: number,
): Promise<Map<string, WaitingOrders>> {
  const waiting = new Map<string, WaitingOrders>();
  if (variantIds.length === 0) return waiting;
  const ranked = waitingOrderNeeds(trx, shopId, variantIds).select('variant_id', 'order_id', 'needed', trx.raw(`
    SUM(needed) OVER (PARTITION BY variant_id) AS total, COUNT(*) OVER (PARTITION BY variant_id) AS order_count,
    ROW_NUMBER() OVER (PARTITION BY variant_id ORDER BY created_at, order_id) AS place`));
  const rows: Array<Record<'variant_id' | 'order_id' | 'needed' | 'total' | 'order_count', string>
    & { name: string | null; external_id: string | null }> = await trx.from(ranked.as('w'))
      .leftJoin('external_order_identity_map as eim', function () {
        this.on('eim.lasyncro_order_id', 'w.order_id').andOn('eim.shop_id', trx.raw('?', [shopId]))
          .andOn('eim.platform', trx.raw('?', ['shopify']));
      })
      .modify((q) => { if (limit !== undefined) q.where('w.place', '<=', limit); })
      .orderBy('w.variant_id').orderBy('w.place')
      .select('w.variant_id', 'w.order_id', 'w.needed', 'w.total', 'w.order_count',
        'eim.external_order_name as name', 'eim.external_order_id as external_id');
  for (const r of rows) {
    const item = waiting.get(r.variant_id) ?? { needed: Number(r.total), orderCount: Number(r.order_count), orders: [] };
    item.orders.push({
      orderId: r.order_id, externalId: r.external_id, name: r.name,
      reference: orderReference(r.name, r.external_id, r.order_id), needed: Number(r.needed),
    });
    waiting.set(r.variant_id, item);
  }
  return waiting;
}
