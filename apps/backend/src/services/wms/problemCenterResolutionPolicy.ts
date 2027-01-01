// apps/backend/src/services/wms/problemCenterResolutionPolicy.ts
import type { Knex } from 'knex';

/**
 * PROBLEM CENTER RESOLUTION POLICY (GH-1238 / PC-SAFE-01)
 * --------------------------------------------------------
 * Backend-authoritative, default-deny eligibility for
 * POST /wms/problem-center/:taskId/resolve and for the client-facing generic
 * incident creation endpoint.
 *
 * A resolution is eligible only when the (source, exception_type, action)
 * combination is listed below AND the incident's persisted evidence proves
 * where its stock effect lands. Everything else is rejected with 409 before
 * any write. Stock provenance is never inferred from "the variant has one
 * positive inventory_truth row", and caller-supplied source/type never
 * authorizes a system-owned or outside-truth stock effect.
 *
 * Eligible today:
 *   pick/order_cancelled, returns/repackaging_required (GH-1202 outside-truth)
 *     re_stow | discard | write_off | quarantine — only when the system writer's
 *     evidence exists (the cancelled order / the return job).
 *   pick/pack shortage incidents (item_missing, missing_item, short_pick,
 *   wrong_item)
 *     find_replacement — investigation only; no stock effect, never closes
 *     the incident.
 *
 * Deliberately NOT eligible (no verified safe generic mechanism):
 *   reconciliation, count, stow, generic receive incidents,
 *   returns/return_shortfall, unknown types; ordinary (in-truth) quarantine —
 *   it would rewrite a whole projection row; in-truth re_stow — confirmStow would debit a problem bin
 *   that never received the unit; ordinary Pick write_off / discard — the
 *   incident's units stay RESERVED at the allocation location
 *   (recordShortPickPhysicalOutcome releases only the units found) and no
 *   resolution path settles that residual reservation yet (GH-1240), so a
 *   debit would consume healthy unreserved units and leave the reservation.
 *
 * Receive-held LSU resolution (S4-5 I2) is not decided here: a verified
 * Receive-held LSU is resolved only by the dedicated receiveHeldResolution
 * service, which proves its own custody evidence. Generic Receive incidents
 * stay default-deny through this policy.
 */

export const RESOLVABLE_PROBLEM_STATUSES = ['open', 'investigating'] as const;

export type ProblemResolutionAction =
  | 're_stow'
  | 'discard'
  | 'write_off'
  | 'quarantine'
  | 'find_replacement'
  | 'transfer_to_recount';

export const PROBLEM_RESOLUTION_ACTIONS: readonly ProblemResolutionAction[] = [
  're_stow',
  'discard',
  'write_off',
  'quarantine',
  'find_replacement',
  'transfer_to_recount',
];

export interface ProblemTaskEvidence {
  source: string;
  exception_type: string;
  source_exception_id: string | null;
  source_pick_exception_id: string | null;
  lasyncro_variant_id: string;
}

export type ProblemResolutionEligibility =
  | { eligible: true; basis: 'outside_truth' }
  | { eligible: true; basis: 'no_stock_effect' }
  | { eligible: false; reason: string };

const OUTSIDE_TRUTH_ACTIONS = new Set<ProblemResolutionAction>([
  're_stow',
  'discard',
  'write_off',
  'quarantine',
]);

const FIND_REPLACEMENT_TYPES = ['item_missing', 'missing_item', 'short_pick', 'wrong_item'];

const deny = (reason: string): ProblemResolutionEligibility => ({ eligible: false, reason });

export function isOutsideTruthIncident(task: Pick<ProblemTaskEvidence, 'source' | 'exception_type'>): boolean {
  return (
    (task.source === 'pick' && task.exception_type === 'order_cancelled') ||
    (task.source === 'returns' && task.exception_type === 'repackaging_required')
  );
}

/**
 * Read-only. Caller must hold the task row lock and have the tenant context
 * set; this function never writes (it may take FOR SHARE order locks, see
 * findActivePackCycleOwner). lock=false only for READ ONLY figures, which
 * decide nothing; every executing path locks.
 */
export async function evaluateProblemResolutionEligibility(
  trx: Knex.Transaction,
  shopId: number,
  task: ProblemTaskEvidence,
  action: ProblemResolutionAction,
  lock = true
): Promise<ProblemResolutionEligibility> {
  // SF-PACK-CYCLE-AUTHORITY-GUARD-001: an active Pack cycle owns its tasks.
  if (await findActivePackCycleOwner(trx, shopId, task, lock)) return deny('pack_cycle_owned');

  if (task.source === 'pick' && task.exception_type === 'order_amended') {
    if (action !== 're_stow' || !task.source_exception_id || task.source_pick_exception_id) {
      return deny('action_not_supported_for_incident');
    }
    const line = await trx('order_line_items as oli')
      .join('orders as o', 'o.lasyncro_order_id', 'oli.lasyncro_order_id')
      .where({ 'o.shop_id': shopId, 'oli.lasyncro_line_item_id': task.source_exception_id,
        'oli.lasyncro_variant_id': task.lasyncro_variant_id })
      .whereRaw("o.shopify_amendment_pending->>'kind' = 'cancelled_items'")
      .first('oli.lasyncro_line_item_id');
    return line ? { eligible: true, basis: 'outside_truth' } : deny('missing_system_evidence');
  }

  if (isOutsideTruthIncident(task)) {
    if (!OUTSIDE_TRUTH_ACTIONS.has(action)) return deny('action_not_supported_for_incident');
    if (!task.source_exception_id) return deny('missing_system_evidence');

    if (task.exception_type === 'order_cancelled') {
      // cancellationUnwind writes the cancelled order id and no Pick exception.
      if (task.source_pick_exception_id) return deny('missing_system_evidence');
      const order = await trx('orders')
        .where({ shop_id: shopId, lasyncro_order_id: task.source_exception_id })
        .first('lasyncro_order_id');
      if (!order) return deny('missing_system_evidence');
    } else {
      const job = await trx('return_jobs')
        .where({ shop_id: shopId, return_job_id: task.source_exception_id })
        .first('return_job_id');
      if (!job) return deny('missing_system_evidence');
    }

    return { eligible: true, basis: 'outside_truth' };
  }

  if (action === 'find_replacement') {
    return (task.source === 'pick' || task.source === 'pack') &&
      FIND_REPLACEMENT_TYPES.includes(task.exception_type)
      ? { eligible: true, basis: 'no_stock_effect' }
      : deny('action_not_supported_for_incident');
  }

  if (action === 'transfer_to_recount') {
    const target = await findCancelledShortageRecountTarget(trx, shopId, task);
    return target ? { eligible: true, basis: 'no_stock_effect' } : deny('order_not_cancelled_or_missing_evidence');
  }

  return deny('action_not_supported_for_incident');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * SF-PACK-CYCLE-AUTHORITY-GUARD-001 — the active Pack exception cycle that owns
 * this task, or null.
 *
 * Owned = a PENDING pack_decision_requests row of the same tenant and order
 * whose exception_cycle_id is the order's CURRENT pack_verification_epoch and
 * whose source_exception_ids contain the task's source Pick exception, while the
 * order is not cancelled. Such a task is changed only by the Pack atomic
 * resolution (and, once cancelled, by the recount handoff). The 0246 trigger
 * already blocks terminal closure; this refuses the generic writes it allows
 * (open ↔ investigating) with a deterministic reason.
 *
 * Concurrency: cycle creation/linking, atomic resolution and epoch rotation
 * all take order_warehouse_status FOR UPDATE. This takes FOR SHARE on the
 * same rows, so the ownership read below runs after any in-flight cycle change
 * commits, and no cycle can be created or rotated until this transaction ends.
 * Source exception → order is immutable, so it is read before the lock.
 */
export async function findActivePackCycleOwner(
  trx: Knex.Transaction,
  shopId: number,
  task: ProblemTaskEvidence,
  lock = true
): Promise<{ orderId: string; cycleId: string } | null> {
  if (task.source !== 'pick' && task.source !== 'pack') return null;
  const ids = [...new Set([task.source_pick_exception_id, task.source_exception_id]
    .filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)))];
  if (ids.length === 0) return null;

  const orderIds: string[] = (await trx('pick_exceptions as pe')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pe.lasyncro_line_item_id')
    .join('orders as o', 'o.lasyncro_order_id', 'oli.lasyncro_order_id')
    .where({ 'pe.shop_id': shopId, 'o.shop_id': shopId })
    .whereIn('pe.pick_exception_id', ids)
    .distinct('oli.lasyncro_order_id')
    .orderBy('oli.lasyncro_order_id'))
    .map((r: { lasyncro_order_id: string }) => r.lasyncro_order_id);
  if (orderIds.length === 0) return null;

  if (lock) {
    await trx('order_warehouse_status')
      .whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_order_id')
      .forShare()
      .select('lasyncro_order_id');
  }

  const owner = await trx('pack_decision_requests as d')
    .join('order_warehouse_status as w', 'w.lasyncro_order_id', 'd.lasyncro_order_id')
    .where({ 'd.shop_id': shopId, 'd.status': 'pending' })
    .whereIn('d.lasyncro_order_id', orderIds)
    .whereNotNull('d.exception_cycle_id')
    .whereRaw('d.exception_cycle_id = w.pack_verification_epoch')
    .whereRaw("w.status::text <> 'cancelled'")
    // node-postgres serializes the JS array as one PostgreSQL array literal.
    .whereRaw('d.source_exception_ids && ?::uuid[]', [ids])
    .first('d.lasyncro_order_id', 'd.exception_cycle_id');
  return owner ? { orderId: owner.lasyncro_order_id, cycleId: owner.exception_cycle_id } : null;
}

const RECOUNT_HANDOFF_TYPES = ['item_missing', 'missing_item', 'short_pick'];

/**
 * SF-PACK-CANCELLATION-CLOSURE-001 — a shortage incident of an order that is
 * authoritatively cancelled (warehouse AND fulfillment status) no longer has a
 * fulfillment requirement, but its physical discrepancy still needs
 * investigation. The only closure is a handoff to a recount of the incident's
 * reserved location: nothing is found, settled or written off. Read-only.
 */
export async function findCancelledShortageRecountTarget(
  trx: Knex.Transaction,
  shopId: number,
  task: ProblemTaskEvidence
): Promise<{ locationCode: string; orderId: string } | null> {
  if (!(task.source === 'pick' || task.source === 'pack') ||
      !RECOUNT_HANDOFF_TYPES.includes(task.exception_type) ||
      !task.source_pick_exception_id) return null;
  const row = await trx('pick_exceptions as pe')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pe.lasyncro_line_item_id')
    .join('orders as o', 'o.lasyncro_order_id', 'oli.lasyncro_order_id')
    .join('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'oli.lasyncro_order_id')
    .join('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'oli.lasyncro_order_id')
    .join('pick_reservation_allocations as pra', function () {
      this.on('pra.allocation_id', '=', 'pe.reservation_allocation_id').andOn('pra.shop_id', '=', 'pe.shop_id');
    })
    .where({
      'pe.shop_id': shopId, 'o.shop_id': shopId,
      'pe.pick_exception_id': task.source_pick_exception_id,
      'pe.resolved': false, 'ows.status': 'cancelled', 'ofs.status': 'cancelled',
    })
    .whereRaw('pe.lasyncro_variant_id = ?', [task.lasyncro_variant_id])
    .first('pra.location_code', 'oli.lasyncro_order_id');
  return row ? { locationCode: String(row.location_code), orderId: String(row.lasyncro_order_id) } : null;
}

// ── Generic incident creation (POST /wms/problem-center) ────────────────────

/**
 * Operator-reportable classifications for the client-facing generic endpoint,
 * from its real callers: Receive "Report problem" (receiveJob.controller
 * VALID_TYPES), Pack "Report problem" (PackSessionPage) and the Pick/Stow
 * operator taxonomies. System-owned incidents (returns/*, order_cancelled,
 * reconciliation, count, bin_over_capacity) have dedicated server writers and
 * are never accepted here.
 */
export const GENERIC_PROBLEM_CLASSIFICATIONS: Readonly<Record<string, readonly string[]>> = {
  receive: [
    'defect',
    'packaging_damage',
    'wrong_item',
    'wrong_variant',
    'wrong_quantity',
    'missing_item',
    'extra_item',
    'barcode_mismatch',
    'other',
  ],
  pack: ['missing_item', 'product_defect', 'packaging_defect'],
  pick: ['item_missing', 'short_pick', 'product_defect', 'packaging_defect', 'wrong_item'],
  stow: ['item_missing', 'product_defect', 'packaging_defect'],
};

export function isGenericProblemClassificationAllowed(source: unknown, exceptionType: unknown): boolean {
  if (typeof source !== 'string' || typeof exceptionType !== 'string') return false;
  return GENERIC_PROBLEM_CLASSIFICATIONS[source]?.includes(exceptionType) ?? false;
}

const MAX_PROBLEM_QUANTITY = 2_147_483_647;

export function isValidProblemQuantity(quantity: unknown): quantity is number {
  return (
    typeof quantity === 'number' &&
    Number.isInteger(quantity) &&
    quantity > 0 &&
    quantity <= MAX_PROBLEM_QUANTITY
  );
}
