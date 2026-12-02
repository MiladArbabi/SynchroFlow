import type { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { v5 as uuidv5 } from 'uuid';
import { resolveShopifyOpeningBaselineAt } from '../inventory/resolveShopifyOpeningBaseline.js';

const FULFILLMENT_REMOVAL_NAMESPACE =
  'da62cc94-65a7-4afb-a819-e79ce724d86e';

export type FulfillmentPhysicalLocationConflictCode =
  | 'LOCATION_NOT_FOUND'
  | 'LOCATION_AMBIGUOUS'
  | 'PARTIAL_ALLOCATION';

export type FulfillmentPhysicalCandidateLocation = {
  location_code: string;
  on_hand_quantity: string;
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

/**
 * Physically removes Shopify-fulfilled units that LaSyncro has not already accounted for.
 *
 * lineTargets (SF-PACK-B2-1-FULFILLMENT-INTEGRITY C5): when provided, ONLY the listed lines are processed and each
 * line's target is its authoritative Shopify fulfilled quantity (clamped to the ordered quantity). Lines absent
 * from the map are untouched. Physical line status is never written here (F2: physical-only, set by shipment).
 * When omitted, every line targets its full ordered quantity: the historical complete-fulfillment semantics, kept
 * for complete backfill events and the existing direct callers.
 *
 * Removal per line = max(0, target − picked_confirmed − already_removed_by_fulfillment). Picked units are never
 * removed again.
 */
export async function applyFulfillmentPhysicalRemoval(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  fulfilledAt: Date,
  lineTargets?: ReadonlyMap<string, number>
): Promise<FulfillmentPhysicalRemovalOutcome> {
  const outcome: FulfillmentPhysicalRemovalOutcome = { excess: [] };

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

    if (
      shopifyBaselineAt &&
      fulfilledAt.getTime() < shopifyBaselineAt.getTime()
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

    const justifiedRemoval = Math.max(0, targetQuantity - pickedQuantity);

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
      alreadyRemovedByFulfillment;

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

    for (const allocation of releasableAllocations) {
      if (remainingQuantity <= 0) {
        break;
      }

      const allocationQuantity = Number(allocation.quantity);

      if (allocationQuantity > remainingQuantity) {
        if (lineTargets) {
          /**
           * A partial Shopify fulfillment of a reserved, unpicked line: which reserved units left is unknown.
           * Flag for reconciliation instead of guessing or failing the projection.
           */
          throw new FulfillmentPhysicalLocationConflict({
            code: 'PARTIAL_ALLOCATION',
            lasyncroLineItemId,
            lasyncroVariantId,
            quantity: remainingQuantity,
            candidateLocations: [
              {
                location_code: String(allocation.location_code),
                on_hand_quantity: String(allocationQuantity),
              },
            ],
          });
        }

        throw new Error(
          `[FULFILLMENT_PHYSICAL_REMOVAL] PARTIAL_ALLOCATION_UNSUPPORTED allocation=${allocation.allocation_id}`
        );
      }

      const removalQuantity = allocationQuantity;

      const releaseInserted =
        await trx('inventory_movements')
          .insert({
            lasyncro_inventory_movement_id: randomUUID(),
            lasyncro_variant_id: lasyncroVariantId,
            shop_id: shopId,
            movement_type: 'reservation_release',
            quantity_delta: -removalQuantity,
            location_code: allocation.location_code,
            reference_type: 'pick_reservation_allocation',
            reference_id: allocation.allocation_id,
            platform: 'shopify',
            occurred_at: fulfilledAt,
            operator_id: null,
            triggered_by: 'shopify_fulfillment',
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

      if (releaseInserted.length === 1) {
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
                [removalQuantity]
              ),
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

      remainingQuantity -= removalQuantity;
    }

    if (remainingQuantity > 0) {
      /**
       * INV-REPLAY-FULFILL-41: resolved from inventory_movements, not
       * inventory_truth. Under REBUILD_MODE the projection is being rebuilt
       * from zero rows, so querying it here asks where stock is in a world
       * that does not exist yet — the replay died fatally on the first
       * fulfilled order with no prior stow events (there are none in the
       * event stream; opening_balance is written outside it).
       *
       * The ledger is append-only and complete at every replay position, so
       * this answers identically during replay and at runtime. No REBUILD_MODE
       * branch, and no second code path to keep in sync.
       *
       * available_quantity is deliberately dropped: it is a projection concept
       * (on_hand minus reserved) with no ledger equivalent. Reservations are
       * already consumed by the allocation loop above — reaching this fallback
       * means there were none for this line.
       *
       * quantity_delta is PRE-SIGNED at the ledger layer
       * (rebuildInventoryProjection.ts), so a plain SUM is correct.
       */
      const stockLocations =
        await trx('inventory_movements')
          .where({
            shop_id: shopId,
            lasyncro_variant_id: lasyncroVariantId,
          })
          /**
           * EVENT-TIME CAUSALITY
           * --------------------
           * Future stock must never be used to explain an earlier fulfillment.
           */
          .andWhere('occurred_at', '<=', fulfilledAt)
          .groupBy('location_code')
          .havingRaw(
            `SUM(${PHYSICAL_ON_HAND_CASE_SQL}) >= ?`,
            [remainingQuantity]
          )
          .select<{ location_code: string; on_hand_quantity: string }[]>(
            'location_code',
            trx.raw(
              `SUM(${PHYSICAL_ON_HAND_CASE_SQL}) as on_hand_quantity`
            )
          );

      if (stockLocations.length === 0) {
        throw new FulfillmentPhysicalLocationConflict({
          code: 'LOCATION_NOT_FOUND',
          lasyncroLineItemId,
          lasyncroVariantId,
          quantity: remainingQuantity,
          candidateLocations: stockLocations,
        });
      }

      if (stockLocations.length > 1) {
        throw new FulfillmentPhysicalLocationConflict({
          code: 'LOCATION_AMBIGUOUS',
          lasyncroLineItemId,
          lasyncroVariantId,
          quantity: remainingQuantity,
          candidateLocations: stockLocations,
        });
      }

      const [stockLocation] = stockLocations;

      const removalInserted =
        await insertFulfillmentRemoval(
          trx,
          shopId,
          lasyncroOrderId,
          lasyncroLineItemId,
          lasyncroVariantId,
          stockLocation.location_code,
          remainingQuantity,
          fulfilledAt,
          removalCumulative(remainingQuantity)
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
            on_hand_quantity: -remainingQuantity,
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
              [remainingQuantity]
            ),
            available_quantity: trx.raw(
              'GREATEST(0, inventory_truth.available_quantity - ?)',
              [remainingQuantity]
            ),
            last_evaluated_at: fulfilledAt,
            updated_at: fulfilledAt,
          });
      }
    }

  }

  return outcome;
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
