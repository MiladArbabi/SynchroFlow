/**
 * Release B — how an order is named to a merchant.
 * Shopify's order name, exactly as Shopify states it (custom prefix and suffix included), stored on the canonical
 * external order identity. It is never derived from the numeric ID. An order whose name is not yet known shows its
 * Shopify ID, labelled as an ID, so it can still be located.
 */
import type { Knex } from 'knex';

export const shopifyOrderName = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;

export function orderReference(
  name: string | null | undefined,
  externalOrderId: string | null | undefined,
  lasyncroOrderId: string,
): string {
  if (name) return name;
  if (externalOrderId) return `ID ${externalOrderId}`;
  return lasyncroOrderId.slice(0, 8).toUpperCase();
}

export async function readOrderReference(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<string> {
  const row = await trx('external_order_identity_map')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .orderBy('id')
    .first('external_order_name', 'external_order_id');
  return orderReference(row?.external_order_name, row?.external_order_id, lasyncroOrderId);
}

/** Fill-once: a later delivery, retry or sync can add a missing name but can never change a stored one. */
export async function recordShopifyOrderName(
  trx: Knex.Transaction,
  input: { shopId: number; externalOrderId: string; name: unknown },
): Promise<void> {
  const name = shopifyOrderName(input.name);
  if (!name) return;
  await trx('external_order_identity_map')
    .where({ shop_id: input.shopId, platform: 'shopify', external_order_id: input.externalOrderId })
    .whereNull('external_order_name')
    .update({ external_order_name: name, updated_at: trx.fn.now() });
}
