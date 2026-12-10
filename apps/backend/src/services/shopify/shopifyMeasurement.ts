import type { Knex } from 'knex';

/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-3) — Shopify product measurements.
 * ------------------------------------------------------------------------
 * Shopify is the source of product weight: InventoryItem.measurement.weight { value, unit } and
 * InventoryItem.requiresShipping (Admin GraphQL 2026-04, read_products / read_inventory). Packed product
 * dimensions (InventoryItemMeasurement.packedDimensions) first exist in 2027-01 and are NOT queried while
 * the backend runs an older version; variants.packed_*_mm stays NULL until then.
 *
 * Semantics (never fabricated):
 *   - weight value <= 0, missing or unparseable → NULL ("unknown"). Shopify defaults an unset weight to 0,
 *     so 0 is indistinguishable from "not entered" and must never mean "weighs nothing".
 *   - an unsupported unit → NULL (fail closed), never a guessed conversion.
 *   - a field the source did not carry (undefined) leaves the stored value untouched.
 *   - a value is written only when its source InventoryItem.updatedAt is at least as new as the stored one.
 */

export type ShopifyMeasurementPatch = {
  /** undefined = not carried by this source; null = carried but unknown. */
  weightG: number | null | undefined;
  requiresShipping: boolean | null | undefined;
  /** InventoryItem.updatedAt / inventory_items updated_at. Required to write anything. */
  sourceUpdatedAt: string | null;
};

const GRAMS_PER_UNIT: Record<string, number> = {
  GRAMS: 1, G: 1,
  KILOGRAMS: 1000, KG: 1000,
  OUNCES: 28.349523125, OZ: 28.349523125,
  POUNDS: 453.59237, LB: 453.59237, LBS: 453.59237,
};

/** Normalize a Shopify weight to grams (3 decimals). Unknown, zero, negative or unsupported → null. */
export function normalizeShopifyWeightToGrams(value: unknown, unit: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  if (typeof unit !== 'string') return null;
  const factor = GRAMS_PER_UNIT[unit.trim().toUpperCase()];
  if (!factor) return null;
  const grams = Math.round(n * factor * 1000) / 1000;
  return grams > 0 ? grams : null;
}

const isIsoInstant = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));

/**
 * Measurement fields of a GraphQL catalog variant (CATALOG_VARIANT_FIELDS). Absent inventoryItem or absent
 * measurement keys (e.g. a REST products/* webhook payload, which carries no weight in current API versions)
 * → undefined, so nothing is overwritten.
 */
export function measurementFromGraphqlVariant(variant: any): ShopifyMeasurementPatch | null {
  const item = variant?.inventoryItem;
  if (!item || typeof item !== 'object') return null;
  const hasMeasurement = Object.prototype.hasOwnProperty.call(item, 'measurement');
  const hasRequiresShipping = Object.prototype.hasOwnProperty.call(item, 'requiresShipping');
  if (!hasMeasurement && !hasRequiresShipping) return null;
  const weight = item.measurement?.weight;
  return {
    weightG: hasMeasurement ? normalizeShopifyWeightToGrams(weight?.value, weight?.unit) : undefined,
    requiresShipping: hasRequiresShipping ? (typeof item.requiresShipping === 'boolean' ? item.requiresShipping : null) : undefined,
    sourceUpdatedAt: isIsoInstant(item.updatedAt) ? item.updatedAt : null,
  };
}

/**
 * Measurement fields of an inventory_items/update webhook payload. The payload is pinned to the API version
 * the subscription was created with; weight_value / weight_unit are documented only in newer samples, so each
 * key is optional and only a carried key is applied.
 */
export function measurementFromInventoryItemWebhook(raw: any): ShopifyMeasurementPatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const hasWeight = Object.prototype.hasOwnProperty.call(raw, 'weight_value') && Object.prototype.hasOwnProperty.call(raw, 'weight_unit');
  const hasRequiresShipping = Object.prototype.hasOwnProperty.call(raw, 'requires_shipping');
  if (!hasWeight && !hasRequiresShipping) return null;
  return {
    weightG: hasWeight ? normalizeShopifyWeightToGrams(raw.weight_value, raw.weight_unit) : undefined,
    requiresShipping: hasRequiresShipping ? (typeof raw.requires_shipping === 'boolean' ? raw.requires_shipping : null) : undefined,
    sourceUpdatedAt: isIsoInstant(raw.updated_at) ? raw.updated_at : null,
  };
}

/**
 * Apply a measurement patch to one variant, fenced by source time: written only when the stored
 * measurement_source_updated_at is NULL or not newer than the patch. A patch without a source timestamp is
 * not provably fresh and writes nothing. Returns whether the row was written.
 */
export async function applyVariantMeasurement(
  trx: Knex.Transaction, shopId: number, lasyncroVariantId: string, patch: ShopifyMeasurementPatch | null,
): Promise<'applied' | 'stale' | 'skipped'> {
  if (!patch || !patch.sourceUpdatedAt) return 'skipped';
  const set: Record<string, unknown> = { measurement_source_updated_at: patch.sourceUpdatedAt };
  if (patch.weightG !== undefined) set.weight_g = patch.weightG;
  if (patch.requiresShipping !== undefined) set.requires_shipping = patch.requiresShipping;
  const n = await trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
    .where((q) => q.whereNull('measurement_source_updated_at')
      .orWhere('measurement_source_updated_at', '<=', trx.raw('?::timestamptz', [patch.sourceUpdatedAt])))
    .update(set);
  return n > 0 ? 'applied' : 'stale';
}
