import { assertStowDestinationEligible, lockStowDestinationHierarchy } from './stowDestinationEligibility.service.js';
// apps/backend/src/services/wms/stow.service.ts
import { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { assertAssigneeHasSeat, assertMayStartWork, continuesStow } from '../billing/workSeat.service.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import { HELD_UNIT_STATUSES } from './receiveBarcodeReadiness.service.js';
import { confirmReceiveRecoveryStow } from './receiveHeldRecoveryStow.service.js';
import { reverifySettledUnitForStow } from './pickLocationTruth.service.js';
import { assertStowLocationCapacity, isLocationCapacityEnforced } from './stowLocationCapacity.service.js';
import { assertScanActOperationOpen } from '../inventory/scanActTerminalNoncommitment.service.js';

/**
 * STOW SERVICE (WM-05)
 * ---------------------
 * Handles stow task lifecycle:
 * - Create stow tasks (from order cancellation or inbound stock)
 * - Claim a stow task (operator takes ownership)
 * - Confirm stow completion (writes location_transfer movements)
 *
 * On stow confirmation:
 * 1. Validates task is claimed by operator
 * 2. Writes TWO location_transfer movements to inventory_movements:
 *    a. Debit  — negative delta at source location (WH-{shopId}-ROOT or unit's current_location_code)
 *    b. Credit — positive delta at destination bin (task.location_code)
 * 3. Links credit movement ID → stow_tasks.inventory_movement_id
 * 4. Updates inventory_truth: decrement source, upsert destination
 * 5. Updates inventory_units → status=stowed, current_location_code (LSU-path only)
 * 6. Transitions stow_task → completed
 *
 * Idempotency (STOW-MOVEMENT-ID-01):
 * - device_event_id = uuidv5(stow_task_id + ':' + unit_id + ':device:debit|credit')
 * - one debit/credit movement pair PER PHYSICAL UNIT, quantity_delta ±1
 * - reference_type='inventory_unit', reference_id=lasyncro_unit_id — required by
 *   inventory_movements_shop_ref_unique, and matches pickScan's granularity
 * - onConflict ignore prevents double-write on retry of the same unit
 *
 * Caller must:
 * - Operate within a transaction
 * - Have SET LOCAL "app.current_tenant" active
 * - Have SET LOCAL "synchroflow.projection" = 'true' active
 *   (required by inventory_movements immutability trigger)
 */

const STOW_NAMESPACE = 'b2e4f6a8-1c3d-4e5f-8a9b-0c1d2e3f4a5b'; // fixed constant

export interface CreateStowTaskInput {
  shopId: number;
  lasyncroVariantId: string;
  quantity: number;
  locationCode?: string;        // nullable — assigned after WM-36 suggestion
  trigger: 'order_cancelled_mid_pick' | 'inbound_stock' | 'return_restock' | 'problem_center';
  pickBatchId?: string;
  lasyncroOrderId?: string;
  returnJobId?: string;
  poId?: string;                // populated when trigger = inbound_stock (FEAT-004)
  receiveJobLineId?: string;    // exact Receive line for inbound_stock handoff
}

export interface StowConfirmInput {
  stowTaskId: string;
  shopId: number;
  claimedBy: number;
  quantityPlaced?: number;   // partial stow support
  lasyncroUnitId?: string;   // WEB-STOW-UNIT-01: LSU- unit ID resolved at scan time; optional for legacy fallback path
  /** GH-1396 — place unlabelled units by product code and count; never with a unit id. */
  counted?: CountedStowInput;
}

export interface CountedStowInput {
  operationId: string;
  quantity: number;
  productScan: string;
  locationCode: string;
}

/** GH-1396 — a typed counted-Stow refusal; the transaction rolls back whole. */
export class CountedStowError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 409) { super(code); }
}

export interface StowConfirmResult {
  isFullyPlaced: boolean;
  quantityPlaced: number;
  quantityTotal: number;
  quantityExcepted?: number;
  placedNow: number;
  locationCode: string;
  /** GH-1396 — this operation was already recorded; nothing was written now. */
  replayed?: true;
}

export interface AssignStowTaskInput {
  stowTaskId: string;
  shopId: number;
  /** null clears assignment — task returns to "first one to claim" (STOW-LIFECYCLE-02). */
  assignedOperatorId: number | null;
  assignedBy: number;
}

export async function createStowTask(
  trx: Knex.Transaction,
  input: CreateStowTaskInput
): Promise<string> {
  const {
    shopId,
    lasyncroVariantId,
    quantity,
    locationCode,
    trigger,
    pickBatchId,
    lasyncroOrderId,
    returnJobId,
    poId,
    receiveJobLineId,
  } = input;

  if (trigger === 'inbound_stock' && !receiveJobLineId) {
    throw new Error('[STOW_CREATE] INBOUND_RECEIVE_LINE_REQUIRED');
  }

  // Destination-bearing callers must coordinate before their workflow locks.
  // Receive close takes this lock at entry; direct creation has no prior locks.
  // Destination-less Returns retain their existing lock path until assignment.
  if (locationCode != null) {
    await assertStowDestinationEligible(trx, shopId, locationCode);
  }

  // Coordinate task activation with the existing registration/quantity
  // variant fence, including destination-less Returns. Never wait here:
  // callers may already hold workflow/unit/truth locks in the opposite order.
  // KEY SHARE is retained through commit; an exclusive admission fence wins
  // by refusing this insert, while a committed task is seen by its recheck.
  await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
    .forKeyShare().noWait().first('lasyncro_variant_id');

  const result = await trx('stow_tasks')
    .insert({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      quantity,
      location_code: locationCode ?? null,
      po_id: poId ?? null,
      status: 'pending',
      trigger,
      pick_batch_id: pickBatchId ?? null,
      lasyncro_order_id: lasyncroOrderId ?? null,
      return_job_id: returnJobId ?? null,
      receive_job_line_id: receiveJobLineId ?? null,
    })
    .returning('stow_task_id');

  const stowTaskId = result[0]?.stow_task_id ?? result[0];

  console.info('[STOW_TASK_CREATED]', {
    stowTaskId,
    shopId,
    lasyncroVariantId,
    quantity,
    locationCode,
    trigger,
  });

  return stowTaskId;
}

export async function claimStowTask(
  trx: Knex.Transaction,
  stowTaskId: string,
  shopId: number,
  userId: number
): Promise<void> {
  await assertMayStartWork(trx, shopId, userId, continuesStow(stowTaskId));
  // STOW-LIFECYCLE-02: first-one-to-claim is the default. Assignment merely
  // narrows eligibility — an unassigned (assigned_operator_id IS NULL) task
  // is claimable by any eligible operator, same as one assigned to userId.
  // One guarded UPDATE stays the sole ownership-transition write; no
  // read-then-update gap between deciding eligibility and taking ownership.
  const [claimed] = await trx('stow_tasks')
    .where({
      stow_task_id: stowTaskId,
      shop_id: shopId,
      status: 'pending',
    })
    .where((eligible) =>
      eligible.whereNull('assigned_operator_id').orWhere('assigned_operator_id', userId)
    )
    .whereNull('claimed_by')
    .whereNotNull('location_code')
    // STOW-LEGACY-LINEAGE-01 — trigger='inbound_stock' MUST imply
    // receive_job_line_id IS NOT NULL. Fold the guard directly into this
    // one atomic UPDATE (rather than a read-before-update lineage check)
    // so a legacy inbound row without lineage can never match and be
    // claimed, with no race window between inspecting lineage and taking
    // ownership. Grouped OR so non-inbound triggers (which legitimately
    // have receive_job_line_id = NULL) are never accidentally excluded.
    .where((lineage) =>
      lineage.whereNot('trigger', 'inbound_stock').orWhereNotNull('receive_job_line_id')
    )
    .update({
      status: 'in_progress',
      claimed_by: userId,
      claimed_at: trx.raw('NOW()'),
      updated_at: trx.raw('NOW()'),
    })
    .returning(['stow_task_id', 'location_code']);

  if (claimed) {
    console.info('[STOW_TASK_CLAIMED]', { stowTaskId, userId, shopId });
    await writeAuditLog(trx, {
      shopId,
      operatorId: userId,
      actionType: 'stow_claim',
      entityType: 'stow_task',
      entityId: stowTaskId,
      metadata: { location_code: claimed.location_code },
    });
    return;
  }

  const task = await trx('stow_tasks')
    .where({ stow_task_id: stowTaskId, shop_id: shopId })
    .select(
      'status',
      'claimed_by',
      'assigned_operator_id',
      'location_code',
      'trigger',
      'receive_job_line_id'
    )
    .first();

  if (!task) throw new Error('[STOW_CLAIM] TASK_NOT_FOUND');

  // STOW-LEGACY-LINEAGE-01 — enforced BEFORE the same-owner in_progress
  // idempotent-success short circuit below, so an already-claimed legacy
  // inbound task cannot "resume" through the claim contract either.
  if (task.trigger === 'inbound_stock' && !task.receive_job_line_id) {
    throw new Error('[STOW_CLAIM] INBOUND_RECEIVE_LINE_REQUIRED');
  }

  if (task.status === 'in_progress' && task.claimed_by === userId) return;
  if (task.status !== 'pending') throw new Error('[STOW_CLAIM] TASK_NOT_CLAIMABLE');
  if (!task.location_code) throw new Error('[STOW_CLAIM] LOCATION_REQUIRED');
  if (task.assigned_operator_id !== null && task.assigned_operator_id !== userId) {
    throw new Error('[STOW_CLAIM] TASK_ASSIGNED_TO_OTHER');
  }
  if (task.claimed_by !== null) throw new Error('[STOW_CLAIM] TASK_ALREADY_CLAIMED');

  throw new Error('[STOW_CLAIM] TASK_CLAIM_CONFLICT');
}

export async function assignStowTask(
  trx: Knex.Transaction,
  input: AssignStowTaskInput
): Promise<{
  stow_task_id: string;
  status: string;
  assigned_operator_id: number | null;
}> {
  const current = await trx('stow_tasks')
    .where({
      stow_task_id: input.stowTaskId,
      shop_id: input.shopId,
    })
    .first(
      'stow_task_id',
      'status',
      'assigned_operator_id',
      'claimed_by',
      'claimed_at',
      'trigger',
      'receive_job_line_id'
    );

  if (!current) throw new Error('[STOW_ASSIGN] TASK_NOT_FOUND');
  if (
    current.status !== 'pending' ||
    current.claimed_by !== null ||
    current.claimed_at !== null
  ) {
    throw new Error('[STOW_ASSIGN] TASK_NOT_REASSIGNABLE');
  }

  // STOW-LEGACY-LINEAGE-01 — an owner/admin must not be able to dispatch an
  // invalid legacy inbound task. Checked before any mutation, so a rejected
  // assignment leaves the row untouched.
  if (current.trigger === 'inbound_stock' && !current.receive_job_line_id) {
    throw new Error('[STOW_ASSIGN] INBOUND_RECEIVE_LINE_REQUIRED');
  }
  if (input.assignedOperatorId !== null) await assertAssigneeHasSeat(trx, input.shopId, input.assignedOperatorId);

  const [updated] = await trx('stow_tasks')
    .where({
      stow_task_id: input.stowTaskId,
      shop_id: input.shopId,
      status: 'pending',
    })
    .whereNull('claimed_by')
    .whereNull('claimed_at')
    .update({
      assigned_operator_id: input.assignedOperatorId,
      updated_at: trx.raw('NOW()'),
    })
    .returning([
      'stow_task_id',
      'status',
      'assigned_operator_id',
    ]);

  if (!updated) throw new Error('[STOW_ASSIGN] TASK_NOT_REASSIGNABLE');

  if (current.assigned_operator_id !== input.assignedOperatorId) {
    await writeAuditLog(trx, {
      shopId: input.shopId,
      operatorId: input.assignedBy,
      actionType: 'stow_assign',
      entityType: 'stow_task',
      entityId: input.stowTaskId,
      metadata: {
        previous_assigned_operator_id: current.assigned_operator_id,
        assigned_operator_id: input.assignedOperatorId,
      },
    });
  }

  return updated;
}

/** What a counted-Stow receipt records; a retry must match it exactly. */
const countedStowRequest = (stowTaskId: string, counted: CountedStowInput) => ({
  operation_id: counted.operationId,
  context: 'stow_task',
  mode: 'quantity',
  stow_task_id: stowTaskId,
  quantity: counted.quantity,
  product_scan: counted.productScan,
  location_code: counted.locationCode,
});

/**
 * The recorded result of this exact operation, or null when it is new. Runs
 * under the task lock and before any status check, so a retry after the task
 * completed still gets its answer.
 */
async function readCountedStow(
  trx: Knex.Transaction, shopId: number, operatorId: number, stowTaskId: string, counted: CountedStowInput
): Promise<StowConfirmResult | null> {
  await assertScanActOperationOpen(trx, shopId, operatorId, 'free-stow', counted.operationId);
  const prior = await trx('free_stow_operations')
    .where({ shop_id: shopId, operation_id: counted.operationId })
    .first('operator_id', 'request', 'result');
  if (!prior) return null;
  const request: Record<string, unknown> = countedStowRequest(stowTaskId, counted);
  const same = Number(prior.operator_id) === operatorId
    && Object.keys(prior.request).length === Object.keys(request).length
    && Object.keys(request).every((key) => prior.request[key] === request[key]);
  if (!same) throw new CountedStowError('STOW_OPERATION_CONFLICT');
  return {
    isFullyPlaced: prior.result.is_fully_placed,
    quantityPlaced: prior.result.quantity_placed,
    quantityTotal: prior.result.quantity_total,
    quantityExcepted: prior.result.quantity_excepted,
    placedNow: counted.quantity,
    locationCode: counted.locationCode,
    replayed: true,
  };
}

/**
 * Locks the units a counted placement may move: this line's received units that
 * carry no individual label and were never held or quarantined. Labelled and
 * held units keep their exact-unit scan.
 */
async function lockCountedStowUnits(
  trx: Knex.Transaction,
  shopId: number,
  task: { lasyncro_variant_id: string; receive_job_line_id: string; quantity: number; quantity_placed: number; quantity_excepted: number },
  counted: CountedStowInput
): Promise<string[]> {
  const line = await trx('receive_job_lines')
    .where({ shop_id: shopId, receive_job_line_id: task.receive_job_line_id }).first('product_code_confirmed_at');
  const variant = await trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: task.lasyncro_variant_id }).first('barcode', 'lasyncro_barcode');
  if (!line?.product_code_confirmed_at || !variant?.lasyncro_barcode || String(variant.barcode ?? '').trim()) {
    throw new CountedStowError('STOW_QUANTITY_NOT_ALLOWED');
  }
  if (counted.productScan !== variant.lasyncro_barcode) throw new CountedStowError('STOW_PRODUCT_CODE_MISMATCH');
  const outstanding = Number(task.quantity) - Number(task.quantity_placed) - Number(task.quantity_excepted);
  if (counted.quantity > outstanding) throw new CountedStowError('STOW_QUANTITY_EXCEEDS_OUTSTANDING');

  const eligible = () => trx('inventory_units')
    .where({
      shop_id: shopId, lasyncro_variant_id: task.lasyncro_variant_id,
      receive_job_line_id: task.receive_job_line_id, status: 'received',
    })
    .whereNull('current_location_code').whereNull('label_printed_at')
    .whereNull('held_placed_at').whereNull('quarantined_from_location');
  const chosen: string[] = await eligible().orderBy('receive_sequence').limit(counted.quantity).pluck('lasyncro_unit_id');
  // Same lock order as label acknowledgement; the predicate is re-checked under the lock.
  const locked: string[] = await eligible().whereIn('lasyncro_unit_id', chosen)
    .orderBy('lasyncro_unit_id').forUpdate().pluck('lasyncro_unit_id');
  if (locked.length !== counted.quantity) throw new CountedStowError('STOW_QUANTITY_UNITS_PROTECTED');
  return locked;
}

export async function confirmStow(
  trx: Knex.Transaction,
  input: StowConfirmInput
): Promise<StowConfirmResult> {
  const { stowTaskId, shopId, claimedBy, quantityPlaced, lasyncroUnitId, counted } = input;

  // Hierarchy → Stow task → destination → existing unit/truth locks.
  await lockStowDestinationHierarchy(trx, shopId);

  const amendmentScope = await trx('stow_tasks as st')
    .join('problem_center_tasks as pct', function () {
      this.on('pct.problem_task_id', '=', 'st.source_task_id')
        .andOn('pct.shop_id', '=', 'st.shop_id');
    })
    .where({
      'st.shop_id': shopId,
      'st.stow_task_id': stowTaskId,
      'pct.exception_type': 'order_amended',
    })
    .first('st.lasyncro_order_id', 'pct.problem_task_id');

  const amendmentOrder = amendmentScope
    ? await trx('orders')
        .where({
          shop_id: shopId,
          lasyncro_order_id: amendmentScope.lasyncro_order_id,
        })
        .forUpdate()
        .first('shopify_amendment_pending')
    : null;

  if (amendmentScope &&
      !amendmentOrder?.shopify_amendment_pending?.task_ids?.includes(
        amendmentScope.problem_task_id
      )) {
    throw new Error('AMENDMENT_RECOVERY_SCOPE_CHANGED');
  }

  // 1. Validate task
  //
  // STOW-ACTIVE-LOCATION-01 — stow_tasks.location_code is now the CURRENT /
  // STICKY destination, mutable by the claiming operator mid-task (see
  // httpAssignStowLocation). A location switch and this confirmation must
  // never race ambiguously: FOR UPDATE locks this row for the lifetime of
  // the transaction, so a concurrent location switch (which also locks this
  // row with FOR UPDATE before mutating) either already committed its new
  // destination before this SELECT returns, or blocks until this whole
  // confirm transaction commits/rolls back. `task` below is therefore a
  // consistent snapshot — every truth mutation in this function must use
  // `task.location_code` from THIS snapshot, never re-read the mutable
  // column later.
  const task = await trx('stow_tasks')
    .where({ stow_task_id: stowTaskId, shop_id: shopId })
    .forUpdate()
    .select(
      'status',
      'claimed_by',
      'lasyncro_variant_id',
      'quantity',
      'location_code',
      'trigger',
      'source_task_id',
      'receive_job_line_id',
      'quantity_placed',
      'quantity_excepted'
    )
    .first();

  if (!task) throw new Error(`[STOW_CONFIRM] Task not found: ${stowTaskId}`);
  if (counted) {
    const recorded = await readCountedStow(trx, shopId, claimedBy, stowTaskId, counted);
    if (recorded) return recorded;
  }
  if (task.status !== 'in_progress') throw new Error(`[STOW_CONFIRM] Task not in progress: ${task.status}`);
  if (!task.location_code) throw new Error(`[STOW_CONFIRM] Cannot confirm stow: location_code not assigned to task ${stowTaskId}`);
  if (task.claimed_by !== claimedBy) throw new Error('[STOW_CONFIRM] Task owned by different operator');
  if (counted && task.trigger !== 'inbound_stock') throw new CountedStowError('STOW_QUANTITY_NOT_ALLOWED');
  // The operator confirmed "N units in THIS bin"; never credit a different one.
  if (counted && task.location_code !== counted.locationCode) throw new CountedStowError('STOW_DESTINATION_CHANGED');

  // Authoritative for stale/preassigned/sticky destinations and every trigger,
  // including Receive recovery before its early return.
  await assertStowDestinationEligible(trx, shopId, task.location_code);

  // S4-5 I3 — a held Receive unit leaves custody only through its own
  // receive_recovery Stow (Stow row locked above, then unit → task inside).
  // S4-2 — no other trigger may place a held or discarded unit: refused below,
  // before any truth, ledger or unit write.
  // SF-STOW-SAD-PATH-01 S1 — read once per confirmation, under the hierarchy
  // lock. ON: SUM(inventory_truth.on_hand_quantity) is the sole capacity
  // authority and the legacy unit-count warning is skipped. OFF: unchanged.
  const capacityEnforced = await isLocationCapacityEnforced(trx, shopId);

  if (task.trigger === 'receive_recovery') {
    // SF-STOW-SAD-PATH-01 S1 — before the early return: recovery is a
    // single-unit credit (custody stock is not in inventory_truth, and the
    // custody bin is refused as a destination), so the incoming quantity is 1.
    await assertStowLocationCapacity(trx, { shopId, locationCode: task.location_code, incomingQuantity: 1, enforced: capacityEnforced });
    const recovered = await confirmReceiveRecoveryStow(trx, {
      shopId,
      claimedBy,
      task: {
        stow_task_id: stowTaskId,
        lasyncro_variant_id: task.lasyncro_variant_id,
        quantity: task.quantity,
        location_code: task.location_code,
        source_task_id: task.source_task_id,
      },
      lasyncroUnitId,
      quantityPlaced,
    });
    if (!capacityEnforced) {
      await checkStowBinCapacity(trx, shopId, stowTaskId, task.location_code, task.lasyncro_variant_id);
    }
    await enqueueShopSnapshotJob(trx, shopId);
    return recovered;
  }
  if (lasyncroUnitId) {
    const scanned = await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId })
      .first('status');
    if (scanned && ((HELD_UNIT_STATUSES as readonly string[]).includes(scanned.status) || scanned.status === 'quarantined')) {
      throw new Error(`[STOW_CONFIRM] HELD_UNIT_NOT_STOWABLE: ${lasyncroUnitId}`);
    }
  }

    const completedAt = new Date();
    // Release D — a confirm never places more than the task still holds.
    const outstanding = Number(task.quantity) - Number(task.quantity_placed) - Number(task.quantity_excepted);
    let qty = quantityPlaced ?? outstanding; // support partial stow
    if (!counted && (!Number.isInteger(qty) || qty < 1 || qty > outstanding)) {
      throw new Error(`[STOW_CONFIRM] QUANTITY_EXCEEDS_OUTSTANDING: ${qty} of ${outstanding}`);
    }
    const isInboundStock = task.trigger === 'inbound_stock';
    let countedUnitIds: string[] | null = null;

    if (isInboundStock) {
      if (!task.receive_job_line_id) {
        throw new Error('[STOW_CONFIRM] INBOUND_RECEIVE_LINE_REQUIRED');
      }
    }

    if (isInboundStock && counted) {
      countedUnitIds = await lockCountedStowUnits(trx, shopId, task, counted);
      qty = counted.quantity;
    } else if (isInboundStock) {
      if (!lasyncroUnitId) {
        throw new Error('[STOW_CONFIRM] INBOUND_LSU_REQUIRED');
      }

      if (qty !== 1) {
        throw new Error('[STOW_CONFIRM] INBOUND_SINGLE_UNIT_REQUIRED');
      }

      // SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001 — a received LSU that a
      // root quantity Pick settled by count, but which is physically here,
      // exchanges records with an identity-unverified sibling of this line.
      await reverifySettledUnitForStow(trx, {
        shopId,
        unitId: lasyncroUnitId,
        lasyncroVariantId: task.lasyncro_variant_id,
        receiveJobLineId: task.receive_job_line_id,
        operatorId: claimedBy,
      });

      const inboundUnit = await trx('inventory_units')
        .where({
          shop_id: shopId,
          lasyncro_unit_id: lasyncroUnitId,
          lasyncro_variant_id: task.lasyncro_variant_id,
          receive_job_line_id: task.receive_job_line_id,
          status: 'received',
        })
        .whereNull('current_location_code')
        .forUpdate()
        .select('lasyncro_unit_id')
        .first();

      if (!inboundUnit) {
        throw new Error('[STOW_CONFIRM] INBOUND_LSU_MISMATCH');
      }
    }

    // INV-BLOCK-04 / INV-BLOCK-10b:
    // - return_restock is an inventory credit because returned stock has no
    //   existing warehouse source row before stow.
    // - order_cancelled_mid_pick is also a credit: the pick sale already removed
    //   the physical unit from inventory_truth, so PROBLEM is operational staging,
    //   not an inventory-bearing source that can be debited.
    // - all other current stow paths are transfers and must conserve stock.
    const isReturnRestockCredit = task.trigger === 'return_restock';
    const isCancelledPickRecovery =
      task.trigger === 'order_cancelled_mid_pick';
    const isInventoryCredit =
      isReturnRestockCredit || isCancelledPickRecovery;

    let sourceLocation: string | null = isInventoryCredit
      ? null
      : `WH-${shopId}-ROOT`;

    if (task.trigger === 'problem_center') {
      const sourceTask = await trx('problem_center_tasks')
        .where({
          problem_task_id: task.source_task_id,
          shop_id: shopId,
        })
        .select('problem_bin_location')
        .first();

      if (!sourceTask?.problem_bin_location) {
        throw new Error(`[STOW_CONFIRM] Problem-center source location missing: ${stowTaskId}`);
      }

      sourceLocation = sourceTask.problem_bin_location;

      if (sourceLocation === task.location_code) {
        throw new Error('[STOW_CONFIRM] Re-stow source and destination must differ');
      }

      const destination = await trx('warehouse_locations')
        .where({
          shop_id: shopId,
          location_code: task.location_code,
          active: true,
          type: 'bin',
        })
        .first('location_code');

      if (!destination) {
        throw new Error('[STOW_CONFIRM] Re-stow destination is not an active bin');
      }
    } else if (isCancelledPickRecovery) {
      const recovery = await trx('problem_center_tasks')
        .where({ shop_id: shopId, problem_task_id: task.source_task_id })
        .first('exception_type', 'source_exception_id', 'status');

      if (recovery?.exception_type === 'order_amended') {
        if (!lasyncroUnitId || recovery.status !== 'resolved' ||
            (quantityPlaced !== undefined && quantityPlaced !== 1)) {
          throw new Error('AMENDMENT_RECOVERY_SINGLE_LSU_REQUIRED');
        }

        const proof = await trx.raw(`
          SELECT 1
          FROM pick_scan_log psl
          JOIN order_line_items oli
            ON oli.lasyncro_line_item_id = psl.lasyncro_line_item_id
          JOIN pick_batch_orders pbo
            ON pbo.lasyncro_order_id = oli.lasyncro_order_id
            AND pbo.pick_batch_id = psl.pick_batch_id
            AND pbo.shop_id = psl.shop_id
          WHERE psl.shop_id = ?
            AND psl.lasyncro_line_item_id = ?
            AND psl.lasyncro_variant_id = ?
            AND psl.status = 'confirmed'
            AND (
              EXISTS (
                SELECT 1 FROM pick_scan_unit_lineage pul
                WHERE pul.shop_id = psl.shop_id
                  AND pul.scan_id = psl.scan_id
                  AND pul.lasyncro_unit_id = ?
              )
              OR EXISTS (
                SELECT 1 FROM pick_scan_unit_settlement pus
                WHERE pus.shop_id = psl.shop_id
                  AND pus.scan_id = psl.scan_id
                  AND pus.lasyncro_unit_id = ?
                  AND pus.released_at IS NULL
              )
            )
        `, [
          shopId, recovery.source_exception_id,
          task.lasyncro_variant_id,
          lasyncroUnitId, lasyncroUnitId
        ]);

        if (!proof.rows.length) {
          throw new Error('AMENDMENT_RECOVERY_WRONG_ORDER_LINE');
        }

        if (!amendmentScope ||
            Number(task.quantity_placed) +
            Number(task.quantity_excepted) >= Number(task.quantity)) {
          throw new Error('AMENDMENT_RECOVERY_QUANTITY_EXCEEDED');
        }

        qty = 1;
      }

      if (!lasyncroUnitId) {
        throw new Error(
          '[STOW_CONFIRM] Cancelled-pick recovery requires an LSU scan'
        );
      }

      const sourceTask = await trx('problem_center_tasks')
        .where({
          problem_task_id: task.source_task_id,
          shop_id: shopId,
        })
        .select('problem_bin_location')
        .first();

      if (!sourceTask?.problem_bin_location) {
        throw new Error(
          `[STOW_CONFIRM] Problem-center source location missing: ${stowTaskId}`
        );
      }

      if (sourceTask.problem_bin_location === task.location_code) {
        throw new Error(
          '[STOW_CONFIRM] Re-stow source and destination must differ'
        );
      }

      const destination = await trx('warehouse_locations')
        .where({
          shop_id: shopId,
          location_code: task.location_code,
          active: true,
          type: 'bin',
        })
        .first('location_code');

      if (!destination) {
        throw new Error(
          '[STOW_CONFIRM] Re-stow destination is not an active bin'
        );
      }

      const pickedUnit = await trx('inventory_units')
        .where({
          shop_id: shopId,
          lasyncro_unit_id: lasyncroUnitId,
          lasyncro_variant_id: task.lasyncro_variant_id,
          status: 'picked',
        })
        .whereNull('current_location_code')
        .forUpdate()
        .select('lasyncro_unit_id')
        .first();

      if (!pickedUnit) {
        throw new Error(
          `[STOW_CONFIRM] Cancelled-pick recovery LSU mismatch: ${lasyncroUnitId}`
        );
      }
    } else if (!isInboundStock && !isInventoryCredit && lasyncroUnitId) {
      const unitRow = await trx('inventory_units')
        .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId })
        .select('current_location_code', 'status')
        .first();

      if (!unitRow) {
        throw new Error(
          `[STOW_CONFIRM] Source location missing for scanned unit ${lasyncroUnitId}`
        );
      }

      /**
       * STOW-LSU-01 (2026-08-11)
       * -----------------------------------------------------------
       * current_location_code is written BY stow confirm and nulled
       * by pick ("unit left the shelf", pickScan.service.ts:518).
       * A unit at status='received' has therefore never had one — its
       * stock was credited to WH-{shopId}-ROOT by closeReceiveJob and
       * has not moved. Requiring the column here made the first stow
       * of any received unit impossible, and since the operator UI
       * always scans an LSU, the entire inbound stow path was
       * unreachable — only the no-LSU web fallback worked.
       * NULL is not missing data; it is "not on a shelf". Fall back to
       * ROOT for received units, matching branch 4e's FIFO handling of
       * the same case. Still throw for a unit that is genuinely
       * unlocatable (e.g. picked, mid-flight, owned by no location).
       */
      if (unitRow.current_location_code) {
        sourceLocation = unitRow.current_location_code;
      } else if (unitRow.status === 'received') {
        sourceLocation = `WH-${shopId}-ROOT`;
      } else {
        throw new Error(
          `[STOW_CONFIRM] Source location missing for scanned unit ${lasyncroUnitId}`
        );
      }
    }

    // SF-STOW-SAD-PATH-01 S1 — hard capacity (opt-in), after eligibility and
    // source resolution, before any inventory/ledger/unit/task write. `qty` is
    // exactly what is credited to the destination below. A same-location
    // transfer changes no occupancy, so it is never a capacity failure.
    if (sourceLocation !== task.location_code) {
      await assertStowLocationCapacity(trx, { shopId, locationCode: task.location_code, incomingQuantity: qty, enforced: capacityEnforced });
    }

    // Transfer stows must debit the complete quantity atomically.
    // The guarded UPDATE prevents two concurrent confirmations from both
    // consuming the same source stock and removes the old GREATEST(0, ...)
    // under-debit behaviour.
    if (!isInventoryCredit) {
      if (!sourceLocation) {
        throw new Error(`[STOW_CONFIRM] Source location missing for transfer ${stowTaskId}`);
      }

      const sourceUpdated = await trx('inventory_truth')
        .where({
          shop_id: shopId,
          lasyncro_variant_id: task.lasyncro_variant_id,
          location_code: sourceLocation,
        })
        .where('on_hand_quantity', '>=', qty)
        .where('available_quantity', '>=', qty)
        .update({
          on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]),
          available_quantity: trx.raw('available_quantity - ?', [qty]),
          last_evaluated_at: completedAt,
          updated_at: completedAt,
        });

      if (sourceUpdated !== 1) {
        throw new Error(
          `[STOW_CONFIRM] Insufficient source stock at ${sourceLocation}`
        );
      }
    }
    
  await trx('inventory_truth')
    .insert({
      shop_id: shopId,
      lasyncro_variant_id: task.lasyncro_variant_id,
      location_code: task.location_code,
      on_hand_quantity: qty,
      reserved_quantity: 0,
      committed_quantity: 0,
      available_quantity: qty,
      last_evaluated_at: completedAt,
    })
    .onConflict(['shop_id', 'lasyncro_variant_id', 'location_code'])
    .merge({
      on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + ?', [qty]),
      available_quantity: trx.raw('inventory_truth.available_quantity + ?', [qty]),
      last_evaluated_at: completedAt,
      updated_at: completedAt,
    });
  
    console.info(
    isInventoryCredit ? '[STOW_INVENTORY_CREDIT]' : '[STOW_LOCATION_TRANSFER]',
    {
      lasyncroVariantId: task.lasyncro_variant_id,
      quantity: qty,
      from: sourceLocation,
      to: task.location_code,
      shopId,
    }
  );

  // STOW-MOVEMENT-ID-01 — resolve the exact physical units BEFORE writing
  // movements, so ledger identity is per unit rather than per task.
  //
  // Two independent uniqueness mechanisms previously collapsed any second
  // movement for one task into a silent no-op:
  //   1. device_event_id = uuidv5(stowTaskId:...) + onConflict.ignore()
  //   2. inventory_movements_shop_ref_unique
  //      (shop_id, reference_type, reference_id, variant, location, movement_type)
  // Both are satisfied naturally once reference_id is the unit, matching the
  // sub-parent granularity pickScan already uses (pick_reservation_allocation).
  // movement_type stays 'location_transfer' — rebuildInventoryProjection
  // filters on movement_type only (INV-PROJ-MULTILOC-01), so replay is unaffected.
  const stowUnitIds: string[] = [];

  if (countedUnitIds) {
    stowUnitIds.push(...countedUnitIds);
  } else if (isReturnRestockCredit) {
    // Release D — a return puts back units that are out of the warehouse. One already in stock would be counted
    // twice, so it is never counted again. The unit sent with a product-barcode scan is the resolver's pick, often one
    // still in stock or still waiting after receiving: units that are out are taken first. A unit marked received fills
    // what is left only when its receipt is finished and has no putaway left, so normal putaway never comes up short.
    const scanned = lasyncroUnitId
      ? await trx('inventory_units')
        .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId, lasyncro_variant_id: task.lasyncro_variant_id })
        .forUpdate().first('status')
      : undefined;
    if (lasyncroUnitId && !scanned) {
      throw new Error(`[STOW_CONFIRM] RETURN_UNIT_NOT_STOWABLE: ${lasyncroUnitId}`);
    }
    const noPutawayWaiting = (query: Knex.QueryBuilder) => query.whereRaw(`
      EXISTS (SELECT 1 FROM receive_job_lines l
                JOIN receive_jobs j ON j.receive_job_id = l.receive_job_id AND j.shop_id = l.shop_id
               WHERE l.shop_id = inventory_units.shop_id AND l.receive_job_line_id = inventory_units.receive_job_line_id
                 AND j.status::text = 'closed' AND COALESCE(l.quantity_deferred, 0) = 0)
      AND NOT EXISTS (SELECT 1 FROM stow_tasks t
               WHERE t.shop_id = inventory_units.shop_id AND t.receive_job_line_id = inventory_units.receive_job_line_id
                 AND t.trigger = 'inbound_stock' AND (t.status::text <> 'completed' OR COALESCE(t.quantity_excepted, 0) > 0))`);
    // One rule for the scanned unit and the automatic pick: a unit in any other state (picked, packed, stowed, lost)
    // is never touched. Within each group the scanned unit goes first.
    const pool = (statuses: string[]) => trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_variant_id: task.lasyncro_variant_id })
      .whereIn('status', statuses)
      .modify((query) => { if (statuses.includes('received')) noPutawayWaiting(query); });
    const take = async (statuses: string[]) => {
      if (lasyncroUnitId && qty > stowUnitIds.length && !stowUnitIds.includes(lasyncroUnitId)
        && await pool(statuses).where({ lasyncro_unit_id: lasyncroUnitId }).first('lasyncro_unit_id')) {
        stowUnitIds.push(lasyncroUnitId);
      }
      if (qty <= stowUnitIds.length) return;
      stowUnitIds.push(...await pool(statuses)
        .whereNotIn('lasyncro_unit_id', stowUnitIds)
        .orderBy('received_at', 'asc').orderBy('lasyncro_unit_id')
        .limit(qty - stowUnitIds.length).forUpdate().pluck('lasyncro_unit_id'));
    };
    await take(['shipped', 'returned']);
    await take(['received']);
  } else if (isInboundStock) {
    if (!lasyncroUnitId) {
      throw new Error('[STOW_CONFIRM] INBOUND_LSU_REQUIRED');
    }
    stowUnitIds.push(lasyncroUnitId);
  } else if (lasyncroUnitId) {
    stowUnitIds.push(lasyncroUnitId);

    const scannedUnit = await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId })
      .select('receive_job_line_id')
      .first();

    const remaining = qty - 1;
    if (remaining > 0 && scannedUnit?.receive_job_line_id) {
      const siblingIds = await trx('inventory_units')
        .where({
          shop_id: shopId,
          lasyncro_variant_id: task.lasyncro_variant_id,
          receive_job_line_id: scannedUnit.receive_job_line_id,
          status: isCancelledPickRecovery ? 'picked' : 'received',
        })
        .whereNot({ lasyncro_unit_id: lasyncroUnitId })
        .limit(remaining)
        .pluck('lasyncro_unit_id');

      if (isCancelledPickRecovery && siblingIds.length !== remaining) {
        throw new Error(
          `[STOW_CONFIRM] Cancelled-pick recovery unit count mismatch: expected ${qty}, matched ${siblingIds.length + 1}`
        );
      }

      stowUnitIds.push(...siblingIds);
    }
  } else {
    // No LSU scanned — FIFO-resolve received units from the task itself.
    const fifoIds = await trx('inventory_units')
      .where({
        shop_id: shopId,
        lasyncro_variant_id: task.lasyncro_variant_id,
        status: 'received',
      })
      .orderBy('received_at', 'asc')
      .limit(qty)
      .pluck('lasyncro_unit_id');

    stowUnitIds.push(...fifoIds);
  }

  // A return with no usable unit is the same refusal as too few, answered below.
  if (stowUnitIds.length === 0 && !isReturnRestockCredit) {
    throw new Error(
      `[STOW_CONFIRM] No physical units resolved for task ${stowTaskId}`
    );
  }

  // Release D — stock, movements, units and task progress settle the same count, or nothing is written.
  if (stowUnitIds.length !== qty) {
    throw new Error(`[STOW_CONFIRM] UNIT_QUANTITY_MISMATCH: ${stowUnitIds.length} units for ${qty}`);
  }

  // STOW-SPLIT-01 — inventory_units has two identities with different roles:
  // - lasyncro_unit_id is the operator/scanner identity (for example LSU-1684134b)
  // - id is the UUID database identity used by UUID-typed ledger references.
  //
  // inventory_movements.reference_id is UUID, so never write the LSU label into
  // that column. Resolve the immutable inventory-unit row UUID once and retain
  // the LSU string only for scanner identity and deterministic event hashing.
  const unitReferenceRows = await trx('inventory_units')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_unit_id', stowUnitIds)
    .select('id', 'lasyncro_unit_id');

  const unitReferenceIdByLsu = new Map<string, string>(
    unitReferenceRows.map((row) => [
      row.lasyncro_unit_id,
      row.id,
    ])
  );

  const unresolvedReferenceIds = stowUnitIds.filter(
    (unitId) => !unitReferenceIdByLsu.has(unitId)
  );

  if (unresolvedReferenceIds.length > 0) {
    throw new Error(
      `[STOW_CONFIRM] Inventory-unit UUID missing for ${unresolvedReferenceIds.join(', ')}`
    );
  }

  const returnedBefore = new Set<string>(isReturnRestockCredit
    ? await trx('inventory_movements')
      .where({ shop_id: shopId, reference_type: 'inventory_unit', movement_type: 'refund_return', location_code: task.location_code })
      .whereIn('reference_id', unitReferenceRows.map((row) => row.id)).pluck('reference_id')
    : []);

  // 3. Write inventory movements — one debit/credit pair PER UNIT.
  let firstCreditMovementId: string | null = null;

  for (const unitId of stowUnitIds) {
    const unitReferenceId = unitReferenceIdByLsu.get(unitId);

    if (!unitReferenceId) {
      // Defensive invariant: the preflight above should make this unreachable.
      // Keep the failure explicit rather than emitting an untraceable movement.
      throw new Error(
        `[STOW_CONFIRM] Inventory-unit UUID unresolved for ${unitId}`
      );
    }
    const creditMovementId = uuidv5(
      `${stowTaskId}:${unitId}:location_transfer:credit`,
      STOW_NAMESPACE
    );
    const creditDeviceEventId = uuidv5(
      `${stowTaskId}:${unitId}:device:credit`,
      STOW_NAMESPACE
    );
    if (!firstCreditMovementId) firstCreditMovementId = creditMovementId;

    if (!isInventoryCredit) {
      if (!sourceLocation) {
        throw new Error(`[STOW_CONFIRM] Source location missing for transfer ${stowTaskId}`);
      }

      await trx('inventory_movements')
        .insert({
          lasyncro_inventory_movement_id: uuidv5(
            `${stowTaskId}:${unitId}:location_transfer:debit`,
            STOW_NAMESPACE
          ),
          lasyncro_variant_id: task.lasyncro_variant_id,
          shop_id: shopId,
          movement_type: 'location_transfer',
          quantity_delta: -1,
          location_code: sourceLocation,
          reference_type: 'inventory_unit',

          // STOW-SPLIT-01 — ledger references are database identities, not printed
          // LSU labels. The LSU remains part of the deterministic event key above.
          reference_id: unitReferenceId,

          platform: 'wms',
          occurred_at: completedAt,
          device_event_id: uuidv5(
            `${stowTaskId}:${unitId}:device:debit`,
            STOW_NAMESPACE
          ),
          operator_id: claimedBy,
          triggered_by: 'stow',
        })
        .onConflict(['device_event_id'])
        .ignore();
    }

    await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: creditMovementId,
        lasyncro_variant_id: task.lasyncro_variant_id,
        shop_id: shopId,
        movement_type: isReturnRestockCredit
          ? 'refund_return'
          : 'location_transfer',
        quantity_delta: 1,
        location_code: task.location_code,
        // Same physical unit as the debit side of the transfer. Both ledger rows
        // therefore reference one canonical inventory_units.id UUID.
        // Release D — a unit returned a second time into the same bin needs its own reference: the ledger allows
        // one movement per reference, variant, bin and type.
        ...(returnedBefore.has(unitReferenceId)
          ? { reference_type: 'inventory_unit_return', reference_id: uuidv5(`${stowTaskId}:${unitId}:return`, STOW_NAMESPACE) }
          : { reference_type: 'inventory_unit', reference_id: unitReferenceId }),

        platform: 'wms',
        occurred_at: completedAt,
        device_event_id: creditDeviceEventId,
        operator_id: claimedBy,
        triggered_by: 'stow',
      })
      .onConflict(['device_event_id'])
      .ignore();
  }

  // 3c. Link credit movement back to stow task for traceability
  // Single-valued column, no readers in src — holds the first unit's credit.
  await trx('stow_tasks')
    .where({ stow_task_id: stowTaskId })
    .update({ inventory_movement_id: firstCreditMovementId });

  console.info('[STOW_MOVEMENTS_WRITTEN]', {
    stowTaskId,
    unitCount: stowUnitIds.length,
    firstCreditMovementId,
    from: sourceLocation,
    to: task.location_code,
    qty,
  });

  // 4. Mark the resolved units stowed. Unit resolution now happens above, in
  // one place, so the ledger and inventory_units agree by construction — the
  // old 4a/4c bulk-sibling pass could move units the movements never covered.
  await trx('inventory_units')
    .whereIn('lasyncro_unit_id', stowUnitIds)
    .andWhere({ shop_id: shopId })
    .update({
      status: 'stowed',
      current_location_code: task.location_code,
      updated_at: completedAt,
    });
  // SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001 — the scanned LSU is
  // physically verified here; its identity is trusted again.
  // A return that placed another unit instead of the scanned one has not verified the scanned one.
  if (lasyncroUnitId && (!isReturnRestockCredit || stowUnitIds.includes(lasyncroUnitId))) {
    await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId, identity_unverified: true })
      .update({ identity_unverified: false });
  }

  // 4d. Soft capacity check — advisory mode only (S1: enforced shops use the
  // pre-mutation SUM(on_hand) guard above as the single authority).
  if (!capacityEnforced) {
    await checkStowBinCapacity(trx, shopId, stowTaskId, task.location_code, task.lasyncro_variant_id);
  }

 // 5. Record placement; complete only when the task's full quantity is placed.
  //
  // STOW-COMPLETE-01 — this previously completed unconditionally, so a
  // partial placement closed the task and stranded the remaining units at
  // status='received'. quantity_placed accumulates the units actually
  // moved (stowUnitIds.length, not the requested qty), so a task survives
  // across multiple confirms and stays visible to httpGetStowTasks, which
  // filters on status IN ('pending','in_progress').
  const placedNow = stowUnitIds.length;

  const [updatedTask] = await trx('stow_tasks')
    .where({ stow_task_id: stowTaskId })
    .update({
      quantity_placed: trx.raw('quantity_placed + ?', [placedNow]),
      updated_at: completedAt,
    })
    .returning(['quantity', 'quantity_placed', 'quantity_excepted']);

  const isFullyPlaced = updatedTask.quantity_placed + updatedTask.quantity_excepted >= updatedTask.quantity;

  if (isFullyPlaced) {
    await trx('stow_tasks')
      .where({ stow_task_id: stowTaskId })
      .update({
        status: updatedTask.quantity_excepted > 0 ? 'finished_with_exceptions' : 'completed',
        completed_at: completedAt,
        updated_at: completedAt,
      });
  }

  console.info(isFullyPlaced ? '[STOW_CONFIRMED]' : '[STOW_PARTIAL_PLACED]', {
    stowTaskId,
    shopId,
    claimedBy,
    placedNow,
    quantityPlaced: updatedTask.quantity_placed,
    quantityTotal: updatedTask.quantity,
    quantityExcepted: updatedTask.quantity_excepted,
  });

  await writeAuditLog(trx, {
    shopId,
    operatorId: claimedBy,
    actionType: 'stow_confirm',
    entityType: 'stow_task',
    entityId: stowTaskId,
    metadata: {
      location_code: task.location_code,

      // STOW-SPLIT-01 — audit facts describe what this transaction actually moved
      // and what remains after the persisted cumulative quantity is updated.
      quantity: placedNow,
      quantity_remaining:
        updatedTask.quantity - updatedTask.quantity_placed - updatedTask.quantity_excepted,

      lasyncro_variant_id: task.lasyncro_variant_id,
      // STOW-MOVEMENT-ID-01 — movements are now per unit; record the units
      // actually moved rather than a single task-scoped movement id.
      inventory_movement_id: firstCreditMovementId,
      stowed_unit_ids: stowUnitIds,
      quantity_placed_total: updatedTask.quantity_placed,
      // GH-1396 — placed by count: these units' own labels were not scanned.
      ...(counted ? { verification: 'operator_count', scanned_unit_ids: [], operation_id: counted.operationId } : {}),
    },
  });

  if (counted) {
    await trx('free_stow_operations').insert({
      shop_id: shopId,
      operation_id: counted.operationId,
      operator_id: claimedBy,
      request: countedStowRequest(stowTaskId, counted),
      result: {
        operation_id: counted.operationId,
        context: 'stow_task',
        verification: 'operator_count',
        scanned_unit_ids: [],
        counted_unit_ids: stowUnitIds,
        is_fully_placed: isFullyPlaced,
        quantity_placed: updatedTask.quantity_placed,
        quantity_total: updatedTask.quantity,
        quantity_excepted: updatedTask.quantity_excepted,
      },
    });
  }

  if (amendmentScope && amendmentOrder) {
    const pending = amendmentOrder.shopify_amendment_pending;

    const recovery = await trx('problem_center_tasks')
      .where({
        shop_id: shopId,
        problem_task_id: amendmentScope.problem_task_id,
      })
      .first('source_exception_id');

    if (!recovery || !lasyncroUnitId || placedNow !== 1) {
      throw new Error('AMENDMENT_RECOVERY_EVIDENCE_INVALID');
    }

    const recovered = pending.recovered_units ?? [];

    if (recovered.some((u: any) => u.unit_id === lasyncroUnitId)) {
      throw new Error('AMENDMENT_RECOVERY_DUPLICATE_UNIT');
    }

    await trx('orders')
      .where({
        shop_id: shopId,
        lasyncro_order_id: amendmentScope.lasyncro_order_id,
      })
      .update({
        shopify_amendment_pending: JSON.stringify({
          ...pending,
          recovered_units: [
            ...recovered,
            {
              line_id: recovery.source_exception_id,
              unit_id: lasyncroUnitId,
              task_id: amendmentScope.problem_task_id,
              movement_id: firstCreditMovementId,
            },
          ],
        }),
      });
  }

  if (isInventoryCredit) {
    await enqueueShopSnapshotJob(trx, shopId);
  }

  return {
    isFullyPlaced,
    quantityPlaced: updatedTask.quantity_placed,
    quantityTotal: updatedTask.quantity,
    quantityExcepted: updatedTask.quantity_excepted,
    placedNow,
    // STOW-ACTIVE-LOCATION-01 — the exact destination THIS transaction
    // committed to, taken from the FOR UPDATE-locked snapshot above. Callers
    // (Shopify sync in particular) must use this instead of re-reading
    // stow_tasks.location_code after the transaction, which may already
    // reflect a later location switch.
    locationCode: task.location_code,
  };
}

/**
 * Soft capacity check — count all stowed units at this location. If over
 * max_capacity, create a Problem Center task for bin audit.
 */
async function checkStowBinCapacity(
  trx: Knex.Transaction,
  shopId: number,
  stowTaskId: string,
  locationCode: string,
  lasyncroVariantId: string
): Promise<void> {
  const location = await trx('warehouse_locations')
    .where({ shop_id: shopId, location_code: locationCode })
    .select('max_capacity')
    .first();

  if (location?.max_capacity == null) return;

  const stowedCount = await trx('inventory_units')
    .where({
      shop_id: shopId,
      current_location_code: locationCode,
      status: 'stowed',
    })
    .count('* as count')
    .first();

  const currentCount = Number(stowedCount?.count ?? 0);
  if (currentCount <= location.max_capacity) return;

  const seqResult = await trx.raw<{ rows: { prob_label_sequence: number; problem_bin_location: string }[] }>(
    `UPDATE shop_wms_settings
     SET prob_label_sequence = prob_label_sequence + 1, updated_at = NOW()
     WHERE shop_id = ?
     RETURNING prob_label_sequence, problem_bin_location`,
    [shopId]
  );
  const seqRow = seqResult.rows[0];
  const probLabel = `PROB-${shopId}-${String(seqRow.prob_label_sequence).padStart(4, '0')}`;

  await trx('problem_center_tasks').insert({
    shop_id: shopId,
    status: 'open',
    source: 'stow',
    source_exception_id: stowTaskId,
    lasyncro_variant_id: lasyncroVariantId,
    quantity: currentCount,
    exception_type: 'bin_over_capacity',
    problem_bin_location: locationCode,
    notes: `${probLabel} — Bin ${locationCode} has ${currentCount} units, max is ${location.max_capacity}. Audit required.`,
  });

  console.warn('[STOW_BIN_OVER_CAPACITY]', {
    shopId,
    locationCode,
    currentCount,
    maxCapacity: location.max_capacity,
    probLabel,
  });
}

export interface StowTaskPlacement {
  lasyncro_unit_id: string;
  lasyncro_variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  location_code: string;
  operator_id: number | null;
  operator_name: string | null;
  occurred_at: Date;
  /** GH-1396 — placed by product code and count; the unit's label was not scanned. */
  placed_by_count: boolean;
}

/**
 * STOW-UX-SCAN-RAIL-01 / STOW-ACTIVE-LOCATION-01 — canonical placement read
 * projection.
 *
 * Read-only. Derives ONE logical placement event per successfully committed
 * physical unit from the existing canonical ledger — never a second
 * source-of-truth table.
 *
 * confirmStow (above) writes TWO inventory_movements rows per unit for an
 * inbound_stock transfer: a debit (-1) at the ROOT source and a credit (+1)
 * at the destination bin ACTIVE at the moment that unit was confirmed, both
 * referencing the SAME inventory_units.id (reference_id). Selecting only
 * quantity_delta = 1 rows keeps exactly the destination-arrival leg — the
 * debit is never fetched, so there is no risk of surfacing one physical unit
 * as two UI events.
 *
 * STOW-ACTIVE-LOCATION-01 superseded "one Stow task = one immutable
 * destination": stow_tasks.location_code is now the CURRENT / STICKY active
 * destination, not every unit's historical destination. This projection is
 * therefore task-wide, not current-bin-only — it must NOT filter on
 * task.location_code, or units already committed at a bin the operator has
 * since switched away from would silently disappear from their own task's
 * history. movement_type = 'location_transfer' and triggered_by = 'stow'
 * scope the read to exactly the credit legs confirmStow's inbound path
 * writes, so an ordinary positive inventory row from an unrelated flow
 * cannot leak in merely by sharing a receive_job_line_id.
 *
 * Task correlation: inbound_stock is the only trigger with a
 * receive_job_line_id (STOW-HANDOFF-01's exact Receive-line lineage), and
 * that column is unique per stow task by construction — filtering
 * inventory_units by it, rather than by task_id (no such column exists on
 * inventory_movements), is the precise, existing-evidence-only correlation
 * key. Non-inbound triggers (no receive_job_line_id) return an empty list
 * here rather than a fabricated one.
 */
export async function getStowTaskPlacements(
  trx: Knex.Transaction,
  input: { shopId: number; stowTaskId: string }
): Promise<StowTaskPlacement[]> {
  const task = await trx('stow_tasks')
    .where({ stow_task_id: input.stowTaskId, shop_id: input.shopId })
    .first('receive_job_line_id');

  if (!task) throw new Error('[STOW_PLACEMENTS] TASK_NOT_FOUND');
  if (!task.receive_job_line_id) return [];

  const rows = await trx('inventory_movements as im')
    .join('inventory_units as iu', 'iu.id', 'im.reference_id')
    .leftJoin('variants as v', 'v.lasyncro_variant_id', 'im.lasyncro_variant_id')
    .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .leftJoin('users as u', 'u.id', 'im.operator_id')
    .where('im.shop_id', input.shopId)
    .where('im.reference_type', 'inventory_unit')
    .where('im.quantity_delta', 1)
    .where('im.movement_type', 'location_transfer')
    .where('im.triggered_by', 'stow')
    .where('iu.receive_job_line_id', task.receive_job_line_id)
    .orderBy('im.occurred_at', 'asc')
    .select(
      'iu.lasyncro_unit_id',
      'im.lasyncro_variant_id',
      'p.title as product_title',
      'v.title as variant_title',
      'v.sku',
      'im.location_code',
      'im.operator_id',
      trx.raw(`COALESCE(u.first_name || ' ' || COALESCE(u.last_name, ''), u.email) as operator_name`),
      'im.occurred_at',
      trx.raw(`EXISTS (
        SELECT 1 FROM free_stow_operations r
         WHERE r.shop_id = im.shop_id
           AND r.request->>'context' = 'stow_task'
           AND r.request->>'stow_task_id' = ?
           AND jsonb_exists(r.result->'counted_unit_ids', iu.lasyncro_unit_id)
      ) as placed_by_count`, [input.stowTaskId])
    );

  return rows as StowTaskPlacement[];
}
