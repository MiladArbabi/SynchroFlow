/**
 * D6 (GH-1391) — comparing a counted product with Shopify when its correction was not sent.
 *
 * A correction that may repeat a reduction Shopify already made is never published. Shopify's quantity can still be
 * wrong, so an owner or admin compares it here. Shopify is only READ: a match closes the correction for good, a
 * difference says what to change in Shopify. No answer is given while anything in progress could make it wrong.
 */
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { resolveShopifyAdminCredentialForConsumer } from '../shopify/shopifyAdminCredentialConsumer.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { awaitsShopifyCheck, orderNotSettled } from './fulfillmentStockEvidence.service.js';
import { RecountRefusal } from './recountCorrectionEligibility.service.js';
import { hasOpenStockReview } from './reviewedCountSettlement.service.js';
import {
  RECOUNT_CORRECTION_SYNCS, readCorrectionPublicationBaseline, type ShopifyRecountCorrectionSyncDeps,
} from './shopifyRecountCorrectionSync.service.js';
import { normalizeShopifyGid } from './shopifyOpeningInventorySnapshot.service.js';

export const SHOPIFY_STOCK_CHECK_QUERY = `
  query shopifyStockCheck($itemId: ID!, $locationId: ID!) {
    inventoryItem(id: $itemId) {
      id
      tracked
      inventoryLevel(locationId: $locationId) {
        isActive
        location { id }
        quantities(names: ["on_hand"]) { name quantity }
      }
    }
  }
`;

export type ShopifyStockCheckWait = 'STOCK_REVIEW_OPEN' | 'ORDER_NOT_SETTLED' | 'SHOPIFY_UPDATE_PENDING' | 'STOCK_IN_MOTION';
export type ShopifyStockCheckResult =
  | { status: 'wait'; reason: ShopifyStockCheckWait }
  | { status: 'matched' | 'different'; shopify_quantity: number; expected_quantity: number; adjustment: number; checked_at: string };

/** Corrections of this product that will never be sent because Shopify may already have made them. */
async function unsentCorrections(trx: Knex.Transaction, shopId: number, variantId: string): Promise<any[]> {
  const unsent: any[] = [];
  for (const row of await trx(RECOUNT_CORRECTION_SYNCS).where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .whereIn('status', ['pending', 'held_no_baseline']).orderBy('created_at').select('*')) {
    if (await awaitsShopifyCheck(trx, shopId, row)) unsent.push(row);
  }
  return unsent;
}

const alertKey = (variantId: string) => `shopify_stock_check:${variantId}`;

/** After a product's last stock review closes: keep the unsent correction visible until Shopify is found to agree. */
export async function raiseShopifyStockCheck(trx: Knex.Transaction, shopId: number, variantId: string): Promise<void> {
  if (await hasOpenStockReview(trx, shopId, variantId)) return;
  const unsent = await unsentCorrections(trx, shopId, variantId);
  if (unsent.length === 0) return;
  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: unsent[unsent.length - 1].recount_line_id }).first('recount_task_id');
  const at = trx.fn.now();
  await trx('alerts').insert({
    shop_id: shopId, alert_key: alertKey(variantId), source: 'reconciliation', alert_type: 'shopify_stock_check', severity: 'warning',
    title: 'Check a counted quantity in Shopify',
    message: 'LaSyncro corrected this stock but did not send the change to Shopify, because Shopify may already have made it. Compare the two quantities.',
    entity_id: line.recount_task_id, entity_type: 'inventory_recount_task', revenue_impact: null, is_active: true,
    category: 'data_trust', audience: 'owner', dismissed_at: null, resolved_at: null, created_at: at, updated_at: at,
  }).onConflict(['shop_id', 'alert_key']).merge(['entity_id', 'is_active', 'dismissed_at', 'resolved_at', 'updated_at']);
}

type Comparison = { itemGid: string; locationGid: string; expected: number; rows: any[]; variantId: string };

/** Everything the comparison rests on, read under the lock the publisher and commitRecount also take. */
async function readComparison(
  trx: Knex.Transaction, shopId: number, recountTaskId: string, recountLineId: string,
): Promise<Comparison | { wait: ShopifyStockCheckWait }> {
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);
  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: recountTaskId, recount_line_id: recountLineId }).first('lasyncro_variant_id');
  if (!line) throw new RecountRefusal('RECOUNT_NOT_FOUND', 'Count line not found');
  const variantId = String(line.lasyncro_variant_id);
  if (await hasOpenStockReview(trx, shopId, variantId)) return { wait: 'STOCK_REVIEW_OPEN' };
  const rows = await unsentCorrections(trx, shopId, variantId);
  if (!rows.some((row) => String(row.recount_line_id) === recountLineId)) {
    throw new RecountRefusal('SHOPIFY_CHECK_NOT_NEEDED', 'This correction does not need a Shopify comparison');
  }

  const baseline = await readCorrectionPublicationBaseline(trx, shopId);
  if (baseline.kind !== 'valid') throw new RecountRefusal('SHOPIFY_CHECK_LOCATION_UNCONFIRMED', baseline.holdReason);
  const generation = await trx('opening_inventory_cutover_generations')
    .where({ shop_id: shopId, generation_id: baseline.generationId }).first('shopify_location_gid');
  const warehouse = await trx('warehouses').where({ shop_id: shopId, warehouse_id: baseline.warehouseId }).first('external_location_id');
  const locationGid = normalizeShopifyGid('Location', generation?.shopify_location_gid);
  const elsewhere = await trx('warehouse_locations').where({ shop_id: shopId })
    .whereIn('location_code', rows.map((row) => row.location_code)).whereNot('warehouse_id', baseline.warehouseId).first('location_code');
  if (!locationGid || locationGid !== normalizeShopifyGid('Location', warehouse?.external_location_id) || elsewhere) {
    throw new RecountRefusal('SHOPIFY_CHECK_LOCATION_UNCONFIRMED', 'The warehouse is not the connected Shopify location');
  }
  const identity = await trx('external_product_identity_map')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, platform: 'shopify' }).first('external_inventory_item_id');
  const itemGid = normalizeShopifyGid('InventoryItem', identity?.external_inventory_item_id);
  if (!itemGid) throw new RecountRefusal('SHOPIFY_CHECK_PRODUCT_NOT_LINKED', 'The product is not linked to a Shopify inventory item');

  const counted = await trx('inventory_recount_lines').where({ shop_id: shopId })
    .whereIn('recount_line_id', rows.map((row) => row.recount_line_id)).max({ at: 'counted_at' }).first();
  if (await orderNotSettled(trx, shopId, variantId, counted!.at as unknown as Date)) return { wait: 'ORDER_NOT_SETTLED' };
  if (await otherUpdatePending(trx, shopId, variantId, rows)) return { wait: 'SHOPIFY_UPDATE_PENDING' };
  if (await cancelledStockInMotion(trx, shopId, variantId)) return { wait: 'STOCK_IN_MOTION' };

  const stock: any = await trx('inventory_truth as t')
    .join('warehouse_locations as l', function sameLocation() {
      this.on('l.shop_id', 't.shop_id').andOn('l.location_code', 't.location_code');
    })
    .where({ 't.shop_id': shopId, 't.lasyncro_variant_id': variantId, 'l.warehouse_id': baseline.warehouseId })
    .sum({ quantity: 't.on_hand_quantity' }).first();
  const expected = Number(stock?.quantity ?? 0) + await pickedNotFulfilled(trx, shopId, variantId);
  return { itemGid, locationGid, expected, rows, variantId };
}

/** A quantity still on its way to Shopify, or possibly already there. */
async function otherUpdatePending(trx: Knex.Transaction, shopId: number, variantId: string, unsent: any[]): Promise<boolean> {
  const unfinished = ['pending', 'blocked_mapping', 'blocked_credential', 'dispatching', 'ambiguous', 'held_expired'];
  return Boolean(await trx(RECOUNT_CORRECTION_SYNCS).where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .whereIn('status', unfinished).whereNotIn('correction_movement_id', unsent.map((row) => row.correction_movement_id))
    .first('correction_movement_id')
    ?? await trx('shopify_recovery_inventory_syncs').where({ shop_id: shopId, lasyncro_variant_id: variantId })
      .whereIn('status', unfinished).first('shop_id'));
}

/** Units picked for an order since cancelled or amended: Shopify has them, LaSyncro's shelves do not yet. */
async function cancelledStockInMotion(trx: Knex.Transaction, shopId: number, variantId: string): Promise<boolean> {
  return Boolean(await trx('stow_tasks')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, trigger: 'order_cancelled_mid_pick' })
    .whereIn('status', ['pending', 'in_progress']).first('stow_task_id')
    ?? await trx('problem_center_tasks').where({ shop_id: shopId, lasyncro_variant_id: variantId })
      .whereIn('exception_type', ['order_cancelled', 'order_amended']).whereIn('status', ['open', 'investigating']).first('problem_task_id'));
}

/** Picked units have left LaSyncro's stock; Shopify keeps them on hand until their fulfillment. */
async function pickedNotFulfilled(trx: Knex.Transaction, shopId: number, variantId: string): Promise<number> {
  const result = await trx.raw(`
    SELECT COALESCE(SUM(GREATEST(0, picked.quantity - COALESCE(sent.quantity, 0))), 0)::int AS quantity
      FROM (SELECT p.lasyncro_line_item_id, i.lasyncro_order_id, SUM(p.quantity_confirmed) AS quantity
              FROM pick_scan_log p JOIN order_line_items i ON i.lasyncro_line_item_id = p.lasyncro_line_item_id
             WHERE p.shop_id = :shopId AND p.status = 'confirmed' AND i.lasyncro_variant_id = :variantId
             GROUP BY 1, 2) picked
      LEFT JOIN order_fulfillment_status s ON s.lasyncro_order_id = picked.lasyncro_order_id
      LEFT JOIN LATERAL (SELECT SUM(f.quantity) AS quantity FROM order_line_shopify_fulfillments f
             WHERE f.shop_id = :shopId AND f.lasyncro_line_item_id = picked.lasyncro_line_item_id
               AND f.fulfillment_status = 'success') sent ON true
     WHERE COALESCE(s.status, 'pending') <> 'cancelled'`, { shopId, variantId });
  return Number(result.rows[0].quantity);
}

const unavailable = (detail: string) => new RecountRefusal('SHOPIFY_CHECK_UNAVAILABLE', detail);

/** Shopify's own on-hand quantity of this item at this location, read now. */
async function readShopifyOnHand(shopId: number, at: Comparison, deps: ShopifyRecountCorrectionSyncDeps): Promise<number> {
  let response: any;
  try {
    const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
    if (credential.kind !== 'READY') throw unavailable(`credential ${credential.kind}`);
    const createClient = deps.createShopifyGraphQLClient ?? ((await import('../shopify/shopifyClient.service.js'))
      .createShopifyGraphQLClient as unknown as NonNullable<ShopifyRecountCorrectionSyncDeps['createShopifyGraphQLClient']>);
    response = await createClient({ accessToken: credential.accessToken, platformShopName: credential.shopDomain, shopId })
      .request(SHOPIFY_STOCK_CHECK_QUERY, { variables: { itemId: at.itemGid, locationId: at.locationGid } });
  } catch (error) {
    // Provider errors can carry credential material: never repeated.
    throw error instanceof RecountRefusal ? error : unavailable('request failed');
  }
  const item = response?.data?.inventoryItem;
  const level = item?.inventoryLevel;
  if (response?.errors || !item || item.id !== at.itemGid) throw unavailable('unrecognised response');
  if (item.tracked !== true || !level || level.isActive !== true || level.location?.id !== at.locationGid) {
    throw new RecountRefusal('SHOPIFY_CHECK_NOT_STOCKED', 'Shopify does not track this product at the connected location');
  }
  const quantity = level.quantities?.find((q: any) => q?.name === 'on_hand')?.quantity;
  if (!Number.isInteger(quantity)) throw unavailable('unrecognised response');
  return quantity;
}

export async function checkShopifyStock(
  input: { shopId: number; recountTaskId: string; recountLineId: string; userId: number },
  deps: ShopifyRecountCorrectionSyncDeps = {},
): Promise<ShopifyStockCheckResult> {
  const { shopId, recountTaskId, recountLineId, userId } = input;
  const read = () => withTenant(shopId, (trx) => readComparison(trx, shopId, recountTaskId, recountLineId));
  const before = await read();
  if ('wait' in before) return { status: 'wait', reason: before.wait };
  const shopifyQuantity = await readShopifyOnHand(shopId, before, deps);

  return withTenant(shopId, async (trx) => {
    // Stock, orders or corrections may have changed while Shopify was asked: then the answer is about something else.
    const now = await readComparison(trx, shopId, recountTaskId, recountLineId);
    if ('wait' in now) return { status: 'wait' as const, reason: now.wait };
    const ids = (c: Comparison) => c.rows.map((row) => row.correction_movement_id).join();
    if (now.expected !== before.expected || now.itemGid !== before.itemGid || now.locationGid !== before.locationGid || ids(now) !== ids(before)) {
      throw new RecountRefusal('SHOPIFY_CHECK_STOCK_CHANGED', 'Stock changed while Shopify was being checked');
    }
    const adjustment = now.expected - shopifyQuantity;
    const result = {
      status: adjustment === 0 ? 'matched' as const : 'different' as const,
      shopify_quantity: shopifyQuantity, expected_quantity: now.expected, adjustment, checked_at: new Date().toISOString(),
    };
    if (adjustment !== 0) return result;
    const at = trx.fn.now();
    const closed = await trx(RECOUNT_CORRECTION_SYNCS).where({ shop_id: shopId })
      .whereIn('correction_movement_id', now.rows.map((row) => row.correction_movement_id))
      .whereIn('status', ['pending', 'held_no_baseline']).whereNull('first_dispatched_at').whereNull('lease_token')
      .update({
        status: 'reconciled', reconciled_at: at, reconciled_by: userId,
        reconciled_shopify_quantity: shopifyQuantity, reconciled_expected_quantity: now.expected,
      });
    if (closed !== now.rows.length) throw new RecountRefusal('SHOPIFY_CHECK_STOCK_CHANGED', 'A correction changed meanwhile');
    await trx('alerts').where({ shop_id: shopId, alert_key: alertKey(now.variantId) }).update({ is_active: false, resolved_at: at, updated_at: at });
    await writeAuditLog(trx, {
      shopId, operatorId: userId, actionType: 'recount_shopify_check', entityType: 'recount_task', entityId: recountTaskId,
      metadata: { recount_line_id: recountLineId, shopify_quantity: shopifyQuantity, expected_quantity: now.expected },
    });
    return result;
  });
}
