// apps/backend/src/services/wms/recountCorrectionEligibility.service.ts
import type { Knex } from 'knex';

import { withheldAt } from './fulfillmentStockEvidence.service.js';

/**
 * SF-SCAN-ACT-01 RC04-A — recount correction eligibility.
 *
 * Pure decision rules (exported for DB-free verification) plus the narrow
 * evidence readers recount review/commit need. Writes nothing.
 *
 * PHYSICAL WINDOW (F23). A count is compared with expected stock moved only by
 * PHYSICAL ledger activity — exactly the on-hand classes of
 * rebuildInventoryProjection.ts. Reservations, economic sales and bookkeeping
 * compensators move no units and are excluded. Contested means "any physical
 * movement in the window", counted by rows, so offsetting legs that net to zero
 * still contest the count.
 *
 * REPRESENTATION (OD2). A direct correction needs POSITIVELY verified
 * aggregate-only stock: a separate committed physical-count anchor, verified
 * against its window, ledger and current stock, plus queries over every
 * labelled-unit writer. The selected method or an empty LSU query is no proof.
 */

export class RecountRefusal extends Error {
  constructor(
    readonly code: string,
    detail: string,
    readonly lines: { recount_line_id: string; code: string }[] = [],
  ) {
    super(`[RECOUNT] ${code}: ${detail}`);
    this.name = 'RecountRefusal';
  }
}

/** Projection on-hand classes (rebuildInventoryProjection.ts, physical CASE). */
export function wherePhysicalMovement(qb: Knex.QueryBuilder): Knex.QueryBuilder {
  return qb.where((q) => {
    q.whereIn('movement_type', [
      'inbound_purchase', 'refund_return', 'manual_adjustment', 'opening_balance',
      'opening_inventory_reconcile', 'location_transfer',
      'pick_removal', 'fulfillment_removal', 'damage', 'shrinkage',
    ])
      .orWhere((s) => s.where('movement_type', 'sale').where('triggered_by', 'pick_scan'))
      .orWhere((s) => s.where('movement_type', 'reconciliation_correction')
        .whereRaw("COALESCE(reference_type, '') <> 'canonical_repair'")
        .whereRaw("NOT (COALESCE(triggered_by, '') = 'inv_sale_backfill_01' AND reference_type = 'inventory_movement')"));
  });
}

export interface PhysicalWindow { delta: number; movements: number }

/**
 * Physical activity at (variant, location) from `from` (inclusive), optionally
 * up to `to` (inclusive). A movement belongs to the window when it OCCURRED or
 * was RECORDED inside it, so a late back-dated write still contests the count.
 */
export async function readPhysicalWindow(
  trx: Knex.Transaction,
  shopId: number,
  variantId: string,
  locationCode: string,
  from: Date | string,
  to?: Date | string | null,
): Promise<PhysicalWindow> {
  const query = trx('inventory_movements')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode })
    .where((q) => {
      q.where((s) => {
        s.where('occurred_at', '>=', from);
        if (to) s.where('occurred_at', '<=', to);
      }).orWhere((s) => {
        s.where('created_at', '>=', from);
        if (to) s.where('created_at', '<=', to);
      });
    });
  wherePhysicalMovement(query);
  const row: any = await query
    .select(trx.raw('COALESCE(SUM(quantity_delta), 0)::bigint AS delta'), trx.raw('COUNT(*)::int AS movements'))
    .first();
  return { delta: Number(row?.delta ?? 0), movements: Number(row?.movements ?? 0) };
}

export type WindowState = 'clean' | 'physical_activity' | 'legacy_window_mismatch' | 'window_unverified';

/**
 * Clarification 4: a count recorded under the previous all-movement window
 * semantics must not silently turn clean. A stored delta that disagrees with
 * the physical recomputation, or a missing one, is not clean.
 */
export function assessWindow(input: {
  counted: boolean;
  storedWindowDelta: number | string | null;
  physical: PhysicalWindow | null;
}): { contested: boolean; state: WindowState } {
  if (!input.counted) return { contested: false, state: 'clean' };
  if (input.storedWindowDelta === null || input.storedWindowDelta === undefined || !input.physical) {
    return { contested: true, state: 'window_unverified' };
  }
  if (Number(input.storedWindowDelta) !== input.physical.delta) {
    return { contested: true, state: 'legacy_window_mismatch' };
  }
  if (input.physical.movements > 0) return { contested: true, state: 'physical_activity' };
  return { contested: false, state: 'clean' };
}

export interface LineFacts {
  counted: boolean;
  skipped: boolean;
  variance: number;
  countedQuantity: number | null;
  contested: boolean;
  varianceReason: string | null;
  escalated: boolean;
  superseded: boolean;
}

export type Disposition = 'escalated' | 'accepted' | 'acknowledged' | 'recounted' | null;

export function isUnresolvedLine(f: LineFacts): boolean {
  return !f.superseded && !f.escalated && !f.counted && !f.skipped;
}

export function requiresDisposition(f: LineFacts): boolean {
  if (f.superseded || f.escalated) return false;
  return f.skipped || (f.counted && (f.variance !== 0 || f.contested));
}

export function dispositionOf(f: LineFacts): Disposition {
  if (f.superseded) return 'recounted';
  if (f.escalated) return 'escalated';
  if (f.varianceReason) return f.skipped ? 'acknowledged' : 'accepted';
  return null;
}

export type ReviewDecision = 'accept' | 'recount' | 'escalate';

/**
 * Explicit disposition rules (design §2). Returns a refusal code or, for
 * escalate, the Problem Center quantity — never a fabricated one.
 */
export function decideReview(
  f: LineFacts,
  decision: ReviewDecision,
): { ok: true; escalateQuantity?: number } | { ok: false; code: string } {
  if (f.superseded) return { ok: false, code: 'RECOUNT_LINE_SUPERSEDED' };
  if (f.escalated) return { ok: false, code: 'RECOUNT_LINE_ESCALATED' };
  if (!requiresDisposition(f)) return { ok: false, code: 'RECOUNT_LINE_NO_DISCREPANCY' };
  if (decision === 'recount') return { ok: true };
  if (decision === 'accept') {
    if (f.skipped) return { ok: true };
    if (f.contested) return { ok: false, code: 'RECOUNT_COUNT_CONTESTED' };
    return { ok: true };
  }
  if (f.skipped) return { ok: false, code: 'RECOUNT_SKIPPED_LINE_NOT_ESCALATABLE' };
  if (f.variance !== 0) return { ok: true, escalateQuantity: Math.abs(f.variance) };
  if (f.contested && (f.countedQuantity ?? 0) > 0) return { ok: true, escalateQuantity: Number(f.countedQuantity) };
  return { ok: false, code: 'RECOUNT_ESCALATION_NOTHING_TO_INVESTIGATE' };
}

export type RepresentationClass = 'quantity_managed' | 'exact_labelled' | 'mixed_uncertain' | 'aggregate_unverified';

export interface RepresentationEvidence {
  unitsHere: { status: string; identity_unverified: boolean | null; held_placed_at: unknown; quarantined_from_location: unknown }[];
  labelledFootprint: boolean;
  /** Separate persisted authority; never supplied by the counting client. */
  aggregateVerified: boolean;
  onHand: number;
  countMethod: string | null;
  scanCount: number | null;
}

export function classifyRepresentation(e: RepresentationEvidence): { class: RepresentationClass; code: string | null } {
  if (e.unitsHere.length > 0) {
    const exact = e.unitsHere.length === e.onHand && e.unitsHere.every((u) =>
      u.status === 'stowed' && u.identity_unverified === false && u.held_placed_at == null && u.quarantined_from_location == null);
    return exact
      ? { class: 'exact_labelled', code: 'RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED' }
      : { class: 'mixed_uncertain', code: 'RECOUNT_REPRESENTATION_UNCERTAIN' };
  }
  if (e.labelledFootprint || !Number.isInteger(e.onHand) || e.onHand < 0) {
    return { class: 'mixed_uncertain', code: 'RECOUNT_REPRESENTATION_UNCERTAIN' };
  }
  if (e.aggregateVerified && e.countMethod === 'bin_quantity' && (e.scanCount === null || e.scanCount === 0)) {
    return { class: 'quantity_managed', code: null };
  }
  return { class: 'aggregate_unverified', code: 'RECOUNT_AGGREGATE_UNVERIFIED' };
}

export interface CustodyEvidence { activeStowTasks: number; reserved: number; committed: number; openProblemTasks: number }

export function custodyBlocker(e: CustodyEvidence): string | null {
  if (e.activeStowTasks > 0) return 'RECOUNT_CUSTODY_ACTIVE_STOW';
  if (e.reserved > 0 || e.committed > 0) return 'RECOUNT_CUSTODY_ACTIVE_PICK';
  if (e.openProblemTasks > 0) return 'RECOUNT_CUSTODY_ACTIVE_PROBLEM';
  return null;
}

/** Free Stow's positive identity predicates: any writer that creates labelled units. */
export async function readLabelledFootprint(
  trx: Knex.Transaction, shopId: number, variantId: string,
  /**
   * GH-1372: lines of the count being settled are evidence ABOUT this bin, not
   * prior labelled history of it. Counting them would make every measured line
   * its own footprint and refuse the settlement it belongs to.
   */
  excludeRecountLineIds: readonly string[] = [],
): Promise<boolean> {
  const openingLines = trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function joinTask() {
    this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
  }).where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': variantId, 't.purpose': 'opening_inventory' })
    .where('l.counted_quantity', '>', 0);
  if (excludeRecountLineIds.length > 0) {
    openingLines.whereNotIn('l.recount_line_id', [...excludeRecountLineIds]);
  }
  return Boolean(
    await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first('id')
    || await trx('receive_job_lines').where({ shop_id: shopId, lasyncro_variant_id: variantId }).where('quantity_accepted', '>', 0).first('receive_job_line_id')
    || await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variantId, reference_type: 'inventory_unit' }).first('lasyncro_inventory_movement_id')
    || await openingLines.first('l.recount_line_id'),
  );
}

/**
 * Reuse the committed aggregate-count authority used by Free Stow, independently
 * of THIS line's method. Conservatively require a clean, unchanged anchor:
 * changed or unproven history needs a fresh clean count or investigation.
 * Called again by commit after its variant insertion fence and truth locks.
 */
async function readAggregateCountProof(
  trx: Knex.Transaction, shopId: number,
  line: { lasyncro_variant_id: string; location_code: string }, onHand: number,
): Promise<boolean> {
  const anchor = await trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', function () {
      this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
    })
    .where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': line.lasyncro_variant_id,
      'l.location_code': line.location_code, 't.purpose': 'cycle_count', 't.status': 'committed' })
    .whereNotNull('l.counted_at').whereNotNull('t.committed_at')
    .orderBy('t.committed_at', 'desc').orderBy('l.counted_at', 'desc')
    .first('l.*', 't.committed_at');
  if (!anchor || anchor.count_method !== 'bin_quantity' || anchor.skip_reason != null
    || Number(anchor.scan_count ?? 0) !== 0 || anchor.variance == null || Number(anchor.variance) !== 0
    || anchor.window_delta == null || Number(anchor.window_delta) !== 0
    || !anchor.window_from || !anchor.window_computed_at
    || anchor.counted_quantity == null || !Number.isInteger(Number(anchor.counted_quantity)) || Number(anchor.counted_quantity) < 0
    || Number(anchor.counted_quantity) !== Number(anchor.expected_quantity)
    || Number(anchor.counted_quantity) !== onHand
    || new Date(anchor.window_computed_at).getTime() > new Date(anchor.committed_at).getTime()) return false;
  if (await trx('inventory_recount_lines').where({ shop_id: shopId, recount_of_line_id: anchor.recount_line_id }).first('recount_line_id')
    || await trx('problem_center_tasks').where({ shop_id: shopId, source: 'count', source_exception_id: anchor.recount_line_id }).first('problem_task_id')) return false;
  const window = await readPhysicalWindow(trx, shopId, line.lasyncro_variant_id, line.location_code,
    anchor.window_from, anchor.window_computed_at);
  if (assessWindow({ counted: true, storedWindowDelta: anchor.window_delta, physical: window }).contested) return false;
  // Include the gap between observing and committing the anchor, and late writes.
  const later = await readPhysicalWindow(trx, shopId, line.lasyncro_variant_id, line.location_code, anchor.window_computed_at);
  if (later.movements !== 0) return false;
  const ledger = trx('inventory_movements').where({ shop_id: shopId,
    lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code });
  const total: any = await wherePhysicalMovement(ledger).sum({ quantity: 'quantity_delta' }).first();
  return Number(total?.quantity ?? 0) === onHand;
}

export async function readRepresentationEvidence(
  trx: Knex.Transaction,
  shopId: number,
  line: { lasyncro_variant_id: string; location_code: string; count_method: string | null; scan_count: number | null },
  excludeRecountLineIds: readonly string[] = [],
): Promise<RepresentationEvidence> {
  const unitsHere = await trx('inventory_units')
    .where({ shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, current_location_code: line.location_code })
    .select('status', 'identity_unverified', 'held_placed_at', 'quarantined_from_location');
  const truth: any = await trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code })
    .first('on_hand_quantity');
  return {
    unitsHere,
    aggregateVerified: await readAggregateCountProof(trx, shopId, line, Number(truth?.on_hand_quantity ?? 0)),
    labelledFootprint: await readLabelledFootprint(trx, shopId, line.lasyncro_variant_id, excludeRecountLineIds),
    onHand: Number(truth?.on_hand_quantity ?? 0),
    countMethod: line.count_method ?? null,
    scanCount: line.scan_count === null || line.scan_count === undefined ? null : Number(line.scan_count),
  };
}

export interface CustodyEvidenceOptions {
  /**
   * GH-1372 Step 1 (owner-approved, opt-in). Discount an open Problem Center
   * task ONLY when the current evidence positively proves it is about other
   * stock: a resolvable unit identity, at a different bin, with a lineage
   * outside this bin's opening cohort, and an authorized custody placement.
   *
   * Narrowing is by PROOF, never by absence of proof. Unknown or conflicting
   * evidence keeps blocking: a task with no unit identity (an aggregate
   * exception that may be about this very bin), a unit that cannot be
   * resolved, a unit with no location, a unit anchored to a recount line
   * (potentially this bin's own cohort), a unit carrying no custody
   * placement, or a task whose own Problem Bin IS this bin.
   *
   * Default false. The general cycle-count authority (commitRecount) and the
   * variant-wide active-stow fence are deliberately left untouched.
   */
  excludeProvenElsewhere?: boolean;
}

/**
 * Stow (variant-wide, Free Stow quantityRestrictions), Pick reservation at the
 * bin, and open Problem Center work for the variant. Escalations raised from
 * this same task are part of this review, not competing custody. Neither are
 * fulfillment reviews and the units they withhold (D6): the count is what they
 * wait for. Every other incident and reservation keeps blocking.
 */
export async function readCustodyEvidence(
  trx: Knex.Transaction,
  shopId: number,
  line: { lasyncro_variant_id: string; location_code: string },
  sameTaskLineIds: readonly string[],
  options: CustodyEvidenceOptions = {},
): Promise<CustodyEvidence> {
  const stow: any = await trx('stow_tasks')
    .where({ shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id })
    .whereIn('status', ['pending', 'in_progress']).count({ n: '*' }).first();
  const truth: any = await trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code })
    .first('reserved_quantity', 'committed_quantity');
  const problem = trx('problem_center_tasks')
    .where({ shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id })
    .whereIn('status', ['open', 'investigating'])
    .whereNot('source', 'reconciliation');
  if (sameTaskLineIds.length > 0) {
    problem.whereNot((q) => q.where('source', 'count').whereIn('source_exception_id', [...sameTaskLineIds]));
  }
  if (options.excludeProvenElsewhere) {
    // Every predicate below must hold for the task to be discounted; any one
    // of them failing (including an unresolvable identity) leaves it blocking.
    problem.whereNotExists(function provenElsewhere(this: Knex.QueryBuilder) {
      this.select(trx.raw('1'))
        .from('inventory_units as pu')
        // identity — a real unit of this shop and the task variant; NULL or
        // conflicting identity never matches.
        .whereRaw('pu.shop_id = problem_center_tasks.shop_id')
        .whereRaw('pu.lasyncro_unit_id = problem_center_tasks.lasyncro_unit_id')
        .whereRaw('pu.lasyncro_variant_id = problem_center_tasks.lasyncro_variant_id')
        // location — the unit and task agree on a recorded Problem Bin
        // outside the bin being settled. Missing or conflicting locations block.
        .whereNotNull('problem_center_tasks.problem_bin_location')
        .whereRaw('pu.current_location_code = problem_center_tasks.problem_bin_location')
        .whereNot('pu.current_location_code', line.location_code)
        // lineage — receive-anchored (0195 source_anchor_xor), so it is not a
        // member of any opening recount cohort, this bin's included.
        .whereNull('pu.recount_line_id')
        // custody — an authorized placement (0226 held, 0231 quarantine).
        .where((q) => q
          .whereNotNull('pu.held_placed_at')
          .orWhereNotNull('pu.quarantined_from_location'));
    });
  }
  const open: any = await problem.count({ n: '*' }).first();
  return {
    activeStowTasks: Number(stow?.n ?? 0),
    reserved: Math.max(0, Number(truth?.reserved_quantity ?? 0)
      - await withheldAt(trx, shopId, line.lasyncro_variant_id, line.location_code)),
    committed: Number(truth?.committed_quantity ?? 0),
    openProblemTasks: Number(open?.n ?? 0),
  };
}

/** F25: another recount already corrected this (variant, location) since this count's window opened. */
export async function hasCompetingCorrection(
  trx: Knex.Transaction,
  shopId: number,
  line: { recount_line_id: string; lasyncro_variant_id: string; location_code: string; window_from: Date | string },
): Promise<boolean> {
  return Boolean(await trx('inventory_movements')
    .where({
      shop_id: shopId, lasyncro_variant_id: line.lasyncro_variant_id, location_code: line.location_code,
      movement_type: 'reconciliation_correction', reference_type: 'recount_line', triggered_by: 'inventory_recount',
    })
    .whereNot('reference_id', line.recount_line_id)
    .where((q) => q.where('occurred_at', '>=', line.window_from).orWhere('created_at', '>=', line.window_from))
    .first('lasyncro_inventory_movement_id'));
}
