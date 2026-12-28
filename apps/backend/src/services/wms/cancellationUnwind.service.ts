// apps/backend/src/services/wms/cancellationUnwind.service.ts

/**
 * CANCELLATION PHYSICAL UNWIND (INV-BLOCK-10b)
 * -------------------------------------------------------------------
 * orders.cancelled.ts handles the commercial side only. This service
 * handles the physical side: reservations held for an order that will
 * never ship, and units already picked into a tote.
 *
 * STAGE MATRIX (per line item, from order_line_item_warehouse_status):
 *   no row / awaiting_pick  → allocations released
 *   picking                 → unscanned allocations released; scanned
 *                             allocations RETAINED, problem task raised
 *   picked/packing/packed   → allocations RETAINED, problem task raised
 *   shipped                 → skipped, logged (that is a return, not a
 *                             cancellation — must not abort the commercial
 *                             cancellation, so no throw)
 *
 * WHY DELETE, NOT FLAG: pick_reservation_allocations has no status column
 * and CHECK (quantity > 0), so a row cannot be zeroed or marked. Deletion
 * is the only available mechanism. Picked allocations are retained because
 * pick_scan_log.reservation_allocation_id references them with NO FK, and
 * wms.controller.ts:2152 hard-requires the allocation for allocation-backed
 * picking — deleting one orphans live reads, not just history.
 *
 * COMPLETION GUARDS NEED NO CHANGE: pickScan.service.ts:412-439 and
 * wms.controller.ts:604 compare allocation count against DISTINCT confirmed
 * scans. Deleting unscanned allocations moves both sides together; retained
 * allocations already have a scan and self-satisfy.
 *
 * RESERVATION ACCOUNTING.
 * Unscanned allocations must reverse the reservation_hold written at batch
 * release. Cancellation therefore writes reservation_release movements and
 * restores inventory_truth.available_quantity while reducing
 * reserved_quantity.
 *
 * Already-picked stock is different: no inventory movement is written for
 * the picked unit here. It remains physically out of the bin and is routed
 * through Problem Center; inventory recovery occurs only on supervisor
 * resolution (re_stow → stow task).
 *
 * NOT ROUTED THROUGH pick_exceptions: httpReportPickException throws
 * ALLOCATION_PICK_EXCEPTION_NOT_READY for any allocation-backed line
 * (wms.controller.ts:1977-1987), which is every released line. The problem
 * task is written directly, as the returns writers do for return_shortfall.
 */
import { lockPoolEntry } from './blockedOrderRecovery.service.js';
import { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { cancelOnPhone } from '../phone/taskDeviceLock.service.js';
import { returnOrderAdmissions } from './orderAdmission.service.js';

const RETAIN_STATUSES = ['picking', 'picked', 'packing', 'packed'];

/**
 * GH-1145 R0-1 LOCK ORDER — shared with batchCancellation.service.ts:
 *   orders → pick_batches → pick_batch_orders → order_line_item_warehouse_status
 *   → pick_reservation_allocations → inventory_truth (variant, location order)
 *
 * Every allocation this service releases is read FOR UPDATE while the owning
 * batch is locked, so a concurrent batch cancellation either commits first
 * (the allocation is gone before it is read) or waits until this unwind
 * commits (and then sees only what is still owned). Shopify fulfillment takes
 * the same line warehouse-status lock before touching allocations.
 */
type LockedBatchScope = {
  memberBatchId: string | null;
};

async function lockBatchScope(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string
): Promise<LockedBatchScope> {
  // Release takes this same anchor before creating membership or allocations.
  await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .forUpdate()
    .first('lasyncro_order_id');

  const observedMembership = await trx('pick_batch_orders')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .first('pick_batch_id');
  const observedAllocationBatches = await trx('pick_reservation_allocations')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .distinct('pick_batch_id');
  const batchIds = [
    ...new Set<string>([
      ...(observedMembership ? [String(observedMembership.pick_batch_id)] : []),
      ...observedAllocationBatches.map((row: { pick_batch_id: string }) =>
        String(row.pick_batch_id)
      ),
    ]),
  ].sort();

  for (const batchId of batchIds) {
    await trx('pick_batches')
      .where({ shop_id: shopId, pick_batch_id: batchId })
      .forUpdate()
      .first('pick_batch_id');
  }

  // Re-read membership while both lifecycle anchors are held.
  const membership = await trx('pick_batch_orders')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .forUpdate()
    .first('pick_batch_id');
  return { memberBatchId: membership ? String(membership.pick_batch_id) : null };
}

export async function releaseUnpickedAmendedOrder(
  trx: Knex.Transaction,
  shopId: number,
  orderId: string
): Promise<boolean> {
  const scope = await lockBatchScope(trx, shopId, orderId);
  if (!scope.memberBatchId) return false;

  const state = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId })
    .forUpdate()
    .first('status', 'picked_at', 'packed_at', 'shipped_at');

  if (!state ||
      !['awaiting_pick', 'picking'].includes(state.status) ||
      state.picked_at || state.packed_at || state.shipped_at) {
    return false;
  }

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .pluck('lasyncro_line_item_id');

  const scans = await trx('pick_scan_log')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_line_item_id', lines)
    .first('scan_id');

  const exceptions = await trx('pick_exceptions')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_line_item_id', lines)
    .first('pick_exception_id');

  if (!lines.length || scans || exceptions) return false;

  await unwindCancelledOrder(trx, shopId, orderId, true);
  return true;
}

export async function unwindCancelledOrder(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  requeueUnpicked = false
): Promise<void> {
  // 1-2. Order anchor, batch lock(s), then current membership.
  const scope = await lockBatchScope(trx, shopId, lasyncroOrderId);

  const warehouseState = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .forUpdate()
    .first('status');

  // The first committed item scan fixes the physical Pack requirements.
  // The order anchor above serializes this decision with every Pack scan.
  const firstPackScan = await trx('pack_scan_log')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, status: 'confirmed' })
    .first('scan_id');
  if (firstPackScan ||
      warehouseState?.status === 'packed' ||
      warehouseState?.status === 'shipped') {
    return;
  }

  // PLAN-ACCESS-01: cancelled before packing began, so its place comes back.
  // An edited order only returns to the queue and keeps the place it has.
  if (!requeueUnpicked) await returnOrderAdmissions(trx, shopId, [lasyncroOrderId]);

  const orderLines = await trx('order_line_items')
    .where('lasyncro_order_id', lasyncroOrderId)
    .orderBy('lasyncro_line_item_id', 'asc')
    .select(
      'lasyncro_line_item_id',
      'lasyncro_variant_id'
    );

  if (orderLines.length === 0) {
    await detachCancelledOrderFromBatch(trx, shopId, lasyncroOrderId, scope.memberBatchId);
    console.info('[CANCEL_UNWIND_NO_LINES]', { shopId, lasyncroOrderId });
    return;
  }

  // 3. Line warehouse-status locks, before allocations / inventory truth.
  const lockedLineStates = await trx('order_line_item_warehouse_status')
    .where({ shop_id: shopId })
    .whereIn(
      'lasyncro_line_item_id',
      orderLines.map((line: any) => line.lasyncro_line_item_id)
    )
    .orderBy('lasyncro_line_item_id', 'asc')
    .select('lasyncro_line_item_id', 'status')
    .forUpdate();

  const statusByLine = new Map<string, string>(
    lockedLineStates.map((row: { lasyncro_line_item_id: string; status: string }) => [
      String(row.lasyncro_line_item_id),
      String(row.status),
    ])
  );

  const lines = orderLines.map((line: any) => ({
    lasyncro_line_item_id: String(line.lasyncro_line_item_id),
    lasyncro_variant_id: line.lasyncro_variant_id,
    warehouse_status: statusByLine.get(String(line.lasyncro_line_item_id)) ?? null,
  }));

  /**
   * REPLAY GUARD. Cancellation webhooks retry, and orders/cancelled is
   * replayable from domain_events. Keyed on the terminal state this
   * service itself writes, so it needs no extra column or lookup table.
   */
  const alreadyUnwound = lines.every(
    (l) => l.warehouse_status === 'cancelled'
  );

  if (alreadyUnwound) {
    await detachCancelledOrderFromBatch(trx, shopId, lasyncroOrderId, scope.memberBatchId);
    console.info('[CANCEL_UNWIND_ALREADY_APPLIED]', { shopId, lasyncroOrderId });
    return;
  }

  const unwindLineIds = lines
    .filter((line) => line.warehouse_status !== 'shipped')
    .map((line) => line.lasyncro_line_item_id);

  // 4. Current ownership, locked; scanned state derived from the locked rows.
  const lockedAllocations = unwindLineIds.length === 0
    ? []
    : await trx('pick_reservation_allocations')
      .where({ shop_id: shopId })
      .whereIn('lasyncro_line_item_id', unwindLineIds)
      .orderBy('allocation_id', 'asc')
      .select(
        'allocation_id',
        'pick_batch_id',
        'lasyncro_line_item_id',
        'lasyncro_variant_id',
        'location_code',
        'quantity'
      )
      .forUpdate();

  const scanRows = unwindLineIds.length === 0
    ? []
    : await trx('pick_scan_log')
      .where({
        shop_id: shopId,
        status: 'confirmed',
      })
      .whereIn('lasyncro_line_item_id', unwindLineIds)
      .whereNotNull('reservation_allocation_id')
      .select('reservation_allocation_id', 'lasyncro_line_item_id', 'quantity_confirmed');

  const scanned = new Set<string>(
    scanRows.map((row: any) => String(row.reservation_allocation_id))
  );

  // SF-PACK-CANCELLATION-CLOSURE-001 — physically picked quantity per line,
  // from confirmed Pick scans of still-owned allocations. A short pick's scan
  // carries only the units found; its missing slot is NOT physical custody.
  const ownedAllocationIds = new Set<string>(
    lockedAllocations.map((a: any) => String(a.allocation_id))
  );
  const pickedByLine = new Map<string, number>();
  for (const row of scanRows) {
    if (!ownedAllocationIds.has(String(row.reservation_allocation_id))) continue;
    const lineId = String(row.lasyncro_line_item_id);
    pickedByLine.set(lineId, (pickedByLine.get(lineId) ?? 0) + Number(row.quantity_confirmed));
  }

  // 4b. Pack exception recovery custody (acquired, written-off, quarantined).
  // Read under the order anchor, so a concurrent acquisition or resolution
  // either committed before this read or will see the cancelled order and
  // refuse. Quarantined diverted units recover through their own cancelled-
  // order disposition (packOutboundDisposition), never through this task.
  const recovery = await loadPackRecoveryCustody(trx, shopId, lasyncroOrderId, unwindLineIds);

  // 4c. Residual reservations of short-picked, still-owned allocations.
  // Cancellation ends the fulfillment requirement, so the unpicked residual
  // is released (reservation only: on-hand is untouched, nothing is written
  // off). The allocation-scoped key is shared with Pick, located recovery and
  // loss settlement, so the residual is released at most once by any path.
  // The missing discrepancy itself stays open for investigation.
  const residualReleases = await planResidualReleases(
    trx, shopId, lockedAllocations.filter((a: any) => scanned.has(String(a.allocation_id)))
  );

  // 5. Release still-owned unscanned allocations, variant + location order.
  const releasable = lockedAllocations
    .filter((a: any) => !scanned.has(String(a.allocation_id)))
    .sort((a: any, b: any) => {
      const left = `${a.lasyncro_variant_id}\u0000${a.location_code}\u0000${a.allocation_id}`;
      const right = `${b.lasyncro_variant_id}\u0000${b.location_code}\u0000${b.allocation_id}`;
      return left < right ? -1 : left > right ? 1 : 0;
    });

  const releaseItems = [
    ...releasable.map((a: any) => ({ allocation: a, quantity: Number(a.quantity), deleteAllocation: true })),
    ...residualReleases.map((r) => ({ allocation: r.allocation, quantity: r.quantity, deleteAllocation: false })),
  ].sort((x, y) => {
    const key = (a: any) => `${a.lasyncro_variant_id}\u0000${a.location_code}\u0000${a.allocation_id}`;
    return key(x.allocation) < key(y.allocation) ? -1 : key(x.allocation) > key(y.allocation) ? 1 : 0;
  });

  for (const { allocation, quantity, deleteAllocation } of releaseItems) {
    const releasedAt = new Date();

    const insertedRelease = await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: randomUUID(),
        lasyncro_variant_id: allocation.lasyncro_variant_id,
        shop_id: shopId,
        movement_type: 'reservation_release',
        quantity_delta: -quantity,
        location_code: allocation.location_code,
        reference_type: 'pick_reservation_allocation',
        reference_id: allocation.allocation_id,
        platform: 'wms',
        occurred_at: releasedAt,
        operator_id: null,
        triggered_by: 'order_cancelled',
      })
      .onConflict([
        'shop_id',
        'reference_type',
        'reference_id',
        'lasyncro_variant_id',
        'location_code',
        'movement_type',
      ])
      .ignore()
      .returning('lasyncro_inventory_movement_id');

    if (insertedRelease.length === 1) {
      const releasedQuantity = quantity;

      const updatedTruthRows = await trx('inventory_truth')
        .where({
          shop_id: shopId,
          lasyncro_variant_id: allocation.lasyncro_variant_id,
          location_code: allocation.location_code,
        })
        .where('reserved_quantity', '>=', releasedQuantity)
        .update({
          reserved_quantity: trx.raw(
            'reserved_quantity - ?',
            [releasedQuantity]
          ),
          available_quantity: trx.raw(
            'available_quantity + ?',
            [releasedQuantity]
          ),
          last_evaluated_at: releasedAt,
          updated_at: releasedAt,
        });

      if (updatedTruthRows !== 1) {
        throw new Error(
          `[CANCEL_UNWIND] INVENTORY_TRUTH_RESERVATION_RELEASE_FAILED allocation=${allocation.allocation_id}`
        );
      }
    }

    // Scanned allocations are retained: pick_scan_log references them.
    if (deleteAllocation) {
      await trx('pick_reservation_allocations')
        .where({
          shop_id: shopId,
          allocation_id: allocation.allocation_id,
        })
        .delete();
    }
  }

  if (requeueUnpicked) {
    await detachCancelledOrderFromBatch(
      trx, shopId, lasyncroOrderId, scope.memberBatchId, true
    );
    return;
  }

  // 6. Per-line retention / Problem Center / status, on already-locked rows.
  for (const line of lines) {
    const status = line.warehouse_status;

    if (status === 'shipped') {
      console.warn('[CANCEL_UNWIND_SHIPPED_SKIPPED]', {
        shopId,
        lasyncroOrderId,
        lasyncroLineItemId: line.lasyncro_line_item_id,
      });
      continue;
    }

    const allocations = lockedAllocations.filter(
      (a: any) => String(a.lasyncro_line_item_id) === line.lasyncro_line_item_id
    );

    // Only physically recoverable stock is credited (via re_stow).
    const retainedQty = physicalRetainedQuantity({
      pickedQuantity: pickedByLine.get(line.lasyncro_line_item_id) ?? 0,
      ...(recovery.get(line.lasyncro_line_item_id) ?? EMPTY_RECOVERY),
    });

    if (allocations.length === 0) {
      if (retainedQty > 0 && (status === null || RETAIN_STATUSES.includes(status))) {
        await raiseProblemTask(trx, {
          shopId,
          lasyncroOrderId,
          lasyncroVariantId: line.lasyncro_variant_id,
          quantity: retainedQty,
        });
      }
      await markLineCancelled(trx, shopId, line.lasyncro_line_item_id);
      continue;
    }

    const released = allocations.filter(
      (a: any) => !scanned.has(String(a.allocation_id))
    );

    if (released.length > 0) {
      console.info('[CANCEL_UNWIND_ALLOCATIONS_RELEASED]', {
        shopId,
        lasyncroOrderId,
        lasyncroLineItemId: line.lasyncro_line_item_id,
        released: released.length,
        releasedQuantity: released.reduce(
          (sum: number, allocation: any) =>
            sum + Number(allocation.quantity),
          0
        ),
      });
    }

    if (retainedQty > 0 && (status === null || RETAIN_STATUSES.includes(status))) {
      await raiseProblemTask(trx, {
        shopId,
        lasyncroOrderId,
        lasyncroVariantId: line.lasyncro_variant_id,
        quantity: retainedQty,
      });
    }

    await markLineCancelled(trx, shopId, line.lasyncro_line_item_id);
  }

  await detachCancelledOrderFromBatch(trx, shopId, lasyncroOrderId, scope.memberBatchId);
}

/**
 * Physically recoverable quantity for one cancelled line:
 *   picked (confirmed Pick scan quantity — short picks count only units found)
 *   + acquired (located originals and replacements: real stock removed from a bin)
 *   − written off (committed resolutions; already out of stock, no second credit)
 *   − quarantined (diverted units still in Problem Bin custody; they recover
 *     through their own cancelled-order disposition)
 * Unlocated missing units never appear (they were never picked), and a
 * missing loss settled as shrinkage is likewise outside the picked quantity.
 * A negative balance is evidence corruption and fails closed.
 */
export interface PhysicalRetentionEvidence {
  pickedQuantity: number;
  acquiredQuantity: number;
  writtenOffQuantity: number;
  quarantinedQuantity: number;
}

const EMPTY_RECOVERY = { acquiredQuantity: 0, writtenOffQuantity: 0, quarantinedQuantity: 0 };

export function physicalRetainedQuantity(e: PhysicalRetentionEvidence): number {
  const values = [e.pickedQuantity, e.acquiredQuantity, e.writtenOffQuantity, e.quarantinedQuantity];
  if (values.some((n) => !Number.isSafeInteger(n) || n < 0)) {
    throw new Error('[CANCEL_UNWIND] PACK_RECOVERY_EVIDENCE_INVALID');
  }
  const retained = e.pickedQuantity + e.acquiredQuantity - e.writtenOffQuantity - e.quarantinedQuantity;
  if (retained < 0) throw new Error('[CANCEL_UNWIND] PACK_RECOVERY_EVIDENCE_INVALID');
  return retained;
}

/** Unpicked residual of each scanned allocation (allocation − every release). */
async function planResidualReleases(
  trx: Knex.Transaction,
  shopId: number,
  allocations: any[]
): Promise<{ allocation: any; quantity: number }[]> {
  const out: { allocation: any; quantity: number }[] = [];
  for (const allocation of allocations) {
    const exceptions = await trx('pick_exceptions')
      .where({ shop_id: shopId, reservation_allocation_id: allocation.allocation_id })
      .pluck('pick_exception_id');
    const released = await trx('inventory_movements')
      .where({
        shop_id: shopId,
        movement_type: 'reservation_release',
        lasyncro_variant_id: allocation.lasyncro_variant_id,
        location_code: allocation.location_code,
      })
      .where((q: Knex.QueryBuilder) => q
        .where({ reference_type: 'pick_reservation_allocation', reference_id: allocation.allocation_id })
        .orWhere((e: Knex.QueryBuilder) => e.where({ reference_type: 'pick_exception' }).whereIn('reference_id', exceptions)))
      .sum({ q: 'quantity_delta' })
      .first();
    const residual = Number(allocation.quantity) + Number(released?.q ?? 0);
    if (!Number.isSafeInteger(residual) || residual < 0) {
      throw new Error(`[CANCEL_UNWIND] RESIDUAL_RESERVATION_INVALID allocation=${allocation.allocation_id}`);
    }
    if (residual > 0) out.push({ allocation, quantity: residual });
  }
  return out;
}

async function loadPackRecoveryCustody(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  lineIds: string[]
): Promise<Map<string, typeof EMPTY_RECOVERY>> {
  const out = new Map<string, typeof EMPTY_RECOVERY>();
  if (lineIds.length === 0) return out;
  const bump = (lineId: string, key: keyof typeof EMPTY_RECOVERY, q: number) => {
    if (!lineIds.includes(lineId)) return;
    const row = out.get(lineId) ?? { ...EMPTY_RECOVERY };
    row[key] += q;
    out.set(lineId, row);
  };

  // Immutable rows (sf_app has no UPDATE grant, so no row lock). Every
  // acquisition writer holds the same orders anchor this unwind holds.
  const acquired = await trx('pack_replacement_acquisitions')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .whereIn('lasyncro_line_item_id', lineIds)
    .orderBy('operation_id')
    .select('lasyncro_line_item_id', 'quantity');
  for (const a of acquired) bump(String(a.lasyncro_line_item_id), 'acquiredQuantity', Number(a.quantity));

  const resolutions = await trx('pack_order_resolution_events')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .select('result');
  for (const r of resolutions) {
    for (const d of r.result?.outboundDispositions ?? []) {
      if (d?.disposition === 'damaged') bump(String(d.line_item_id), 'writtenOffQuantity', 1);
    }
  }

  const quarantined = await trx('problem_bin_registration_operations as r')
    .where({ 'r.shop_id': shopId })
    .whereRaw("r.result->>'custody_basis' = 'outbound'")
    .whereRaw("r.result->>'order_id' = ?", [lasyncroOrderId])
    .whereNotExists(
      trx('problem_bin_registration_resolutions as z')
        .select(trx.raw('1'))
        .whereRaw('z.shop_id = r.shop_id')
        .whereRaw('z.registration_id = r.operation_id')
    )
    .select(trx.raw("r.result->>'line_item_id' AS line_item_id"));
  for (const q of quarantined) bump(String(q.line_item_id), 'quarantinedQuantity', 1);

  return out;
}

/**
 * Caller holds the batch row and membership row locks (lockBatchScope), so
 * no lock is taken here in an order that could invert the shared lock order.
 */
async function detachCancelledOrderFromBatch(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  memberBatchId: string | null,
  requeueUnpicked = false
): Promise<void> {
  const now = new Date();

  if (requeueUnpicked) {
    await trx('order_line_item_warehouse_status')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
      .delete();

    await trx('order_warehouse_status')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .delete();
  } else await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .update({
      status: 'cancelled',
      pick_batch_id: null,
      status_updated_at: now,
      updated_at: now,
    });

  if (!memberBatchId) {
    return;
  }

  const batch = await trx('pick_batches')
    .where({
      shop_id: shopId,
      pick_batch_id: memberBatchId,
    })
    .first('status');

  // An order may come back to the pool here: nobody may enter on its stock meanwhile.
  await lockPoolEntry(trx, shopId);
  await trx('pick_batch_orders')
    .where({
      shop_id: shopId,
      lasyncro_order_id: lasyncroOrderId,
      pick_batch_id: memberBatchId,
    })
    .delete();

  const remainingOrders = await trx('pick_batch_orders')
    .where({
      shop_id: shopId,
      pick_batch_id: memberBatchId,
    })
    .count<{ count: string }>('* as count')
    .first();

  if (batch && Number(remainingOrders?.count ?? 0) === 0) {
    await trx('pick_batches')
      .where({
        shop_id: shopId,
        pick_batch_id: memberBatchId,
      })
      .update({
        status: 'cancelled',
        updated_at: now,
      });
    // GH-1392: nothing is left to pick, so a phone working on the batch stops here.
    await cancelOnPhone(trx, { shopId, taskType: 'pick', taskId: memberBatchId });
  }

  console.info('[CANCEL_UNWIND_BATCH_DETACHED]', {
    shopId,
    lasyncroOrderId,
    pickBatchId: memberBatchId,
    remainingOrders: Number(remainingOrders?.count ?? 0),
  });
}

async function markLineCancelled(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroLineItemId: string
): Promise<void> {
  await trx('order_line_item_warehouse_status')
    .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId })
    .update({
      status: 'cancelled',
      status_updated_at: new Date(),
      updated_at: new Date(),
    });
}

/**
 * Prob-label sequence pattern copied verbatim from the four existing
 * problem_center_tasks writers (wms.controller.ts:3736, stow.service.ts:487,
 * returnJobs.service.ts:402 and :497). Do not re-invent — the sequence is
 * per-shop and must stay monotonic.
 */
export async function raiseProblemTask(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    lasyncroOrderId: string;
    lasyncroVariantId: string;
    quantity: number;
    lasyncroLineItemId?: string;
  }
): Promise<string> {
  const { shopId, lasyncroOrderId, lasyncroVariantId, quantity, lasyncroLineItemId } = input;

  const seqResult = await trx.raw(
    `UPDATE shop_wms_settings
     SET prob_label_sequence = prob_label_sequence + 1, updated_at = NOW()
     WHERE shop_id = ?
     RETURNING prob_label_sequence, problem_bin_location`,
    [shopId]
  );

  const seqRow = seqResult.rows[0];
  if (!seqRow?.problem_bin_location) {
    throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
  }

  const probLabel = `PROB-${shopId}-${String(seqRow.prob_label_sequence).padStart(4, '0')}`;

  const [inserted] = await trx('problem_center_tasks').insert({
    shop_id: shopId,
    status: 'open',
    source: 'pick',
    // problem_center_tasks has no order column; the returns writers store
    // their parent job id here for the same reason (returnJobs.service.ts:419).
    source_exception_id: lasyncroLineItemId ?? lasyncroOrderId,
    lasyncro_variant_id: lasyncroVariantId,
    quantity,
    exception_type: lasyncroLineItemId ? 'order_amended' : 'order_cancelled',
    problem_bin_location: seqRow.problem_bin_location,
    notes: probLabel,
  }).returning('problem_task_id');

  console.info('[CANCEL_UNWIND_PROBLEM_TASK_RAISED]', {
    shopId,
    lasyncroOrderId,
    lasyncroVariantId,
    quantity,
    probLabel,
  });

  return String(inserted?.problem_task_id ?? inserted);
}
