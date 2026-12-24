import { Knex } from 'knex';
import { resolveExternalOrderId } from '../../services/identity/resolveExternalOrder.service.js';
import { recordOrderFinancials } from '../../services/shopify/shopifyOrderFinancials.service.js';

const ORDERS_PROJECTION = 'orders_projection';

export async function handleOrdersPaid({
  domainEvent,
  domain_event_id,
  canonicalEventTime,
  trx,
}: {
  domainEvent: any;
  domain_event_id: number;
  canonicalEventTime: Date;
  trx: Knex.Transaction;
}) {

  const payload = domainEvent.event_payload as any;
  const externalOrderId = String(payload.id);

  const lasyncroOrderId = await resolveExternalOrderId(
    domainEvent.shop_id,
    'shopify',
    externalOrderId,
    trx // CRITICAL: must use projection transaction for consistent read
  );

  if (!lasyncroOrderId) {
    /**
     * CRITICAL DATA LOSS GUARD
     * ------------------------
     * Payment event without order reference.
     * Breaks revenue + fulfillment linkage.
     */
    console.error('[PROJECTION_ORDER_PAID_MISSING_ORDER_ID]', {
      reason: 'Missing lasyncroOrderId in paid event payload'
    });

    return;
  }

  /**
   * TRANSACTION CONTRACT
   * Projection engine owns the transaction boundary.
   * Handlers must reuse provided trx.
   */

    /**
     * CURSOR ENFORCEMENT MOVED
     * ------------------------
     * Projection ordering is now enforced centrally
     * in projection.engine.ts.
     *
     * Handlers must remain pure projection logic
     * without queue or cursor coordination.
     */

    const paymentTimestamp = canonicalEventTime;

    await trx('orders')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .update({
        payment_state: 'paid',
        paid_at: trx.raw('COALESCE(paid_at, ?)', [paymentTimestamp]),
        order_updated_at: paymentTimestamp,
        updated_at: paymentTimestamp,

        aggregate_version: trx.raw('aggregate_version + 1'),
      });

    // AMD-2: payment_state above is the operational "was paid" flag. What merchants see is Shopify's present
    // status, so this event only sets that when it is newer than what is stored.
    await recordOrderFinancials(trx, {
      shopId: domainEvent.shop_id, orderId: lasyncroOrderId,
      source: { ...payload, financial_status: payload.financial_status ?? 'paid' },
      sourceUpdatedAt: payload.updated_at ?? canonicalEventTime,
    });

      /**
       * CURSOR ADVANCEMENT REMOVED
       * --------------------------
       * Projection engine centrally manages replay progress.
       * Handlers must remain pure projection logic.
       */
  };