/**
 * D4-B (OPS-GUIDANCE-01 B1–B3) — retires operational alerts whose canonical
 * record is no longer outstanding.
 *
 * One rule per alert type, evaluated from lifecycle records wherever alerts are
 * read or aggregated, so every resolution path is covered without each one
 * having to know about alerts. Opening, acknowledging and dismissing are not
 * resolution and are never read here. Retirement only: producers raise.
 */
import { lineFulfillmentRemovals } from '../wms/fulfillmentPhysicalRemoval.service.js';
import type { Knex } from 'knex';
import { readLineFulfillmentStates } from '../fulfillment/shopifyFulfillmentLedger.service.js';
import { coveringCountSql } from '../wms/recountHandoff.js';

/** Writeback alert type → attempt states in which it is still outstanding. */
const ATTEMPT_OPEN_STATES: Record<string, string[]> = {
  shopify_writeback_uncertain: ['queued', 'pending', 'uncertain'],
  shopify_writeback_stale_pending: ['queued', 'pending', 'uncertain'],
  shopify_writeback_resend_authorization: ['queued', 'pending', 'uncertain'],
  shopify_writeback_queued_stalled: ['queued', 'pending'],
};
/** Settled only when Shopify records every ordered unit of the order as fulfilled. */
const SHOPIFY_SHORT_TYPES = [
  'physical_shipment_commercial_mismatch',
  'shopify_writeback_skipped',
  'shopify_writeback_skipped_incomplete',
];

/**
 * D4-C: evidence that could not be applied to exact lines. Settled only when the
 * per-line ledger covers every unit AND stock or custody shows it left; the
 * order's fulfilled status proves neither.
 */
const LINE_EVIDENCE_TYPES = [
  'fulfillment_line_identity_missing',
  'fulfillment_backfill_partial',
  'fulfillment_zero_after_cancellation',
  'fulfillment_status_unsupported',
];

async function linesReconciled(trx: Knex.Transaction, shopId: number, orderId: string): Promise<boolean> {
  const lines = (await readLineFulfillmentStates(trx, shopId, orderId)).filter((l) => l.orderedQuantity > 0);
  if (lines.length === 0 || lines.some((l) => l.effective < l.orderedQuantity)) return false;
  if (await trx('order_warehouse_status').where({ lasyncro_order_id: orderId, status: 'shipped' }).first('status')) return true;
  // Removals made while applying imported history are not verified custody, and
  // they cannot be told apart afterwards: such an order stays open.
  const external = await trx('external_order_identity_map')
    .where({ shop_id: shopId, lasyncro_order_id: orderId }).pluck('external_order_id');
  const imported = await trx('domain_events')
    .where({ shop_id: shopId })
    .where((q) => [orderId, ...external].forEach((id) => q.orWhere('external_event_id', 'like', `${id}:%:backfill`)))
    .first('id');
  if (imported) return false;
  for (const line of lines) {
    if (!line.lasyncroVariantId) return false;
    const removed = await lineFulfillmentRemovals(trx, shopId, line.lasyncroVariantId, line.lasyncroLineItemId)
      .sum<{ quantity: string }>('quantity_delta as quantity').first();
    if (Math.abs(Number(removed?.quantity ?? 0)) < line.orderedQuantity) return false;
  }
  return true;
}

/** A recount handoff moves an obligation only as far as `coveringCountSql` proves. */
const COUNT_COVERS = `EXISTS (${coveringCountSql('t', '1')})`;

/** Every task of one pick exception, under either of the two links. */
const PICK_TASKS = `SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id
    AND (t.source_exception_id = e.pick_exception_id OR t.source_pick_exception_id = e.pick_exception_id)`;

/**
 * Outstanding while any of its tasks is open or transferred without cover, even
 * if the exception was marked resolved; with no task at all, until it is.
 * 'investigating' is not resolved.
 */
const pickOutstanding = (stage: 'pick' | 'pack') => `EXISTS (SELECT 1 FROM pick_exceptions e WHERE e.shop_id = a.shop_id
    AND e.pick_batch_id::text = a.entity_id AND e.stage::text = '${stage}'
    AND (EXISTS (${PICK_TASKS} AND (t.status <> 'resolved'
           OR (t.resolution_action = 'transfer_to_recount' AND NOT ${COUNT_COVERS})))
      OR (e.resolved = false AND NOT EXISTS (${PICK_TASKS}))))`;

/** alert_type → SQL that is true while the alert `a` still has outstanding work. */
const WAREHOUSE_OUTSTANDING: Record<string, string> = {
  wms_pick_exception: pickOutstanding('pick'),
  wms_pack_exception: `${pickOutstanding('pack')}
    OR EXISTS (SELECT 1 FROM pack_decision_requests d WHERE d.shop_id = a.shop_id
      AND d.pick_batch_id::text = a.entity_id AND d.status = 'pending')`,
  // One alert per stow task and exception type: the key carries the type.
  wms_stow_exception: `EXISTS (SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id AND t.source = 'stow'
      AND t.source_exception_id::text = a.entity_id AND t.exception_type = split_part(a.alert_key, ':', 5)
      AND t.status <> 'resolved')`,
  // One alert per receive job and variant: the key carries the variant.
  wms_receive_exception: `EXISTS (SELECT 1 FROM receive_exceptions e WHERE e.shop_id = a.shop_id
      AND e.receive_job_id::text = a.entity_id AND e.lasyncro_variant_id::text = split_part(a.alert_key, ':', 5)
      AND e.superseded_at IS NULL
      AND (EXISTS (SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id
             AND t.source_exception_id = e.receive_exception_id AND t.status <> 'resolved')
        OR (e.resolved = false AND NOT EXISTS (SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id
             AND t.source_exception_id = e.receive_exception_id))))`,
  // D4-C: a dismissed conflict is not resolved; with no task, the conflict record decides.
  inventory_reconciliation_conflict: `EXISTS (SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id
        AND t.source = 'reconciliation' AND t.source_exception_id::text = a.entity_id AND t.status <> 'resolved')
    OR EXISTS (SELECT 1 FROM inventory_reconciliation_conflicts c WHERE c.shop_id = a.shop_id
        AND c.conflict_id::text = a.entity_id AND c.status <> 'resolved'
        AND NOT EXISTS (SELECT 1 FROM problem_center_tasks t WHERE t.shop_id = a.shop_id
          AND t.source = 'reconciliation' AND t.source_exception_id = c.conflict_id))`,
  wms_batch_released: `EXISTS (SELECT 1 FROM pick_batches b WHERE b.shop_id = a.shop_id
      AND b.pick_batch_id::text = a.entity_id AND b.status = 'pending')`,
  wms_batch_ready_to_pack: `EXISTS (SELECT 1 FROM pick_batches b WHERE b.shop_id = a.shop_id
      AND b.pick_batch_id::text = a.entity_id AND b.status = 'pick_complete')`,
  wms_batch_ready_to_ship: `EXISTS (SELECT 1 FROM pick_batch_orders o
      JOIN order_warehouse_status s ON s.lasyncro_order_id = o.lasyncro_order_id
      WHERE o.shop_id = a.shop_id AND o.pick_batch_id::text = a.entity_id
        AND s.status IN ('packed', 'partially_shipped'))`,
  // The return this parcel's event raised, or the order's return work when the
  // carrier job reused it. No return job yet keeps the alert.
  carrier_return: `NOT EXISTS (SELECT 1 FROM return_jobs r WHERE r.shop_id = a.shop_id
      AND r.lasyncro_order_id::text = a.entity_id)
    OR EXISTS (SELECT 1 FROM return_jobs r
      LEFT JOIN parcel_tracking_events p ON p.id = r.triggering_parcel_tracking_event_id
      WHERE r.shop_id = a.shop_id AND r.lasyncro_order_id::text = a.entity_id AND r.status <> 'complete'
        AND (p.shipment_tracking_id IS NULL OR p.shipment_tracking_id::text = split_part(a.alert_key, ':', 2)))`,
};

const LIFECYCLE_TYPES = [
  ...LINE_EVIDENCE_TYPES,
  ...Object.keys(WAREHOUSE_OUTSTANDING),
  ...Object.keys(ATTEMPT_OPEN_STATES),
  ...SHOPIFY_SHORT_TYPES,
];

type ActiveAlert = { id: string; alert_type: string; alert_key: string; entity_id: string | null; created_at: Date };

/** Read only: the active alerts whose canonical record is no longer outstanding. */
async function findSettledAlerts(trx: Knex.Transaction, shopId: number): Promise<string[]> {
  const active: ActiveAlert[] = await trx('alerts')
    .where({ shop_id: shopId, is_active: true })
    .whereIn('alert_type', LIFECYCLE_TYPES)
    .select('id', 'alert_type', 'alert_key', 'entity_id', 'created_at');
  if (active.length === 0) return [];

  const settled: string[] = [];

  for (const [type, outstanding] of Object.entries(WAREHOUSE_OUTSTANDING)) {
    const ids = active.filter((a) => a.alert_type === type).map((a) => a.id);
    if (ids.length === 0) continue;
    const rows = await trx('alerts as a')
      .where('a.shop_id', shopId)
      .whereIn('a.id', ids)
      .whereRaw(`NOT (${outstanding})`)
      .select('a.id');
    settled.push(...rows.map((r: { id: string }) => r.id));
  }

  for (const alert of active) {
    const openStates = ATTEMPT_OPEN_STATES[alert.alert_type];
    if (!openStates) continue;
    const attemptId = alert.alert_key.split(':')[1];
    const attempt = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId })
      .whereRaw('attempt_id::text = ?', [attemptId])
      .first('state');
    if (attempt && !openStates.includes(attempt.state)) settled.push(alert.id);
  }

  const short = active.filter((a) => SHOPIFY_SHORT_TYPES.includes(a.alert_type) && a.entity_id);
  for (const orderId of new Set(short.map((a) => String(a.entity_id)))) {
    const forOrder = short.filter((a) => a.entity_id === orderId);
    const lines = (await readLineFulfillmentStates(trx, shopId, orderId)).filter((l) => l.orderedQuantity > 0);
    if (lines.length > 0 && lines.every((l) => l.effective >= l.orderedQuantity)) {
      settled.push(...forOrder.map((a) => a.id));
      continue;
    }
    // Each partial state of one order raises its own row; only the latest is the
    // obligation, so partial fulfillment does not add to the count.
    const mismatches = forOrder.filter((a) => a.alert_type === 'physical_shipment_commercial_mismatch')
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id.localeCompare(b.id));
    settled.push(...mismatches.slice(0, -1).map((a) => a.id));
  }

  const unapplied = await trx('alerts')
    .where({ shop_id: shopId, is_active: true })
    .whereIn('alert_type', LINE_EVIDENCE_TYPES)
    .select('id', 'entity_id');
  for (const orderId of new Set(unapplied.map((a) => String(a.entity_id)))) {
    if (await linesReconciled(trx, shopId, orderId)) {
      settled.push(...unapplied.filter((a) => a.entity_id === orderId).map((a) => a.id));
    }
  }

  return settled;
}

/**
 * Runs inside a tenant transaction. Returns how many alerts it retired.
 *
 * Nothing settled means no lock and no write. Otherwise only the settled rows
 * are locked, skipping any that a producer or another reader holds (they are
 * picked up by a later read), and the records are read again under the lock so
 * an obligation raised meanwhile is kept.
 */
export async function retireResolvedAlerts(trx: Knex.Transaction, shopId: number): Promise<number> {
  const candidates = await findSettledAlerts(trx, shopId);
  if (candidates.length === 0) return 0;

  const locked: string[] = await trx('alerts')
    .where({ shop_id: shopId, is_active: true })
    .whereIn('id', candidates)
    .forUpdate()
    .skipLocked()
    .pluck('id');
  if (locked.length === 0) return 0;

  const confirmed = new Set(await findSettledAlerts(trx, shopId));
  const settled = locked.filter((id) => confirmed.has(id));
  if (settled.length === 0) return 0;
  return trx('alerts')
    .where({ shop_id: shopId, is_active: true })
    .whereIn('id', settled)
    .update({ is_active: false, resolved_at: trx.fn.now(), updated_at: trx.fn.now() });
}
