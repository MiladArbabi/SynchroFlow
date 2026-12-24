import crypto from 'crypto';
import type { Knex } from 'knex';

import { shopifyLineItemGid, storedLineItemIdForms } from '../mappers/shopifyLineItemId.js';

const ORDER_UUID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/**
 * What a refund's Shopify lines record, per revenue unit. Refund rows are unique per refund and revenue unit
 * (variant), so lines sharing one are summed. Lines without a stored order line or revenue unit are left out.
 */
export async function refundedByRevenueUnit(
  trx: Knex.Transaction, lasyncroOrderId: string, refundLineItems: any[]
): Promise<Map<string, { quantity: number; amount: number }>> {
  const refundedByUnit = new Map<string, { quantity: number; amount: number }>();

  for (const item of refundLineItems) {
    const externalLineItemId = shopifyLineItemGid(item?.line_item?.id ?? item?.line_item_id);

    if (!externalLineItemId) continue;

    const revenueUnit = await trx('order_line_items')
      .select('lasyncro_variant_id', 'lasyncro_product_id')
      .where({
        lasyncro_order_id: lasyncroOrderId,
        platform: 'shopify',
      })
      .whereIn('external_line_item_id', storedLineItemIdForms(externalLineItemId))
      .first();

    if (!revenueUnit) continue;

    const ru = await trx('order_revenue_units')
      .select('lasyncro_revenue_unit_id')
      .where({
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_variant_id: revenueUnit.lasyncro_variant_id,
      })
      .first();

    if (!ru) continue;

    const total = refundedByUnit.get(ru.lasyncro_revenue_unit_id) ?? { quantity: 0, amount: 0 };
    total.quantity += Number(item.quantity ?? 0);
    total.amount = Number((total.amount + Number(item.subtotal ?? 0)).toFixed(6));
    refundedByUnit.set(ru.lasyncro_revenue_unit_id, total);
  }

  return refundedByUnit;
}

/** A refund line's stable key: one row per refund and revenue unit, however often it is recorded. */
export function refundLineId(refundExecutionId: string, revenueUnitId: string): string {
  return crypto
    .createHash('sha1')
    .update(`${ORDER_UUID_NAMESPACE}:${refundExecutionId}:${revenueUnitId}`)
    .digest('hex')
    .slice(0, 32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}

/**
 * Money a refund returned, from its own Shopify transactions (AMD-2): tax and shipping are included, and a refund
 * that names no line still counts. A Shopify refund does not by itself prove that money moved, so only successful
 * transactions count; pending ones are kept apart until Shopify confirms them.
 * Undefined when the source states no transactions, or states them in another currency than the order's.
 */
export function refundMoney(
  transactions: unknown, orderCurrency: string
): { returned_amount: string; pending_amount: string } | undefined {
  if (!Array.isArray(transactions)) return undefined;
  const refunds = transactions.filter((t) => String(t?.kind).toLowerCase() === 'refund');
  if (refunds.some((t) => (t.currency && t.currency !== orderCurrency) || !(Number(t.amount) >= 0))) return undefined;
  const sum = (status: string) => refunds.filter((t) => String(t.status).toLowerCase() === status)
    .reduce((total, t) => total + Number(t.amount), 0).toFixed(2);
  return { returned_amount: sum('success'), pending_amount: sum('pending') };
}

/** The refund's total is the money it returned; without transactions, the sum of its recorded lines. */
export async function updateRefundTotal(trx: Knex.Transaction, refundExecutionId: string): Promise<void> {
  await trx('refund_executions')
    .where({ lasyncro_refund_execution_id: refundExecutionId })
    .update({
      total_refund_amount: trx.raw(`COALESCE(returned_amount, (
        SELECT SUM(l.refunded_amount) FROM refund_execution_line_items l WHERE l.lasyncro_refund_execution_id = ?
      ), 0)`, [refundExecutionId]),
    });
}
