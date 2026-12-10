// apps/backend/src/services/wms/packScan.service.ts
import type { Knex } from 'knex';
import { anchorPackOrders, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { randomUUID } from 'crypto';
import {
  assertOrderPackEligible,
  getOrderPackEligibility,
  type PackEligibilityLine,
} from './packEligibility.service.js';
import { resolveBarcode } from './barcodeResolution.service.js';
import {
  allocateScanToParcel,
  finalizeOrderParcels,
  readOrderParcels,
  type ParcelReadiness,
  type OrderParcelView,
  type ParcelRef,
} from './packParcel.service.js';
import { meterPackedOrder } from '../billing/packOrderMetering.service.js';
import type { BillingUsageNotificationIntent } from '../billing/billingUsageThreshold.service.js';
import {
  dispatchBatchReadyToShipNotification,
  persistBatchReadyToShipAlert,
} from './wmsAlerts.service.js';
import { dispatchNotification } from '../notifications/notificationDispatch.service.js';
import {
  PackSessionError,
  activateOrderPackWork,
  assertPackSessionWrite,
  closePackOrderSession,
  recordPackSessionActivity,
} from './packOrderSession.service.js';

/** Contract r7 DO-5: batch states in which a fenced Pack write may run (and activate). */
const PACK_WRITABLE_BATCH_STATUSES = ['pick_complete', 'packing'];

/**
 * SF-PACK-COMMERCIAL-B1 — side effects a Pack closure may only perform after
 * its transaction commits. Callers create one, pass it into the transaction,
 * and call dispatchPackCommitEffects ONLY after a successful commit; a rolled
 * back closure therefore never notifies anyone.
 */
export interface PackCommitEffects {
  billingNotifications: BillingUsageNotificationIntent[];
  readyToShipBatchIds: string[];
}

export function newPackCommitEffects(): PackCommitEffects {
  return { billingNotifications: [], readyToShipBatchIds: [] };
}

export function dispatchPackCommitEffects(shopId: number, effects: PackCommitEffects): void {
  for (const n of effects.billingNotifications) {
    void dispatchNotification({
      shopId,
      broadcastToRole: 'owner',
      payload: {
        title: n.title,
        body: n.body,
        data: { route: n.route, alert_type: 'billing_usage_threshold' },
      },
    }).catch((err) => {
      console.error('[PACK_CLOSURE][BILLING_USAGE_NOTIFICATION_FAILED]', {
        shopId, err: err instanceof Error ? err.message : String(err),
      });
    });
  }
  for (const batchId of effects.readyToShipBatchIds) {
    dispatchBatchReadyToShipNotification(shopId, batchId);
  }
}

/**
 * PACK SCAN SERVICE
 * -----------------
 * Confirms one Pack verification during a pack session.
 *
 * Differences from pick scan:
 * - No inventory movement — deduction already written at pick scan
 * - Order-centric — packer works per order, not per location
 * - Writes pack_scan_log + an append-only pack_scan audit row (provenance)
 *
 * SF-PACK-LSU-ENFORCEMENT-01 — three verification methods, never conflated:
 * - exact_lsu        one LSU from this batch/line's Pick custody (lineage, or
 *                    an active quantity settlement); quantity 1; pack_scan_log
 *                    carries the unit.
 * - product_barcode  UQ-07: a submitted product barcode resolved SERVER-SIDE in
 *                    this transaction and verified against the order line;
 *                    pack_scan_log carries NO unit (count is never exact
 *                    evidence).
 * - manual_fallback  UQ-07: owner/admin only, with a reason; same ceilings as
 *                    product_barcode, so it can never cover an LSU-required unit.
 * Generic quantity is bounded by the line's generic allowance (UQ-01 Option D,
 * see packEligibility.service). Pack never writes Pick lineage/settlement,
 * never touches units outside this batch/line custody, and never moves stock.
 *
 * Idempotency:
 * - Exact LSU scans guard confirmed unit identity within the shop and batch
 * - Generic scans are bounded by the generic allowance, and a client_event_id
 *   replay is refused (PACK_SCAN_ALREADY_RECORDED) under the batch row lock
 *
 * Caller must:
 * - Operate within a transaction
 * - Have SET LOCAL "app.current_tenant" active
 */

export const PACK_PRODUCT_BARCODE_REQUIRED = 'PACK_PRODUCT_BARCODE_REQUIRED';
export const PACK_PRODUCT_BARCODE_NOT_RECOGNISED = 'PACK_PRODUCT_BARCODE_NOT_RECOGNISED';
export const PACK_GENERIC_LSU_NOT_ALLOWED = 'PACK_GENERIC_LSU_NOT_ALLOWED';
export const PACK_MANUAL_FALLBACK_NOT_AUTHORIZED = 'PACK_MANUAL_FALLBACK_NOT_AUTHORIZED';
export const PACK_MANUAL_REASON_REQUIRED = 'PACK_MANUAL_REASON_REQUIRED';
export const PACK_LSU_VERIFICATION_REQUIRED = 'PACK_LSU_VERIFICATION_REQUIRED';
export const PACK_GENERIC_QUANTITY_EXCEEDS_ELIGIBLE = 'PACK_GENERIC_QUANTITY_EXCEEDS_ELIGIBLE';
export const PACK_SCAN_ALREADY_RECORDED = 'PACK_SCAN_ALREADY_RECORDED';
export const PACK_UNIT_NOT_IN_PICK_CUSTODY = 'PACK_UNIT_NOT_IN_PICK_CUSTODY';

/** UQ-07 rule 6: roles that may perform an audited manual fallback. */
export const PACK_MANUAL_FALLBACK_ROLES: readonly string[] = ['owner', 'admin'];
const MANUAL_REASON_MIN_LENGTH = 3;

export type GenericPackVerification =
  | { method: 'product_barcode'; scannedValue: string }
  | { method: 'manual_fallback'; reason: string; actorRoles: readonly string[] };

export interface PackScanInput {
  pickBatchId: string;
  lasyncroOrderId: string;
  /**
   * Required for exact LSU scans and manual fallback. A product-barcode scan
   * may omit it: the line is then chosen from the server-resolved variant.
   */
  lasyncroLineItemId?: string;
  /** Client-asserted variant (legacy). Never authoritative over a resolved barcode. */
  lasyncroVariantId?: string;
  lasyncroUnitId?: string; // exact LSU- unit (WEB-PACK-02)
  /** Required whenever no exact unit is given (UQ-07). */
  generic?: GenericPackVerification;
  /** Optional client idempotency key; a replay is refused without writes. */
  clientEventId?: string;
  quantityConfirmed: number;
  scannedBy: number;
  shopId: number;
  /**
   * SF-PACK-B2-1-ORDER-SESSION (B2-S11, OD-6): the caller's CURRENT order
   * session id. Required — there is no tokenless path. Validated under the
   * batch row lock before any read that could lead to a write.
   */
  packSessionId: unknown;
  /** S3 C02: packaging chosen for Package 1 before its first scan (validated; else the shop default applies). */
  firstPackagingProfileId?: unknown;
}

/** Server-confirmed per-line Pack progress (snake_case for API responses). */
export interface PackLineProgress {
  lasyncro_line_item_id: string;
  packed_quantity: number;
  packable_quantity: number;
  lsu_required_quantity: number;
  lsu_outstanding_quantity: number;
  generic_remaining_quantity: number;
  pack_scanned: boolean;
  /** Back-compat: true when this line has LSU-required units (Option D). */
  has_tracked_unit: boolean;
}

export function toLineProgress(
  line: PackEligibilityLine | undefined,
  orderPackable: boolean,
  lineItemId: string
): PackLineProgress {
  return {
    lasyncro_line_item_id: lineItemId,
    packed_quantity: line?.packedQuantity ?? 0,
    packable_quantity: line?.packableQuantity ?? 0,
    lsu_required_quantity: line?.lsuRequiredQuantity ?? 0,
    lsu_outstanding_quantity: line?.lsuOutstandingQuantity ?? 0,
    generic_remaining_quantity: line?.genericRemainingQuantity ?? 0,
    pack_scanned: orderPackable && !!line &&
      line.packedQuantity >= line.packableQuantity && line.lsuOutstandingQuantity === 0,
    has_tracked_unit: (line?.lsuRequiredQuantity ?? 0) > 0,
  };
}

export interface PackScanResult {
  scan_id: string;
  order_complete: boolean; // true when every line has reached its Pack quantity ceiling
  order_packed: boolean;   // SF-PACK-UX-01: server-authoritative — order is now `packed`
  batch_complete: boolean; // SF-PACK-UX-01: this closure completed the whole batch
  /** SF-PACK-LSU-ENFORCEMENT-01: the verified line and server-confirmed progress. */
  lasyncro_line_item_id: string;
  verification_method: 'exact_lsu' | 'product_barcode' | 'manual_fallback';
  lines: PackLineProgress[];
  /** SF-SHIP-OPERATIONS-S1: the parcel this scan was allocated to; null for a legacy (pre-S1) order. */
  parcel: ParcelRef | null;
  /** S1 (F1): contents finality only; physical closure and dispatch readiness are never inferred. */
  parcel_readiness: ParcelReadiness | null;
  /** S2: the order's full parcel view after this scan (same transaction); null for a legacy order. */
  parcels: OrderParcelView | null;
}

export interface PackClosureResult {
  /** The order is `packed` (or later) after this call. */
  orderPacked: boolean;
  /** This call performed the packing → packed transition. */
  transitioned: boolean;
  /** This call moved the batch to `pack_complete`. */
  batchComplete: boolean;
}

const PACKED_OR_LATER = ['packed', 'shipped', 'partially_shipped'];

/**
 * Explicit pre-Pack statuses a closure may promote to `packed`.
 * `picked` covers an order that awaited an owner decision when Pack was
 * claimed (the claim moves only executable orders to `packing`) and was
 * authorized afterwards (CORRECTION-03 / B1). Anything else — awaiting_pick,
 * picking, cancelled, or packed-or-later — is never transitioned here.
 */
const PACK_CLOSABLE_FROM = ['packing', 'picked'];

/**
 * SF-PACK-UX-01 — the single Pack closure path.
 * ---------------------------------------------
 * Shared by the final verified contents scan (auto-completion) and the legacy
 * LSO invoice scan, so the two can never diverge.
 *
 * Completion is computed from persisted Pack evidence only
 * (getOrderPackEligibility: authorization + per-line packable ceilings, which
 * already honour approved partial shipments without fabricating units). An
 * order the eligibility service does not consider packable and evidence-
 * complete is never closed, whatever the client believes.
 *
 * Concurrency: the batch row is locked FOR UPDATE first, so concurrent Pack
 * closures within one batch serialize and each re-reads committed evidence
 * (READ COMMITTED: statements after the lock see the winner's rows). Without
 * this, two final scans committing concurrently could each miss the other's
 * evidence and leave a fully verified order `packing`, or both miss the
 * batch's last open order.
 *
 * Only PACK_CLOSABLE_FROM → `packed` is performed, and only inside an active
 * `packing` batch for an order the eligibility service found to be a batch
 * member, authorized and evidence-complete; packed/shipped orders are reported
 * as already packed and never rewritten. Ship status and Shopify fulfillment
 * are untouched: Pack completion is not shipment.
 *
 * Caller must hold a transaction with `app.current_tenant` set.
 */
export async function closeOrderPackIfComplete(
  trx: Knex.Transaction,
  input: { shopId: number; pickBatchId: string; lasyncroOrderId: string },
  effects: PackCommitEffects = newPackCommitEffects()
): Promise<PackClosureResult> {
  const { shopId, pickBatchId, lasyncroOrderId } = input;
  const notPacked: PackClosureResult = { orderPacked: false, transitioned: false, batchComplete: false };

  const batch = await trx('pick_batches')
    .where({ pick_batch_id: pickBatchId, shop_id: shopId })
    .forUpdate()
    .first('status');
  if (!batch) return notPacked;

  const eligibility = await getOrderPackEligibility(trx, { shopId, pickBatchId, lasyncroOrderId });
  if (!eligibility || !eligibility.packable || !eligibility.packEvidenceComplete) return notPacked;

  const ows = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('status');
  if (ows && PACKED_OR_LATER.includes(ows.status)) {
    return { orderPacked: true, transitioned: false, batchComplete: false };
  }
  // Orders outside the explicit pre-Pack states, or in a batch that is not
  // actively packing, are never promoted by a closure.
  if (!ows || !PACK_CLOSABLE_FROM.includes(ows.status) || batch.status !== 'packing') return notPacked;

  const packedAt = new Date();
  const updated = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .whereIn('status', PACK_CLOSABLE_FROM)
    .update({
      status: 'packed',
      packed_at: packedAt,
      status_updated_at: packedAt,
      updated_at: packedAt,
    });
  if (updated !== 1) return notPacked;

  // SF-PACK-B2-1-ORDER-SESSION (B2-S12) — the order's session ends in THIS
  // transaction, immediately after the authoritative packing → packed
  // transition. A later refusal (e.g. metering) rolls it back with the closure.
  await closePackOrderSession(trx, { shopId, batchId: pickBatchId, orderId: lasyncroOrderId });

  // SF-SHIP-OPERATIONS-S1 (F1) — the final verified contents finalize the open parcel in THIS
  // transaction (logical closure only; never physical sealing or dispatch readiness). Rolls back with
  // the closure. Legacy orders without parcels are untouched.
  await finalizeOrderParcels(trx, { shopId, batchId: pickBatchId, orderId: lasyncroOrderId });

  // SF-PACK-COMMERCIAL-B1 — commercial enforcement for exactly this newly
  // packed order, in this transaction. A refusal (cancellation before the
  // first committed scan, Starter cap, unsupported provider) rolls back closure,
  // including the scan that triggered it.
  const metering = await meterPackedOrder(trx, { shopId, pickBatchId, lasyncroOrderId, occurredAt: packedAt });
  const billingNotification = metering.metered ? metering.notification : null;

  // Batch lifecycle is separate and never meters. Complete the batch only once
  // every member order (held ones included) is packed. Membership drives the
  // count (LEFT JOIN): a member without a warehouse-status row is unpacked.
  const unpackedCount = await trx('pick_batch_orders as pbo')
    .leftJoin('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'pbo.lasyncro_order_id')
    .where({ 'pbo.pick_batch_id': pickBatchId, 'pbo.shop_id': shopId })
    .where((q) => q.whereNull('ows.status').orWhereNotIn('ows.status', PACKED_OR_LATER))
    .count<{ count: string }>('pbo.lasyncro_order_id as count')
    .first();
  const batchComplete = Number(unpackedCount?.count ?? 0) === 0;

  if (batchComplete) {
    const completed = await trx('pick_batches')
      .where({ pick_batch_id: pickBatchId, shop_id: shopId, status: 'packing' })
      .update({ status: 'pack_complete', pack_completed_at: packedAt, updated_at: packedAt });
    if (completed === 1) {
      await persistBatchReadyToShipAlert(trx, { shopId, batchId: pickBatchId });
      effects.readyToShipBatchIds.push(pickBatchId);
    }
    console.info('[PACK_BATCH_COMPLETE]', { pick_batch_id: pickBatchId, shopId });
  }
  if (billingNotification) effects.billingNotifications.push(billingNotification);

  console.info('[PACK_ORDER_PACKED]', {
    lasyncro_order_id: lasyncroOrderId, pick_batch_id: pickBatchId, batch_complete: batchComplete, shopId,
  });
  return { orderPacked: true, transitioned: true, batchComplete };
}

export async function confirmPackScan(
  trx: Knex.Transaction,
  input: PackScanInput,
  effects: PackCommitEffects = newPackCommitEffects()
): Promise<PackScanResult> {
  const {
    pickBatchId,
    lasyncroOrderId,
    lasyncroUnitId,
    generic,
    clientEventId,
    quantityConfirmed,
    scannedBy,
    shopId,
  } = input;

  // 0. Input contract (no DB access): every Pack verification is either an
  //    exact LSU or a UQ-07 generic verification. Nothing else can write.
  if (lasyncroUnitId) {
    if (quantityConfirmed !== 1) {
      throw new Error(`[PACK_SCAN] Exact LSU verification confirms exactly one unit: ${quantityConfirmed}`);
    }
  } else if (!generic) {
    throw new Error(`${PACK_PRODUCT_BARCODE_REQUIRED}:no product barcode or manual fallback`);
  } else if (generic.method === 'product_barcode') {
    if (!generic.scannedValue?.trim()) {
      throw new Error(`${PACK_PRODUCT_BARCODE_REQUIRED}:empty scanned_value`);
    }
  } else {
    if (!generic.actorRoles.some((r) => PACK_MANUAL_FALLBACK_ROLES.includes(r))) {
      throw new Error(`${PACK_MANUAL_FALLBACK_NOT_AUTHORIZED}:requires owner or admin`);
    }
    if ((generic.reason ?? '').trim().length < MANUAL_REASON_MIN_LENGTH) {
      throw new Error(`${PACK_MANUAL_REASON_REQUIRED}:reason must be at least ${MANUAL_REASON_MIN_LENGTH} characters`);
    }
    if (!input.lasyncroLineItemId) {
      throw new Error('[PACK_SCAN] Line item not found in batch: manual fallback requires an explicit line');
    }
  }

  // FK writes below must wait on the order before owning the batch.
  if (!(await anchorPackOrders(trx, shopId, [lasyncroOrderId]))) {
    throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  }
  enterPackBatchPhase(trx);

  // 1. Validate batch is in 'packing' status.
  // SF-PACK-UX-01: FOR UPDATE serializes Pack scans within a batch so the
  // cumulative-evidence checks below see every committed scan.
  const batch = await trx('pick_batches')
    .where({ pick_batch_id: pickBatchId, shop_id: shopId })
    .select('status')
    .forUpdate()
    .first();

  if (!batch) throw new Error(`[PACK_SCAN] Batch not found: ${pickBatchId}`);
  // Contract r7 DO-5: a Pack write may run while the batch is `pick_complete`
  // (its first accepted write activates Pack work below) or `packing`. Every
  // other batch state is refused here, before the session fence, exactly as before.
  if (!PACK_WRITABLE_BATCH_STATUSES.includes(batch.status)) {
    throw new Error(`[PACK_SCAN] Batch not in packing status: ${batch.status}`);
  }

  // 1a. SF-PACK-B2-1-ORDER-SESSION (B2-S11, OD-6) — the ORDER session fence
  // replaces the retired batch-level packed_by owner check. Under the batch
  // lock (lock order batch → session): the scanner must present the current,
  // custody-acknowledged session of THIS order in THIS batch. Absent, forged,
  // foreign and superseded tokens throw PackSessionError with no write.
  // r7: for a pick_complete batch the fence (and custody) answer first, so a
  // stale, foreign, tokenless or custody-pending session is never masked by
  // the batch lifecycle.
  const packSession = await assertPackSessionWrite(trx, {
    shopId, batchId: pickBatchId, orderId: lasyncroOrderId, userId: scannedBy, sessionId: input.packSessionId,
  });

  const epochRow = await trx('order_warehouse_status as ows')
    .where({ 'ows.lasyncro_order_id': lasyncroOrderId })
    .select(trx.raw("to_jsonb(ows)->>'pack_verification_epoch' AS epoch")).first();
  const verificationEpoch: string | null = epochRow?.epoch ?? null;

  // 1b. Replay guard (serialized by the batch row lock above).
  if (clientEventId) {
    const prior = await trx('operator_audit_log')
      .where({ shop_id: shopId, action_type: 'pack_scan', entity_type: 'pick_batch', entity_id: pickBatchId })
      .whereRaw(`metadata->>'client_event_id' = ?`, [clientEventId])
      .first('metadata');
    if (prior) {
      const meta = typeof prior.metadata === 'string' ? JSON.parse(prior.metadata) : prior.metadata;
      throw new Error(`${PACK_SCAN_ALREADY_RECORDED}:${meta?.pack_scan_id ?? ''}`);
    }
  }

  // 2. UQ-07 — resolve the submitted product barcode server-side, inside this
  //    transaction and tenant. An LSU is never accepted as a product scan.
  let resolvedVariantId: string | null = null;
  let resolutionMethod: string | null = null;
  let scannedValue: string | null = null;
  if (!lasyncroUnitId && generic?.method === 'product_barcode') {
    scannedValue = generic.scannedValue.trim();
    if (scannedValue.startsWith('LSU-')) {
      throw new Error(`${PACK_GENERIC_LSU_NOT_ALLOWED}:scan the LSU as an exact unit`);
    }
    const resolved = await resolveBarcode(trx, shopId, scannedValue);
    if (!resolved) throw new Error(`${PACK_PRODUCT_BARCODE_NOT_RECOGNISED}:${scannedValue}`);
    if (resolved.resolution_method === 'unit_barcode') {
      throw new Error(`${PACK_GENERIC_LSU_NOT_ALLOWED}:scan the LSU as an exact unit`);
    }
    resolvedVariantId = resolved.lasyncro_variant_id;
    resolutionMethod = resolved.resolution_method;
  }

  // 3. Resolve the order line, always inside this order and batch.
  let lasyncroLineItemId = input.lasyncroLineItemId;
  if (!lasyncroLineItemId) {
    const candidates: string[] = await trx('order_line_items as oli')
      .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'oli.lasyncro_order_id')
      .where({
        'oli.lasyncro_order_id': lasyncroOrderId,
        'oli.lasyncro_variant_id': resolvedVariantId,
        'pbo.pick_batch_id': pickBatchId,
        'pbo.shop_id': shopId,
      })
      .orderBy('oli.lasyncro_line_item_id')
      .pluck('oli.lasyncro_line_item_id');
    if (candidates.length === 0) {
      throw new Error(
        `[PACK_SCAN] Variant mismatch — scanned: ${resolvedVariantId}, expected: a line of order ${lasyncroOrderId}`
      );
    }
    const progress = await getOrderPackEligibility(trx, { shopId, pickBatchId, lasyncroOrderId });
    lasyncroLineItemId = candidates.find((id) =>
      (progress?.lines.find((l) => l.lasyncroLineItemId === id)?.genericRemainingQuantity ?? 0) > 0
    ) ?? candidates[0];
  }

  const lineItem = await trx('order_line_items as oli')
    .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'oli.lasyncro_order_id')
    .where({
      'oli.lasyncro_line_item_id': lasyncroLineItemId,
      'oli.lasyncro_order_id': lasyncroOrderId,
      'pbo.pick_batch_id': pickBatchId,
      'pbo.shop_id': shopId,
    })
    .select('oli.lasyncro_variant_id', 'oli.quantity')
    .first();

  if (!lineItem) throw new Error(`[PACK_SCAN] Line item not found in batch: ${lasyncroLineItemId}`);
  const lasyncroVariantId: string = lineItem.lasyncro_variant_id;

  // 4. Product gate — the line's variant is authoritative; a client-asserted
  //    variant can only narrow, never override, the resolved barcode.
  if (input.lasyncroVariantId && input.lasyncroVariantId !== lasyncroVariantId) {
    throw new Error(
      `[PACK_SCAN] Variant mismatch — scanned: ${input.lasyncroVariantId}, expected: ${lasyncroVariantId}`
    );
  }
  if (resolvedVariantId && resolvedVariantId !== lasyncroVariantId) {
    throw new Error(
      `[PACK_SCAN] Variant mismatch — scanned: ${resolvedVariantId}, expected: ${lasyncroVariantId}`
    );
  }

  // 5. Exact LSU — must be this batch/line's Pick custody (lineage, or an
  //    active quantity settlement: UQ-01 rule 4) and still physically picked.
  let pickCustody: 'pick_lineage' | 'pick_settlement' | null = null;
  let unitLsuRequired = false;
  let reverifiedPackedUnit = false;
  // SF-PACK-REPLACEMENT-RECOVERY-001: a verified replacement acquisition is
  // custody of this batch line, like Pick lineage (exact) or settlement.
  const cyclesEnabled = process.env.PACK_EXCEPTION_CYCLES_ENABLED === 'true';
  const acquisitionCustodySql = cyclesEnabled ? `
      UNION ALL
      SELECT CASE WHEN au.exact_scanned THEN 'pick_lineage' ELSE 'pick_settlement' END AS kind
      FROM pack_replacement_acquisition_units au
      JOIN pack_replacement_acquisitions a ON a.shop_id = au.shop_id AND a.operation_id = au.operation_id
      WHERE au.shop_id = ? AND au.lasyncro_unit_id = ?
        AND a.pick_batch_id = ? AND a.lasyncro_line_item_id = ?
        AND a.lasyncro_variant_id = ?` : '';
  if (lasyncroUnitId) {
    const recovered = await trx('orders')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
      .whereRaw(
        "shopify_amendment_pending->'recovered_units' @> ?::jsonb",
        [JSON.stringify([{
          line_id: lasyncroLineItemId,
          unit_id: lasyncroUnitId,
        }])]
      )
      .first('lasyncro_order_id');

    if (recovered) {
      throw new Error(
        `${PACK_UNIT_NOT_IN_PICK_CUSTODY}:${lasyncroUnitId}:recovered`
      );
    }

    const custody = await trx.raw(
      `
      SELECT 'pick_lineage' AS kind
      FROM pick_scan_unit_lineage pul
      JOIN pick_scan_log psl ON psl.scan_id = pul.scan_id AND psl.shop_id = pul.shop_id
      WHERE pul.shop_id = ? AND pul.lasyncro_unit_id = ?
        AND psl.pick_batch_id = ? AND psl.lasyncro_line_item_id = ?
        AND psl.lasyncro_variant_id = ? AND psl.status = 'confirmed'
      UNION ALL
      SELECT 'pick_settlement' AS kind
      FROM pick_scan_unit_settlement pus
      JOIN pick_scan_log psl ON psl.scan_id = pus.scan_id AND psl.shop_id = pus.shop_id
      WHERE pus.shop_id = ? AND pus.lasyncro_unit_id = ?
        AND psl.pick_batch_id = ? AND psl.lasyncro_line_item_id = ?
        AND psl.lasyncro_variant_id = ? AND psl.status = 'confirmed'
        AND pus.released_at IS NULL
      ${acquisitionCustodySql}
      `,
      [
        shopId, lasyncroUnitId, pickBatchId, lasyncroLineItemId, lasyncroVariantId,
        shopId, lasyncroUnitId, pickBatchId, lasyncroLineItemId, lasyncroVariantId,
        ...(cyclesEnabled
          ? [shopId, lasyncroUnitId, pickBatchId, lasyncroLineItemId, lasyncroVariantId]
          : []),
      ]
    );
    const kinds: string[] = custody.rows.map((r: { kind: string }) => r.kind);
    if (kinds.length === 0) {
      throw new Error(`[PACK_SCAN] No confirmed Pick evidence for unit: ${lasyncroUnitId}`);
    }
    pickCustody = kinds.includes('pick_lineage') ? 'pick_lineage' : 'pick_settlement';

    const unit = await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId, lasyncro_variant_id: lasyncroVariantId })
      .forUpdate()
      .first('status', 'label_printed_at');
    if (unit?.status === 'packed') {
      // Fresh verification after a resolved exception cycle: a unit verified
      // under a superseded epoch of THIS order line stays physically packed
      // and is re-verified under the current epoch without a second custody
      // transition. Historical scans are never rewritten. Written-off units
      // are never 'packed' and remain refused below.
      if (!verificationEpoch) {
        throw new Error(`[PACK_SCAN] Unit already scanned at pack: ${lasyncroUnitId}`);
      }
      const superseded = await trx('pack_scan_log')
        .where({
          shop_id: shopId, pick_batch_id: pickBatchId, lasyncro_order_id: lasyncroOrderId,
          lasyncro_line_item_id: lasyncroLineItemId, lasyncro_unit_id: lasyncroUnitId, status: 'confirmed',
        })
        .whereRaw("(to_jsonb(pack_scan_log)->>'verification_epoch') IS DISTINCT FROM ?::text", [verificationEpoch])
        .first('scan_id');
      if (!superseded) {
        throw new Error(`[PACK_SCAN] Unit already scanned at pack: ${lasyncroUnitId}`);
      }
      reverifiedPackedUnit = true;
    } else if (!unit || unit.status !== 'picked') {
      throw new Error(`${PACK_UNIT_NOT_IN_PICK_CUSTODY}:${lasyncroUnitId}:${unit?.status ?? 'missing'}`);
    }
    unitLsuRequired = pickCustody === 'pick_lineage' || unit.label_printed_at != null;
  }

  /**
   * 6. PACK AUTHORIZATION GATE (GH-1086 / PACK-GATE-01) — the mutation
   * boundary: commercial authorization and the physical Pick ceiling, before
   * any write.
   */
  const eligibility = await assertOrderPackEligible(trx, {
    shopId,
    pickBatchId,
    lasyncroOrderId,
    lasyncroLineItemId,
    quantityConfirmed,
  });
  const line = eligibility.lines.find((l) => l.lasyncroLineItemId === lasyncroLineItemId);
  if (!line) throw new Error(`[PACK_SCAN] Line item not found in batch: ${lasyncroLineItemId}`);

  // 7. Identity ceiling (UQ-01 Option D): quantity never substitutes for an
  //    LSU-required unit. Exact scans of generic-eligible settled units draw on
  //    the same generic allowance.
  const identityDetail =
    `requested=${quantityConfirmed},generic_remaining=${line.genericRemainingQuantity},` +
    `lsu_outstanding=${line.lsuOutstandingQuantity}`;
  if (!lasyncroUnitId || !unitLsuRequired) {
    if (quantityConfirmed > line.genericRemainingQuantity) {
      throw new Error(
        line.lsuOutstandingQuantity > 0
          ? `${PACK_LSU_VERIFICATION_REQUIRED}:${identityDetail}`
          : `${PACK_GENERIC_QUANTITY_EXCEEDS_ELIGIBLE}:${identityDetail}`
      );
    }
  }

  // 8. Exact duplicate guard (a unit is verified at most once per batch).
  if (lasyncroUnitId) {
    const existingScan = await trx('pack_scan_log')
      .where({ shop_id: shopId, pick_batch_id: pickBatchId, lasyncro_unit_id: lasyncroUnitId, status: 'confirmed' })
      .whereRaw("(to_jsonb(pack_scan_log)->>'verification_epoch') IS NOT DISTINCT FROM ?::text", [verificationEpoch])
      .first('scan_id');
    if (existingScan) throw new Error(`[PACK_SCAN] Unit already scanned at pack: ${lasyncroUnitId}`);
  }

  // 8b. Contract r7 DO-5 / DO-6 — Pack-work activation. Every refusal check
  // above has passed (fence, custody, replay, product, line, unit custody,
  // eligibility, identity ceiling, duplicate). If this order's Pack work is not
  // yet active (a decision-only session after approval, a takeover, or a
  // pick_complete batch), activate it now, in THIS transaction and under the
  // batch lock, before any Pack evidence is written: order picked → packing,
  // batch pick_complete → packing, one pending invoice job, one audit row.
  // Idempotent for active orders; any later failure rolls it back. Never meters.
  await activateOrderPackWork(trx, {
    shopId, batchId: pickBatchId, orderId: lasyncroOrderId, userId: scannedBy,
    sessionId: packSession.id, trigger: 'pack_write',
  });

  const scannedAt = new Date();
  const scanId = randomUUID();
  const verificationMethod: PackScanResult['verification_method'] = lasyncroUnitId
    ? 'exact_lsu'
    : generic!.method;

  // 9. Pack evidence. A generic verification never carries a unit identity.
  await trx('pack_scan_log').insert({
    scan_id: scanId,
    ...(verificationEpoch ? { verification_epoch: verificationEpoch } : {}),
    shop_id: shopId,
    pick_batch_id: pickBatchId,
    lasyncro_order_id: lasyncroOrderId,
    lasyncro_line_item_id: lasyncroLineItemId,
    lasyncro_variant_id: lasyncroVariantId,
    lasyncro_unit_id: lasyncroUnitId ?? null,
    quantity_confirmed: quantityConfirmed,
    status: 'confirmed',
    scanned_by: scannedBy,
    scanned_at: scannedAt,
  });

  // 9b. SF-SHIP-OPERATIONS-S1 — allocate this exact evidence row to one parcel, atomically with it
  //     (Package 1 opens implicitly). Still under the order anchor → batch → session prefix above.
  const parcel = await allocateScanToParcel(trx, {
    shopId, batchId: pickBatchId, orderId: lasyncroOrderId, sessionId: packSession.id, userId: scannedBy,
    scanId, lineItemId: lasyncroLineItemId!, unitId: lasyncroUnitId ?? null, quantity: quantityConfirmed,
    verificationEpoch, reverifiedUnit: reverifiedPackedUnit, firstPackagingProfileId: input.firstPackagingProfileId,
  });

  // 10. UQ-07 provenance — append-only operator audit, written in THIS
  //     transaction and fail-closed (deliberately not the error-swallowing
  //     writeAuditLog helper): Pack evidence never commits without it.
  const common = {
    pack_scan_id: scanId,
    verification_method: verificationMethod,
    quantity: quantityConfirmed,
    lasyncro_order_id: lasyncroOrderId,
    lasyncro_line_item_id: lasyncroLineItemId,
    lasyncro_variant_id: lasyncroVariantId,
    client_event_id: clientEventId ?? null,
  };
  const metadata = lasyncroUnitId
    ? { ...common, lasyncro_unit_id: lasyncroUnitId, pick_custody: pickCustody, lsu_required: unitLsuRequired }
    : generic!.method === 'product_barcode'
      ? { ...common, scanned_value: scannedValue, resolution_method: resolutionMethod, resolved_variant_id: resolvedVariantId }
      : {
          ...common,
          scanned_value: null,
          manual_reason: generic!.reason.trim(),
          authorized_roles: generic!.actorRoles.filter((r) => PACK_MANUAL_FALLBACK_ROLES.includes(r)),
        };
  await trx('operator_audit_log').insert({
    shop_id: shopId,
    operator_id: scannedBy,
    action_type: 'pack_scan',
    entity_type: 'pick_batch',
    entity_id: pickBatchId,
    metadata: JSON.stringify(metadata),
    occurred_at: scannedAt,
  });

  // 11. Batch activity + units_packed
  await trx('pick_batches')
    .where({ pick_batch_id: pickBatchId, shop_id: shopId })
    .update({
      units_packed: trx.raw('units_packed + ?', [quantityConfirmed]),
      pack_last_activity_at: scannedAt,
      updated_at: scannedAt,
    });

  // 11b. B2-S5 — server-recorded session activity, only for an accepted write
  //      (same transaction: a later refusal rolls it back with the scan).
  await recordPackSessionActivity(trx, { shopId, sessionId: packSession.id });

  // 12. inventory_units → packed, scoped to THIS batch/line custody only.
  if (lasyncroUnitId && reverifiedPackedUnit) {
    // Already in Pack custody from a superseded epoch; no second transition.
  } else if (lasyncroUnitId) {
    const moved = await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: lasyncroUnitId, status: 'picked' })
      .update({ status: 'packed', updated_at: scannedAt });
    if (moved !== 1) throw new Error(`${PACK_UNIT_NOT_IN_PICK_CUSTODY}:${lasyncroUnitId}:transition`);
  } else {
    // Generic quantity settles only this line's unlabelled settled units that
    // are still picked; lineage and labelled units always need an exact scan,
    // and units of other lines, orders or batches are never touched.
    // Serialized by the pick_batches row lock taken at step 1; the status
    // predicate on the UPDATE below is the exactly-once transition guard.
    const settled = await trx.raw(
      `
      SELECT iu.lasyncro_unit_id, iu.id
      FROM pick_scan_unit_settlement pus
      JOIN pick_scan_log psl ON psl.scan_id = pus.scan_id AND psl.shop_id = pus.shop_id
      JOIN inventory_units iu ON iu.shop_id = pus.shop_id AND iu.lasyncro_unit_id = pus.lasyncro_unit_id
      WHERE pus.shop_id = ? AND psl.pick_batch_id = ? AND psl.lasyncro_line_item_id = ?
        AND psl.status = 'confirmed' AND pus.released_at IS NULL
        AND iu.lasyncro_variant_id = ? AND iu.status = 'picked' AND iu.label_printed_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM order_line_items oli
          JOIN orders o ON o.lasyncro_order_id = oli.lasyncro_order_id
          WHERE oli.lasyncro_line_item_id = psl.lasyncro_line_item_id
            AND o.shop_id = psl.shop_id
            AND o.shopify_amendment_pending->'recovered_units'
              @> jsonb_build_array(jsonb_build_object(
                'line_id', psl.lasyncro_line_item_id,
                'unit_id', iu.lasyncro_unit_id
              ))
        )
      ${cyclesEnabled ? `
      UNION
      SELECT iu.lasyncro_unit_id, iu.id
      FROM pack_replacement_acquisition_units au
      JOIN pack_replacement_acquisitions a ON a.shop_id = au.shop_id AND a.operation_id = au.operation_id
      JOIN inventory_units iu ON iu.shop_id = au.shop_id AND iu.lasyncro_unit_id = au.lasyncro_unit_id
      WHERE au.shop_id = ? AND a.pick_batch_id = ? AND a.lasyncro_line_item_id = ?
        AND au.exact_scanned IS FALSE
        AND iu.lasyncro_variant_id = ? AND iu.status = 'picked' AND iu.label_printed_at IS NULL` : ''}
      ORDER BY 2
      LIMIT ?
      `,
      [shopId, pickBatchId, lasyncroLineItemId, lasyncroVariantId,
        ...(cyclesEnabled ? [shopId, pickBatchId, lasyncroLineItemId, lasyncroVariantId] : []),
        quantityConfirmed]
    );
    const ids: string[] = settled.rows.map((r: { lasyncro_unit_id: string }) => r.lasyncro_unit_id);
    if (ids.length > 0) {
      await trx('inventory_units')
        .where({ shop_id: shopId, status: 'picked' })
        .whereIn('lasyncro_unit_id', ids)
        .update({ status: 'packed', updated_at: scannedAt });
    }
  }

  // 13. Re-read authoritative cumulative progress after appending this scan.
  const after = await getOrderPackEligibility(trx, { shopId, pickBatchId, lasyncroOrderId });
  const lineProgress = after?.lines.find((l) => l.lasyncroLineItemId === lasyncroLineItemId);
  if (!after || !lineProgress) {
    throw new Error('[PACK_SCAN] Post-scan Pack progress unavailable');
  }

  // An incomplete line (quantity or an outstanding LSU) keeps its status.
  if (lineProgress.packedQuantity >= lineProgress.packableQuantity && lineProgress.lsuOutstandingQuantity === 0) {
    await trx('order_line_item_warehouse_status')
      .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId })
      .update({
        status: 'packed',
        status_updated_at: scannedAt,
        updated_at: scannedAt,
      });
  }

  // Contents completion follows quantities AND identity (Option D).
  const orderComplete = after.packEvidenceComplete;

  // SF-PACK-UX-01: the final verified unit closes Pack — no separate LSO scan.
  const closure = orderComplete
    ? await closeOrderPackIfComplete(trx, { shopId, pickBatchId, lasyncroOrderId }, effects)
    : { orderPacked: false, transitioned: false, batchComplete: false };

  const parcelView = parcel
    ? await readOrderParcels(trx, { shopId, batchId: pickBatchId, orderId: lasyncroOrderId })
    : null;
  const allocatedParcel = parcel
    ? (parcelView?.parcels.find((p) => p.id === parcel.id) ?? parcel)
    : null;

  console.info('[PACK_SCAN_CONFIRMED]', {
    scan_id: scanId,
    pickBatchId,
    lasyncroOrderId,
    lasyncroLineItemId,
    quantityConfirmed,
    verificationMethod,
    orderComplete,
    orderPacked: closure.orderPacked,
    shopId,
  });

  return {
    scan_id: scanId,
    order_complete: orderComplete,
    order_packed: closure.orderPacked,
    batch_complete: closure.batchComplete,
    lasyncro_line_item_id: lasyncroLineItemId!,
    verification_method: verificationMethod,
    lines: after.lines.map((l) => toLineProgress(l, after.packable, l.lasyncroLineItemId)),
    parcel: allocatedParcel
      ? { id: allocatedParcel.id, sequence: allocatedParcel.sequence, status: allocatedParcel.status, closure_basis: allocatedParcel.closure_basis }
      : null,
    parcel_readiness: parcelView?.readiness ?? null,
    parcels: parcelView,
  };
}
