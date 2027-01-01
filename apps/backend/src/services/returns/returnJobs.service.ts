// apps/backend/src/services/returns/returnJobs.service.ts
//
// RETURN JOBS SERVICE
// -------------------
// Handles the full lifecycle of physical return processing.
//
// Two origins:
//   customer_return    — customer sent item back, refund_execution exists
//   undelivered_return — carrier returned package, no refund yet, linked to order
//
// Cascade chain on completion:
//   resellable   → stow_task created, inventory restored
//   repackable   → problem_center_task (type: repackaging_required)
//   damaged      → alert fired, ReturnsItemsPage "Needs your decision"
//   unsellable   → alert fired, write-off pending owner approval
//   undelivered  → order blocked (block_type: returned_undelivered), alert fired
//
// INVARIANTS:
//   - All writes inside withTenant transaction
//   - Inventory movement only fires AFTER item_condition = resellable
//   - One active undelivered_return job per order (enforced at service layer)
//   - Owner/admin only can set owner_decision
//   - Audit log on every state transition

import { enterPoolOrWait } from '../wms/blockedOrderRecovery.service.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import { Knex } from 'knex';
import { randomUUID } from 'crypto';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { assertMayStartWork } from '../billing/workSeat.service.js';
import { createStowTask } from '../wms/stow.service.js';
import { resolveBarcode } from '../../services/wms/barcodeResolution.service.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export type ReturnJobOrigin = 'customer_return' | 'undelivered_return';
export type UndeliveredReason = 'wrong_address' | 'not_claimed' | 'customs' | 'carrier_error' | 'other';
export type CustomerReturnReason =
  | 'wrong_item' | 'damaged_in_transit' | 'damaged_on_arrival'
  | 'not_as_described' | 'quality_issue' | 'changed_mind'
  | 'duplicate_order' | 'other';
export type OwnerDecision = 'reship' | 'contact_customer' | 'initiate_refund' | 'write_off';
export type ItemCondition = 'resellable' | 'repackable' | 'damaged' | 'unsellable';

export interface CreateCustomerReturnJobInput {
  shopId: number;
  lasyncroRefundExecutionId: string;
  lasyncroOrderId: string;
  returnReason: CustomerReturnReason;
  returnNotes?: string;
  operatorId: number;
  notes?: string;
}

export interface CreateUndeliveredReturnJobInput {
  shopId: number;
  lasyncroOrderId: string;
  undeliveredReason: UndeliveredReason;
  operatorId: number;
  notes?: string;
}

export interface ProcessReturnLineInput {
  shopId: number;
  returnJobId: string;
  refundLineItemId: string;
  itemCondition: ItemCondition;
  quantityReceived: number;
  conditionNotes?: string;
  operatorId: number;
}

export interface CompleteReturnJobInput {
  shopId: number;
  returnJobId: string;
  operatorId: number;
  returnReason?: CustomerReturnReason;
  returnNotes?: string;
}

export interface SetOwnerDecisionInput {
  shopId: number;
  returnJobId: string;
  decision: OwnerDecision;
  decisionNotes?: string;
  decidedBy: number;
}

export interface SetLineOwnerDecisionInput {
  shopId: number;
  lineItemId: string; // lasyncro_refund_line_item_id
  decision: OwnerDecision;
  decisionNotes?: string;
  decidedBy: number;
}

export interface ScanIntakeResult {
  // null only when `ambiguous` is true: several expected packages of this order could be the one in
  // the operator's hands, and S7 refuses to pick one for them (RC05).
  returnJobId: string | null;
  status: string;
  isNew: boolean;
  claimedByOther: boolean;
  ambiguous?: boolean;
  candidates?: Array<{ returnJobId: string; parcelSequence: number | null }>;
}

// ─── Create: Undelivered Return, from Carrier Webhook ─────────────────────────
//
// RET-AUD service-layer task (2026-07-04). Closes the gap between
// carrier-integration.md's WM-40 return signal (parcel_tracking_events
// event_type='returned' → alerts row, see sendcloud/shippo.tracking
// .handler.ts) and an actual return_jobs row. Until this function, a
// carrier RTS event only ever produced an alert — no return_jobs row,
// no order block, no inventory/refund resolution path.
//
// Deliberately a SEPARATE function from createUndeliveredReturnJob, not
// an added parameter on it — see migration 0122's comment for why:
// this path has no human operator, and CreateUndeliveredReturnJobInput
// .operatorId stays required (`number`) for every genuinely
// operator-triggered call site. This function's own input type has no
// operatorId field at all — the absence is the honest signal, not a
// null passed where a real value was expected.
export interface CreateReturnJobFromCarrierEventInput {
  shopId: number;
  lasyncroOrderId: string;
  triggeringParcelTrackingEventId: string;
  shipmentTrackingId?: string;
  notes?: string;
}

// ─── Create: Undelivered Return, from Carrier Webhook ─────────────────────────
//
// RET-AUD service-layer task (2026-07-04). Closes the gap between
// carrier-integration.md's WM-40 return signal (parcel_tracking_events
// event_type='returned' → alerts row) and an actual return_jobs row.
//
// UNLIKE every other function in this file, this one accepts an
// OPTIONAL external trx — following the qb = trx ?? db convention
// already established across the codebase (e.g. FinancesFacts.service.ts,
// ProductsWmsReadinessFacts.service.ts). This is necessary, not
// stylistic: sendcloud/shippo.tracking.handler.ts already open their
// own db.transaction() with correct SET LOCAL tenant context before
// calling this function. Calling withTenant() unconditionally here
// would open a SECOND, separate connection/transaction nested inside
// the handler's own — no atomicity between the two, and a second
// tenant-context SET on a possibly different pooled connection. See
// RLS_blueprint.md §7 ("Shopify sync fails with products/orders RLS
// violation") for the exact failure class this avoids.
//
// Still exported as a standalone-callable function (trx omitted) for
// any future caller that isn't already inside a transaction.
//
// S7 (SF-SHIP-S7-RETURNS-CASCADE-001): shipmentTrackingId names the
// tracking row the 'returned' event landed on, so the specific dispatched
// package can be identified where reliable evidence exists. It stays
// OPTIONAL — a caller without that evidence takes the order-level path,
// which is the honest fallback, not an error.

export interface CreateManualReturnLineInput {
  shopId: number;
  returnJobId: string;
  scannedValue: string; // product barcode, resolved via resolveBarcode
  quantityReceived: number;
  itemCondition: ItemCondition;
  conditionNotes?: string;
  operatorId: number;
}

async function ensureReturnedUndeliveredConstraint(
  trx: Knex | Knex.Transaction,
  input: { lasyncroOrderId: string; returnJobId: string; now: Date }
): Promise<void> {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

  const existing = await trx('order_constraints')
    .where({
      lasyncro_order_id: input.lasyncroOrderId,
      constraint_type: 'operational',
      block_type: 'returned_undelivered',
      target_id: input.returnJobId,
      is_active: true,
    })
    .first();

  if (existing) return;

  await trx('order_constraints').insert({
    constraint_id: randomUUID(),
    lasyncro_order_id: input.lasyncroOrderId,
    constraint_type: 'operational',
    block_type: 'returned_undelivered',
    target_id: input.returnJobId,
    started_at: input.now,
    resolved_at: null,
    is_active: true,
    write_source: 'returnJobs.service:returned_undelivered',
    created_at: input.now,
  });
}

async function resolveReturnedUndeliveredConstraint(
  trx: Knex.Transaction,
  input: { shopId: number; lasyncroOrderId?: string; returnJobId: string; now: Date }
): Promise<void> {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

  const query = trx('order_constraints')
    .where({
      constraint_type: 'operational',
      block_type: 'returned_undelivered',
      target_id: input.returnJobId,
      is_active: true,
    });

  if (input.lasyncroOrderId) {
    query.where({ lasyncro_order_id: input.lasyncroOrderId });
  }

  const lifted: Array<{ lasyncro_order_id: string }> = await query.update({
    is_active: false,
    resolved_at: input.now,
    write_source: 'returnJobs.service:returned_undelivered',
  }).returning('lasyncro_order_id');
  // With this block gone the order may only enter the Order Pool if the stock is free.
  for (const { lasyncro_order_id: orderId } of lifted) await enterPoolOrWait(trx, input.shopId, orderId);
}

// ─── Create: Customer Return ──────────────────────────────────────────────────

export async function createCustomerReturnJob(
  input: CreateCustomerReturnJobInput
): Promise<string> {
  
  const { shopId, lasyncroRefundExecutionId, lasyncroOrderId, operatorId, notes, returnReason, returnNotes } = input;
  
  return withTenant(shopId, async (trx) => {
    await assertMayStartWork(trx, shopId, operatorId);
    // Verify refund execution exists and belongs to this shop
    const refund = await trx('refund_executions as re')
      .join('orders as o', 'o.lasyncro_order_id', 're.lasyncro_order_id')
      .where('re.lasyncro_refund_execution_id', lasyncroRefundExecutionId)
      .where('o.shop_id', shopId)
      .select('re.lasyncro_refund_execution_id')
      .first();

    if (!refund) throw new Error(`[RETURN_JOB_CREATE] Refund execution not found: ${lasyncroRefundExecutionId}`);
    // Reason captured at operator intake — writes back to refund_executions,
    // the table of record for return_reason (RT2 reason taxonomy write path).
    await trx('refund_executions')
      .where('lasyncro_refund_execution_id', lasyncroRefundExecutionId)
      .update({
        return_reason: returnReason,
        return_notes: returnNotes ?? null,
      });

    const [job] = await trx('return_jobs')
      .insert({
        shop_id: shopId,
        origin: 'customer_return',
        lasyncro_refund_execution_id: lasyncroRefundExecutionId,
        lasyncro_order_id: lasyncroOrderId,
        status: 'pending',
        claimed_by: operatorId,
        claimed_at: new Date(),
        notes: notes ?? null,
      })
      .returning('return_job_id');

    const returnJobId = job.return_job_id ?? job;

    console.info('[RETURN_JOB_CREATED]', { returnJobId, shopId, origin: 'customer_return' });

    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId,
      actionType: 'return_job_create',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: { origin: 'customer_return', lasyncroRefundExecutionId },
    });

    return returnJobId;
  });
}

// ─── Create: Undelivered Return ───────────────────────────────────────────────

export async function createUndeliveredReturnJob(
  input: CreateUndeliveredReturnJobInput
): Promise<string> {
  const { shopId, lasyncroOrderId, undeliveredReason, operatorId, notes } = input;

  return withTenant(shopId, async (trx) => {
    await assertMayStartWork(trx, shopId, operatorId);
    // Invariant: one active undelivered_return job per order
    const existing = await trx('return_jobs')
      .where({ lasyncro_order_id: lasyncroOrderId, origin: 'undelivered_return' })
      .whereNotIn('status', ['complete'])
      .select('return_job_id')
      .first();

    if (existing) {
      throw new Error(`[RETURN_JOB_CREATE] Active undelivered return job already exists for order: ${lasyncroOrderId}`);
    }

    // Verify order belongs to this shop
    const order = await trx('orders')
      .where({ lasyncro_order_id: lasyncroOrderId, shop_id: shopId })
      .select('lasyncro_order_id')
      .first();

    if (!order) throw new Error(`[RETURN_JOB_CREATE] Order not found: ${lasyncroOrderId}`);

    const now = new Date();

    const [job] = await trx('return_jobs')
      .insert({
        shop_id: shopId,
        origin: 'undelivered_return',
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_refund_execution_id: null,
        status: 'awaiting_decision',
        undelivered_reason: undeliveredReason,
        claimed_by: operatorId,
        claimed_at: now,
        notes: notes ?? null,
      })
      .returning('return_job_id');

    const returnJobId = job.return_job_id ?? job;

    // Block the order — returned_undelivered constraint
    // Uses order_constraints table (constraint_type: operational, block_type: returned_undelivered)
    await ensureReturnedUndeliveredConstraint(trx, {
      lasyncroOrderId,
      returnJobId,
      now,
    });

    console.info('[UNDELIVERED_RETURN_JOB_CREATED]', { returnJobId, shopId, lasyncroOrderId, undeliveredReason });

    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId,
      actionType: 'return_job_create',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: { origin: 'undelivered_return', lasyncroOrderId, undeliveredReason },
    });
    return returnJobId;
  });
}

/**
 * S7 / RC02 — which dispatched package is this carrier return expected back from?
 *
 * Two evidence sources, strongest first, and both must name EXACTLY ONE package:
 *   1. pack_parcel_departures — the package whose own departure was recorded against this tracking row.
 *   2. the unreleased label claim that bought this tracking row (carrier_label_attempt_parcels).
 *
 * Zero or several candidates return null, which is the order-level fallback (RC06). Nothing is guessed:
 * a return is never attributed to a package the evidence does not single out.
 */
interface ExpectedParcelEvidence {
  parcelId: string;
  pickBatchId: string;
  basis: 'departure' | 'label_claim';
}

async function resolveExpectedParcel(
  qb: Knex | Knex.Transaction,
  input: { shopId: number; lasyncroOrderId: string; shipmentTrackingId: string }
): Promise<ExpectedParcelEvidence | null> {
  const { shopId, lasyncroOrderId, shipmentTrackingId } = input;

  const departures = await qb('pack_parcel_departures')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, shipment_tracking_id: shipmentTrackingId })
    .distinct('parcel_id', 'pick_batch_id');

  if (departures.length === 1) {
    return { parcelId: departures[0].parcel_id, pickBatchId: departures[0].pick_batch_id, basis: 'departure' };
  }
  if (departures.length > 1) {
    console.warn('[RETURN_EXPECTED_PARCEL_AMBIGUOUS_DEPARTURES]', { shopId, lasyncroOrderId, shipmentTrackingId, candidates: departures.length });
    return null;
  }

  // RC02: a claim row alone proves nothing — an attempt in 'intent'/'calling'/'uncertain' may never
  // have produced a label, a voided one no longer governs the parcel, and a test booking never leaves
  // the building (shipConfirmation refuses its dispatch). Only a purchased, unvoided, genuine label on
  // a package that was really closed can identify the package a carrier returned. Mirrors S5's
  // departedTracking join.
  const claims = await qb('carrier_label_attempt_parcels as c')
    .join('carrier_label_purchase_attempts as a', 'a.id', 'c.attempt_id')
    .join('order_shipment_tracking as t', 't.id', 'a.shipment_tracking_id')
    .join('pack_parcels as p', function joinParcel() {
      this.on('p.id', '=', 'c.parcel_id').andOn('p.shop_id', '=', 'c.shop_id');
    })
    .where({ 'c.shop_id': shopId, 'c.lasyncro_order_id': lasyncroOrderId, 'a.shipment_tracking_id': shipmentTrackingId })
    .where('a.state', 'purchased')
    .whereNull('a.voided_at')
    .where('t.test_label', false)
    .where('p.status', 'closed')
    .whereNull('c.released_at')
    .distinct('c.parcel_id', 'p.pick_batch_id');

  if (claims.length === 1) {
    return { parcelId: claims[0].parcel_id, pickBatchId: claims[0].pick_batch_id, basis: 'label_claim' };
  }
  if (claims.length > 1) {
    console.warn('[RETURN_EXPECTED_PARCEL_AMBIGUOUS_LABELS]', { shopId, lasyncroOrderId, shipmentTrackingId, candidates: claims.length });
  }
  return null;
}

/**
 * S7 / RC02 — append-only snapshot of what that package was verified to hold at Pack time.
 *
 * Reuses S5's certified aggregation: contents of the order's CURRENT pack verification epoch only
 * (shipConfirmation.service.ts's dispatchedLineQuantities). Exact LSU rows stay one unit each, generic
 * counts stay summed counts, and a package with no contents evidence gets no rows — never a default,
 * a conversion or an invented quantity. This is expectation, not receipt: inventory still moves only
 * through the existing physical return-line cascade.
 */
async function snapshotExpectedContents(
  qb: Knex | Knex.Transaction,
  input: { shopId: number; returnJobId: string; parcelId: string; lasyncroOrderId: string }
): Promise<number> {
  const { shopId, returnJobId, parcelId, lasyncroOrderId } = input;

  const ows = await qb('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first(qb.raw("to_jsonb(order_warehouse_status)->>'pack_verification_epoch' AS epoch") as any);
  const epoch: string | null = (ows as any)?.epoch ?? null;

  const scope = qb('pack_parcel_contents')
    .where({ shop_id: shopId, parcel_id: parcelId, lasyncro_order_id: lasyncroOrderId })
    .whereRaw('verification_epoch::text IS NOT DISTINCT FROM ?::text', [epoch]);

  // Exact units: one row per unit (quantity is 1 by pack_parcel_contents_exact_ck — never summed, so a
  // same-epoch duplicate allocation can never inflate it past the one physical unit it describes).
  const exact = await scope.clone()
    .whereNotNull('lasyncro_unit_id')
    .distinct('lasyncro_line_item_id', 'lasyncro_unit_id');

  // Generic counts: summed per line, exactly as S5 derives dispatched quantities.
  const generic = await scope.clone()
    .whereNull('lasyncro_unit_id')
    .groupBy('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', qb.raw('SUM(quantity)::int AS q'));

  const rows = [
    ...exact.map((r: any) => ({
      shop_id: shopId,
      return_job_id: returnJobId,
      parcel_id: parcelId,
      lasyncro_line_item_id: r.lasyncro_line_item_id,
      lasyncro_unit_id: r.lasyncro_unit_id,
      expected_quantity: 1,
      verification_epoch: epoch,
    })),
    ...generic.map((r: any) => ({
      shop_id: shopId,
      return_job_id: returnJobId,
      parcel_id: parcelId,
      lasyncro_line_item_id: r.lasyncro_line_item_id,
      lasyncro_unit_id: null,
      expected_quantity: Number(r.q),
      verification_epoch: epoch,
    })),
  ];

  if (rows.length === 0) return 0;
  await qb('return_job_expected_contents').insert(rows);
  return rows.length;
}

export async function createReturnJobFromCarrierEvent(
  input: CreateReturnJobFromCarrierEventInput,
  trx?: Knex | Knex.Transaction
): Promise<string> {
  const { shopId, lasyncroOrderId, triggeringParcelTrackingEventId, shipmentTrackingId, notes } = input;

  const runWith = async (qb: Knex | Knex.Transaction): Promise<string> => {
    // RC03: the triggering carrier event is this return's natural key. A replayed webhook resolves to
    // the same parcel_tracking_events row, so this check — before any other — makes a duplicate return
    // impossible at every status, a completed one included, with or without package identity.
    const existingForEvent = await qb('return_jobs')
      .where({ shop_id: shopId, triggering_parcel_tracking_event_id: triggeringParcelTrackingEventId })
      .select('return_job_id', 'status')
      .first();
    if (existingForEvent) {
      console.info('[RETURN_JOB_CARRIER_EVENT_SKIPPED_REPLAY]', {
        shopId,
        lasyncroOrderId,
        triggeringParcelTrackingEventId,
        existingReturnJobId: existingForEvent.return_job_id,
        existingStatus: existingForEvent.status,
      });
      return existingForEvent.return_job_id;
    }

    // RC02: identify the dispatched package first — the dedup key depends on whether we have one.
    const parcel = shipmentTrackingId
      ? await resolveExpectedParcel(qb, { shopId, lasyncroOrderId, shipmentTrackingId })
      : null;

    if (parcel) {
      // RC03: one return per package, for the package's lifetime. A replayed event — before or after
      // that return completed — finds the existing row. A SIBLING package of the same order is not
      // consulted here at all, so its own return stays independently creatable and processable.
      const existingForParcel = await qb('return_jobs')
        .where({ shop_id: shopId, expected_from_parcel_id: parcel.parcelId })
        .select('return_job_id', 'status')
        .first();
      if (existingForParcel) {
        console.info('[RETURN_JOB_CARRIER_EVENT_SKIPPED_EXISTING_PARCEL]', {
          shopId,
          lasyncroOrderId,
          parcelId: parcel.parcelId,
          existingReturnJobId: existingForParcel.return_job_id,
          existingStatus: existingForParcel.status,
          triggeringParcelTrackingEventId,
        });
        return existingForParcel.return_job_id;
      }
    } else {
      // RC04/RC06: no package identity. Reconcile against the order's OPEN return work, which is two
      // different questions:
      //
      //   a. Work an operator is already doing (scan intake, or an operator-created undelivered
      //      return) is the same physical parcel arriving. Reuse it — a second job would duplicate the
      //      custody record and the order constraint.
      //   b. Another carrier-created return of this order is only the same parcel if it came from the
      //      SAME shipment. Two shipments of one order are two physical parcels, and suppressing the
      //      second would silently lose one (RC03's "distinct returned parcels stay independent" with
      //      the only identity this path has).
      //
      // Refund evidence is deliberately NOT consulted at all: a refund is a commercial fact, never
      // proof of physical receipt, and must never suppress a legitimate carrier return.
      const openJobs = await qb('return_jobs as rj')
        .leftJoin('parcel_tracking_events as pte', 'pte.id', 'rj.triggering_parcel_tracking_event_id')
        .where({ 'rj.shop_id': shopId, 'rj.lasyncro_order_id': lasyncroOrderId })
        .whereNot('rj.status', 'complete')
        .orderBy('rj.created_at', 'desc')
        .select('rj.return_job_id', 'rj.origin', 'rj.status', 'rj.source', 'pte.shipment_tracking_id');

      const operatorWork = openJobs.find((j: any) => j.source !== 'carrier_webhook');
      const sameShipment = openJobs.find(
        (j: any) =>
          j.source === 'carrier_webhook' &&
          (!shipmentTrackingId || j.shipment_tracking_id === shipmentTrackingId)
      );
      const existing = operatorWork ?? sameShipment;

      if (existing) {
        console.info('[RETURN_JOB_CARRIER_EVENT_SKIPPED_EXISTING]', {
          shopId,
          lasyncroOrderId,
          existingReturnJobId: existing.return_job_id,
          existingOrigin: existing.origin,
          existingStatus: existing.status,
          reconciledOn: operatorWork ? 'operator_work' : 'same_shipment',
          triggeringParcelTrackingEventId,
        });
        return existing.return_job_id;
      }
    }

    const order = await qb('orders')
      .where({ lasyncro_order_id: lasyncroOrderId, shop_id: shopId })
      .select('lasyncro_order_id')
      .first();
    if (!order) throw new Error(`[RETURN_JOB_CREATE_CARRIER_EVENT] Order not found: ${lasyncroOrderId}`);

    const now = new Date();
    const [job] = await qb('return_jobs')
      .insert({
        shop_id: shopId,
        origin: 'undelivered_return',
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_refund_execution_id: null,
        // RC01: carrier evidence creates an EXPECTED return — a package believed to be on its way back.
        // It is not an inspected return awaiting disposition: 'expected' keeps it out of the owner
        // decision queue (listItemsAwaitingDecision) and out of completion and disposition entirely
        // until an operator physically receives it through the existing scan-intake path.
        status: 'expected',
        // Closest fit of the existing UndeliveredReason enum — not
        // necessarily accurate fault attribution (migration 0123
        // usually can't say why), just the best available label.
        undelivered_reason: 'carrier_error',
        source: 'carrier_webhook',
        triggering_parcel_tracking_event_id: triggeringParcelTrackingEventId,
        expected_from_parcel_id: parcel?.parcelId ?? null,
        expected_from_pick_batch_id: parcel?.pickBatchId ?? null,
        claimed_by: null,
        claimed_at: null,
        notes: notes ?? null,
      })
      .returning('return_job_id');
    const returnJobId = job.return_job_id ?? job;

    const expectedLines = parcel
      ? await snapshotExpectedContents(qb, { shopId, returnJobId, parcelId: parcel.parcelId, lasyncroOrderId })
      : 0;

    // RC04: refund evidence is reconciled, never attributed here. Nothing in a carrier return-to-sender
    // event matches a refund to a package: not recency, not a single-package order, not the absence of
    // package identity. The reliable match already exists elsewhere — refunds.create.ts links an
    // arriving refund to the order's unlinked return job (WEB-RETURN-02), and an open return of any
    // origin was reused above rather than duplicated. So this path leaves the refund alone and only
    // records that it exists; no new matching is invented, and no money is tied to a parcel unproven.
    const unlinkedRefunds = await qb('refund_executions as re')
      .leftJoin('return_jobs as rj', 'rj.lasyncro_refund_execution_id', 're.lasyncro_refund_execution_id')
      .where({ 're.lasyncro_order_id': lasyncroOrderId })
      .whereNull('rj.return_job_id')
      .limit(2)
      .select('re.lasyncro_refund_execution_id');

    if (unlinkedRefunds.length > 0) {
      console.info('[RETURN_JOB_CARRIER_EVENT_REFUND_LEFT_UNLINKED]', {
        returnJobId,
        shopId,
        lasyncroOrderId,
        unlinkedRefunds: unlinkedRefunds.length,
      });
    }

    // Unchanged from the pre-S7 contract and verified against its consumers: this constraint drives the
    // manual `open_return_job` navigation only (decision.engine.ts) — it credits no inventory, authorizes
    // no refund and performs no disposition, so an expected return may carry it from the moment the
    // package is known to be coming back.
    await ensureReturnedUndeliveredConstraint(qb, {
      lasyncroOrderId,
      returnJobId,
      now,
    });

    console.info('[RETURN_JOB_CARRIER_EVENT_CREATED]', {
      returnJobId,
      shopId,
      lasyncroOrderId,
      status: 'expected',
      expectedFromParcelId: parcel?.parcelId ?? null,
      parcelEvidence: parcel?.basis ?? 'none',
      expectedLines,
      triggeringParcelTrackingEventId,
    });

    // operatorId: null — see WriteAuditLogInput's decision record.
    await writeAuditLog(qb as Knex.Transaction, {
      shopId,
      operatorId: null,
      actionType: 'return_job_create',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: {
        origin: 'undelivered_return',
        source: 'carrier_webhook',
        status: 'expected',
        lasyncroOrderId,
        triggeringParcelTrackingEventId,
        expected_from_parcel_id: parcel?.parcelId ?? null,
        parcel_evidence: parcel?.basis ?? 'none',
        expected_lines: expectedLines,
        unlinked_refunds: unlinkedRefunds.length,
      },
    });

    return returnJobId;
  };

  if (trx) {
    return runWith(trx);
  }
  return withTenant(shopId, (innerTrx) => runWith(innerTrx));
}

// ─── Shared cascade — condition determines what happens next ─────────────────
// Used by both processReturnLine (existing refund-linked lines) and
// createManualReturnLine (scan-intake lines with no refund yet). Same
// physical item, same cascade — condition doesn't care where the line
// came from.
async function applyReturnLineCascade(
  trx: Knex | Knex.Transaction,
  input: { shopId: number; returnJobId: string; lasyncroVariantId: string; quantityReceived: number; itemCondition: ItemCondition }
): Promise<void> {
  const { shopId, returnJobId, lasyncroVariantId, quantityReceived, itemCondition } = input;
  const now = new Date();

  if (itemCondition === 'resellable') {
    // A single order may have several returns with different claimants.
    await createStowTask(trx as Knex.Transaction, {
      shopId,
      lasyncroVariantId,
      quantity: quantityReceived,
      trigger: 'return_restock',
      returnJobId,
    });
    console.info('[RETURN_LINE_RESELLABLE]', { returnJobId, variantId: lasyncroVariantId, qty: quantityReceived });
  }

  if (itemCondition === 'repackable') {
    const seqResult = await trx.raw(`
      UPDATE shop_wms_settings
      SET prob_label_sequence = prob_label_sequence + 1, updated_at = NOW()
      WHERE shop_id = ?
      RETURNING prob_label_sequence, problem_bin_location
    `, [shopId]);
    const seqRow = seqResult.rows[0];
    if (!seqRow?.problem_bin_location) {
      throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
    }

    const probLabel = `PROB-${shopId}-${String(seqRow.prob_label_sequence).padStart(4, '0')}`;
    const problemBin = seqRow.problem_bin_location;

    await trx('problem_center_tasks').insert({
      shop_id: shopId,
      status: 'open',
      source: 'returns',
      source_exception_id: returnJobId,
      lasyncro_variant_id: lasyncroVariantId,
      quantity: quantityReceived,
      exception_type: 'repackaging_required',
      problem_bin_location: problemBin,
      notes: probLabel,
    });
    console.info('[RETURN_LINE_REPACKABLE]', { returnJobId, variantId: lasyncroVariantId, probLabel });
  }

  if (itemCondition === 'damaged' || itemCondition === 'unsellable') {
    await trx('return_jobs')
      .where({ return_job_id: returnJobId })
      .update({ status: 'awaiting_decision', updated_at: now });
    console.info('[RETURN_LINE_FLAGGED]', { returnJobId, itemCondition, variantId: lasyncroVariantId });
  }
}

/**
 * Release D — a return never takes in more than its order shipped. Counts what the desk already received for this
 * order and item on returns of the same origin, so partial returns add up and an early receipt cannot be taken in
 * again when its refund arrives. The lock makes concurrent scans of one order line wait for each other.
 */
async function assertIntakeWithinOrder(
  trx: Knex | Knex.Transaction,
  input: { shopId: number; orderId: string; variantId: string; origin: string; quantity: number; refundLine?: boolean }
): Promise<void> {
  const { shopId, orderId, variantId, origin, quantity } = input;
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`return-intake:${shopId}:${orderId}:${variantId}`]);
  const { rows } = await trx.raw(`
    SELECT COALESCE((SELECT SUM(u.quantity) FROM order_revenue_units u
             WHERE u.lasyncro_order_id = :orderId AND u.lasyncro_variant_id = :variantId), 0) AS ordered,
           COALESCE((SELECT SUM(l.refunded_quantity) FROM refund_execution_line_items l
             JOIN order_revenue_units u ON u.lasyncro_revenue_unit_id = l.lasyncro_revenue_unit_id
             WHERE u.lasyncro_order_id = :orderId AND u.lasyncro_variant_id = :variantId
               AND l.lasyncro_refund_execution_id IS NOT NULL), 0) AS refunded,
           COALESCE((SELECT SUM(l.quantity_received) FROM refund_execution_line_items l
             JOIN order_revenue_units u ON u.lasyncro_revenue_unit_id = l.lasyncro_revenue_unit_id
             JOIN return_jobs j ON j.shop_id = :shopId AND j.origin = :origin AND j.return_job_id = l.return_job_id
             WHERE u.lasyncro_order_id = :orderId AND u.lasyncro_variant_id = :variantId
               AND l.lasyncro_refund_execution_id IS NULL AND l.processed_at IS NOT NULL), 0) AS early,
           COALESCE((SELECT SUM(l.quantity_received) FROM refund_execution_line_items l
             JOIN order_revenue_units u ON u.lasyncro_revenue_unit_id = l.lasyncro_revenue_unit_id
             JOIN return_jobs j ON j.shop_id = :shopId AND j.origin = :origin
               AND (j.return_job_id = l.return_job_id
                 OR (l.return_job_id IS NULL AND j.lasyncro_refund_execution_id = l.lasyncro_refund_execution_id))
             WHERE u.lasyncro_order_id = :orderId AND u.lasyncro_variant_id = :variantId AND l.processed_at IS NOT NULL), 0) AS received
  `, { shopId, orderId, variantId, origin });
  // A receipt taken before its refund already covers that refund. Its line then adds only what is still to arrive;
  // any further physical unit is scanned in.
  if (input.refundLine && Number(rows[0].early) > 0 && quantity > Math.max(0, Number(rows[0].refunded) - Number(rows[0].received))) {
    throw new ReturnIntakeError('Already received before the refund arrived. Enter 0 for units already counted');
  }
  if (quantity + Number(rows[0].received) > Number(rows[0].ordered)) {
    throw new ReturnIntakeError(`Quantity exceeds what was ordered: ${rows[0].ordered} ordered, ${rows[0].received} already received`);
  }
}

/**
 * Makes the shortfall tasks of one order line's returns say what is missing now. Runs under the intake lock, after a
 * receipt quantity was saved. Units received before their refund cover one refunded unit each, in the order the
 * refund lines were first saved. Tasks already resolved stay untouched; a shortage that has arrived is closed, not
 * removed.
 */
async function reconcileReturnShortfalls(
  trx: Knex | Knex.Transaction,
  input: { shopId: number; orderId: string; variantId: string; origin: string; operatorId: number; savedReturnJobId?: string }
): Promise<void> {
  const { shopId, orderId, variantId, origin, operatorId, savedReturnJobId } = input;
  const { rows: lines } = await trx.raw(`
    SELECT j.return_job_id, l.lasyncro_refund_execution_id, l.refunded_quantity, l.quantity_received
      FROM refund_execution_line_items l
      JOIN order_revenue_units u ON u.lasyncro_revenue_unit_id = l.lasyncro_revenue_unit_id
      JOIN return_jobs j ON j.shop_id = :shopId AND j.origin = :origin
        AND (j.return_job_id = l.return_job_id
          OR (l.return_job_id IS NULL AND j.lasyncro_refund_execution_id = l.lasyncro_refund_execution_id))
     WHERE u.lasyncro_order_id = :orderId AND u.lasyncro_variant_id = :variantId AND l.processed_at IS NOT NULL
     ORDER BY l.processed_at, l.lasyncro_refund_line_item_id
  `, { shopId, orderId, variantId, origin });
  // A line claims units when a refund made it or units it names are still missing; any other line is a receipt
  // taken before a refund.
  const claims = (l: any) => l.lasyncro_refund_execution_id !== null || l.refunded_quantity > l.quantity_received;
  const early = lines.filter((l: any) => !claims(l)).reduce((sum: number, l: any) => sum + l.quantity_received, 0);
  const refundLines = lines.filter(claims);

  let earlyLeft = early;
  // The return just saved is recalculated even when its line no longer claims anything.
  const jobs = new Map<string, { claimed: number; missing: number }>(
    savedReturnJobId ? [[savedReturnJobId, { claimed: 0, missing: 0 }]] : []);
  for (const saved of refundLines) {
    const gap = Math.max(0, saved.refunded_quantity - saved.quantity_received);
    const covered = Math.min(earlyLeft, gap);
    earlyLeft -= covered;
    const job = jobs.get(saved.return_job_id) ?? { claimed: 0, missing: 0 };
    jobs.set(saved.return_job_id, { claimed: job.claimed + saved.refunded_quantity, missing: job.missing + gap - covered });
  }

  const now = new Date();
  for (const [returnJobId, { claimed, missing }] of jobs) {
    const identity = {
      shop_id: shopId, source: 'returns', source_exception_id: returnJobId,
      lasyncro_variant_id: variantId, exception_type: 'return_shortfall',
    };
    const tasks = await trx('problem_center_tasks').where(identity).orderBy('created_at').forUpdate()
      .select('problem_task_id', 'status', 'quantity', 'resolution_action', 'notes');
    const open = tasks.filter((task) => ['open', 'investigating'].includes(task.status));
    // What someone already decided on is not reported again.
    const decided = tasks.filter((task) => !open.includes(task) && task.resolution_action !== 'units_received')
      .reduce((sum, task) => sum + Number(task.quantity), 0);
    const wanted = Math.max(0, missing - decided);

    const [kept, ...extra] = wanted > 0 ? open : [];
    const closing = wanted > 0 ? extra : open;
    if (closing.length > 0) {
      await trx('problem_center_tasks').where({ shop_id: shopId })
        .whereIn('problem_task_id', closing.map((task) => task.problem_task_id))
        .update({
          status: 'resolved', resolution_action: 'units_received', resolution_notes: 'Closed automatically: the units were received',
          resolved_by: operatorId, resolved_at: now, updated_at: now,
        });
    }
    if (kept && Number(kept.quantity) !== wanted) {
      await trx('problem_center_tasks').where({ shop_id: shopId, problem_task_id: kept.problem_task_id }).update({
        quantity: wanted, updated_at: now,
        notes: [kept.notes, `Missing units changed from ${kept.quantity} to ${wanted} after a receipt`].filter(Boolean).join('. '),
      });
    } else if (!kept && wanted > 0) {
      await trx('problem_center_tasks').insert({
        ...identity, status: 'open', quantity: wanted, notes: `Customer claimed ${claimed} units, ${wanted} did not arrive`,
      });
      console.info('[RETURN_SHORTFALL]', { returnJobId, claimed, missing: wanted });
    }
  }
}

/** A refused intake; the transaction rolls back whole. */
export class ReturnIntakeError extends Error {}

// ─── Process Line Item ────────────────────────────────────────────────────────
export async function processReturnLine(
  input: ProcessReturnLineInput
): Promise<void> {
  const { shopId, returnJobId, refundLineItemId, itemCondition, quantityReceived, conditionNotes, operatorId } = input;

  await withTenant(shopId, async (trx) => {
    // Validate job exists and is in progress
    const job = await trx('return_jobs')
      .where({ return_job_id: returnJobId, shop_id: shopId })
      .select('status', 'origin', 'lasyncro_refund_execution_id')
      .first();

    if (!job) throw new Error(`[RETURN_LINE_PROCESS] Job not found: ${returnJobId}`);
    if (!['pending', 'in_progress'].includes(job.status)) {
      throw new Error(`[RETURN_LINE_PROCESS] Job not processable: ${job.status}`);
    }

    // Fetch line item + variant for cascade
    const line = await trx('refund_execution_line_items as reli')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .where('reli.lasyncro_refund_line_item_id', refundLineItemId)
      .select(
        'reli.lasyncro_refund_line_item_id',
        'reli.refunded_quantity',
        'reli.return_job_id',
        'reli.lasyncro_refund_execution_id',
        'oru.lasyncro_order_id',
        'oru.lasyncro_variant_id',
      )
      .forUpdate('reli')
      .first();

    const belongs = line && (line.return_job_id
      ? line.return_job_id === returnJobId
      : line.lasyncro_refund_execution_id === job.lasyncro_refund_execution_id);
    if (!belongs) throw new Error(`[RETURN_LINE_PROCESS] Line item not found: ${refundLineItemId}`);
    const taken = await trx('refund_execution_line_items')
      .where({ lasyncro_refund_line_item_id: refundLineItemId }).whereNotNull('processed_at').where('quantity_received', '>', 0)
      .first('processed_at');
    // A line saved with nothing received wrote no stock, so a late arrival can still be received on it.
    if (taken) throw new ReturnIntakeError('This line was already received');
    await assertIntakeWithinOrder(trx, {
      shopId, orderId: line.lasyncro_order_id, variantId: line.lasyncro_variant_id, origin: job.origin, quantity: quantityReceived,
      refundLine: line.lasyncro_refund_execution_id !== null,
    });
    const savedBefore = await trx('refund_execution_line_items')
      .where({ lasyncro_refund_line_item_id: refundLineItemId }).whereNotNull('processed_at').first('processed_at');

    const now = new Date();

    // Update line item condition
    await trx('refund_execution_line_items')
      .where({ lasyncro_refund_line_item_id: refundLineItemId })
      .update({
        item_condition: itemCondition,
        quantity_received: quantityReceived,
        condition_notes: conditionNotes ?? null,
        processed_by: operatorId,
        // A second save keeps the line's first place in the order early receipts are used up in.
        processed_at: savedBefore?.processed_at ?? now,
      });

    // Mark job in_progress
    await trx('return_jobs')
      .where({ return_job_id: returnJobId })
      .update({ status: 'in_progress', updated_at: now });

    // ── CASCADE ──────────────────────────────────────────────────────────────
    if (quantityReceived > 0) await applyReturnLineCascade(trx, {
      shopId,
      returnJobId,
      lasyncroVariantId: line.lasyncro_variant_id,
      quantityReceived,
      itemCondition,
    });

    await reconcileReturnShortfalls(trx, {
      shopId, orderId: line.lasyncro_order_id, variantId: line.lasyncro_variant_id, origin: job.origin, operatorId,
      savedReturnJobId: returnJobId,
    });

    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId,
      actionType: 'return_line_process',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: { refundLineItemId, itemCondition, quantityReceived, variantId: line.lasyncro_variant_id },
    });
  });
}

// ─── Complete Job ─────────────────────────────────────────────────────────────
export async function completeReturnJob(
  input: CompleteReturnJobInput
): Promise<void> {
  const { shopId, returnJobId, operatorId, returnReason, returnNotes } = input;
  await withTenant(shopId, async (trx) => {
    const job = await trx('return_jobs')
      .where({ return_job_id: returnJobId, shop_id: shopId })
      .select('status', 'origin', 'lasyncro_refund_execution_id')
      .first();
    if (!job) throw new Error(`[RETURN_JOB_COMPLETE] Job not found: ${returnJobId}`);
    // RC01/RC07: an expected return has not been physically received. Completing it would close a
    // custody record for goods nobody has inspected, on carrier evidence alone.
    if (job.status === 'expected') {
      throw new Error(`[RETURN_JOB_COMPLETE] Expected return not physically received — scan the parcel first`);
    }
    if (job.status === 'awaiting_decision') {
      throw new Error(`[RETURN_JOB_COMPLETE] Job has items awaiting owner decision — cannot complete`);
    }
    // Reason required for customer_return jobs only — undelivered_return
    // has no customer decision involved, nothing to attribute a reason to.
    // Written to return_jobs unconditionally (WEB-RETURN-02 fix) — a
    // scan-intake job can complete before its refund webhook ever
    // arrives, so return_jobs is the only guaranteed-available target.
    // Also mirrored onto refund_executions immediately when a link
    // already exists, so existing readers of refund_executions.return_reason
    // stay correct without waiting on the reconciliation step.
    if (job.origin === 'customer_return') {
      if (!returnReason) {
        throw new Error(`[RETURN_JOB_COMPLETE] return_reason required to complete a customer_return job`);
      }
      if (job.lasyncro_refund_execution_id) {
        await trx('refund_executions')
          .where('lasyncro_refund_execution_id', job.lasyncro_refund_execution_id)
          .update({ return_reason: returnReason, return_notes: returnNotes ?? null });
      }
    }

    const now = new Date();
    await trx('return_jobs')
      .where({ return_job_id: returnJobId })
      .update({
        status: 'complete',
        completed_at: now,
        updated_at: now,
        return_reason: job.origin === 'customer_return' ? returnReason : null,
        return_notes: job.origin === 'customer_return' ? (returnNotes ?? null) : null,
      });
    
    console.info('[RETURN_JOB_COMPLETED]', { returnJobId, shopId, operatorId, returnReason });
    
    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId,
      actionType: 'return_job_complete',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: {},
    });
  });
}

// ─── Owner Decision ───────────────────────────────────────────────────────────
export async function setOwnerDecision(
  input: SetOwnerDecisionInput
): Promise<void> {
  const { shopId, returnJobId, decision, decisionNotes, decidedBy } = input;

  await withTenant(shopId, async (trx) => {
    const job = await trx('return_jobs')
      .where({ return_job_id: returnJobId, shop_id: shopId })
      .select('status', 'origin', 'lasyncro_order_id')
      .first();

    if (!job) throw new Error(`[OWNER_DECISION] Job not found: ${returnJobId}`);
    // RC07: carrier observations never authorize disposition. 'reship', 'initiate_refund' and
    // 'write_off' all presuppose an inspected physical parcel; an expected return has none yet.
    if (job.status === 'expected') {
      throw new Error(`[OWNER_DECISION] Expected return not physically received — no disposition is authorized yet`);
    }

    const now = new Date();

    await trx('return_jobs')
      .where({ return_job_id: returnJobId })
      .update({
        owner_decision: decision,
        decision_notes: decisionNotes ?? null,
        decision_by: decidedBy,
        decision_at: now,
        status: decision === 'reship' ? 'complete' : 'awaiting_decision',
        updated_at: now,
      });

    // ── CASCADE on decision ───────────────────────────────────────────────────

    if (decision === 'reship') {
      // Unblock order — remove returned_undelivered constraint
      await resolveReturnedUndeliveredConstraint(trx, {
        shopId,
        lasyncroOrderId: job.lasyncro_order_id,
        returnJobId,
        now,
      });

      // The order may also wait for stock: the shop job checks that.
      await enqueueShopSnapshotJob(trx, shopId);

      console.info('[RETURN_DECISION_RESHIP]', { returnJobId, orderId: job.lasyncro_order_id });
    }

    if (decision === 'write_off') {
      // Fetch all damaged/unsellable line items for this job to write off inventory
      const lines = await trx('refund_execution_line_items as reli')
        .join('refund_executions as re', 're.lasyncro_refund_execution_id', 'reli.lasyncro_refund_execution_id')
        .where('re.lasyncro_order_id', job.lasyncro_order_id)
        .whereIn('reli.item_condition', ['damaged', 'unsellable'])
        .select('oru.lasyncro_variant_id', 'reli.quantity_received')
        .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id');

      for (const line of lines) {
        if (!line.quantity_received) continue;
        // Write-off inventory movement — negative quantity, distinct type for Finances traceability
        const { randomUUID } = await import('crypto');
        // Write-off location must be the configured problem bin.
        const wmsSettings = await trx('shop_wms_settings')
          .where({ shop_id: shopId })
          .select('problem_bin_location')
          .first();

        if (!wmsSettings?.problem_bin_location) {
          throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
        }

        const writeOffLocation = wmsSettings.problem_bin_location;

        await trx('inventory_movements').insert({
          lasyncro_inventory_movement_id: randomUUID(),
          shop_id: shopId,
          lasyncro_variant_id: line.lasyncro_variant_id,
          location_code: writeOffLocation,
          movement_type: 'write_off_return',
          quantity_delta: -line.quantity_received,
          reference_id: returnJobId,
          reference_type: 'return_job',
          occurred_at: now,
          operator_id: decidedBy,       // traceability: owner/admin who made write-off decision
          triggered_by: 'manual',       // traceability: manual return processing
        });
        console.info('[RETURN_WRITE_OFF]', { returnJobId, variantId: line.lasyncro_variant_id, qty: line.quantity_received });
      }

      await trx('return_jobs')
        .where({ return_job_id: returnJobId })
        .update({ status: 'complete', completed_at: now, updated_at: now });
    }

    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId: decidedBy,
      actionType: 'return_decision_set',
      entityType: 'return_job',
      entityId: returnJobId,
      metadata: { decision, origin: job.origin },
    });
  });
}

// ─── Owner Decision — PER LINE (customer_return, damaged/unsellable) ─────────
//
// Replaces setOwnerDecision's per-JOB semantics for customer_return lines.
// A multi-line order can have different lines dispositioned differently
// (one reshipped, one written off) — setOwnerDecision incorrectly applied
// one decision to every damaged/unsellable line on the order at once.
// This scopes write-off (and any future per-line cascade) to exactly the
// one line passed in. Job auto-completes once every damaged/unsellable
// line on it has a decision — not on the first decision made.
export async function setLineOwnerDecision(
  input: SetLineOwnerDecisionInput
): Promise<void> {
  const { shopId, lineItemId, decision, decisionNotes, decidedBy } = input;

  await withTenant(shopId, async (trx) => {
    const line = await trx('refund_execution_line_items as reli')
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'reli.lasyncro_refund_execution_id')
      .join('return_jobs as rj', function () {
        this.on('rj.return_job_id', '=', 'reli.return_job_id')
          .orOn('rj.lasyncro_refund_execution_id', '=', 'reli.lasyncro_refund_execution_id');
      })
      .where('reli.lasyncro_refund_line_item_id', lineItemId)
      .where('rj.shop_id', shopId)
      .select(
        'reli.lasyncro_refund_line_item_id',
        'reli.item_condition',
        'reli.quantity_received',
        'oru.lasyncro_variant_id',
        'rj.return_job_id',
        'rj.origin',
      )
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .first();

    if (!line) throw new Error(`[LINE_DECISION] Line item not found: ${lineItemId}`);
    if (!['damaged', 'unsellable'].includes(line.item_condition)) {
      throw new Error(`[LINE_DECISION] Line item condition does not require a decision: ${line.item_condition}`);
    }

    const now = new Date();

    await trx('refund_execution_line_items')
      .where({ lasyncro_refund_line_item_id: lineItemId })
      .update({
        owner_decision: decision,
        decision_notes: decisionNotes ?? null,
        decision_by: decidedBy,
        decision_at: now,
      });

    // ── CASCADE — scoped to THIS line only ──────────────────────────────────

    if (decision === 'write_off' && line.quantity_received) {
      const { randomUUID } = await import('crypto');
      const wmsSettings = await trx('shop_wms_settings')
        .where({ shop_id: shopId })
        .select('problem_bin_location')
        .first();

      if (!wmsSettings?.problem_bin_location) {
        throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
      }

      const writeOffLocation = wmsSettings.problem_bin_location;

      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: randomUUID(),
        shop_id: shopId,
        lasyncro_variant_id: line.lasyncro_variant_id,
        location_code: writeOffLocation,
        movement_type: 'write_off_return',
        quantity_delta: -line.quantity_received,
        reference_id: lineItemId, // line-scoped now, not the whole job
        reference_type: 'return_line_item',
        occurred_at: now,
        operator_id: decidedBy,
        triggered_by: 'manual',
      });
      console.info('[RETURN_LINE_WRITE_OFF]', { lineItemId, returnJobId: line.return_job_id, variantId: line.lasyncro_variant_id, qty: line.quantity_received });
    }

    if (decision === 'reship' && line.origin === 'undelivered_return') {
      // Only undelivered_return jobs carry the returned_undelivered order
      // constraint — a customer_return line has no such block to resolve.
      await resolveReturnedUndeliveredConstraint(trx, {
        shopId,
        returnJobId: line.return_job_id,
        now,
      });
      await enqueueShopSnapshotJob(trx, shopId);
    }

    // ── JOB COMPLETION — only once every damaged/unsellable line is decided ──
    const undecidedCount = await trx('refund_execution_line_items')
      .where({ return_job_id: line.return_job_id })
      .whereIn('item_condition', ['damaged', 'unsellable'])
      .whereNull('owner_decision')
      .count<{ count: string }>('lasyncro_refund_line_item_id as count')
      .first();

    if (Number(undecidedCount?.count ?? 0) === 0) {
      await trx('return_jobs')
        .where({ return_job_id: line.return_job_id })
        .update({ status: 'complete', completed_at: now, updated_at: now });
      console.info('[RETURN_JOB_ALL_LINES_DECIDED]', { returnJobId: line.return_job_id });
    }

    await writeAuditLog(trx as Knex.Transaction, {
      shopId,
      operatorId: decidedBy,
      actionType: 'return_line_decision_set',
      entityType: 'refund_execution_line_item',
      entityId: lineItemId,
      metadata: { decision, returnJobId: line.return_job_id, origin: line.origin },
    });
  });
}

// ─── List Jobs (mobile) ───────────────────────────────────────────────────────
export async function listReturnJobs(shopId: number): Promise<unknown[]> {
  return withTenant(shopId, async (trx) => {
    return trx('return_jobs as rj')
      .leftJoin('orders as o', 'o.lasyncro_order_id', 'rj.lasyncro_order_id')
      .leftJoin('external_order_identity_map as eoim', 'eoim.lasyncro_order_id', 'rj.lasyncro_order_id')
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .where('rj.shop_id', shopId)
      .whereNotIn('rj.status', ['complete'])
      .select(
        'rj.return_job_id',
        'rj.origin',
        'rj.status',
        'rj.undelivered_reason',
        'rj.owner_decision',
        'rj.notes',
        'rj.created_at',
        'eoim.external_order_id', 'eoim.external_order_name',
        're.total_refund_amount',
        're.executed_at as refund_executed_at',
      )
      .orderBy('rj.created_at', 'asc');
  });
}

// ─── Get Single Job (web brief screen, WEB-RETURN-01) ─────────────────────────
export async function getReturnJob(
  shopId: number,
  returnJobId: string
): Promise<unknown | null> {
  return withTenant(shopId, async (trx) => {
    const job = await trx('return_jobs as rj')
      .leftJoin('orders as o', 'o.lasyncro_order_id', 'rj.lasyncro_order_id')
      .leftJoin('external_order_identity_map as eoim', 'eoim.lasyncro_order_id', 'rj.lasyncro_order_id')
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .where('rj.shop_id', shopId)
      .where('rj.return_job_id', returnJobId)
      .select(
        'rj.return_job_id',
        'rj.lasyncro_refund_execution_id',
        'rj.origin',
        'rj.status',
        'rj.undelivered_reason',
        'rj.owner_decision',
        'rj.notes',
        'rj.claimed_by',
        'rj.claimed_at',
        'rj.created_at',
        'eoim.external_order_id', 'eoim.external_order_name',
        're.total_refund_amount',
        're.executed_at as refund_executed_at',
      )
      .first();

    if (!job) return null;

    const lines = await trx('refund_execution_line_items as reli')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oru.lasyncro_variant_id')
      .where((qb) => {
        if (job.lasyncro_refund_execution_id) {
          qb.where('reli.lasyncro_refund_execution_id', job.lasyncro_refund_execution_id);
        } else {
          qb.where('reli.return_job_id', returnJobId);
        }
      })
      .select(
        'reli.lasyncro_refund_line_item_id',
        'reli.refunded_quantity',
        'reli.item_condition',
        'reli.quantity_received',
        'reli.processed_at',
        'v.title as variant_title',
        'v.sku',
      );

    return { ...job, lines };
  });
}

// ─── List Items Awaiting Owner Decision (web) ─────────────────────────────────
export interface ReturnDecisionLine {
  id: string; // lasyncro_refund_line_item_id
  variant_title: string | null;
  sku: string | null;
  quantity: number | null;
  item_condition: 'damaged' | 'unsellable';
  condition_notes: string | null;
  owner_decision: OwnerDecision | null;
  decision_notes: string | null;
  decided_at: string | null;
}

export interface ReturnDecisionGroup {
  return_job_id: string;
  external_order_id: string | null;
  external_order_name: string | null;
  created_at: string;
  total_refund_amount: number;
  lines: ReturnDecisionLine[];
}

// Order-level groups, one per awaiting_decision job — replaces the old
// flat per-line list. A job stays awaiting_decision until every
// damaged/unsellable line has a decision (see setLineOwnerDecision),
// so this returns ALL such lines per job, decided or not, so the modal
// can show mixed state correctly rather than only ever showing pending
// lines and hiding ones already resolved on a still-open job.
export async function listItemsAwaitingDecision(shopId: number): Promise<ReturnDecisionGroup[]> {
  return withTenant(shopId, async (trx) => {
    /**
     * TWO LEGITIMATE LINKAGE PATHS (RET-DECISION-LIST)
     * ------------------------------------------------
     * A. customer_return    — the line hangs off the job's refund execution
     *                         (rj.lasyncro_refund_execution_id) or, when it
     *                         was scanned before a refund or the refund does
     *                         not cover it, off the job itself. Inspection
     *                         asks for the decision, not the refund: without
     *                         this the job can neither be decided nor
     *                         completed (PLAN-ACCESS-01 B3). Same linkage as
     *                         setLineOwnerDecision. total_refund_amount comes
     *                         from the refund, and is 0 without one.
     * B. undelivered_return — the carrier sent the parcel back, so there is
     *                         no refund execution at all: both
     *                         createUndeliveredReturnJob and
     *                         createReturnJobFromCarrierEvent write
     *                         lasyncro_refund_execution_id = null. The
     *                         line's own return_job_id is the only link
     *                         back to the job, and nothing was refunded.
     *
     * Kept as two explicit branches rather than one OR-join: the join keys
     * differ (refund execution vs return job) and so does the refund total,
     * so a single ambiguous join would silently mix the two semantics.
     * Both branches carry the same rj.shop_id filter inside the same
     * withTenant transaction, and both normalize into ReturnDecisionGroup.
     */
    const lineColumns = [
      'rj.return_job_id',
      'rj.created_at',
      'eoim.external_order_id', 'eoim.external_order_name',
      'reli.lasyncro_refund_line_item_id as line_id',
      'reli.quantity_received',
      'reli.item_condition',
      'reli.condition_notes',
      'reli.owner_decision',
      'reli.decision_notes',
      'reli.decision_at',
      'v.title as variant_title',
      'v.sku',
    ];

    const customerReturnRows = await trx('return_jobs as rj')
      .join('external_order_identity_map as eoim', 'eoim.lasyncro_order_id', 'rj.lasyncro_order_id')
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .join('refund_execution_line_items as reli', function () {
        this.on('reli.lasyncro_refund_execution_id', '=', 'rj.lasyncro_refund_execution_id')
          .orOn('reli.return_job_id', '=', 'rj.return_job_id');
      })
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oru.lasyncro_variant_id')
      .where('rj.shop_id', shopId)
      .where('rj.status', 'awaiting_decision')
      .where('rj.origin', 'customer_return')
      .whereIn('reli.item_condition', ['damaged', 'unsellable'])
      .select(...lineColumns, 're.total_refund_amount');

    const undeliveredReturnRows = await trx('return_jobs as rj')
      .join('external_order_identity_map as eoim', 'eoim.lasyncro_order_id', 'rj.lasyncro_order_id')
      .join('refund_execution_line_items as reli', 'reli.return_job_id', 'rj.return_job_id')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oru.lasyncro_variant_id')
      .where('rj.shop_id', shopId)
      .where('rj.status', 'awaiting_decision')
      .where('rj.origin', 'undelivered_return')
      .whereIn('reli.item_condition', ['damaged', 'unsellable'])
      .select(...lineColumns, trx.raw('NULL::numeric AS total_refund_amount'));

    // Single ordering over the merged set — one query per branch cannot
    // preserve the previous cross-job created_at ordering on its own.
    const rows = [...customerReturnRows, ...undeliveredReturnRows].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    const groups = new Map<string, ReturnDecisionGroup>();
    for (const row of rows) {
      if (!groups.has(row.return_job_id)) {
        groups.set(row.return_job_id, {
          return_job_id: row.return_job_id,
          external_order_id: row.external_order_id,
          external_order_name: row.external_order_name,
          created_at: row.created_at,
          total_refund_amount: Number(row.total_refund_amount ?? 0),
          lines: [],
        });
      }
      groups.get(row.return_job_id)!.lines.push({
        id: row.line_id,
        variant_title: row.variant_title,
        sku: row.sku,
        quantity: row.quantity_received,
        item_condition: row.item_condition,
        condition_notes: row.condition_notes,
        owner_decision: row.owner_decision,
        decision_notes: row.decision_notes,
        decided_at: row.decision_at,
      });
    }
    return Array.from(groups.values());
  });
}

/**
 * RESOLVE-OR-CREATE-OR-CLAIM (scan intake)
 * ------------------------------------------
 * Unifies three cases behind one scan action, matching the pack free-scan
 * UX: scan → session pops open ready to work, no separate claim step.
 *
 * 1. No return_job exists for this order → create one directly claimed
 *    by the scanning operator. lasyncro_refund_execution_id is null —
 *    this may predate any Shopify refund entirely (Type B intake).
 * 2. A pending (unclaimed) job exists → claim it for this operator.
 * 3. A job already in_progress/awaiting_decision exists → return as-is;
 *    claimedByOther flags if a different operator holds it, so the UI
 *    can warn rather than silently reassign.
 */
/**
 * Physical return intake. S7 additions (RC05/RC08):
 *   - an EXPECTED return (created from carrier return-to-sender evidence) can be claimed here: the
 *     physical scan is the receipt that carrier evidence alone never was, and it moves the job to
 *     'in_progress' so the existing inspection and disposition path applies unchanged;
 *   - when several expected packages of the same order are outstanding, the scan resolves none of
 *     them. It reports the candidates and writes nothing; `preferredReturnJobId` lets the operator's
 *     explicit choice come back. Picking "the newest" would attach the wrong package's expected
 *     contents to the parcel in the operator's hands.
 * Every pre-S7 status behaves exactly as before.
 */
export async function resolveOrCreateReturnJobForScan(
  shopId: number,
  lasyncroOrderId: string,
  operatorId: number,
  preferredReturnJobId?: string
): Promise<ScanIntakeResult> {
  return withTenant(shopId, async (trx) => {
    // Serialize scan claims even before the first return job exists.
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `return-scan:${shopId}:${lasyncroOrderId}`,
    ]);
    const rows = await trx('return_jobs')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
      .whereNotIn('status', ['complete'])
      .orderBy('created_at', 'desc')
      .select('return_job_id', 'status', 'claimed_by', 'expected_from_parcel_id')
      .forUpdate();

    const now = new Date();
    // B4: a pending job this operator created is already theirs.
    const mayStart = (job?: { claimed_by: number | null }) =>
      assertMayStartWork(trx, shopId, operatorId, async () => job?.claimed_by === operatorId);

    const claimExpected = async (job: any): Promise<ScanIntakeResult> => {
      await mayStart(job);
      await trx('return_jobs')
        .where({ return_job_id: job.return_job_id, shop_id: shopId })
        .update({ status: 'in_progress', claimed_by: operatorId, claimed_at: now, updated_at: now });

      await writeAuditLog(trx as Knex.Transaction, {
        shopId,
        operatorId,
        actionType: 'return_job_claim',
        entityType: 'return_job',
        entityId: job.return_job_id,
        metadata: { via: 'scan_intake', from_status: 'expected', expected_from_parcel_id: job.expected_from_parcel_id ?? null },
      });

      console.info('[RETURN_JOB_EXPECTED_RECEIVED]', { returnJobId: job.return_job_id, shopId, lasyncroOrderId, operatorId });

      return { returnJobId: job.return_job_id, status: 'in_progress', isNew: false, claimedByOther: false };
    };

    if (rows.length === 0) {
      if (preferredReturnJobId) {
        throw new Error(`[RETURN_SCAN] Return job is not an open return of this order: ${preferredReturnJobId}`);
      }
      await mayStart();
      const [job] = await trx('return_jobs')
        .insert({
          shop_id: shopId,
          origin: 'customer_return',
          lasyncro_refund_execution_id: null,
          lasyncro_order_id: lasyncroOrderId,
          status: 'in_progress',
          claimed_by: operatorId,
          claimed_at: now,
          source: 'scan_intake',
        })
        .returning('return_job_id');

      const returnJobId = job.return_job_id ?? job;

      console.info('[RETURN_JOB_CREATED_FROM_SCAN]', { returnJobId, shopId, lasyncroOrderId, operatorId });

      await writeAuditLog(trx as Knex.Transaction, {
        shopId,
        operatorId,
        actionType: 'return_job_create',
        entityType: 'return_job',
        entityId: returnJobId,
        metadata: { source: 'scan_intake', lasyncro_order_id: lasyncroOrderId },
      });

      return { returnJobId, status: 'in_progress', isNew: true, claimedByOther: false };
    }

    // An explicit operator choice wins, but only over this order's own open jobs.
    if (preferredReturnJobId) {
      const chosen = rows.find((r: any) => r.return_job_id === preferredReturnJobId);
      if (!chosen) {
        throw new Error(`[RETURN_SCAN] Return job is not an open return of this order: ${preferredReturnJobId}`);
      }
      if (chosen.status === 'expected') return claimExpected(chosen);
      if (chosen.status === 'pending') {
        await mayStart(chosen);
        await trx('return_jobs')
          .where({ return_job_id: chosen.return_job_id, shop_id: shopId })
          .update({ status: 'in_progress', claimed_by: operatorId, claimed_at: now, updated_at: now });
        await writeAuditLog(trx as Knex.Transaction, {
          shopId,
          operatorId,
          actionType: 'return_job_claim',
          entityType: 'return_job',
          entityId: chosen.return_job_id,
          metadata: { via: 'scan_intake' },
        });
        return { returnJobId: chosen.return_job_id, status: 'in_progress', isNew: false, claimedByOther: false };
      }
      return {
        returnJobId: chosen.return_job_id,
        status: chosen.status,
        isNew: false,
        claimedByOther: chosen.claimed_by !== null && chosen.claimed_by !== operatorId,
      };
    }

    // Preserve legacy order-level resumption, but never silently select one of several parcel returns.
    const active = rows.find((r: any) => r.status === 'pending' || r.status === 'in_progress');
    const expected = rows.filter((r: any) => r.status === 'expected');
    const processable = rows.filter((r: any) => ['expected', 'pending', 'in_progress'].includes(r.status));
    const candidates = processable.length > 1 && processable.some((r: any) => r.expected_from_parcel_id)
      ? processable
      : !active ? expected : [];
    if (candidates.length > 1) {
        const parcels = await trx('pack_parcels')
          .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
          .select('id', 'sequence');
        const sequenceOf = new Map(parcels.map((p: any) => [p.id, Number(p.sequence)]));
        console.warn('[RETURN_SCAN_EXPECTED_AMBIGUOUS]', { shopId, lasyncroOrderId, candidates: candidates.length });
        return {
          returnJobId: null,
          status: 'expected',
          isNew: false,
          claimedByOther: false,
          ambiguous: true,
          candidates: candidates.map((r: any) => ({
            returnJobId: r.return_job_id,
            parcelSequence: sequenceOf.get(r.expected_from_parcel_id) ?? null,
          })),
        };
    }
    if (!active && expected.length === 1) return claimExpected(expected[0]);

    const existing = active ?? rows[0];

    if (existing.status === 'pending') {
      await mayStart(existing);
      await trx('return_jobs')
        .where({ return_job_id: existing.return_job_id, shop_id: shopId })
        .update({ status: 'in_progress', claimed_by: operatorId, claimed_at: now, updated_at: now });

      await writeAuditLog(trx as Knex.Transaction, {
        shopId,
        operatorId,
        actionType: 'return_job_claim',
        entityType: 'return_job',
        entityId: existing.return_job_id,
        metadata: { via: 'scan_intake' },
      });

      return { returnJobId: existing.return_job_id, status: 'in_progress', isNew: false, claimedByOther: false };
    }

    return {
      returnJobId: existing.return_job_id,
      status: existing.status,
      isNew: false,
      claimedByOther: existing.claimed_by !== null && existing.claimed_by !== operatorId,
    };
  });
}

export async function createManualReturnLine(
  input: CreateManualReturnLineInput
): Promise<string> {
  const { shopId, returnJobId, scannedValue, quantityReceived, itemCondition, conditionNotes, operatorId } = input;
  return withTenant(shopId, async (trx) => {
    const resolved = await resolveBarcode(trx, shopId, scannedValue);
    if (!resolved) throw new Error(`[RETURN_LINE_MANUAL] Barcode not recognised: ${scannedValue}`);

    // Reuse order_revenue_units if this variant/order combo already has one
    // (it usually will — the order was fulfilled through us); otherwise this
    // is an edge case needing its own resolution, flagged not solved here.
    const job = await trx('return_jobs').where({ return_job_id: returnJobId, shop_id: shopId }).first();
    if (!job) throw new Error(`[RETURN_LINE_MANUAL] Return job not found: ${returnJobId}`);
    if (!['pending', 'in_progress'].includes(job.status)) {
      throw new Error(`[RETURN_LINE_MANUAL] Job not processable: ${job.status}`);
    }
    
    const revenueUnit = await trx('order_revenue_units')
      .where({ lasyncro_order_id: job.lasyncro_order_id, lasyncro_variant_id: resolved.lasyncro_variant_id })
      .select('lasyncro_revenue_unit_id')
      .first();
    if (!revenueUnit) throw new Error(`[RETURN_LINE_MANUAL] No matching order line for this variant — scan the order barcode first`);
    await assertIntakeWithinOrder(trx, {
      shopId, orderId: job.lasyncro_order_id, variantId: resolved.lasyncro_variant_id, origin: job.origin, quantity: quantityReceived,
    });

    const [line] = await trx('refund_execution_line_items')
      .insert({
        lasyncro_refund_line_item_id: trx.raw('gen_random_uuid()'),
        lasyncro_refund_execution_id: null,
        lasyncro_revenue_unit_id: revenueUnit.lasyncro_revenue_unit_id,
        return_job_id: returnJobId,
        refunded_quantity: quantityReceived,
        quantity_received: quantityReceived,
        item_condition: itemCondition,
        condition_notes: conditionNotes ?? null,
        processed_by: operatorId,
        processed_at: new Date(),
        source: 'scan_intake_manual',
      })
      .returning('lasyncro_refund_line_item_id');

    console.info('[RETURN_LINE_MANUAL_CREATED]', { returnJobId, variantId: resolved.lasyncro_variant_id, shopId });

    await applyReturnLineCascade(trx, {
      shopId,
      returnJobId,
      lasyncroVariantId: resolved.lasyncro_variant_id,
      quantityReceived,
      itemCondition,
    });
    await reconcileReturnShortfalls(trx, {
      shopId, orderId: job.lasyncro_order_id, variantId: resolved.lasyncro_variant_id, origin: job.origin, operatorId,
    });

    return line.lasyncro_refund_line_item_id;
  });
}
