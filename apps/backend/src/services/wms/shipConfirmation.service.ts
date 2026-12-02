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

  const expectedRemaining: Record<string, number> = {};
  for (const line of states) {
    const remaining = Math.max(0, line.orderedQuantity - line.effective);
    if (remaining === 0) continue;
    const shopifyLineId = externalIds.get(line.lasyncroLineItemId);
    if (!shopifyLineId) return { kind: 'suppressed', reason: 'order_line_identity_missing' };
    expectedRemaining[shopifyLineId] = (expectedRemaining[shopifyLineId] ?? 0) + remaining;
  }

  if (Object.keys(expectedRemaining).length === 0) {
    return { kind: 'suppressed', reason: 'already_fulfilled_in_shopify' };
  }

  // WM-38: tracking from the latest shipment tracking row, when one exists.
  const tracking = await trx('order_shipment_tracking')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .orderBy('created_at', 'desc')
    .first('tracking_number', 'tracking_url', 'carrier_code');
  const trackingInfo: ShopifyTrackingInfo | undefined = tracking?.tracking_number
    ? {
        number: tracking.tracking_number,
        url: tracking.tracking_url ?? undefined,
        company: tracking.carrier_code ?? undefined,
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

export type CarrierHandoffResult = 'shipped' | 'already_shipped' | 'not_packed';

/**
 * Converts the first physical carrier-movement event into shipment truth.
 * The row lock makes repeated or concurrent carrier webhooks idempotent.
 */
export async function confirmShipmentFromCarrierHandoff(
  trx: Knex.Transaction,
  input: ShipConfirmationInput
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

  if (['shipped', 'partially_shipped'].includes(warehouseStatus.status)) {
    return 'already_shipped';
  }

  if (warehouseStatus.status !== 'packed') {
    console.warn('[CARRIER_HANDOFF_SKIPPED_NOT_PACKED]', {
      lasyncroOrderId: input.lasyncroOrderId,
      shopId: input.shopId,
      warehouseStatus: warehouseStatus.status,
    });
    return 'not_packed';
  }

  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await confirmShipment(trx, input);

  console.info('[CARRIER_HANDOFF_SHIPMENT_CONFIRMED]', {
    lasyncroOrderId: input.lasyncroOrderId,
    shopId: input.shopId,
    shippedAt: input.shippedAt,
  });

  return 'shipped';
}
