/**
 * D6 (GH-1391) — what an ordinary count may correct while its product has an open stock review.
 *
 * RC04 refuses to correct stock whose unit records, or whose quantity history, a count cannot vouch for. A review can
 * only be settled by counting, so while one is open (and only then) a committed count may also:
 *   quantity  correct stock never tracked by unit, when two independent complete counts agree and nothing moved.
 *   units     correct a shortage of unit-tracked stock. Units with an identity (received, labelled, or ever handled
 *             individually) are retired only when a sealed scan proves them absent. Opening records without one are
 *             interchangeable: the whole set is replaced by as many new records as were counted.
 * Anything else is refused and nothing is written. The stock itself is corrected by commitRecount's one movement.
 */
import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';

import { STOCK_REVIEW_TYPES } from './fulfillmentStockEvidence.service.js';
import { issueReconciledUnits } from './inventoryUnit.service.js';
import { readPhysicalWindow, wherePhysicalMovement } from './recountCorrectionEligibility.service.js';

/** Fixed: movement, receipt and capture ids derive from the recount line through it. */
export const RECOUNT_NAMESPACE = '7f3c9d21-5b84-4a17-9e62-8d0f1a4b6c35';

type CountLine = {
  recount_line_id: string; recount_task_id: string; recount_of_line_id: string | null;
  lasyncro_variant_id: string; location_code: string;
  counted_quantity: number | null; variance: number | null;
  count_method: string | null; scan_count: number | null;
  window_from: Date | null; created_at: Date;
};
type StockUnit = {
  id: string; lasyncro_unit_id: string; recount_line_id: string | null; status: string; source: string;
  identity_unverified: boolean; label_printed_at: Date | null; reprint_count: number | null;
  held_placed_at: Date | null; quarantined_from_location: string | null; quarantined_from_status: string | null;
};
export type CountSettlement =
  | { kind: 'quantity' }
  | { kind: 'units'; retire: StockUnit[]; replace: StockUnit[]; issue: number; explained: number };

export async function hasOpenStockReview(trx: Knex.Transaction, shopId: number, variantId: string): Promise<boolean> {
  return Boolean(await trx('inventory_reconciliation_conflicts')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'open' })
    .whereIn('conflict_type', [...STOCK_REVIEW_TYPES]).first('conflict_id'));
}

/**
 * How this line may be corrected although RC04 refuses it with `refusal`, or the code to refuse it with. Advisory when
 * a decision is made; authoritative inside commitRecount, which holds the unit, stock and product locks.
 */
export async function planReviewedCount(
  trx: Knex.Transaction, shopId: number, line: CountLine, refusal: string,
): Promise<{ settlement: CountSettlement } | { code: string }> {
  if (!await hasOpenStockReview(trx, shopId, line.lasyncro_variant_id)) return { code: refusal };
  const at = { shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id };
  const truth = await trx('inventory_truth').where({ ...at, location_code: line.location_code }).first('on_hand_quantity');
  const onHand = Number(truth?.on_hand_quantity ?? 0);
  const ledger: any = await wherePhysicalMovement(trx('inventory_movements').where({ ...at, location_code: line.location_code }))
    .sum({ quantity: 'quantity_delta' }).first();
  if (onHand < 0 || Number(ledger?.quantity ?? 0) !== onHand) return { code: refusal };
  // The stock moved between the count and now: the count no longer says what is there.
  if (onHand + Number(line.variance) !== Number(line.counted_quantity)) return { code: 'RECOUNT_COUNT_CONTESTED' };
  if (refusal === 'RECOUNT_AGGREGATE_UNVERIFIED') return planQuantity(trx, shopId, line, refusal);

  const units: StockUnit[] = await trx('inventory_units').where({ ...at, current_location_code: line.location_code })
    .orderBy('id').select('id', 'lasyncro_unit_id', 'recount_line_id', 'status', 'source', 'identity_unverified',
      'label_printed_at', 'reprint_count', 'held_placed_at', 'quarantined_from_location', 'quarantined_from_status');
  if (units.length === 0 || Number(line.variance) >= 0) return { code: refusal };
  return planUnits(trx, shopId, line, refusal, units, onHand);
}

async function planQuantity(
  trx: Knex.Transaction, shopId: number, line: CountLine, refusal: string,
): Promise<{ settlement: CountSettlement } | { code: string }> {
  const byQuantity = (l: any) => l.count_method === 'bin_quantity' && Number(l.scan_count ?? 0) === 0;
  if (!byQuantity(line)) return { code: refusal };
  const earlier = await previousCount(trx, shopId, line);
  if (!earlier || !byQuantity(earlier) || Number(earlier.counted_quantity) !== Number(line.counted_quantity)) {
    return { code: 'RECOUNT_SECOND_COUNT_REQUIRED' };
  }
  const moved = await readPhysicalWindow(trx, shopId, line.lasyncro_variant_id, line.location_code,
    earlier.window_from ?? earlier.created_at);
  return moved.movements > 0 ? { code: 'RECOUNT_COUNT_CONTESTED' } : { settlement: { kind: 'quantity' } };
}

/** The last complete count before an owner asked to count again. An operator changing their own entry is the same count. */
async function previousCount(trx: Knex.Transaction, shopId: number, line: CountLine): Promise<any | null> {
  const changed = new Set<string>((await trx('recount_operation_receipts').where({ shop_id: shopId })
    .whereRaw(`request->>'task_id' = ? AND request->'payload'->>'correction' = 'true'`, [line.recount_task_id])
    .select(trx.raw(`result->>'replacement_line_id' AS id`))).map((r: any) => String(r.id)));
  let current: any = line;
  while (current?.recount_of_line_id) {
    const own = changed.has(String(current.recount_line_id));
    current = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_line_id: current.recount_of_line_id }).first('*');
    if (!own) return current?.counted_quantity === null || current?.skip_reason ? null : current ?? null;
  }
  return null;
}

async function planUnits(
  trx: Knex.Transaction, shopId: number, line: CountLine, refusal: string, units: StockUnit[], onHand: number,
): Promise<{ settlement: CountSettlement } | { code: string }> {
  if (units.some((u) => u.status !== 'stowed' || u.held_placed_at || u.quarantined_from_location || u.quarantined_from_status)) {
    return { code: refusal };
  }
  if (units.some((u) => u.identity_unverified) && !await wasPickedByQuantity(trx, shopId, line)) return { code: refusal };
  const explained = units.length - onHand;
  if (explained !== 0 && explained !== await deductedAutomatically(trx, shopId, line)) return { code: refusal };

  const capture = await trx('opening_supplement_identity_captures')
    .where({ shop_id: shopId, recount_line_id: line.recount_line_id }).whereNotNull('sealed_at').first('recount_line_id');
  const scanned = new Set<string>(!capture ? [] : (await trx('opening_supplement_identity_scans')
    .where({ shop_id: shopId, recount_line_id: line.recount_line_id }).pluck('unit_id')).map(String));
  const identified = await identifiedUnits(trx, shopId, line, units);
  for (const id of scanned) identified.add(id);
  if (identified.size > 0 && !capture) return { code: 'RECOUNT_IDENTITY_SCAN_REQUIRED' };

  const here = new Set(units.map((u) => String(u.id)));
  const issue = Number(line.counted_quantity) - scanned.size; // present, but without an identity
  const replace = units.filter((u) => !identified.has(String(u.id)));
  const retire = units.filter((u) => identified.has(String(u.id)) && !scanned.has(String(u.id)));
  if ([...scanned].some((id) => !here.has(id)) || issue < 0
    // An item without a label may be one of the missing units, or none of them.
    || (issue > 0 && (retire.length > 0 || replace.length === 0))) return { code: 'RECOUNT_IDENTITY_AMBIGUOUS' };
  return { settlement: { kind: 'units', retire, replace, issue, explained } };
}

/** A quantity pick at this bin is what leaves the remaining identities unverified. */
async function wasPickedByQuantity(trx: Knex.Transaction, shopId: number, line: CountLine): Promise<boolean> {
  return Boolean(await trx('pick_scan_unit_settlement as s').join('inventory_units as u', function sameUnit() {
    this.on('u.shop_id', 's.shop_id').andOn('u.lasyncro_unit_id', 's.lasyncro_unit_id');
  }).where({ 's.shop_id': shopId, 's.origin_location_code': line.location_code, 'u.lasyncro_variant_id': line.lasyncro_variant_id })
    .first('s.scan_id'));
}

/** Units fulfillments deducted here since the records last equalled the stock: such a deduction leaves the records. */
async function deductedAutomatically(trx: Knex.Transaction, shopId: number, line: CountLine): Promise<number> {
  const bin = () => trx('inventory_movements').where({
    shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code,
  });
  const settled = await bin().where({ reference_type: 'recount_line' }).orderBy('created_at', 'desc').first('created_at');
  const removed: any = await bin().where({ movement_type: 'fulfillment_removal' })
    .modify((q) => { if (settled) q.where('created_at', '>', settled.created_at); }).sum({ quantity: 'quantity_delta' }).first();
  return -Number(removed?.quantity ?? 0);
}

/** Units with a label or a receipt; what an operator can be asked to scan. */
export function whereScannable(query: Knex.QueryBuilder, trx: Knex.Transaction): void {
  query.where((q) => q.whereNotNull('u.label_printed_at').orWhere('u.reprint_count', '>', 0).orWhereExists(function issued() {
    this.select(trx.raw('1')).from('unit_label_issuances as i').whereRaw('i.shop_id = u.shop_id AND i.unit_id = u.id');
  }).orWhereNotNull('u.receive_job_line_id'));
}

/** Units that are more than one of an interchangeable opening set: only an exact scan may settle them. */
async function identifiedUnits(
  trx: Knex.Transaction, shopId: number, line: CountLine, units: StockUnit[],
): Promise<Set<string>> {
  const ids = units.map((u) => String(u.id));
  const labels = units.map((u) => u.lasyncro_unit_id);
  const byLabel = new Map(units.map((u) => [u.lasyncro_unit_id, String(u.id)]));
  const shop = { shop_id: shopId };
  const own = new Set<string>([
    ...(await trx('unit_label_issuances').where(shop).whereIn('unit_id', ids).pluck('unit_id')),
    ...(await trx('inventory_movements').where({ ...shop, reference_type: 'inventory_unit' }).whereIn('reference_id', ids).pluck('reference_id')),
    ...[
      ...(await trx('pick_scan_unit_lineage').where(shop).whereIn('lasyncro_unit_id', labels).pluck('lasyncro_unit_id')),
      ...(await trx('pick_scan_unit_settlement').where({ ...shop, released_reason: 'reverified_present' }).whereIn('lasyncro_unit_id', labels).pluck('lasyncro_unit_id')),
      ...(await trx('problem_bin_custody_events').where(shop).whereIn('lasyncro_unit_id', labels).pluck('lasyncro_unit_id')),
      ...(await trx('free_stow_operations').where(shop).whereRaw(`request->>'lasyncro_unit_id' = ANY(?::text[])`, [labels])
        .select(trx.raw(`request->>'lasyncro_unit_id' AS id`))).map((r: any) => r.id),
    ].map((unit: string) => byLabel.get(unit)!),
  ].map(String));
  // Issued here by a settled opening count, or by an earlier settlement of this kind.
  const origins = new Set<string>((await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function sameTask() {
    this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
  }).where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': line.lasyncro_variant_id, 'l.location_code': line.location_code, 't.status': 'committed' })
    .whereIn('l.recount_line_id', units.map((u) => u.recount_line_id).filter(Boolean) as string[])
    .where((q) => q.where('t.purpose', 'opening_inventory').orWhereExists(function replaced() {
      this.select(trx.raw('1')).from('opening_cohort_supersession_receipts as r')
        .whereRaw('r.shop_id = l.shop_id AND r.recount_line_id = l.recount_line_id');
    })).pluck('l.recount_line_id')).map(String));
  for (const u of units) {
    if (u.source !== 'opening_inventory_reconcile' || !u.recount_line_id || !origins.has(String(u.recount_line_id))
      || u.label_printed_at || Number(u.reprint_count ?? 0) !== 0) own.add(String(u.id));
  }
  return own;
}

/** Write a planned settlement of unit records. The database proves each step again (0288). */
export async function applyUnitSettlement(
  trx: Knex.Transaction, shopId: number, line: CountLine, plan: CountSettlement, operatorId: number, at: Date,
): Promise<void> {
  if (plan.kind !== 'units') return;
  const leave = async (units: StockUnit[], status: 'opening_scan_retired' | 'opening_superseded') => {
    if (units.length === 0) return;
    const written = await trx('inventory_units').where({ shop_id: shopId, status: 'stowed' }).whereIn('id', units.map((u) => u.id))
      .update({ status, current_location_code: null, updated_at: at });
    if (written !== units.length) throw new Error(`[RECOUNT_COMMIT] ${status}: ${written} of ${units.length} units for line ${line.recount_line_id}`);
    await trx('pick_scan_unit_settlement').where({ shop_id: shopId }).whereNull('released_at')
      .whereIn('lasyncro_unit_id', units.map((u) => u.lasyncro_unit_id))
      .update({ released_at: at, released_reason: 'returned_to_stock' });
  };
  await leave(plan.retire, 'opening_scan_retired');
  if (plan.replace.length === 0) return;

  const truth = await trx('inventory_truth').where({
    shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code,
  }).first('updated_at');
  await trx('opening_cohort_supersession_receipts').insert({
    shop_id: shopId, receipt_id: uuidv5(`${line.recount_line_id}:opening_cohort_supersession`, RECOUNT_NAMESPACE),
    recount_line_id: line.recount_line_id, recount_task_id: line.recount_task_id, supplements_task_id: null,
    lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code, operator_id: operatorId,
    original_quantity: plan.replace.length, counted_quantity: plan.issue, explained_quantity: plan.explained,
    cohort_unit_ids: plan.replace.map((u) => u.id), origin_line_ids: [...new Set(plan.replace.map((u) => u.recount_line_id))],
    cohort_fingerprint: uuidv5(plan.replace.map((u) => u.lasyncro_unit_id).sort().join('|'), RECOUNT_NAMESPACE),
    stock_version: truth.updated_at,
  });
  await leave(plan.replace, 'opening_superseded');
  if (plan.issue > 0) {
    await issueReconciledUnits(trx, {
      shopId, recountLineId: line.recount_line_id, lasyncroVariantId: line.lasyncro_variant_id, quantity: plan.issue,
      currentLocationCode: line.location_code, canonicalizedAt: at,
    });
  }
}

/** Open investigations raised by the very count an open review of this product asked for, at this bin (R17). */
export async function ownReviewEscalations(
  trx: Knex.Transaction, shopId: number, variantId: string, locationCode: string, conflictId?: string,
): Promise<string[]> {
  return (await trx('problem_center_tasks as p')
    .join('inventory_recount_lines as l', function escalatedLine() {
      this.on('l.shop_id', 'p.shop_id').andOn('l.recount_line_id', 'p.source_exception_id');
    })
    .join('inventory_reconciliation_conflicts as c', function askedForCount() {
      this.on('c.shop_id', 'l.shop_id').andOn('c.recount_task_id', 'l.recount_task_id').andOn('c.lasyncro_variant_id', 'l.lasyncro_variant_id');
    })
    .where({ 'p.shop_id': shopId, 'p.source': 'count', 'l.lasyncro_variant_id': variantId, 'l.location_code': locationCode, 'c.status': 'open' })
    .whereIn('p.status', ['open', 'investigating']).whereIn('c.conflict_type', [...STOCK_REVIEW_TYPES])
    .modify((q) => { if (conflictId) q.where('c.conflict_id', conflictId); })
    .distinct('l.recount_line_id').pluck('l.recount_line_id')).map(String);
}
