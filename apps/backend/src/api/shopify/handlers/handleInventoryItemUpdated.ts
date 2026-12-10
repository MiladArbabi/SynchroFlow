// apps/backend/src/api/shopify/handlers/handleInventoryItemUpdated.ts
//
// Triggered by: inventory_items/update webhook (SF-SHIP-S3-LABEL-INTELLIGENCE-001, S3-3).
//
// Applies Shopify-owned measurement metadata (weight, requires_shipping) to every LaSyncro variant mapped to
// this inventory item. Quantities are NOT handled here (inventory_levels/update owns them).
//
// Fail-safe semantics: only fields the payload actually carries are applied (the payload is pinned to the API
// version the subscription was created with), the write is fenced by the payload's updated_at so an older
// delivery never overwrites newer data, and an unmapped item is a logged no-op.
import type { Knex } from 'knex';
import type { WebhookEnvelope } from '../../webhooks/types.js';
import { applyVariantMeasurement, measurementFromInventoryItemWebhook } from '../../../services/shopify/shopifyMeasurement.js';

export async function handleInventoryItemUpdated(envelope: WebhookEnvelope, trx: Knex.Transaction): Promise<void> {
  const raw = envelope.rawPayload as any;
  if (!envelope.shopDomain) throw new Error('INVENTORY_ITEM_UPDATE_SHOP_UNRESOLVED');
  const installation = await trx('shopify_app_installations').where({ shop_domain: envelope.shopDomain }).first('shop_id');
  if (!installation) throw new Error('INVENTORY_ITEM_UPDATE_INSTALLATION_NOT_FOUND');
  const shopId = Number(installation.shop_id);
  if (envelope.shopId !== undefined && shopId !== envelope.shopId) throw new Error('INVENTORY_ITEM_UPDATE_SHOP_OWNERSHIP_MISMATCH');

  const numericId = raw?.id != null && /^[1-9]\d*$/.test(String(raw.id)) ? String(raw.id) : null;
  const gid = typeof raw?.admin_graphql_api_id === 'string' && /^gid:\/\/shopify\/InventoryItem\/[1-9]\d*$/.test(raw.admin_graphql_api_id)
    ? raw.admin_graphql_api_id : numericId ? `gid://shopify/InventoryItem/${numericId}` : null;
  if (!gid) throw new Error('INVENTORY_ITEM_UPDATE_INVALID_IDENTITY');

  const patch = measurementFromInventoryItemWebhook(raw);
  const mapped = await trx('external_product_identity_map')
    .where({ shop_id: shopId, platform: 'shopify', external_inventory_item_id: gid })
    .whereNotNull('lasyncro_variant_id')
    .select('lasyncro_variant_id');
  const outcomes: string[] = [];
  for (const m of mapped) outcomes.push(await applyVariantMeasurement(trx, shopId, m.lasyncro_variant_id, patch));
  console.info('[SHOPIFY_INVENTORY_ITEM_MEASUREMENT]', {
    shopId, eventId: envelope.eventId, inventoryItem: gid, mappedVariants: mapped.length, outcomes,
    carriedWeight: patch?.weightG !== undefined, carriedRequiresShipping: patch?.requiresShipping !== undefined,
  });
}
