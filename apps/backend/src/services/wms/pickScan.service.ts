import { pendingShopifyOrderUpdateSql } from '../shopify/orderUpdateReceipt.service.js';
// apps/backend/src/services/wms/pickScan.service.ts
import { Knex } from 'knex';
import type { PhoneContext } from '@lasyncro/backend-core/services/phone-session.service.js';
import { randomUUID } from 'crypto';
import { v5 as uuidv5 } from 'uuid';
import { lineFulfillmentRemovals } from './fulfillmentPhysicalRemoval.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import { identifyScan } from './scanIdentification.service.js';
import { assertPickDevice, assertPickWriteOwnership, lockPickBatchRow } from './pickAssignment.service.js';
import {
  assertPickScanDestination,
  resolvePickUnits,
  settlePickedUnits,
  verifyPickLocationScan,
  visualPickEligible,
  PickUnitIdentityError,
  requiredIdentityScans,
  type ResolvedPickUnits,
} from './pickLocationTruth.service.js';

/**
 * SF-PICK-ADAPTIVE-001 — under the locked truth row, the quantity not backed
 * by scanned protected LSUs must fit the safely available (unprotected) stock.
 * Full-location settlement keeps its own rule (checked by the caller).
 */
function assertSafeCapacity(resolved: ResolvedPickUnits, quantity: number, onHand: number): void {
  if (resolved.protectedSettledCount > 0 || resolved.protectedCount === 0) return;
  if (quantity - resolved.providedProtectedCount > Math.max(0, onHand - resolved.protectedCount)) {
    throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED',
      requiredIdentityScans(quantity, onHand, resolved.protectedCount));
  }
}

/**
 * PICK SCAN SERVICE (WM-01)
 * --------------------------
 * Confirms a single scan during a pick session.
 *
 * On each confirmed scan:
 * 1. Validates batch is in 'picking' status and owned by operator
 * 2. Validates line item belongs to batch and is not already scanned
 * 3. Validates scanned variant matches line item variant (barcode gate)
 * 4. Writes a 'pick_removal' movement to inventory_movements — the
 *    physical on-hand deduction and operator-activity record
 * 5. Writes to pick_scan_log for audit + UPH tracking
 * 6. Updates pick_batches.units_picked + pick_last_activity_at
 *
 * Idempotency:
 * - device_event_id = uuidv5(batchId + lineItemId) — deterministic
 * - inventory_movements onConflict(['device_event_id']).ignore()
 * - pick_scan_log insert is guarded by line item uniqueness check
 *
 * Caller must:
 * - Operate within a transaction
 * - Have SET LOCAL "app.current_tenant" active
 * - Have SET LOCAL "synchroflow.projection" = 'true' active
 *   (required by inventory_movements write trigger)
 */

const PICK_SCAN_NAMESPACE = 'a3f1c2e4-7b5d-4e8a-9c6f-2d0b1e3a5f7c'; // fixed constant

export interface PickScanInput {
  pickBatchId: string;
  lasyncroLineItemId: string;
  lasyncroVariantId: string;
  reservationAllocationId?: string;
  locationCode: string;
  quantityConfirmed: number;
  scannedBy: number;
  shopId: number;
  /** GH-1392: the phone this scan came from; omitted for a computer. */
  phone?: PhoneContext;
  /**
   * WEB-PICK-UNIT-01: a single LSU- unit ID (legacy single-unit clients).
   * Treated as lasyncroUnitIds = [id].
   */
  lasyncroUnitId?: string;
  /**
   * SF-PICK-LOCATION-TRUTH-01 / SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001:
   * the LSU(s) the operator scanned. At least one is required when eligible
   * labelled units exist (root or bin); further units of the confirmed
   * quantity are settled by count and recorded as not individually verified.
   * Supersedes lasyncroUnitId.
   */
  lasyncroUnitIds?: string[];
  verificationMethod?: 'location_visual';
  scannedLocationValue?: string;
  scanSource?: 'camera' | 'usb' | 'bt' | 'manual';
  /**
   * SF-PICK-ASSIGN-01: the ownership generation returned by claim. Required;
   * a missing or superseded value is refused with a 409 PickOwnershipError.
   */
  pickClaimGeneration: string | null | undefined;
}

/**
 * SF-PICK-ASSIGN-01 C006 (REVIEW-004 MEDIUM-3) — the pick task already has a
 * confirmed scan. Raised only after the ownership/generation fence passed, so
 * it is answered only to the current owner holding the current generation.
 * Carries the committed scan so the caller can tell "your scan is recorded"
 * (lost response, replay) from "someone else recorded this task".
 */
export class PickScanAlreadyRecordedError extends Error {
  constructor(readonly existing: {
    scan_id: string;
    scanned_by: number | null;
    scanned_at: Date | string | null;
    reservation_allocation_id: string | null;
    lasyncro_line_item_id: string;
  }, message: string) {
    super(message);
    this.name = 'PickScanAlreadyRecordedError';
  }
}

/** Throws PickScanAlreadyRecordedError when this pick task already has a confirmed scan. Read-only. */
async function assertPickTaskNotAlreadyRecorded(
  trx: Knex.Transaction,
  task: { pickBatchId: string; reservationAllocationId?: string | null; lasyncroLineItemId: string; allocationBacked: boolean }
): Promise<void> {
  const existingScan = task.allocationBacked
    ? await trx('pick_scan_log')
        .where({
          pick_batch_id: task.pickBatchId,
          reservation_allocation_id: task.reservationAllocationId,
          status: 'confirmed',
        })
        .first()
    : await trx('pick_scan_log')
        .where({
          pick_batch_id: task.pickBatchId,
          lasyncro_line_item_id: task.lasyncroLineItemId,
          status: 'confirmed',
        })
        .first();

  if (existingScan) {
    throw new PickScanAlreadyRecordedError(
      {
        scan_id: existingScan.scan_id,
        scanned_by: existingScan.scanned_by ?? null,
        scanned_at: existingScan.scanned_at ?? null,
        reservation_allocation_id: existingScan.reservation_allocation_id ?? null,
        lasyncro_line_item_id: existingScan.lasyncro_line_item_id,
      },
      task.allocationBacked
        ? `[PICK_SCAN] Reservation allocation already scanned: ${task.reservationAllocationId}`
        : `[PICK_SCAN] Line item already scanned: ${task.lasyncroLineItemId}`
    );
  }
}

export interface PickScanResult {
  scan_id: string;
  inventory_movement_id: string;
}

export async function confirmPickScan(
  trx: Knex.Transaction,
  input: PickScanInput
): Promise<PickScanResult> {
  const {
    pickBatchId,
    lasyncroLineItemId,
    lasyncroVariantId,
    reservationAllocationId,
    locationCode,
    quantityConfirmed,
    scannedBy,
    shopId,
    scanSource = 'camera', // default: app camera picks
    lasyncroUnitId,
  } = input;

  const visual = input.verificationMethod === 'location_visual';
  if (visual) {
    // Shared stock-entry fence, before order, batch, allocation and inventory locks.
    await lockLocationHierarchy(trx, shopId);
    if (input.lasyncroUnitId || input.lasyncroUnitIds?.length || !input.scannedLocationValue) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
  }

  // Lifecycle anchors precede membership, warehouse, allocation and truth locks.
  const discoveredLine = await trx('order_line_items')
    .where({ lasyncro_line_item_id: lasyncroLineItemId })
    .first('lasyncro_order_id');
  const order = discoveredLine && await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: discoveredLine.lasyncro_order_id })
    .forUpdate()
    .first('lasyncro_order_id', 'shopify_amendment_pending');
  if (!order) {
    throw new Error(`[PICK_SCAN] Line item not found in batch: ${lasyncroLineItemId}`);
  }

  // 1. Validate batch status, ownership, ownership generation and custody
  //    acknowledgement under the batch lock (SF-PICK-ASSIGN-01). A revoked or
  //    stale session — including an A → B → A cycle — is refused here, before
  //    any inventory, unit or allocation lock is taken.
  const batch = await lockPickBatchRow(trx, shopId, pickBatchId);

  if (!batch) {
    throw new Error(`[PICK_SCAN] Batch not found: ${pickBatchId}`);
  }

  assertPickWriteOwnership(batch, scannedBy, input.pickClaimGeneration);
  await assertPickDevice(trx, shopId, batch, scannedBy, input.phone);

  // SF-PICK-LOCATION-TRUTH-01 — a Pick destination is the warehouse root
  // (product scan, root LSU identity rule) or an active pick bin. Anything
  // else fails closed before any allocation, truth or unit lock.
  await assertPickScanDestination(trx, shopId, locationCode);
  // Every scanned unit identity for this pick (a legacy single LSU counts as one).
  const requestedUnitIds = input.lasyncroUnitIds ?? (lasyncroUnitId ? [lasyncroUnitId] : []);
  let resolvedUnits: ResolvedPickUnits | undefined;

  // 2. Validate line item belongs to batch
  const lineItem = await trx('order_line_items as oli')
    .join(
      'pick_batch_orders as pbo',
      'pbo.lasyncro_order_id',
      'oli.lasyncro_order_id'
    )
    .where({
      'oli.lasyncro_line_item_id': lasyncroLineItemId,
      'oli.lasyncro_order_id': order.lasyncro_order_id,
      'pbo.shop_id': shopId,
      'pbo.pick_batch_id': pickBatchId,
    })
    .select(
      'oli.lasyncro_variant_id',
      'oli.quantity',
      'oli.lasyncro_order_id'
    )
    .forUpdate()
    .first();

    if (!lineItem) {
      throw new Error(
        `[PICK_SCAN] Line item not found in batch: ${lasyncroLineItemId}`
      );
    }

    if (order.shopify_amendment_pending ||
        await trx('orders as o')
          .where({
            'o.shop_id': shopId,
            'o.lasyncro_order_id': order.lasyncro_order_id,
          })
          .whereRaw(pendingShopifyOrderUpdateSql('o'))
          .first('o.lasyncro_order_id')) {
      throw new Error('PICK_ORDER_AMENDMENT_PENDING');
    }

    const warehouseState =
      await trx('order_line_item_warehouse_status')
        .where({
          shop_id: shopId,
          lasyncro_line_item_id: lasyncroLineItemId,
        })
        .forUpdate()
        .first('status');

    if (warehouseState?.status === 'shipped') {
      throw new Error(
        `[PICK_SCAN] Line item already shipped: ${lasyncroLineItemId}`
      );
    }

    /**
     * F2 (physical-only line status): a Shopify fulfillment no longer marks the line shipped, so the line-status
     * check above no longer covers units LaSyncro already removed from stock on Shopify evidence
     * (fulfillment_removal, 033 C5). Those units are physically gone and can never be picked again: the pick is
     * refused when Shopify-evidence removals + confirmed picks + this scan would exceed the ordered quantity.
     */
    const removedByShopify = Math.abs(Number(
      (await lineFulfillmentRemovals(trx, shopId, String(lineItem.lasyncro_variant_id), lasyncroLineItemId)
        .sum<{ q: string }>('quantity_delta as q').first())?.q ?? 0
    ));
    if (removedByShopify > 0) {
      const pickedSoFar = Number(
        (await trx('pick_scan_log')
          .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId, status: 'confirmed' })
          .sum<{ q: string }>('quantity_confirmed as q').first())?.q ?? 0
      );
      if (removedByShopify + pickedSoFar + Number(quantityConfirmed) > Number(lineItem.quantity)) {
        throw new Error(
          `[PICK_SCAN] Line item already fulfilled outside the warehouse: ${lasyncroLineItemId}`
        );
      }
    }

    // 3. Barcode gate — scanned variant must match the requested line item.
    // Applies to both allocation-backed and legacy batches.
    if (lineItem.lasyncro_variant_id !== lasyncroVariantId) {
      throw new Error(
        `[PICK_SCAN] Variant mismatch — scanned: ${lasyncroVariantId}, expected: ${lineItem.lasyncro_variant_id}`
      );
    }

  /**
   * INV-RES-01 Step 2C — allocation identity gate.
   *
   * Allocation-backed picks must identify the exact persisted reservation
   * allocation. The old line-based mutation remains blocked until the
   * allocation is fully validated and consumed atomically.
   */
  const allocationBackedLine =
  await trx('pick_reservation_allocations')
    .where({
      shop_id: shopId,
      pick_batch_id: pickBatchId,
      lasyncro_line_item_id: lasyncroLineItemId,
    })
    .first('allocation_id');

  if (visual && !allocationBackedLine) {
    throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
  }

  if (allocationBackedLine && !reservationAllocationId) {
    throw new Error(
      '[PICK_SCAN] RESERVATION_ALLOCATION_REQUIRED'
    );
  }

  if (allocationBackedLine) {
    const reservationAllocation =
      await trx('pick_reservation_allocations')
        .where({
          allocation_id: reservationAllocationId,
          shop_id: shopId,
          pick_batch_id: pickBatchId,
          lasyncro_line_item_id: lasyncroLineItemId,
          lasyncro_variant_id: lasyncroVariantId,
          location_code: locationCode,
          quantity: quantityConfirmed,
        })
        .forUpdate()
        .first('allocation_id');

    if (!reservationAllocation) {
      throw new Error(
        '[PICK_SCAN] RESERVATION_ALLOCATION_MISMATCH'
      );
    }

    // SF-PICK-ASSIGN-01 C006 (REVIEW-004 MEDIUM-3): a replay of an already
    // committed scan must be recognised BEFORE the inventory-truth checks. The
    // committed scan released its reservation, so those checks would otherwise
    // answer INSUFFICIENT_RESERVED / INSUFFICIENT_ON_HAND (or, when other
    // reservations share the location, reach the duplicate guard below) and the
    // client could not tell a recorded scan from a stock problem. Read-only;
    // the allocation row lock above is already held.
    await assertPickTaskNotAlreadyRecorded(trx, {
      pickBatchId,
      reservationAllocationId,
      lasyncroLineItemId,
      allocationBacked: true,
    });

    if (visual) {
      await verifyPickLocationScan(trx, {
        shopId, pickBatchId, lasyncroLineItemId, reservationAllocationId,
        scannedValue: input.scannedLocationValue!,
      });
      if (!await visualPickEligible(trx, shopId, locationCode, lasyncroVariantId, quantityConfirmed)) {
        throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
      }
    }

    // A full-location Pick may quantity-settle an attached-label sibling:
    // every physical unit of this variant leaves, and Pack still requires its
    // exact LSU scan. The later locked truth read rechecks this observation.
    const observedTruth = await trx('inventory_truth').where({ shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId, location_code: locationCode })
      .first('on_hand_quantity');

    // SF-PICK-LOCATION-TRUTH-01 — unit identity gate (root and bins): Stow
    // tasks, then unit rows, are locked before the inventory_truth row
    // (Stow's order). Throws before any write.
    resolvedUnits = await resolvePickUnits(trx, {
      shopId, locationCode, lasyncroVariantId, quantity: quantityConfirmed, unitIds: requestedUnitIds, operatorId: scannedBy,
      allowFullLocationSettlement: Number(observedTruth?.on_hand_quantity) === quantityConfirmed,
    });

    const inventoryTruth = await trx('inventory_truth')
      .where({
        shop_id: shopId,
        lasyncro_variant_id: lasyncroVariantId,
        location_code: locationCode,
      })
      .forUpdate()
      .select(
        'on_hand_quantity',
        'reserved_quantity'
      )
      .first();

    if (!inventoryTruth) {
      throw new Error(
        '[PICK_SCAN] INVENTORY_TRUTH_NOT_FOUND'
      );
    }

    if (
      Number(inventoryTruth.on_hand_quantity) <
      quantityConfirmed
    ) {
      throw new Error(
        '[PICK_SCAN] INSUFFICIENT_ON_HAND'
      );
    }

    if (
      Number(inventoryTruth.reserved_quantity) <
      quantityConfirmed
    ) {
      throw new Error(
        '[PICK_SCAN] INSUFFICIENT_RESERVED'
      );
    }
    const unrepresentedQuantity = quantityConfirmed - requestedUnitIds.length - resolvedUnits.settledUnits.length;
    if (resolvedUnits.eligibleUnitCount > Number(inventoryTruth.on_hand_quantity) ||
        unrepresentedQuantity > Number(inventoryTruth.on_hand_quantity) - resolvedUnits.eligibleUnitCount) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
    if (resolvedUnits.protectedSettledCount > 0 &&
        Number(inventoryTruth.on_hand_quantity) !== quantityConfirmed) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
    // SF-PICK-ADAPTIVE-001 — safe capacity rechecked under the truth lock.
    assertSafeCapacity(resolvedUnits, quantityConfirmed, Number(inventoryTruth.on_hand_quantity));
    if (visual && !await visualPickEligible(trx, shopId, locationCode, lasyncroVariantId, quantityConfirmed)) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
  }

  /**
   * GH-1049 cross-outcome guard.
   *
   * A pick-stage exception is the allocation's recorded physical outcome.
   * Once it exists the allocation may not also be confirmed as a normal full
   * pick. The allocation row is already locked FOR UPDATE above, so this
   * serializes against a concurrent exception report on the same allocation.
   *
   * short_pick is exempt by construction: its confirmed scan and its exception
   * are written together as one composite operation by
   * recordShortPickPhysicalOutcome, not through this path.
   */
  if (allocationBackedLine) {
    const allocationException = await trx('pick_exceptions')
      .where({
        shop_id: shopId,
        reservation_allocation_id: reservationAllocationId,
        stage: 'pick',
      })
      .first('pick_exception_id');

    if (allocationException) {
      throw new Error('[PICK_SCAN] ALLOCATION_EXCEPTION_EXISTS');
    }
  }

  // 4. Guard against duplicate confirmed scan for this pick task.
  // Allocation-backed batches use allocation identity; legacy batches
  // preserve the existing line-level duplicate guard.
  await assertPickTaskNotAlreadyRecorded(trx, {
    pickBatchId,
    reservationAllocationId,
    lasyncroLineItemId,
    allocationBacked: Boolean(allocationBackedLine),
  });

  /**
   * SF-PICK-ASSIGN-01 C010 (REVIEW-006 F3) — legacy cross-outcome guard.
   * A legacy line with a Pick-stage exception may not also be confirmed as a
   * full pick. Checked after the duplicate guard so a replay of a committed
   * scan still answers ALREADY_RECORDED. Serialization against a concurrent
   * Pick-stage exception for the same line comes from the shared orders row
   * lock: both the scan path (above) and the exception path take
   * `orders FOR UPDATE` before `pick_batches FOR UPDATE`, so same-order
   * scan/exception operations queue on the order row and the second sees the
   * first's committed outcome here.
   */
  if (!allocationBackedLine) {
    const lineException = await trx('pick_exceptions')
      .where({
        shop_id: shopId,
        pick_batch_id: pickBatchId,
        lasyncro_line_item_id: lasyncroLineItemId,
        stage: 'pick',
      })
      .first('pick_exception_id');

    if (lineException) {
      throw new Error('[PICK_SCAN] ALLOCATION_EXCEPTION_EXISTS');
    }
  }


  /**
   * SF-STOW-B1 / SF-PICK-LOCATION-TRUTH-01: one eligibility gate for
   * allocation-backed and legacy scans. Every scanned unit must belong to
   * this tenant and variant and be eligible at the Pick location; exactly
   * min(quantity, eligible) identities are required and none is inferred.
   * Row locks are held before any inventory write, so a refused scan writes
   * nothing and competing scans of one unit serialize.
   */
  if (!resolvedUnits) {
    if (visual) {
      await verifyPickLocationScan(trx, {
        shopId, pickBatchId, lasyncroLineItemId, reservationAllocationId,
        expectedLocationCode: locationCode, scannedValue: input.scannedLocationValue!,
      });
      if (!await visualPickEligible(trx, shopId, locationCode, lasyncroVariantId, quantityConfirmed)) {
        throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
      }
    }
    resolvedUnits = await resolvePickUnits(trx, {
      shopId, locationCode, lasyncroVariantId, quantity: quantityConfirmed, unitIds: requestedUnitIds, operatorId: scannedBy,
    });
  }
  const pickedUnitIds = resolvedUnits.unitIds;

  // 5. Deterministic inventory movement id + device_event_id.
  // Allocation-backed tasks use allocation identity so split line items
  // produce independent, idempotent pick_removal movements.
  const pickTaskIdentity = allocationBackedLine
    ? reservationAllocationId!
    : lasyncroLineItemId;

  const inventoryMovementId = uuidv5(
    `${pickBatchId}:${pickTaskIdentity}:inventory:sale`,
    PICK_SCAN_NAMESPACE
  );

  const deviceEventId = uuidv5(
    `${pickBatchId}:${pickTaskIdentity}:sale`,
    PICK_SCAN_NAMESPACE
  );

  const scannedAt = new Date();

  // 6. Write physical pick_removal movement to inventory ledger.
  const insertedPickRemovals = await trx('inventory_movements')
    .insert({
      lasyncro_inventory_movement_id: inventoryMovementId,
      lasyncro_variant_id: lasyncroVariantId,
      shop_id: shopId,
      /*
        * INV-SALE-DOUBLE-01 / INV-INGEST-TRUTH-01 (2026-08-14)
        * ------------------------------------------------------
        * `sale` remains the economic order event written at ingestion.
        * It is deliberately excluded from physical on-hand reconstruction.
        *
        * `pick_removal` is the physical outbound movement for a confirmed
        * WMS pick. It is also the operator-activity signal carrying
        * operator_id and scan_source.
        *
        * Shopify fulfillment for quantity that was not physically picked
        * is represented separately by `fulfillment_removal`.
        */
      movement_type: 'pick_removal',
      quantity_delta: -quantityConfirmed,
      location_code: locationCode,
        /*
        * INV-SALE-REFTYPE-01 (2026-08-14)
        * --------------------------------
        * reference_id here is a LINE ITEM id, not a revenue unit id.
        * This block previously declared reference_type='order_revenue_unit'
        * — the same label revenue-units.writer.ts:274 uses for a genuine
        * lasyncro_revenue_unit_id — so the ledger carried two different
        * entity types under one name. reference_type is varchar and no
        * reader filters on it (verified), so the label is corrected to
        * name what is actually referenced. Matches the entity-naming
        * convention of the existing vocabulary: pick_batch,
        * pick_reservation_allocation, inventory_unit, receive_job.
        *
        * INV-SALE-DOUBLE-01 / INV-INGEST-TRUTH-01
        * -----------------------------------------
        * This site writes `pick_removal`, the physical outbound movement
        * for a confirmed WMS pick.
        *
        * `sale` remains a separate ingestion-time economic event and is
        * not included in physical on-hand reconstruction.
        *
        * Idempotency is enforced by device_event_id. Each writer derives
        * its device_event_id from its own deterministic uuidv5 namespace.
        *
        * Historical pre-0147 pick rows may still carry movement_type='sale'
        * with triggered_by='pick_scan'. Rebuild compatibility recognizes those
        * rows directly as physical removals. Any inv_sale_backfill_01
        * compensating correction remains physically neutral, so rebuild does
        * not depend on whether that historical backfill was previously run.
        */
      reference_type: 'order_line_item',
      reference_id: lasyncroLineItemId,
      platform: null,
      scan_source: scanSource,
      occurred_at: scannedAt,
      device_event_id: deviceEventId,
      operator_id: scannedBy,
      triggered_by: 'pick_scan',
    })
    .onConflict(['device_event_id'])
    .ignore()
    .returning('lasyncro_inventory_movement_id');

    if (
      allocationBackedLine &&
      insertedPickRemovals.length !== 1
    ) {
      throw new Error(
        '[PICK_SCAN] PICK_REMOVAL_ALREADY_EXISTS'
      );
    }

    if (allocationBackedLine) {
      const reservationReleaseMovementId = uuidv5(
        `${pickBatchId}:${reservationAllocationId}:inventory:reservation_release`,
        PICK_SCAN_NAMESPACE
      );

      const reservationReleaseDeviceEventId = uuidv5(
        `${pickBatchId}:${reservationAllocationId}:reservation_release`,
        PICK_SCAN_NAMESPACE
      );

      const insertedReservationReleases =
        await trx('inventory_movements')
          .insert({
            lasyncro_inventory_movement_id:
              reservationReleaseMovementId,
            lasyncro_variant_id: lasyncroVariantId,
            shop_id: shopId,
            movement_type: 'reservation_release',
            quantity_delta: -quantityConfirmed,
            location_code: locationCode,
            reference_type: 'pick_reservation_allocation',
            reference_id: reservationAllocationId!,
            platform: 'wms',
            scan_source: scanSource,
            occurred_at: scannedAt,
            device_event_id: reservationReleaseDeviceEventId,
            operator_id: scannedBy,
            triggered_by: 'pick_scan',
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

      if (insertedReservationReleases.length !== 1) {
        throw new Error(
          '[PICK_SCAN] RESERVATION_RELEASE_ALREADY_EXISTS'
        );
      }

      const updatedTruthRows = await trx('inventory_truth')
        .where({
          shop_id: shopId,
          lasyncro_variant_id: lasyncroVariantId,
          location_code: locationCode,
        })
        .where('on_hand_quantity', '>=', quantityConfirmed)
        .where('reserved_quantity', '>=', quantityConfirmed)
        .update({
          on_hand_quantity: trx.raw(
            'on_hand_quantity - ?',
            [quantityConfirmed]
          ),
          reserved_quantity: trx.raw(
            'reserved_quantity - ?',
            [quantityConfirmed]
          ),
          last_evaluated_at: scannedAt,
          updated_at: scannedAt,
        });

      if (updatedTruthRows !== 1) {
        throw new Error(
          '[PICK_SCAN] INVENTORY_TRUTH_UPDATE_FAILED'
        );
      }
    }

    console.info('[PICK_SCAN_MOVEMENT_WRITTEN]', {
      inventoryMovementId,
      lasyncroVariantId,
      quantityConfirmed,
      shopId,
      pickBatchId,
    });

  // 7. Write to pick_scan_log
  const scanId = randomUUID();

  await trx('pick_scan_log').insert({
    scan_id: scanId,
    shop_id: shopId,
    pick_batch_id: pickBatchId,
    lasyncro_line_item_id: lasyncroLineItemId,
    lasyncro_variant_id: lasyncroVariantId,
    reservation_allocation_id: allocationBackedLine
      ? reservationAllocationId!
      : null,
    lasyncro_unit_id: pickedUnitIds[0] ?? null,
    location_code: locationCode,
    quantity_confirmed: quantityConfirmed,
    status: 'confirmed',
    scanned_by: scannedBy,
    scanned_at: scannedAt,
    inventory_movement_id: inventoryMovementId,
  });

  // SF-PICK-LOCATION-TRUTH-01 — scanned LSUs leave the eligible set with the
  // physical removal (no later Stow or Pick can consume them); units picked
  // straight from Receive release their Stow obligation.
  await settlePickedUnits(trx, {
    shopId, scanId, resolved: resolvedUnits, at: scannedAt, operatorId: scannedBy, pickBatchId,
  });

  // 8. Update batch activity + units_picked
  await trx('pick_batches')
    .where({ pick_batch_id: pickBatchId })
    .update({
      units_picked: trx.raw('units_picked + ?', [quantityConfirmed]),
      pick_last_activity_at: scannedAt,
      updated_at: scannedAt,
    });

  console.info('[PICK_SCAN_CONFIRMED]', {
    scan_id: scanId,
    pickBatchId,
    lasyncroLineItemId,
    lasyncroVariantId,
    quantityConfirmed,
    scannedBy,
    shopId,
  });

  // 9. Transition line item warehouse status → picked.
  //
  // Legacy lines preserve the existing one-scan-per-line behavior.
  // Allocation-backed lines become picked only after every persisted
  // allocation for the line has a confirmed scan.
  let shouldMarkLinePicked = true;

  if (allocationBackedLine) {
    const totalAllocationRow =
      await trx('pick_reservation_allocations')
        .where({
          shop_id: shopId,
          pick_batch_id: pickBatchId,
          lasyncro_line_item_id: lasyncroLineItemId,
        })
        .count({ count: 'allocation_id' })
        .first();

    const confirmedAllocationRow =
      await trx('pick_scan_log')
        .where({
          shop_id: shopId,
          pick_batch_id: pickBatchId,
          lasyncro_line_item_id: lasyncroLineItemId,
          status: 'confirmed',
        })
        .whereNotNull('reservation_allocation_id')
        .countDistinct({ count: 'reservation_allocation_id' })
        .first();

    shouldMarkLinePicked =
      Number(confirmedAllocationRow?.count ?? 0) ===
      Number(totalAllocationRow?.count ?? 0);
  }

  if (shouldMarkLinePicked) {
    await trx('order_line_item_warehouse_status')
      .insert({
        lasyncro_line_item_id: lasyncroLineItemId,
        lasyncro_order_id: lineItem.lasyncro_order_id,
        shop_id: shopId,
        status: 'picked',
        status_updated_at: scannedAt,
        created_at: scannedAt,
        updated_at: scannedAt,
      })
      .onConflict(['lasyncro_line_item_id'])
      .merge({
        status: 'picked',
        status_updated_at: scannedAt,
        updated_at: scannedAt,
      });
    }

  // 10. SF-PACK-B2-1 F5: the legacy aggregate inventory_unit_status table is deliberately NOT written.
  //     Its row is keyed by (shop, variant, location) only, with no order or unit ownership, so marking it
  //     'picked' on one order's scan relabelled other orders' units and all stowed stock at that location
  //     (and dropped the bin from stowed-based location suggestion). Pick custody truth is unit-level:
  //     inventory_units, pick_scan_unit_lineage / pick_scan_unit_settlement and the pick_removal movement
  //     above. Shipment stopped writing this table for the same reason (035 F1).

  await writeAuditLog(trx, {
    shopId,
    operatorId: scannedBy,
    actionType: 'pick_scan',
    entityType: 'pick_batch',
    entityId: pickBatchId,
    metadata: {
      lasyncro_line_item_id: lasyncroLineItemId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
      quantity_confirmed: quantityConfirmed,
      ...(pickedUnitIds.length > 0 ? { lasyncro_unit_ids: pickedUnitIds } : {}),
      // SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001 — settled by quantity, NOT individually verified.
      ...(resolvedUnits.settledUnits.length > 0
        ? { quantity_settled_unit_ids: resolvedUnits.settledUnits.map((u) => u.lasyncro_unit_id) }
        : {}),
    },
  });

  return {
    scan_id: scanId,
    inventory_movement_id: inventoryMovementId,
  };
}
/**
 * SHORT-PICK PHYSICAL OUTCOME (GH-1049)
 * --------------------------------------
 * The physical half of a short_pick: the operator found `quantityFound` of an
 * allocation of `allocation.quantity`. This writes ONLY the units actually in
 * the operator's hand. The missing remainder is carried by the Pick exception
 * and its Problem task, not by a fabricated movement.
 *
 * Written inside the caller's exception transaction, so the scan, both
 * movements, inventory_truth and units_picked commit or roll back with the
 * exception and its Problem task.
 *
 * ECONOMIC IDENTITY
 * -----------------
 * Both movements are keyed on the pick_exception_id, NOT on the allocation id.
 * confirmPickScan's full-allocation reservation_release already owns
 * (shop_id, 'pick_reservation_allocation', allocation_id, variant, location,
 * 'reservation_release'). Reusing that identity here would consume the
 * allocation's one reservation_release row and silently swallow the later
 * disposition of the remaining reserved units — the residual settlement that
 * write_off / discard / re-stow resolution will need. Keying on the exception
 * leaves the allocation-scoped identity free for that separate economic event.
 *
 * Caller must have SET LOCAL "app.current_tenant" and
 * SET LOCAL "synchroflow.projection" = 'true' active, and must already hold
 * the pick_reservation_allocations row lock.
 */
export interface ShortPickPhysicalOutcomeInput {
  shopId: number;
  pickBatchId: string;
  pickExceptionId: string;
  reservationAllocationId: string;
  lasyncroLineItemId: string;
  lasyncroVariantId: string;
  locationCode: string;
  quantityFound: number;
  scannedBy: number;
  scanSource?: 'camera' | 'usb' | 'bt' | 'manual';
  /** SF-PICK-LOCATION-TRUTH-01: LSUs scanned for the found units at ROOT. */
  lasyncroUnitIds?: string[];
  /** Actual product scan for legacy (non-LSU) found units; never a displayed identifier. */
  scannedProductValue?: string;
  /** Visual Short Pick from a bin: reuses the server-verified location scan. */
  verificationMethod?: 'location_visual';
  scannedLocationValue?: string;
}

export interface ShortPickPhysicalOutcomeResult {
  scan_id: string;
  inventory_movement_id: string;
  reservation_release_movement_id: string;
}

export async function recordShortPickPhysicalOutcome(
  trx: Knex.Transaction,
  input: ShortPickPhysicalOutcomeInput
): Promise<ShortPickPhysicalOutcomeResult> {
  const {
    shopId,
    pickBatchId,
    pickExceptionId,
    reservationAllocationId,
    lasyncroLineItemId,
    lasyncroVariantId,
    locationCode,
    quantityFound,
    scannedBy,
    scanSource = 'manual',
  } = input;

  if (!Number.isInteger(quantityFound) || quantityFound <= 0) {
    throw new Error('[PICK_SHORT] QUANTITY_FOUND_INVALID');
  }

  const amendmentBlocked = await trx('orders as o')
    .join('order_line_items as oli',
      'oli.lasyncro_order_id', 'o.lasyncro_order_id')
    .where({
      'o.shop_id': shopId,
      'oli.lasyncro_line_item_id': lasyncroLineItemId,
    })
    .where(q => q.whereNotNull('o.shopify_amendment_pending')
      .orWhereRaw(pendingShopifyOrderUpdateSql('o')))
    .first('o.lasyncro_order_id');

  if (amendmentBlocked) {
    throw new Error('PICK_ORDER_AMENDMENT_PENDING');
  }

  // SF-PICK-LOCATION-TRUTH-01 — the physical removal of found units is a Pick
  // write: same destination rule as a full pick (root or an active pick bin).
  // A blocked stop can still report item_missing (no physical write).
  await assertPickScanDestination(trx, shopId, locationCode);

  const providedUnitIds = input.lasyncroUnitIds ?? [];
  const visual = input.verificationMethod === 'location_visual';
  if (visual) {
    // Same visual gate as a full Pick: no LSU claims, a server-verified bin
    // scan for this exact allocation, and variant-level visual eligibility.
    if (providedUnitIds.length || !input.scannedLocationValue) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
    await verifyPickLocationScan(trx, {
      shopId, pickBatchId, lasyncroLineItemId, reservationAllocationId,
      scannedValue: input.scannedLocationValue,
    });
    if (!await visualPickEligible(trx, shopId, locationCode, lasyncroVariantId, quantityFound)) {
      throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
    }
  }

  // Full-location settlement, as in a full Pick; rechecked under the truth lock.
  const observedTruth = await trx('inventory_truth').where({ shop_id: shopId,
    lasyncro_variant_id: lasyncroVariantId, location_code: locationCode })
    .first('on_hand_quantity');

  // SF-PICK-LOCATION-TRUTH-01 — same identity rule as a full pick (root and
  // bins), for the found units only; locked before inventory_truth. Attached
  // labels still need their exact scans; a shortage alone adds no scan.
  const resolvedUnits = await resolvePickUnits(trx, {
    shopId, locationCode, lasyncroVariantId, quantity: quantityFound, unitIds: providedUnitIds, operatorId: scannedBy,
    allowFullLocationSettlement: Number(observedTruth?.on_hand_quantity) === quantityFound,
  });

  // Without LSU or visual evidence, the found units need an actual product scan.
  if (!providedUnitIds.length && !visual) {
    const scan = input.scannedProductValue?.trim();
    const identified = scan ? await identifyScan(trx, shopId, scan) : null;
    if (!identified || identified.status !== 'found' || identified.matches.length !== 1 ||
        identified.matches[0].kind !== 'product' || identified.matches[0].variant_id !== lasyncroVariantId) {
      throw new Error('PICK_PRODUCT_VERIFICATION_REQUIRED');
    }
  }

  const inventoryTruth = await trx('inventory_truth')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
    })
    .forUpdate()
    .select('on_hand_quantity', 'reserved_quantity')
    .first();

  if (!inventoryTruth) {
    throw new Error('[PICK_SHORT] INVENTORY_TRUTH_NOT_FOUND');
  }

  if (Number(inventoryTruth.on_hand_quantity) < quantityFound) {
    throw new Error('[PICK_SHORT] INSUFFICIENT_ON_HAND');
  }

  if (Number(inventoryTruth.reserved_quantity) < quantityFound) {
    throw new Error('[PICK_SHORT] INSUFFICIENT_RESERVED');
  }

  // Same locked quantity-settlement integrity checks as a full Pick.
  const unrepresentedQuantity = quantityFound - providedUnitIds.length - resolvedUnits.settledUnits.length;
  if (resolvedUnits.eligibleUnitCount > Number(inventoryTruth.on_hand_quantity) ||
      unrepresentedQuantity > Number(inventoryTruth.on_hand_quantity) - resolvedUnits.eligibleUnitCount) {
    throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
  }
  if (resolvedUnits.protectedSettledCount > 0 &&
      Number(inventoryTruth.on_hand_quantity) !== quantityFound) {
    throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
  }
  assertSafeCapacity(resolvedUnits, quantityFound, Number(inventoryTruth.on_hand_quantity));
  if (visual && !await visualPickEligible(trx, shopId, locationCode, lasyncroVariantId, quantityFound)) {
    throw new PickUnitIdentityError('PICK_UNIT_IDENTITY_REQUIRED', 1);
  }

  const occurredAt = new Date();

  const inventoryMovementId = uuidv5(
    `${pickBatchId}:${pickExceptionId}:inventory:short_pick_removal`,
    PICK_SCAN_NAMESPACE
  );

  const insertedPickRemovals = await trx('inventory_movements')
    .insert({
      lasyncro_inventory_movement_id: inventoryMovementId,
      lasyncro_variant_id: lasyncroVariantId,
      shop_id: shopId,
      movement_type: 'pick_removal',
      quantity_delta: -quantityFound,
      location_code: locationCode,
      reference_type: 'pick_exception',
      reference_id: pickExceptionId,
      platform: null,
      scan_source: scanSource,
      occurred_at: occurredAt,
      device_event_id: uuidv5(
        `${pickBatchId}:${pickExceptionId}:short_pick_removal`,
        PICK_SCAN_NAMESPACE
      ),
      operator_id: scannedBy,
      triggered_by: 'pick_exception',
    })
    .onConflict(['device_event_id'])
    .ignore()
    .returning('lasyncro_inventory_movement_id');

  if (insertedPickRemovals.length !== 1) {
    throw new Error('[PICK_SHORT] PICK_REMOVAL_ALREADY_EXISTS');
  }

  const reservationReleaseMovementId = uuidv5(
    `${pickBatchId}:${pickExceptionId}:inventory:short_reservation_release`,
    PICK_SCAN_NAMESPACE
  );

  const insertedReservationReleases = await trx('inventory_movements')
    .insert({
      lasyncro_inventory_movement_id: reservationReleaseMovementId,
      lasyncro_variant_id: lasyncroVariantId,
      shop_id: shopId,
      movement_type: 'reservation_release',
      quantity_delta: -quantityFound,
      location_code: locationCode,
      reference_type: 'pick_exception',
      reference_id: pickExceptionId,
      platform: 'wms',
      scan_source: scanSource,
      occurred_at: occurredAt,
      device_event_id: uuidv5(
        `${pickBatchId}:${pickExceptionId}:short_reservation_release`,
        PICK_SCAN_NAMESPACE
      ),
      operator_id: scannedBy,
      triggered_by: 'pick_exception',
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

  if (insertedReservationReleases.length !== 1) {
    throw new Error('[PICK_SHORT] RESERVATION_RELEASE_ALREADY_EXISTS');
  }

  const updatedTruthRows = await trx('inventory_truth')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
    })
    .where('on_hand_quantity', '>=', quantityFound)
    .where('reserved_quantity', '>=', quantityFound)
    .update({
      on_hand_quantity: trx.raw('on_hand_quantity - ?', [quantityFound]),
      reserved_quantity: trx.raw('reserved_quantity - ?', [quantityFound]),
      last_evaluated_at: occurredAt,
      updated_at: occurredAt,
    });

  if (updatedTruthRows !== 1) {
    throw new Error('[PICK_SHORT] INVENTORY_TRUTH_UPDATE_FAILED');
  }

  const scanId = randomUUID();

  /**
   * The confirmed scan records the units physically removed, not the
   * allocation total. pick_scan_log_confirmed_allocation_unique still admits
   * exactly one confirmed scan for this allocation.
   *
   * order_line_item_warehouse_status is deliberately NOT advanced to 'picked':
   * the line is short. Pack-stage handling of that state is a later slice.
   */
  await trx('pick_scan_log').insert({
    scan_id: scanId,
    shop_id: shopId,
    pick_batch_id: pickBatchId,
    lasyncro_line_item_id: lasyncroLineItemId,
    lasyncro_variant_id: lasyncroVariantId,
    reservation_allocation_id: reservationAllocationId,
    lasyncro_unit_id: resolvedUnits.unitIds[0] ?? null,
    location_code: locationCode,
    quantity_confirmed: quantityFound,
    status: 'confirmed',
    scanned_by: scannedBy,
    scanned_at: occurredAt,
    inventory_movement_id: inventoryMovementId,
  });

  await settlePickedUnits(trx, {
    shopId, scanId, resolved: resolvedUnits, at: occurredAt, operatorId: scannedBy, pickBatchId,
  });

  await trx('pick_batches')
    .where({ pick_batch_id: pickBatchId })
    .update({
      units_picked: trx.raw('units_picked + ?', [quantityFound]),
      pick_last_activity_at: occurredAt,
      updated_at: occurredAt,
    });

  console.info('[PICK_SHORT_PICK_RECORDED]', {
    pickBatchId,
    pickExceptionId,
    reservationAllocationId,
    quantityFound,
    shopId,
  });

  return {
    scan_id: scanId,
    inventory_movement_id: inventoryMovementId,
    reservation_release_movement_id: reservationReleaseMovementId,
  };
}
