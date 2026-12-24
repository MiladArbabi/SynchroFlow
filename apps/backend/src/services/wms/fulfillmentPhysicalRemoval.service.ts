import type { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { v5 as uuidv5 } from 'uuid';
import { resolveShopifyOpeningBaselineAt } from '../inventory/resolveShopifyOpeningBaseline.js';
import {
  binsCountedSince, earliestFulfillmentTime, lockStockCounts, reviewedLineUnits, unexplainedLosses, unitsFulfilledBefore, type StockLoss,
} from './fulfillmentStockEvidence.service.js';
import { normalizeShopifyGid } from './shopifyOpeningInventorySnapshot.service.js';

const FULFILLMENT_REMOVAL_NAMESPACE =
  'da62cc94-65a7-4afb-a819-e79ce724d86e';

export type FulfillmentPhysicalLocationConflictCode =
  | 'LOCATION_NOT_FOUND'
  | 'LOCATION_AMBIGUOUS'
  | 'PARTIAL_ALLOCATION'
  /** D6: the stock was counted or written off after the unit could have left; it may already be deducted. */
  | 'STOCK_COUNTED_SINCE';

export type FulfillmentPhysicalCandidateLocation = {
  location_code: string;
  on_hand_quantity: string;
  unexplained_loss?: number;
};

/**
 * Structured diagnostic for Shopify fulfillment when commerce truth is known
 * but one safe LaSyncro physical location cannot be established.
 *
 * The Error message deliberately preserves the historical contract used by
 * existing direct-service regression tests and operational logs.
 */
export class FulfillmentPhysicalLocationConflict extends Error {
  readonly code: FulfillmentPhysicalLocationConflictCode;
  readonly lasyncroLineItemId: string;
  readonly lasyncroVariantId: string;
  readonly quantity: number;
  readonly candidateLocations: FulfillmentPhysicalCandidateLocation[];

  constructor(input: {
    code: FulfillmentPhysicalLocationConflictCode;
    lasyncroLineItemId: string;
    lasyncroVariantId: string;
    quantity: number;
    candidateLocations: FulfillmentPhysicalCandidateLocation[];
  }) {
    super(
      `[FULFILLMENT_PHYSICAL_REMOVAL] ${input.code} line=${input.lasyncroLineItemId}`
    );

    this.name = 'FulfillmentPhysicalLocationConflict';
    this.code = input.code;
    this.lasyncroLineItemId = input.lasyncroLineItemId;
    this.lasyncroVariantId = input.lasyncroVariantId;
    this.quantity = input.quantity;
    this.candidateLocations = input.candidateLocations;
  }
}

/**
 * Physical inventory semantics must match rebuildInventoryProjection.
 *
 * Economic order-ingestion `sale` rows are not physical debits.
 * Historical pre-0147 pick_scan sales remain the compatibility exception.
 * Canonical-repair bookkeeping compensators are physically neutral.
 */
const PHYSICAL_ON_HAND_CASE_SQL = `
  CASE
    WHEN movement_type = 'sale'
      AND triggered_by = 'pick_scan'
      THEN quantity_delta

    WHEN movement_type = 'reconciliation_correction'
      AND COALESCE(reference_type, '') <> 'canonical_repair'
      AND NOT (
        COALESCE(triggered_by, '') = 'inv_sale_backfill_01'
        AND reference_type = 'inventory_movement'
      )
      THEN quantity_delta

    WHEN movement_type IN (
      'inbound_purchase',
      'refund_return',
      'manual_adjustment',
      'opening_balance',
      'opening_inventory_reconcile',
      'location_transfer',
      'pick_removal',
      'fulfillment_removal',
      'damage',
      'shrinkage'
    )
      THEN quantity_delta

    ELSE 0
  END
`;

/**
 * A line whose fulfillment removals now exceed what Shopify's current per-line fulfilled quantity justifies
 * (a fulfillment was cancelled after stock left). Stock is NEVER restored automatically; the caller records it
 * for reconciliation (SF-PACK-B2-1-FULFILLMENT-INTEGRITY C5).
 */
export interface FulfillmentRemovalExcess {
  lasyncroLineItemId: string;
  lasyncroVariantId: string;
  /** Current excess: units removed by fulfillment beyond what Shopify's current fulfilled quantity justifies. */
  quantity: number;
  /**
   * M3-A: monotone event total — every unit of this line Shopify ever withdrew (cancelled / error / failure ledger
   * rows; a withdrawn fulfillment never revives, a re-fulfillment is a new fulfillment). Bounds attribution so a
   * distinct later cancellation is always new, and a repeat of an unchanged state never is.
   */
  eventTotal: number;
  locations: Array<{ location_code: string; on_hand_quantity: number }>;
}

/**
 * M3-A (owner-ratified): a recount changes physical stock, not order ownership. Units of a line whose cancelled-after-
 * removal conflict was resolved by a physical recount are no longer "already removed for this line": when Shopify
 * fulfils them again, LaSyncro cannot know which physical units left. Nothing is removed or restocked; the ambiguity
 * is surfaced for a human.
 */
export interface FulfillmentRefulfilledAfterReconciliation {
  lasyncroLineItemId: string;
  lasyncroVariantId: string;
  /** Current ambiguous quantity: justified units that rely on a removal a recount has since reconciled. */
  quantity: number;
  /** Monotone event total: units of every fulfillment of this line Shopify created after the first such recount. */
  eventTotal: number;
  locations: Array<{ location_code: string; on_hand_quantity: number }>;
}

export interface FulfillmentPhysicalRemovalOutcome {
  excess: FulfillmentRemovalExcess[];
  /** Present only when at least one line is ambiguous (keeps the established `{ excess }` outcome shape otherwise). */
  refulfilledAfterReconciliation?: FulfillmentRefulfilledAfterReconciliation[];
}

/** What the event being processed says about its own fulfillment (D6). */
export interface FulfillmentRemovalSource {
  /**
   * When Shopify created the fulfillment: the units cannot have left before it. Unlike the event time, a later
   * tracking update does not move it. Null when Shopify gave none. Omitted: `fulfilledAt`.
   */
  createdAt?: Date | null;
  /** Units of this fulfillment per line. A line with more left to account for also has units of other fulfillments. */
  unitsByLine?: ReadonlyMap<string, number>;
}

export interface FulfillmentRemovalResult extends FulfillmentPhysicalRemovalOutcome {
  /** Lines whose remaining units were not deducted and need a review. Other lines are unaffected. */
  conflicts: FulfillmentPhysicalLocationConflict[];
}

const WITHDRAWN_FULFILLMENT_STATUSES = ['cancelled', 'error', 'failure'];

/** Σ quantity of this line's ledger rows Shopify withdrew (monotone). */
async function lineWithdrawnQuantity(trx: Knex.Transaction, shopId: number, lasyncroLineItemId: string): Promise<number> {
  const row = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId })
    .whereIn('fulfillment_status', WITHDRAWN_FULFILLMENT_STATUSES)
    .sum<{ q: string }>('quantity as q')
    .first();
  return Number(row?.q ?? 0);
}

/** Recount-resolved cancelled-after-removal excess of this line (Σ quantity, first resolution time). */
async function lineReconciledExcess(
  trx: Knex.Transaction, shopId: number, lasyncroLineItemId: string
): Promise<{ quantity: number; firstResolvedAt: Date | null }> {
  const row: any = await trx('inventory_reconciliation_conflicts')
    .where({
      shop_id: shopId,
      lasyncro_line_item_id: lasyncroLineItemId,
      conflict_type: 'fulfillment_cancelled_after_removal',
      status: 'resolved',
    })
    .whereIn('resolution_action', ['physical_recount_verified', 'physical_recount_corrected'])
    .first(trx.raw('COALESCE(SUM(quantity), 0)::int AS q'), trx.raw('MIN(resolved_at) AS first_resolved_at'));
  return { quantity: Number(row?.q ?? 0), firstResolvedAt: row?.first_resolved_at ? new Date(row.first_resolved_at) : null };
}

/** Σ quantity of this line's ledger rows (any status) first recorded after `after` (monotone: rows are never deleted). */
async function lineFulfilledSince(trx: Knex.Transaction, shopId: number, lasyncroLineItemId: string, after: Date): Promise<number> {
  const row = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId })
    .where('created_at', '>', after)
    .sum<{ q: string }>('quantity as q')
    .first();
  return Number(row?.q ?? 0);
}

/** A Shopify numeric or GID identifier as its number; other values unchanged. */
const shopifyNumber = (value: unknown): string => String(value ?? '').trim().split('/').pop()!;

/**
 * Shopify says what was fulfilled; only its location says whether the units left this warehouse. Per line: units
 * Shopify fulfilled from a mapped warehouse's Location (`local`) and from another one (`elsewhere`). Anything else has
 * no authority: no mapping, no location, two locations for one fulfillment, or no fulfillment record at all.
 *
 * The location is read from every event received for the fulfillment, so a later update or a replayed copy that omits
 * it cannot lose it. LaSyncro's own shipments and units that left before the opening stock are not Shopify evidence.
 */
async function fulfilledUnitsByLocation(
  trx: Knex.Transaction, shopId: number, lasyncroOrderId: string,
): Promise<{ echoed: Map<string, number>; of: (lineId: string, baselineAt: Date | null) => { local: number; elsewhere: number } }> {
  const rows: any[] = await trx('order_line_shopify_fulfillments as f')
    .leftJoin('domain_events as e', 'e.id', 'f.source_domain_event_id')
    .where({ 'f.shop_id': shopId, 'f.lasyncro_order_id': lasyncroOrderId, 'f.fulfillment_status': 'success' })
    .whereNotNull('f.lasyncro_line_item_id')
    .select('f.lasyncro_line_item_id', 'f.shopify_fulfillment_id', 'f.quantity', 'f.source_event_time',
      trx.raw(`e.event_payload->>'created_at' AS created_at`));
  const ids = [...new Set(rows.map((row) => shopifyNumber(row.shopify_fulfillment_id)))];
  const reported: any[] = ids.length === 0 ? [] : await trx('domain_events')
    .where({ shop_id: shopId }).whereIn('event_type', ['orders/fulfilled', 'orders/fulfillment_updated'])
    .whereRaw(`event_payload->>'id' = ANY(?)`, [ids])
    .whereRaw(`event_payload->>'location_id' IS NOT NULL`)
    .distinct(trx.raw(`event_payload->>'id' AS id`), trx.raw(`event_payload->>'location_id' AS location_id`));
  const mapped = new Set((await trx('warehouses').where({ shop_id: shopId }).pluck('external_location_id'))
    .map((id: unknown) => normalizeShopifyGid('Location', id)).filter(Boolean));

  const shipment = await trx('order_warehouse_status').where({ lasyncro_order_id: lasyncroOrderId }).first('shopify_fulfillment_id');
  const writebacks: unknown[] = await trx('shopify_fulfillment_writebacks').where({ lasyncro_order_id: lasyncroOrderId })
    .whereIn('state', ['succeeded', 'reconciled_created']).pluck('shopify_fulfillment_id');
  const own = new Set([shipment?.shopify_fulfillment_id, ...writebacks].filter(Boolean).map(shopifyNumber));

  const echoed = new Map<string, number>();
  for (const row of rows.filter((r) => own.has(shopifyNumber(r.shopify_fulfillment_id)))) {
    const lineId = String(row.lasyncro_line_item_id);
    echoed.set(lineId, (echoed.get(lineId) ?? 0) + Number(row.quantity));
  }

  return {
    echoed,
    of: (lineId, baselineAt) => {
      const units = { local: 0, elsewhere: 0 };
      for (const row of rows) {
        const id = shopifyNumber(row.shopify_fulfillment_id);
        if (String(row.lasyncro_line_item_id) !== lineId || own.has(id)) continue;
        const created = Date.parse(row.created_at ?? '');
        const left = Math.min(+new Date(row.source_event_time), Number.isNaN(created) ? Infinity : created);
        if (baselineAt && left < baselineAt.getTime()) continue;
        const locations = [...new Set(reported.filter((r) => r.id === id)
          .map((r) => normalizeShopifyGid('Location', r.location_id)))];
        if (mapped.size === 0 || locations.length !== 1 || !locations[0]) continue;
        units[mapped.has(locations[0]) ? 'local' : 'elsewhere'] += Number(row.quantity);
      }
      return units;
    },
  };
}

/**
 * `removeFulfilledUnits` for callers that handle one failure: the first line that needs a review is thrown.
 */
export async function applyFulfillmentPhysicalRemoval(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  fulfilledAt: Date,
  lineTargets?: ReadonlyMap<string, number>
): Promise<FulfillmentPhysicalRemovalOutcome> {
  const { conflicts, ...outcome } = await removeFulfilledUnits(trx, shopId, lasyncroOrderId, fulfilledAt, lineTargets);
  if (conflicts.length > 0) throw conflicts[0];
  return outcome;
}

/**
 * Physically removes Shopify-fulfilled units that LaSyncro has not already accounted for. The one rule for every
 * fulfillment: ordinary, late, concurrent with a count, or recovered (D6).
 *
 * lineTargets (SF-PACK-B2-1-FULFILLMENT-INTEGRITY C5): when provided, ONLY the listed lines are processed and each
 * line's target is its authoritative Shopify fulfilled quantity (clamped to the ordered quantity). Lines absent
 * from the map are untouched. Physical line status is never written here (F2: physical-only, set by shipment).
 * When omitted, every line targets its full ordered quantity: the historical complete-fulfillment semantics, kept
 * for complete backfill events and the existing direct callers.
 *
 * Outstanding per line = max(0, target − picked_confirmed − already_removed_by_fulfillment − reviewed). Picked units
 * are never removed again, and neither are units a review stands for: counting settles those, not another deduction.
 * Units of the line fulfilled before Shopify's opening baseline were never part of this stock and are left out too.
 *
 * Of the outstanding units, only those Shopify fulfilled from a mapped Location may be deducted. Units fulfilled from
 * another Location left no stock here: their reservation ends. Units without location authority go to a review.
 *
 * Those units are deducted only when nothing suggests they are already gone from the ledger. If the bin was counted
 * after they could have left, or units went missing while the order was open, the whole remainder needs a review: its
 * reservation ends, and no stock is deducted.
 */
export async function removeFulfilledUnits(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  fulfilledAt: Date,
  lineTargets?: ReadonlyMap<string, number>,
  source: FulfillmentRemovalSource = {}
): Promise<FulfillmentRemovalResult> {
  const outcome: FulfillmentRemovalResult = { excess: [], conflicts: [] };

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .modify((query) => {
      if (lineTargets) {
        query.whereIn('lasyncro_line_item_id', Array.from(lineTargets.keys()));
      }
    })
    .orderBy('lasyncro_line_item_id')
    .select(
      'lasyncro_line_item_id',
      'lasyncro_variant_id',
      'quantity'
    );

  await lockStockCounts(trx, shopId, lines.map((line: any) => line.lasyncro_variant_id).filter(Boolean).map(String));
  const order = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
    .first('order_created_at', 'created_at');
  const orderPlacedAt = new Date(Math.min(+new Date(order.order_created_at), +new Date(order.created_at)));
  const createdAt = source.createdAt === undefined ? fulfilledAt : source.createdAt;
  const fulfilledFrom = await fulfilledUnitsByLocation(trx, shopId, lasyncroOrderId);
  /** Missing units already explained by an earlier line of this event: its review is not recorded yet. */
  const explainedHere = new Map<string, number>();

  for (const line of lines) {
    const lasyncroLineItemId = String(line.lasyncro_line_item_id);
    const lasyncroVariantId = String(line.lasyncro_variant_id);
    const orderedQuantity = Number(line.quantity);
    const targetQuantity = lineTargets
      ? Math.max(0, Math.min(orderedQuantity, Number(lineTargets.get(lasyncroLineItemId) ?? 0)))
      : orderedQuantity;

    /**
     * SHOPIFY → LASYNCRO PHYSICAL AUTHORITY CUTOVER
     * ---------------------------------------------
     * Initial Shopify sync establishes the variant's opening baseline — the
     * Shopify opening_balance (legacy) or the opening expectation's
     * observed_at (v2), see resolveShopifyOpeningBaseline. Fulfillments whose event-time predates that
     * baseline are historical Shopify truth already reflected in the baseline.
     *
     * Replaying their physical debit would double-apply history.
     *
     * We do not infer a LaSyncro bin/location or write fulfillment_removal. Commercial state is reconstructed
     * by the caller from the Shopify ledger; the physical line status is never written from Shopify (F2).
     */
    const shopifyBaselineAt = await resolveShopifyOpeningBaselineAt(
      trx,
      shopId,
      lasyncroVariantId
    );

    // D6: a tracking update after the baseline does not make an earlier fulfillment a new one.
    if (
      shopifyBaselineAt &&
      Math.min(fulfilledAt.getTime(), (createdAt ?? fulfilledAt).getTime()) < shopifyBaselineAt.getTime()
    ) {
      console.info('[FULFILLMENT_PRE_BASELINE_PHYSICAL_SKIP]', {
        shopId,
        lasyncroOrderId,
        lasyncroLineItemId,
        lasyncroVariantId,
        fulfilledAt,
        shopifyBaselineAt,
      });

      // F2: Shopify evidence never writes the PHYSICAL line status (commercial truth stays in the ledger).
      continue;
    }

    const warehouseState =
      await trx('order_line_item_warehouse_status')
        .where({
          shop_id: shopId,
          lasyncro_line_item_id: lasyncroLineItemId,
        })
        .forUpdate()
        .first('status');

    const lineAlreadyShipped = warehouseState?.status === 'shipped';

    // Legacy complete path: a shipped line needs nothing. The per-line path still checks it for excess removal.
    if (lineAlreadyShipped && !lineTargets) {
      continue;
    }

    const pickedRow = await trx('pick_scan_log')
      .where({
        shop_id: shopId,
        lasyncro_line_item_id: lasyncroLineItemId,
        status: 'confirmed',
      })
      .sum<{ quantity: string }>('quantity_confirmed as quantity')
      .first();

    const pickedQuantity = Number(pickedRow?.quantity ?? 0);

    const priorFulfillmentRemovalRow =
      await lineFulfillmentRemovals(trx, shopId, lasyncroVariantId, lasyncroLineItemId)
        .sum<{ quantity: string }>('quantity_delta as quantity')
        .first();

    const alreadyRemovedByFulfillment =
      Math.abs(Number(priorFulfillmentRemovalRow?.quantity ?? 0));

    // D6: units a review stands for were never removed, so they justify no removal either.
    const reviewed = await reviewedLineUnits(trx, shopId, lasyncroLineItemId);

    const justifiedRemoval = Math.max(0, targetQuantity - pickedQuantity - reviewed.undeducted);

    if (alreadyRemovedByFulfillment > justifiedRemoval) {
      /**
       * Shopify's fulfilled quantity for this line dropped below what was already physically removed
       * (cancelled fulfillment). Physical truth is unknown: never auto-restock; surface for reconciliation.
       */
      const removalLocations = await lineFulfillmentRemovals(
        trx, shopId, lasyncroVariantId, lasyncroLineItemId
      )
        .groupBy('location_code')
        .orderBy('location_code')
        .select('location_code', trx.raw('-SUM(quantity_delta) AS removed'));

      outcome.excess.push({
        lasyncroLineItemId,
        lasyncroVariantId,
        quantity: alreadyRemovedByFulfillment - justifiedRemoval,
        eventTotal: await lineWithdrawnQuantity(trx, shopId, lasyncroLineItemId),
        locations: removalLocations.map((row: any) => ({
          location_code: String(row.location_code),
          on_hand_quantity: Number(row.removed),
        })),
      });
    }

    // A shipped line never receives further removals and is never un-shipped by this path.
    if (lineAlreadyShipped) {
      continue;
    }

    /**
     * M3-A: of the units already removed for this line, `reconciled` were afterwards reconciled by a physical recount
     * (their cancellation conflict resolved). Those removals no longer prove anything about this line's units, so the
     * part of the justified quantity that only they would cover is AMBIGUOUS: reported, never removed, never claimed.
     * The normal removal below is unchanged (it still nets against all prior removals, so nothing is double-removed).
     */
    const reconciled = await lineReconciledExcess(trx, shopId, lasyncroLineItemId);
    if (reconciled.quantity > 0 && reconciled.firstResolvedAt) {
      const stillValidRemoval = Math.max(0, alreadyRemovedByFulfillment - reconciled.quantity);
      const ambiguous = Math.max(0, Math.min(justifiedRemoval, alreadyRemovedByFulfillment) - stillValidRemoval);
      if (ambiguous > 0) {
        const locations = await lineFulfillmentRemovals(trx, shopId, lasyncroVariantId, lasyncroLineItemId)
          .groupBy('location_code')
          .orderBy('location_code')
          .select('location_code', trx.raw('-SUM(quantity_delta) AS removed'));
        (outcome.refulfilledAfterReconciliation ??= []).push({
          lasyncroLineItemId,
          lasyncroVariantId,
          quantity: ambiguous,
          eventTotal: await lineFulfilledSince(trx, shopId, lasyncroLineItemId, reconciled.firstResolvedAt),
          locations: locations.map((row: any) => ({
            location_code: String(row.location_code),
            on_hand_quantity: Number(row.removed),
          })),
        });
      }
    }

    let remainingQuantity =
      targetQuantity -
      pickedQuantity -
      alreadyRemovedByFulfillment -
      reviewed.undeducted -
      (shopifyBaselineAt && lineTargets
        ? await unitsFulfilledBefore(trx, shopId, lasyncroLineItemId, shopifyBaselineAt)
        : 0);

    /**
     * Incremental removal identity (033 S8). A line's first removal keeps the historical shape and key
     * (reference order_line_item/line, device key shop:line:variant:location:quantity). Every later removal is
     * an increment: its device key also carries the cumulative quantity it completes, and it references its own
     * deterministic increment id (fulfillment_removal_increments) so the six-column reference uniqueness never
     * collides with an earlier removal of the same line and location. Replays recompute the same cumulative
     * value from the ledger, so they hit the same keys and are ignored.
     */
    let removedSoFar = alreadyRemovedByFulfillment;
    const removalCumulative = (quantity: number): number | null =>
      removedSoFar > 0 ? removedSoFar + quantity : null;

    if (remainingQuantity <= 0) {
      continue;
    }

    const allocations =
      await trx('pick_reservation_allocations')
        .where({
          shop_id: shopId,
          lasyncro_line_item_id: lasyncroLineItemId,
        })
        .orderBy('allocation_id')
        .select(
          'allocation_id',
          'lasyncro_variant_id',
          'location_code',
          'quantity'
        );

    const scannedAllocationIds =
      await trx('pick_scan_log')
        .where({
          shop_id: shopId,
          lasyncro_line_item_id: lasyncroLineItemId,
          status: 'confirmed',
        })
        .whereNotNull('reservation_allocation_id')
        .pluck('reservation_allocation_id');

    const scannedAllocationSet =
      new Set<string>(
        scannedAllocationIds.map((id: unknown) => String(id))
      );

    const releasableAllocations =
      allocations.filter(
        (allocation: any) =>
          !scannedAllocationSet.has(String(allocation.allocation_id))
      );

    // Picked units count against the mapped ones first: they are already off the shelf.
    const { local, elsewhere } = fulfilledFrom.of(lasyncroLineItemId, shopifyBaselineAt ?? null);
    const pickedForShopify = Math.max(0, pickedQuantity - (fulfilledFrom.echoed.get(lasyncroLineItemId) ?? 0));
    const deductible = Math.min(remainingQuantity, Math.max(0, local - alreadyRemovedByFulfillment - pickedForShopify));
    const fromElsewhere = Math.min(remainingQuantity - deductible, elsewhere);
    const unattributed = remainingQuantity - deductible - fromElsewhere;
    /** Units this warehouse still has to account for: deducted, or reviewed. */
    let toResolve = deductible + unattributed;

    // Decide before writing: which reservations end, and which bin supplies units that had none.
    const taken: Array<{ allocation_id: string; location_code: string; quantity: number }> = [];
    let unreserved = remainingQuantity;
    let partial: { allocation_id: string; location_code: string; quantity: number } | undefined;
    for (const allocation of releasableAllocations as any[]) {
      if (unreserved <= 0) break;
      const candidate = {
        allocation_id: String(allocation.allocation_id), location_code: String(allocation.location_code),
        quantity: Number(allocation.quantity),
      };
      if (candidate.quantity > unreserved) {
        // Nothing to take from stock here: a larger reservation simply stays for the units still to be fulfilled.
        if (toResolve === 0) continue;
        partial = candidate;
        break;
      }
      taken.push(candidate);
      unreserved -= candidate.quantity;
    }

    const review = (
      code: FulfillmentPhysicalLocationConflictCode, quantity: number,
      candidateLocations: FulfillmentPhysicalCandidateLocation[],
    ) => outcome.conflicts.push(new FulfillmentPhysicalLocationConflict({
      code, lasyncroLineItemId, lasyncroVariantId, quantity, candidateLocations,
    }));

    if (partial) {
      if (!lineTargets) {
        throw new Error(
          `[FULFILLMENT_PHYSICAL_REMOVAL] PARTIAL_ALLOCATION_UNSUPPORTED allocation=${partial.allocation_id}`
        );
      }
      /**
       * A partial Shopify fulfillment of a reserved, unpicked line: which reserved units left is unknown.
       * Flag for reconciliation (once) instead of guessing or failing the projection. The units stay reserved.
       */
      if (reviewed.partial < toResolve) {
        review('PARTIAL_ALLOCATION', toResolve,
          [{ location_code: partial.location_code, on_hand_quantity: String(partial.quantity) }]);
      }
      continue;
    }

    if (toResolve === 0) {
      for (const allocation of taken) {
        await endReservation(trx, shopId, lasyncroVariantId, allocation, fulfilledAt);
      }
      continue;
    }

    const unsupplied = Math.max(0, toResolve - taken.reduce((n, allocation) => n + allocation.quantity, 0));
    const supply = unsupplied > 0
      ? await supplyingBin(trx, shopId, lasyncroVariantId, unsupplied, fulfilledAt)
      : null;
    const bins = [...new Set([...taken.map((t) => t.location_code), ...(supply?.location ? [supply.location] : [])])];

    const ownUnitsOnly = toResolve <= (source.unitsByLine?.get(lasyncroLineItemId) ?? remainingQuantity);
    const couldHaveLeftAt = ownUnitsOnly ? createdAt : await earliestFulfillmentTime(trx, shopId, lasyncroLineItemId);
    const counted = await binsCountedSince(trx, shopId, lasyncroVariantId, bins, couldHaveLeftAt ?? orderPlacedAt);
    const losses = (await unexplainedLosses(trx, shopId, lasyncroVariantId, orderPlacedAt))
      .map((loss) => ({
        ...loss, quantity: loss.quantity - (explainedHere.get(`${lasyncroVariantId}:${loss.location_code}`) ?? 0),
      }))
      .filter((loss) => loss.quantity > 0);

    if (counted.length > 0 || losses.length > 0) {
      for (const allocation of taken) {
        await endReservation(trx, shopId, lasyncroVariantId, allocation, fulfilledAt);
      }
      const candidates = await reviewedBins(trx, shopId, lasyncroVariantId, bins, losses, toResolve);
      for (const { location_code, unexplained_loss = 0 } of candidates) {
        const key = `${lasyncroVariantId}:${location_code}`;
        explainedHere.set(key, (explainedHere.get(key) ?? 0) + unexplained_loss);
      }
      review('STOCK_COUNTED_SINCE', toResolve, candidates);
      continue;
    }

    if (unattributed > 0) {
      review('LOCATION_NOT_FOUND', unattributed,
        await reviewedBins(trx, shopId, lasyncroVariantId, bins.length ? bins : (supply?.candidates ?? []).map((c) => c.location_code), [], unattributed));
    }
    toResolve = deductible;

    for (const allocation of taken) {
      // Reserved units beyond the deductible ones only give up their reservation.
      const removalQuantity = Math.min(allocation.quantity, toResolve);
      if (removalQuantity === 0) {
        await endReservation(trx, shopId, lasyncroVariantId, allocation, fulfilledAt);
        continue;
      }

      if (await releaseReservation(trx, shopId, lasyncroVariantId, allocation, fulfilledAt)) {
        const removalInserted =
          await insertFulfillmentRemoval(
            trx,
            shopId,
            lasyncroOrderId,
            lasyncroLineItemId,
            lasyncroVariantId,
            allocation.location_code,
            removalQuantity,
            fulfilledAt,
            removalCumulative(removalQuantity)
          );

        removedSoFar += removalQuantity;

        if (removalInserted) {
          /**
           * INV-REPLAY-FULFILL-41: upsert, not update. Under REBUILD_MODE the
           * inventory_truth row does not exist yet — the projection is being
           * rebuilt from zero — so an update matched 0 rows and the guard
           * threw fatally, killing the replay.
           *
           * The engine does NOT rebuild the inventory projection after an
           * event (projection.engine.ts: "inventory projection is DISABLED →
           * MUST NOT call"), so this patch is the only runtime writer of
           * inventory_truth on fulfilment. It cannot be removed.
           *
           * Compounding is impossible: rebuildInventoryProjection merges with
           * EXCLUDED.on_hand_quantity — an absolute overwrite from the ledger
           * sum, not an accumulate — so any provisional value written here is
           * discarded when that variant is next derived.
           */
          await trx('inventory_truth')
            .insert({
              shop_id: shopId,
              lasyncro_variant_id: lasyncroVariantId,
              location_code: allocation.location_code,
              on_hand_quantity: -removalQuantity,
              reserved_quantity: 0,
              committed_quantity: 0,
              available_quantity: 0,
              last_evaluated_at: fulfilledAt,
              updated_at: fulfilledAt,
            })
            .onConflict([
              'shop_id',
              'lasyncro_variant_id',
              'location_code',
            ])
            .merge({
              on_hand_quantity: trx.raw(
                'inventory_truth.on_hand_quantity - ?',
                [removalQuantity]
              ),
              reserved_quantity: trx.raw(
                'GREATEST(0, inventory_truth.reserved_quantity - ?)',
                [allocation.quantity]
              ),
              // Reserved units that did not leave this stock are available again.
              available_quantity: trx.raw('inventory_truth.available_quantity + ?', [allocation.quantity - removalQuantity]),
              last_evaluated_at: fulfilledAt,
              updated_at: fulfilledAt,
            });
        }
      }

      await trx('pick_reservation_allocations')
        .where({
          shop_id: shopId,
          allocation_id: allocation.allocation_id,
        })
        .delete();

      toResolve -= removalQuantity;
    }

    if (toResolve > 0) {
      if (!supply?.location) {
        review(supply!.conflict!, toResolve, supply!.candidates);
        continue;
      }

      const stockLocation = { location_code: supply.location };

      const removalInserted =
        await insertFulfillmentRemoval(
          trx,
          shopId,
          lasyncroOrderId,
          lasyncroLineItemId,
          lasyncroVariantId,
          stockLocation.location_code,
          toResolve,
          fulfilledAt,
          removalCumulative(toResolve)
        );

      if (removalInserted) {
        // INV-REPLAY-FULFILL-41: upsert for the same reason as the allocation
        // path above. available_quantity is clamped at 0 to match
        // rebuildInventoryProjection's Math.max(0, onHand - reserved) — only
        // on_hand_quantity carries a negative, as the phantom-stock signal.
        await trx('inventory_truth')
          .insert({
            shop_id: shopId,
            lasyncro_variant_id: lasyncroVariantId,
            location_code: stockLocation.location_code,
            on_hand_quantity: -toResolve,
            reserved_quantity: 0,
            committed_quantity: 0,
            available_quantity: 0,
            last_evaluated_at: fulfilledAt,
            updated_at: fulfilledAt,
          })
          .onConflict([
            'shop_id',
            'lasyncro_variant_id',
            'location_code',
          ])
          .merge({
            on_hand_quantity: trx.raw(
              'inventory_truth.on_hand_quantity - ?',
              [toResolve]
            ),
            available_quantity: trx.raw(
              'GREATEST(0, inventory_truth.available_quantity - ?)',
              [toResolve]
            ),
            last_evaluated_at: fulfilledAt,
            updated_at: fulfilledAt,
          });
      }
    }

  }

  return outcome;
}

type Supply = {
  location: string | null;
  conflict: 'LOCATION_NOT_FOUND' | 'LOCATION_AMBIGUOUS' | null;
  candidates: FulfillmentPhysicalCandidateLocation[];
};

/**
 * The one bin that can have supplied units nobody had reserved.
 *
 * INV-REPLAY-FULFILL-41: resolved from inventory_movements, not inventory_truth. Under REBUILD_MODE the projection is
 * being rebuilt from zero rows, so querying it here asks where stock is in a world that does not exist yet. The ledger
 * is append-only and complete at every replay position; a line already deducted never gets here.
 *
 * EVENT-TIME CAUSALITY: future stock must never be used to explain an earlier fulfillment, so the bin must have held
 * the units then. D6: it must hold them now too — stock moved or picked since cannot be deducted there again.
 */
async function supplyingBin(
  trx: Knex.Transaction, shopId: number, variantId: string, quantity: number, fulfilledAt: Date
): Promise<Supply> {
  const rows: Array<{ location_code: string; at_fulfillment: string; now: string }> = await trx('inventory_movements')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .groupBy('location_code')
    .orderBy('location_code')
    .select(
      'location_code',
      trx.raw(`COALESCE(SUM(${PHYSICAL_ON_HAND_CASE_SQL}) FILTER (WHERE occurred_at <= ?), 0) AS at_fulfillment`, [fulfilledAt]),
      trx.raw(`SUM(${PHYSICAL_ON_HAND_CASE_SQL}) AS now`)
    );
  const then = rows.filter((row) => Number(row.at_fulfillment) >= quantity);
  if (then.length === 1 && Number(then[0].now) >= quantity) {
    return { location: then[0].location_code, conflict: null, candidates: [] };
  }
  if (then.length > 1) {
    return {
      location: null, conflict: 'LOCATION_AMBIGUOUS',
      candidates: then.map((row) => ({ location_code: row.location_code, on_hand_quantity: row.at_fulfillment })),
    };
  }
  // Spread over several bins, or moved since: the bins that record any of it now are where to look.
  const known = rows.some((row) => Number(row.at_fulfillment) > 0);
  return {
    location: null, conflict: 'LOCATION_NOT_FOUND',
    candidates: !known ? [] : rows.filter((row) => Number(row.now) > 0)
      .map((row) => ({ location_code: row.location_code, on_hand_quantity: row.now })),
  };
}

/** The bins a counted-since review is about, with the missing units it accounts for (never more than its own). */
async function reviewedBins(
  trx: Knex.Transaction, shopId: number, variantId: string, bins: string[], losses: StockLoss[], quantity: number
): Promise<FulfillmentPhysicalCandidateLocation[]> {
  const codes = [...new Set([...bins, ...losses.map((loss) => loss.location_code)])].sort();
  const stock = new Map<string, unknown>((await trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId }).whereIn('location_code', codes)
    .select('location_code', 'on_hand_quantity')).map((row: any) => [String(row.location_code), row.on_hand_quantity]));
  let unclaimed = quantity;
  return codes.map((location_code) => {
    const loss = Math.min(unclaimed, losses.find((l) => l.location_code === location_code)?.quantity ?? 0);
    unclaimed -= loss;
    return {
      location_code, on_hand_quantity: String(stock.get(location_code) ?? 0),
      ...(loss > 0 ? { unexplained_loss: loss } : {}),
    };
  });
}

/** The order no longer needs the units it had reserved; nothing is deducted. */
async function endReservation(
  trx: Knex.Transaction, shopId: number, variantId: string,
  allocation: { allocation_id: string; location_code: string; quantity: number }, fulfilledAt: Date
): Promise<void> {
  if (await releaseReservation(trx, shopId, variantId, allocation, fulfilledAt)) {
    await trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: allocation.location_code })
      .update({
        reserved_quantity: trx.raw('GREATEST(0, reserved_quantity - ?)', [allocation.quantity]),
        available_quantity: trx.raw(
          'GREATEST(0, on_hand_quantity - GREATEST(0, reserved_quantity - ?))', [allocation.quantity]),
        last_evaluated_at: fulfilledAt,
        updated_at: fulfilledAt,
      });
  }
  await trx('pick_reservation_allocations')
    .where({ shop_id: shopId, allocation_id: allocation.allocation_id })
    .delete();
}

/** Ledger release of one reservation; false when it was already released. */
async function releaseReservation(
  trx: Knex.Transaction, shopId: number, variantId: string,
  allocation: { allocation_id: string; location_code: string; quantity: number }, fulfilledAt: Date
): Promise<boolean> {
  const inserted = await trx('inventory_movements')
    .insert({
      lasyncro_inventory_movement_id: randomUUID(),
      lasyncro_variant_id: variantId,
      shop_id: shopId,
      movement_type: 'reservation_release',
      quantity_delta: -allocation.quantity,
      location_code: allocation.location_code,
      reference_type: 'pick_reservation_allocation',
      reference_id: allocation.allocation_id,
      platform: 'shopify',
      occurred_at: fulfilledAt,
      operator_id: null,
      triggered_by: 'shopify_fulfillment',
    })
    .onConflict(['shop_id', 'reference_type', 'reference_id', 'lasyncro_variant_id', 'location_code', 'movement_type'])
    .ignore()
    .returning('lasyncro_inventory_movement_id');
  return inserted.length === 1;
}

export const FULFILLMENT_REMOVAL_INCREMENT_REFERENCE =
  'fulfillment_removal_increment';

/**
 * Every fulfillment_removal of one order line: the legacy first removal (reference order_line_item) plus its
 * linked increments (reference fulfillment_removal_increment, linked through fulfillment_removal_increments).
 */
export function lineFulfillmentRemovals(
  trx: Knex | Knex.Transaction,
  shopId: number,
  lasyncroVariantId: string,
  lasyncroLineItemId: string
) {
  return trx('inventory_movements')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      movement_type: 'fulfillment_removal',
    })
    .where((scope) =>
      scope
        .where({
          reference_type: 'order_line_item',
          reference_id: lasyncroLineItemId,
        })
        .orWhere((increments) =>
          increments
            .where('reference_type', FULFILLMENT_REMOVAL_INCREMENT_REFERENCE)
            .whereIn(
              'reference_id',
              trx('fulfillment_removal_increments')
                .where({
                  shop_id: shopId,
                  lasyncro_line_item_id: lasyncroLineItemId,
                })
                .select('increment_id')
            )
        )
    );
}

async function insertFulfillmentRemoval(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  lasyncroLineItemId: string,
  lasyncroVariantId: string,
  locationCode: string,
  quantity: number,
  fulfilledAt: Date,
  cumulativeRemovedQuantity: number | null
): Promise<boolean> {
  const deviceEventId = uuidv5(
    [
      shopId,
      lasyncroLineItemId,
      lasyncroVariantId,
      locationCode,
      quantity,
      'fulfillment_removal',
      ...(cumulativeRemovedQuantity !== null
        ? [`cumulative=${cumulativeRemovedQuantity}`]
        : []),
    ].join(':'),
    FULFILLMENT_REMOVAL_NAMESPACE
  );

  const movementId = uuidv5(
    `${deviceEventId}:inventory`,
    FULFILLMENT_REMOVAL_NAMESPACE
  );

  // One increment per movement: derived from the device key, so increment ↔ movement is 1:1 and deterministic.
  const incrementId =
    cumulativeRemovedQuantity !== null
      ? uuidv5(`${deviceEventId}:increment`, FULFILLMENT_REMOVAL_NAMESPACE)
      : null;

  const inserted =
    await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: movementId,
        lasyncro_variant_id: lasyncroVariantId,
        shop_id: shopId,
        movement_type: 'fulfillment_removal',
        quantity_delta: -quantity,
        location_code: locationCode,
        reference_type: incrementId
          ? FULFILLMENT_REMOVAL_INCREMENT_REFERENCE
          : 'order_line_item',
        reference_id: incrementId ?? lasyncroLineItemId,
        device_event_id: deviceEventId,
        platform: 'shopify',
        occurred_at: fulfilledAt,
        operator_id: null,
        triggered_by: 'shopify_fulfillment',
      })
      .onConflict(['device_event_id'])
      .ignore()
      .returning('lasyncro_inventory_movement_id');

  if (incrementId) {
    // Same transaction as the movement; idempotent on replay (the movement already exists and is re-validated).
    await trx('fulfillment_removal_increments')
      .insert({
        increment_id: incrementId,
        shop_id: shopId,
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_line_item_id: lasyncroLineItemId,
        lasyncro_inventory_movement_id: movementId,
        cumulative_removed_quantity: cumulativeRemovedQuantity,
      })
      .onConflict(['increment_id'])
      .ignore();
  }

  return inserted.length === 1;
}
