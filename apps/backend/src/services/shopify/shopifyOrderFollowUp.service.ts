/**
 * Durable, idempotent follow-up requests for an order's commercial record, kept in the webhook receipt ledger
 * and processed by the orders/updated recovery pass. They never hold an order: the Pick/Pack hold reads only
 * orders/updated receipts.
 */
import type { Knex } from 'knex';

export const REFUND_RECONCILE_EVENT = 'refunds/reconcile';
export const ORDER_RECONCILE_EVENT = 'orders/reconcile';
export const FOLLOW_UP_EVENT_TYPES = [REFUND_RECONCILE_EVENT, ORDER_RECONCILE_EVENT] as const;

/** Ledger rows this service writes: processed only by recovery, never by the webhook router. */
export const isRecoveryOwnedEvent = (integration: string, eventType: string) =>
  integration === 'shopify' && (FOLLOW_UP_EVENT_TYPES as readonly string[]).includes(eventType);

const orderGidFor = (externalOrderId: string) => `gid://shopify/Order/${externalOrderId}`;

export async function requestRefundReconciliation(
  trx: Knex.Transaction,
  shopId: number,
  refund: {
    refundId: string;
    externalOrderId: string;
    createdAt: string;
    lines: Array<{ quantity?: number; line_item_id?: number | string; line_item?: { id?: number | string } }>;
  }
): Promise<void> {
  const eventId = `system:refund:${refund.refundId}`;
  const query = trx('integration_webhook_events').insert({
    shop_id: shopId,
    integration: 'shopify',
    external_event_id: eventId,
    event_type: REFUND_RECONCILE_EVENT,
    payload: JSON.stringify({
      admin_graphql_api_id: orderGidFor(refund.externalOrderId),
      order_id: refund.externalOrderId,
      refund_id: refund.refundId,
      created_at: refund.createdAt,
      refund_line_items: refund.lines.map((line) => ({
        line_item_id: String(line.line_item_id ?? line.line_item?.id ?? ''),
        quantity: Number(line.quantity ?? 0),
      })),
    }),
    idempotency_key: `shopify:${eventId}`,
    processing_status: 'received',
    verified: true,
  });
  await query.onConflict(['shop_id', 'integration', 'external_event_id']).ignore();
}

type AfterCutoff = {
  commercial: 'recorded' | 'current' | 'deferred';
  orderId: string;
  externalOrderId: string;
  revision: string;
  increase: boolean;
  error: string | null;
};

async function alertOrder(
  trx: Knex.Transaction,
  shopId: number,
  orderId: string,
  alert: { key: string; type: string; title: string; message: string }
) {
  const now = new Date();
  await trx('alerts')
    .insert({
      shop_id: shopId, alert_key: alert.key, source: 'shopify_order_update', alert_type: alert.type,
      severity: 'warning', title: alert.title, message: alert.message, entity_id: orderId, entity_type: 'order',
      revenue_impact: null, is_active: true, category: 'data_trust', audience: 'operator',
      created_at: now, updated_at: now,
    })
    .onConflict(['shop_id', 'alert_key'])
    .merge({ is_active: true, resolved_at: null, updated_at: now });
}

const pendingAlertKey = (orderId: string) => `shopify_commercial_record:${orderId}`;

/** Act on the result of a post-cutoff amendment: keep what failed retryable and tell the operator. */
export async function recordAfterCutoffFollowUp(
  trx: Knex.Transaction,
  shopId: number,
  outcome: AfterCutoff
): Promise<void> {
  if (outcome.increase) {
    await alertOrder(trx, shopId, outcome.orderId, {
      key: `shopify_after_cutoff:${outcome.orderId}:${outcome.revision}`,
      type: 'shopify_order_change_after_cutoff',
      title: 'Shopify added items after packing began',
      message: 'Shopify increased this order after its packing requirements were fixed. The warehouse '
        + 'requirements were not changed; review the order in Shopify.',
    });
  }

  if (outcome.error) {
    const eventId = `system:order-reconcile:${outcome.externalOrderId}:${outcome.revision}`;
    const payload = {
      admin_graphql_api_id: orderGidFor(outcome.externalOrderId),
      order_id: outcome.externalOrderId,
      updated_at: outcome.revision,
    };
    await trx('integration_webhook_events')
      .insert({
        shop_id: shopId, integration: 'shopify', external_event_id: eventId, event_type: ORDER_RECONCILE_EVENT,
        payload: JSON.stringify(payload), idempotency_key: `shopify:${eventId}`,
        processing_status: 'failed', processing_error: outcome.error.slice(0, 500), verified: true,
      })
      .onConflict(['shop_id', 'integration', 'external_event_id'])
      .merge({ processing_status: 'failed', processing_error: outcome.error.slice(0, 500) });
    await alertOrder(trx, shopId, outcome.orderId, {
      key: pendingAlertKey(outcome.orderId),
      type: 'shopify_commercial_record_pending',
      title: 'Shopify order financials not yet recorded',
      message: 'A Shopify change after packing began could not be recorded yet. Packing is not affected; '
        + 'recording keeps retrying automatically.',
    });
  } else if (!outcome.increase && outcome.commercial !== 'deferred') {
    await trx('alerts')
      .where({ shop_id: shopId, alert_key: pendingAlertKey(outcome.orderId), is_active: true })
      .update({ is_active: false, resolved_at: new Date(), updated_at: new Date() });
  }
}

/** Whether a reconcile outcome leaves Shopify's commercial evidence recorded. */
export function isCommercialRecordSettled(outcome: { status: string; commercial?: string }): boolean {
  if (outcome.commercial) return outcome.commercial !== 'deferred';
  return ['applied', 'recorded', 'no_amendment', 'duplicate'].includes(outcome.status);
}

async function refundRequests(trx: Knex.Transaction, shopId: number, orderGid: string) {
  return trx('integration_webhook_events')
    .where({ shop_id: shopId, integration: 'shopify', event_type: REFUND_RECONCILE_EVENT })
    .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
    .select('payload');
}

type RefundLines = Array<{ line_item_id: string; quantity: number }>;

/** A refund with no refunded units: only the refund's own agreement can show Shopify has recorded it. */
const isAmountOnly = (lines: RefundLines | undefined) => !(lines ?? []).some((line) => line.quantity > 0);

const numericSuffix = (gid: unknown) => String(gid ?? '').split('/').pop() ?? '';

/**
 * Whether Shopify's agreements already include every refund we were told about: refunded units by quantity, and
 * an amount-only refund by its own RefundAgreement. Never by timestamps; an early read keeps the request open.
 */
export async function refundEvidenceCovers(
  trx: Knex.Transaction,
  shopId: number,
  orderGid: string,
  agreements: any[]
): Promise<boolean> {
  const required = new Map<string, number>();
  const amountOnly: string[] = [];
  for (const { payload } of await refundRequests(trx, shopId, orderGid)) {
    if (isAmountOnly(payload.refund_line_items)) amountOnly.push(String(payload.refund_id));
    for (const line of (payload.refund_line_items ?? []) as RefundLines) {
      required.set(line.line_item_id, (required.get(line.line_item_id) ?? 0) + line.quantity);
    }
  }

  const returned = new Map<string, number>();
  const refundsShown = new Set<string>();
  for (const agreement of agreements) {
    if (agreement.reason !== 'REFUND' && agreement.reason !== 'RETURN') continue;
    if (agreement.refund?.id) refundsShown.add(numericSuffix(agreement.refund.id));
    for (const { node } of agreement.sales.edges) {
      const id = numericSuffix(node.lineItem?.id);
      if (node.actionType === 'RETURN') returned.set(id, (returned.get(id) ?? 0) + Math.abs(node.quantity ?? 0));
    }
  }

  return amountOnly.every((id) => refundsShown.has(id))
    && [...required].every(([id, quantity]) => (returned.get(id) ?? 0) >= quantity);
}

/**
 * Settle claimed refund requests for an order that was never stamped: its refund rows own the revenue, so
 * nothing is recorded or stamped here. Refunded units need no provider read; an amount-only refund has no refund
 * rows, so it waits for `agreements` that show it.
 *
 * Returns null when this shortcut does not apply (stamped, another receipt in flight that may stamp from an
 * older snapshot, or a read is needed); otherwise the ids settled, empty while evidence is still missing.
 */
export async function resolveUnstampedRefunds(
  trx: Knex.Transaction,
  shopId: number,
  orderGid: string,
  claimed: number[],
  agreements?: any[]
): Promise<number[] | null> {
  const order = await trx('external_order_identity_map as m')
    .join('orders as o', 'o.lasyncro_order_id', 'm.lasyncro_order_id')
    .where({ 'm.shop_id': shopId, 'm.platform': 'shopify', 'm.external_order_id': numericSuffix(orderGid) })
    .forUpdate('o')
    .first('o.shopify_amendment_revision_hash');
  if (!order || order.shopify_amendment_revision_hash) return null;

  const other = await trx('integration_webhook_events')
    .where({ shop_id: shopId, integration: 'shopify' })
    .whereIn('event_type', ['orders/updated', ORDER_RECONCILE_EVENT])
    .whereIn('processing_status', ['received', 'failed'])
    .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
    .first('id');
  if (other) return null;

  const requests = await trx('integration_webhook_events')
    .where({ shop_id: shopId, event_type: REFUND_RECONCILE_EVENT })
    .whereIn('id', claimed)
    .select('id', 'payload');
  if (requests.length === 0) return null;

  if (!agreements && requests.some((r) => isAmountOnly(r.payload.refund_line_items))) return null;
  if (agreements && !(await refundEvidenceCovers(trx, shopId, orderGid, agreements))) return [];

  const ids = requests.map((r) => r.id as number);
  await trx('integration_webhook_events')
    .where({ shop_id: shopId })
    .whereIn('id', ids)
    .update({ processing_status: 'processed', processing_error: null });
  return ids;
}

export function unresolvedAlert(eventType: string): { alert_type: string; title: string; message: string } {
  if (eventType === 'orders/updated') {
    return {
      alert_type: 'shopify_order_update_unresolved',
      title: 'Shopify order change not yet applied',
      message: 'A Shopify change to this order could not be applied yet, so the order stays held '
        + 'from Pick and Pack. Recovery keeps retrying automatically; check the Shopify connection '
        + 'if this persists.',
    };
  }
  return {
    alert_type: 'shopify_commercial_record_pending',
    title: 'Shopify order financials not yet recorded',
    message: 'A Shopify refund or change could not be recorded against this order yet. Fulfillment is not '
      + 'held. Recording keeps retrying automatically; check the Shopify connection if this persists.',
  };
}
