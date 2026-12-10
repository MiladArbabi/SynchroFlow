// apps/backend/src/services/wms/shipConfirmation.service.ts
import { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  enqueueShopifyWriteback,
  writeShopifyFulfillment,
  type ShopifyTrackingInfo,
  type ShopifyWritebackRequest,
} from './shopifyFulfillmentWriteback.service.js';
import {
  flagPhysicalCommercialMismatch,
  readLineFulfillmentStates,
} from '../fulfillment/shopifyFulfillmentLedger.service.js';

/**
 * SHIP CONFIRMATION SERVICE
 * --------------------------
 * Confirms the PHYSICAL shipment of a packed order (manual operator confirmation or carrier handoff).
 *
 * On confirmation:
 * 1. Locks order_warehouse_status (FOR UPDATE); 'shipped' → idempotent 'already_shipped' no-op; otherwise requires
 *    'packed' or 'partially_shipped'
 * 2. Transitions order_warehouse_status → 'shipped' | 'partially_shipped'
 * 3. Transitions all line items warehouse status → same (the only writer of physical line 'shipped')
 * 4. Full shipment only: this order's packed custody units (inventory_units) → 'shipped'
 * 5. Plans the Shopify writeback (exact-line, post-commit) or suppresses it and surfaces the gap
 *
 * COMMERCIAL/PHYSICAL SEPARATION (SF-PACK-B2-1, owner decisions W1/W2):
 * - Physical shipment NEVER writes commercial fulfillment (order_fulfillment_status, its history, revenue
 *   fulfilled quantities). Those are written only from Shopify evidence by the orders.fulfilled projection.
 *   Commercial completion arrives when Shopify confirms — including the echo of LaSyncro's own writeback.
 * - Writeback is suppressed for partial shipments (physical quantities per line are unknown) and whenever
 *   Shopify has a cancelled/failed fulfillment for the order (the merchant's cancellation is never re-created),
 *   or Shopify evidence references unmapped lines. A full shipment whose commercial fulfillment then stays
 *   short raises an idempotent operator alert (physical_shipment_commercial_mismatch).
 *
 * Caller must:
 * - Operate within a transaction
 * - Have SET LOCAL "app.current_tenant" active
 */

/** gid://shopify/LineItem/123 | "123" → "123" (kept local: the writeback module is replaced by mocks in tests). */
function shopifyNumericId(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const tail = String(raw).split('/').pop() ?? '';
  return /^\d+$/.test(tail) ? tail : null;
}

export interface ShipConfirmationInput {
  lasyncroOrderId: string;
  shopId: number;
  partialShipment?: boolean;
  shippedAt?: Date;
}

export type WritebackSuppression =
  | 'partial_shipment'
  | 'shopify_fulfillment_cancelled'
  | 'shopify_lines_unmapped'
  | 'order_line_identity_missing'
  | 'external_order_identity_missing'
  | 'already_fulfilled_in_shopify';

export type WritebackPlan =
  | { kind: 'write'; request: ShopifyWritebackRequest }
  | { kind: 'suppressed'; reason: WritebackSuppression };

export type ShipConfirmationResult = 'shipped' | 'partially_shipped' | 'already_shipped';

export async function confirmShipment(
  trx: Knex.Transaction,
  input: ShipConfirmationInput
): Promise<ShipConfirmationResult> {
  const {
    lasyncroOrderId,
    shopId,
    partialShipment = false,
    shippedAt = new Date(),
  } = input;

  /**
   * 1. Lock the authoritative warehouse order state (F4). Concurrent manual/manual and manual/carrier confirmations
   * serialize here; the loser re-reads the committed state and becomes an idempotent no-op ('already_shipped'):
   * no second status transition, no second unit update, no second writeback.
   *
   * H1: the ORDER row is the anchor and is locked first (the codebase's lock order: orders → warehouse status →
   * lines), so writing the durable writeback intent below (FK to orders) can never invert the projector's order.
   */
  await lockShipmentOrderAnchor(trx, shopId, lasyncroOrderId);
  const warehouseStatus = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .select('status')
    .forUpdate()
    .first();

  if (!warehouseStatus) {
    throw new Error(`[SHIP_CONFIRMATION] No warehouse status found for order: ${lasyncroOrderId}`);
  }

  if (warehouseStatus.status === 'shipped') {
    console.info('[SHIP_CONFIRMATION_ALREADY_SHIPPED]', { lasyncroOrderId, shopId });
    return 'already_shipped';
  }

  const allowedStatuses = ['packed', 'partially_shipped'];
  if (!allowedStatuses.includes(warehouseStatus.status)) {
    throw new Error(
      `[SHIP_CONFIRMATION] Order not in packed status: ${warehouseStatus.status}`
    );
  }

  // SF-SHIP-S4 attempt 11: a provider TEST label never authorizes dispatch or a Shopify fulfillment.
  const testLabel = await trx('order_shipment_tracking')
    .where({ lasyncro_order_id: lasyncroOrderId, test_label: true }).first('id');
  if (testLabel) throw new Error('TEST_LABEL_NOT_DISPATCHABLE');

  const newWarehouseStatus = partialShipment ? 'partially_shipped' : 'shipped';

  // 2. Transition order warehouse status → shipped/partially_shipped
  await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .update({
      status: newWarehouseStatus,
      shipped_at: shippedAt,
      status_updated_at: shippedAt,
      updated_at: shippedAt,
    });

  // 3. Transition all line items → shipped
  await trx('order_line_item_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .update({
      status: newWarehouseStatus,
      status_updated_at: shippedAt,
      updated_at: shippedAt,
    });

  /**
   * 4. Unit shipment (F1). Only units with shipment-specific custody evidence for THIS order move to 'shipped':
   *    - custody: this order's confirmed pick scans → pick_scan_unit_lineage (every LSU of the scan), active
   *      pick_scan_unit_settlement, or the legacy single pick_scan_log.lasyncro_unit_id;
   *    - packed: the unit is currently 'packed' (Pack verified it into this order's parcel).
   *    Units of the same variant owned by other orders, stowed stock, and units not packed are never touched.
   *    A partial shipment carries no per-unit evidence of WHICH packed units left, so it updates none (fail closed).
   *
   *    The legacy aggregate inventory_unit_status table (one row per shop/variant/location, no order or unit
   *    ownership) is deliberately NOT written: a shipment has no authoritative evidence for that row, and the
   *    former shop-wide variant update marked unrelated stock as shipped.
   */
  const shippedUnitIds = partialShipment
    ? []
    : await shipOrderCustodyUnits(trx, { shopId, lasyncroOrderId, shippedAt });

  // 5. Shopify writeback: planned here from committed-in-this-transaction evidence, executed after commit.
  const plan = await planShopifyWriteback(trx, { lasyncroOrderId, shopId, partialShipment });

  /**
   * H1: the intent is written on THIS transaction, so it is durable exactly when the shipment is. If the process
   * ends before the post-commit executor runs, the recovery sweep executes the queued attempt (nothing was sent).
   * null: an unresolved attempt or a LaSyncro-created fulfillment already exists — no second intent, no second send.
   */
  const queuedAttemptId = plan.kind === 'write' ? await enqueueShopifyWriteback(trx, plan.request) : null;

  if (plan.kind === 'write' && !queuedAttemptId) {
    console.warn('[SHIP_CONFIRMATION_WRITEBACK_ALREADY_RECORDED]', { lasyncroOrderId, shopId });
    await flagPhysicalCommercialMismatch(trx, {
      shopId,
      lasyncroOrderId,
      occurredAt: shippedAt,
      trigger: 'physical_shipment_writeback_attempt_exists',
    });
  } else if (plan.kind === 'write') {
    runAfterCommit(trx, async () => {
      try {
        const outcome = await writeShopifyFulfillment({ ...plan.request, queuedAttemptId: queuedAttemptId! });
        // Anything but a confirmed write (or nothing left to write) leaves Shopify short of the physical truth.
        if (outcome && outcome !== 'written' && outcome !== 'skipped_nothing_open') {
          await surfaceMismatchAfterCommit(shopId, lasyncroOrderId, shippedAt, `shopify_writeback_${outcome}`);
        }
      } catch (err) {
        console.error('[SHIP_CONFIRMATION_WRITEBACK_FAILED]', {
          lasyncroOrderId,
          shopId,
          error: (err as Error).message,
        });
        await surfaceMismatchAfterCommit(shopId, lasyncroOrderId, shippedAt, 'shopify_writeback_failed');
      }
    });
  } else {
    console.info('[SHIP_CONFIRMATION_WRITEBACK_SUPPRESSED]', { lasyncroOrderId, shopId, reason: plan.reason });
    // A full physical shipment Shopify does not (and will not, automatically) fully fulfill: surface the gap.
    if (!partialShipment && plan.reason !== 'already_fulfilled_in_shopify') {
      await flagPhysicalCommercialMismatch(trx, {
        shopId,
        lasyncroOrderId,
        occurredAt: shippedAt,
        trigger: `physical_shipment_writeback_suppressed:${plan.reason}`,
      });
    }
  }

  console.info('[SHIP_CONFIRMATION_COMPLETE]', {
    lasyncroOrderId,
    shopId,
    newWarehouseStatus,
    partialShipment,
    shippedUnits: shippedUnitIds.length,
    writeback: plan.kind === 'write' ? 'scheduled_after_commit' : plan.reason,
    shippedAt,
  });

  return newWarehouseStatus;
}

async function shipOrderCustodyUnits(
  trx: Knex.Transaction,
  input: { shopId: number; lasyncroOrderId: string; shippedAt: Date }
): Promise<string[]> {
  const { shopId, lasyncroOrderId, shippedAt } = input;
  const custody = await trx.raw(
    `
    WITH order_scans AS (
      SELECT psl.scan_id, psl.shop_id, psl.lasyncro_unit_id
      FROM pick_scan_log psl
      JOIN order_line_items oli ON oli.lasyncro_line_item_id = psl.lasyncro_line_item_id
      WHERE psl.shop_id = ? AND oli.lasyncro_order_id = ? AND psl.status = 'confirmed'
    )
    SELECT pul.lasyncro_unit_id AS unit_id
      FROM order_scans s JOIN pick_scan_unit_lineage pul ON pul.scan_id = s.scan_id AND pul.shop_id = s.shop_id
    UNION
    SELECT pus.lasyncro_unit_id
      FROM order_scans s JOIN pick_scan_unit_settlement pus ON pus.scan_id = s.scan_id AND pus.shop_id = s.shop_id
      WHERE pus.released_at IS NULL
    UNION
    SELECT s.lasyncro_unit_id FROM order_scans s WHERE s.lasyncro_unit_id IS NOT NULL
    `,
    [shopId, lasyncroOrderId]
  );
  const unitIds: string[] = custody.rows.map((row: { unit_id: string }) => String(row.unit_id));
  if (unitIds.length === 0) return [];

  return trx('inventory_units')
    .where({ shop_id: shopId, status: 'packed' })
    .whereIn('lasyncro_unit_id', unitIds)
    .update({ status: 'shipped', updated_at: shippedAt })
    .returning('lasyncro_unit_id')
    .then((rows: Array<{ lasyncro_unit_id: string }>) => rows.map((row) => String(row.lasyncro_unit_id)));
}

/**
 * Decides whether LaSyncro may tell Shopify this shipment happened, and exactly which line quantities.
 * Pure read of the caller's transaction; no external calls.
 */
export async function planShopifyWriteback(
  trx: Knex.Transaction,
  input: { lasyncroOrderId: string; shopId: number; partialShipment: boolean }
): Promise<WritebackPlan> {
  const { lasyncroOrderId, shopId, partialShipment } = input;

  if (partialShipment) return { kind: 'suppressed', reason: 'partial_shipment' };

  const ledger = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .select('fulfillment_status', 'lasyncro_line_item_id');

  if (ledger.some((row: any) => ['cancelled', 'error', 'failure'].includes(row.fulfillment_status))) {
    return { kind: 'suppressed', reason: 'shopify_fulfillment_cancelled' };
  }
  if (ledger.some((row: any) => row.lasyncro_line_item_id === null)) {
    return { kind: 'suppressed', reason: 'shopify_lines_unmapped' };
  }

  const identity = await trx('external_order_identity_map')
    .where({ lasyncro_order_id: lasyncroOrderId, shop_id: shopId })
    .first('external_order_id');
  if (!identity?.external_order_id) return { kind: 'suppressed', reason: 'external_order_identity_missing' };

  const states = await readLineFulfillmentStates(trx, shopId, lasyncroOrderId);
  const externalIds = new Map<string, string | null>(
    (
      await trx('order_line_items')
        .where({ lasyncro_order_id: lasyncroOrderId })
        .select('lasyncro_line_item_id', 'external_line_item_id')
    ).map((row: any) => [String(row.lasyncro_line_item_id), shopifyNumericId(row.external_line_item_id)])
  );

  // SF-SHIP-S5.3: with package evidence, Shopify is told exactly what physically left: the verified contents of the
  // departed packages, less what Shopify already fulfilled. The executor then requires this to equal Shopify's open
  // fulfillment-order scope exactly; any difference is refused (no partial or excess fulfillment) and surfaced.
  const dispatched = await dispatchedLineQuantities(trx, shopId, lasyncroOrderId);
  const expectedRemaining: Record<string, number> = {};
  for (const line of states) {
    const physical = dispatched ? (dispatched.get(line.lasyncroLineItemId) ?? 0) : line.orderedQuantity;
    const remaining = Math.max(0, physical - line.effective);
    if (remaining === 0) continue;
    const shopifyLineId = externalIds.get(line.lasyncroLineItemId);
    if (!shopifyLineId) return { kind: 'suppressed', reason: 'order_line_identity_missing' };
    expectedRemaining[shopifyLineId] = (expectedRemaining[shopifyLineId] ?? 0) + remaining;
  }

  if (Object.keys(expectedRemaining).length === 0) {
    return { kind: 'suppressed', reason: 'already_fulfilled_in_shopify' };
  }

  // WM-38: tracking from the latest shipment tracking row, when one exists. S5 (D6): with package evidence, every
  // genuine tracking number of the departed packages' labels (carrier-bought or merchant-entered external labels).
  const parcelTracking = dispatched ? await departedTracking(trx, shopId, lasyncroOrderId) : [];
  const tracking = parcelTracking[0] ?? await trx('order_shipment_tracking')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .orderBy('created_at', 'desc')
    .first('tracking_number', 'tracking_url', 'carrier_code');
  const company = (code: string | null | undefined) => (code && code !== 'external' ? code : undefined);
  const trackingInfo: ShopifyTrackingInfo | undefined = tracking?.tracking_number
    ? {
        number: tracking.tracking_number,
        url: tracking.tracking_url ?? undefined,
        company: tracking.external_carrier ?? company(tracking.carrier_code),
        ...(parcelTracking.length > 1 && {
          numbers: parcelTracking.map((t) => t.tracking_number),
          urls: parcelTracking.map((t) => t.tracking_url).filter((u): u is string => !!u),
        }),
      }
    : undefined;

  return {
    kind: 'write',
    request: {
      lasyncroOrderId,
      shopId,
      externalOrderId: String(identity.external_order_id),
      expectedRemaining,
      trackingInfo,
    },
  };
}

/**
 * Line quantities verified into DEPARTED packages (current Pack verification epoch), or null when the order has no
 * package departure evidence (legacy / historical orders keep the ordered-minus-fulfilled derivation).
 */
async function dispatchedLineQuantities(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<Map<string, number> | null> {
  const any = await trx('pack_parcel_departures').where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId }).first('id');
  if (!any) return null;
  const ows = await trx('order_warehouse_status').where({ lasyncro_order_id: lasyncroOrderId })
    .first(trx.raw("to_jsonb(order_warehouse_status)->>'pack_verification_epoch' AS epoch"));
  const rows = await trx('pack_parcel_contents as c')
    .join('pack_parcel_departures as d', function joinDeparture() {
      this.on('d.parcel_id', '=', 'c.parcel_id').andOn('d.shop_id', '=', 'c.shop_id');
    })
    .where({ 'c.shop_id': shopId, 'c.lasyncro_order_id': lasyncroOrderId })
    .whereRaw('c.verification_epoch::text IS NOT DISTINCT FROM ?::text', [ows?.epoch ?? null])
    .groupBy('c.lasyncro_line_item_id')
    .select('c.lasyncro_line_item_id', trx.raw('SUM(c.quantity)::int AS q'));
  return new Map(rows.map((r: any) => [String(r.lasyncro_line_item_id), Number(r.q)]));
}

/** Genuine (non-test, non-voided) tracking of the departed packages' labels, in package order. */
async function departedTracking(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<Array<{
  tracking_number: string; tracking_url: string | null; carrier_code: string | null; external_carrier: string | null }>> {
  return trx('pack_parcel_departures as d')
    .join('pack_parcels as p', 'p.id', 'd.parcel_id')
    .join('carrier_label_attempt_parcels as c', function joinClaim() {
      this.on('c.parcel_id', '=', 'd.parcel_id').andOn('c.shop_id', '=', 'd.shop_id');
    })
    .join('carrier_label_purchase_attempts as a', 'a.id', 'c.attempt_id')
    .join('order_shipment_tracking as t', 't.id', 'a.shipment_tracking_id')
    .where({ 'd.shop_id': shopId, 'd.lasyncro_order_id': lasyncroOrderId, 'a.state': 'purchased', 't.test_label': false })
    .whereNull('c.released_at').whereNotNull('t.tracking_number')
    .orderBy('p.sequence', 'asc')
    .select('t.tracking_number', 't.tracking_url', 't.carrier_code',
      trx.raw("CASE WHEN a.provider_api = 'external' THEN (a.resolution_evidence::jsonb)->>'carrier' END AS external_carrier"));
}

/** Locks the order anchor row (tenant predicate + caller's RLS). Re-locking in the same transaction is a no-op. */
async function lockShipmentOrderAnchor(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<void> {
  await trx('orders').where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId }).forUpdate().first('lasyncro_order_id');
}

/**
 * Runs `task` only after the ROOT transaction commits (never on rollback, never inside a savepoint).
 */
function runAfterCommit(trx: Knex.Transaction, task: () => Promise<void>): void {
  let root: Knex.Transaction = trx;
  while (root.parentTransaction) root = root.parentTransaction;
  root.executionPromise.then(
    () => {
      task().catch((err) =>
        console.error('[SHIP_CONFIRMATION_POST_COMMIT_FAILED]', { error: (err as Error).message }));
    },
    () => {
      console.info('[SHIP_CONFIRMATION_WRITEBACK_SKIPPED_ROLLBACK]');
    }
  );
}

async function surfaceMismatchAfterCommit(
  shopId: number,
  lasyncroOrderId: string,
  occurredAt: Date,
  trigger: string
): Promise<void> {
  await withTenant(shopId, (trx) =>
    flagPhysicalCommercialMismatch(trx, { shopId, lasyncroOrderId, occurredAt, trigger }));
}

export type CarrierHandoffResult = 'shipped' | 'partially_shipped' | 'already_shipped' | 'not_packed' | 'ambiguous';

export interface CarrierHandoffInput extends ShipConfirmationInput {
  /** The order_shipment_tracking row the carrier movement was observed on. */
  shipmentTrackingId?: string | null;
  trackingNumber?: string | null;
  carrierEventType?: string | null;
}

/**
 * Converts a physical carrier-movement event into departure evidence for EXACTLY the package(s) its label belongs to
 * (SF-SHIP-S5 G1). A movement on one package's label never dispatches a sibling package.
 *   - label claims exactly one package → that package departs (order partially/fully dispatched as derived);
 *   - legacy order-level label, order has ≤ 1 package → unambiguous, dispatched as before;
 *   - tracking number on more than one label, label claiming several packages, or an order-level label on a
 *     multi-package order → 'ambiguous': nothing dispatched, an operator alert is raised.
 * The row lock (via dispatchParcels / confirmShipment) makes repeated or concurrent carrier webhooks idempotent.
 */
export async function confirmShipmentFromCarrierHandoff(
  trx: Knex.Transaction,
  input: CarrierHandoffInput
): Promise<CarrierHandoffResult> {
  await lockShipmentOrderAnchor(trx, input.shopId, input.lasyncroOrderId); // H1 lock order: orders first
  const warehouseStatus = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: input.lasyncroOrderId })
    .select('status')
    .forUpdate()
    .first();

  if (!warehouseStatus) {
    throw new Error(
      `[CARRIER_HANDOFF] No warehouse status found for order: ${input.lasyncroOrderId}`
    );
  }

  if (warehouseStatus.status === 'shipped') return 'already_shipped';

  if (!['packed', 'partially_shipped'].includes(warehouseStatus.status)) {
    console.warn('[CARRIER_HANDOFF_SKIPPED_NOT_PACKED]', {
      lasyncroOrderId: input.lasyncroOrderId,
      shopId: input.shopId,
      warehouseStatus: warehouseStatus.status,
    });
    return 'not_packed';
  }

  const sameNumber = input.trackingNumber ? await trx('order_shipment_tracking')
    .where({ shop_id: input.shopId, tracking_number: input.trackingNumber })
    .count<{ n: string }[]>('id as n') : [{ n: '0' }];
  const claimed: string[] = !input.shipmentTrackingId ? [] : await trx('carrier_label_purchase_attempts as a')
    .join('carrier_label_attempt_parcels as c', function joinClaim() {
      this.on('c.attempt_id', '=', 'a.id').andOn('c.shop_id', '=', 'a.shop_id');
    })
    .where({ 'a.shop_id': input.shopId, 'a.shipment_tracking_id': input.shipmentTrackingId, 'a.state': 'purchased' })
    .whereNull('c.released_at')
    .pluck('c.parcel_id');
  const required = await requiredParcels(trx, input.shopId, input.lasyncroOrderId);

  let parcelIds: string[] | null = null; // null = legacy order without packages
  let ambiguity: string | null = null;
  if (Number(sameNumber[0]?.n ?? 0) > 1) ambiguity = 'tracking_number_on_several_labels';
  else if (claimed.length > 1) ambiguity = 'label_claims_several_packages';
  else if (claimed.length === 1) parcelIds = claimed;
  else if (required.length > 1) ambiguity = 'order_level_label_on_multi_package_order';
  // Without the observed label's identity (direct internal callers) no package evidence is fabricated: the order-level
  // path stays as before for a single-package order.
  else if (required.length === 1 && input.shipmentTrackingId) parcelIds = [required[0].id];

  if (ambiguity) {
    await raiseAmbiguousHandoffAlert(trx, { ...input, reason: ambiguity });
    console.warn('[CARRIER_HANDOFF_AMBIGUOUS]', { lasyncroOrderId: input.lasyncroOrderId, shopId: input.shopId, reason: ambiguity });
    return 'ambiguous';
  }

  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  if (parcelIds === null) {
    // D10: order packed before packages existed — unchanged order-level behaviour.
    if (warehouseStatus.status !== 'packed') return 'already_shipped';
    await confirmShipment(trx, { ...input, partialShipment: false });
    return 'shipped';
  }

  const outcome = await dispatchParcels(trx, {
    shopId: input.shopId, lasyncroOrderId: input.lasyncroOrderId, parcelIds, source: 'carrier',
    shipmentTrackingId: input.shipmentTrackingId, carrierEventType: input.carrierEventType,
    departedAt: input.shippedAt ?? new Date(),
  });
  console.info('[CARRIER_HANDOFF_PARCEL_DEPARTED]', { lasyncroOrderId: input.lasyncroOrderId, shopId: input.shopId, parcelIds, outcome: outcome.status });
  return outcome.status;
}

async function raiseAmbiguousHandoffAlert(
  trx: Knex.Transaction,
  input: CarrierHandoffInput & { reason: string }
): Promise<void> {
  await trx('alerts')
    .insert({
      shop_id: input.shopId,
      alert_key: `carrier_handoff_ambiguous:${input.shipmentTrackingId ?? input.lasyncroOrderId}`,
      source: 'carrier_webhook',
      alert_type: 'carrier_handoff_ambiguous',
      severity: 'warning',
      title: 'Carrier pickup could not be matched to a package',
      message: `The carrier reported movement for tracking ${input.trackingNumber ?? '(unknown)'}, but it cannot be tied to exactly one package `
        + `(${input.reason.replace(/_/g, ' ')}). Nothing was marked as dispatched. Confirm the handover for the right package in Packed orders.`,
      entity_id: input.lasyncroOrderId,
      entity_type: 'order',
      category: 'revenue_at_risk',
      audience: 'all',
      is_active: true,
    })
    .onConflict(['shop_id', 'alert_key'])
    .ignore();
}

// ── S5.1 parcel departure evidence ─────────────────────────────────────────────

export interface RequiredParcel { id: string; sequence: number; pick_batch_id: string }

/** The packages an order must hand over: every closed package (discarded empties excluded). Read-only. */
export async function requiredParcels(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<RequiredParcel[]> {
  return trx('pack_parcels')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, status: 'closed' })
    .orderBy('sequence', 'asc')
    .select('id', 'sequence', 'pick_batch_id');
}

export interface DispatchParcelsInput {
  shopId: number;
  lasyncroOrderId: string;
  parcelIds: string[];
  source: 'carrier' | 'operator';
  userId?: number | null;
  shipmentTrackingId?: string | null;
  carrierEventType?: string | null;
  departedAt?: Date;
}

export interface DispatchParcelsResult {
  status: 'shipped' | 'partially_shipped' | 'already_shipped';
  /** Packages whose departure was recorded by THIS call. */
  departed: string[];
  /** Packages that had already departed (idempotent repeat). */
  alreadyDeparted: string[];
  remaining: number;
}

export class DispatchError extends Error {
  constructor(readonly code: 'ORDER_NOT_DISPATCHABLE' | 'PARCEL_NOT_DISPATCHABLE' | 'TEST_LABEL_NOT_DISPATCHABLE') { super(code); }
}

/**
 * The ONE canonical dispatch path for packages (carrier evidence, operator handover, unambiguous legacy route).
 * Under the order lock: records one append-only departure per package (UNIQUE → idempotent), moves only the
 * departed packages' exact units to 'shipped', then derives the order state from its closed packages:
 *   some departed → 'partially_shipped' (Shopify writeback HELD, D2); all departed → confirmShipment (full), whose
 *   writeback quantities come from the dispatched contents (S5.3). No Pick debit, no metering.
 */
export async function dispatchParcels(trx: Knex.Transaction, input: DispatchParcelsInput): Promise<DispatchParcelsResult> {
  const { shopId, lasyncroOrderId } = input;
  const departedAt = input.departedAt ?? new Date();
  await lockShipmentOrderAnchor(trx, shopId, lasyncroOrderId);
  const ows = await trx('order_warehouse_status').where({ lasyncro_order_id: lasyncroOrderId })
    .forUpdate().first('status', trx.raw("to_jsonb(order_warehouse_status)->>'pack_verification_epoch' AS epoch"));
  if (!ows) throw new DispatchError('ORDER_NOT_DISPATCHABLE');

  const required = await requiredParcels(trx, shopId, lasyncroOrderId);
  const ids = [...new Set(input.parcelIds)];
  const byId = new Map(required.map((p) => [p.id, p]));
  if (ids.length === 0 || ids.some((id) => !byId.has(id))) throw new DispatchError('PARCEL_NOT_DISPATCHABLE');

  const prior = new Set<string>(await trx('pack_parcel_departures')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId }).pluck('parcel_id'));
  const repeat = ids.filter((id) => prior.has(id));
  const fresh = ids.filter((id) => !prior.has(id));

  if (ows.status === 'shipped') {
    // Fully dispatched already (or a historical shipment with no package evidence, D4): never fabricate rows.
    return { status: 'already_shipped', departed: [], alreadyDeparted: ids, remaining: 0 };
  }
  if (!['packed', 'partially_shipped'].includes(ows.status)) throw new DispatchError('ORDER_NOT_DISPATCHABLE');
  if (fresh.length === 0) {
    return { status: ows.status === 'partially_shipped' ? 'partially_shipped' : 'already_shipped', departed: [],
      alreadyDeparted: repeat, remaining: required.filter((p) => !prior.has(p.id)).length };
  }

  // SF-SHIP-S4: a provider TEST label never authorizes dispatch or a Shopify fulfillment.
  const testLabel = await trx('order_shipment_tracking')
    .where({ lasyncro_order_id: lasyncroOrderId, test_label: true }).first('id');
  if (testLabel) throw new DispatchError('TEST_LABEL_NOT_DISPATCHABLE');

  await trx('pack_parcel_departures').insert(fresh.map((id) => ({
    shop_id: shopId, parcel_id: id, lasyncro_order_id: lasyncroOrderId, pick_batch_id: byId.get(id)!.pick_batch_id,
    source: input.source, shipment_tracking_id: input.shipmentTrackingId ?? null,
    carrier_event_type: input.source === 'carrier' ? (input.carrierEventType ?? null) : null,
    departed_at: departedAt, recorded_by: input.userId ?? null,
  })));

  // Exact custody: only units verified into a departed package move to 'shipped'. Generic counts carry no unit
  // identity; those units move with the order-level custody sweep once every package has departed.
  const exactUnits: string[] = await trx('pack_parcel_contents')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .whereIn('parcel_id', fresh).whereNotNull('lasyncro_unit_id')
    .whereRaw('verification_epoch::text IS NOT DISTINCT FROM ?::text', [ows.epoch ?? null])
    .pluck('lasyncro_unit_id');
  if (exactUnits.length) {
    await trx('inventory_units').where({ shop_id: shopId, status: 'packed' }).whereIn('lasyncro_unit_id', exactUnits)
      .update({ status: 'shipped', updated_at: departedAt });
  }

  const remaining = required.filter((p) => !prior.has(p.id) && !fresh.includes(p.id)).length;
  if (remaining === 0) {
    await confirmShipment(trx, { lasyncroOrderId, shopId, partialShipment: false, shippedAt: departedAt });
    // S5.5: every package has departed → an unmatched carrier pickup for this order is no longer actionable.
    await trx('alerts').where({ shop_id: shopId, entity_id: lasyncroOrderId, alert_type: 'carrier_handoff_ambiguous', is_active: true })
      .update({ is_active: false, resolved_at: departedAt, updated_at: departedAt });
    return { status: 'shipped', departed: fresh, alreadyDeparted: repeat, remaining: 0 };
  }
  if (ows.status === 'packed') {
    // D2: accurate partial physical dispatch; the Shopify fulfillment waits for the remaining packages.
    await trx('order_warehouse_status').where({ lasyncro_order_id: lasyncroOrderId })
      .update({ status: 'partially_shipped', shipped_at: departedAt, status_updated_at: departedAt, updated_at: departedAt });
    await trx('order_line_item_warehouse_status').where({ lasyncro_order_id: lasyncroOrderId })
      .update({ status: 'partially_shipped', status_updated_at: departedAt, updated_at: departedAt });
  }
  return { status: 'partially_shipped', departed: fresh, alreadyDeparted: repeat, remaining };
}
