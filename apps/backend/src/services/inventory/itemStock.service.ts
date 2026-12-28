import type { Knex } from 'knex';
import { readWaitingOrders } from './effectiveOrderDemand.js';
import { readStockPositions, type StockPosition, type StockViewer } from './stockSupply.service.js';
import { RECOUNT_PROTECTED_ZONE_TYPES } from '../wms/inventoryRecount.service.js';

/**
 * INV-02: one item's stock, for the item panel. Read-only. Figures and action
 * come from readStockPositions, the same read the order uses, so the two can
 * never disagree.
 */

export type ItemStock = StockPosition & {
  variantId: string;
  identity: { productTitle: string | null; variantTitle: string | null; sku: string | null; imageUrl: string | null };
  /** Orders that make up `supply.needed`, oldest first. */
  waitingOrders: Array<{ orderId: string; reference: string; needed: number }>;
  /** INV-04B: purchasing.sourcing, for owners and admins. Absent otherwise. */
  canChooseSupplier?: true;
  /** Only for an item with no recorded stock: bins where a found item can be counted. */
  countBins?: string[];
};

export async function readItemStock(
  trx: Knex.Transaction,
  input: { shopId: number; variantId: string; orderId?: string; viewer: StockViewer },
): Promise<ItemStock | null> {
  const { shopId, variantId, viewer } = input;
  const variant = await trx('variants as v')
    .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .where({ 'v.shop_id': shopId, 'v.lasyncro_variant_id': variantId })
    .first('v.title as variant_title', 'v.sku', 'v.image_url', 'p.title as product_title');
  if (!variant) return null;

  const waiting = (await readWaitingOrders(trx, shopId, [variantId])).get(variantId)?.orders ?? [];
  const orderNeed = waiting.find((o) => o.orderId === input.orderId)?.needed ?? 0;

  const position = (await readStockPositions(trx, {
    shopId, variantIds: [variantId], viewer,
    // An order that is not waiting for this item gives no order context.
    orderId: orderNeed > 0 ? input.orderId : undefined, orderNeed: new Map([[variantId, orderNeed]]),
  })).get(variantId)!;

  return {
    variantId,
    identity: {
      productTitle: variant.product_title ?? null, variantTitle: variant.variant_title ?? null,
      sku: variant.sku ?? null, imageUrl: variant.image_url ?? null,
    },
    ...position,
    ...(viewer.canPurchase && viewer.canPlan ? { canChooseSupplier: true as const } : {}),
    waitingOrders: waiting.map(({ orderId, reference, needed }) => ({ orderId, reference, needed })),
    ...(position.stockRecord?.type === 'count_in_bin' ? { countBins: await readCountBins(trx, shopId) } : {}),
  };
}

/** Where createRecountTask accepts a count: active, default warehouse, outside Problem Bins and quarantine. */
async function readCountBins(trx: Knex.Transaction, shopId: number): Promise<string[]> {
  const places: Array<{ location_code: string; type: string }> = await trx('warehouse_locations as wl')
    .join('warehouses as w', 'w.warehouse_id', 'wl.warehouse_id')
    .where({ 'wl.shop_id': shopId, 'w.shop_id': shopId, 'w.is_default': true, 'wl.active': true })
    .where((q) => { q.whereNull('wl.zone_type').orWhereNotIn('wl.zone_type', [...RECOUNT_PROTECTED_ZONE_TYPES]); })
    .orderBy('wl.location_code')
    .select('wl.location_code', 'wl.type');
  const bins = places.filter((place) => place.type === 'bin');
  // A shop without bins keeps its stock at the warehouse itself.
  return (bins.length > 0 ? bins : places).map((place) => place.location_code);
}
