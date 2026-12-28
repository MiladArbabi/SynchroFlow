import type { Knex } from 'knex';
import type { CommercialActionContext } from './alertActionResolver.js';
import { releaseCapacityTotals, readReleaseCapacity, sumReleaseCapacityByVariant } from '../inventory/releaseCapacity.service.js';
import { LOW_STOCK_MAX } from '../inventory/stockSupply.service.js';

/**
 * INV-01: where a low-stock alert leads. It opens Items, which every plan has.
 * On plans with purchasing.sourcing a single-item alert keeps its own address
 * (null here), which opens the item in Stock (INV-04B).
 */
export function lowStockAlertAction(
  alert: { alert_type: string; entity_type?: string | null; entity_id?: string | null },
  context: CommercialActionContext,
): { route: string; label: string } | null {
  if (alert.alert_type === 'low_stock_reorder') {
    // INV-02: an alert about one item opens that item.
    if (alert.entity_type === 'variant' && alert.entity_id) {
      return { route: `/inventory/items?variant=${encodeURIComponent(alert.entity_id)}`, label: 'Open item' };
    }
    return { route: '/inventory/items?filter=low-stock', label: 'See low stock' };
  }
  if ((alert.alert_type === 'stockout_risk' || alert.alert_type === 'reorder_warning') && !context.sourcingAllowed) {
    return alert.entity_type === 'variant' && alert.entity_id
      ? { route: `/inventory/items?variant=${encodeURIComponent(alert.entity_id)}`, label: 'Open item' }
      : { route: '/inventory/items?filter=low-stock', label: 'See low stock' };
  }
  return null;
}

/**
 * INV-01: where the first-use stock signal leads when the plan has no
 * forecast. The low-stock list is used only when it shows every item the
 * signal counted; a fast seller can need reordering with more than 3 left.
 */
export function firstUseStockDestination(available: readonly number[]): string {
  return available.every((quantity) => quantity <= LOW_STOCK_MAX) ? '/inventory/items?filter=low-stock' : '/inventory/items';
}

/** One low-stock alert per shop. */
export const lowStockAlertKey = (shopId: number) => `inventory:shop-${shopId}:low_stock`;

/** The fixed low-stock rule on the figures the Items filter uses, so the alert and the list it opens agree. */
export async function readLowStockItems(
  trx: Knex.Transaction,
  shopId: number,
): Promise<Array<{ variantId: string; name: string; available: number }>> {
  const rows: Array<{ id: string; product: string | null; variant: string | null; available: string }> = await trx('inventory_truth as it')
    .join('variants as v', (on) => on.on('v.lasyncro_variant_id', 'it.lasyncro_variant_id').andOn('v.shop_id', 'it.shop_id'))
    .leftJoin('products as p', (on) => on.on('p.lasyncro_product_id', 'v.lasyncro_product_id').andOn('p.shop_id', 'v.shop_id'))
    .leftJoin(releaseCapacityTotals(trx, shopId).as('capacity'), 'capacity.lasyncro_variant_id', 'it.lasyncro_variant_id')
    .where({ 'it.shop_id': shopId, 'v.status': 'active', 'p.product_type': 'physical' })
    .whereRaw('COALESCE(capacity.available, 0) <= ?', [LOW_STOCK_MAX])
    .distinct()
    .select({ id: 'v.lasyncro_variant_id', product: 'p.title', variant: 'v.title' }, trx.raw('COALESCE(capacity.available, 0) AS available'));
  return rows.map((row) => ({
    variantId: row.id,
    name: [row.product, row.variant === 'Default Title' ? null : row.variant].filter(Boolean).join(', ') || 'An item',
    available: Number(row.available),
  }));
}

/**
 * INV-02: Stock Protection advice (reorder now, finish the reorder) belongs to
 * plans with Sourcing. On the other plans the same alert, for an item that is
 * low by the fixed rule, says only that and opens the item. Its `action` stays
 * as the Stock Protection contract has it; items that are not low get nothing.
 * `null` means the shop's low-stock alert already covers the item.
 */
export async function foundationalLowStock(
  trx: Knex.Transaction,
  shopId: number,
  alerts: ReadonlyArray<{ alert_type: string; entity_type?: string | null; entity_id?: string | null; is_active?: boolean }>,
  context: CommercialActionContext,
): Promise<Map<string, { title: string; message: string; itemAction: { route: string; label: string } } | null>> {
  const variantIds = context.sourcingAllowed ? [] : [...new Set(alerts
    .filter((a) => a.alert_type === 'stock_protection' && a.is_active && a.entity_type === 'variant' && a.entity_id)
    .map((a) => a.entity_id!))];
  if (variantIds.length === 0) return new Map();
  const available = sumReleaseCapacityByVariant(await readReleaseCapacity(trx, { shopId, variantIds, lock: 'none' }));
  const recorded: string[] = await trx('inventory_truth').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
    .distinct().pluck('lasyncro_variant_id');
  const alerted = await trx('alerts').where({ shop_id: shopId, alert_key: lowStockAlertKey(shopId), is_active: true }).first('id');
  const covered = new Set(alerted ? (await readLowStockItems(trx, shopId)).map((item) => item.variantId) : []);
  return new Map(recorded.filter((id) => covered.has(id) || (available.get(id) ?? 0) <= LOW_STOCK_MAX).map((id) => [id, covered.has(id) ? null : {
    title: 'Low on stock',
    message: `${available.get(id) ?? 0} available.`,
    itemAction: { route: `/inventory/items?variant=${encodeURIComponent(id)}`, label: 'Open item' },
  }]));
}
