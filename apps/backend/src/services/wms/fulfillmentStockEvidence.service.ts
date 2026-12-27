/**
 * D6 (GH-1391) — evidence that a Shopify-fulfilled unit may already have left LaSyncro's stock.
 *
 * A fulfillment can reach LaSyncro long after the unit left. If the stock was counted or written off meanwhile, the
 * unit may already be gone from the ledger, and deducting it again would lose a second one. Shopify's times alone
 * cannot answer this, so the ledger, the counts and the reviews already raised are read as well.
 *
 * While a review is open its units are WITHHELD: an ordinary reservation in the ledger, owned by the review, keeps
 * them from being offered as available. Settling the review releases it.
 */
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import type { Knex } from 'knex';
import { randomUUID } from 'crypto';

import { EFFECTIVE_ORDER_DEMAND_SQL } from '../inventory/effectiveOrderDemand.js';

/** Reviews of units that were NOT deducted: the line's fulfilled quantity must not be deducted later either. */
export const UNDEDUCTED_REVIEW_TYPES = [
  'fulfillment_location_ambiguous',
  'fulfillment_location_not_found',
  'fulfillment_after_stock_count',
] as const;

/** Reviews about where stock is, which counting it answers. Overfulfilment is about the order, not the shelf. */
export const STOCK_REVIEW_TYPES = [
  ...UNDEDUCTED_REVIEW_TYPES,
  'fulfillment_partial_allocation',
  'fulfillment_cancelled_after_removal',
  'refulfilled_after_reconciliation',
] as const;

const REVIEW_HOLD_REFERENCE = 'inventory_reconciliation_conflict';

export type ReviewCandidate = {
  location_code: string;
  on_hand_quantity: number | string;
  /** Units missing from this bin since the order was placed, which this review accounts for. */
  unexplained_loss?: number;
};

export function reviewCandidates(value: unknown): ReviewCandidate[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.filter((c) => typeof c?.location_code === 'string' && c.location_code) : [];
}

/**
 * Wait for counts of these products that are being recorded or committed right now, and hold off new ones, so the
 * evidence below is final. Taken before any other stock or status row: commitRecount locks its task first too.
 */
export async function lockStockCounts(trx: Knex.Transaction, shopId: number, variantIds: readonly string[]): Promise<void> {
  if (variantIds.length === 0) return;
  await trx('inventory_recount_tasks as t')
    .where('t.shop_id', shopId)
    .whereNotIn('t.status', ['committed', 'cancelled'])
    .whereExists(function countsTheseProducts() {
      this.select(trx.raw('1')).from('inventory_recount_lines as l')
        .whereRaw('l.recount_task_id = t.recount_task_id AND l.shop_id = t.shop_id')
        .whereIn('l.lasyncro_variant_id', [...variantIds]);
    })
    .orderBy('t.recount_task_id')
    .forShare()
    .select('t.recount_task_id');
}

/** Units of this line under, or settled by, a review; reviews of fulfillments Shopify has since withdrawn excluded. */
export async function reviewedLineUnits(
  trx: Knex.Transaction, shopId: number, lineItemId: string,
): Promise<{ undeducted: number; partial: number }> {
  const rows = await trx('inventory_reconciliation_conflicts as c')
    .where({ 'c.shop_id': shopId, 'c.lasyncro_line_item_id': lineItemId })
    .whereNot('c.status', 'dismissed')
    .whereIn('c.conflict_type', [...UNDEDUCTED_REVIEW_TYPES, 'fulfillment_partial_allocation'])
    .modify(whereNotWithdrawn, trx)
    .select('c.conflict_type', 'c.quantity');
  const sum = (partial: boolean): number[] => rows
    .filter((r: any) => (r.conflict_type === 'fulfillment_partial_allocation') === partial)
    .map((r: any) => Number(r.quantity));
  // Every partial review states the whole remaining quantity, so they do not add up.
  return { undeducted: sum(false).reduce((n: number, q: number) => n + q, 0), partial: Math.max(0, ...sum(true)) };
}

function whereNotWithdrawn(query: Knex.QueryBuilder, trx: Knex.Transaction): void {
  query.whereNotExists(function withdrawn() {
    this.select(trx.raw('1')).from('domain_events as e')
      .join('order_line_shopify_fulfillments as f', function sameFulfillment() {
        this.on('f.shop_id', 'e.shop_id')
          .andOn('f.shopify_fulfillment_id', trx.raw(`regexp_replace(e.event_payload->>'id', '^.*/', '')`) as any);
      })
      .whereRaw('e.id = c.source_domain_event_id AND e.shop_id = c.shop_id')
      .whereRaw('f.lasyncro_line_item_id = c.lasyncro_line_item_id')
      .whereIn('f.fulfillment_status', ['cancelled', 'error', 'failure']);
  });
}

/**
 * When the units of this event could first have left. Shopify's creation time of the fulfillment; when the line still
 * has units of other fulfillments to account for, the earliest of theirs. Null when Shopify gave no such time.
 */
export async function earliestFulfillmentTime(
  trx: Knex.Transaction, shopId: number, lineItemId: string,
): Promise<Date | null> {
  const rows = await trx('order_line_shopify_fulfillments as f')
    .join('domain_events as e', 'e.id', 'f.source_domain_event_id')
    .where({ 'f.shop_id': shopId, 'f.lasyncro_line_item_id': lineItemId, 'f.fulfillment_status': 'success' })
    .select(trx.raw(`e.event_payload->>'created_at' AS created_at`));
  const times = rows.map((r: any) => Date.parse(r.created_at ?? ''));
  return times.length === 0 || times.some(Number.isNaN) ? null : new Date(Math.min(...times));
}

/** Units of this line that left before the opening stock was taken over: it never included them. */
export async function unitsFulfilledBefore(
  trx: Knex.Transaction, shopId: number, lineItemId: string, baselineAt: Date,
): Promise<number> {
  const rows: any[] = await trx('order_line_shopify_fulfillments as f')
    .leftJoin('domain_events as e', 'e.id', 'f.source_domain_event_id')
    .where({ 'f.shop_id': shopId, 'f.lasyncro_line_item_id': lineItemId, 'f.fulfillment_status': 'success' })
    .select('f.quantity', 'f.source_event_time', trx.raw(`e.event_payload->>'created_at' AS created_at`));
  return rows.reduce((units: number, row) => {
    const created = Date.parse(row.created_at ?? '');
    const left = Math.min(+new Date(row.source_event_time), Number.isNaN(created) ? Infinity : created);
    return left < baselineAt.getTime() ? units + Number(row.quantity) : units;
  }, 0);
}

export type StockLoss = { location_code: string; quantity: number };

/**
 * Units of this product missing since the order was placed that nothing explains: corrections and write-offs, net per
 * bin, less the losses other reviews already named when they were raised. Any of them may be this order's unit,
 * whatever bin it was in and whenever Shopify says it was fulfilled. That includes a shortage the count that settled
 * another review found: the count proves how much is left, never whose unit left.
 */
export async function unexplainedLosses(
  trx: Knex.Transaction, shopId: number, variantId: string, orderPlacedAt: Date,
): Promise<StockLoss[]> {
  const movements: Array<{ location_code: string; quantity: number; at: number }> = (await trx('inventory_movements')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .where('created_at', '>=', orderPlacedAt)
    .where((q) => q.where('movement_type', 'shrinkage').orWhere((c) => c
      .where('movement_type', 'reconciliation_correction')
      .whereRaw(`COALESCE(reference_type, '') NOT IN ('canonical_repair', 'inventory_movement')`)))
    .select('location_code', 'quantity_delta', 'created_at'))
    .map((m: any) => ({ location_code: String(m.location_code), quantity: Number(m.quantity_delta), at: +new Date(m.created_at) }));
  const net = new Map<string, number>();
  for (const m of movements) net.set(m.location_code, (net.get(m.location_code) ?? 0) - m.quantity);
  const losses = [...net].filter(([, quantity]) => quantity > 0).sort(([a], [b]) => a.localeCompare(b));
  if (losses.length === 0) return [];

  const reviews = await trx('inventory_reconciliation_conflicts as c')
    .join('orders as o', 'o.lasyncro_order_id', 'c.lasyncro_order_id')
    .join('problem_center_tasks as p', function reviewTask() {
      this.on('p.shop_id', 'c.shop_id').andOn('p.source_exception_id', 'c.conflict_id').andOnVal('p.source', '=', 'reconciliation');
    })
    .where({ 'c.shop_id': shopId, 'c.lasyncro_variant_id': variantId })
    .whereNot('c.status', 'dismissed')
    .whereIn('c.conflict_type', [...UNDEDUCTED_REVIEW_TYPES])
    .modify(whereNotWithdrawn, trx)
    .select('c.candidate_locations', 'c.resolved_at', 'o.order_created_at', 'p.created_at as raised_at');
  let explained = 0;
  for (const review of reviews) {
    const units = reviewCandidates(review.candidate_locations).reduce((n, c) => n + Number(c.unexplained_loss ?? 0), 0);
    // A review explains only losses it could have known: between its order and its own last word.
    const from = Math.max(+new Date(review.order_created_at), +orderPlacedAt);
    const to = +new Date(review.resolved_at ?? review.raised_at);
    const known = movements.filter((m) => m.quantity < 0 && m.at >= from && m.at <= to).reduce((n, m) => n - m.quantity, 0);
    explained += Math.min(units, known);
  }
  return losses.flatMap(([location_code, missing]) => {
    const quantity = missing - Math.min(missing, explained);
    explained -= missing - quantity;
    return quantity > 0 ? [{ location_code, quantity }] : [];
  });
}

/** Which of these bins were counted after the unit could have left, whatever the count found and committed or not. */
export async function binsCountedSince(
  trx: Knex.Transaction, shopId: number, variantId: string, locationCodes: readonly string[], since: Date,
): Promise<string[]> {
  if (locationCodes.length === 0) return [];
  return trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', function sameTask() {
      this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
    })
    .where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': variantId })
    .whereIn('l.location_code', [...locationCodes])
    .whereNot('t.status', 'cancelled')
    .whereNotNull('l.counted_quantity').whereNull('l.skip_reason')
    .where('l.counted_at', '>=', since)
    .whereNotExists(function counted_again() {
      this.select(trx.raw('1')).from('inventory_recount_lines as n')
        .whereRaw('n.shop_id = l.shop_id AND n.recount_of_line_id = l.recount_line_id');
    })
    .distinct().orderBy('l.location_code').pluck('l.location_code');
}

// ── publishing a correction to Shopify ───────────────────────────────────────

/**
 * Shopify already lowered its available quantity when an order was placed. A count that finds such an order's unit
 * missing must not lower it again, so a correction is held when it may be about a fulfillment under review.
 */
export async function correctionIsUnderReview(
  trx: Knex.Transaction, shopId: number, variantId: string, recountLineId: string,
): Promise<boolean> {
  return Boolean(await trx('inventory_reconciliation_conflicts as c')
    .join('inventory_recount_lines as l', 'l.shop_id', 'c.shop_id')
    .where({ 'c.shop_id': shopId, 'c.lasyncro_variant_id': variantId, 'l.recount_line_id': recountLineId })
    .whereIn('c.conflict_type', [...STOCK_REVIEW_TYPES])
    .where((q) => q.where('c.status', 'open').orWhereRaw('c.resolved_at >= l.counted_at'))
    .first('c.conflict_id'));
}

/**
 * Why a reduction may repeat one Shopify already made, or null when it cannot. A missing unit may belong to any order
 * placed before the count whose units LaSyncro neither picked nor knows to be fulfilled. Until those orders are
 * settled the reduction waits; if one of them ends in a review, it is never published automatically.
 */
export async function reductionMayRepeat(
  trx: Knex.Transaction, shopId: number, variantId: string, recountLineId: string,
): Promise<'FULFILLMENT_REVIEW' | 'ORDER_NOT_SETTLED' | null> {
  const line = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_line_id: recountLineId }).first('counted_at');
  const reviewed = await trx('inventory_reconciliation_conflicts as c')
    .join('orders as o', 'o.lasyncro_order_id', 'c.lasyncro_order_id')
    .where({ 'c.shop_id': shopId, 'c.lasyncro_variant_id': variantId })
    .whereIn('c.conflict_type', [...UNDEDUCTED_REVIEW_TYPES])
    .whereRaw('LEAST(o.order_created_at, o.created_at) <= ?', [line.counted_at])
    .where((q) => q.where('c.status', 'open').orWhere('c.resolved_at', '>=', line.counted_at))
    .first('c.conflict_id');
  if (reviewed) return 'FULFILLMENT_REVIEW';
  return await orderNotSettled(trx, shopId, variantId, line.counted_at) ? 'ORDER_NOT_SETTLED' : null;
}

/** This correction will not be sent because Shopify may already have made it: only comparing the two can close it. */
export async function awaitsShopifyCheck(trx: Knex.Transaction, shopId: number, sync: any): Promise<boolean> {
  if (sync.first_dispatched_at || sync.lease_token) return false;
  if (sync.status === 'held_no_baseline') return sync.hold_reason === 'FULFILLMENT_REVIEW';
  return sync.status === 'pending' && Number(sync.quantity_delta) < 0
    && await reductionMayRepeat(trx, shopId, sync.lasyncro_variant_id, sync.recount_line_id) === 'FULFILLMENT_REVIEW';
}

/** An order for this product placed by `at` has units LaSyncro neither picked nor knows to be fulfilled. */
export async function orderNotSettled(
  trx: Knex.Transaction, shopId: number, variantId: string, at: Date,
): Promise<boolean> {
  // An order or fulfillment already received but not projected yet is not visible below.
  const unprojected = await trx('domain_events').where({ shop_id: shopId }).whereLike('event_type', 'orders/%')
    .whereRaw(`id > COALESCE((SELECT last_processed_event_id FROM projection_cursors WHERE projection_name = 'orders_projection'), 0)`)
    .first('id');
  if (unprojected) return true;
  const open = await trx('order_revenue_units as oru')
    .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
    .leftJoin('order_fulfillment_status as s', 's.lasyncro_order_id', 'o.lasyncro_order_id')
    .where({ 'o.shop_id': shopId, 'oru.lasyncro_variant_id': variantId })
    .whereRaw('LEAST(o.order_created_at, o.created_at) <= ?', [at])
    .whereRaw(`COALESCE(s.status, 'pending') <> 'cancelled'`)
    .groupBy('oru.lasyncro_order_id')
    .havingRaw(`SUM(${EFFECTIVE_ORDER_DEMAND_SQL}) > COALESCE((
      SELECT SUM(p.quantity_confirmed) FROM pick_scan_log p JOIN order_line_items i ON i.lasyncro_line_item_id = p.lasyncro_line_item_id
      WHERE p.shop_id = ? AND p.status = 'confirmed' AND i.lasyncro_order_id = oru.lasyncro_order_id AND i.lasyncro_variant_id = ?), 0)`,
    [shopId, variantId])
    .first('oru.lasyncro_order_id');
  return Boolean(open);
}

// ── withheld units ───────────────────────────────────────────────────────────

/** Keep a review's units from being offered, as far as its bins have any that are free. */
export async function withholdReviewedStock(
  trx: Knex.Transaction,
  input: { shopId: number; conflictId: string; variantId: string; quantity: number; locationCodes: readonly string[] },
): Promise<void> {
  const { shopId, conflictId, variantId } = input;
  if (input.locationCodes.length === 0) return;
  const stock = await trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId }).whereIn('location_code', [...input.locationCodes])
    .where('available_quantity', '>', 0).orderBy('location_code').forUpdate().select('location_code', 'available_quantity');
  let remaining = input.quantity;
  for (const row of stock) {
    const quantity = Math.min(remaining, Number(row.available_quantity));
    if (quantity <= 0) break;
    await writeHold(trx, { shopId, conflictId, variantId, locationCode: row.location_code, quantity });
    remaining -= quantity;
  }
}

/** The review is settled: its units are ordinary stock again, as counted. */
export async function releaseReviewedStock(trx: Knex.Transaction, shopId: number, conflictId: string): Promise<void> {
  const held = await reviewHolds(trx, shopId).where('reference_id', conflictId)
    .groupBy('lasyncro_variant_id', 'location_code').orderBy('location_code')
    .select('lasyncro_variant_id', 'location_code', trx.raw('SUM(quantity_delta)::int AS quantity'));
  for (const row of held as any[]) {
    if (Number(row.quantity) <= 0) continue;
    await writeHold(trx, {
      shopId, conflictId, variantId: row.lasyncro_variant_id, locationCode: row.location_code, quantity: -Number(row.quantity),
    });
  }
  // The units can be picked again: waiting orders are checked by the shop job.
  if ((held as any[]).some((row) => Number(row.quantity) > 0)) await enqueueShopSnapshotJob(trx, shopId);
}

/** Units reviews withhold at one bin: part of its reserved quantity, but nobody is picking them. */
export async function withheldAt(trx: Knex.Transaction, shopId: number, variantId: string, locationCode: string): Promise<number> {
  const row: any = await reviewHolds(trx, shopId).where({ lasyncro_variant_id: variantId, location_code: locationCode })
    .sum({ quantity: 'quantity_delta' }).first();
  return Number(row?.quantity ?? 0);
}

const reviewHolds = (trx: Knex.Transaction, shopId: number) => trx('inventory_movements')
  .where({ shop_id: shopId, reference_type: REVIEW_HOLD_REFERENCE })
  .whereIn('movement_type', ['reservation_hold', 'reservation_release']);

async function writeHold(
  trx: Knex.Transaction,
  h: { shopId: number; conflictId: string; variantId: string; locationCode: string; quantity: number },
): Promise<void> {
  const now = new Date();
  const inserted = await trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: randomUUID(), shop_id: h.shopId, lasyncro_variant_id: h.variantId,
    movement_type: h.quantity > 0 ? 'reservation_hold' : 'reservation_release', quantity_delta: h.quantity,
    location_code: h.locationCode, reference_type: REVIEW_HOLD_REFERENCE, reference_id: h.conflictId,
    platform: 'wms', occurred_at: now, operator_id: null, triggered_by: 'fulfillment_review',
  })
    .onConflict(['shop_id', 'reference_type', 'reference_id', 'lasyncro_variant_id', 'location_code', 'movement_type'])
    .ignore().returning('lasyncro_inventory_movement_id');
  if (inserted.length === 0) return;
  await trx('inventory_truth')
    .where({ shop_id: h.shopId, lasyncro_variant_id: h.variantId, location_code: h.locationCode })
    .update({
      reserved_quantity: trx.raw('GREATEST(0, reserved_quantity + ?)', [h.quantity]),
      available_quantity: trx.raw('GREATEST(0, on_hand_quantity - GREATEST(0, reserved_quantity + ?))', [h.quantity]),
      last_evaluated_at: now, updated_at: now,
    });
}
