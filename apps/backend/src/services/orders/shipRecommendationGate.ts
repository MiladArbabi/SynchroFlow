import type { Knex } from 'knex';

/**
 * Reconciliation decision gate (ISS-07 + SF-PACK-B2-1 W1).
 *
 * An order is beyond any "proceed to ship" recommendation when it is commercially fulfilled in Shopify OR fully
 * physically shipped from the warehouse. Commercial 'fulfilled' is Shopify's and can legitimately stay partial
 * after a physical shipment (for example a fulfillment the merchant cancelled in Shopify); such an order must
 * never be recommended for another shipment, which would create a Shopify fulfillment for units already gone.
 *
 * 'partially_shipped' is deliberately NOT a stop: its unshipped quantities remain actionable.
 */
export async function isOrderBeyondShipRecommendation(
  trx: Knex | Knex.Transaction,
  lasyncroOrderId: string
): Promise<boolean> {
  const fulfillment = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('status');
  if (fulfillment?.status === 'fulfilled') return true;

  const warehouse = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('status');
  return warehouse?.status === 'shipped';
}
