// apps/backend/src/projection/handlers/orders.fulfilled.ts

/**
 * ORDERS — FULFILLMENT PROJECTION HANDLER
 * ----------------------------------------
 * Mechanical extraction from projection.engine.ts.
 *
 * SF-PACK-B2-1-FULFILLMENT-INTEGRITY-033: fulfillment truth is LINE-ACCURATE. Shopify fulfillment line
 * identities and quantities are recorded in the 0238 per-line ledger; order status, line status and physical
 * removal derive from it. A single event never implies whole-order fulfillment.
 *
 * This file preserves:
 * - Missing aggregate emission
 * - Reconciliation intent capture
 * - Wall-clock timestamp usage
 * - REBUILD_MODE branch
 */
import { Knex } from 'knex';
import { resolveExternalOrderId } from '../../services/identity/resolveExternalOrder.service.js';
import orderFulfillmentIngestionService
  from '../../services/order-fulfillment-ingestion/orderFulfillmentIngestion.service.js';
import { publishReconciliationJob } from '../../queues/reconciliation.queue.js';
import { debugLog } from '../projection.utils.js';
import {
  removeFulfilledUnits,
  type FulfillmentRemovalResult,
} from '../../services/wms/fulfillmentPhysicalRemoval.service.js';
import { createFulfillmentReconciliationConflict }
  from '../../services/wms/fulfillmentReconciliationConflict.service.js';
import { lockStockCounts } from '../../services/wms/fulfillmentStockEvidence.service.js';
import {
  flagFulfillmentEvidenceAnomaly,
  flagPhysicalCommercialMismatch,
  readLineFulfillmentStates,
  recordFulfillmentDiscrepancy,
  toLedgerStatus,
  upsertShopifyFulfillmentLedger,
} from '../../services/fulfillment/shopifyFulfillmentLedger.service.js';

const ORDERS_PROJECTION = 'orders_projection';

function normalizeShopifyFulfillmentId(
  value: unknown
): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const raw = String(value).trim();

  if (!raw) {
    return null;
  }

  return raw.split('/').pop() ?? raw;
}

async function isLasyncroFulfillmentEcho(
  trx: Knex.Transaction,
  lasyncroOrderId: string,
  payloadFulfillmentId: unknown
): Promise<boolean> {
  const incomingId =
    normalizeShopifyFulfillmentId(payloadFulfillmentId);

  if (!incomingId) {
    return false;
  }

  const warehouseStatus =
    await trx('order_warehouse_status')
      .where({
        lasyncro_order_id: lasyncroOrderId,
      })
      .first('shopify_fulfillment_id');

  const writtenId =
    normalizeShopifyFulfillmentId(
      warehouseStatus?.shopify_fulfillment_id
    );

  if (writtenId !== null && writtenId === incomingId) {
    return true;
  }

  /**
   * F3 (0240): every Shopify fulfillment LaSyncro created for this order is an echo, not only the first one kept
   * in the legacy single slot above. Tenant-scoped by RLS and the caller's order.
   */
  const writebackIds: unknown[] = await trx('shopify_fulfillment_writebacks')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .whereIn('state', ['succeeded', 'reconciled_created']) // H1: evidence-reconciled LaSyncro fulfillments are echoes too
    .pluck('shopify_fulfillment_id');

  return writebackIds.some((id) => normalizeShopifyFulfillmentId(id) === incomingId);
}

/** Shopify-fulfilled quantity per line that came from LaSyncro's own writeback fulfillments (legacy slot + 0240). */
async function lasyncroEchoQuantityByLine(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string
): Promise<Map<string, number>> {
  const legacy = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('shopify_fulfillment_id');
  const writebackIds: unknown[] = await trx('shopify_fulfillment_writebacks')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .whereIn('state', ['succeeded', 'reconciled_created']) // H1: evidence-reconciled LaSyncro fulfillments are echoes too
    .pluck('shopify_fulfillment_id');
  const echoIds = new Set(
    [legacy?.shopify_fulfillment_id, ...writebackIds]
      .map((id) => normalizeShopifyFulfillmentId(id))
      .filter((id): id is string => id !== null)
  );
  const byLine = new Map<string, number>();
  if (echoIds.size === 0) return byLine;

  const rows = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, fulfillment_status: 'success' })
    .whereNotNull('lasyncro_line_item_id')
    .select('shopify_fulfillment_id', 'lasyncro_line_item_id', 'quantity');
  for (const row of rows) {
    if (!echoIds.has(normalizeShopifyFulfillmentId(row.shopify_fulfillment_id) ?? '')) continue;
    const lineId = String(row.lasyncro_line_item_id);
    byLine.set(lineId, (byLine.get(lineId) ?? 0) + Number(row.quantity));
  }
  return byLine;
}

const timeOf = (value: unknown): Date | null => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? null : new Date(time);
};

/** Units of this one fulfillment per order line. */
async function fulfillmentUnitsByLine(
  trx: Knex.Transaction, shopId: number, lasyncroOrderId: string, shopifyFulfillmentId: string
): Promise<Map<string, number>> {
  const rows = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId, shopify_fulfillment_id: shopifyFulfillmentId })
    .whereNotNull('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', 'quantity');
  return new Map(rows.map((row: any) => [String(row.lasyncro_line_item_id), Number(row.quantity)]));
}

export async function handleOrdersFulfilled({
  domainEvent,
  domain_event_id,
  canonicalEventTime,
  trx,
}: {
  domainEvent: any;
  domain_event_id: number;
  canonicalEventTime: Date;
  trx: Knex.Transaction;
}) {

  debugLog('[FULFILLMENT_HANDLER_START]', {
    eventId: domain_event_id,
  });

  const payload = (domainEvent as any).canonical_payload ?? domainEvent.event_payload;

  /**
   * LINE ITEMS COVERAGE CHECK
   * --------------------------
   * Backfill events (external_event_id ending in ':backfill') never
   * carry line_items by design — they are synthetic events emitted
   * during historical sync with only order_id and status.
   *
   * Only warn for real webhook events where line_items is expected.
   */
  const isBackfillEvent = String(domainEvent.external_event_id ?? '').endsWith(':backfill');
  if (!payload.line_items && !isBackfillEvent) {
    console.warn('[FULFILLMENT_DATA_MISSING_LINE_ITEMS]', {
      eventId: domain_event_id,
    });
  }

  if (payload.line_items && !Array.isArray(payload.line_items)) {
    console.error('[FULFILLMENT_DATA_INVALID_LINE_ITEMS]', {
      eventId: domain_event_id,
      type: typeof payload.line_items,
    });
  }

  /**
   * PAYLOAD SOURCE GUARANTEE
   * ------------------------
   * Prefer canonical_payload when available.
   *
   * Ensures:
   * - normalized structure
   * - deterministic projection
   * - safe handler assumptions
   *
   * Fallback ONLY for legacy events.
   */
  
  const externalOrderId = String(payload.order_id);

  debugLog('[FULFILLMENT_BEFORE_ID_RESOLUTION]', {
    eventId: domain_event_id,
  });

  const lasyncroOrderId = await resolveExternalOrderId(
    domainEvent.shop_id,
    'shopify',
    externalOrderId,
    trx
  );

  /**
   * IDENTITY GUARD (MUST precede any DB operations on this order)
   * -------------------------------------------------------------
   * If identity resolution fails, no lock or query should proceed.
   * Placing this after forUpdate() would crash on null orderId.
   */
  if (!lasyncroOrderId) {
    console.error('[PROJECTION_ORDERS_FULFILLED_INVALID_STATE]', {
      reason: 'Identity resolution returned null — unknown external order',
      externalOrderId,
      eventId: domain_event_id,
    });
    return;
  }

  /**
   * LOCK ORDER ROW (HARD LOCK — DEADLOCK PREVENTION)
   * -----------------------------------------------
   * Acquired AFTER identity guard to avoid locking on null orderId.
   * Prevents lock inversion vs other concurrent handlers.
   */
  const { aggregate_version } = await trx('orders')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .forUpdate()
    .select('aggregate_version')
    .first();

  debugLog('[ORDER_ROW_LOCKED_FOR_UPDATE]', { lasyncroOrderId });
  debugLog('[FULFILLMENT_AFTER_ID_RESOLUTION]', { eventId: domain_event_id, lasyncroOrderId });

  /**
   * STATUS RESOLUTION (STRICT — NO FALLBACKS)
   * -----------------------------------------
   * Event payload is the ONLY source of truth.
   * Invalid or missing status must be rejected.
   *
   * Silent fallback causes state corruption.
   */
  if (!payload.status) {

    /**
     * INVALID STATE (CRITICAL)
     * ------------------------
     * Silent return removed.
     * This indicates malformed or incomplete event payload.
     *
     * MUST be observable to prevent hidden state corruption.
     */
    console.error('[PROJECTION_ORDERS_FULFILLED_INVALID_STATE]', {
      reason: 'Guard condition triggered → invalid payload or missing data'
    });

    return;
  };

  /**
   * SF-PACK-B2-1-FULFILLMENT-INTEGRITY-033 — LINE-ACCURATE FULFILLMENT (contract 031 C1–C8)
   * --------------------------------------------------------------------------------------
   * Three mutually exclusive evidence shapes:
   *
   * 1. Line-level event (a Shopify Fulfillment with line_items): recorded in the 0238 per-line ledger; order status,
   *    line status and physical removal are recomputed from authoritative per-line quantities.
   * 2. Backfill event (':backfill', order-level status only, C7): 'fulfilled' keeps the complete-order semantics;
   *    'partially_fulfilled' records the status only and flags reconciliation — no line or inventory effect.
   * 3. Any other event without line identity: flagged, NO effect. Never falls back to "all order lines".
   */
  const lineItems: unknown[] | null =
    Array.isArray(payload.line_items) ? payload.line_items : null;

  if (!isBackfillEvent && lineItems === null) {
    await flagFulfillmentEvidenceAnomaly(trx, {
      shopId: domainEvent.shop_id,
      lasyncroOrderId,
      reason: 'fulfillment_line_identity_missing',
      sourceKey: String(domain_event_id),
      occurredAt: canonicalEventTime,
      detail: { eventId: domain_event_id, status: payload.status },
    });
    return;
  }

  const fulfillmentTimestamp = canonicalEventTime;
  const fulfillmentCreatedAt = timeOf(payload.created_at);

  // D6: a count of these products being committed is finished first, before any status or stock row is written here.
  await lockStockCounts(trx, domainEvent.shop_id, await trx('order_line_items')
    .where({ lasyncro_order_id: lasyncroOrderId }).whereNotNull('lasyncro_variant_id').distinct().pluck('lasyncro_variant_id'));

  /** One review per line whose units could not be deducted safely; the other lines of the event are unaffected. */
  const raiseReviews = async ({ conflicts }: FulfillmentRemovalResult) => {
    for (const conflict of conflicts) {
      await createFulfillmentReconciliationConflict(trx, {
        shopId: domainEvent.shop_id,
        sourceDomainEventId: domain_event_id,
        lasyncroOrderId,
        occurredAt: canonicalEventTime,
        conflict,
      });
    }
  };

  let isFulfilled = false;
  /** Revenue-unit fulfilled quantity per variant; null = whole order (complete backfill). */
  let fulfilledByVariant: Map<string, number> | null = null;
  let allowRevenueRegression = false;

  if (lineItems === null) {
    /**
     * C7 BACKFILL (order-level status only)
     */
    const backfillStatusMap: Record<string, string> = {
      success: 'fulfilled',
      failure: 'failed',
    };

    const allowedBackfillStatuses = new Set([
      'pending',
      'processing',
      'partially_fulfilled',
      'fulfilled',
      'cancelled',
      'failed',
    ]);

    const normalizedStatus = backfillStatusMap[payload.status] ?? payload.status;

    if (!allowedBackfillStatuses.has(normalizedStatus)) {
      console.error('[FULFILLMENT_STATUS_UNMAPPED_FATAL]', {
        eventId: domain_event_id,
        externalStatus: payload.status,
        normalizedStatus,
      });

      throw new Error(
        `[FULFILLMENT_STATUS_UNMAPPED] status=${payload.status}`
      );
    }

    await orderFulfillmentIngestionService.ingestStatus(
      {
        lasyncroOrderId,
        shopId: domainEvent.shop_id,
        status: normalizedStatus as any,
        canonicalEventTime,
      },
      trx
    );

    if (normalizedStatus === 'partially_fulfilled') {
      await flagFulfillmentEvidenceAnomaly(trx, {
        shopId: domainEvent.shop_id,
        lasyncroOrderId,
        reason: 'fulfillment_backfill_partial',
        sourceKey: String(domainEvent.external_event_id ?? domain_event_id),
        occurredAt: canonicalEventTime,
        detail: { eventId: domain_event_id },
      });
    }

    isFulfilled = normalizedStatus === 'fulfilled';
  } else {
    /**
     * C6 STATUS MAPPING — every documented Shopify fulfillment status is recorded; only 'success' counts.
     */
    const ledgerStatus = toLedgerStatus(payload.status);

    if (!ledgerStatus) {
      if (payload.status === 'partially_fulfilled') {
        // An order-level state on a fulfillment: refuse to guess which units it covers.
        await flagFulfillmentEvidenceAnomaly(trx, {
          shopId: domainEvent.shop_id,
          lasyncroOrderId,
          reason: 'fulfillment_status_unsupported',
          sourceKey: String(domain_event_id),
          occurredAt: canonicalEventTime,
          detail: { eventId: domain_event_id, status: payload.status },
        });
        return;
      }

      console.error('[FULFILLMENT_STATUS_UNMAPPED_FATAL]', {
        eventId: domain_event_id,
        externalStatus: payload.status,
      });

      throw new Error(
        `[FULFILLMENT_STATUS_UNMAPPED] status=${payload.status}`
      );
    }

    const shopifyFulfillmentId =
      normalizeShopifyFulfillmentId(payload.id) ??
      `domain_event:${domain_event_id}`;

    const payloadUpdatedAt =
      payload.updated_at ? new Date(payload.updated_at) : null;
    const sourceEventTime =
      payloadUpdatedAt && !Number.isNaN(payloadUpdatedAt.getTime())
        ? payloadUpdatedAt
        : canonicalEventTime;

    /**
     * C1 + C2 — per-line ledger (idempotent; newest observation per fulfillment wins).
     */
    const ledger = await upsertShopifyFulfillmentLedger(trx, {
      shopId: domainEvent.shop_id,
      lasyncroOrderId,
      shopifyFulfillmentId,
      status: ledgerStatus,
      lineItems,
      sourceEventTime,
      sourceDomainEventId: domain_event_id,
    });

    if (ledger.unmapped.length > 0 || ledger.invalid > 0) {
      await flagFulfillmentEvidenceAnomaly(trx, {
        shopId: domainEvent.shop_id,
        lasyncroOrderId,
        reason: 'fulfillment_line_unmapped',
        sourceKey: shopifyFulfillmentId,
        occurredAt: canonicalEventTime,
        detail: {
          eventId: domain_event_id,
          unmapped: ledger.unmapped,
          invalid: ledger.invalid,
        },
      });
    }

    // D4-C: this same fulfillment now maps completely, so its earlier unmapped
    // evidence is reconciled. An older observation never closes a newer anomaly.
    if (lineItems!.length > 0 && ledger.unmapped.length === 0 && ledger.invalid === 0) {
      await trx('alerts')
        .where({
          shop_id: domainEvent.shop_id,
          alert_key: `shopify_fulfillment:${lasyncroOrderId}:fulfillment_line_unmapped:${shopifyFulfillmentId}`.slice(0, 255),
          is_active: true,
        })
        .where('created_at', '<=', canonicalEventTime)
        .update({ is_active: false, resolved_at: new Date(), updated_at: new Date() });
    }

    /**
     * C3 — authoritative per-line fulfilled quantities.
     */
    const lineStates = await readLineFulfillmentStates(
      trx,
      domainEvent.shop_id,
      lasyncroOrderId
    );

    const usableLines = lineStates.filter(
      (line) => line.orderedQuantity > 0 && line.lasyncroVariantId
    );

    for (const line of usableLines) {
      if (line.rawEffective > line.orderedQuantity) {
        await recordFulfillmentDiscrepancy(trx, {
          shopId: domainEvent.shop_id,
          sourceDomainEventId: domain_event_id,
          lasyncroOrderId,
          lasyncroLineItemId: line.lasyncroLineItemId,
          lasyncroVariantId: line.lasyncroVariantId!,
          type: 'fulfillment_overfulfilled',
          quantity: line.rawEffective - line.orderedQuantity,
          occurredAt: canonicalEventTime,
          candidateLocations: [],
        });
      }
    }

    /**
     * C4 — order fulfillment status from per-line quantities. Never inferred from one event.
     */
    const allLinesFulfilled =
      usableLines.length > 0 &&
      usableLines.every((line) => line.effective >= line.orderedQuantity);
    const anyUnitFulfilled =
      usableLines.some((line) => line.effective > 0);

    const currentStatus = (
      await trx('order_fulfillment_status')
        .where({ lasyncro_order_id: lasyncroOrderId })
        .first('status')
    )?.status as string | undefined;

    const warehouseConfirmedShipment =
      (
        await trx('order_warehouse_status')
          .where({ lasyncro_order_id: lasyncroOrderId })
          .first('status')
      )?.status === 'shipped';

    /**
     * W1 (owner-ratified): commercial fulfillment is Shopify's. Ledger-backed decreases (cancelled fulfillments)
     * re-open revenue demand and regress the commercial status even after a warehouse-confirmed shipment; the
     * physical facts (order_warehouse_status 'shipped', stock) are never touched by this path. The gap between
     * physical and commercial fulfillment is surfaced below instead.
     */
    allowRevenueRegression = true;

    if (allLinesFulfilled) {
      await orderFulfillmentIngestionService.ingestStatus(
        {
          lasyncroOrderId,
          shopId: domainEvent.shop_id,
          status: 'fulfilled',
          canonicalEventTime,
        },
        trx
      );
    } else if (anyUnitFulfilled) {
      if (currentStatus === 'fulfilled') {
        // Authorized by the 0239 trigger only with per-line ledger evidence of a partial fulfillment.
        await orderFulfillmentIngestionService
          .regressFulfilledToPartialFromShopifyEvidence(
            { lasyncroOrderId, canonicalEventTime },
            trx
          );
      } else {
        await orderFulfillmentIngestionService.ingestStatus(
          {
            lasyncroOrderId,
            shopId: domainEvent.shop_id,
            status: 'partially_fulfilled',
            canonicalEventTime,
          },
          trx
        );
      }
    } else if (
      (currentStatus === 'fulfilled' || currentStatus === 'partially_fulfilled') &&
      usableLines.some((line) => line.hasLedgerEvidence)
    ) {
      /**
       * CONTRACT GAP (033 CD-1): every fulfillment of this order is now cancelled/failed, but the owner has only
       * authorized fulfilled → partially_fulfilled. The status is left unchanged and the discrepancy is surfaced.
       */
      await flagFulfillmentEvidenceAnomaly(trx, {
        shopId: domainEvent.shop_id,
        lasyncroOrderId,
        reason: 'fulfillment_zero_after_cancellation',
        sourceKey: String(domain_event_id),
        occurredAt: canonicalEventTime,
        detail: { eventId: domain_event_id, currentStatus },
      });
    }

    if (warehouseConfirmedShipment && !allLinesFulfilled && usableLines.some((line) => line.hasLedgerEvidence)) {
      // Physically shipped but Shopify fulfills less: surface it (idempotent per commercial state); change nothing.
      await flagPhysicalCommercialMismatch(trx, {
        shopId: domainEvent.shop_id,
        lasyncroOrderId,
        occurredAt: canonicalEventTime,
        trigger: 'shopify_fulfillment_after_physical_shipment',
      });
    }

    isFulfilled = allLinesFulfilled;

    /**
     * F3: units Shopify reports through LaSyncro's OWN writeback fulfillments left the warehouse through LaSyncro's
     * shipment, never through an outside channel. They are excluded from the physical-removal target of EVERY
     * event (not only the echo event itself), so a later foreign fulfillment can never remove them a second time.
     */
    const echoQuantityByLine = await lasyncroEchoQuantityByLine(trx, domainEvent.shop_id, lasyncroOrderId);
    const lineTargets = new Map<string, number>(
      usableLines
        .filter((line) => line.hasLedgerEvidence)
        .map((line) => [
          line.lasyncroLineItemId,
          Math.max(0, line.effective - (echoQuantityByLine.get(line.lasyncroLineItemId) ?? 0)),
        ])
    );

    /**
     * C5 — physical removal of newly fulfilled, not yet accounted-for units only.
     */
    const lasyncroEcho = await isLasyncroFulfillmentEcho(
      trx,
      lasyncroOrderId,
      payload.id
    );

    if (lasyncroEcho) {
      debugLog('[FULFILLMENT_LASYNCRO_ECHO_PHYSICAL_SKIP]', {
        eventId: domain_event_id,
        lasyncroOrderId,
        shopifyFulfillmentId: payload.id,
      });
    } else if (lineTargets.size > 0) {
      const removal = await removeFulfilledUnits(
        trx, domainEvent.shop_id, lasyncroOrderId, canonicalEventTime, lineTargets,
        {
          createdAt: fulfillmentCreatedAt,
          unitsByLine: await fulfillmentUnitsByLine(trx, domainEvent.shop_id, lasyncroOrderId, shopifyFulfillmentId),
        }
      );
      await raiseReviews(removal);

      for (const item of removal.excess) {
        await recordFulfillmentDiscrepancy(trx, {
          shopId: domainEvent.shop_id,
          sourceDomainEventId: domain_event_id,
          lasyncroOrderId,
          lasyncroLineItemId: item.lasyncroLineItemId,
          lasyncroVariantId: item.lasyncroVariantId,
          type: 'fulfillment_cancelled_after_removal',
          quantity: item.quantity,
          eventTotal: item.eventTotal,
          occurredAt: canonicalEventTime,
          candidateLocations: item.locations,
        });
      }

      // M3-A: a re-fulfillment after a recount reconciled the line's earlier removal — ambiguous ownership, never
      // removed or claimed; surfaced once per new fulfillment event.
      for (const item of removal.refulfilledAfterReconciliation ?? []) {
        await recordFulfillmentDiscrepancy(trx, {
          shopId: domainEvent.shop_id,
          sourceDomainEventId: domain_event_id,
          lasyncroOrderId,
          lasyncroLineItemId: item.lasyncroLineItemId,
          lasyncroVariantId: item.lasyncroVariantId,
          type: 'refulfilled_after_reconciliation',
          quantity: item.quantity,
          eventTotal: item.eventTotal,
          occurredAt: canonicalEventTime,
          candidateLocations: item.locations,
        });
      }
    }

    /**
     * C4 line status (F2, owner-ratified): order_line_item_warehouse_status is PHYSICAL-only. Shopify-fulfilled
     * quantities per line live in order_line_shopify_fulfillments (the ledger above); a Shopify fulfillment never
     * marks a physical line shipped. Physical shipment is written only by confirmShipment (operator/carrier).
     */

    fulfilledByVariant = new Map<string, number>();
    for (const line of usableLines) {
      const variantId = line.lasyncroVariantId!;
      fulfilledByVariant.set(
        variantId,
        (fulfilledByVariant.get(variantId) ?? 0) + line.effective
      );
    }
  }

  /**
   * AGGREGATE MUTATION (RETURNING VERSION — CRITICAL FIX)
   * ----------------------------------------------------
   * MUST return the incremented version to avoid stale reads.
   */
  const [updatedOrder] = await trx('orders')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .update({
      order_updated_at: fulfillmentTimestamp,
      aggregate_version: trx.raw('aggregate_version + 1'),
    })
    .returning(['aggregate_version']);

  if (lineItems === null && isFulfilled) {
    /**
     * C7 complete backfill: historical complete-order semantics (every line, full ordered quantity).
     */
    const lasyncroEcho = await isLasyncroFulfillmentEcho(
      trx,
      lasyncroOrderId,
      payload.id
    );

    if (lasyncroEcho) {
      debugLog('[FULFILLMENT_LASYNCRO_ECHO_PHYSICAL_SKIP]', {
        eventId: domain_event_id,
        lasyncroOrderId,
        shopifyFulfillmentId: payload.id,
      });
    } else {
      await raiseReviews(await removeFulfilledUnits(
        trx, domainEvent.shop_id, lasyncroOrderId, canonicalEventTime, undefined, { createdAt: fulfillmentCreatedAt }
      ));
    }

    await trx('order_revenue_units')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .update({ fulfilled_quantity: trx.raw('quantity') });
  }

  if (fulfilledByVariant) {
    /**
     * REV-HARD-05 (line-accurate): demand stays open for every unit Shopify has not fulfilled. A decrease
     * (cancelled fulfillment) re-opens demand, including after a warehouse-confirmed shipment (W1: Shopify owns it).
     */
    for (const [variantId, fulfilled] of fulfilledByVariant) {
      await trx('order_revenue_units')
        .where({ lasyncro_order_id: lasyncroOrderId, lasyncro_variant_id: variantId })
        .update({
          fulfilled_quantity: allowRevenueRegression
            ? trx.raw('LEAST(quantity, ?)', [fulfilled])
            : trx.raw('GREATEST(fulfilled_quantity, LEAST(quantity, ?))', [fulfilled]),
        });
    }
  }

  /**
   * SIDE-EFFECT INTENT HOLDER
   * --------------------------
   * Must execute after transaction commit.
   */
  let reconciliationIntent:
    | {
        lasyncroOrderId: string;
        aggregateVersion: number;
        observed?: {
          status: 'fulfilled';
          observedAt: Date;
          source: 'shopify_sync';
        };
      }
    | undefined;


    if (!updatedOrder?.aggregate_version) {
      console.error('[AGGREGATE_VERSION_UPDATE_FAILED_FATAL]', {
        lasyncroOrderId,
        eventId: domain_event_id,
      });

      throw new Error(
        `[AGGREGATE_VERSION_MISSING] order=${lasyncroOrderId}`
      );
    };

    /**
     * PROJECTION ORCHESTRATION GUARD (CRITICAL FIX)
     * --------------------------------------------
     * Risk projection MUST NOT be invoked from handlers.
     *
     * Reason:
     * - breaks projection determinism
     * - bypasses projection engine
     * - causes partial projection execution
     *
     * Expected:
     * - risk projection executed by projection engine orchestration layer
     */
    console.warn('[PROJECTION_ORCHESTRATION_VIOLATION_PREVENTED]', {
      handler: 'orders.fulfilled',
      projection: 'orderRiskProjection',
      eventId: domain_event_id
    });

    /**
     * CAPTURE RECONCILIATION INTENT
     */
    reconciliationIntent = {
      lasyncroOrderId,
      /**
       * VERSION SOURCE OF TRUTH (CRITICAL)
       * ---------------------------------
       * MUST use DB-returned version, NOT stale pre-update variable.
       */
      aggregateVersion: updatedOrder.aggregate_version,
      observed:
        isFulfilled
          ? {
              status: 'fulfilled',
              observedAt: new Date(domainEvent.event_time),
              source: 'shopify_sync' as const,
            }
          : undefined,
    };

    if (reconciliationIntent) {
    if (
      reconciliationIntent.observed &&
      reconciliationIntent.observed.source !== 'shopify_sync'
    ) {
      console.error('[OBSERVED_SOURCE_MISMATCH]', {
        received: reconciliationIntent.observed.source,
      });
    }

    const normalizedObserved = reconciliationIntent.observed
      ? {
          status: 'fulfilled' as const,
          observedAt: new Date(reconciliationIntent.observed.observedAt),
          source: 'shopify_sync' as const,
        }
      : undefined;

    if (process.env.REBUILD_MODE === 'true') {
      console.log(
        '[REBUILD_MODE] reconciliation publish skipped',
        reconciliationIntent.lasyncroOrderId
      );
    } else {
      /**
       * POST-COMMIT PUBLISH (CRITICAL)
       * ------------------------------
       * publishReconciliationJob MUST fire only after the projection
       * transaction commits. Publishing inside the transaction risks
       * ghost jobs: the queue message is delivered but the DB write
       * rolls back, leaving reconciliation referencing a non-existent
       * aggregate version.
       *
       * trx.executionPromise resolves on commit, rejects on rollback.
       * The publish is chained onto commit — never fires on rollback.
       */
      const intentSnapshot = reconciliationIntent;
      trx.executionPromise.then(async () => {
        try {
          await publishReconciliationJob(
            intentSnapshot.lasyncroOrderId,
            intentSnapshot.aggregateVersion,
            normalizedObserved
          );
          debugLog('[RECONCILIATION_JOB_PUBLISHED_POST_COMMIT]', {
            lasyncroOrderId: intentSnapshot.lasyncroOrderId,
            aggregateVersion: intentSnapshot.aggregateVersion,
          });
        } catch (err) {
          // Non-fatal: projection is already committed.
          // Reconciliation will be retried via its own recovery path.
          console.error('[RECONCILIATION_JOB_PUBLISH_FAILED_POST_COMMIT]', {
            lasyncroOrderId: intentSnapshot.lasyncroOrderId,
            aggregateVersion: intentSnapshot.aggregateVersion,
            error: err,
          });
        }
      });
    }
  }
}