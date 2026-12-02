import { lockStowDestinationHierarchy as lockRecoveryHierarchy } from '../../services/wms/stowDestinationEligibility.service.js';
import { assertScanActRecoveryRequest, recordScanActNoncommitment } from '../../services/inventory/scanActTerminalNoncommitment.service.js';
import { registrationEnabled } from '../../services/inventory/problemBinRegistration.service.js';
import { requireProblemCenterAccess } from '../../services/permissions/problemCenterAccess.service.js';
import { readPickCommittedOutcome, PickOutcomeReadError } from '../../services/wms/pickCommittedOutcome.service.js';
import { quarantineStowUnit } from '../../services/wms/stowQuarantine.service.js';
import { isProblemBinQuarantineEnabled, QUARANTINE_REASONS, type QuarantineReason } from '../../services/inventory/problemBinQuarantine.service.js';
import { resolveProblemBinIncident, grantProblemSolver, revokeProblemSolver, listProblemSolvers, WRITE_OFF_REASONS, type WriteOffReason } from '../../services/inventory/problemBinResolution.service.js';
import { resolveActiveProblemBin } from '../../services/wms/receiveHeldCustody.service.js';
import { assertStowDestinationEligible, lockStowDestinationHierarchy, StowDestinationEligibilityError } from '../../services/wms/stowDestinationEligibility.service.js';
import { LocationCapacityExceededError } from '../../services/wms/stowLocationCapacity.service.js';
import { resolveLocationIdentity, LocationIdentityAmbiguousError } from '../../services/wms/locationIdentity.service.js';
import {
  PICK_DESTINATION_SQL,
  PickLocationMismatchError,
  PickLocationNotPickableError,
  PickLocationTargetNotFoundError,
  PickUnitIdentityError,
  ROOT_ELIGIBLE_UNIT_SQL,
  BIN_ELIGIBLE_UNIT_SQL,
  pickDestinationProblemMessage,
  pickUnitIdentityMessage,
  verifyPickLocationScan,
} from '../../services/wms/pickLocationTruth.service.js';

/** SF-PICK-LOCATION-TRUTH-01 — scanned root LSU identities from a request body. */
function parseUnitIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === 'string' && v.startsWith('LSU-'));
}

/** SF-PICK-LOCATION-TRUTH-01 — the root identity refusal; nothing was written. */
function respondPickUnitIdentityError(res: Response, error: PickUnitIdentityError) {
  return res.status(409).json({
    error: pickUnitIdentityMessage(error),
    code: error.code,
    units_required: error.unitsRequired,
  });
}

/**
 * SF-WMS-SCAN-UX-01 — Pick line items' display barcode: the same vetted
 * projection as Stow's task barcode (httpGetStowTasks, SF-STOW-UX-REFINEMENT-01),
 * over the joined `v` alias, bound to the request's shop id (one `?` per use).
 * The merchant's external barcode is exposed only when a scan of it would
 * resolve to exactly this variant; otherwise NULL. Read-only and display-only:
 * never an SKU, never an LSU/LSO/LSP identity, never generated.
 */
const PICK_DISPLAY_BARCODE_SQL = `
  CASE
    WHEN NULLIF(BTRIM(v.barcode), '') IS NULL THEN NULL
    WHEN v.barcode <> BTRIM(v.barcode) THEN NULL
    WHEN v.barcode LIKE 'LSU-%' OR v.barcode LIKE 'LSO-%' OR v.barcode LIKE 'LSP-%' THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM warehouse_locations wlb
       WHERE wlb.shop_id = ?
         AND (wlb.barcode = v.barcode OR wlb.location_code = v.barcode)
    ) THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM shop_wms_settings sws
       WHERE sws.shop_id = ?
         AND sws.legacy_barcode_fallback_enabled = false
    ) THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM external_product_identity_map m
       WHERE m.shop_id = ?
         AND m.barcode = v.barcode
         AND m.lasyncro_variant_id IS DISTINCT FROM v.lasyncro_variant_id
    ) THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM variants v2
       WHERE v2.shop_id = ?
         AND v2.barcode = v.barcode
         AND v2.lasyncro_variant_id <> v.lasyncro_variant_id
    ) THEN NULL
    ELSE v.barcode
  END AS barcode`;
const pickDisplayBarcodeBindings = (shopId: number) => [shopId, shopId, shopId, shopId];
import { currentFulfillmentSlaSql } from '../../services/orders/fulfillmentSla.service.js';
// apps/backend/src/api/wms/wms.controller.ts
import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import crypto from 'crypto';
import { getErrorMessage } from '@lasyncro/backend-core';
import {
  getTierConfig,
  isValidTier,
} from '@lasyncro/backend-core/config/tiers.js';
import {
  releaseBatch,
  HAS_USABLE_WMS_LINE_SQL,
  NO_ACTIVE_INTAKE_EXCEPTION_SQL,
} from '../../services/wms/pickBatch.service.js';
import { InventoryChangedDuringReleaseError } from '../../services/wms/batchReservation.service.js';
import { PickExecutionReadinessError } from '../../services/wms/pickExecutionReadiness.service.js';
import {
  BatchReservationOwnershipError,
  cancelUnclaimedBatch,
} from '../../services/wms/batchCancellation.service.js';
import { resolveBarcode } from '../../services/wms/barcodeResolution.service.js';
import { generateUnitLabelsForLine } from '../../services/wms/unitLabelPdf.service.js';
import { computeCoverage, markLabelsPrinted } from '../../services/wms/inventoryUnit.service.js';
import { getLiveActivity } from '../../services/wms/liveActivity.service.js';
import {
  confirmPickScan,
  PickScanAlreadyRecordedError,
  recordShortPickPhysicalOutcome,
} from '../../services/wms/pickScan.service.js';
/**
 * GH-1049 — plain named import, matching every other service import in this
 * file. Under the repository's Babel CommonJS transform this compiles to a
 * property read on the module's own exports object at call time:
 *
 *   var _p = require('../../services/wms/problemCenterTask.service.js');
 *   ... (0, _p.createProblemCenterTask)(trx, {...})
 *
 * so the Pick exception path invokes whatever that module currently exports.
 * A namespace import instead routes the same access through Babel's
 * _interopRequireWildcard helper, adding an indirection between the exports
 * object and the object the caller reads. The named form has no such
 * indirection, which is what keeps the whole outcome — exception, physical
 * effects and Problem task — observable as one atomic unit at this seam.
 */
import { createProblemCenterTask } from '../../services/wms/problemCenterTask.service.js';
import {
  evaluateProblemResolutionEligibility,
  isGenericProblemClassificationAllowed,
  isValidProblemQuantity,
  PROBLEM_RESOLUTION_ACTIONS,
  RESOLVABLE_PROBLEM_STATUSES,
  type ProblemResolutionAction,
} from '../../services/wms/problemCenterResolutionPolicy.js';
import {
  readReceiveHeldTaskIdentity,
  ReceiveHeldResolutionError,
  resolveReceiveHeldTask,
} from '../../services/wms/receiveHeldResolution.service.js';
import {
  evaluateRecoverySyncEligibility,
  RECOVERY_SYNC_UNAVAILABLE,
} from '../../services/wms/receiveRecoverySyncEligibility.service.js';
import { confirmPackScan } from '../../services/wms/packScan.service.js';
import {
  getBatchPackEligibility,
  getOrderPackEligibility,
  isHeldForFulfillmentDeficit,
  PACK_ORDER_NOT_AUTHORIZED,
  PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE,
} from '../../services/wms/packEligibility.service.js';
import { confirmShipment } from '../../services/wms/shipConfirmation.service.js';
import { createStowTask, claimStowTask, confirmStow, assignStowTask, getStowTaskPlacements } from '../../services/wms/stow.service.js';
import { writeAuditLog } from '../../services/audit/operatorAudit.service.js';
import { resolveShopContextForUser } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import {
  firePickExceptionAlert,
  fireStowTaskAlert,
  fireStowExceptionAlert,
  fireBatchReadyToPackAlert,
  fireBatchReadyToShipAlert,
} from '../../services/wms/wmsAlerts.service.js';
import { generateInvoicePdf } from '../../services/wms/invoicePdf.service.js';
import { syncStowedQuantityToShopify } from '../../services/wms/shopifyInventorySync.service.js';
import {
  assertRecoveryStowDestination,
  ReceiveRecoveryStowError,
} from '../../services/wms/receiveHeldRecoveryStow.service.js';
import { revalidateOrdersForReceivedVariants } from '../../services/wms/receiveJob.service.js';
import {
  raisePackDecisionRequest,
  getPackDecisionRequest,
  resolvePackDecisionRequest,
} from '../../services/wms/packDecision.service.js';
import { encrypt } from '../../security/encryption.service.js';
import { generateAndPersistLabel } from '../../services/wms/carrierLabel.service.js';
import { resolveOrCreateReturnJobForScan } from '../../services/returns/returnJobs.service.js';
import { getOrRotateOpenUsagePeriod } from '../../api/billing/usagePeriod.service.js';
import { ensureOrderWmsBarcode } from '../../services/wms/wmsOrderBarcode.service.js';
import { STOW_TASK_OPEN_STATUSES } from '@lasyncro/shared';
import { enqueueShopSnapshotJob } from '../../services/shop-snapshot/enqueueShopSnapshotJob.js';
import { pickableLocationCondition } from '../../services/inventory/pickableLocation.js';
import {
  persistBillingUsageThresholdAlert,
  type BillingUsageNotificationIntent,
} from '../../services/billing/billingUsageThreshold.service.js';
import { dispatchNotification } from '../../services/notifications/notificationDispatch.service.js';
import {
  PickOwnershipError,
  acknowledgePickCustody,
  assertPickOperatorEligible,
  assertPickWriteOwnership,
  assignPickBatch,
  claimPickBatch,
  lockPickBatch,
  lockPickBatchRow,
  pickRecoveryThresholdSql,
  type PickNotificationIntent,
} from '../../services/wms/pickAssignment.service.js';

// SF-PICK-ASSIGN-01 — one response shape for every Pick ownership refusal.
function respondPickOwnershipError(res: Response, error: PickOwnershipError) {
  return res.status(error.statusCode).json({
    error: error.message,
    code: error.code,
    ...error.details,
  });
}

// SF-PICK-ASSIGN-01 — Pick notifications are dispatched only after commit.
function dispatchPickNotifications(shopId: number, intents: PickNotificationIntent[]): void {
  for (const intent of intents) {
    dispatchNotification({
      shopId,
      payload: {
        title: intent.title,
        body: intent.body,
        data: { route: '/wms', batchId: intent.batchId },
      },
      ...(intent.kind === 'user'
        ? { targetUserIds: [intent.userId] }
        : { broadcastToRole: 'operator' as const }),
    }).catch((err: unknown) =>
      console.error('[PICK_NOTIFICATION_FAILED]', { shopId, batchId: intent.batchId, error: (err as Error)?.message })
    );
  }
}

async function assertStowAssignee(
  shopId: number,
  dispatcherUserId: number,
  assignedOperatorId: unknown
): Promise<number> {
  if (
    assignedOperatorId == null ||
    !Number.isInteger(Number(assignedOperatorId)) ||
    Number(assignedOperatorId) <= 0
  ) {
    throw Object.assign(new Error('INVALID_STOW_ASSIGNEE'), {
      statusCode: 400,
    });
  }

  const userId = Number(assignedOperatorId);
  const context = await resolveShopContextForUser(userId);

  if (
    !context ||
    context.shopId !== shopId ||
    (
      context.role !== 'operator' &&
      userId !== dispatcherUserId
    )
  ) {
    throw Object.assign(new Error('INVALID_STOW_ASSIGNEE'), {
      statusCode: 400,
    });
  }

  const stowExecutionActions = [
    'wms:stow:claim',
    'wms:stow:confirm',
  ] as const;

  const permissionDecisions = await Promise.all(
    stowExecutionActions.map((action) =>
      isActionAllowed(shopId, action, context.role)
    )
  );

  if (!permissionDecisions.every(Boolean)) {
    throw Object.assign(new Error('INVALID_STOW_ASSIGNEE'), {
      statusCode: 400,
    });
  }

  return userId;
}

class ShippedOrderCapReachedError extends Error {
  constructor(
    readonly details: {
      current: number;
      batchOrders: number;
      limit: number;
      tier: 'starter';
      ppoAvailable: boolean;
    }
  ) {
    super('SHIPPED_ORDER_CAP_REACHED');
    this.name = 'ShippedOrderCapReachedError';
  }
}


class OverageBillingUnavailableError extends Error {
  constructor(
    readonly details: {
      tier: 'core' | 'growth' | 'scale';
      billingProvider: string | null;
    }
  ) {
    super('OVERAGE_BILLING_UNAVAILABLE');
    this.name = 'OverageBillingUnavailableError';
  }
}
// ─────────────────────────────────────────
// GET /api/v1/wms/batches
// ─────────────────────────────────────────
export const httpGetBatches = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const requesterId = req.user?.userId ?? null;

  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const rows: Array<Record<string, any>> = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return (await trx('pick_batches as pb')
        .where({ 'pb.shop_id': shopId })
        .whereNotIn('pb.status', ['pack_complete', 'cancelled'])
        .leftJoin('users as upick', 'upick.id', 'pb.picked_by')
        .leftJoin('users as upack', 'upack.id', 'pb.packed_by')
        .leftJoin('users as uassign', 'uassign.id', 'pb.assigned_operator_id')
        .orderBy('pb.released_at', 'desc')
        .select(
          'pb.pick_batch_id',
          'pb.status',
          'pb.release_trigger',
          'pb.total_line_items',
          'pb.total_units',
          'pb.units_picked',
          'pb.units_packed',
          'pb.picked_by',
          'pb.packed_by',
          'pb.pick_claimed_at',
          'pb.pick_completed_at',
          'pb.pack_claimed_at',
          'pb.pack_completed_at',
          'pb.released_at',
          'pb.assigned_operator_id',
          'pb.assigned_packer_id',
          trx.raw(`COALESCE(upick.first_name || ' ' || COALESCE(upick.last_name, ''), upick.email) as picker_name`),
          trx.raw(`COALESCE(upack.first_name || ' ' || COALESCE(upack.last_name, ''), upack.email) as packer_name`),
          // SF-PICK-ASSIGN-01 — assignment and recovery state for the board.
          'pb.pick_assigned_at',
          'pb.pick_last_activity_at',
          'pb.pick_custody_ack_required',
          'pb.pick_claim_generation',
          trx.raw(`COALESCE(uassign.first_name || ' ' || COALESCE(uassign.last_name, ''), uassign.email) as assigned_operator_name`),
          trx.raw(`${pickRecoveryThresholdSql('pb')} AS recovery_threshold_minutes`),
          trx.raw(`FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(pb.pick_last_activity_at, pb.pick_claimed_at))) / 60.0)::int AS idle_minutes`),
        )) as Array<Record<string, any>>;
    });

    // The ownership generation is a capability: only its holder receives it.
    const batches = rows.map((row: Record<string, any>) => {
      const { pick_claim_generation, ...rest } = row;
      const threshold = Number(rest.recovery_threshold_minutes);
      const idle = rest.idle_minutes == null ? null : Number(rest.idle_minutes);
      return {
        ...rest,
        recovery_threshold_minutes: threshold,
        idle_minutes: rest.status === 'picking' ? idle : null,
        recovery_eligible: rest.status === 'picking' && idle != null && idle >= threshold,
        pick_claim_generation:
          requesterId != null && rest.picked_by === requesterId ? pick_claim_generation : null,
      };
    });

    return res.status(200).json({ batches });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BATCHES_FETCH_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to fetch batches: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/batch/:batchId/line-items
// ─────────────────────────────────────────
export const httpGetBatchLineItems = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { batchId } = req.params;
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  try {
    const lineItems = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      /**
       * LINE ITEMS FOR PICK SESSION
       * ----------------------------
       * Joins order_line_items → pick_batch_orders to scope to batch.
       * Pre-sorted by location_code ASC for optimal pick route
       * (operator walks A → B → C, not C → B → A).
       *
       * location_code sourced from inventory_truth if available,
       * falls back to WH-{shopId}-ROOT default.
       */
      /**
       * INV-RES-01 — allocation-backed pick tasks.
       *
       * A persisted reservation allocation is the physical picker contract:
       * one exact line + location + quantity.
       *
       * Historical batches without allocations continue through the legacy
       * query below.
       */
      const allocationCountRow =
        await trx('pick_reservation_allocations')
          .where({
            shop_id: shopId,
            pick_batch_id: batchId,
          })
          .count<{ count: string }>('* as count')
          .first();

      const allocationCount =
        Number(allocationCountRow?.count ?? 0);

      if (allocationCount > 0) {
        return trx('pick_reservation_allocations as pra')
          .join(
            'order_line_items as oli',
            'oli.lasyncro_line_item_id',
            'pra.lasyncro_line_item_id'
          )
          .leftJoin(
            'products as p',
            'p.lasyncro_product_id',
            'oli.lasyncro_product_id'
          )
          .leftJoin(
            'variants as v',
            'v.lasyncro_variant_id',
            'pra.lasyncro_variant_id'
          )
          .leftJoin(
            trx.raw(`
              (
                SELECT
                  lasyncro_variant_id,
                  current_location_code AS location_code,
                  array_agg(
                    lasyncro_unit_id
                    ORDER BY received_at
                  ) FILTER (
                    WHERE status = 'stowed'
                  ) AS unit_ids
                FROM inventory_units
                WHERE shop_id = ?
                GROUP BY
                  lasyncro_variant_id,
                  current_location_code
              ) AS iu
            `, [shopId]),
            function () {
              this
                .on(
                  'iu.lasyncro_variant_id',
                  '=',
                  'pra.lasyncro_variant_id'
                )
                .andOn(
                  'iu.location_code',
                  '=',
                  'pra.location_code'
                );
            }
          )
          .leftJoin(
            'pick_scan_log as psl',
            function () {
              this
                .on(
                  'psl.reservation_allocation_id',
                  '=',
                  'pra.allocation_id'
                )
                .andOnVal(
                  'psl.status',
                  'confirmed'
                );
            }
          )
          .leftJoin(
            'pick_exceptions as pe',
            function () {
              this
                .on(
                  'pe.reservation_allocation_id',
                  '=',
                  'pra.allocation_id'
                )
                .andOnVal(
                  'pe.stage',
                  'pick'
                );
            }
          )
          .leftJoin(
            'warehouse_locations as wl',
            function () {
              this
                .on(
                  'wl.location_code',
                  '=',
                  'pra.location_code'
                )
                .andOnVal(
                  'wl.shop_id',
                  shopId
                );
            }
          )
          .where({
            'pra.shop_id': shopId,
            'pra.pick_batch_id': batchId,
          })
          .whereNull('psl.scan_id')
          .whereNull('pe.pick_exception_id')
          .orderByRaw(`
            COALESCE(wl.position_x, 9999) ASC,
            COALESCE(wl.position_y, 9999) ASC,
            pra.location_code ASC,
            pra.allocation_id ASC
          `)
          .select(
            'pra.allocation_id as reservation_allocation_id',
            'pra.lasyncro_line_item_id',
            'pra.lasyncro_variant_id',
            'pra.lasyncro_order_id',
            // `sku` stays the order-line snapshot. SF-PICK-UX-ADAPTIVE-01-PRODUCT-IDENTITY-001:
            // the allocation's own variant SKU (same RLS-scoped `v` join as title/barcode),
            // exposed separately; clients fall back to it only when the snapshot is blank.
            'oli.sku',
            'v.sku as variant_sku',
            trx.raw(
              `COALESCE(p.title, 'Unknown product') as product_title`
            ),
            'v.title as variant_title',
            'pra.quantity',
            'v.image_url',
            // SF-WMS-SCAN-UX-01 — display-only vetted barcode (see helper).
            trx.raw(PICK_DISPLAY_BARCODE_SQL, pickDisplayBarcodeBindings(shopId)),
            'pra.location_code',
            // SF-PICK-LOCATION-TRUTH-01: same rules the scan gate enforces.
            // The root is a product-scan stop (pickable, no location scan).
            // Root and bins alike: one verifying LSU scan (0 or 1) while
            // eligible labelled units of the variant exist at the location;
            // further units are settled by quantity
            // (SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001).
            trx.raw(
              `(pra.location_code = ? OR COALESCE(${PICK_DESTINATION_SQL}, false)) AS location_pickable`,
              [`WH-${shopId}-ROOT`]
            ),
            trx.raw(`(pra.location_code <> ?) AS location_scan_required`, [`WH-${shopId}-ROOT`]),
            trx.raw(
              `LEAST(1, pra.quantity, (
                 SELECT COUNT(*) FROM inventory_units iu
                  WHERE iu.shop_id = pra.shop_id
                    AND iu.lasyncro_variant_id = pra.lasyncro_variant_id
                    AND CASE WHEN pra.location_code = ? THEN ${ROOT_ELIGIBLE_UNIT_SQL}
                             ELSE ${BIN_ELIGIBLE_UNIT_SQL} END))::int AS unit_scan_required`,
              [`WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`, trx.raw('pra.location_code')]
            ),
            // SF-PICK-UX-ADAPTIVE-01-ACTIONABLE-ID-001 — one real, eligible LSU for
            // this exact allocation (tenant, variant, location), from the SAME
            // predicate as unit_scan_required, deterministic by id. Display only:
            // never verification, and any other eligible LSU stays scannable.
            trx.raw(
              `(SELECT iu.lasyncro_unit_id FROM inventory_units iu
                 WHERE iu.shop_id = pra.shop_id
                   AND iu.lasyncro_variant_id = pra.lasyncro_variant_id
                   AND CASE WHEN pra.location_code = ? THEN ${ROOT_ELIGIBLE_UNIT_SQL}
                            ELSE ${BIN_ELIGIBLE_UNIT_SQL} END
                 ORDER BY iu.id LIMIT 1) AS scan_unit_id`,
              [`WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`, trx.raw('pra.location_code')]
            ),
            'iu.unit_ids'
          );
      }

      // Legacy pre-INV-RES-01 batch path.
      return trx('order_line_items as oli')
        .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'oli.lasyncro_order_id')
        .leftJoin(
          trx.raw(`
            (SELECT DISTINCT ON (lasyncro_variant_id)
              lasyncro_variant_id, location_code
             FROM inventory_truth
             WHERE shop_id = ?
               AND on_hand_quantity > 0
               AND location_code != ?
             ORDER BY lasyncro_variant_id, location_code ASC
            ) as it
          `, [shopId, `WH-${shopId}-ROOT`]),
          'it.lasyncro_variant_id',
          'oli.lasyncro_variant_id'
        )
        .leftJoin('products as p', 'p.lasyncro_product_id', 'oli.lasyncro_product_id')
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
        .leftJoin(
          trx.raw(`
            (SELECT
              lasyncro_variant_id,
              array_agg(lasyncro_unit_id ORDER BY received_at) FILTER (WHERE status = 'stowed') AS unit_ids,
              MAX(current_location_code) FILTER (WHERE status = 'stowed') AS unit_location_code
             FROM inventory_units
             WHERE shop_id = ?
             GROUP BY lasyncro_variant_id
            ) as iu
          `, [shopId]),
          'iu.lasyncro_variant_id',
          'oli.lasyncro_variant_id'
        )
        .leftJoin('pick_scan_log as psl', (join) => {
          join
            .on('psl.lasyncro_line_item_id', 'oli.lasyncro_line_item_id')
            .andOnVal('psl.status', 'confirmed');
        })
        /*
         * SPATIAL PICK ROUTE SORT (A4)
         * -----------------------------
         * Join warehouse_locations to get physical coordinates.
         * Sort by position_x/y ASC — operator walks shortest physical path.
         * COALESCE to 9999 pushes unpositioned items to end of route.
         * Fallback tiebreaker: location_code ASC.
         *
         * Replaces alphabetical location_code sort which caused zigzag routes.
         * At 100 picks/day saves ~15-20 min/operator — see OrderPool.md.
         */
        .leftJoin('warehouse_locations as wl', (join) => {
          join
            .on('wl.location_code', trx.raw(`COALESCE(it.location_code, ?)`,[`WH-${shopId}-ROOT`]))
            .andOnVal('wl.shop_id', shopId);
        })
        .where('pbo.pick_batch_id', batchId)
        .whereNull('psl.scan_id') // exclude already scanned line items
        .orderByRaw(`
          COALESCE(wl.position_x, 9999) ASC,
          COALESCE(wl.position_y, 9999) ASC,
          COALESCE(it.location_code, '') ASC
        `)
        .select(
          'oli.lasyncro_line_item_id',
          'oli.lasyncro_variant_id',
          'oli.lasyncro_order_id',
          'oli.sku',
          'v.sku as variant_sku', // SF-PICK-UX-ADAPTIVE-01-PRODUCT-IDENTITY-001 (see allocation path)
          trx.raw(`COALESCE(p.title, 'Unknown product') as product_title`),
          'v.title as variant_title',
          'oli.quantity',
          'v.image_url',
          // SF-WMS-SCAN-UX-01 — display-only vetted barcode (see helper).
          trx.raw(PICK_DISPLAY_BARCODE_SQL, pickDisplayBarcodeBindings(shopId)),
          trx.raw(`
            COALESCE(
              iu.unit_location_code,
              it.location_code,
              ?
            ) as location_code
          `, [`WH-${shopId}-ROOT`]),
          // SF-PICK-LOCATION-TRUTH-01: evaluated on the exact code returned above.
          trx.raw(`
            (COALESCE(iu.unit_location_code, it.location_code, ?) = ? OR EXISTS (
              SELECT 1 FROM warehouse_locations wl
               WHERE wl.shop_id = ?
                 AND wl.location_code = COALESCE(iu.unit_location_code, it.location_code, ?)
                 AND ${PICK_DESTINATION_SQL}
            )) AS location_pickable
          `, [`WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`, shopId, `WH-${shopId}-ROOT`]),
          trx.raw(`
            (COALESCE(iu.unit_location_code, it.location_code, ?) <> ?) AS location_scan_required
          `, [`WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`]),
          // Inner alias `pu`: the outer `iu` (stowed-unit summary) supplies the location.
          trx.raw(`
            LEAST(1, oli.quantity, (
              SELECT COUNT(*) FROM inventory_units pu
               WHERE pu.shop_id = ?
                 AND pu.lasyncro_variant_id = oli.lasyncro_variant_id
                 AND CASE WHEN COALESCE(iu.unit_location_code, it.location_code, ?) = ?
                          THEN ${ROOT_ELIGIBLE_UNIT_SQL.replace(/\biu\./g, 'pu.')}
                          ELSE ${BIN_ELIGIBLE_UNIT_SQL.replace(/\biu\./g, 'pu.')} END))::int AS unit_scan_required
          `, [
            shopId, `WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`,
            trx.raw('COALESCE(iu.unit_location_code, it.location_code, ?)', [`WH-${shopId}-ROOT`]),
          ]),
          // SF-PICK-UX-ADAPTIVE-01-ACTIONABLE-ID-001 — legacy twin of the
          // allocation-path scan_unit_id: same predicate and location as
          // unit_scan_required above, deterministic by id, display only.
          trx.raw(`
            (SELECT pu.lasyncro_unit_id FROM inventory_units pu
              WHERE pu.shop_id = ?
                AND pu.lasyncro_variant_id = oli.lasyncro_variant_id
                AND CASE WHEN COALESCE(iu.unit_location_code, it.location_code, ?) = ?
                         THEN ${ROOT_ELIGIBLE_UNIT_SQL.replace(/\biu\./g, 'pu.')}
                         ELSE ${BIN_ELIGIBLE_UNIT_SQL.replace(/\biu\./g, 'pu.')} END
              ORDER BY pu.id LIMIT 1) AS scan_unit_id
          `, [
            shopId, `WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`, `WH-${shopId}-ROOT`,
            trx.raw('COALESCE(iu.unit_location_code, it.location_code, ?)', [`WH-${shopId}-ROOT`]),
          ]),
          'iu.unit_ids',
        );
    });

    return res.status(200).json({ line_items: lineItems });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BATCH_LINE_ITEMS_FAILED]', { shopId, batchId, error: message });
    return res.status(500).json({ error: `Failed to fetch line items: ${message}` });
  }
};

/**
 * WMS CONTROLLER (WM-03)
 * -----------------------
 * Handles pick batch release, barcode resolution, and pick scan confirmation.
 *
 * All endpoints require:
 * - authenticateToken — valid JWT
 * - requireAction — action-level access control (WM-19)
 * - requireFt2 — shop must be in FT2 lifecycle
 *
 * Tenant isolation:
 * - All DB operations run inside a transaction with SET LOCAL "app.current_tenant"
 */

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/release
// ─────────────────────────────────────────
export const httpReleaseBatch = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { assigned_operator_id, assigned_packer_id, priority_order_ids, exclusive } = req.body ?? {};
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // SF-PICK-ASSIGN-01 — a release-time Pick assignee must be an active
      // member of this shop who may claim and scan Pick work.
      const pickAssignee =
        assigned_operator_id == null
          ? null
          : await assertPickOperatorEligible(trx, shopId, assigned_operator_id);
      const released = await releaseBatch(
        trx,
        shopId,
        'manual',
        userId,
        pickAssignee,
        assigned_packer_id ?? null,
        Array.isArray(priority_order_ids) ? priority_order_ids : undefined,
        exclusive === true,
      );
      if (released) {
        await enqueueShopSnapshotJob(trx, shopId);
      }
      return released;
    });

     if (!result) {
      return res.status(200).json({ message: 'No eligible orders available for batching' });
    }

    // T1 — onboarding activation audit: first batch released.
    //    — tenant context required for RLS on activation_audit_events.
    // Fire-and-forget — audit failure must never block the batch release.
    db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx('activation_audit_events').insert({
        event_id:    crypto.randomUUID(),
        event_type:  'wave_released',
        shop_id:     shopId,
        user_id:     userId,
        occurred_at: new Date(),
        payload:     JSON.stringify({ schema: 'activation_audit.v1', event: 'wave_released', occurredAt: new Date().toISOString() }),
      });
    }).catch((err: unknown) => console.error('[ACTIVATION_AUDIT] wave_released failed', err));

    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    // SHOP-REVIEW-RELEASE-SYSTEM-08 (R14): a genuine concurrent inventory race —
    // pre-check was satisfiable, but FOR UPDATE-locked stock was no longer
    // sufficient because another release committed first. The release
    // transaction has already rolled back whole (this mapping is outside the
    // db.transaction boundary). Return a controlled 409 so the operator can
    // refresh and retry; do NOT treat it as a 500, an oversell, or a block.
    if (error instanceof InventoryChangedDuringReleaseError) {
      console.warn('[WMS_BATCH_RELEASE_INVENTORY_CONFLICT]', {
        shopId,
        variant_id: error.variantId,
        required_quantity: error.requiredQuantity,
        available_quantity: error.availableQuantity,
      });
      return res.status(409).json({
        error: 'Inventory changed while the batch was being released. Refresh and try again.',
        code: error.code,
        variant_id: error.variantId,
        required_quantity: error.requiredQuantity,
        available_quantity: error.availableQuantity,
      });
    }
    if (error instanceof PickExecutionReadinessError) {
      console.warn('[WMS_BATCH_RELEASE_SCAN_READINESS_BLOCKED]', {
        shopId,
        lasyncro_variant_id: error.lasyncroVariantId,
        location_code: error.locationCode,
        required_quantity: error.requiredQuantity,
        external_barcode_present: error.externalBarcodePresent,
        ready_unit_count: error.readyUnitCount,
      });
      return res.status(422).json({
        error: 'Pick release requires stock with a physical scan path.',
        code: error.code,
        lasyncro_variant_id: error.lasyncroVariantId,
        location_code: error.locationCode,
        required_quantity: error.requiredQuantity,
        external_barcode_present: error.externalBarcodePresent,
        ready_unit_count: error.readyUnitCount,
      });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BATCH_RELEASE_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Batch release failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/cancel
// ─────────────────────────────────────────
export const httpCancelBatch = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  const batchId = req.params.batchId;

  if (!shopId || !userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!batchId || Array.isArray(batchId)) {
    return res.status(400).json({ error: 'A single batchId is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const cancelled = await cancelUnclaimedBatch(
        trx,
        shopId,
        batchId
      );
      await enqueueShopSnapshotJob(trx, shopId);
      return cancelled;
    });

    return res.status(200).json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';

    if (message === 'BATCH_NOT_FOUND') {
      return res.status(404).json({ error: 'Batch not found' });
    }

    if (message.startsWith('BATCH_NOT_CANCELLABLE:')) {
      return res.status(409).json({
        error: `Batch is not cancellable: ${message.split(':')[1]}`,
      });
    }

    if (error instanceof BatchReservationOwnershipError) {
      console.warn('[WMS_BATCH_CANCEL_OWNERSHIP_CONFLICT]', {
        shopId,
        userId,
        batchId,
        code: error.code,
        details: error.details,
      });

      return res.status(409).json({
        error:
          'This batch’s reserved stock no longer matches its orders, so it was not cancelled. Nothing was changed.',
        code: 'BATCH_RESERVATION_OWNERSHIP_CONFLICT',
        reason: error.code,
      });
    }

    console.error('[WMS_BATCH_CANCEL_FAILED]', {
      shopId,
      userId,
      batchId,
      error: message,
    });

    return res.status(500).json({
      error: `Batch cancellation failed: ${message}`,
    });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/claim
// ─────────────────────────────────────────
export const httpClaimBatch = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { batchId } = req.params;

  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  // SF-PICK-RESUME-GENERATION-001 — explicit resume-only mode. Only a boolean
  // is accepted: an ambiguous value must never fall through to a claim or
  // takeover.
  const resumeOnly = req.body?.resume_only;
  if (resumeOnly !== undefined && typeof resumeOnly !== 'boolean') {
    return res.status(400).json({ error: 'resume_only must be a boolean', code: 'INVALID_RESUME_ONLY' });
  }

  // SF-PICK-ASSIGN-01 — claim, first-to-claim, assignee-only and idle takeover
  // are one atomic transition in claimPickBatch (orders → batch lock order,
  // guarded UPDATE, generation rotation, audit). Notifications after commit.
  try {
    const claimed = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return claimPickBatch(trx, { shopId, batchId: String(batchId), userId, resumeOnly: resumeOnly === true });
    });

    dispatchPickNotifications(shopId, claimed.notifications);
    const { notifications: _notifications, ...body } = claimed;
    return res.status(200).json(body);
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BATCH_CLAIM_FAILED]', { shopId, userId, batchId, error: message });
    return res.status(500).json({ error: `Batch claim failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/batch/:batchId/pick-session   (SF-PICK-ASSIGN-01 C003, M2)
// ─────────────────────────────────────────
// Read-only recovery check. Never claims, never takes over, never mints or
// rotates a generation. C010 (REVIEW-006 F1): the client must send the
// generation it holds (X-Pick-Claim-Generation); the answer confirms that
// generation or refuses — it is never a source of a different one.
export const httpGetPickSession = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const batchId = String(req.params.batchId ?? '');
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  try {
    const session = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const batch = await trx('pick_batches')
        .where({ pick_batch_id: batchId, shop_id: shopId })
        .first('status', 'picked_by', 'pick_claim_generation', 'pick_custody_ack_required', 'units_picked');
      if (!batch) throw new PickOwnershipError('PICK_BATCH_NOT_FOUND');
      if (batch.status !== 'picking') {
        throw new PickOwnershipError('PICK_BATCH_NOT_PICKING', `Batch not in picking status: ${batch.status}`, {
          status: batch.status,
        });
      }
      if (batch.picked_by !== userId) throw new PickOwnershipError('PICK_OWNERSHIP_REVOKED');
      if (!batch.pick_claim_generation) throw new PickOwnershipError('PICK_GENERATION_REQUIRED');
      // SF-PICK-ASSIGN-01 C010 (REVIEW-006 F1) — after A → B → A the same user
      // owns the batch again under a new generation; a device still holding
      // the old one must be refused, not handed the new one.
      const held = req.get('X-Pick-Claim-Generation');
      if (typeof held !== 'string' || held.length === 0) throw new PickOwnershipError('PICK_GENERATION_REQUIRED');
      if (held !== batch.pick_claim_generation) throw new PickOwnershipError('PICK_GENERATION_STALE');
      const outcome = await readPickCommittedOutcome(trx, { shopId, userId, batchId, query: req.query });
      return { ...batch, outcome };
    });
    return res.status(200).json({
      pick_batch_id: batchId,
      status: 'picking',
      pick_claim_generation: session.pick_claim_generation,
      custody_ack_required: session.pick_custody_ack_required === true,
      units_picked: Number(session.units_picked ?? 0),
      ...(session.outcome !== undefined ? { outcome: session.outcome } : {}),
    });
  } catch (error) {
    if (error instanceof PickOutcomeReadError) return res.status(error.status).json({ error: error.message });
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    console.error('[WMS_PICK_SESSION_READ_FAILED]', {
      shopId, userId, batchId, error: error instanceof Error ? error.message : error,
    });
    return res.status(500).json({ error: 'Failed to read Pick session' });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/pick/unconfirmed-scan-review   (SF-PICK-ASSIGN-01 C010, F2)
// ─────────────────────────────────────────
// A historical web Pick scan queued before generations existed cannot be
// replayed safely, and whether it was recorded is unknown. The operator's
// explicit review is recorded here (operator_audit_log, with the original
// request) BEFORE the device may forget the entry. No Pick, ownership or
// inventory effect. The row is read back in the same transaction because
// writeAuditLog swallows insert failures: no durable audit → 500, and the
// device keeps the entry.
const MAX_REVIEW_FIELD = 8192;
// C012 (OUTCOME-INTEGRITY): optional device-side rejection evidence (status,
// code, error, reason, rejected_at), kept in the same audit metadata; absent → null.
const optionalOf = (v: unknown, type: 'string' | 'number', max = 0) =>
  v === undefined || v === null ||
  (type === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'string' && v.length <= max);
function parseReviewRejection(v: unknown): { ok: true; value: Record<string, unknown> | null } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== 'object' || Array.isArray(v)) return { ok: false };
  const r = v as Record<string, unknown>;
  if (
    !optionalOf(r.status, 'number') || !optionalOf(r.code, 'string', 128) || !optionalOf(r.error, 'string', 2048) ||
    !optionalOf(r.reason, 'string', 64) || !optionalOf(r.rejected_at, 'number')
  ) return { ok: false };
  return {
    ok: true,
    value: {
      status: r.status ?? null, code: r.code ?? null, error: r.error ?? null,
      reason: r.reason ?? null, rejected_at: r.rejected_at ?? null,
    },
  };
}
export const httpReviewUnconfirmedPickScan = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { device_event_id, queued_at, original } = req.body ?? {};
  const rejection = parseReviewRejection(req.body?.rejection);
  const validString = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (
    !validString(device_event_id, 128) ||
    !original || typeof original !== 'object' || Array.isArray(original) ||
    !validString(original.url, 2048) ||
    !validString(original.method, 16) ||
    typeof original.body !== 'string' || original.body.length > MAX_REVIEW_FIELD ||
    (queued_at !== undefined && queued_at !== null && typeof queued_at !== 'number') ||
    !rejection.ok
  ) {
    return res.status(400).json({ error: 'Missing or invalid review fields', code: 'INVALID_UNCONFIRMED_SCAN_REVIEW' });
  }

  let pickBatchId: string | null = null;
  try {
    const parsed = JSON.parse(original.body);
    if (parsed && typeof parsed.pick_batch_id === 'string' && parsed.pick_batch_id.length <= 128) {
      pickBatchId = parsed.pick_batch_id;
    }
  } catch {
    pickBatchId = null; // unparsable original is still recorded verbatim
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const marker = crypto.randomUUID();
      await writeAuditLog(trx, {
        shopId,
        operatorId: userId,
        actionType: 'pick_unconfirmed_scan_review',
        entityType: 'pick_batch',
        entityId: pickBatchId ?? 'unknown',
        metadata: {
          review_id: marker,
          device_event_id,
          queued_at: typeof queued_at === 'number' ? queued_at : null,
          outcome: 'unconfirmed',
          original: { url: original.url, method: original.method, body: original.body },
          rejection: rejection.ok ? rejection.value : null,
        },
      });
      const persisted = await trx('operator_audit_log')
        .where({ shop_id: shopId, operator_id: userId, action_type: 'pick_unconfirmed_scan_review' })
        .whereRaw(`metadata::jsonb ->> 'review_id' = ?`, [marker])
        .first('id');
      if (!persisted) throw new Error('UNCONFIRMED_SCAN_REVIEW_NOT_PERSISTED');
    });
    return res.status(201).json({ device_event_id, recorded: true });
  } catch (error) {
    console.error('[WMS_PICK_UNCONFIRMED_SCAN_REVIEW_FAILED]', {
      shopId, userId, error: error instanceof Error ? error.message : error,
    });
    return res.status(500).json({ error: 'The review could not be recorded. The scan is kept on the device.' });
  }
};

// ─────────────────────────────────────────
// PATCH /api/v1/wms/batch/:batchId/assignment   (SF-PICK-ASSIGN-01)
// ─────────────────────────────────────────
// Owner/admin (wms:pick:assign, LOCKED). Body: { assigned_operator_id: number | null }.
// Pending: assign / reassign / null = first one to claim. Picking: only once
// idle for the recovery threshold; custody moves when the assignee claims.
export const httpAssignPickBatch = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const batchId = String(req.params.batchId ?? '');
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });
  const body = req.body ?? {};
  if (!Object.prototype.hasOwnProperty.call(body, 'assigned_operator_id')) {
    return res.status(400).json({ error: 'assigned_operator_id is required (number or null)', code: 'INVALID_PICK_ASSIGNEE' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return assignPickBatch(trx, {
        shopId,
        batchId,
        actingUserId: userId,
        assigneeId: body.assigned_operator_id === null ? null : body.assigned_operator_id,
      });
    });
    dispatchPickNotifications(shopId, result.notifications);
    const { notifications: _notifications, ...batch } = result;
    return res.status(200).json({ batch });
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    console.error('[WMS_PICK_ASSIGN_FAILED]', {
      shopId, userId, batchId, error: error instanceof Error ? error.message : error,
    });
    return res.status(500).json({ error: 'Failed to assign pick batch' });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/custody-ack   (SF-PICK-ASSIGN-01)
// ─────────────────────────────────────────
// The replacement operator confirms they hold the already-picked items before
// any further Pick write is accepted. Body: { pick_claim_generation }.
export const httpAcknowledgePickCustody = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const batchId = String(req.params.batchId ?? '');
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return acknowledgePickCustody(trx, {
        shopId, batchId, userId, generation: req.body?.pick_claim_generation,
      });
    });
    return res.status(200).json({ ...result, custody_ack_required: false });
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    console.error('[WMS_PICK_CUSTODY_ACK_FAILED]', {
      shopId, userId, batchId, error: error instanceof Error ? error.message : error,
    });
    return res.status(500).json({ error: 'Failed to acknowledge custody' });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/pick-complete
// ─────────────────────────────────────────
export const httpCompletePick = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  
  const batchId = String(req.params.batchId);
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // SF-PICK-ASSIGN-01 — completion holds the canonical lifecycle locks and
      // passes the ownership/generation/custody fence; the final write below is
      // guarded on the same owner and generation.
      const locked = await lockPickBatch(trx, shopId, batchId);
      if (!locked) throw new Error('BATCH_NOT_FOUND');
      assertPickWriteOwnership(locked, userId, req.body?.pick_claim_generation);
      const batch = await trx('pick_batches')
        .where({ pick_batch_id: batchId, shop_id: shopId })
        .first('total_line_items');

    /**
     * COMPLETION GUARD
     * ----------------
     * Allocation-backed batches complete by physical reservation task.
     * Legacy batches preserve the existing line-based completion rule.
     */
    const confirmedScans = await trx('pick_scan_log')
      .where({
        shop_id: shopId,
        pick_batch_id: batchId,
        status: 'confirmed',
      })
      .count<{ count: string }>('scan_id as count')
      .first();

    const scannedCount = Number(confirmedScans?.count ?? 0);

    const allocationCountRow =
      await trx('pick_reservation_allocations')
        .where({
          shop_id: shopId,
          pick_batch_id: batchId,
        })
        .count<{ count: string }>('allocation_id as count')
        .first();

    const allocationCount =
      Number(allocationCountRow?.count ?? 0);

    let resolvedCount: number;
    let requiredCount: number;

    if (allocationCount > 0) {
      /**
       * GH-1049 — QUANTITY ACCOUNTING, not "one confirmed scan per allocation".
       *
       * Per allocation:
       *   accounted = confirmed physical quantity
       *             + exception missing quantity (required - found)
       *
       * and completion requires accounted == allocation.quantity, so:
       *   normal      5 = 5 + 0
       *   short_pick  5 = 3 + 2
       *   item_missing 5 = 0 + 5
       *   incomplete  3 != 5   → blocked
       *
       * An unresolved exception does not block Pick completion; it travels
       * with the order and is answered at Pack.
       */
      const unaccounted = await trx('pick_reservation_allocations as pra')
        .leftJoin('pick_scan_log as psl', function () {
          this
            .on('psl.reservation_allocation_id', '=', 'pra.allocation_id')
            .andOnVal('psl.status', 'confirmed');
        })
        .leftJoin('pick_exceptions as pe', function () {
          this
            .on('pe.reservation_allocation_id', '=', 'pra.allocation_id')
            .andOnVal('pe.stage', 'pick');
        })
        .where({
          'pra.shop_id': shopId,
          'pra.pick_batch_id': batchId,
        })
        .whereRaw(`
          COALESCE(psl.quantity_confirmed, 0)
          + COALESCE(pe.quantity_required - pe.quantity_found, 0)
          <> pra.quantity
        `)
        .count<{ count: string }>('pra.allocation_id as count')
        .first();

      const unaccountedCount = Number(unaccounted?.count ?? 0);

      resolvedCount = allocationCount - unaccountedCount;
      requiredCount = allocationCount;
    } else {
      // Legacy batches: exceptions count as deliberately resolved lines.
      const exceptionCount = await trx('pick_exceptions')
        .where({
          shop_id: shopId,
          pick_batch_id: batchId,
        })
        .countDistinct<{ count: string }>(
          'lasyncro_line_item_id as count'
        )
        .first();

      resolvedCount =
        scannedCount + Number(exceptionCount?.count ?? 0);
      requiredCount = batch.total_line_items;
    }

    if (resolvedCount < requiredCount) {
      throw new Error(
        `INCOMPLETE_PICK:${resolvedCount}/${requiredCount}`
      );
    }

      const now = new Date();

      const completed = await trx('pick_batches')
        .where({
          pick_batch_id: batchId,
          shop_id: shopId,
          status: 'picking',
          picked_by: userId,
          pick_claim_generation: locked.pick_claim_generation,
        })
        .update({
          status: 'pick_complete',
          pick_completed_at: now,
          updated_at: now,
        });
      if (completed !== 1) throw new PickOwnershipError('PICK_GENERATION_STALE');

      // Advance order_warehouse_status → picked for all orders in this batch
      await trx('order_warehouse_status')
        .whereIn(
          'lasyncro_order_id',
          trx('pick_batch_orders')
            .where({ pick_batch_id: batchId })
            .select('lasyncro_order_id')
        )
        .where({ status: 'picking' })
        .update({
          status:             'picked',
          picked_at:          now,
          status_updated_at:  now,
          updated_at:         now,
        });

      // Alert supervisors — batch ready for packer
      await fireBatchReadyToPackAlert(trx, { shopId, batchId, isActive: true });

      console.info('[WMS_PICK_COMPLETED]', {
        pick_batch_id: batchId,
        picked_by: userId,
        shopId,
        scannedCount,
      });
    });

    return res.status(200).json({ pick_batch_id: batchId, status: 'pick_complete' });
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    const message = error instanceof Error ? error.message : 'Unknown error';

    if (message === 'BATCH_NOT_FOUND') {
      return res.status(404).json({ error: 'Batch not found' });
    }
    if (message.startsWith('INCOMPLETE_PICK')) {
      const [scanned, total] = message.split(':')[1].split('/');
      return res.status(409).json({
        error: 'Not all line items have been scanned',
        scanned: Number(scanned),
        total: Number(total),
      });
    }

    console.error('[WMS_PICK_COMPLETE_FAILED]', { shopId, userId, batchId, error: message });
    return res.status(500).json({ error: `Pick complete failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/pack/claim
// ─────────────────────────────────────────
export const httpClaimPack = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const batchIdParam = req.params.batchId;
  if (!batchIdParam || Array.isArray(batchIdParam)) {
    return res.status(400).json({ error: 'batchId is required' });
  }
  const batchId = batchIdParam;

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const batch = await trx('pick_batches')
        .where({ pick_batch_id: batchId, shop_id: shopId })
        .select('status', 'packed_by')
        .first();

      if (!batch) throw new Error('BATCH_NOT_FOUND');
      if (batch.status !== 'pick_complete') throw new Error(`BATCH_NOT_CLAIMABLE:${batch.status}`);
      if (batch.packed_by !== null) throw new Error('BATCH_ALREADY_CLAIMED');

      const now = new Date();

      /**
       * PACK-GATE-01 (GH-1086) — the claim is batch-level, the transition is not.
       *
       * Claiming Pack is an operator action, never a commercial authorization
       * event. Only orders that are actually executable move into 'packing';
       * an order held for an unresolved fulfillment deficit keeps its current
       * warehouse state and its batch membership, and simply waits for an
       * owner/admin decision. A batch with no executable Pack work at all is a
       * deliberate business refusal, not a server fault.
       */
      const allBatchOrders = await trx('pick_batch_orders')
        .where({ pick_batch_id: batchId, shop_id: shopId })
        .select('lasyncro_order_id');

      const eligibility = await getBatchPackEligibility(trx, {
        shopId,
        pickBatchId: batchId,
      });

      const batchOrders = allBatchOrders.filter(
        (o: { lasyncro_order_id: string }) =>
          eligibility.get(o.lasyncro_order_id)?.packable === true
      );

      if (batchOrders.length === 0) {
        throw new Error('BATCH_NO_PACKABLE_ORDERS');
      }

      await trx('pick_batches')
        .where({ pick_batch_id: batchId })
        .update({
          status: 'packing',
          packed_by: userId,
          pack_claimed_at: now,
          pack_last_activity_at: now,
          updated_at: now,
        });

      // Transition only Pack-eligible orders in batch → packing
      for (const order of batchOrders) {
        await trx('order_warehouse_status')
          .where({ lasyncro_order_id: order.lasyncro_order_id })
          .update({
            status: 'packing',
            status_updated_at: now,
            updated_at: now,
          });
      }

      // Insert invoice print jobs per order (WM-34)
      // One pending job per order — updated to 'printed' when packer
      // calls GET /orders/:orderId/invoice. Idempotent via onConflict ignore.
      for (const order of batchOrders) {
        const orderRow = await trx('orders')
          .where({ lasyncro_order_id: order.lasyncro_order_id, shop_id: shopId })
          .select('wms_barcode')
          .first();

        if (orderRow?.wms_barcode) {
          await trx('barcode_print_jobs')
            .insert({
              shop_id: shopId,
              lasyncro_order_id: order.lasyncro_order_id,
              lasyncro_variant_id: null,
              quantity: 1,
              barcode_value: orderRow.wms_barcode,
              label_type: 'invoice',
              status: 'pending',
              created_by: userId,
            })
            .onConflict(
              db.raw('(shop_id, lasyncro_order_id) WHERE label_type = \'invoice\'')
            )
            .ignore();
        }
      }

      console.info('[WMS_PACK_CLAIMED]', { pick_batch_id: batchId, packed_by: userId, shopId });
    });

    return res.status(200).json({ pick_batch_id: batchId, status: 'packing' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message === 'BATCH_NOT_FOUND') return res.status(404).json({ error: 'Batch not found' });
    if (message === 'BATCH_ALREADY_CLAIMED') return res.status(409).json({ error: 'Batch already claimed by another packer' });
    if (message.startsWith('BATCH_NOT_CLAIMABLE')) return res.status(409).json({ error: `Batch is not in pick_complete status: ${message.split(':')[1]}` });
    if (message === 'BATCH_NO_PACKABLE_ORDERS') {
      return res.status(409).json({
        error: 'BATCH_NO_PACKABLE_ORDERS',
        message:
          'No order in this batch is authorized for Pack. Resolve the pending ' +
          'pack decisions in Problem Center before claiming.',
      });
    }
    console.error('[WMS_PACK_CLAIM_FAILED]', { shopId, userId, batchId, error: message });
    return res.status(500).json({ error: `Pack claim failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/batch/:batchId/orders
// ─────────────────────────────────────────
export const httpGetBatchOrders = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { batchId } = req.params;
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  try {
    const orders = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Get all orders in batch with their external order id for invoice
      const batchOrders = await trx('pick_batch_orders as pbo')
        .join('orders as o', 'o.lasyncro_order_id', 'pbo.lasyncro_order_id')
        .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .leftJoin('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'o.lasyncro_order_id')
        .where('pbo.pick_batch_id', batchId)
        .select(
          'o.lasyncro_order_id',
          'eim.external_order_id',
          'o.wms_barcode',
          'o.total_price',
          'o.currency',
          'ows.status as warehouse_status',
        );

      // Base logical lines never join directly to many-row scan evidence.
      const orderIds = batchOrders.map((o: { lasyncro_order_id: string }) => o.lasyncro_order_id);
      const eligibility = await getBatchPackEligibility(trx, { shopId, pickBatchId: String(batchId) });
      const lineItems = await trx('order_line_items as oli')
        .leftJoin('products as p', 'p.lasyncro_product_id', 'oli.lasyncro_product_id')
        .whereIn('oli.lasyncro_order_id', orderIds)
        .select(
          'oli.lasyncro_line_item_id',
          'oli.lasyncro_order_id',
          'oli.lasyncro_variant_id',
          'oli.sku',
          trx.raw(`COALESCE(p.title, 'Unknown product') as product_title`),
          trx.raw(`oli.title as variant_title`),
          'oli.quantity',
          trx.raw(`EXISTS (
            SELECT 1 FROM pick_scan_log pskl
            WHERE pskl.shop_id = ? AND pskl.pick_batch_id = ?
              AND pskl.lasyncro_line_item_id = oli.lasyncro_line_item_id
              AND pskl.lasyncro_variant_id = oli.lasyncro_variant_id
              AND pskl.status = 'confirmed' AND pskl.lasyncro_unit_id IS NOT NULL
          ) as has_tracked_unit`, [shopId, batchId])
        );

      return batchOrders.map((order: { lasyncro_order_id: string }) => {
        const progress = eligibility.get(order.lasyncro_order_id);
        return {
          ...order,
          line_items: lineItems
            .filter((li: { lasyncro_order_id: string }) => li.lasyncro_order_id === order.lasyncro_order_id)
            .map((li: { lasyncro_line_item_id: string }) => {
              const line = progress?.lines.find((l) => l.lasyncroLineItemId === li.lasyncro_line_item_id);
              return {
                ...li,
                packed_quantity: line?.packedQuantity ?? 0,
                packable_quantity: line?.packableQuantity ?? 0,
                pack_scanned: progress?.packable === true && !!line &&
                  line.packedQuantity >= line.packableQuantity,
              };
            }),
        };
      });
    });

    return res.status(200).json({ orders });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BATCH_ORDERS_FAILED]', { shopId, batchId, error: message });
    return res.status(500).json({ error: `Failed to fetch batch orders: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/batches/ready-to-pack
// ─────────────────────────────────────────
// Aggregate version of httpGetBatchOrders above — every order sitting in a
// pick_complete batch (picked, no pack claim yet), with the LSU- unit
// barcode to scan per line item. Powers the "X orders ready to be packed"
// summary + expandable list in WMS Operations. Previously there was no
// way to see which barcodes belonged to a ready batch without already
// being mid pack-session — see wms_qa_findings_2026_07_24.md.
export const httpGetReadyToPack = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const orders = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const batchOrders = await trx('pick_batches as pb')
        .join('pick_batch_orders as pbo', 'pbo.pick_batch_id', 'pb.pick_batch_id')
        .join('orders as o', 'o.lasyncro_order_id', 'pbo.lasyncro_order_id')
        .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .where('pb.shop_id', shopId)
        .where('pb.status', 'pick_complete')
        .select(
          'pb.pick_batch_id',
          'o.lasyncro_order_id',
          'eim.external_order_id',
          'o.wms_barcode',
        );

      /**
       * PACK-GATE-01 (GH-1086) — ordinary ready-to-pack work only.
       *
       * An order carrying an unresolved fulfillment deficit with no approved
       * owner/admin decision behind it is not executable Pack work, so it is
       * withheld here. It is NOT removed from pick_batch_orders and NOT added
       * to Blocked Orders — Problem Center stays its canonical visible surface
       * and batch membership stays authoritative.
       */
      const batchIds = [
        ...new Set(batchOrders.map((o: { pick_batch_id: string }) => o.pick_batch_id)),
      ] as string[];

      const eligibleOrderIds = new Set<string>();
      for (const eligibleBatchId of batchIds) {
        const eligibility = await getBatchPackEligibility(trx, {
          shopId,
          pickBatchId: eligibleBatchId,
        });
        for (const [orderId, entry] of eligibility) {
          if (entry.packable) eligibleOrderIds.add(orderId);
        }
      }

      const packableOrders = batchOrders.filter(
        (o: { lasyncro_order_id: string }) => eligibleOrderIds.has(o.lasyncro_order_id)
      );

      const orderIds = packableOrders.map((o: { lasyncro_order_id: string }) => o.lasyncro_order_id);
      if (orderIds.length === 0) return [];

      const lineItems = await trx('order_line_items as oli')
        .leftJoin('products as p', 'p.lasyncro_product_id', 'oli.lasyncro_product_id')
        .leftJoin('pick_scan_log as pskl', (join) => {
          join
            .on('pskl.lasyncro_line_item_id', 'oli.lasyncro_line_item_id')
            .andOnVal('pskl.status', 'confirmed');
        })
        .whereIn('oli.lasyncro_order_id', orderIds)
        .select(
          'oli.lasyncro_line_item_id',
          'oli.lasyncro_order_id',
          'oli.sku',
          trx.raw(`COALESCE(p.title, 'Unknown product') as product_title`),
          trx.raw(`oli.title as variant_title`),
          'oli.quantity',
          'pskl.lasyncro_unit_id as unit_barcode'
        );

      return packableOrders.map((order: { lasyncro_order_id: string }) => ({
        ...order,
        line_items: lineItems.filter((li: { lasyncro_order_id: string }) => li.lasyncro_order_id === order.lasyncro_order_id),
      }));
    });

    return res.status(200).json({ orderCount: orders.length, orders });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_READY_TO_PACK_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to fetch ready-to-pack orders: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/pack/scan
// ─────────────────────────────────────────
export const httpConfirmPackScan = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    pick_batch_id,
    lasyncro_order_id,
    lasyncro_line_item_id,
    lasyncro_variant_id,
    quantity_confirmed,
  } = req.body;

  if (
    !pick_batch_id ||
    !lasyncro_order_id ||
    !lasyncro_line_item_id ||
    !lasyncro_variant_id ||
    typeof quantity_confirmed !== 'number' ||
    quantity_confirmed <= 0
  ) {
    return res.status(400).json({ error: 'Missing or invalid required fields' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return confirmPackScan(trx, {
        pickBatchId: pick_batch_id,
        lasyncroOrderId: lasyncro_order_id,
        lasyncroLineItemId: lasyncro_line_item_id,
        lasyncroVariantId: lasyncro_variant_id,
        quantityConfirmed: quantity_confirmed,
        scannedBy: userId,
        shopId,
      });
    });

    return res.status(201).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';

    /**
     * PACK-GATE-01 (GH-1086) — expected Pack gating is a business outcome and
     * must never reach the client as a 500. The resource exists; its
     * warehouse state or commercial authorization forbids execution, which is
     * exactly 409.
     */
    if (message.startsWith(PACK_ORDER_NOT_AUTHORIZED)) {
      return res.status(409).json({
        error: PACK_ORDER_NOT_AUTHORIZED,
        message:
          'This order is not authorized for Pack. It has an unresolved ' +
          'fulfillment deficit awaiting an owner decision.',
        detail: message.split(':')[1] ?? null,
      });
    }
    if (message.startsWith(PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE)) {
      return res.status(409).json({
        error: PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE,
        message:
          'Pack quantity exceeds the quantity physically picked for this line.',
        detail: message.split(':')[1] ?? null,
      });
    }
    if (message.includes('Batch not in packing status')) {
      return res.status(409).json({ error: 'BATCH_NOT_IN_PACKING', message });
    }
    if (message.includes('already scanned at pack')) {
      return res.status(409).json({ error: 'LINE_ALREADY_PACK_SCANNED', message });
    }
    if (message.includes('Batch owned by different packer')) {
      return res.status(409).json({ error: 'BATCH_NOT_OWNED_BY_PACKER', message });
    }
    if (message.includes('Variant mismatch')) {
      return res.status(409).json({ error: 'PACK_VARIANT_MISMATCH', message });
    }
    if (message.includes('Batch not found') || message.includes('Line item not found in batch')) {
      return res.status(404).json({ error: 'PACK_SCAN_TARGET_NOT_FOUND', message });
    }

    console.error('[WMS_PACK_SCAN_FAILED]', { shopId, userId, error: message });
    return res.status(500).json({ error: `Pack scan failed: ${message}` });
  }
};

// POST /api/v1/wms/pack/free-scan
// ─────────────────────────────────────────
// WEB-PACK-02 — item-centric free-scan pack surface.
//
// Routes by barcode prefix:
//   LSU- → resolve unit → auto-claim batch → confirm pack scan → return order context
//   LSO- → verify all siblings confirmed → ship → auto-complete batch if last order
//
// Sad paths return { error, message } with appropriate HTTP status.
// Auto-claim fires inline on the first LSU- scan for a pick_complete batch.
export const httpPackFreeScan = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { scanned_value, expected_lasyncro_order_id } = req.body;
  if (!scanned_value || typeof scanned_value !== 'string') {
    return res.status(400).json({ error: 'scanned_value required' });
  }

  const contextMismatch = {
    error: 'pack_context_mismatch',
    message: 'This barcode belongs to a different Pack order.',
  };

  // ── LSO- path — invoice barcode → ship confirmation ───────────────────────
  if (scanned_value.startsWith('LSO-')) {
    try {
      const result = await db.transaction(async (trx) => {
        await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
        await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

        const order = await trx('orders as o')
          .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
          .where({ 'o.shop_id': shopId, 'o.wms_barcode': scanned_value })
          .select('o.lasyncro_order_id', 'eim.external_order_id')
          .first();

        if (!order) return { error: 'invoice_not_found', message: 'Invoice barcode not recognised' };

        // Expected context constrains the server-resolved order before any writes.
        if (expected_lasyncro_order_id !== undefined &&
            order.lasyncro_order_id !== expected_lasyncro_order_id) {
          return contextMismatch;
        }

        const batchOrder = await trx('pick_batch_orders as pbo')
          .join('pick_batches as pb', 'pb.pick_batch_id', 'pbo.pick_batch_id')
          .where({ 'pbo.lasyncro_order_id': order.lasyncro_order_id, 'pb.shop_id': shopId, 'pb.status': 'packing' })
          .select('pb.pick_batch_id')
          .first();

        if (!batchOrder) {
          // No active packing batch — check if this order already shipped
          // entirely, which means the invoice scan is a return, not an error.
          const shipStatus = await trx('order_warehouse_status')
            .where({ lasyncro_order_id: order.lasyncro_order_id })
            .select('status')
            .first();
          if (shipStatus?.status === 'shipped' || shipStatus?.status === 'partially_shipped') {
            const jobResult = await resolveOrCreateReturnJobForScan(shopId, order.lasyncro_order_id, userId);
            return { type: 'return', lasyncro_order_id: order.lasyncro_order_id, ...jobResult };
          }
          return { error: 'batch_not_packing', message: 'No active packing batch found for this order' };
        }

        /**
         * PACK AUTHORIZATION GATE (GH-1086 / PACK-GATE-01)
         * ------------------------------------------------
         * Closing the parcel is the moment the order becomes shippable, so
         * authorization is enforced here as well as at the contents scan.
         */
        const closeEligibility = await getOrderPackEligibility(trx, {
          shopId,
          pickBatchId: batchOrder.pick_batch_id,
          lasyncroOrderId: order.lasyncro_order_id,
        });

        if (!closeEligibility || !closeEligibility.packable) {
          return {
            error: 'order_not_pack_authorized',
            message:
              'This order has an unresolved fulfillment deficit and is not ' +
              'authorized for Pack. Resolve the pack decision in Problem Center.',
            lasyncro_order_id: order.lasyncro_order_id,
            eligibility_status: closeEligibility?.status ?? 'not_in_batch',
          };
        }

        /**
         * Closure is measured against the packable ceiling, not the ordered
         * quantity. A full shipment therefore still requires complete physical
         * evidence, while an approved partial shipment closes on exactly what
         * was physically picked — closure never demands an impossible scan for
         * a unit that does not exist.
         */
        if (!closeEligibility.packEvidenceComplete) {
          const outstanding = closeEligibility.lines
            .filter((l) => l.packedQuantity < l.packableQuantity)
            .map((l) => ({
              lasyncro_line_item_id: l.lasyncroLineItemId,
              packed: l.packedQuantity,
              required: l.packableQuantity,
            }));

          return {
            error: 'siblings_incomplete',
            message: 'Not all items in this order have been scanned',
            confirmed: closeEligibility.lines.reduce((n, l) => n + l.packedQuantity, 0),
            total: closeEligibility.lines.reduce((n, l) => n + l.packableQuantity, 0),
            outstanding,
          };
        }

        const packedAt = new Date();

        // The invoice scan closes the physical parcel; carrier handoff ships it later.
        await trx('order_warehouse_status')
          .where({ lasyncro_order_id: order.lasyncro_order_id })
          .update({
            status: 'packed',
            packed_at: packedAt,
            status_updated_at: packedAt,
            updated_at: packedAt,
          });

        // Complete the pack batch only after every order has had its invoice scanned.
        const unpackedCount = await trx('order_warehouse_status as ows')
          .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'ows.lasyncro_order_id')
          .where({ 'pbo.pick_batch_id': batchOrder.pick_batch_id })
          .whereNotIn('ows.status', ['packed', 'shipped', 'partially_shipped'])
          .count<{ count: string }>('ows.lasyncro_order_id as count')
          .first();

        const batchComplete = Number(unpackedCount?.count ?? 0) === 0;

        if (batchComplete) {
          await trx('pick_batches')
            .where({ pick_batch_id: batchOrder.pick_batch_id })
            .update({
              status: 'pack_complete',
              pack_completed_at: packedAt,
              updated_at: packedAt,
            });

          console.info('[WMS_FREE_SCAN_BATCH_PACK_COMPLETE]', {
            pick_batch_id: batchOrder.pick_batch_id,
            shopId,
          });
        }

        console.info('[WMS_FREE_SCAN_PACKED]', {
          lasyncro_order_id: order.lasyncro_order_id,
          pick_batch_id: batchOrder.pick_batch_id,
          batch_complete: batchComplete,
          shopId,
          userId,
        });

        return {
          type: 'packed',
          lasyncro_order_id: order.lasyncro_order_id,
          external_order_id: order.external_order_id,
          pick_batch_id: batchOrder.pick_batch_id,
          batch_complete: batchComplete,
        };
      });

      if ('error' in result) {
        const statusMap: Record<string, number> = {
          pack_context_mismatch: 409,
          invoice_not_found: 404,
          batch_not_packing: 409,
          siblings_incomplete: 409,
          order_not_pack_authorized: 409,
        };
        return res.status(statusMap[result.error as string] ?? 500).json(result);
      }

      return res.status(200).json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('[WMS_FREE_SCAN_LSO_FAILED]', { shopId, userId, scanned_value, error: message });
      return res.status(500).json({ error: `Invoice scan failed: ${message}` });
    }
  }

  // ── LSU- path — unit barcode → resolve + auto-claim + confirm pack scan ────
  if (scanned_value.startsWith('LSU-')) {
    try {
      const result = await db.transaction(async (trx) => {
        await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

        // 1. Resolve unit
        const unit = await trx('inventory_units')
          .where({ shop_id: shopId, lasyncro_unit_id: scanned_value })
          .select('lasyncro_unit_id', 'lasyncro_variant_id', 'status')
          .first();

        if (!unit) return { error: 'unit_not_found', message: 'Unit barcode not recognised' };
        if (unit.status === 'shipped') {
          // Already left the building — this scan is a return, not a
          // duplicate pack. Fold into the same free-scan surface rather
          // than sending the operator to a separate screen.
          const pickLogForReturn = await trx('pick_scan_log')
            .where({ shop_id: shopId, lasyncro_unit_id: scanned_value, status: 'confirmed' })
            .select('lasyncro_line_item_id')
            .first();
          const lineItemForReturn = pickLogForReturn
            ? await trx('order_line_items')
                .where({ lasyncro_line_item_id: pickLogForReturn.lasyncro_line_item_id })
                .select('lasyncro_order_id')
                .first()
            : null;
          if (!lineItemForReturn) {
            return { error: 'return_order_unresolved', message: 'Item is shipped but its order could not be resolved for return intake' };
          }
          if (expected_lasyncro_order_id !== undefined &&
              lineItemForReturn.lasyncro_order_id !== expected_lasyncro_order_id) {
            return contextMismatch;
          }
          const jobResult = await resolveOrCreateReturnJobForScan(shopId, lineItemForReturn.lasyncro_order_id, userId);
          return { type: 'return', lasyncro_order_id: lineItemForReturn.lasyncro_order_id, ...jobResult };
        }
        if (unit.status === 'packed') {
          return { error: 'already_packed', message: 'Unit is already packed' };
        }
        if (unit.status !== 'picked') {
          return { error: 'not_picked', message: `Unit cannot be packed — current status: ${unit.status}` };
        }

        // 2. Resolve exact unit ownership through the Pick action's child lineage.
        const pickLog = await trx('pick_scan_unit_lineage as pul')
          .join('pick_scan_log as psl', function () {
            this.on('psl.scan_id', '=', 'pul.scan_id').andOn('psl.shop_id', '=', 'pul.shop_id');
          })
          .where({ 'pul.shop_id': shopId, 'pul.lasyncro_unit_id': scanned_value,
            'psl.lasyncro_variant_id': unit.lasyncro_variant_id, 'psl.status': 'confirmed' })
          .select('psl.lasyncro_line_item_id', 'psl.pick_batch_id')
          .first();

        if (!pickLog) {
          return { error: 'no_pick_record', message: 'No confirmed pick record found for this unit' };
        }

        // 3. Verify batch is packable
        const batch = await trx('pick_batches')
          .where({ pick_batch_id: pickLog.pick_batch_id, shop_id: shopId })
          .select('status', 'packed_by')
          .first();

        if (!batch) return { error: 'batch_not_found', message: 'Pick batch not found' };
        if (!['pick_complete', 'packing'].includes(batch.status)) {
          return { error: 'batch_not_ready', message: `Batch not ready for packing — status: ${batch.status}` };
        }

        // 4. Resolve lasyncro_order_id from line item
        const lineItemRow = await trx('order_line_items')
          .where({ lasyncro_line_item_id: pickLog.lasyncro_line_item_id })
          .select('lasyncro_order_id')
          .first();

        if (!lineItemRow) return { error: 'line_item_not_found', message: 'Line item not found' };
        const lasyncroOrderId: string = lineItemRow.lasyncro_order_id;

        // Reject cross-order scans before authorization, auto-claim or Pack writes.
        if (expected_lasyncro_order_id !== undefined &&
            lasyncroOrderId !== expected_lasyncro_order_id) {
          return contextMismatch;
        }

        /**
         * 4b. PACK AUTHORIZATION GATE (GH-1086 / PACK-GATE-01)
         * ----------------------------------------------------
         * Evaluated BEFORE auto-claim, deliberately. Scanning a unit that
         * belongs to a held order must not drag the entire batch — including
         * every healthy sibling order — into 'packing'. The scan fails closed
         * with zero mutations and the batch stays exactly as it was.
         */
        const batchEligibility = await getBatchPackEligibility(trx, {
          shopId,
          pickBatchId: pickLog.pick_batch_id,
        });
        const orderEligibility = batchEligibility.get(lasyncroOrderId);

        if (!orderEligibility || !orderEligibility.packable) {
          return {
            error: 'order_not_pack_authorized',
            message:
              'This order has an unresolved fulfillment deficit and is not ' +
              'authorized for Pack. Resolve the pack decision in Problem Center.',
            lasyncro_order_id: lasyncroOrderId,
            eligibility_status: orderEligibility?.status ?? 'not_in_batch',
          };
        }

        // 5. Auto-claim batch on first LSU- scan (batch was pick_complete)
        const now = new Date();
        const autoClaimed = batch.status === 'pick_complete';

        if (autoClaimed) {
          await trx('pick_batches')
            .where({ pick_batch_id: pickLog.pick_batch_id })
            .update({
              status: 'packing',
              packed_by: userId,
              pack_claimed_at: now,
              pack_last_activity_at: now,
              updated_at: now,
            });

          // Only Pack-eligible orders enter 'packing'. Held orders stay
          // attached to the batch and untouched.
          const batchOrders = (
            await trx('pick_batch_orders')
              .where({ pick_batch_id: pickLog.pick_batch_id, shop_id: shopId })
              .select('lasyncro_order_id')
          ).filter(
            (o: { lasyncro_order_id: string }) =>
              batchEligibility.get(o.lasyncro_order_id)?.packable === true
          );

          for (const o of batchOrders) {
            await trx('order_warehouse_status')
              .where({ lasyncro_order_id: o.lasyncro_order_id })
              .update({ status: 'packing', status_updated_at: now, updated_at: now });

            const orderRow = await trx('orders')
              .where({ lasyncro_order_id: o.lasyncro_order_id, shop_id: shopId })
              .select('wms_barcode')
              .first();

            if (orderRow?.wms_barcode) {
              await trx('barcode_print_jobs')
                .insert({
                  shop_id: shopId,
                  lasyncro_order_id: o.lasyncro_order_id,
                  lasyncro_variant_id: null,
                  quantity: 1,
                  barcode_value: orderRow.wms_barcode,
                  label_type: 'invoice',
                  status: 'pending',
                  created_by: userId,
                })
                .onConflict(db.raw(`(shop_id, lasyncro_order_id) WHERE label_type = 'invoice'`))
                .ignore();
            }
          }

          console.info('[WMS_FREE_SCAN_BATCH_AUTOCLAIMED]', {
            pick_batch_id: pickLog.pick_batch_id,
            userId,
            shopId,
          });
        }

        // 6. Confirm pack scan for this unit
        const packScanResult = await confirmPackScan(trx, {
          pickBatchId: pickLog.pick_batch_id,
          lasyncroOrderId,
          lasyncroLineItemId: pickLog.lasyncro_line_item_id,
          lasyncroVariantId: unit.lasyncro_variant_id,
          lasyncroUnitId: unit.lasyncro_unit_id,
          quantityConfirmed: 1,
          scannedBy: userId,
          shopId,
        });

        const progress = await getOrderPackEligibility(trx, {
          shopId, pickBatchId: pickLog.pick_batch_id, lasyncroOrderId,
        });

        // 7. Fetch variant + order + all line items with pack scan status
        const [variant, order, lineItems, trackingRow] = await Promise.all([
          trx('variants')
            .where({ lasyncro_variant_id: unit.lasyncro_variant_id, shop_id: shopId })
            .select('title as variant_title', 'sku', 'image_url')
            .first(),

          trx('orders as o')
            .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
            .where({ 'o.lasyncro_order_id': lasyncroOrderId, 'o.shop_id': shopId })
            .select(
              'o.lasyncro_order_id',
              'eim.external_order_id',
              'o.wms_barcode',
              'o.total_price',
              'o.currency',
              'o.shipping_name',
              'o.shipping_address1',
              'o.shipping_city',
              'o.shipping_zip',
              'o.shipping_country_code',
            )
            .first(),

          trx('order_line_items as oli')
            .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
            .where({ 'oli.lasyncro_order_id': lasyncroOrderId })
            .select(
              'oli.lasyncro_line_item_id',
              'oli.lasyncro_variant_id',
              'oli.title as product_title',
              'oli.quantity',
              'v.image_url',
              'v.sku',
              trx.raw(`EXISTS (
                SELECT 1 FROM pick_scan_log pskl
                WHERE pskl.shop_id = ? AND pskl.pick_batch_id = ?
                  AND pskl.lasyncro_line_item_id = oli.lasyncro_line_item_id
                  AND pskl.lasyncro_variant_id = oli.lasyncro_variant_id
                  AND pskl.status = 'confirmed' AND pskl.lasyncro_unit_id IS NOT NULL
              ) as has_tracked_unit`, [shopId, pickLog.pick_batch_id]),
            ),

          trx('order_shipment_tracking')
            .where({ lasyncro_order_id: lasyncroOrderId, shop_id: shopId })
            .select('id')
            .first(),
        ]);

        console.info('[WMS_FREE_SCAN_UNIT_CONFIRMED]', {
          lasyncro_unit_id: unit.lasyncro_unit_id,
          lasyncro_order_id: lasyncroOrderId,
          pick_batch_id: pickLog.pick_batch_id,
          order_complete: packScanResult.order_complete,
          shopId,
          userId,
        });

        return {
          type: 'unit_resolved',
          pick_batch_id: pickLog.pick_batch_id,
          lasyncro_unit_id: unit.lasyncro_unit_id,
          lasyncro_order_id: lasyncroOrderId,
          order_complete: packScanResult.order_complete,
          auto_claimed: autoClaimed,
          has_carrier_label: !!trackingRow,
          variant,
          order,
          line_items: lineItems.map((li: { lasyncro_line_item_id: string }) => {
            const line = progress?.lines.find((l) => l.lasyncroLineItemId === li.lasyncro_line_item_id);
            return {
              ...li,
              packed_quantity: line?.packedQuantity ?? 0,
              packable_quantity: line?.packableQuantity ?? 0,
              pack_scanned: progress?.packable === true && !!line &&
                line.packedQuantity >= line.packableQuantity,
            };
          }),
        };
      });

      if ('error' in result) {
        const statusMap: Record<string, number> = {
          pack_context_mismatch: 409,
          unit_not_found: 404,
          not_picked: 409,
          already_packed: 409,
          no_pick_record: 409,
          batch_not_found: 404,
          batch_not_ready: 409,
          line_item_not_found: 500,
          order_not_pack_authorized: 409,
        };
        return res.status(statusMap[result.error as string] ?? 500).json(result);
      }

      return res.status(200).json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('[WMS_FREE_SCAN_LSU_FAILED]', { shopId, userId, scanned_value, error: message });
      return res.status(500).json({ error: `Unit scan failed: ${message}` });
    }
  }

  // ── Unknown prefix ─────────────────────────────────────────────────────────
  return res.status(400).json({
    error: 'unrecognised_barcode',
    message: 'Barcode prefix not recognised. Expected LSU- or LSO-.',
  });
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/pack-complete
// ─────────────────────────────────────────
export const httpCompletePack = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const batchId = String(req.params.batchId);
  if (!batchId) return res.status(400).json({ error: 'batchId is required' });

  let billableCount = 0;
  let billingUsageNotification: BillingUsageNotificationIntent | null = null;

  let pendingOverageEvent: {
    billingProvider: 'stripe' | 'shopify';
    overageUnits: number;
    idempotencyKey: string;
    tier: 'core' | 'growth' | 'scale';
    includedAllowance: number;
    currentBefore: number;
    projectedAfter: number;
    usagePeriodId: number;
    stripeCustomerId?: string;
    shopGid?: string;
  } | null = null;

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const batch = await trx('pick_batches')
        .where({ pick_batch_id: batchId, shop_id: shopId })
        .select('status', 'packed_by', 'total_units')
        .forUpdate()
        .first();

      if (!batch) throw new Error('BATCH_NOT_FOUND');
      if (batch.status !== 'packing') {
        throw new Error(`BATCH_NOT_IN_PACKING:${batch.status}`);
      }
      if (batch.packed_by !== userId) {
        throw new Error('BATCH_NOT_OWNED_BY_PACKER');
      }

      /**
       * PACK-GATE-01 (GH-1086) — a batch may not be declared complete while
       * any member order is still held or awaiting a commercial decision for
       * an unresolved fulfillment deficit.
       *
       * This is asserted explicitly rather than left to the packing-evidence
       * count below: a held order must block completion because it is
       * unauthorized, not merely because it happens to be unscanned. Healthy
       * orders keep completing their own Pack work while the batch stays open.
       */
      const completionEligibility = await getBatchPackEligibility(trx, {
        shopId,
        pickBatchId: batchId,
      });

      const heldOrders = [...completionEligibility.values()].filter(
        isHeldForFulfillmentDeficit
      );

      if (heldOrders.length > 0) {
        throw new Error(
          `BATCH_HAS_UNAUTHORIZED_ORDERS:${heldOrders
            .map((o) => o.lasyncroOrderId)
            .join(',')}`
        );
      }

      // PACK-COMPLETE-GUARD-01: contents scans plus parcel closure are the
      // existing packing evidence. Start from batch membership so missing
      // status/line/scan rows cannot disappear through an inner join.
      const packingEvidence = await trx.raw(`
        SELECT COUNT(*) AS order_count,
          COUNT(*) FILTER (WHERE
            ows.pick_batch_id = pbo.pick_batch_id
            AND ows.status IN ('packed', 'shipped', 'partially_shipped')
            AND EXISTS (
              SELECT 1 FROM order_line_items oli
              WHERE oli.lasyncro_order_id = pbo.lasyncro_order_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM order_line_items oli
              WHERE oli.lasyncro_order_id = pbo.lasyncro_order_id
                AND (oli.quantity <= 0 OR NOT EXISTS (
                  SELECT 1 FROM pack_scan_log psl
                  WHERE psl.shop_id = pbo.shop_id
                    AND psl.pick_batch_id = pbo.pick_batch_id
                    AND psl.lasyncro_order_id = oli.lasyncro_order_id
                    AND psl.lasyncro_line_item_id = oli.lasyncro_line_item_id
                    AND psl.lasyncro_variant_id = oli.lasyncro_variant_id
                    AND psl.status = 'confirmed'
                    AND psl.quantity_confirmed >= oli.quantity
                ))
            )
          ) AS complete_order_count
        FROM pick_batch_orders pbo
        LEFT JOIN order_warehouse_status ows
          ON ows.lasyncro_order_id = pbo.lasyncro_order_id
        WHERE pbo.shop_id = ? AND pbo.pick_batch_id = ?
      `, [shopId, batchId]);
      const { order_count, complete_order_count } = packingEvidence.rows[0];
      if (Number(order_count) === 0 || Number(complete_order_count) !== Number(order_count)) {
        throw new Error('BATCH_PACKING_INCOMPLETE');
      }

      // --- Usage metering + Starter execution cap (MON-11 / MON-PPO-03) ---
      // Count non-cancelled orders before mutating the batch. Commercial
      // limits restrict WMS execution, never Shopify order ingestion.
      const billableOrders = await trx('pick_batch_orders as pbo')
        .join(
          'order_fulfillment_status as ofs',
          'pbo.lasyncro_order_id',
          'ofs.lasyncro_order_id'
        )
        .where({
          'pbo.pick_batch_id': batchId,
          'pbo.shop_id': shopId,
        })
        .whereNot('ofs.status', 'cancelled')
        .count<[{ count: string }]>('pbo.lasyncro_order_id as count')
        .first();

      billableCount = parseInt(billableOrders?.count ?? '0', 10);

      let usagePeriodId: number | null = null;

      if (billableCount > 0) {
        /**
         * getOrRotateOpenUsagePeriod takes the shop-scoped transaction
         * advisory lock. FOR UPDATE additionally pins the exact usage row
         * used for the cap decision until this transaction commits.
         */
        const usagePeriod = await getOrRotateOpenUsagePeriod(trx, shopId);
        usagePeriodId = usagePeriod.id;

        const usageRow = await trx('shop_usage_metrics')
          .where({
            id: usagePeriod.id,
            shop_id: shopId,
          })
          .whereNull('period_ends_at')
          .forUpdate()
          .first('shipped_orders');

        if (!usageRow) {
          throw new Error('OPEN_USAGE_PERIOD_NOT_FOUND');
        }

        const subscription = await trx('shop_subscriptions')
          .where({ shop_id: shopId })
          .first(
            'tier',
            'billing_provider',
            'stripe_customer_id'
          );

        const rawTier = subscription?.tier ?? 'starter';
        const tier = isValidTier(rawTier) ? rawTier : 'starter';

        /**
         * MON-REM-01B-2
         * ----------------
         * Commercial usage is measured by completed WMS orders.
         *
         * Starter:
         * - warehouse.operations is Core+ at the route boundary;
         * - this controller cap remains a defensive compatibility guard.
         *
         * Core / Growth / Scale:
         * - each tier has a finite included processed-order allowance;
         * - crossing that allowance never blocks active warehouse execution;
         * - newly over-allowance units create one immutable billing/overage
         *   event atomically with usage increment + pack-complete;
         * - Stripe/Shopify identity gaps are deferred to durable asynchronous
         *   delivery rather than rolling back fulfillment;
         * - unsupported billing-provider configuration still fails closed.
         */
        const currentShipped = Number(usageRow.shipped_orders ?? 0);
        const projectedShipped = currentShipped + billableCount;

        if (tier === 'starter') {
          const { shippedOrderCap } = getTierConfig('starter');

          if (projectedShipped > shippedOrderCap) {
            throw new ShippedOrderCapReachedError({
              current: currentShipped,
              batchOrders: billableCount,
              limit: shippedOrderCap,
              tier: 'starter',
              ppoAvailable: false,
            });
          }
        }

        if (tier === 'core' || tier === 'growth' || tier === 'scale') {
          const { shippedOrderCap } = getTierConfig(tier);

          const alreadyOverBefore = Math.max(
            0,
            currentShipped - shippedOrderCap
          );
          const nowOver = Math.max(
            0,
            projectedShipped - shippedOrderCap
          );
          const overageUnits = nowOver - alreadyOverBefore;

          if (overageUnits > 0) {
            const provider = subscription?.billing_provider;

            const idempotencyKey =
              `ov_${shopId}_` +
              crypto
                .createHash('sha256')
                .update(`${usagePeriod.id}:${batchId}`)
                .digest('hex')
                .slice(0, 32);

            if (provider === 'stripe') {
              const stripeCustomerId = subscription?.stripe_customer_id;

              pendingOverageEvent = {
                billingProvider: 'stripe',
                overageUnits,
                idempotencyKey,
                tier,
                includedAllowance: shippedOrderCap,
                currentBefore: currentShipped,
                projectedAfter: projectedShipped,
                usagePeriodId: usagePeriod.id,
                stripeCustomerId: stripeCustomerId ?? undefined,
              };
            } else if (provider === 'shopify') {
              const installation = await trx('shopify_app_installations')
                .where({ shop_id: shopId })
                .whereNull('uninstalled_at')
                .first('shop_gid');

              pendingOverageEvent = {
                billingProvider: 'shopify',
                overageUnits,
                idempotencyKey,
                tier,
                includedAllowance: shippedOrderCap,
                currentBefore: currentShipped,
                projectedAfter: projectedShipped,
                usagePeriodId: usagePeriod.id,
                shopGid: installation?.shop_gid ?? undefined,
              };
            } else {
              throw new OverageBillingUnavailableError({
                tier,
                billingProvider: provider ?? null,
              });
            }
          }
        }

        billingUsageNotification = await persistBillingUsageThresholdAlert(trx, {
          shopId,
          tier,
          usagePeriodId: usagePeriod.id,
          previousProcessed: currentShipped,
          projectedProcessed: projectedShipped,
        });
      }

      // Only mutate fulfillment state after commercial eligibility succeeds.
      const now = new Date();

      await trx('pick_batches')
        .where({ pick_batch_id: batchId })
        .update({
          status: 'pack_complete',
          pack_completed_at: now,
          updated_at: now,
        });

      if (billableCount > 0 && usagePeriodId !== null) {
        const updated = await trx('shop_usage_metrics')
          .where({
            id: usagePeriodId,
            shop_id: shopId,
          })
          .whereNull('period_ends_at')
          .increment('shipped_orders', billableCount);

        if (updated === 0) {
          throw new Error('OPEN_USAGE_PERIOD_CHANGED');
        }

        console.info('[WMS_PACK_COMPLETE][USAGE] shipped_orders incremented', {
          shopId,
          batchId,
          billableCount,
          usagePeriodId,
        });
      }

      /**
       * MON-ALLOW-04
       * Durable commercial side effect.
       *
       * The billing event is inserted in the SAME transaction as pack-complete
       * and usage increment. The existing domain-event trigger creates exactly
       * one domain_event_outbox row. Provider delivery happens asynchronously.
       */
      if (pendingOverageEvent) {
        const payload = {
          billing_provider: pendingOverageEvent.billingProvider,
          overage_units: pendingOverageEvent.overageUnits,
          idempotency_key: pendingOverageEvent.idempotencyKey,
          tier: pendingOverageEvent.tier,
          included_allowance: pendingOverageEvent.includedAllowance,
          current_before: pendingOverageEvent.currentBefore,
          projected_after: pendingOverageEvent.projectedAfter,
          usage_period_id: pendingOverageEvent.usagePeriodId,
          batch_id: batchId,
          ...(pendingOverageEvent.stripeCustomerId
            ? { stripe_customer_id: pendingOverageEvent.stripeCustomerId }
            : {}),
          ...(pendingOverageEvent.shopGid
            ? { shop_gid: pendingOverageEvent.shopGid }
            : {}),
        };

        await trx('domain_events').insert({
          shop_id: shopId,
          event_type: 'billing/overage',
          event_payload: payload,
          event_time: now,
          event_version: 1,
        });

        console.info('[WMS_PACK_COMPLETE][OVERAGE_EVENT_RECORDED]', {
          shopId,
          batchId,
          tier: pendingOverageEvent.tier,
          billingProvider: pendingOverageEvent.billingProvider,
          overageUnits: pendingOverageEvent.overageUnits,
          idempotencyKey: pendingOverageEvent.idempotencyKey,
        });
      }

      // Alert supervisors — batch ready to ship
      await fireBatchReadyToShipAlert(trx, {
        shopId,
        batchId,
        isActive: true,
      });

      console.info('[WMS_PACK_COMPLETED]', {
        pick_batch_id: batchId,
        packed_by: userId,
        shopId,
      });
    });

    const notification =
      billingUsageNotification as BillingUsageNotificationIntent | null;

    if (notification) {
      void dispatchNotification({
        shopId,
        broadcastToRole: 'owner',
        payload: {
          title: notification.title,
          body: notification.body,
          data: {
            route: notification.route,
            alert_type: 'billing_usage_threshold',
          },
        },
      }).catch((err) => {
        console.error('[WMS_PACK_COMPLETE][BILLING_USAGE_NOTIFICATION_FAILED]', {
          shopId,
          batchId,
          err: err instanceof Error ? err.message : String(err),
        });
      });
    }

    return res.status(200).json({
      pick_batch_id: batchId,
      status: 'pack_complete',
    });
  } catch (error) {
    if (error instanceof ShippedOrderCapReachedError) {
      return res.status(403).json({
        error: 'SHIPPED_ORDER_CAP_REACHED',
        message: 'Your Starter plan includes 50 fulfilled orders per month. Upgrade to continue fulfilling orders.',
        current: error.details.current,
        batch_orders: error.details.batchOrders,
        limit: error.details.limit,
        tier: error.details.tier,
        ppo_available: error.details.ppoAvailable,
      });
    }

    if (error instanceof OverageBillingUnavailableError) {
      return res.status(409).json({
        error: 'OVERAGE_BILLING_UNAVAILABLE',
        message:
          'Usage billing is not configured for a supported provider. No fulfillment was completed.',
        tier: error.details.tier,
        billing_provider: error.details.billingProvider,
      });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';

    if (message === 'BATCH_PACKING_INCOMPLETE') {
      return res.status(409).json({ error: 'BATCH_PACKING_INCOMPLETE' });
    }
    if (message.startsWith('BATCH_HAS_UNAUTHORIZED_ORDERS')) {
      return res.status(409).json({
        error: 'BATCH_HAS_UNAUTHORIZED_ORDERS',
        message:
          'This batch still contains an order held for an unresolved ' +
          'fulfillment deficit. Resolve its pack decision before completing.',
        lasyncro_order_ids: (message.split(':')[1] ?? '').split(',').filter(Boolean),
      });
    }

    if (message === 'BATCH_NOT_FOUND') {
      return res.status(404).json({ error: 'Batch not found' });
    }

    if (message === 'BATCH_NOT_OWNED_BY_PACKER') {
      return res.status(403).json({
        error: 'Batch not owned by this packer',
      });
    }

    if (message.startsWith('BATCH_NOT_IN_PACKING')) {
      return res.status(409).json({
        error: `Batch is not in packing status: ${message.split(':')[1]}`,
      });
    }

    console.error('[WMS_PACK_COMPLETE_FAILED]', {
      shopId,
      userId,
      batchId,
      error: message,
    });

    return res.status(500).json({
      error: `Pack complete failed: ${message}`,
    });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/ship
// ─────────────────────────────────────────
export const httpConfirmShipment = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { batchId } = req.params;
  const { lasyncro_order_id, partial_shipment } = req.body;

  if (!batchId) return res.status(400).json({ error: 'batchId is required' });
  if (!lasyncro_order_id) return res.status(400).json({ error: 'lasyncro_order_id is required' });

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

      // Verify order belongs to this batch
      const batchOrder = await trx('pick_batch_orders')
        .where({
          pick_batch_id: batchId,
          lasyncro_order_id,
        })
        .first();

      if (!batchOrder) {
        throw new Error('ORDER_NOT_IN_BATCH');
      }

      await confirmShipment(trx, {
        lasyncroOrderId: lasyncro_order_id,
        shopId,
        partialShipment: partial_shipment === true,
        shippedAt: new Date(),
      });

      console.info('[WMS_SHIPMENT_CONFIRMED]', {
        batchId,
        lasyncro_order_id,
        shopId,
        confirmedBy: userId,
        partial_shipment,
      });
    });

    return res.status(200).json({
      lasyncro_order_id,
      status: partial_shipment ? 'partially_shipped' : 'shipped',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message === 'ORDER_NOT_IN_BATCH') {
      return res.status(404).json({ error: 'Order not found in this batch' });
    }
    console.error('[WMS_SHIPMENT_CONFIRM_FAILED]', { shopId, userId, batchId, error: message });
    return res.status(500).json({ error: `Shipment confirmation failed: ${message}` });
  }
};

// STOW-LEGACY-LINEAGE-01 — one stable operational error/status shared by the
// claim, assignment, and location routes for a legacy inbound Stow task
// missing Receive lineage. Factual, no internal detail; 409 (a state/
// precondition conflict), never 500.
const STOW_INBOUND_LINEAGE_ERROR_CODE = 'STOW_INBOUND_RECEIVE_LINE_REQUIRED';
const STOW_INBOUND_LINEAGE_ERROR_MESSAGE =
  'This inbound Stow task is missing Receive lineage and cannot be executed.';

function respondStowInboundLineageRequired(res: Response) {
  return res.status(409).json({
    error: STOW_INBOUND_LINEAGE_ERROR_MESSAGE,
    code: STOW_INBOUND_LINEAGE_ERROR_CODE,
  });
}

// ─────────────────────────────────────────
// GET /api/v1/wms/stow-tasks
// ─────────────────────────────────────────
export const httpGetStowTasks = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const tasks = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return trx('stow_tasks as st')
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'st.lasyncro_variant_id')
        .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
        .leftJoin('users as au', 'au.id', 'st.assigned_operator_id')
        .where('st.shop_id', shopId)
        .whereIn('st.status', ['pending', 'in_progress'])
        // STOW-LEGACY-LINEAGE-01 — the canonical rule is
        // trigger='inbound_stock' MUST imply receive_job_line_id IS NOT
        // NULL. Legacy inbound rows written before that lineage was
        // required may still exist for historical/audit purposes, but this
        // endpoint is the active EXECUTION projection: an inbound row
        // without lineage can never be claimed, assigned, located, or
        // confirmed (see claimStowTask/assignStowTask/httpAssignStowLocation
        // /confirmStow), so it must never be offered as executable work in
        // the first place. Grouped OR form so a non-inbound task (which
        // legitimately has receive_job_line_id = NULL) can never be
        // accidentally excluded by this predicate.
        .where((qb) =>
          qb
            .whereNot('st.trigger', 'inbound_stock')
            .orWhereNotNull('st.receive_job_line_id')
        )
        .orderBy('st.created_at', 'asc')
        .select(
          'st.stow_task_id',
          'st.lasyncro_variant_id',
          'st.quantity',

          // STOW-SPLIT-01 — active tasks must expose persisted progress so a resumed
          // or hot-refreshed scanner reconstructs remaining work from database truth
          // rather than assuming the full task quantity is still outstanding.
          'st.quantity_placed',
          'st.quantity_excepted',
          trx.raw('?::boolean as quarantine_enabled', [isProblemBinQuarantineEnabled()]),

          'st.location_code',
          'st.status',
          'st.trigger',
          'st.pick_batch_id',
          'st.assigned_operator_id',
          'st.claimed_by',
          'st.claimed_at',
          'st.created_at',
          trx.raw(`COALESCE(au.first_name || ' ' || COALESCE(au.last_name, ''), au.email) as assigned_operator_name`),
          'v.title as variant_title',
          'v.sku',
          'v.image_url',
          'p.title as product_title',
          // SF-STOW-UX-REFINEMENT-01 — the merchant's external product barcode,
          // exposed only when a Stow scan of it would place THIS variant. Each
          // clause mirrors a step that would otherwise intercept or redirect
          // the scan, so the UI never shows a barcode the session would reject:
          //   - the scanner trims input and the resolver matches exactly, so a
          //     padded stored value can never be scanned;
          //   - LSU-/LSO-/LSP- are reserved and resolved before variants.barcode;
          //   - an item-phase scan matching a location is a bin switch;
          //   - shop_wms_settings.legacy_barcode_fallback_enabled = false rejects
          //     it (no settings row means enabled, as in the resolver);
          //   - external_product_identity_map.barcode is consulted first, so any
          //     row for the value must name this variant;
          //   - variants.barcode lookup takes the first match, so the value must
          //     be unique to this variant within the shop.
          // Read-only and display-only: it never generates or alters identity.
          trx.raw(`
            CASE
              WHEN NULLIF(BTRIM(v.barcode), '') IS NULL THEN NULL
              WHEN v.barcode <> BTRIM(v.barcode) THEN NULL
              WHEN v.barcode LIKE 'LSU-%' OR v.barcode LIKE 'LSO-%' OR v.barcode LIKE 'LSP-%' THEN NULL
              WHEN EXISTS (
                SELECT 1 FROM warehouse_locations wl
                 WHERE wl.shop_id = st.shop_id
                   AND (wl.barcode = v.barcode OR wl.location_code = v.barcode)
              ) THEN NULL
              WHEN EXISTS (
                SELECT 1 FROM shop_wms_settings sws
                 WHERE sws.shop_id = st.shop_id
                   AND sws.legacy_barcode_fallback_enabled = false
              ) THEN NULL
              WHEN EXISTS (
                SELECT 1 FROM external_product_identity_map m
                 WHERE m.shop_id = st.shop_id
                   AND m.barcode = v.barcode
                   AND m.lasyncro_variant_id IS DISTINCT FROM v.lasyncro_variant_id
              ) THEN NULL
              WHEN EXISTS (
                SELECT 1 FROM variants v2
                 WHERE v2.shop_id = st.shop_id
                   AND v2.barcode = v.barcode
                   AND v2.lasyncro_variant_id <> v.lasyncro_variant_id
              ) THEN NULL
              ELSE v.barcode
            END AS barcode
          `),
          // INV-BLOCK-10b-LSU-01 — unit_ids must reflect the task's trigger.
          //
          // Inbound stow consumes freshly received units, so 'received' is
          // correct there. Cancellation recovery (order_cancelled_mid_pick)
          // recovers one SPECIFIC physical unit that was already picked: its
          // status is 'picked' and current_location_code is NULL because pick
          // nulls it. Filtering on 'received' returned NULL unit_ids for that
          // task, so the UI had no expected-LSU set to validate against and
          // forwarded whichever sibling the generic barcode resolver picked.
          //
          // Predicate mirrors the authoritative guard in
          // stow.service.ts confirmStow (picked + NULL location). Kept in SQL
          // rather than widening barcodeResolution.service.ts, which is shared
          // by receive and pick and must not surface picked units globally.
          //
          // STOW-LEGACY-LINEAGE-01 — inbound_stock must scope candidate units
          // to the EXACT Receive line that owns the task
          // (inventory_units.receive_job_line_id = st.receive_job_line_id),
          // not merely "any received unit of this variant, shop-wide". Two
          // Receive lines for the same variant each produce their own
          // received LSUs; without this scope, Task A (line A) could surface
          // line B's sibling units as expected LSUs. order_cancelled_mid_pick
          // keeps its existing specific-unit contract unchanged.
          trx.raw(`
            (SELECT array_agg(iu.lasyncro_unit_id ORDER BY iu.received_at)
             FROM (
               SELECT lasyncro_unit_id, received_at
               FROM inventory_units
               WHERE lasyncro_variant_id = st.lasyncro_variant_id
               AND shop_id = st.shop_id
               AND CASE
                     WHEN st.trigger = 'order_cancelled_mid_pick'
                       THEN status = 'picked' AND current_location_code IS NULL
                     WHEN st.trigger = 'inbound_stock'
                       THEN status = 'received'
                         AND receive_job_line_id = st.receive_job_line_id
                     -- S4-5 I3: the one held unit of the source Receive task.
                     WHEN st.trigger = 'receive_recovery'
                       THEN status = 'held'
                         AND lasyncro_unit_id = (
                           SELECT pct.lasyncro_unit_id FROM problem_center_tasks pct
                            WHERE pct.shop_id = st.shop_id
                              AND pct.problem_task_id = st.source_task_id
                              AND pct.source = 'receive')
                     ELSE status = 'received'
                   END
               LIMIT st.quantity
             ) iu
            ) as unit_ids
          `),
        );
    });

    return res.status(200).json({ stow_tasks: tasks });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_STOW_TASKS_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to fetch stow tasks: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/stow-tasks
// ─────────────────────────────────────────
export const httpCreateStowTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { lasyncro_variant_id, quantity, location_code } = req.body;

  if (!lasyncro_variant_id || typeof quantity !== 'number' || quantity <= 0 || !location_code) {
    return res.status(400).json({ error: 'Missing or invalid required fields' });
  }

  try {

    const stowTaskId = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const newStowTaskId = await createStowTask(trx, {
        shopId,
        lasyncroVariantId: lasyncro_variant_id,
        quantity,
        locationCode: location_code,
        trigger: 'inbound_stock',
      });

      // Alert supervisors — stow task needs attention
      await fireStowTaskAlert(trx, {
        shopId,
        stowTaskId: newStowTaskId,
        isActive: true,
        trigger: 'inbound_stock',
      });

      return newStowTaskId;
    });

    return res.status(201).json({ stow_task_id: stowTaskId });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_STOW_TASK_CREATE_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to create stow task: ${message}` });
  }
};

// ─────────────────────────────────────────
// PATCH /api/v1/wms/stow-tasks/:taskId/assignment
// ─────────────────────────────────────────
export const httpAssignStowTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const assignedBy = req.user?.userId;
  if (!shopId || !assignedBy) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);
  const { assigned_operator_id } = req.body ?? {};
  if (!taskId) return res.status(400).json({ error: 'taskId is required' });

  try {
    const task = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // STOW-LIFECYCLE-02: explicit null is "return to shared pool", not an
      // invalid operator — never routed through assertStowAssignee.
      const assignedOperatorId =
        assigned_operator_id === null
          ? null
          : await assertStowAssignee(shopId, assignedBy, assigned_operator_id);

      return assignStowTask(trx, {
        stowTaskId: taskId,
        shopId,
        assignedOperatorId,
        assignedBy,
      });
    });

    return res.status(200).json({ stow_task: task });
  } catch (error: any) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (error?.statusCode === 400 || message.includes('INVALID_STOW_ASSIGNEE')) {
      return res.status(400).json({ error: 'INVALID_STOW_ASSIGNEE' });
    }
    if (message.includes('TASK_NOT_FOUND')) {
      return res.status(404).json({ error: 'Stow task not found' });
    }
    if (message.includes('INBOUND_RECEIVE_LINE_REQUIRED')) {
      return respondStowInboundLineageRequired(res);
    }
    if (message.includes('TASK_NOT_REASSIGNABLE')) {
      return res.status(409).json({ error: 'STOW_TASK_NOT_REASSIGNABLE' });
    }
    console.error('[WMS_STOW_ASSIGN_FAILED]', { shopId, assignedBy, taskId, error: message });
    return res.status(500).json({ error: 'Failed to assign stow task' });
  }
};

// ISSUE-003/FEAT-004 / STOW-ACTIVE-LOCATION-01: Establishes or switches the
// CURRENT / STICKY active destination of a stow task.
//
// Two valid states:
//   1. PENDING / PRE-CLAIM — establish/change the destination before claim
//      (original ISSUE-003/FEAT-004 behavior, unchanged).
//   2. IN_PROGRESS / CLAIMED — the CLAIMING operator may switch the active
//      destination mid-task. This does NOT rewrite where already-committed
//      units physically are: their exact destination remains permanently in
//      inventory_movements / inventory_units.current_location_code. Only the
//      task's current/most-recently-activated destination changes, and only
//      units confirmed AFTER the switch land at the new bin.
//
// STOW-ACTIVE-LOCATION-01 / Section C: FOR UPDATE locks the SAME stow_tasks
// row confirmStow locks, so a location switch and an in-flight confirmation
// serialize rather than racing ambiguously.
export async function httpAssignStowLocation(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = req.params.taskId as string;
  const { location_code } = req.body;

  if (!location_code || typeof location_code !== 'string' || location_code.trim() === '') {
    return res.status(400).json({ error: 'location_code is required' });
  }

  try {
    await db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

    // Match confirmation: hierarchy lock precedes task and location locks.
    await lockStowDestinationHierarchy(trx, shopId);
    const destination = location_code.trim();

    const task = await trx('stow_tasks')
      .where({ stow_task_id: taskId, shop_id: shopId })
      .forUpdate()
      .select('trigger', 'source_task_id', 'status', 'claimed_by', 'claimed_at', 'location_code', 'receive_job_line_id')
      .first();

    if (!task) throw new Error('STOW_LOCATION_TASK_NOT_FOUND');

    const isPendingPreClaim =
      task.status === 'pending' && task.claimed_by === null && task.claimed_at === null;

    // STOW-ACTIVE-LOCATION-01 — the claiming operator, and only the claiming
    // operator, may switch an in-progress task's active destination.
    const isInProgressClaimedSwitch = task.status === 'in_progress' && task.claimed_by !== null;

    if (!isPendingPreClaim && !isInProgressClaimedSwitch) {
      // Covers completed tasks and any other non-reassignable state —
      // reject, zero mutation.
      throw new Error('STOW_LOCATION_NOT_REASSIGNABLE');
    }

    if (isInProgressClaimedSwitch && task.claimed_by !== userId) {
      // Different operator — reject, zero mutation.
      throw new Error('STOW_LOCATION_WRONG_OPERATOR');
    }

    // STOW-LEGACY-LINEAGE-01 — a legacy inbound task without Receive
    // lineage may never receive/change a destination, whether it is still
    // pending or already claimed/in_progress. Checked before both the
    // location-existence lookup and the same-location idempotent return
    // below, so a stale legacy row can never mutate location_code by any
    // path through this handler. Does not weaken the ownership/state
    // guards above — those still run first and take priority for their own
    // rejection reasons (wrong operator, non-reassignable state).
    if (task.trigger === 'inbound_stock' && !task.receive_job_line_id) {
      throw new Error('STOW_INBOUND_RECEIVE_LINE_REQUIRED');
    }

    const location = await assertStowDestinationEligible(trx, shopId, destination);

    if (
      task.trigger === 'problem_center' ||
      task.trigger === 'order_cancelled_mid_pick'
    ) {
      if (!location.active || location.type !== 'bin') {
        throw new Error('INVALID_RESTOW_DESTINATION');
      }

      const sourceTask = await trx('problem_center_tasks')
        .where({
          problem_task_id: task.source_task_id,
          shop_id: shopId,
        })
        .select('problem_bin_location')
        .first();

      if (!sourceTask?.problem_bin_location) {
        throw new Error('PROBLEM_SOURCE_NOT_FOUND');
      }

      if (destination === sourceTask.problem_bin_location) {
        throw new Error('RESTOW_SOURCE_EQUALS_DESTINATION');
      }
    }

    // S4-5 I3: a recovery destination is an active storage bin, never a
    // problem bin or the unit's custody bin (re-checked at confirmation).
    if (task.trigger === 'receive_recovery') {
      await assertRecoveryStowDestination(trx, shopId, task.source_task_id, destination);
    }

    // Same active destination — idempotent success, no destructive side
    // effect. Validation above (location exists, re-stow guards) still ran.
    if (task.location_code === destination) {
      return;
    }

      const updateQuery = trx('stow_tasks').where({
        stow_task_id: taskId,
        shop_id: shopId,
        status: task.status,
      });

      if (isPendingPreClaim) {
        updateQuery.whereNull('claimed_by').whereNull('claimed_at');
      } else {
        // IN_PROGRESS switch — ownership already verified above. The guard
        // here re-asserts it inside the same guarded UPDATE so status/
        // claimed_by cannot have changed between the SELECT ... FOR UPDATE
        // and this write.
        updateQuery.where('claimed_by', userId);
      }

      const updated = await updateQuery.update({
        location_code: destination,
        updated_at: new Date(),
      });

      if (updated !== 1) {
        throw new Error('STOW_LOCATION_NOT_REASSIGNABLE');
      }
    });

    console.info('[STOW_LOCATION_ASSIGNED]', { shopId, userId, taskId, location_code });
    return res.json({ success: true });
    } catch (err: unknown) {
    if (err instanceof StowDestinationEligibilityError) {
      return res.status(err.code === 'STOW_DESTINATION_NOT_FOUND' ? 404 : 409).json({ error: err.code, code: err.code });
    }
    if (err instanceof ReceiveRecoveryStowError) {
      return res.status(err.statusCode).json({ error: err.code, code: err.code, reason: err.reason ?? null });
    }
    const message = getErrorMessage(err);

    if (message === 'LOCATION_NOT_FOUND') {
      return res.status(404).json({ error: 'Location not found' });
    }

    if (message === 'STOW_LOCATION_TASK_NOT_FOUND') {
      return res.status(404).json({ error: 'Stow task not found' });
    }

    if (message === 'STOW_LOCATION_NOT_REASSIGNABLE') {
      return res.status(409).json({ error: 'STOW_LOCATION_NOT_REASSIGNABLE' });
    }

    if (message === 'STOW_LOCATION_WRONG_OPERATOR') {
      return res.status(403).json({ error: 'Stow task owned by different operator' });
    }

    if (message === STOW_INBOUND_LINEAGE_ERROR_CODE) {
      return respondStowInboundLineageRequired(res);
    }

    if (message === 'INVALID_RESTOW_DESTINATION') {
      return res.status(400).json({ error: 'Re-stow destination must be an active bin' });
    }

    if (message === 'RESTOW_SOURCE_EQUALS_DESTINATION') {
      return res.status(400).json({ error: 'Re-stow destination must differ from problem bin' });
    }

    if (message === 'PROBLEM_SOURCE_NOT_FOUND') {
      return res.status(409).json({ error: 'Problem-center source location not found' });
    }

    console.error('[STOW_LOCATION_ASSIGN_FAILED]', {
      shopId,
      taskId,
      error: message,
    });

    return res.status(500).json({
      error: `Failed to assign location: ${message}`,
    });
  }
}

// ─────────────────────────────────────────
// POST /api/v1/wms/stow-tasks/:taskId/claim
// ─────────────────────────────────────────
export const httpClaimStowTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);
  if (!taskId) return res.status(400).json({ error: 'taskId is required' });

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await claimStowTask(trx, taskId, shopId, userId);
    });

    return res.status(200).json({ stow_task_id: taskId, status: 'in_progress' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('not found')) return res.status(404).json({ error: 'Stow task not found' });
    if (message.includes('already claimed')) return res.status(409).json({ error: 'Stow task already claimed' });
    // STOW-LEGACY-LINEAGE-01 — checked before the generic 'not claimable'
    // fallback below (claimStowTask throws this same INBOUND_RECEIVE_LINE_
    // REQUIRED error for a legacy pending task and for an already-claimed
    // one attempting to resume, so this one check covers both).
    if (message.includes('INBOUND_RECEIVE_LINE_REQUIRED')) {
      return respondStowInboundLineageRequired(res);
    }
    if (message.includes('not claimable')) return res.status(409).json({ error: `Stow task not claimable: ${message}` });
    console.error('[WMS_STOW_CLAIM_FAILED]', { shopId, userId, taskId, error: message });
    return res.status(500).json({ error: `Stow claim failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/stow-tasks/:taskId/confirm
// ─────────────────────────────────────────
export const httpConfirmStow = async (req: Request, res: Response) => {
  const { quantity_placed, lasyncro_unit_id } = req.body ?? {};

  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);
  if (!taskId) return res.status(400).json({ error: 'taskId is required' });

  try {
    // STOW-SPLIT-01 — retain the committed service result outside the
    // transaction callback. The API response and downstream Shopify sync must
    // use authoritative database progress rather than reconstructing it later.
    const confirmResult = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      const stowResult = await confirmStow(trx, {
        stowTaskId: taskId,
        shopId,
        claimedBy: userId,
        quantityPlaced: typeof quantity_placed === 'number' && quantity_placed > 0
          ? quantity_placed
          : undefined,
        lasyncroUnitId: typeof lasyncro_unit_id === 'string' && lasyncro_unit_id.startsWith('LSU-')
          ? lasyncro_unit_id
          : undefined,
      });
      // STOW-ALERT-01 — the alert message reads "Stow task completed
      // successfully", so it must only clear when the task actually
      // completed. Under partial placement (STOW-COMPLETE-01) this fired
      // on the first unit while the task was still open.
      if (stowResult.isFullyPlaced) {
        await fireStowTaskAlert(trx, {
          shopId,
          stowTaskId: taskId,
          isActive: false,
          trigger: 'inbound_stock',
        });
      }

      // CASCADE: Rebuild inventory projection for stowed variant so
      // constraint evaluator sees updated available_quantity on next reconciliation.
      const task = await trx('stow_tasks')
        .where({ stow_task_id: taskId, shop_id: shopId })
        .select('lasyncro_variant_id')
        .first();

      if (task?.lasyncro_variant_id) {
        /*
         * INV-BLOCK-03 (2026-08-13): corrected justification.
         *
         * We intentionally do NOT rebuild the inventory projection here.
         *
         * The previous note defended this on three grounds, all false:
         *   - "no new movement is written on stow" — confirmStow writes
         *     TWO location_transfer movements (stow.service.ts:503 debit,
         *     :533 credit)
         *   - "per inventory contract INV-02" — INV-02 is a fontWeight
         *     styling issue in ProductsModuleFT2 (InventoryModule.md:143),
         *     resolved May 2026. No such inventory contract exists
         *   - "rebuilding would erase the location transfer" — inverted.
         *     The movements exist, so a replay REPRODUCES the transfer.
         *     The ledger is authority over inventory_truth, not vice versa
         *
         * The real reasons:
         *   1. confirmStow already mutates inventory_truth directly AND
         *      writes both balancing movements, so a per-variant rebuild
         *      inside this transaction is redundant work on the hot
         *      stow path.
         *   2. INV-BLOCK-20's synchronous revalidateOrdersForReceivedVariants
         *      below already delivers the constraint re-evaluation the
         *      rebuild was meant to enable.
         *
         * CAVEAT (INV-BLOCK-03-FU-01): the order_cancelled_mid_pick
         * trigger stows credit-only — +1 at the destination with no
         * matching -1, because the pick sale already removed the unit.
         * A rebuild summing movements may therefore land somewhere
         * different from what confirmStow wrote directly. Whether
         * ledger and truth agree across all four stow triggers is
         * unverified. If they diverge, this skip is protecting a real
         * inconsistency rather than merely avoiding redundant work.
         *
         * The commented-out rebuildInventoryProjectionForVariants call
         * that stood here was removed: wms.controller.ts has no import
         * for it, so it could never have been uncommented as-is. It read
         * as a switch and was not one.
         */

        // CASCADE: Enqueue reconciliation for orders constrained on this variant.
        // Constraint engine will re-evaluate inventory block and release if stock now sufficient.
        const constrainedOrders = await trx('order_constraints as oc')
          .join('orders as o', 'oc.lasyncro_order_id', 'o.lasyncro_order_id')
          .where({
            'oc.constraint_type': 'inventory',
            'oc.is_active': true,
            'oc.block_type': 'oversell',
          })
          .where('o.shop_id', shopId)
          .where('oc.target_id', task.lasyncro_variant_id)
          .select('o.lasyncro_order_id', 'o.aggregate_version');

        for (const order of constrainedOrders) {
          await trx('order_reconciliation_intents')
            .insert({
              lasyncro_order_id: order.lasyncro_order_id,
              aggregate_version: order.aggregate_version,
              // THREAD A-2 (2026-06-29): shop_id now required by this
              // table's RLS policy. shopId already in scope from the
              // constrainedOrders query above — same tenant, no lookup.
              shop_id: shopId,
              created_at: new Date(),
            })
            .onConflict(['lasyncro_order_id', 'aggregate_version'])
            .ignore();
        }

        /**
         * INV-BLOCK-20 (2026-08-11): revalidate synchronously.
         * The intent insert above dedupes on
         * (lasyncro_order_id, aggregate_version) — but stow is a
         * warehouse event and never advances the order aggregate, so
         * once an order's intent at a given version has been consumed
         * and deleted, every later stow silently .ignore()s and the
         * order is permanently unreachable by stock-arrival
         * reconciliation. Proven live: order 9fdddd49 stayed blocked
         * after 10 units of its exact variant landed in A-1.
         * The GUC required by the projection-writer guard is already
         * set at the top of this transaction.
         */
        await revalidateOrdersForReceivedVariants(
          trx,
          shopId,
          [task.lasyncro_variant_id]
        );

        if (constrainedOrders.length > 0) {
          console.info('[STOW_CASCADE_ORDERS_QUEUED]', {
            shopId,
            taskId,
            variantId: task.lasyncro_variant_id,
            ordersQueued: constrainedOrders.length,
          });
          // CASCADE NOTE: inventory_truth updated directly by confirmStow — no rebuild needed.
        }
      }

      // STOW-SPLIT-01 — propagate the exact committed placement totals out of
      // the transaction. Consumers must not infer completion independently.
      return stowResult;
    });

    // CASCADE: Sync stowed quantity to Shopify OUTSIDE transaction —
    // external HTTP call must not hold DB connection open.
    // Failure is logged but does not fail the stow confirmation.
    //
    // STOW-ACTIVE-LOCATION-01 — stow_tasks.location_code is now mutable
    // post-commit (the operator may switch the active destination the
    // instant after this transaction commits). Re-reading it here would race:
    // by the time this query runs, the task may already point at a
    // DIFFERENT bin than the one this confirm actually committed the unit
    // to, and Shopify would receive the wrong location for this delta. Only
    // variant identity is read post-transaction; the destination comes
    // exclusively from confirmResult.locationCode, the exact FOR UPDATE-
    // locked destination this transaction used.
    //
    // GH-1193 — only inbound_stock is newly introduced warehouse stock.
    // problem_center re-stows, return_restock and order_cancelled_mid_pick
    // are physical placements of stock that must not raise Shopify
    // availability through this generic Stow push.
    const stowedTask = await db('stow_tasks')
      .where({ stow_task_id: taskId, shop_id: shopId })
      .select('lasyncro_variant_id', 'trigger')
      .first();

    if (
      stowedTask?.trigger === 'inbound_stock' &&
      stowedTask.lasyncro_variant_id &&
      confirmResult.locationCode
    ) {
      const stowShopifyIdempotencyKey =
        `lasyncro:stow:${shopId}:${taskId}:${confirmResult.quantityPlaced}`;

      syncStowedQuantityToShopify({
        shopId,
        lasyncroVariantId: stowedTask.lasyncro_variant_id,
        locationCode: confirmResult.locationCode,

        // STOW-SPLIT-01 — each confirm moves exactly the physical units committed
        // by this transaction. Using the task total here would double-count a task
        // that is stowed incrementally or split across multiple bins.
        quantityDelta: confirmResult.placedNow,
        idempotencyKey: stowShopifyIdempotencyKey,
      }).catch((err: Error) => {
        // Non-fatal — internal inventory_truth is source of truth.
        // Shopify sync failure is recoverable via manual reconciliation.
        console.error('[SHOPIFY_INV_SYNC_FAILED]', {
          shopId,
          taskId,
          error: getErrorMessage(err),
        });
      });
    }

    return res.status(200).json({
      stow_task_id: taskId,
      status: confirmResult.isFullyPlaced ? ((confirmResult.quantityExcepted ?? 0) > 0 ? 'finished_with_exceptions' : 'completed') : 'in_progress',

      // STOW-SPLIT-01 — frontend progress and completion are driven by committed
      // server state so refresh/resume cannot corrupt the operator's remaining count.
      is_fully_placed: confirmResult.isFullyPlaced,
      quantity_placed: confirmResult.quantityPlaced,
      quantity_total: confirmResult.quantityTotal,
      quantity_excepted: confirmResult.quantityExcepted ?? 0,
      placed_now: confirmResult.placedNow,
    });
  } catch (error) {
    if (error instanceof StowDestinationEligibilityError) {
      return res.status(error.code === 'STOW_DESTINATION_NOT_FOUND' ? 404 : 409).json({ error: error.code, code: error.code });
    }
    // SF-STOW-SAD-PATH-01 S1: opt-in hard capacity; the transaction has rolled back.
    if (error instanceof LocationCapacityExceededError) {
      return res.status(409).json({
        error: error.code,
        code: error.code,
        location_code: error.locationCode,
        message: `Location ${error.locationCode} is full. Scan another storage location.`,
      });
    }
    // S4-5 I3: typed recovery refusals; the transaction has already rolled back.
    if (error instanceof ReceiveRecoveryStowError) {
      return res.status(error.statusCode).json({ error: error.code, code: error.code, reason: error.reason ?? null });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
        if (message.includes('not found')) return res.status(404).json({ error: 'Stow task not found' });
        if (message.includes('not in progress')) return res.status(409).json({ error: 'Stow task not in progress' });
        if (message.includes('different operator')) return res.status(403).json({ error: 'Stow task owned by different operator' });
        // STOW-LEGACY-LINEAGE-01 — confirmStow already fails closed with
        // INBOUND_RECEIVE_LINE_REQUIRED (preserved, unweakened). Map it to
        // the same stable 409 contract as claim/assignment/location rather
        // than falling through to the generic 500 below.
        if (message.includes('INBOUND_RECEIVE_LINE_REQUIRED')) {
          return respondStowInboundLineageRequired(res);
        }
        if (message.includes('Insufficient source stock')) {
          return res.status(409).json({ error: 'Insufficient stock at stow source' });
        }
        if (message.includes('Source location missing')) {
          return res.status(409).json({ error: 'Stow source location could not be resolved' });
        }
        console.error('[WMS_STOW_CONFIRM_FAILED]', { shopId, userId, taskId, error: message });
    return res.status(500).json({ error: `Stow confirmation failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/stow-tasks/:taskId/placements
// STOW-UX-SCAN-RAIL-01 — read-only canonical placement projection for the
// active-bin activity trace. Never mutates state.
// ─────────────────────────────────────────
export const httpGetStowTaskPlacements = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);
  if (!taskId) return res.status(400).json({ error: 'taskId is required' });

  try {
    const placements = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return getStowTaskPlacements(trx, { shopId, stowTaskId: taskId });
    });

    return res.status(200).json({ placements });
  } catch (error: unknown) {
    const message = getErrorMessage(error);
    if (message.includes('TASK_NOT_FOUND')) {
      return res.status(404).json({ error: 'Stow task not found' });
    }
    console.error('[WMS_STOW_PLACEMENTS_FAILED]', { shopId, taskId, error: message });
    return res.status(500).json({ error: 'Failed to load stow task placements' });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/batch/:batchId/exception
// ─────────────────────────────────────────
export const httpReportPickException = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const batchId = String(req.params.batchId);

  const {
    lasyncro_line_item_id,
    lasyncro_variant_id,
    reservation_allocation_id,
    exception_type,
    stage,
    quantity_required,
    quantity_found,
    device_event_id,
    notes,
    lasyncro_unit_ids,
  } = req.body;

  /**
   * GH-1049 — operator taxonomy.
   * order_cancelled is a system outcome written by cancellation unwind, never
   * a value an operator may report through this route.
   */
  const VALID_EXCEPTION_TYPES = [
    'item_missing',
    'short_pick',
    'product_defect',
    'packaging_defect',
    'wrong_item',
  ];

  const VALID_STAGES = ['pick', 'pack'];

  if (
    !batchId ||
    !lasyncro_line_item_id ||
    !lasyncro_variant_id ||
    !exception_type ||
    !stage ||
    typeof quantity_required !== 'number' ||
    typeof quantity_found !== 'number'
  ) {
    return res.status(400).json({ error: 'Missing or invalid required fields' });
  }

  if (!VALID_EXCEPTION_TYPES.includes(exception_type)) {
    return res.status(400).json({ error: `Invalid exception_type: ${exception_type}` });
  }

  if (!VALID_STAGES.includes(stage)) {
    return res.status(400).json({ error: `Invalid stage: ${stage}` });
  }

  if (
    quantity_required <= 0 ||
    quantity_found < 0 ||
    quantity_found > quantity_required
  ) {
    return res.status(400).json({ error: 'Invalid exception quantities' });
  }

  if (exception_type === 'short_pick' && quantity_found <= 0) {
    return res.status(400).json({
      error: 'short_pick requires a found quantity greater than zero',
    });
  }

  const deviceEventId =
    typeof device_event_id === 'string' && device_event_id.length > 0
      ? device_event_id
      : null;

  try {
    const outcome = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // short_pick writes real inventory_movements in this transaction.
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

      const discoveredLine = await trx('order_line_items')
        .where({ lasyncro_line_item_id })
        .first('lasyncro_order_id');
      const order = discoveredLine && await trx('orders')
        .where({ shop_id: shopId, lasyncro_order_id: discoveredLine.lasyncro_order_id })
        .forUpdate()
        .first('lasyncro_order_id');
      if (!order) throw new Error('RESERVATION_ALLOCATION_MISMATCH');

      // Validate batch under the lifecycle anchors, before allocation/truth.
      const batch = await lockPickBatchRow(trx, shopId, batchId);

      if (!batch) throw new Error('BATCH_NOT_FOUND');

      // SF-PICK-ASSIGN-01 — a Pick-stage exception (including short_pick,
      // which writes inventory) is a consequential Pick write: only the
      // current owner, with the current generation and acknowledged custody.
      // Pack-stage exceptions keep their existing rules.
      // SF-PICK-ASSIGN-01 C003 (REVIEW-001 M1) — the client-supplied stage is
      // checked against the locked batch status: while the batch is still
      // picking, only a fenced Pick-stage exception exists. Refused here,
      // before any exception row, Problem Center task or inventory effect.
      if (stage === 'pack' && batch.status === 'picking') {
        throw new Error('EXCEPTION_STAGE_MISMATCH');
      }
      if (stage === 'pick') {
        assertPickWriteOwnership(batch, userId, req.body?.pick_claim_generation);
      }

      const ACTIVE_STATUSES = ['picking', 'pick_complete', 'packing'];
      if (!ACTIVE_STATUSES.includes(batch.status)) {
        throw new Error(`BATCH_NOT_ACTIVE:${batch.status}`);
      }

      const memberLine = await trx('order_line_items as oli')
        .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'oli.lasyncro_order_id')
        .where({
          'oli.lasyncro_line_item_id': lasyncro_line_item_id,
          'oli.lasyncro_order_id': order.lasyncro_order_id,
          'pbo.shop_id': shopId, 'pbo.pick_batch_id': batchId,
        }).first('oli.lasyncro_line_item_id');
      if (!memberLine) throw new Error('RESERVATION_ALLOCATION_MISMATCH');
      await trx('order_line_item_warehouse_status')
        .where({ shop_id: shopId, lasyncro_line_item_id })
        .forUpdate().first('status');

      /**
       * GH-1049 — allocation identity + cross-outcome serialization.
       *
       * The allocation row is the single lock every competing outcome for this
       * physical pick task takes: a normal confirmed scan (confirmPickScan)
       * and an exception report both lock it FOR UPDATE, so scan-vs-exception
       * and exception-vs-exception races serialize here rather than racing to
       * two incompatible outcomes. The row itself is never updated.
       */
      const allocationBackedLine =
        stage === 'pick'
          ? await trx('pick_reservation_allocations')
              .where({
                shop_id: shopId,
                pick_batch_id: batchId,
                lasyncro_line_item_id,
              })
              .first('allocation_id')
          : null;

      let allocation:
        | {
            allocation_id: string;
            quantity: number;
            location_code: string;
          }
        | null = null;

      if (allocationBackedLine) {
        if (typeof reservation_allocation_id !== 'string') {
          throw new Error('RESERVATION_ALLOCATION_REQUIRED');
        }

        allocation =
          (await trx('pick_reservation_allocations')
            .where({
              allocation_id: reservation_allocation_id,
              shop_id: shopId,
              pick_batch_id: batchId,
              lasyncro_line_item_id,
              lasyncro_variant_id,
            })
            .forUpdate()
            .first('allocation_id', 'quantity', 'location_code')) ?? null;

        if (!allocation) {
          throw new Error('RESERVATION_ALLOCATION_MISMATCH');
        }

        if (quantity_required !== Number(allocation.quantity)) {
          throw new Error('EXCEPTION_QUANTITY_MISMATCH');
        }
      }

      /**
       * Exact replay: the same device event resolves to the same incident.
       * A materially different request reusing that event id is a conflict —
       * never a silent success carrying an unrelated result.
       */
      if (deviceEventId) {
        const replayed = await trx('pick_exceptions')
          .where({ shop_id: shopId, device_event_id: deviceEventId })
          .first();

        if (replayed) {
          const sameRequest =
            replayed.pick_batch_id === batchId &&
            replayed.lasyncro_line_item_id === lasyncro_line_item_id &&
            replayed.lasyncro_variant_id === lasyncro_variant_id &&
            replayed.exception_type === exception_type &&
            replayed.stage === stage &&
            Number(replayed.quantity_required) === quantity_required &&
            Number(replayed.quantity_found) === quantity_found &&
            (replayed.reservation_allocation_id ?? null) ===
              (allocation ? allocation.allocation_id : null);

          if (!sameRequest) {
            throw new Error('EXCEPTION_EVENT_CONFLICT');
          }

          return {
            pickExceptionId: replayed.pick_exception_id as string,
            replay: true,
          };
        }
      }

      if (allocation) {
        const allocationException = await trx('pick_exceptions')
          .where({
            shop_id: shopId,
            reservation_allocation_id: allocation.allocation_id,
            stage: 'pick',
          })
          .first('pick_exception_id');

        if (allocationException) {
          throw new Error('ALLOCATION_EXCEPTION_EXISTS');
        }

        const confirmedScan = await trx('pick_scan_log')
          .where({
            shop_id: shopId,
            reservation_allocation_id: allocation.allocation_id,
            status: 'confirmed',
          })
          .first('scan_id');

        if (confirmedScan) {
          throw new Error('ALLOCATION_ALREADY_SCANNED');
        }
      } else if (stage === 'pick') {
        /**
         * SF-PICK-ASSIGN-01 C010 (REVIEW-006 F3) — legacy (non-allocation)
         * lines: the same cross-outcome rule, keyed on the line. A line already
         * confirmed as picked cannot also be excepted. Serialized with
         * confirmPickScan by the pick_batches row lock both paths hold
         * (lockPickBatchRow above). Repeat legacy exceptions keep their
         * existing behaviour; an exact device-event replay returned above.
         */
        const legacyScan = await trx('pick_scan_log')
          .where({
            shop_id: shopId,
            pick_batch_id: batchId,
            lasyncro_line_item_id,
            status: 'confirmed',
          })
          .first('scan_id');

        if (legacyScan) {
          throw new Error('ALLOCATION_ALREADY_SCANNED');
        }
      }

      const { randomUUID } = await import('crypto');
      const pickExceptionId = randomUUID();

      await trx('pick_exceptions').insert({
        pick_exception_id: pickExceptionId,
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_line_item_id,
        lasyncro_variant_id,
        reservation_allocation_id: allocation
          ? allocation.allocation_id
          : null,
        exception_type,
        stage,
        quantity_required,
        quantity_found,
        device_event_id: deviceEventId,
        raised_by: userId,
        raised_at: new Date(),
        resolved: false,
      });

      /**
       * SHORT-PICK ATOMIC COMPOSITE
       * ---------------------------
       * The units the operator actually holds are a real physical pick and are
       * recorded as such — confirmed scan, pick_removal, reservation_release,
       * inventory_truth, units_picked — in this same transaction.
       *
       * item_missing and the defect types found nothing to remove, so they
       * write no scan and no movement. Nothing physical is fabricated.
       */
      if (
        allocation &&
        exception_type === 'short_pick' &&
        quantity_found > 0
      ) {
        await recordShortPickPhysicalOutcome(trx, {
          shopId,
          pickBatchId: batchId,
          pickExceptionId,
          reservationAllocationId: allocation.allocation_id,
          lasyncroLineItemId: lasyncro_line_item_id,
          lasyncroVariantId: lasyncro_variant_id,
          locationCode: allocation.location_code,
          quantityFound: quantity_found,
          scannedBy: userId,
          lasyncroUnitIds: parseUnitIds(lasyncro_unit_ids),
        });
      }

      /**
       * Server-owned Problem Center incident, same transaction as the
       * exception. Called through the module binding so the whole outcome
       * rolls back together if task creation fails.
       */
      const problemQuantity = quantity_required - quantity_found;

      if (problemQuantity > 0) {
        await createProblemCenterTask(trx, {
          shopId,
          source: 'pick',
          sourceExceptionId: pickExceptionId,
          sourcePickExceptionId: pickExceptionId,
          lasyncroVariantId: lasyncro_variant_id,
          quantity: problemQuantity,
          exceptionType: exception_type,
          notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
        });
      }

      // Fire proactive alert to supervisor. New incidents only — a replay
      // returns above and never re-alerts.
      await firePickExceptionAlert(trx, {
        shopId,
        batchId,
        stage,
        exceptionType: exception_type,
      });

      console.info('[WMS_EXCEPTION_REPORTED]', {
        pick_exception_id: pickExceptionId,
        batchId,
        exception_type,
        stage,
        shopId,
        raised_by: userId,
      });

      return { pickExceptionId, replay: false };
    });

    return res
      .status(201)
      .json({ pick_exception_id: outcome.pickExceptionId });
  } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    if (error instanceof PickUnitIdentityError) return respondPickUnitIdentityError(res, error);
    // SF-PICK-LOCATION-TRUTH-01 — found units at a non-pick-bin stop; nothing was written.
    if (error instanceof PickLocationNotPickableError) {
      return res.status(409).json({
        error: pickDestinationProblemMessage(error.locationCode, error.problem),
        code: error.code,
        location_code: error.locationCode,
        problem: error.problem,
      });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';

    if (message === 'BATCH_NOT_FOUND') {
      return res.status(404).json({ error: 'Batch not found' });
    }
    if (message.startsWith('BATCH_NOT_ACTIVE')) {
      return res.status(409).json({ error: `Batch is not active: ${message.split(':')[1]}` });
    }
    if (message === 'EXCEPTION_STAGE_MISMATCH') {
      return res.status(409).json({
        error: 'This batch is still being picked; report a Pick-stage exception instead.',
        code: 'EXCEPTION_STAGE_MISMATCH',
      });
    }

    if (message === 'RESERVATION_ALLOCATION_REQUIRED') {
      return res.status(400).json({
        error:
          'reservation_allocation_id is required for allocation-backed picking.',
      });
    }

    if (message === 'RESERVATION_ALLOCATION_MISMATCH') {
      return res.status(400).json({
        error:
          'reservation_allocation_id does not match the requested pick task.',
      });
    }

    if (message === 'EXCEPTION_QUANTITY_MISMATCH') {
      return res.status(400).json({
        error:
          'quantity_required must equal the reserved quantity for this pick task.',
      });
    }

    if (message === 'EXCEPTION_EVENT_CONFLICT') {
      return res.status(409).json({
        error:
          'This device event was already used for a different exception report.',
      });
    }

    if (message === 'ALLOCATION_EXCEPTION_EXISTS') {
      return res.status(409).json({
        error:
          'This pick task already has a reported exception.',
      });
    }

    if (message === 'ALLOCATION_ALREADY_SCANNED') {
      return res.status(409).json({
        error:
          'This pick task was already confirmed as picked and can no longer be excepted.',
      });
    }

    if (message.includes('INVENTORY_TRUTH_NOT_FOUND')) {
      return res.status(409).json({
        error:
          'Inventory state for this pick location has changed. Refresh the pick task before continuing.',
      });
    }

    if (message.includes('INSUFFICIENT_ON_HAND')) {
      return res.status(409).json({
        error:
          'Not enough stock remains at this location for the reported short pick. Refresh the pick task before continuing.',
      });
    }

    if (message.includes('INSUFFICIENT_RESERVED')) {
      return res.status(409).json({
        error:
          'This pick is no longer fully reserved. Refresh the pick task before continuing.',
      });
    }

    if (
      message.includes('PICK_REMOVAL_ALREADY_EXISTS') ||
      message.includes('RESERVATION_RELEASE_ALREADY_EXISTS') ||
      message.includes('INVENTORY_TRUTH_UPDATE_FAILED')
    ) {
      return res.status(409).json({
        error:
          'This pick outcome may already have been recorded. Refresh the pick task before trying again.',
      });
    }

    /**
     * Deterministic conflicts must never surface as 500s. Any unique-violation
     * that reaches here is a lost race on one of the GH-1049 partial unique
     * indexes — the losing request is a conflict, not a server fault.
     */
    if ((error as { code?: string })?.code === '23505') {
      return res.status(409).json({
        error:
          'This pick task already has a reported exception.',
      });
    }

    console.error('[WMS_EXCEPTION_REPORT_FAILED]', { shopId, userId, batchId, error: message });
    return res.status(500).json({ error: `Exception report failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/barcode/resolve
// ─────────────────────────────────────────
export const httpResolveBarcode = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;

  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { scanned_value } = req.body;

  if (!scanned_value || typeof scanned_value !== 'string') {
    return res.status(400).json({ error: 'scanned_value is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return resolveBarcode(trx, shopId, scanned_value);
    });

    if (!result) {
      return res.status(404).json({ error: 'No variant found for scanned value' });
    }

    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_BARCODE_RESOLVE_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Barcode resolution failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/pick/scan
// ─────────────────────────────────────────
export const httpConfirmPickScan = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    pick_batch_id,
    lasyncro_line_item_id,
    lasyncro_variant_id,
    reservation_allocation_id,
    location_code,
    quantity_confirmed,
    scan_source, // optional: 'camera' | 'usb' | 'bt' | 'manual' — defaults to 'camera' in service
    lasyncro_unit_id,
    lasyncro_unit_ids,
    pick_claim_generation,
  } = req.body;

  if (
    !pick_batch_id ||
    !lasyncro_line_item_id ||
    !lasyncro_variant_id ||
    !location_code ||
    typeof quantity_confirmed !== 'number' ||
    quantity_confirmed <= 0
  ) {
    return res.status(400).json({ error: 'Missing or invalid required fields' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

      const scanResult = await confirmPickScan(trx, {
        pickBatchId: pick_batch_id,
        lasyncroLineItemId: lasyncro_line_item_id,
        lasyncroVariantId: lasyncro_variant_id,
        reservationAllocationId:
          typeof reservation_allocation_id === 'string'
            ? reservation_allocation_id
            : undefined,
        locationCode: location_code,
        quantityConfirmed: quantity_confirmed,
        scannedBy: userId,
        shopId,
        scanSource: scan_source,
        lasyncroUnitId:
          typeof lasyncro_unit_id === 'string' && lasyncro_unit_id.startsWith('LSU-')
          ? lasyncro_unit_id
          : undefined,
        lasyncroUnitIds: parseUnitIds(lasyncro_unit_ids),
        pickClaimGeneration:
          typeof pick_claim_generation === 'string' ? pick_claim_generation : undefined,
      });
      await enqueueShopSnapshotJob(trx, shopId);
      return scanResult;
    });

    return res.status(201).json(result);
    } catch (error) {
    if (error instanceof PickOwnershipError) return respondPickOwnershipError(res, error);
    if (error instanceof PickUnitIdentityError) return respondPickUnitIdentityError(res, error);
    // SF-PICK-ASSIGN-01 C006 (REVIEW-004 MEDIUM-3) — authoritative answer for a
    // replayed or repeated scan (previously an unmapped 500). Reached only after
    // the ownership/generation fence; nothing was written by this request.
    if (error instanceof PickLocationNotPickableError) {
      return res.status(409).json({
        error: pickDestinationProblemMessage(error.locationCode, error.problem),
        code: error.code,
        location_code: error.locationCode,
        problem: error.problem,
      });
    }
    if (error instanceof PickScanAlreadyRecordedError) {
      return res.status(409).json({
        error: 'This scan is already recorded.',
        code: 'PICK_SCAN_ALREADY_RECORDED',
        scan_id: error.existing.scan_id,
        scanned_at: error.existing.scanned_at,
        reservation_allocation_id: error.existing.reservation_allocation_id,
        recorded_by_requester: error.existing.scanned_by === userId,
      });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';

    if (
      message.includes(
        'RESERVATION_ALLOCATION_REQUIRED'
      )
    ) {
      return res.status(400).json({
        error:
          'reservation_allocation_id is required for allocation-backed picking.',
      });
    }

    if (
      message.includes(
        'RESERVATION_ALLOCATION_MISMATCH'
      )
    ) {
      return res.status(400).json({
        error:
          'reservation_allocation_id does not match the requested pick task.',
      });
    }

    if (
      message.includes(
        'INVENTORY_UNIT_MISMATCH'
      )
    ) {
      return res.status(400).json({
        error:
          'lasyncro_unit_id does not match the requested pick task.',
      });
    }

    if (
      message.includes(
        'INVENTORY_TRUTH_NOT_FOUND'
      )
    ) {
      return res.status(409).json({
        error:
          'Inventory state for this pick location has changed. Refresh the pick task before continuing.',
      });
    }

    if (
      message.includes(
        'INSUFFICIENT_ON_HAND'
      )
    ) {
      return res.status(409).json({
        error:
          'Not enough stock remains at this location for the requested pick. Refresh the pick task before continuing.',
      });
    }

    if (
      message.includes(
        'INSUFFICIENT_RESERVED'
      )
    ) {
      return res.status(409).json({
        error:
          'This pick is no longer fully reserved. Refresh the pick task before continuing.',
      });
    }

    if (
      message.includes(
        'Line item already shipped'
      )
    ) {
      return res.status(409).json({
        error:
          'This order line has already shipped and can no longer be picked.',
      });
    }

    if (
      message.includes(
        'PICK_REMOVAL_ALREADY_EXISTS'
      )
    ) {
      return res.status(409).json({
        error:
          'This pick may already have been recorded. Refresh the pick task before trying again.',
        // C006 MEDIUM-3: outcome cannot be attributed to this request; the client keeps it for review.
        code: 'PICK_SCAN_OUTCOME_UNCERTAIN',
      });
    }

    if (
      message.includes(
        'RESERVATION_RELEASE_ALREADY_EXISTS'
      )
    ) {
      return res.status(409).json({
        error:
          'This pick reservation may already have been consumed. Refresh the pick task before trying again.',
        // C006 MEDIUM-3: outcome cannot be attributed to this request; the client keeps it for review.
        code: 'PICK_SCAN_OUTCOME_UNCERTAIN',
      });
    }

    if (
      message.includes(
        'INVENTORY_TRUTH_UPDATE_FAILED'
      )
    ) {
      return res.status(409).json({
        error:
          'Inventory changed while this pick was being confirmed. Refresh the pick task before trying again.',
      });
    }

    if (
      message.includes(
        'ALLOCATION_EXCEPTION_EXISTS'
      )
    ) {
      return res.status(409).json({
        error:
          'An exception was already reported for this pick task; it can no longer be confirmed as picked.',
      });
    }

    if (
      message.includes(
        'ALLOCATION_PICK_SCAN_NOT_READY'
      )
    ) {
      return res.status(409).json({
        error:
          'Allocation-backed picking is temporarily blocked until atomic reservation consumption is enabled.',
      });
    }

    console.error('[WMS_PICK_SCAN_FAILED]', { shopId, userId, error: message });
    return res.status(500).json({ error: `Pick scan failed: ${message}`});
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/problem-center
// ─────────────────────────────────────────
export const httpGetProblemCenterExceptions = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  // Optional scope: ?order_id=<id> — used by EntityDetailModal to fetch only
  // this order's exceptions, instead of the whole shop's history. Omitted =
  // unchanged shop-wide behavior for the general Problem Center page.
  const orderId = typeof req.query.order_id === 'string' ? req.query.order_id : null;

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await requireProblemCenterAccess(trx, shopId, Number(req.user?.userId));

      const exceptions = await trx('pick_exceptions as pe')
        .leftJoin('order_line_items as oli', 'oli.lasyncro_line_item_id','pe.lasyncro_line_item_id')
        .where('pe.shop_id', shopId)
        .modify((qb) => {
          if (orderId) qb.where('oli.lasyncro_order_id', orderId);
        })
        .orderBy('pe.raised_at', 'desc')
        .select(
          'pe.pick_exception_id',
          'pe.pick_batch_id',
          'pe.lasyncro_line_item_id',
          'pe.lasyncro_variant_id',
          'pe.exception_type',
          'pe.stage',
          'pe.quantity_required',
          'pe.quantity_found',
          'pe.raised_by',
          'pe.raised_at',
          'pe.resolved',
          'pe.resolved_by',
          'pe.resolved_at',
          'pe.resolution_note',
          'oli.title as variant_title',
          'oli.sku',
          'oli.lasyncro_order_id',
          trx.raw(`upper(substring(pe.pick_batch_id::text, 1, 8)) as batch_short_id`)
        );

      const totalUnresolved = exceptions.filter((e: { resolved: boolean }) => !e.resolved).length;

      return { exceptions, total_unresolved: totalUnresolved };
    });

    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_PROBLEM_CENTER_EXCEPTIONS_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to fetch Problem Center: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/problem-center/:exceptionId/resolve
// ─────────────────────────────────────────
/**
 * GH-1238 / PC-SAFE-01 W4 — the legacy direct Pick-exception resolution
 * (POST /problem-center/pick-exceptions/:exceptionId/resolve) is retired. It
 * closed the pick exception and its paired Problem Center task from a free-text
 * note, with no recovery evidence and for any role holding
 * wms:exception:report. Closure now goes only through the canonical,
 * management-authorized POST /problem-center/:taskId/resolve. Explicit 410 so
 * stale clients get a truthful answer instead of a silent 404.
 */
export const httpRetiredPickExceptionResolve = async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: 'Pick exceptions are resolved in Problem Center. This endpoint has been retired.',
    code: 'PICK_EXCEPTION_DIRECT_RESOLVE_RETIRED',
  });
};

// ─────────────────────────────────────────
// POST /api/v1/wms/problem-center/:taskId/resolve
// ─────────────────────────────────────────
// Resolves an open/investigating problem_center_tasks row.
// GH-1238: eligibility is default-deny (problemCenterResolutionPolicy.ts). An
// unsupported source × exception_type × action, or missing persisted evidence
// for the stock effect, is rejected 409 before any write.
//   re_stow   → recovery stow task (outside-truth incidents only)
//   discard   → outside-truth incidents only; record-only, no stock change
//   write_off → outside-truth incidents only; record-only, no stock change
//   quarantine → credit-only problem-bin placement (outside-truth incidents only)
//   find_replacement → 'investigating', no stock effect
export const httpResolveProblemTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { taskId } = req.params;
  const { resolution_action, resolution_notes, device_event_id } = req.body;

  if (!taskId) return res.status(400).json({ error: 'taskId is required' });
  if (!resolution_action || !PROBLEM_RESOLUTION_ACTIONS.includes(resolution_action)) {
    return res.status(400).json({ error: `resolution_action must be one of: ${PROBLEM_RESOLUTION_ACTIONS.join(', ')}` });
  }
  if (
    device_event_id !== undefined &&
    (typeof device_event_id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(device_event_id))
  ) {
    return res.status(400).json({ error: 'device_event_id must be a UUID' });
  }
  const action = resolution_action as ProblemResolutionAction;
  let ineligibleReason: string | null = null;

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockStowDestinationHierarchy(trx, shopId);
      await requireProblemCenterAccess(trx, shopId, userId);

      // S4-5 I2: a held Receive unit task is resolved by its own service, which
      // locks unit → task (Addendum A1 D.T4). Its identity is read unlocked here,
      // before the generic task-first lock below is ever taken.
      const receiveHeld = await readReceiveHeldTaskIdentity(trx, shopId, String(taskId));
      if (receiveHeld) {
        return resolveReceiveHeldTask(trx, {
          shopId,
          userId,
          identity: receiveHeld,
          action,
          notes: resolution_notes?.trim() || null,
          deviceEventId: typeof device_event_id === 'string' ? device_event_id : null,
        });
      }

      // GH-1202: lock the task row before deciding it is still resolvable, so a
      // resolution that waited behind a concurrent one re-checks the committed
      // status instead of acting on a stale read.
      const task = await trx('problem_center_tasks')
        .where({ problem_task_id: taskId, shop_id: shopId })
        .select(
          'status',
          'lasyncro_variant_id',
          'quantity',
          'source_exception_id',
          'source',
          'exception_type',
          'problem_bin_location',
          'source_pick_exception_id'
        )
        .forUpdate()
        .first();

      if (!task) throw new Error('TASK_NOT_FOUND');
      // GH-1238: every terminal status (resolved, discarded,
      // returned_to_supplier) is final — not only 'resolved'.
      if (!(RESOLVABLE_PROBLEM_STATUSES as readonly string[]).includes(task.status)) {
        throw new Error('TASK_ALREADY_RESOLVED');
      }

      // GH-1238: default-deny eligibility, decided from persisted evidence
      // before any incident, inventory, alert, stow or reconciliation write.
      const eligibility = await evaluateProblemResolutionEligibility(trx, shopId, task, action);
      if (!eligibility.eligible) {
        ineligibleReason = eligibility.reason;
        throw new Error('RESOLUTION_NOT_ELIGIBLE');
      }

      // GH-1202: the physical unit these tasks represent is OUTSIDE
      // inventory_truth — a cancelled pick already left truth at Pick, and a
      // repackaging return was never credited at intake. Their resolution must
      // never select, debit or relocate an existing stock row.
      const outsideTruth = eligibility.basis === 'outside_truth';

      // Quarantine places that unit into the problem bin. Validate the
      // destination before any write: it must be an existing location that is
      // not pickable, so the credit is never an orphan and never releasable.
      let quarantineBin: string | null = null;
      if (outsideTruth && resolution_action === 'quarantine') {
        if (!task.problem_bin_location) {
          throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
        }

        const location = await trx('warehouse_locations as wl')
          .where({ 'wl.shop_id': shopId, 'wl.location_code': task.problem_bin_location })
          .first(
            'wl.location_code',
            trx.raw('(?) AS pickable', [pickableLocationCondition(trx)])
          );

        if (!location || location.pickable) {
          throw new Error('PROBLEM_BIN_INVALID');
        }

        quarantineBin = task.problem_bin_location;
      }

      // ── Determine final status from resolution_action ──────
      const statusMap: Record<string, string> = {
        re_stow:          'resolved',
        discard:          'resolved',
        write_off:        'resolved',
        quarantine:       'resolved',
        find_replacement: 'investigating',
      };
      const finalStatus = statusMap[resolution_action] ?? 'resolved';

      await trx('problem_center_tasks')
        .where({ problem_task_id: taskId })
        .update({
          status: finalStatus,
          resolution_action,
          resolution_notes: resolution_notes?.trim() ?? null,
          resolved_by: userId,
          resolved_at: finalStatus === 'investigating' ? null : new Date(),
          updated_at: new Date(),
        });

      // GH-1238: discard / write_off are eligible only for outside-truth
      // incidents, whose disposal changes no physical quantity — no movement,
      // no truth write; the task resolution above is the record. Ordinary
      // (in-truth) disposition is refused by the policy until the residual
      // reservation can be settled (GH-1240).

      // ── GH-1202: outside-truth quarantine — credit-only placement ─
      // The unit was outside truth, so it is credited into the validated
      // problem bin (location_transfer, as cancelled-pick recovery does)
      // rather than moved from any existing stock row. The movement's
      // shop/reference uniqueness is the idempotency backstop: truth is
      // credited only when the movement was actually inserted.
      if (quarantineBin) {
        const insertedMovements = await trx('inventory_movements')
          .insert({
            lasyncro_inventory_movement_id: trx.raw('gen_random_uuid()'),
            lasyncro_variant_id: task.lasyncro_variant_id,
            movement_type: 'location_transfer',
            quantity_delta: task.quantity,
            reference_type: 'problem_center_task',
            reference_id: taskId,
            location_code: quarantineBin,
            shop_id: shopId,
            platform: 'wms',
            operator_id: userId,
            triggered_by: 'problem_center',
            occurred_at: new Date(),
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

        if (insertedMovements.length === 1) {
          const now = new Date();
          await trx('inventory_truth')
            .insert({
              shop_id: shopId,
              lasyncro_variant_id: task.lasyncro_variant_id,
              location_code: quarantineBin,
              on_hand_quantity: task.quantity,
              reserved_quantity: 0,
              committed_quantity: 0,
              available_quantity: task.quantity,
              last_evaluated_at: now,
            })
            .onConflict(['shop_id', 'lasyncro_variant_id', 'location_code'])
            .merge({
              on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + ?', [task.quantity]),
              available_quantity: trx.raw('inventory_truth.available_quantity + ?', [task.quantity]),
              last_evaluated_at: now,
              updated_at: now,
            });
          // The only inventory_truth write left in this handler.
          await enqueueShopSnapshotJob(trx, shopId);
        }

        console.info('[PROBLEM_CENTER_QUARANTINE_CREDIT]', {
          problem_task_id: taskId,
          variant_id: task.lasyncro_variant_id,
          quantity: task.quantity,
          problem_bin: quarantineBin,
          credited: insertedMovements.length === 1,
          shopId,
        });
      }

      // GH-1238: ordinary (in-truth) quarantine is never eligible — the old
      // cascade rewrote the whole projection row into the problem bin without a
      // ledger movement. Only the GH-1202 credit-only placement above remains.

      // INV-BLOCK-11: problem_bin_location remains the operational staging source.
      // INV-BLOCK-10b: an order-cancelled unit that was already picked has already
      // left inventory_truth via the pick sale. Its recovery must therefore use the
      // dedicated order_cancelled_mid_pick stow trigger so confirmStow can credit the
      // destination without inventing a debit from PROBLEM.
      // GH-1202: a repackaging return was never credited to the problem bin, so
      // its recovery is the credit-only return_restock placement, not a
      // problem_center transfer that would debit problem-bin truth.
      if (resolution_action === 're_stow') {
        // GH-1238: re_stow is eligible only for outside-truth incidents. A
        // 'problem_center' transfer would debit a problem bin that never
        // received the unit, so there is no generic fallback trigger.
        if (!outsideTruth) throw new Error('RESOLUTION_NOT_ELIGIBLE');
        const stowTrigger =
          task.exception_type === 'order_cancelled' ? 'order_cancelled_mid_pick' : 'return_restock';

        await trx('stow_tasks').insert({
          shop_id: shopId,
          lasyncro_variant_id: task.lasyncro_variant_id,
          quantity: task.quantity,
          location_code: null,
          status: 'pending',
          trigger: stowTrigger,
          source_task_id: taskId,
          lasyncro_order_id:
            task.exception_type === 'order_cancelled'
              ? task.source_exception_id
              : null,
          created_at: new Date(),
          updated_at: new Date(),
        });

        console.info('[PROBLEM_CENTER_RE_STOW_TASK_CREATED]', {
          problem_task_id: taskId,
          variant_id: task.lasyncro_variant_id,
          quantity: task.quantity,
          trigger: stowTrigger,
          source_problem_bin: task.problem_bin_location,
          shopId,
        });
      }

      // ── Deactivate linked alerts ────────────────────────────
      // ISS-030: alerts.entity_id is keyed on the PARENT batch/job id
      // (pick_batch_id / receive_job_id — see wmsAlerts.service.ts
      // firePickExceptionAlert / fireReceiveExceptionAlert), not on the
      // exception record's own id. problem_center_tasks.source_exception_id
      // for pick/receive sources is the exception record's own id
      // (pick_exceptions.pick_exception_id / receive_exceptions.
      // receive_exception_id — confirmed via frontend call sites
      // PickBriefScreen.tsx, ReceiveJobScreen.tsx, WmsPage.tsx).
      // Resolve one level of indirection before matching, per source.
      // stow/returns are unaffected — those flows already store the
      // matching parent id directly in source_exception_id.
      if (task.source_exception_id) {
        let alertEntityId = task.source_exception_id;
        if (task.source === 'pick' || task.source === 'pack') {
          const pickException = await trx('pick_exceptions')
            .where({ pick_exception_id: task.source_exception_id, shop_id: shopId })
            .select('pick_batch_id')
            .first();

          /**
           * BL-08 — close the source pick_exception when the task resolves.
           *
           * This handler previously resolved problem_center_tasks and moved
           * inventory but left pick_exceptions.resolved = false forever. The
           * batch alert clears only when the last unresolved exception for a
           * batch resolves, so a written-off exception kept its alert active
           * permanently (verified: PROB-1-0007 write_off, pe.resolved still f).
           *
           * Only on a genuine resolution — 'investigating' is not one.
           */
          if (finalStatus !== 'investigating') {
            await trx('pick_exceptions')
              .where({ pick_exception_id: task.source_exception_id, shop_id: shopId })
              .andWhere('resolved', false)
              .update({
                resolved: true,
                resolved_by: userId,
                resolved_at: new Date(),
                resolution_note: `Problem Center: ${resolution_action}${resolution_notes?.trim() ? ` — ${resolution_notes.trim()}` : ''}`,
                updated_at: new Date(),
              });
          }

          if (pickException) alertEntityId = pickException.pick_batch_id;
          
        } else if (task.source === 'receive') {
          const receiveException = await trx('receive_exceptions')
            .where({ receive_exception_id: task.source_exception_id, shop_id: shopId })
            .select('receive_job_id')
            .first();
          if (receiveException) alertEntityId = receiveException.receive_job_id;
        }

        await trx('alerts')
          .where({ shop_id: shopId, entity_id: alertEntityId, is_active: true })
          .update({ is_active: false, updated_at: new Date() });
      }

      console.info('[PROBLEM_CENTER_RESOLVED]', {
        problem_task_id: taskId, resolution_action,
        final_status: finalStatus, resolved_by: userId, shopId,
      });
      return { problem_task_id: taskId, resolved: true, resolution_action, status: finalStatus };
    });

    return res.status(200).json(result);
  } catch (err: unknown) {
    if ((err as {statusCode?:number}).statusCode === 403) return res.status(403).json({code:'PROBLEM_CENTER_ACCESS_FORBIDDEN'});
    if (err instanceof ReceiveHeldResolutionError) {
      if (err.code === 'TASK_NOT_FOUND') return res.status(404).json({ error: 'Problem task not found' });
      if (err.code === 'TASK_ALREADY_RESOLVED') return res.status(409).json({ error: 'Task already resolved' });
      if (err.code === 'DEVICE_EVENT_ID_CONFLICT') {
        return res.status(409).json({
          error: 'device_event_id is already used by another resolution',
          code: err.code,
          reason: err.reason ?? null,
        });
      }
      if (err.code === RECOVERY_SYNC_UNAVAILABLE) {
        return res.status(409).json({
          error: 'Recovery to stock is unavailable until Shopify inventory sync is ready',
          code: err.code,
          reason: err.reason ?? null,
        });
      }
      return res.status(err.statusCode).json({
        error: 'This resolution is not supported for this incident',
        code: err.code,
        reason: err.reason ?? null,
      });
    }
    const message = getErrorMessage(err);
    if (message === 'TASK_NOT_FOUND') return res.status(404).json({ error: 'Problem task not found' });
    if (message === 'TASK_ALREADY_RESOLVED') return res.status(409).json({ error: 'Task already resolved' });
    if (message === 'RESOLUTION_NOT_ELIGIBLE') {
      return res.status(409).json({
        error: 'This resolution is not supported for this incident',
        code: 'RESOLUTION_NOT_ELIGIBLE',
        reason: ineligibleReason ?? 'action_not_supported_for_incident',
      });
    }
    if (message === 'PROBLEM_BIN_NOT_CONFIGURED') {
      return res.status(409).json({ error: 'Problem bin is not configured for this shop' });
    }
    if (message === 'PROBLEM_BIN_INVALID') {
      return res.status(409).json({ error: 'Problem bin is not a valid quarantine location' });
    }
    console.error('[PROBLEM_CENTER_RESOLVE_FAILED]', { shopId, userId, taskId, error: message });
    return res.status(500).json({ error: `Failed to resolve problem task: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/orders/:orderId/packing-slip
// ─────────────────────────────────────────
/**
 * PACKING SLIP URL (PP1-02)
 * -------------------------
 * Returns the Shopify packing slip URL for a fulfilled order.
 *
 * Requires:
 * - order_warehouse_status.shopify_fulfillment_id (set by writeShopifyFulfillment)
 * - external_order_identity_map.external_order_id
 * - shopify_app_installations.shop_domain
 *
 * URL format: https://{shop_domain}/admin/orders/{order_id}/fulfillments/{fulfillment_id}/packing_slips
 */
export const httpGetPackingSlipUrl = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { orderId } = req.params;
  if (!orderId) return res.status(400).json({ error: 'orderId is required' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const row = await trx('order_warehouse_status as ows')
        .join('external_order_identity_map as eoim', 'eoim.lasyncro_order_id', 'ows.lasyncro_order_id')
        .join('shopify_app_installations as sai', 'sai.shop_id', trx.raw('?', [shopId]))
        .where('ows.lasyncro_order_id', orderId)
        .where('eoim.shop_id', shopId)
        .select(
          'ows.shopify_fulfillment_id',
          'eoim.external_order_id',
          'sai.shop_domain',
        )
        .first();

      return row;
    });

    if (!result) {
      return res.status(404).json({ error: 'Order not found' });
    }

    if (!result.shopify_fulfillment_id) {
      return res.status(409).json({ error: 'Order not yet fulfilled — no packing slip available' });
    }

    const packingSlipUrl = `https://${result.shop_domain}/admin/orders/${result.external_order_id}/fulfillments/${result.shopify_fulfillment_id}/packing_slips`;

    return res.json({ packing_slip_url: packingSlipUrl });

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_PACKING_SLIP_FAILED]', { shopId, orderId, error: message });
    return res.status(500).json({ error: `Failed to get packing slip URL: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/orders/:orderId/invoice
// ─────────────────────────────────────────
/**
 * Generates and streams an A4 invoice PDF for a pack order.
 *
 * - Fetches order + line items + shop details from DB
 * - Generates PDF via pdf-lib + bwip-js (Code128 barcode)
 * - Marks barcode_print_jobs row as printed
 * - Idempotent — safe to call multiple times (reprint)
 */
export const httpGetOrderInvoice = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  // SHOP-REV-01f: req.params types as string | string[]. Narrowing here rather
  // than casting at the call site keeps the invariant at the boundary — a
  // repeated param is a malformed request, not something to coerce.
  const { orderId } = req.params;
  if (!orderId || typeof orderId !== 'string') {
    return res.status(400).json({ error: 'orderId is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Fetch order
      const order = await trx('orders as o')
        .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .where({ 'o.lasyncro_order_id': orderId, 'o.shop_id': shopId })
        .select(
          'o.lasyncro_order_id',
          'eim.external_order_id',
          'o.wms_barcode',
          'o.total_price',
          'o.currency',
          'o.order_created_at',
          'o.shipping_name',
          'o.shipping_address1',
          'o.shipping_address2',
          'o.shipping_city',
          'o.shipping_zip',
          'o.shipping_province',
          'o.shipping_country_code',
        )
        .first();

        if (!order) throw new Error('ORDER_NOT_FOUND');

      // SHOP-REV-01f: mint on demand rather than dead-ending. Orders that
      // reached pack without passing through releasePickBatch had no barcode,
      // so the packer could neither print an invoice nor scan LSO- to advance
      // the order to packed. ensureOrderWmsBarcode returns null only when the
      // order is unbatched, where the 409 below is still the right answer.
      if (!order.wms_barcode) {
        const minted = await ensureOrderWmsBarcode(trx, shopId, orderId);
        if (!minted) throw new Error('ORDER_NO_WMS_BARCODE');
        order.wms_barcode = minted;
      }

      // Fetch line items with product info and image
      const lineItems = await trx('order_line_items as oli')
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
        .leftJoin('products as p', 'p.lasyncro_product_id', 'oli.lasyncro_product_id')
        .where({ 'oli.lasyncro_order_id': orderId })
        .select(
          trx.raw(`COALESCE(p.title, oli.title) as product_title`),
          trx.raw(`oli.title as variant_title`),
          'oli.quantity',
          'oli.sku',
          'v.image_url',
          'oli.unit_price',
        );

      // Fetch shop info
      const shop = await trx('shops as s')
        .join('shopify_app_installations as sai', 'sai.shop_id', 's.id')
        .where({ 's.id': shopId })
        .select('s.name', 's.base_currency', 'sai.shop_domain')
        .first();

      if (!shop) throw new Error('SHOP_NOT_FOUND');

      // Mark invoice print job as printed
      await trx('barcode_print_jobs')
        .where({
          shop_id: shopId,
          lasyncro_order_id: orderId,
          label_type: 'invoice',
        })
        .update({ status: 'printed', printed_at: new Date() });

      return { order, lineItems, shop };
    });

    const pdfBuffer = await generateInvoicePdf(result.order, result.lineItems, result.shop);

    console.info('[WMS_INVOICE_GENERATED]', {
      shopId,
      orderId,
      wmsBarcode: result.order.wms_barcode,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="invoice-${result.order.wms_barcode}.pdf"`
    );
    return res.send(pdfBuffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (message === 'ORDER_NO_WMS_BARCODE') return res.status(409).json({ error: 'Order has no WMS barcode — batch not yet released' });
    console.error('[WMS_INVOICE_FAILED]', { shopId, orderId, error: message });
    return res.status(500).json({ error: `Failed to generate invoice: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/pick/location/verify
// SF-PICK-LOCATION-TRUTH-01 — read-only server confirmation of a Pick
// location scan against the persisted allocation's pick bin. No writes.
// ─────────────────────────────────────────
export const httpVerifyPickLocation = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { pick_batch_id, lasyncro_line_item_id, reservation_allocation_id, location_code, scanned_value } = req.body ?? {};
  if (
    typeof pick_batch_id !== 'string' || !pick_batch_id ||
    typeof lasyncro_line_item_id !== 'string' || !lasyncro_line_item_id ||
    typeof scanned_value !== 'string' || !scanned_value.trim()
  ) {
    return res.status(400).json({ error: 'Missing or invalid required fields' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return verifyPickLocationScan(trx, {
        shopId,
        pickBatchId: pick_batch_id,
        lasyncroLineItemId: lasyncro_line_item_id,
        reservationAllocationId: typeof reservation_allocation_id === 'string' ? reservation_allocation_id : undefined,
        expectedLocationCode: typeof location_code === 'string' ? location_code : undefined,
        scannedValue: scanned_value,
      });
    });
    return res.status(200).json({ verified: true, location_code: result.location_code });
  } catch (error) {
    if (error instanceof PickLocationNotPickableError) {
      return res.status(409).json({
        error: pickDestinationProblemMessage(error.locationCode, error.problem),
        code: error.code,
        location_code: error.locationCode,
        problem: error.problem,
      });
    }
    if (error instanceof PickLocationMismatchError) {
      return res.status(422).json({
        error: `Wrong location (${error.scannedValue}). Scan ${error.expectedLocationCode}.`,
        code: error.code,
        location_code: error.expectedLocationCode,
      });
    }
    if (error instanceof PickLocationTargetNotFoundError) {
      return res.status(404).json({ error: 'Pick task not found.', code: error.code });
    }
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ error: error.errorCode });
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_PICK_LOCATION_VERIFY_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: 'Could not verify the location.' });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/location/resolve
// ─────────────────────────────────────────
export const httpResolveLocation = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { scanned_value } = req.body;
  if (!scanned_value) return res.status(400).json({ error: 'scanned_value required' });

  try {
    const location = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return resolveLocationIdentity(trx, shopId, scanned_value);
    });

    if (!location) {
      return res.status(404).json({ error: 'LOCATION_NOT_FOUND' });
    }

    return res.json({ location_code: location.location_code, barcode: location.barcode, type: location.type });
  } catch (error) {
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ error: error.errorCode });
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[LOCATION_RESOLVE_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to resolve location: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/order-pool
// ─────────────────────────────────────────
export const httpGetOrderPool = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      /*
       * ORDER POOL QUERY (A1)
       * ----------------------
       * Returns all constraint-free, unbatched, pending/processing orders.
       * Enriched with: external_order_id, customer name, priority flag,
       * line item count, unit count, zone distribution.
       * Priority-flagged orders surface first, then SLA urgency, then oldest-first,
       * with lasyncro_order_id as the deterministic final tie-break.
       * Zone distribution: distinct zone_type values of bins holding
       * the order's variants — feeds pre-release preview UI.
       */
      const slaSettings = await trx('shop_operational_settings').where({ shop_id: shopId }).first('fulfillment_sla_hours');
      const currentSla = currentFulfillmentSlaSql(slaSettings?.fulfillment_sla_hours);
      const rows = await trx
        .with('latest_age_snapshot', (qb) => {
          // Same DISTINCT ON pattern as sla.metrics.ts / pickBatch.service.ts —
          // order_age_snapshot is append-only/versioned, must read latest only.
          qb.from('order_age_snapshot as oas')
            .distinctOn('oas.lasyncro_order_id')
            .select('oas.lasyncro_order_id', 'oas.is_shipping_sla_breached')
            .orderBy('oas.lasyncro_order_id')
            .orderBy('oas.aggregate_version', 'desc');
        })
        .from('orders as o')
        .join('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id','o.lasyncro_order_id')
        .leftJoin('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'o.lasyncro_order_id')
        .leftJoin('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .leftJoin('latest_age_snapshot as las', 'las.lasyncro_order_id', 'o.lasyncro_order_id')
        .whereNotExists(
          trx('order_constraints as oc')
            .where('oc.lasyncro_order_id', trx.raw('o.lasyncro_order_id'))
            .where('oc.is_active', true)
            .select(1)
        )
        .where('o.shop_id', shopId)
        .whereIn('ofs.status', ['pending', 'processing'])
        .whereNull('pbo.lasyncro_order_id')
        // SHOP-REVIEW-ORDER-POOL-READINESS-09: an order with zero usable WMS
        // lines (no order_line_items row with quantity > 0 and a non-null
        // lasyncro_variant_id) is not structurally releasable — it must never
        // appear in the pool or inflate any pool total derived from these
        // rows. Shared predicate; ready_for_release_count below applies the
        // identical invariant so the count cannot drift from the rows.
        .whereRaw(HAS_USABLE_WMS_LINE_SQL)
        // SHOP-REVIEW-ORDER-INTAKE-CLASSIFICATION-10 (PART 9): a partially-mapped
        // Shopify order (unresolved intake exception) is not fully executable —
        // fail closed. Same shared predicate as eligibleOrders / the FILTER below.
        .whereRaw(NO_ACTIVE_INTAKE_EXCEPTION_SQL)
        .orderByRaw(`ofs.is_priority_flagged DESC, ${currentSla.rank} DESC, o.order_created_at ASC, o.lasyncro_order_id ASC`)
        .select(
          'o.lasyncro_order_id',
          'eim.external_order_id',
          'o.total_price',
          'o.currency',
          'o.order_created_at',
          'o.promised_ship_by',
          'ofs.is_priority_flagged',
          trx.raw(`${currentSla.breached} as is_shipping_sla_breached`),
          trx.raw(`${currentSla.state} as sla_state`),
          trx.raw(`null::text as customer_name`),
          // Line item + unit counts via subquery
          trx.raw(`(
            SELECT COUNT(*)::integer
            FROM order_line_items oli
            WHERE oli.lasyncro_order_id = o.lasyncro_order_id
          ) as line_item_count`),
          trx.raw(`(
            SELECT COALESCE(SUM(oli.quantity), 0)::integer
            FROM order_line_items oli
            WHERE oli.lasyncro_order_id = o.lasyncro_order_id
          ) as unit_count`),
          // Zone distribution: which warehouse zones hold this order's variants
          trx.raw(`(
            SELECT COALESCE(
              array_agg(DISTINCT wl.zone_type ORDER BY wl.zone_type),
              ARRAY[]::warehouse_zone_type[]
            )
            FROM order_line_items oli
            JOIN inventory_truth it ON it.lasyncro_variant_id = oli.lasyncro_variant_id
              AND it.shop_id = o.shop_id
              AND it.on_hand_quantity > 0
            JOIN warehouse_locations wl ON wl.location_code = it.location_code
              AND wl.shop_id = o.shop_id
              AND wl.zone_type IS NOT NULL
            WHERE oli.lasyncro_order_id = o.lasyncro_order_id
          ) as zone_distribution`),
        );

        // Load max_batch_line_items for ceiling display in UI
        const settings = await trx('shop_wms_settings')
          .where({ shop_id: shopId })
          .select('max_batch_line_items')
          .first();

        const activeConstraints = trx('order_constraints')
          .where('is_active', true)
          .groupBy('lasyncro_order_id')
          .select('lasyncro_order_id')
          .as('active_constraints');

        const summaryRow = await trx('orders as o')
          .leftJoin('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
          .leftJoin('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'o.lasyncro_order_id')
          /*
           * FLOW-COUNT-01 (2026-08-13)
           * --------------------------
           * active_batch_count below feeds the Order Flow header's
           * "N batches active". The Fulfillment rail directly beneath it
           * renders GET /wms/batches, which excludes pack_complete and
           * cancelled (httpGetBatches, :50). This join had no status
           * filter, so the header counted every batch still holding a
           * pick_batch_orders row in ANY status. Production read 6
           * against the rail's 3 — three completed or cancelled batches
           * retaining their membership rows.
           *
           * The rail's rule is the correct one: a packed or cancelled
           * batch is not work on the floor. One label, one definition.
           *
           * WHY ON THE JOIN CONDITION, NOT A TOP-LEVEL .where():
           * pb is LEFT joined and the other five counters read pbo /
           * ofs / active_constraints across ALL orders, including
           * unbatched ones. A top-level WHERE on pb.status would filter
           * NULL pb rows out of the result set entirely and silently
           * corrupt ready_for_release_count, blocked_count and
           * fulfilled_count. Placed here, non-matching batches simply
           * yield NULL pb and only active_batch_count is affected.
           *
           * in_batch_order_count is deliberately NOT changed — it counts
           * orders holding a membership regardless of batch status, and
           * whether a packed batch's orders still count as "in batch"
           * is a separate product question (see BATCH-CANCEL-ORPHAN-01).
           */
          .leftJoin('pick_batches as pb', function () {
            this.on('pb.pick_batch_id', '=', 'pbo.pick_batch_id')
              .andOnNotIn('pb.status', ['pack_complete', 'cancelled']);
          })
          .leftJoin(activeConstraints, 'active_constraints.lasyncro_order_id', 'o.lasyncro_order_id')
          .where('o.shop_id', shopId)
          .select(
            trx.raw(`
              COUNT(*) FILTER (
                WHERE pbo.lasyncro_order_id IS NULL
                AND ofs.status IN ('pending', 'processing')
                AND active_constraints.lasyncro_order_id IS NULL
                -- SHOP-REVIEW-ORDER-POOL-READINESS-09: identical usable-line
                -- invariant as the pool rows query above; ready count and
                -- returned rows stay in lockstep.
                AND ${HAS_USABLE_WMS_LINE_SQL}
                -- SHOP-REVIEW-ORDER-INTAKE-CLASSIFICATION-10 (PART 9): and the
                -- identical intake-exception exclusion, so the count matches the rows.
                AND ${NO_ACTIVE_INTAKE_EXCEPTION_SQL}
              )::integer as ready_for_release_count
            `),
            trx.raw(`
              COUNT(DISTINCT o.lasyncro_order_id) FILTER (
                WHERE pbo.lasyncro_order_id IS NOT NULL
              )::integer as in_batch_order_count
            `),
            trx.raw(`
              COUNT(DISTINCT pb.pick_batch_id) FILTER (
                WHERE pbo.lasyncro_order_id IS NOT NULL
              )::integer as active_batch_count
            `),
            trx.raw(`
              COUNT(*) FILTER (
                WHERE pbo.lasyncro_order_id IS NULL
                AND active_constraints.lasyncro_order_id IS NOT NULL
              )::integer as blocked_count
            `),
            trx.raw(`
              COUNT(*) FILTER (
                WHERE pbo.lasyncro_order_id IS NULL
                AND ofs.status = 'fulfilled'
              )::integer as fulfilled_count
            `),
            trx.raw(`
              COUNT(*) FILTER (
                WHERE pbo.lasyncro_order_id IS NULL
                AND active_constraints.lasyncro_order_id IS NULL
                AND (
                  ofs.lasyncro_order_id IS NULL
                  OR ofs.status NOT IN ('pending', 'processing', 'fulfilled')
                )
              )::integer as not_ready_count
            `)
          )
          .first();

        const summary = {
          ready_for_release_count: Number(summaryRow?.ready_for_release_count ?? rows.length),
          in_batch_order_count: Number(summaryRow?.in_batch_order_count ?? 0),
          active_batch_count: Number(summaryRow?.active_batch_count ?? 0),
          blocked_count: Number(summaryRow?.blocked_count ?? 0),
          fulfilled_count: Number(summaryRow?.fulfilled_count ?? 0),
          not_ready_count: Number(summaryRow?.not_ready_count ?? 0),
        };

        const emptyReason =
          rows.length > 0
            ? null
            : summary.in_batch_order_count > 0
              ? 'ALL_ELIGIBLE_ORDERS_ALREADY_BATCHED'
              : summary.blocked_count > 0
                ? 'ORDERS_BLOCKED'
                : summary.not_ready_count > 0
                  ? 'ORDERS_NOT_READY'
                  : summary.fulfilled_count > 0
                    ? 'NO_UNFULFILLED_ORDERS'
                    : 'NO_ORDERS';

        return {
          rows,
          maxBatchLineItems: settings?.max_batch_line_items ?? 108,
          summary,
          emptyReason,
        };
      });

      return res.json({
        eligible_order_count: result.rows.length,
        max_batch_line_items: result.maxBatchLineItems,
        orders: result.rows,
        summary: result.summary,
        empty_reason: result.emptyReason,
      });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_ORDER_POOL_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to fetch order pool: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/orders/:orderId/priority
// ─────────────────────────────────────────
export const httpSetOrderPriority = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const { orderId } = req.params;
  const { flagged } = req.body;
  if (typeof flagged !== 'boolean') return res.status(400).json({ error: 'flagged (boolean) required' });
  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // Verify order belongs to shop and is in the pool (not already batched)
      const order = await trx('orders as o')
        .join('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
        .leftJoin('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'o.lasyncro_order_id')
        .where({ 'o.lasyncro_order_id': orderId, 'o.shop_id': shopId })
        .whereNull('pbo.lasyncro_order_id')
        .select('o.lasyncro_order_id')
        .first();
      if (!order) return res.status(404).json({ error: 'Order not found in pool' });
      // Call Postgres function — handles idempotency and audit trail
      await trx.raw(
        `SELECT set_order_priority_flag(?, ?)`,
        [orderId, flagged]
      );
    });
    console.info('[ORDER_PRIORITY_SET]', { shopId, orderId, flagged, setBy: userId });
    return res.json({ success: true, lasyncro_order_id: orderId, is_priority_flagged: flagged });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[ORDER_PRIORITY_FAILED]', { shopId, orderId, error: message });
    return res.status(500).json({ error: `Failed to set priority: ${message}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/scan/resolve
// ─────────────────────────────────────────
// Universal scanner — resolves product, location, or order barcode
// and returns full warehouse context.
export const httpScanResolve = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { scanned_value } = req.body;
  if (!scanned_value) return res.status(400).json({ error: 'scanned_value required' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // ── 1. Try location barcode ──────────────────────────────────────────
      const location = await resolveLocationIdentity(trx, shopId, scanned_value);

      if (location) {
        const inventory = await trx('inventory_truth as it')
          .join('variants as v', 'v.lasyncro_variant_id', 'it.lasyncro_variant_id')
          .where({ 'it.shop_id': shopId, 'it.location_code': location.location_code })
          .where('it.on_hand_quantity', '>', 0)
          .select(
            'it.lasyncro_variant_id',
            'v.title as variant_title',
            'v.sku',
            'it.on_hand_quantity',
            'it.reserved_quantity',
            'it.available_quantity',
          );

        // STOW-LEGACY-LINEAGE-01 — this count means "executable active Stow
        // work at this bin"; a legacy inbound row without Receive lineage
        // can never actually be worked (see claimStowTask et al.), so it
        // must not inflate an operational count an operator will act on.
        const activeSowTasks = await trx('stow_tasks')
          .where({ shop_id: shopId, location_code: location.location_code })
          .whereIn('status', ['pending', 'in_progress'])
          .where((qb) =>
            qb.whereNot('trigger', 'inbound_stock').orWhereNotNull('receive_job_line_id')
          )
          .count('* as count')
          .first();

        return {
          type: 'location',
          location_code: location.location_code,
          inventory,
          total_variants: inventory.length,
          total_units: inventory.reduce((s: number, i: { on_hand_quantity: number }) => s + i.on_hand_quantity, 0),
          pending_stow_tasks: Number(activeSowTasks?.count ?? 0),
        };
      }

      // ── 2. Try product barcode / SKU ─────────────────────────────────────
      const variantIdentity = await trx('external_product_identity_map')
        .where({ shop_id: shopId })
        .where(function () {
          this.where('barcode', scanned_value)
            .orWhere('external_sku', scanned_value);
        })
        .first();

      // Also try barcode_print_jobs (laSyncro-generated barcodes)
      const printJobMatch = !variantIdentity
        ? await trx('barcode_print_jobs')
            .where({ shop_id: shopId, barcode_value: scanned_value })
            .first()
        : null;

      const lasyncroVariantId = variantIdentity?.lasyncro_variant_id
        ?? printJobMatch?.lasyncro_variant_id;

      if (lasyncroVariantId) {
        const variant = await trx('variants')
          .where({ lasyncro_variant_id: lasyncroVariantId, shop_id: shopId })
          .select('title', 'sku', 'unit_cost')
          .first();

        // Inventory across all locations
        const inventory = await trx('inventory_truth')
          .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
          .where('on_hand_quantity', '>', 0)
          .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity');

        // Active receive job
        const activeReceive = await trx('receive_job_lines as rjl')
          .join('receive_jobs as rj', 'rj.receive_job_id', 'rjl.receive_job_id')
          .where({ 'rjl.lasyncro_variant_id': lasyncroVariantId, 'rj.shop_id': shopId })
          .whereIn('rj.status', ['pending', 'in_progress', 'inspection'])
          .select('rj.receive_job_id', 'rj.status', 'rjl.quantity_expected', 'rjl.quantity_accepted', 'rjl.inspection_complete')
          .first();

        // Active pick batch
        const activePick = await trx('pick_batch_orders as pbo')
          .join('pick_batches as pb', 'pb.pick_batch_id', 'pbo.pick_batch_id')
          .join('order_line_items as oli', 'oli.lasyncro_order_id', 'pbo.lasyncro_order_id')
          .where({ 'oli.lasyncro_variant_id': lasyncroVariantId, 'pb.shop_id': shopId })
          .whereIn('pb.status', ['pending', 'picking', 'pick_complete', 'packing'])
          .select('pb.pick_batch_id', 'pb.status')
          .first();

        // Active stow task — STOW-LEGACY-LINEAGE-01: excludes a legacy
        // inbound row without Receive lineage. This drives the 'stow_pending'
        // /'stowing' stage derivation below and the active_stow field an
        // operator would act on; an unexecutable legacy row must not be
        // reported as the shop's active Stow work for this variant.
        const activeStow = await trx('stow_tasks')
          .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
          .whereIn('status', ['pending', 'in_progress'])
          .where((qb) =>
            qb.whereNot('trigger', 'inbound_stock').orWhereNotNull('receive_job_line_id')
          )
          .select('stow_task_id', 'status', 'location_code', 'quantity')
          .first();

        // Active exceptions
        const exceptions = await trx('pick_exceptions')
          .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
          .whereNull('resolved_at')
          .count('* as count')
          .first();

        // Derive warehouse stage
        let stage = 'unknown';
        if (activeReceive && !activeReceive.inspection_complete) stage = 'receiving';
        else if (activeReceive && activeReceive.inspection_complete) stage = 'received';
        else if (activeStow?.status === 'pending') stage = 'stow_pending';
        else if (activeStow?.status === 'in_progress') stage = 'stowing';
        else if (activePick?.status === 'pending' || activePick?.status === 'picking') stage = 'picking';
        else if (activePick?.status === 'pick_complete') stage = 'pick_complete';
        else if (activePick?.status === 'packing') stage = 'packing';
        else if (inventory.length > 0) stage = 'stowed';

        return {
          type: 'product',
          lasyncro_variant_id: lasyncroVariantId,
          variant_title: variant?.title ?? null,
          sku: variant?.sku ?? null,
          unit_cost: variant?.unit_cost ?? null,
          stage,
          inventory,
          total_on_hand: inventory.reduce((s: number, i: { on_hand_quantity: number }) => s + i.on_hand_quantity, 0),
          total_reserved: inventory.reduce((s: number, i: { reserved_quantity: number }) => s + i.reserved_quantity, 0),
          total_available: inventory.reduce((s: number, i: { available_quantity: number }) => s + i.available_quantity, 0),
          active_receive: activeReceive ?? null,
          active_stow: activeStow ?? null,
          active_batch: activePick ?? null,
          open_exceptions: Number(exceptions?.count ?? 0),
        };
      }

      // ── 3. Try WMS barcode (LSO-XXXXXXXX invoice scan) ────────────────────
      const wmsOrder = await trx('orders as o')
        .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .where({ 'o.shop_id': shopId, 'o.wms_barcode': scanned_value })
        .select(
          'o.lasyncro_order_id',
          'eim.external_order_id',
          'o.wms_barcode',
          'o.total_price',
          'o.currency',
          'o.order_created_at',
        )
        .first();
      if (wmsOrder) {
        const lineItems = await trx('order_line_items as oli')
          .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
          .where({ 'oli.lasyncro_order_id': wmsOrder.lasyncro_order_id })
          .select('oli.title', 'oli.quantity', 'v.sku', 'oli.lasyncro_line_item_id');
        const batch = await trx('pick_batch_orders as pbo')
          .join('pick_batches as pb', 'pb.pick_batch_id', 'pbo.pick_batch_id')
          .where({ 'pbo.lasyncro_order_id': wmsOrder.lasyncro_order_id })
          .whereNotIn('pb.status', ['pack_complete', 'cancelled'])
          .select('pb.pick_batch_id', 'pb.status')
          .first();
        return {
          type: 'invoice_scan',
          wms_barcode: scanned_value,
          lasyncro_order_id: wmsOrder.lasyncro_order_id,
          external_order_id: wmsOrder.external_order_id,
          total_price: wmsOrder.total_price,
          currency: wmsOrder.currency,
          order_created_at: wmsOrder.order_created_at,
          line_items: lineItems,
          active_batch: batch ?? null,
        };
      }

      // ── 4. Try order external ID (Shopify order ID scan) ──────────────────
      const orderIdentity = await trx('external_order_identity_map')
        .where({ shop_id: shopId, external_order_id: scanned_value })
        .first();

      if (orderIdentity) {
        const order = await trx('orders as o')
          .join('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
          .where({ 'o.lasyncro_order_id': orderIdentity.lasyncro_order_id })
          .select('o.total_price', 'o.currency', 'o.order_created_at', 'ofs.status as fulfillment_status')
          .first();

        const lineItems = await trx('order_line_items as oli')
          .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
          .where({ 'oli.lasyncro_order_id': orderIdentity.lasyncro_order_id })
          .select('oli.title', 'oli.quantity', 'v.sku');

        const batch = await trx('pick_batch_orders as pbo')
          .join('pick_batches as pb', 'pb.pick_batch_id', 'pbo.pick_batch_id')
          .where({ 'pbo.lasyncro_order_id': orderIdentity.lasyncro_order_id })
          .whereNotIn('pb.status', ['pack_complete', 'cancelled'])
          .select('pb.pick_batch_id', 'pb.status')
          .first();

        return {
          type: 'order',
          external_order_id: scanned_value,
          lasyncro_order_id: orderIdentity.lasyncro_order_id,
          fulfillment_status: order?.fulfillment_status ?? null,
          total_price: order?.total_price ?? null,
          currency: order?.currency ?? null,
          order_created_at: order?.order_created_at ?? null,
          line_items: lineItems,
          active_batch: batch ?? null,
        };
      }

      return null;
    });

    if (!result) {
      return res.status(404).json({ error: 'SCAN_NOT_RESOLVED', scanned_value });
    }

    return res.json(result);
  } catch (error) {
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ error: error.errorCode });
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[SCAN_RESOLVE_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Scan resolve failed: ${message}` });
  }
};

// ─────────────────────────────────────────
// PATCH /api/v1/wms/settings
// ─────────────────────────────────────────
// Updates editable WMS settings fields for the shop.
// All fields optional — only provided fields are updated.
export const httpPatchWmsSettings = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    problem_bin_location,
    max_batch_line_items,
    auto_release_enabled,
    auto_release_interval_minutes,
    idle_alert_threshold_minutes,
    include_return_label,
    legacy_barcode_fallback_enabled,
    enforce_location_capacity,
  } = req.body;

  const updates: Record<string, unknown> = {};
  // SF-STOW-SAD-PATH-01 S1 — strict boolean; no truthy coercion.
  if (enforce_location_capacity !== undefined) {
    if (typeof enforce_location_capacity !== 'boolean') {
      return res.status(400).json({ error: 'enforce_location_capacity must be a boolean' });
    }
    updates.enforce_location_capacity = enforce_location_capacity;
  }
  if (problem_bin_location !== undefined) updates.problem_bin_location = String(problem_bin_location).trim() || null;
  if (include_return_label !== undefined) updates.include_return_label = Boolean(include_return_label);
  // WM-46 manual toggle: lets a shop owner disable legacy barcode
  // fallback once they've decided coverage is high enough, without
  // waiting for auto-sunset (not yet implemented — see
  // wms_barcode_identity_resolution_playbook.md §7b).
  if (legacy_barcode_fallback_enabled !== undefined) updates.legacy_barcode_fallback_enabled = Boolean(legacy_barcode_fallback_enabled);
  if (max_batch_line_items !== undefined) {
    const val = Number(max_batch_line_items);
    if (!Number.isInteger(val) || val < 1 || val > 500) return res.status(400).json({ error: 'max_batch_line_items must be 1–500' });
    updates.max_batch_line_items = val;
  }
  if (auto_release_enabled !== undefined) updates.auto_release_enabled = Boolean(auto_release_enabled);
  if (auto_release_interval_minutes !== undefined) {
    const val = Number(auto_release_interval_minutes);
    if (!Number.isInteger(val) || val < 5 || val > 1440) return res.status(400).json({ error: 'auto_release_interval_minutes must be 5–1440' });
    updates.auto_release_interval_minutes = val;
  }
  if (idle_alert_threshold_minutes !== undefined) {
    const val = Number(idle_alert_threshold_minutes);
    if (!Number.isInteger(val) || val < 1 || val > 480) return res.status(400).json({ error: 'idle_alert_threshold_minutes must be 1–480' });
    updates.idle_alert_threshold_minutes = val;
  }

  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'No valid fields provided' });
  updates.updated_at = new Date();

  try {
    const settings = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const [updated] = await trx('shop_wms_settings')
        .where({ shop_id: shopId })
        .update(updates)
        .returning('*');
      if (!updated) throw new Error('SETTINGS_NOT_FOUND');
      return updated;
    });

    console.info('[WMS_SETTINGS_UPDATED]', { shopId, updates });
    return res.status(200).json({ settings });
  } catch (err: unknown) {
    if (getErrorMessage(err) === 'SETTINGS_NOT_FOUND') return res.status(404).json({ error: 'WMS settings not found' });
    console.error('[WMS_SETTINGS_PATCH_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to update WMS settings: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/settings
// ─────────────────────────────────────────
// Returns the shop's WMS configuration row (shop_wms_settings).
// Used by OwnerSettingsScreen > Warehouse tab.
// Read-only — PATCH endpoint pending (ISSUE-010).
export const httpGetWmsSettings = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const settings = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return trx('shop_wms_settings').where({ shop_id: shopId }).first();
    });

    if (!settings) return res.status(404).json({ error: 'WMS settings not found for this shop' });

    return res.status(200).json({ settings });
  } catch (err: unknown) {
    console.error('[WMS_SETTINGS_FETCH_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to fetch WMS settings: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/problem-center
// ─────────────────────────────────────────
// ISS-054: source_exception_id was previously trusted from the client with
// zero verification — the resolve-time alert-deactivation logic (ISS-030,
// ISS-065) depends entirely on this value being a real row in the correct
// source table. An unvalidated/stale/foreign-shop id here silently breaks
// alert clearing downstream with no error surfaced at creation time.
// Also confirmed (2026-07-08 audit) this endpoint is the PRIMARY creation
// path for 5+ call sites across web+mobile (WmsPage, PickBriefScreen,
// StowScreen ×3, ReceiveJobScreen ×2) — not a rare manual escape hatch.
const VALID_PROBLEM_SOURCES = ['pick', 'stow', 'receive', 'pack', 'returns'] as const;
type ProblemSource = typeof VALID_PROBLEM_SOURCES[number];

// Maps each source to the table + PK column that source_exception_id
// must reference, scoped to this shop. 'stow' and 'returns' already have
// dedicated server-side insert paths (stow.service.ts, returnJobs.service.ts)
// that don't go through this endpoint, but are included here for
// completeness in case a client ever calls this generic path for them too.
const SOURCE_EXCEPTION_TABLE: Partial<Record<ProblemSource, { table: string; pk: string }>> = {
  pick:    { table: 'pick_exceptions',    pk: 'pick_exception_id' },
  pack:    { table: 'pick_exceptions',    pk: 'pick_exception_id' },
  receive: { table: 'receive_exceptions', pk: 'receive_exception_id' },
};

export const httpCreateProblemTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const {
    lasyncro_variant_id,
    quantity,
    exception_type,
    source,
    source_exception_id,
  } = req.body;
  if (!lasyncro_variant_id || !quantity || !exception_type || !source) {
    return res.status(400).json({ error: 'lasyncro_variant_id, quantity, exception_type, source required' });
  }
  if (!VALID_PROBLEM_SOURCES.includes(source)) {
    return res.status(400).json({ error: `source must be one of: ${VALID_PROBLEM_SOURCES.join(', ')}` });
  }
  // GH-1245: Receive recovery capture requires S4's atomic LSU/task contract.
  // Supplier discrepancy evidence cannot fabricate physical recovery work.
  if (source === 'receive') return res.status(409).json({ code: 'RECEIVE_RECOVERY_REQUIRES_S4', error: 'Receive discrepancies are recorded on the delivery; recovery capture is unavailable' });
  // GH-1238: validated before any write — a malformed quantity is a client
  // error, never a 500 or a persisted task.
  if (!isValidProblemQuantity(quantity)) {
    return res.status(400).json({ error: 'quantity must be a positive integer' });
  }
  // GH-1238: this client-facing endpoint records operator-reported incidents
  // only. System-owned classifications (returns/*, order_cancelled, …) have
  // server writers and would otherwise unlock outside-truth stock effects.
  if (!isGenericProblemClassificationAllowed(source, exception_type)) {
    return res.status(400).json({
      error: 'This incident type cannot be reported for this source',
      code: 'PROBLEM_CLASSIFICATION_NOT_ALLOWED',
    });
  }
  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Verify source_exception_id references a real, shop-scoped row
      // before it becomes the anchor for future alert-clearing logic.
      if (source_exception_id) {
        const lookup = SOURCE_EXCEPTION_TABLE[source as ProblemSource];
        if (lookup) {
          const exists = await trx(lookup.table)
            .where({ [lookup.pk]: source_exception_id, shop_id: shopId })
            .first(lookup.pk);
          if (!exists) {
            throw new Error('SOURCE_EXCEPTION_NOT_FOUND');
          }
        }
      }

      // Atomically increment prob_label_sequence and return new value
      const seqResult = await trx.raw(`
        UPDATE shop_wms_settings
        SET prob_label_sequence = prob_label_sequence + 1,
            updated_at = NOW()
        WHERE shop_id = ?
        RETURNING prob_label_sequence, problem_bin_location
      `, [shopId]);

      const seqRow = seqResult.rows[0];
      if (!seqRow?.problem_bin_location) {
        throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
      }

      const seqNum = seqRow.prob_label_sequence;
      const probLabel = `PROB-${shopId}-${String(seqNum).padStart(4, '0')}`;
      const problemBin = seqRow.problem_bin_location;

      // Create problem center task
      const [task] = await trx('problem_center_tasks')
        .insert({
          shop_id: shopId,
          status: 'open',
          source,
          source_exception_id: source_exception_id ?? null,
          lasyncro_variant_id,
          quantity,
          exception_type,
          problem_bin_location: problemBin,
          notes: probLabel,
        })
        .returning('*');

      // Generate PROB label print job
      await trx('barcode_print_jobs')
        .insert({
          shop_id: shopId,
          receive_job_id: null,
          lasyncro_variant_id,
          quantity,
          barcode_value: probLabel,
          status: 'pending',
          created_by: userId,
        });

      return { problem_task_id: task.problem_task_id, prob_label: probLabel, problem_bin: problemBin };
    });

    return res.status(201).json(result);
  } catch (err: unknown) {
    const message = getErrorMessage(err);
    if (message === 'SOURCE_EXCEPTION_NOT_FOUND') {
      return res.status(404).json({ error: 'source_exception_id does not reference a valid exception for this shop' });
    }
    if (message === 'PROBLEM_BIN_NOT_CONFIGURED') {
      return res.status(409).json({ error: 'Problem bin is not configured for this shop' });
    }
    console.error('[PROBLEM_CENTER_CREATE_FAILED]', { shopId, error: message, stack: err instanceof Error ? err.stack : undefined });
    return res.status(500).json({ error: `Failed to create problem task: ${message}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/problem-center
// ─────────────────────────────────────────
// Problem Center V2 (S4-5 I5) — read-only projection additions. Every field
// below is read from persisted rows; nothing here decides eligibility (the
// resolve endpoint stays authoritative):
//   lasyncro_variant_id / lasyncro_unit_id  real variant and Receive LSU identity
//   unit_status / unit_location_code        the held LSU's current custody
//   receive_job_id / receive_job_status     the held LSU's originating Receive
//                                           job; I2 refuses every decision until
//                                           it is closed (receive_not_closed)
//   receive_custody_verified                the I2 custody proof the resolve
//                                           service re-checks under its locks
//   recovery_stow_*                         the one non-cancelled receive_recovery
//                                           Stow of this task, if any
// ?include=recent_resolved additionally returns tasks closed in the last 7
// days so a recovery shows as completed only after its Stow confirmed. Without
// it the response is unchanged in scope (open / investigating only).
const PROBLEM_CENTER_RECENT_RESOLVED_DAYS = 7;

export const httpGetProblemTasks = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  const roles = req.user?.roles ?? [];
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const includeRecentResolved = req.query.include === 'recent_resolved';

  try {
    const tasks = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await requireProblemCenterAccess(trx, shopId, userId);

      let query = trx('problem_center_tasks as pct')
        .join('variants as v', 'v.lasyncro_variant_id', 'pct.lasyncro_variant_id')
        .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
        .leftJoin('inventory_units as iu', function joinHeldUnit() {
          this.on('iu.lasyncro_unit_id', '=', 'pct.lasyncro_unit_id').andOn('iu.shop_id', '=', 'pct.shop_id');
        })
        .leftJoin('problem_bin_physical_presence as presence', function joinActivePresence() {
          this.on('presence.shop_id', '=', 'pct.shop_id')
            .andOn('presence.lasyncro_unit_id', '=', 'pct.lasyncro_unit_id')
            .andOnNull('presence.collected_at');
        })
        // The held unit's originating Receive job, through the same unit →
        // line → job lineage the I2 resolve service checks. Unique keys only
        // (unit id, line PK, job PK): at most one row each, cardinality unchanged.
        .leftJoin('receive_job_lines as rjl', function joinReceiveLine() {
          this.on('rjl.receive_job_line_id', '=', 'iu.receive_job_line_id').andOn('rjl.shop_id', '=', 'iu.shop_id');
        })
        .leftJoin('receive_jobs as rj', function joinReceiveJob() {
          this.on('rj.receive_job_id', '=', 'rjl.receive_job_id').andOn('rj.shop_id', '=', 'rjl.shop_id');
        })
        .joinRaw(`
          LEFT JOIN LATERAL (
            SELECT st.stow_task_id, st.status::text AS status, st.location_code, st.claimed_by, st.created_at
              FROM stow_tasks st
             WHERE st.shop_id = pct.shop_id
               AND st.trigger = 'receive_recovery'
               AND st.source_task_id = pct.problem_task_id
               AND st.status::text <> 'cancelled'
             ORDER BY st.created_at DESC
             LIMIT 1
          ) rs ON true
        `)
        .where('pct.shop_id', shopId)
        .where((scope) => {
          scope.whereIn('pct.status', ['open', 'investigating']);
          if (includeRecentResolved) {
            scope.orWhere((closed) => {
              closed
                .whereNotIn('pct.status', ['open', 'investigating'])
                .where('pct.resolved_at', '>=', trx.raw(`now() - interval '${PROBLEM_CENTER_RECENT_RESOLVED_DAYS} days'`));
            });
          }
        })
        .orderBy('pct.created_at', 'desc')
        .select(
          'pct.problem_task_id',
          'pct.status',
          'pct.source',
          'pct.exception_type',
          'pct.quantity',
          'pct.problem_bin_location',
          'presence.location_code as registered_problem_bin_location',
          'pct.assigned_operator_id',
          'pct.claimed_by',
          'pct.notes as prob_label',
          'pct.created_at',
          'v.title as variant_title',
          'v.sku',
          'pct.lasyncro_variant_id',
          'pct.lasyncro_unit_id',
          'p.title as product_title',
          'pct.resolution_action',
          'pct.resolution_notes',
          'pct.resolved_at',
          'iu.status as unit_status',
          'iu.current_location_code as unit_location_code',
          'rj.receive_job_id as receive_job_id',
          trx.raw('rj.status::text AS receive_job_status'),
          trx.raw(`
            (pct.lasyncro_unit_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM receive_held_custody_events c
               WHERE c.shop_id = pct.shop_id
                 AND c.problem_task_id = pct.problem_task_id
                 AND c.lasyncro_unit_id = pct.lasyncro_unit_id
                 AND c.location_code = iu.current_location_code
                 AND c.location_code = pct.problem_bin_location
            )) AS receive_custody_verified
          `),
          'rs.stow_task_id as recovery_stow_task_id',
          'rs.status as recovery_stow_status',
          'rs.location_code as recovery_stow_location_code',
          'rs.claimed_by as recovery_stow_claimed_by',
          'rs.created_at as recovery_stow_created_at',
          // SAFETY-015: the recovered credit's I4 row (unique per shop + unit),
          // so the queue never presents pending Shopify sync as done.
          trx.raw(`
            (SELECT s.status FROM shopify_recovery_inventory_syncs s
              WHERE s.shop_id = pct.shop_id AND s.lasyncro_unit_id = pct.lasyncro_unit_id) AS recovery_sync_status
          `),
          // SAFETY-015: the variant-scoped half of recovery eligibility.
          trx.raw(`
            EXISTS (
              SELECT 1 FROM external_product_identity_map m
               WHERE m.shop_id = pct.shop_id
                 AND m.lasyncro_variant_id = pct.lasyncro_variant_id
                 AND m.external_inventory_item_id IS NOT NULL
            ) AS variant_sync_mapped
          `),
        );

      // Operators see pool + assigned to them only
      const isOperator = roles.includes('operator') && !roles.includes('owner') && !roles.includes('admin');
      if (isOperator) {
        query = query.where(function () {
          this.whereNull('pct.assigned_operator_id')
            .orWhere('pct.assigned_operator_id', userId);
        });
      }

      // SAFETY-015: shop-scoped recovery eligibility, read in the same tenant
      // transaction. Display only — the resolve endpoint re-checks under locks.
      const sync = await evaluateRecoverySyncEligibility(trx, shopId);
      const custody: Array<Record<string,unknown>> = [];
      {
        const registrations = await trx('problem_bin_registration_operations as r').leftJoin('problem_bin_registration_balances as b',function(){this.on('b.shop_id','r.shop_id').andOn('b.registration_id','r.operation_id');}).where({'r.shop_id':shopId}).where(function(){
          this.where(function(){this.whereNotNull('r.lasyncro_unit_id').whereNotExists(trx('problem_bin_registration_resolutions as x').select(trx.raw('1')).whereRaw('x.shop_id=r.shop_id AND x.registration_id=r.operation_id'));})
            .orWhere(function(){this.whereNull('r.lasyncro_unit_id').whereRaw("r.request->>'representation' IN('aggregate_counted','whole_cohort')").where('b.remaining_quantity','>',0);});
        }).select('r.operation_id','r.lasyncro_unit_id','r.result','b.original_quantity','b.remaining_quantity','b.released_quantity','b.written_off_quantity','b.version');
        for (const r of registrations) custody.push(r.lasyncro_unit_id===null?{
          id:r.operation_id,kind:'registration',mode:'quantity',representation:r.result.representation,variant_id:r.result.variant_id,
          ...(r.result.representation==='whole_cohort'?{member_ids:r.result.member_ids,cohort_fingerprint:r.result.cohort_fingerprint,settlement_scope:'whole_cohort'}:{}),problem_bin_location:r.result.problem_bin_location,
          quantity:r.remaining_quantity,original_quantity:r.original_quantity,remaining_quantity:r.remaining_quantity,released_quantity:r.released_quantity,written_off_quantity:r.written_off_quantity,expected_version:r.version,product_title:r.result.product_title,
        }:{id:r.operation_id,kind:'registration',lasyncro_unit_id:r.lasyncro_unit_id,problem_bin_location:r.result.problem_bin_location,quantity:1,product_title:r.result.product_title});
        const legacy = await trx('problem_bin_custody_events as e')
          .join('problem_center_tasks as t', function joinLegacyTask() {
            this.on('t.shop_id', '=', 'e.shop_id').andOn('t.problem_task_id', '=', 'e.problem_task_id');
          })
          .leftJoin('problem_bin_physical_presence as presence', function joinLegacyPresence() {
            this.on('presence.shop_id', '=', 'e.shop_id')
              .andOn('presence.lasyncro_unit_id', '=', 'e.lasyncro_unit_id')
              .andOnNull('presence.collected_at');
          })
          .where({ 'e.shop_id': shopId }).whereIn('t.status', ['open', 'investigating'])
          .select('t.problem_task_id', 'e.lasyncro_unit_id', 'e.problem_bin_location',
            'presence.location_code as registered_problem_bin_location');
        for (const row of legacy) custody.push({
          id: row.problem_task_id, kind: 'legacy', lasyncro_unit_id: row.lasyncro_unit_id,
          problem_bin_location: row.problem_bin_location,
          registered_problem_bin_location: row.registered_problem_bin_location, quantity: 1,
        });
      }
      return { rows: await query, custody, recoverySync: { available: sync.available, reason: sync.reason } };
    });

    return res.json({ problem_tasks: tasks.rows, custody: tasks.custody, recovery_sync: tasks.recoverySync });
  } catch (err: unknown) {
    if ((err as {statusCode?:number}).statusCode === 403) return res.status(403).json({code:'PROBLEM_CENTER_ACCESS_FORBIDDEN'});
    console.error('[PROBLEM_CENTER_FETCH_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to fetch problem tasks: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/problem-center/:taskId/replacement
// ─────────────────────────────────────────
export const httpFindReplacementForTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await requireProblemCenterAccess(trx, shopId, Number(req.user?.userId));

      const task = await trx('problem_center_tasks as pct')
        .where({ 'pct.problem_task_id': taskId, 'pct.shop_id': shopId })
        .select('pct.lasyncro_variant_id', 'pct.quantity')
        .first();

      if (!task) throw new Error('Problem task not found');

      // Find same variant at other locations with sufficient stock
      const candidates = await trx('inventory_truth as it')
        .join('variants as v', 'v.lasyncro_variant_id', 'it.lasyncro_variant_id')
        .where('it.shop_id', shopId)
        .where('it.lasyncro_variant_id', task.lasyncro_variant_id)
        .where('it.available_quantity', '>=', task.quantity)
        .orderBy('it.available_quantity', 'desc')
        .select(
          'it.location_code',
          'it.available_quantity',
          'it.on_hand_quantity',
          'v.title as variant_title',
          'v.sku',
        );

      return { task_id: taskId, variant_id: task.lasyncro_variant_id, replacement_locations: candidates };
    });

    return res.json(result);
  } catch (err: unknown) {
    if ((err as {statusCode?:number}).statusCode === 403) return res.status(403).json({code:'PROBLEM_CENTER_ACCESS_FORBIDDEN'});
    console.error('[REPLACEMENT_FINDER_FAILED]', { shopId, taskId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Replacement finder failed: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/stow-tasks/:taskId/exception
// ─────────────────────────────────────────
export const httpReportStowException = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const taskId = String(req.params.taskId);
  const { exception_type, quantity, notes } = req.body;

  if (!exception_type || !quantity || typeof quantity !== 'number' || quantity <= 0) {
    return res.status(400).json({ error: 'exception_type and quantity required' });
  }

  const VALID_STOW_EXCEPTIONS = ['item_missing', 'product_defect', 'packaging_defect'];
  if (!VALID_STOW_EXCEPTIONS.includes(exception_type)) {
    return res.status(400).json({ error: `Invalid exception_type. Must be: ${VALID_STOW_EXCEPTIONS.join(', ')}` });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

      const task = await trx('stow_tasks')
        .where({ stow_task_id: taskId, shop_id: shopId })
        .select('lasyncro_variant_id', 'quantity', 'location_code', 'status')
        .first();

      if (!task) throw new Error('Stow task not found');

      const affectedQty = Math.min(quantity, task.quantity);
      const movementType = exception_type === 'item_missing' ? 'shrinkage' : 'damage';

      /**
       * INV-PC-01 FIX — deferred inventory impact
       * ------------------------------------------
       * Previously wrote inventory_movements + decremented inventory_truth
       * immediately at exception report time. This was inconsistent with
       * pick exceptions which defer inventory impact to resolve time.
       *
       * Unified pattern: exception report → problem_center_tasks row only.
       * Inventory movement written by httpResolveProblemTask on owner
       * resolution (discard → damage movement, write_off → shrinkage,
       * re_stow → new stow task, quarantine → location transfer).
       *
       * This ensures:
       * - Supervisor reviews before inventory is affected
       * - Audit trail: resolution action drives movement, not report time
       * - Consistent with pick/pack exception lifecycle
       */

      // Create problem center task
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
        source: 'stow',
        source_exception_id: taskId,
        lasyncro_variant_id: task.lasyncro_variant_id,
        quantity: affectedQty,
        exception_type,
        problem_bin_location: problemBin,
        notes: probLabel,
      });

      // Write audit log
      await writeAuditLog(trx, {
        shopId,
        operatorId: userId,
        actionType: 'stow_exception',
        entityType: 'stow_task',
        entityId: taskId,
        metadata: { exception_type, quantity: affectedQty, movement_type: movementType, prob_label: probLabel },
      });

      // Fire alert to owner/admin inbox
      await fireStowExceptionAlert(trx, {
        shopId,
        stowTaskId: taskId,
        exceptionType: exception_type,
        quantity: affectedQty,
      });

      return { prob_label: probLabel, problem_bin: problemBin, movement_type: movementType };
    });
    console.info('[STOW_EXCEPTION_REPORTED]', { shopId, taskId, exception_type, quantity });
    return res.status(201).json(result);
    
    } catch (err: unknown) {
      const message = getErrorMessage(err);
      if (message === 'PROBLEM_BIN_NOT_CONFIGURED') {
        return res.status(409).json({ error: 'Problem bin is not configured for this shop' });
      }
      console.error('[STOW_EXCEPTION_FAILED]', { shopId, taskId, error: message });
      return res.status(500).json({ error: `Stow exception failed: ${message}` });
    }
};

// ─────────────────────────────────────────
// PACK DECISION REQUESTS
// ─────────────────────────────────────────

/**
 * POST /api/v1/wms/pack/decision-request
 * ----------------------------------------
 * Operator raises a blocking decision request (item_missing, short_pick).
 * Pack job pauses on this order until owner resolves.
 */
export const httpRaisePackDecision = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    pick_batch_id, lasyncro_order_id, lasyncro_line_item_id,
    exception_type, question,
  } = req.body;

  if (!pick_batch_id)         return res.status(400).json({ error: 'pick_batch_id is required' });
  if (!lasyncro_order_id)     return res.status(400).json({ error: 'lasyncro_order_id is required' });
  if (!lasyncro_line_item_id) return res.status(400).json({ error: 'lasyncro_line_item_id is required' });
  if (!['item_missing', 'short_pick'].includes(exception_type)) {
    return res.status(400).json({ error: 'exception_type must be item_missing or short_pick' });
  }
  if (!['ship_partial', 'hold_and_requeue'].includes(question)) {
    return res.status(400).json({ error: 'question must be ship_partial or hold_and_requeue' });
  }

  try {
    const request = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return raisePackDecisionRequest(trx, {
        shopId,
        pickBatchId:         pick_batch_id,
        lasyncroOrderId:     lasyncro_order_id,
        lasyncroLineItemId:  lasyncro_line_item_id,
        exceptionType:       exception_type,
        question,
        raisedBy:            userId,
      });
    });

    return res.status(201).json({ request });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[PACK_DECISION_RAISE_FAILED]', { shopId, userId, error: message });
    return res.status(500).json({ error: `Failed to raise pack decision: ${message}` });
  }
};

/**
 * GET /api/v1/wms/pack/decision-request/:requestId
 * --------------------------------------------------
 * Mobile polls this until status !== 'pending'.
 * Returns current status + partial_shipment decision.
 */
export const httpGetPackDecision = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const requestId = String(req.params.requestId);

  try {
    const request = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return getPackDecisionRequest(trx, requestId, shopId);
    });

    if (!request) return res.status(404).json({ error: 'Decision request not found' });
    return res.status(200).json({ request });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[PACK_DECISION_GET_FAILED]', { shopId, requestId, error: message });
    return res.status(500).json({ error: `Failed to get pack decision: ${message}` });
  }
};

/**
 * POST /api/v1/wms/pack/decision-request/:requestId/resolve
 * ----------------------------------------------------------
 * Owner/admin approves or rejects the decision.
 * approved + partial_shipment=true  → packer proceeds with partial ship
 * approved + partial_shipment=false → order is held, not packable
 * rejected                          → order is held, not packable
 *
 * GH-1086 / PACK-GATE-01 — a rejection is a HOLD, never a requeue. The order
 * stays attached to its pick batch and its warehouse history; it does not go
 * back to Order Pool and it does not appear in Blocked Orders. It simply stops
 * being packable until an owner authorizes it. ('hold_and_requeue' remains an
 * accepted `question` value purely as a legacy wire token.)
 *
 * Role enforcement: controller checks owner/admin — backend guard.
 */
export const httpResolvePackDecision = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  const rolesRaw = req.user?.roles ?? [];
  const roles    = Array.isArray(rolesRaw) ? rolesRaw : [rolesRaw];
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const canResolve = roles.includes('owner') || roles.includes('admin');
  if (!canResolve) {
    return res.status(403).json({ error: 'Only owners and admins can resolve pack decisions' });
  }

  const requestId = String(req.params.requestId);
  const { status, partial_shipment, note } = req.body;

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'status must be approved or rejected' });
  }

  try {
    const request = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return resolvePackDecisionRequest(trx, {
        requestId,
        shopId,
        resolvedBy:      userId,
        status,
        partialShipment: partial_shipment,
        note,
      });
    });

    return res.status(200).json({ request });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message === 'PACK_DECISION_NOT_FOUND') {
      return res.status(404).json({ error: 'Decision request not found' });
    }
    if (message === 'PACK_DECISION_ALREADY_RESOLVED') {
      return res.status(409).json({ error: 'Decision already resolved' });
    }
    console.error('[PACK_DECISION_RESOLVE_FAILED]', { shopId, userId, requestId, error: message });
    return res.status(500).json({ error: `Failed to resolve pack decision: ${message}` });
  }
};

/**
 * GET /api/v1/wms/pack/decision-requests
 * ----------------------------------------
 * Lists pack decision requests for the shop.
 * ?status=pending|approved|rejected (default: pending)
 * Owner/admin surface — Problem Center pending decisions strip.
 */
export const httpListPackDecisions = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const status  = (req.query.status   as string) ?? 'pending';
  const orderId = (req.query.order_id as string) ?? null;

  try {
    let requests: Record<string, unknown>[] = [];
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const q = trx('pack_decision_requests as pdr')
        .where({ 'pdr.shop_id': shopId })
        .leftJoin('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'pdr.lasyncro_order_id')
        .leftJoin('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pdr.lasyncro_line_item_id')
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
        .orderBy('pdr.raised_at', 'asc');

      // status=all returns every decision regardless of status (used by Order Detail page)
      if (status !== 'all') q.where({ 'pdr.status': status });
      // order_id scopes to a specific order (used by Order Detail page)
      if (orderId) q.where({ 'pdr.lasyncro_order_id': orderId });

      requests = await q.select(
          'pdr.id',
          'pdr.pick_batch_id',
          'pdr.lasyncro_order_id',
          'pdr.lasyncro_line_item_id',
          'pdr.exception_type',
          'pdr.question',
          'pdr.status',
          'pdr.partial_shipment',
          'pdr.raised_by',
          'pdr.raised_at',
          'pdr.resolved_by',
          'pdr.resolved_at',
          'pdr.note',
          'eim.external_order_id',
          'v.title as variant_title',
          'v.sku',
        );
    });

    return res.status(200).json({ requests, total: requests.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[PACK_DECISIONS_LIST_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: `Failed to list pack decisions: ${message}` });
  }
};
// ─────────────────────────────────────────
// PUT /api/v1/wms/carrier-settings
// ─────────────────────────────────────────
// Upserts carrier API credentials for the shop.
// public_key + private_key encrypted at rest before insert.
// Replaces existing credentials on re-submission.
export const httpUpsertCarrierSettings = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { carrier_code, public_key, private_key, api_token } = req.body;

  if (!carrier_code) {
    return res.status(400).json({ error: 'carrier_code required' });
  }

  const SUPPORTED = ['sendcloud', 'shippo'];
  if (!SUPPORTED.includes(carrier_code)) {
    return res.status(400).json({ error: `Unsupported carrier: ${carrier_code}. Supported: ${SUPPORTED.join(', ')}` });
  }

  const TWO_KEY_CARRIERS = ['sendcloud'];
  const SINGLE_TOKEN_CARRIERS = ['shippo'];

  if (TWO_KEY_CARRIERS.includes(carrier_code) && (!public_key || !private_key)) {
    return res.status(400).json({ error: 'public_key and private_key required for this carrier' });
  }
  if (SINGLE_TOKEN_CARRIERS.includes(carrier_code) && !api_token) {
    return res.status(400).json({ error: 'api_token required for this carrier' });
  }

  try {
    const updateFields: Record<string, any> = {
      shop_id: shopId,
      carrier_code,
      is_active: true,
      updated_at: new Date(),
    };

    if (public_key)  updateFields.public_key  = JSON.stringify(encrypt(String(public_key).trim()));
    if (private_key) updateFields.private_key = JSON.stringify(encrypt(String(private_key).trim()));
    if (api_token)    updateFields.api_token   = JSON.stringify(encrypt(String(api_token).trim()));

    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await trx('shop_carrier_settings')
        .insert(updateFields)
        .onConflict(['shop_id', 'carrier_code'])
        .merge(Object.keys(updateFields).filter(k => k !== 'shop_id' && k !== 'carrier_code'));
    });

    console.info('[CARRIER_SETTINGS_UPSERTED]', { shopId, carrier_code });
    return res.status(200).json({ carrier_code, is_active: true });
  } catch (err: unknown) {
    console.error('[CARRIER_SETTINGS_UPSERT_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to save carrier settings: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/carrier-settings
// ─────────────────────────────────────────
// Returns configured carriers for the shop.
// Raw keys are never returned — presence only.
export const httpGetCarrierSettings = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const carriers = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return trx('shop_carrier_settings')
        .where({ shop_id: shopId })
        .select('carrier_code', 'is_active', 'created_at', 'updated_at');
    });

    return res.status(200).json({ carriers });
  } catch (err: unknown) {
    console.error('[CARRIER_SETTINGS_FETCH_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to fetch carrier settings: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// DELETE /api/v1/wms/carrier-settings/:carrierCode
// ─────────────────────────────────────────
// Removes a carrier configuration for the shop.
export const httpDeleteCarrierSettings = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { carrierCode } = req.params;

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const existing = await trx('shop_carrier_settings')
        .where({ shop_id: shopId, carrier_code: carrierCode })
        .first();
      if (!existing) throw new Error('CARRIER_NOT_FOUND');
      await trx('shop_carrier_settings')
        .where({ shop_id: shopId, carrier_code: carrierCode })
        .delete();
    });

    console.info('[CARRIER_SETTINGS_DELETED]', { shopId, carrierCode });
    return res.status(200).json({ deleted: true });
  } catch (err: unknown) {
    if (getErrorMessage(err) === 'CARRIER_NOT_FOUND') return res.status(404).json({ error: 'Carrier not found' });
    console.error('[CARRIER_SETTINGS_DELETE_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to delete carrier settings: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/orders/:orderId/generate-label
// ─────────────────────────────────────────
// Generates a shipping label for a packed order via the active carrier.
// Idempotent — returns existing tracking row if label already generated.
// Called by WEB-PACK-02 on first item scan per order, and available
// as a manual trigger in WEB-PACK-01.
export const httpGenerateShippingLabel = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { orderId } = req.params;
  const { pick_batch_id } = req.body;

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Idempotency — return existing if already generated
      const existing = await trx('order_shipment_tracking')
        .where({ shop_id: shopId, lasyncro_order_id: orderId })
        .orderBy('created_at', 'desc')
        .first();

      if (existing) {
        return {
          shipmentTrackingId: existing.id,
          carrierCode:    existing.carrier_code,
          trackingNumber: existing.tracking_number,
          trackingUrl:    existing.tracking_url,
          labelUrl:       existing.label_url,
          alreadyExists:  true,
        };
      }

      // Resolve order shipping address
      const order = await trx('orders as o')
        .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
        .where({ 'o.lasyncro_order_id': orderId, 'o.shop_id': shopId })
        .select(
          'eim.external_order_id',
          'o.shipping_name',
          'o.shipping_address1',
          'o.shipping_address2',
          'o.shipping_city',
          'o.shipping_province',
          'o.shipping_zip',
          'o.shipping_phone',
          'o.shipping_country_code',
        )
        .first();

      if (!order) return res.status(404).json({ error: 'Order not found' });

      if (!order.shipping_name || !order.shipping_address1 || !order.shipping_city ||
          !order.shipping_zip  || !order.shipping_country_code) {
        throw new Error('[GENERATE_LABEL] Incomplete shipping address on order');
      }

      const labelResult = await generateAndPersistLabel(trx, {
        shopId,
        lasyncroOrderId: String(orderId),
        pickBatchId:     pick_batch_id ?? null,
        orderNumber:     String(order.external_order_id),
        recipientName:   order.shipping_name,
        recipientPhone:  order.shipping_phone ?? null,
        address1:        order.shipping_address1,
        address2:        order.shipping_address2 ?? null,
        city:            order.shipping_city,
        recipientState:  order.shipping_province ?? null,
        postalCode:      order.shipping_zip,
        countryCode:     order.shipping_country_code,
      });

      return { ...labelResult, alreadyExists: false };
    });

    return res.status(200).json(result);
  } catch (err: unknown) {
    console.error('[GENERATE_LABEL_FAILED]', { shopId, orderId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to generate label: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/receive-job-lines/:lineId/unit-labels
// ─────────────────────────────────────────
// Returns a thermal-format PDF (50×25mm per page) for all LSU- units
// on a receive job line. Operator triggers after batch-confirm in receive session.
export const httpGetUnitLabels = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const lineId = Array.isArray(req.params.lineId) ? req.params.lineId[0] : req.params.lineId;
  if (!lineId) return res.status(400).json({ error: 'lineId required' });

  try {
    const pdfBytes = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return generateUnitLabelsForLine(trx, shopId, lineId);
    });

    if (!pdfBytes) {
      return res.status(404).json({ error: 'No units found for this line — inspect the line first' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="unit-labels-${lineId.slice(0, 8)}.pdf"`);
    return res.send(Buffer.from(pdfBytes));
  } catch (err: unknown) {
    console.error('[UNIT_LABELS_FAILED]', { shopId, lineId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to generate unit labels: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// POST /api/v1/wms/receive-job-lines/:lineId/unit-labels/printed
// ─────────────────────────────────────────
/**
 * LABEL ACKNOWLEDGEMENT (GH-1085 / BARCODE-LIFECYCLE-01)
 * ------------------------------------------------------
 * The operator confirming that this line's LSU- labels were printed AND
 * physically attached. This is the only evidence that barcode-less stock can
 * be scanned, and it is what moves a job from 'barcode_assignment' to
 * 'stow_ready'.
 *
 * Deliberately a POST and deliberately separate from
 * GET /receive-job-lines/:lineId/unit-labels, which renders the PDF and must
 * never mutate label_printed_at — generating or downloading a label says
 * nothing about whether it reached the box.
 *
 * Readiness is recomputed inside markLabelsPrinted's canonical path, never
 * duplicated here; this handler only reports the resulting status.
 */
export const httpAcknowledgeUnitLabelsPrinted = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const lineId = Array.isArray(req.params.lineId) ? req.params.lineId[0] : req.params.lineId;
  if (!lineId) return res.status(400).json({ error: 'lineId required' });

  try {
    const outcome = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Shop-scoped lookup: another tenant's line is simply not found here.
      const line = await trx('receive_job_lines')
        .where({ receive_job_line_id: lineId, shop_id: shopId })
        .first('receive_job_line_id', 'receive_job_id');

      if (!line) return { error: 'line_not_found' as const };

      const unitIds = await trx('inventory_units')
        .where({ shop_id: shopId, receive_job_line_id: lineId })
        .orderBy('receive_sequence')
        .pluck('lasyncro_unit_id');

      if (unitIds.length === 0) return { error: 'no_units' as const };

      await markLabelsPrinted(trx, shopId, unitIds);

      const job = await trx('receive_jobs')
        .where({ receive_job_id: line.receive_job_id, shop_id: shopId })
        .first('status');

      return {
        receive_job_line_id: line.receive_job_line_id as string,
        receive_job_id: line.receive_job_id as string,
        acknowledged_unit_count: unitIds.length,
        receive_job_status: job?.status ?? null,
      };
    });

    if ('error' in outcome) {
      if (outcome.error === 'line_not_found') {
        return res.status(404).json({ error: 'Receive job line not found' });
      }
      return res.status(409).json({
        error: 'no_units',
        message: 'No inventory units exist for this line — inspect the line first',
      });
    }

    console.info('[UNIT_LABELS_ACKNOWLEDGED]', { shopId, lineId, ...outcome });
    return res.status(200).json(outcome);
  } catch (err: unknown) {
    console.error('[UNIT_LABELS_ACK_FAILED]', { shopId, lineId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to acknowledge unit labels: ${getErrorMessage(err)}` });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/wms/coverage
// ─────────────────────────────────────────
// Returns unit label coverage stats for this shop.
// Used by the WMS settings coverage metric strip.
export const httpGetUnitLabelCoverage = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const coverage = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return computeCoverage(trx, shopId);
    });
    return res.status(200).json(coverage);
  } catch (err: unknown) {
    console.error('[UNIT_COVERAGE_FAILED]', { shopId, error: getErrorMessage(err) });
    return res.status(500).json({ error: `Failed to compute coverage: ${getErrorMessage(err)}` });
  }
};

/**
 * BULK LABEL BACKFILL (WM-40 Outbound module)
 * --------------------------------------------
 * Generates labels for a list of orders missing tracking, one at a time.
 * Each order gets its own transaction — a single bad address or carrier
 * failure must not roll back labels already generated for other orders
 * in the same batch. Synchronous: expected batch size is single digits
 * to low tens (SMB missing-tracking backlog), well within a normal
 * request timeout.
 */
export const httpBulkGenerateShippingLabels = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { order_ids } = req.body;
  if (!Array.isArray(order_ids) || order_ids.length === 0) {
    return res.status(400).json({ error: 'order_ids must be a non-empty array' });
  }
  if (order_ids.length > 50) {
    return res.status(400).json({ error: 'Maximum 50 orders per batch' });
  }

  const results: Array<{
    orderId: string;
    success: boolean;
    trackingNumber?: string;
    alreadyExists?: boolean;
    error?: string;
  }> = [];

  for (const orderId of order_ids) {
    try {
      const result = await db.transaction(async (trx) => {
        await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

        const existing = await trx('order_shipment_tracking')
          .where({ shop_id: shopId, lasyncro_order_id: orderId })
          .orderBy('created_at', 'desc')
          .first();

        if (existing) {
          return {
            trackingNumber: existing.tracking_number,
            alreadyExists: true,
          };
        }

        const order = await trx('orders as o')
          .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
          .where({ 'o.lasyncro_order_id': orderId, 'o.shop_id': shopId })
          .select(
            'eim.external_order_id',
            'o.shipping_name',
            'o.shipping_address1',
            'o.shipping_address2',
            'o.shipping_city',
            'o.shipping_zip',
            'o.shipping_country_code',
          )
          .first();

        if (!order) {
          throw new Error('Order not found');
        }

        if (!order.shipping_name || !order.shipping_address1 || !order.shipping_city ||
            !order.shipping_zip || !order.shipping_country_code) {
          throw new Error('Incomplete shipping address');
        }

        const labelResult = await generateAndPersistLabel(trx, {
          shopId,
          lasyncroOrderId: String(orderId),
          pickBatchId: null,
          orderNumber: String(order.external_order_id),
          recipientName: order.shipping_name,
          recipientPhone:  order.shipping_phone ?? null,
          address1: order.shipping_address1,
          address2: order.shipping_address2 ?? null,
          city: order.shipping_city,
          recipientState: order.shipping_province ?? null,
          postalCode: order.shipping_zip,
          countryCode: order.shipping_country_code,
        });

        return { trackingNumber: labelResult.trackingNumber, alreadyExists: false };
      });

      results.push({ orderId, success: true, ...result });
    } catch (err: unknown) {
      results.push({ orderId, success: false, error: getErrorMessage(err) });
      console.error('[BULK_GENERATE_LABEL_ORDER_FAILED]', { shopId, orderId, error: getErrorMessage(err) });
    }
  }

  const succeeded = results.filter(r => r.success).length;
  const failed = results.length - succeeded;

  console.info('[BULK_GENERATE_LABEL_COMPLETE]', { shopId, total: results.length, succeeded, failed });
  return res.status(200).json({ results, summary: { total: results.length, succeeded, failed } });
};

// GET /api/v1/wms/live-activity
// Overview live operations map. Thin controller: the implementation lives in
// services/wms/liveActivity.service.ts, shared with the Orders handler below.
export const httpGetLiveActivity = async (req: Request, res: Response): Promise<void> => {
  const shopId = req.user?.shopId;
  if (!shopId) { res.status(401).json({ error: 'Unauthorized' }); return; }
  res.status(200).json(await getLiveActivity(shopId));
};

// GET /api/v1/wms/orders-live-activity
// ORD-UX-01 — Orders live operations map.
//
// A genuinely distinct handler, not an alias for httpGetLiveActivity: each
// controller carries exactly ONE commercial owner, so no single function is
// reachable behind two entitlement chains (CONTRACT-ENT-MOUNT-02). The shared
// query implementation sits below both, so the two endpoints cannot drift.
export const httpGetOrdersLiveActivity = async (req: Request, res: Response): Promise<void> => {
  const shopId = req.user?.shopId;
  if (!shopId) { res.status(401).json({ error: 'Unauthorized' }); return; }
  res.status(200).json(await getLiveActivity(shopId));
};


// SF-PROBLEM-BIN Phase A — shared Problem Bin quarantine endpoints.
// Server flag PROBLEM_BIN_QUARANTINE_ENABLED (default OFF) refuses every
// write and bin resolution before any database access.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LSU_RE = /^LSU-[A-Za-z0-9-]{1,16}$/;
const PROBLEM_BIN_DISABLED = { code: 'PROBLEM_BIN_QUARANTINE_DISABLED', error: 'Problem Bin quarantine is unavailable.' };

// S2 (0232): quarantine_reason is required — the minimal classification that
// separates routine recovery from damaged/defective stock. The Phase A UI does
// not send it yet (S5 dependency); the feature stays OFF until S5 ships.
function parseQuarantineBody(body: any): { lsu: string; bin: string; eventId: string; reason: QuarantineReason } | null {
  const { lasyncro_unit_id, problem_bin_location, device_event_id, quarantine_reason } = body ?? {};
  if (typeof lasyncro_unit_id !== 'string' || !LSU_RE.test(lasyncro_unit_id) ||
      typeof problem_bin_location !== 'string' || !problem_bin_location.trim() || problem_bin_location.length > 255 ||
      typeof device_event_id !== 'string' || !UUID_RE.test(device_event_id) ||
      !(QUARANTINE_REASONS as readonly unknown[]).includes(quarantine_reason)) return null;
  return { lsu: lasyncro_unit_id, bin: problem_bin_location, eventId: device_event_id, reason: quarantine_reason };
}
const QUARANTINE_BODY_ERROR = 'Exact LSU, Problem Bin, device event ID and quarantine reason (routine, damaged or defective) are required.';

async function runProblemBinWrite(res: Response, shopId: number, logContext: Record<string, unknown>,
  work: (trx: any) => Promise<unknown>) {
  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return work(trx);
    });
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.statusCode) return res.status(error.statusCode).json({ code: error.errorCode, error: error.message });
    if (error instanceof StowDestinationEligibilityError) return res.status(409).json({ code: error.code, error: error.message });
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ code: 'PROBLEM_BIN_SCAN_AMBIGUOUS', error: error.message });
    if (error.code === '23505') return res.status(409).json({ code: 'PROBLEM_BIN_DUPLICATE', error: 'This unit or event already has a quarantine record.' });
    console.error('[PROBLEM_BIN_QUARANTINE_FAILED]', { shopId, ...logContext, error: error.message });
    return res.status(500).json({ error: 'Unable to quarantine the unit. Retry the same scan.' });
  }
}

/** Read-only: lets clients show the action only when the server allows it. */
export const httpGetProblemBinStatus = async (req: Request, res: Response) => {
  if (!req.user?.shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  return res.status(200).json({ enabled: isProblemBinQuarantineEnabled(), registration_enabled: registrationEnabled(), registration_modes: registrationEnabled() ? ['exact','quantity'] : [] });
};

export const httpResolveProblemBin = async (req: Request, res: Response) => {
  if (!registrationEnabled() && !isProblemBinQuarantineEnabled()) return res.status(409).json(PROBLEM_BIN_DISABLED);
  const shopId = req.user?.shopId;
  if (!shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  const scan = req.query.scan;
  if (typeof scan !== 'string' || !scan.trim() || scan.length > 255) return res.status(400).json({ error: 'Scan a Problem Bin.' });
  try {
    const bin = await db.transaction(async (trx) => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      return resolveActiveProblemBin(trx, shopId, scan);
    });
    return res.status(200).json(bin);
  } catch (error: any) {
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ code: 'PROBLEM_BIN_SCAN_AMBIGUOUS', error: error.message });
    if (error.statusCode) return res.status(error.statusCode).json({ code: error.errorCode, error: error.message });
    console.error('[PROBLEM_BIN_RESOLVE_FAILED]', { shopId, error: error.message });
    return res.status(500).json({ error: 'Unable to resolve the Problem Bin. Retry the scan.' });
  }
};

// SCAN-ACT-01 RC-01 (#1328) — authoritative Free Scan quarantine outcome read.
// Not gated by PROBLEM_BIN_QUARANTINE_ENABLED: the flag governs new writes,
// never recovery of an already-committed receipt. Read-only transaction on the
// restricted role; RLS plus explicit shop/actor/context predicates mean another
// actor's, another tenant's, an uncommitted and an unknown operation are all
// indistinguishable 'unresolved'. Absence is never reported as not-committed,
// and a read failure is a 500, never 'unresolved'.
export const httpGetProblemBinOperationOutcome = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const deviceEventId = String(req.params.deviceEventId);
  if (!UUID_RE.test(deviceEventId)) return res.status(400).json({ error: 'A valid operation ID is required.' });
  try {
    const row = await db.transaction<{ operator_id: number; result: unknown } | undefined>(async (trx) => {
      await trx.raw('SET TRANSACTION READ ONLY');
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      const found: any = await trx('problem_bin_custody_events')
        .where({ shop_id: shopId, device_event_id: deviceEventId, operator_id: userId, context_kind: 'free_scan' })
        .first('operator_id', 'result');
      return found as { operator_id: number; result: unknown } | undefined;
    });
    if (!row) return res.status(200).json({ status: 'unresolved', operation_identity: deviceEventId });
    return res.status(200).json({ status: 'recorded', operation_identity: deviceEventId,
      operator_id: row.operator_id, result: row.result });
  } catch (error: any) {
    console.error('[PROBLEM_BIN_OUTCOME_READ_FAILED]', { shopId, deviceEventId, error: error?.message });
    return res.status(500).json({ error: 'Unable to confirm this operation right now. Do not repeat it; check again shortly.' });
  }
};

/** Stow adapter: same authorization as ordinary placement. */
export const httpQuarantineStow = async (req: Request, res: Response) => {
  if (!isProblemBinQuarantineEnabled()) return res.status(409).json(PROBLEM_BIN_DISABLED);
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const taskId = String(req.params.taskId);
  const body = parseQuarantineBody(req.body);
  if (!UUID_RE.test(taskId) || !body) return res.status(400).json({ error: QUARANTINE_BODY_ERROR });
  return runProblemBinWrite(res, shopId, { context: 'stow', taskId }, (trx) => quarantineStowUnit(trx, {
    shopId, stowTaskId: taskId, claimedBy: userId, lasyncroUnitId: body.lsu, problemBinLocation: body.bin, deviceEventId: body.eventId,
    quarantineReason: body.reason }));
};


// ── SF-PROBLEM-BIN Phase B S2 — barcode-verified resolution ────────────────
// Not gated by PROBLEM_BIN_QUARANTINE_ENABLED: units already in custody must
// stay resolvable. Authority is decided in the service (management vs
// designated problem solver) and re-proved by the 0232 event trigger.
const SCAN_MAX = 255;
const isScan = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= SCAN_MAX;

async function runProblemBinResolution(res: Response, shopId: number, logContext: Record<string, unknown>,
  work: (trx: any) => Promise<unknown>) {
  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return work(trx);
    });
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.statusCode) return res.status(error.statusCode).json({ code: error.errorCode, error: error.message });
    if (error instanceof StowDestinationEligibilityError) return res.status(409).json({ code: 'PROBLEM_BIN_DESTINATION_INELIGIBLE', error: error.code });
    if (error instanceof LocationCapacityExceededError) return res.status(409).json({ code: error.code, error: error.message, location_code: error.locationCode });
    if (error instanceof LocationIdentityAmbiguousError) return res.status(409).json({ code: 'PROBLEM_BIN_SCAN_AMBIGUOUS', error: error.message });
    const guard = typeof error.message === 'string' && error.message.match(/PROBLEM_BIN_[A-Z_]+|PROBLEM_SOLVER_[A-Z_]+/);
    if (error.code === 'P0001' && guard) return res.status(409).json({ code: guard[0], error: 'The resolution was refused by a custody guard.' });
    if (error.code === '23505') return res.status(409).json({ code: 'PROBLEM_BIN_DUPLICATE', error: 'This incident or event already has a resolution.' });
    console.error('[PROBLEM_BIN_RESOLUTION_FAILED]', { shopId, ...logContext, error: error.message });
    return res.status(500).json({ error: 'Unable to resolve the incident. Retry the same scan.' });
  }
}

function parseResolutionBody(body: any) {
  const { problem_bin_scan, lasyncro_unit_id, device_event_id, notes } = body ?? {};
  if (!isScan(problem_bin_scan) || typeof lasyncro_unit_id !== 'string' || !LSU_RE.test(lasyncro_unit_id) ||
      typeof device_event_id !== 'string' || !UUID_RE.test(device_event_id) ||
      (notes != null && (typeof notes !== 'string' || notes.length > 2000))) return null;
  return { problemBinScan: problem_bin_scan, unitScan: lasyncro_unit_id, deviceEventId: device_event_id, notes: notes ?? null };
}

/** Release to stock: Problem Bin → exact LSU → destination pick bin. */
export const httpReleaseProblemBinUnit = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const taskId = String(req.params.taskId);
  const body = parseResolutionBody(req.body);
  const destinationScan = req.body?.destination_scan;
  if (!UUID_RE.test(taskId) || !body || !isScan(destinationScan)) {
    return res.status(400).json({ error: 'Scan the Problem Bin, the exact LSU and a destination bin, with a device event ID.' });
  }
  return runProblemBinResolution(res, shopId, { action: 'release', taskId }, (trx) => resolveProblemBinIncident(trx, {
    shopId, actorId: userId, problemTaskId: taskId, action: 'release', destinationScan, ...body }));
};

/** Damaged/defective write-off (management only; route + service + DB trigger). */
export const httpWriteOffProblemBinUnit = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const taskId = String(req.params.taskId);
  const body = parseResolutionBody(req.body);
  const reason = req.body?.write_off_reason;
  if (!UUID_RE.test(taskId) || !body || !(WRITE_OFF_REASONS as readonly unknown[]).includes(reason)) {
    return res.status(400).json({ error: 'Scan the Problem Bin and the exact LSU, give a write-off reason (damaged or defective) and a device event ID.' });
  }
  return runProblemBinResolution(res, shopId, { action: 'write_off', taskId }, (trx) => resolveProblemBinIncident(trx, {
    shopId, actorId: userId, problemTaskId: taskId, action: 'write_off', writeOffReason: reason as WriteOffReason, ...body }));
};

// ── Per-member problem-solver designation (wms:problem:resolve, locked) ────
export const httpListProblemSolvers = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  return runProblemBinResolution(res, shopId, { action: 'list_problem_solvers' },
    async (trx) => ({ problem_solvers: await listProblemSolvers(trx, shopId, Number(req.user?.userId)) }));
};

export const httpGrantProblemSolver = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  const userId = Number(req.body?.user_id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'user_id must be a positive integer.' });
  return runProblemBinResolution(res, shopId, { action: 'grant_problem_solver', userId },
    (trx) => grantProblemSolver(trx, { shopId, actorId, userId }));
};

export const httpRevokeProblemSolver = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'userId must be a positive integer.' });
  return runProblemBinResolution(res, shopId, { action: 'revoke_problem_solver', userId },
    (trx) => revokeProblemSolver(trx, { shopId, actorId, userId }));
};


/** RC1330 — resolve only the caller's own legacy Free Scan operation. */
export const httpResolveQuarantineOutcome = async (
  req: Request,
  res: Response
) => {
  const shopId = req.user?.shopId;
  const actorId = req.user?.userId;

  if (!shopId || !actorId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const id = String(req.params.deviceEventId);
  const parsed = parseQuarantineBody(req.body);

  if (!UUID_RE.test(id) || !parsed || parsed.eventId !== id ||
      Object.keys(req.body).sort().join(',') !==
      'device_event_id,lasyncro_unit_id,problem_bin_location,quarantine_reason') {
    return res.status(400).json({
      code: 'INVALID_RECOVERY_REQUEST'
    });
  }

  const body = {
    device_event_id: parsed.eventId,
    lasyncro_unit_id: parsed.lsu,
    problem_bin_location: parsed.bin,
    quarantine_reason: parsed.reason
  };

  res.setHeader('Cache-Control', 'no-store');

  try {
    const result = await db.transaction(async trx => {
      await trx.raw(
        "SELECT set_config('app.current_tenant', ?, true)",
        [String(shopId)]
      );

      await lockRecoveryHierarchy(trx, shopId);

      const member = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: actorId })
        .whereNull('revoked_at')
        .forShare().first('role');

      if (!member ||
          !['owner', 'admin', 'operator'].includes(member.role)) {
        throw Object.assign(new Error('RECOVERY_FORBIDDEN'), {
          statusCode: 403,
          errorCode: 'RECOVERY_FORBIDDEN'
        });
      }

      const recorded = await trx('problem_bin_custody_events')
        .where({
          shop_id: shopId,
          operator_id: actorId,
          device_event_id: id,
          context_kind: 'free_scan'
        }).first();

      if (recorded) {
        assertScanActRecoveryRequest({
          device_event_id: recorded.device_event_id,
          lasyncro_unit_id: recorded.lasyncro_unit_id,
          problem_bin_location: recorded.problem_bin_scan,
          quarantine_reason: recorded.quarantine_reason
        }, body);

        return {
          status: 'recorded',
          operation_identity: id,
          operator_id: actorId,
          result: recorded.result
        };
      }

      await recordScanActNoncommitment(
        trx, shopId, actorId,
        'problem-bin-quarantine', id, body
      );

      return {
        status: 'not_committed',
        operation_identity: id,
        operator_id: actorId,
        request: body
      };
    });

    return res.json(result);
  } catch (error: any) {
    return res.status(error.statusCode ?? 500).json({
      code: error.errorCode ?? 'SCAN_ACT_RECOVERY_UNCONFIRMED'
    });
  }
};
