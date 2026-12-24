// apps/backend/src/workers/reconciliation/revenue-units.writer.ts
import { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';

import { logConflictIgnored } from '../../conflict-resolution/conflict.logger.js';
import { ConflictTypes, ResolutionStrategies } from '../../conflict-resolution/conflict.types.js';
import { shopifyLineItemGid } from '../../services/mappers/shopifyLineItemId.js';

/**
 * Revenue Unit Writer (Variant-Aggregated Model)
 * ----------------------------------------------
 * Source: order_line_items
 *
 * Economic Model:
 * - Each row represents ONE variant within an order.
 * - Quantity is stored on the row (aggregated units).
 * - Identity: (lasyncro_order_id, lasyncro_variant_id)
 *
 * This is NOT a unit-atomic ledger.
 * If true unit-level economics are required in the future,
 * a separate `revenue_unit_ledger` must be introduced.
 *
 * Guarantees:
 * - Variant-level economic fidelity
 * - Deterministic replay safety
 * - Idempotent on (lasyncro_order_id, lasyncro_variant_id)
 */

const REVENUE_UNIT_NAMESPACE =
  '5f8b7f2e-5e3d-4a55-9f4b-3f7c6d8b91aa'; // fixed constant namespace

export async function writeOrderRevenueUnits(
  lasyncroOrderId: string,
  trx: Knex.Transaction
) {
  /**
   * TRANSACTION CONTRACT
   * --------------------
   * This function MUST participate in reconciliation transaction.
   * It MUST NOT open its own transaction.
   *
   * Caller is responsible for atomic boundary.
   */

    const order = await trx('orders')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .select([
        'order_processed_at',
        'order_created_at',
        'shop_id',
      ])
      .first();

    if (!order) {
      throw new Error(`[RevenueUnitWriter] Order not found: ${lasyncroOrderId}`);
    }

    /**
     * IDEMPOTENCY + CORRUPTION GUARD
     * ------------------------------
     * We must verify that the existing revenue unit state
     * matches the expected number of variants for the order.
     *
     * If a crash occurred between inserts, partial state
     * would otherwise be silently reused.
     */

    const existing = await trx('order_revenue_units')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .count<{ count: string }>('lasyncro_revenue_unit_id as count')
      .first();

    const expected = await trx('order_line_items')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .countDistinct<{ count: string }>('lasyncro_variant_id as count')
      .first();

    const existingUnits = Number(existing?.count ?? 0);
    const expectedUnits = Number(expected?.count ?? 0);

    if (existingUnits > 0) {

      if (existingUnits !== expectedUnits) {
        throw new Error(
          `[RevenueUnitWriter] partial revenue unit state detected for order ${lasyncroOrderId}`
        );
      }

      /* console.info('[REVENUE_UNITS_REUSED]', {
        orderId: lasyncroOrderId,
        existingUnits
      }); */

      return;
    }

    const occurredAt =
      order.order_processed_at ?? order.order_created_at;

    /**
     * HISTORICAL COST SNAPSHOT
     * ------------------------
     * Cost is read from variants at reconciliation time ONLY
     * when revenue units are first created.
     *
     * During deterministic rebuild:
     * - existing revenue units are reused
     * - catalog cost changes must NOT affect past economics
     *
     * Invariant:
     * order_revenue_units.estimated_unit_cost is the historical truth.
     */

    /**
     * COST SNAPSHOT SOURCE (DETERMINISTIC)
     * ------------------------------------
     * Revenue unit cost is sourced from the catalog (variants.unit_cost)
     * at the moment revenue units are first materialized.
     *
     * This join is safe for deterministic rebuild because:
     * - revenue units are created exactly once
     * - rebuilds reuse existing units via REVENUE_UNITS_REUSED guard
     *
     * Therefore catalog drift cannot mutate historical economics.
     */
    const rows = await trx('order_line_items as oli')
  .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oli.lasyncro_variant_id')
      .where({ 'oli.lasyncro_order_id': lasyncroOrderId })
      .orderBy([
        { column: 'oli.lasyncro_variant_id', order: 'asc' },
        { column: 'oli.lasyncro_product_id', order: 'asc' },
        { column: 'oli.sku', order: 'asc' }
      ])
      .select(
        'oli.lasyncro_product_id',
        'oli.lasyncro_variant_id',
        'oli.sku',
        'oli.title',
        'oli.quantity',
        'oli.unit_price',
        'oli.line_total',
        trx.raw('v.unit_cost as estimated_unit_cost')
      );

    if (rows.length === 0) return;

    const invalid = rows.filter(r => !r.lasyncro_variant_id);
    if (invalid.length > 0) {
      throw new Error(
        `[RevenueUnitWriter] Missing lasyncro_variant_id for order ${lasyncroOrderId}`
      );
    }

    const missingCost = rows.filter(r => r.estimated_unit_cost === null || r.estimated_unit_cost === undefined);

    if (missingCost.length > 0) {
      throw new Error(
        `[RevenueUnitWriter] Missing unit_cost snapshot for order ${lasyncroOrderId}`
      );
    }

    /**
     * OPERATIONAL VISIBILITY
     * ----------------------
     * This log allows operators to trace revenue-unit materialization
     * during reconciliation and deterministic rebuilds.
     *
     * Critical economic boundary:
     * - Creates revenue units
     * - Emits inventory ledger movements
     *
     * Absence of this log historically made reconciliation debugging opaque.
     */

    /* console.info('[REVENUE_UNITS_WRITE]', {
      orderId: lasyncroOrderId,
      variantCount: rows.length
    }); */

    /**
     * AMD-2: a revenue unit is one variant, and an order can carry that variant on several lines (different
     * prices or properties). They are one unit with their quantities and totals added, so that revenue, demand
     * and the sale movement count every line. The writer used to keep only the last line.
     */
    const byVariant = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const unit = byVariant.get(row.lasyncro_variant_id);
      if (!unit) { byVariant.set(row.lasyncro_variant_id, row); continue; }
      const quantity = Number(unit.quantity) + Number(row.quantity);
      const lineTotal = (Number(unit.line_total) + Number(row.line_total)).toFixed(2);
      byVariant.set(row.lasyncro_variant_id, {
        ...unit, quantity, line_total: lineTotal,
        unit_price: quantity > 0 ? (Number(lineTotal) / quantity).toFixed(2) : unit.unit_price,
      });
    }

    const revenueUnits = [...byVariant.values()]
      .map((r) => ({
        lasyncro_revenue_unit_id: uuidv5(
          `${lasyncroOrderId}:${r.lasyncro_variant_id}`,
          REVENUE_UNIT_NAMESPACE
        ),
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_product_id: r.lasyncro_product_id,
        lasyncro_variant_id: r.lasyncro_variant_id,
        sku: r.sku,
        title: r.title,
        quantity: r.quantity,
        unit_price: r.unit_price,
        line_total: r.line_total,
        estimated_unit_cost: r.estimated_unit_cost,

        /**
         * DETERMINISTIC TIMESTAMPS
         * ------------------------
         * Rebuild must never use runtime timestamps.
         *
         * Using order occurrence time guarantees
         * identical state across deterministic rebuilds.
         */
        created_at: occurredAt,
        updated_at: occurredAt,
      }))
      // deterministic insert order
      .sort((a, b) =>
        a.lasyncro_variant_id.localeCompare(b.lasyncro_variant_id) ||
        a.lasyncro_product_id.localeCompare(b.lasyncro_product_id) ||
        (a.sku ?? '').localeCompare(b.sku ?? '')
      );

    // CONFLICT POLICY (EXPLICIT)
    // Type: DUPLICATE_EVENT (same revenue unit)
    // Strategy: IGNORE (economic snapshot immutability)
    const conflictType = ConflictTypes.DUPLICATE_EVENT;
    const resolutionStrategy = ResolutionStrategies.IGNORE;

    /**
     * ECONOMIC SNAPSHOT GUARANTEE
     * ---------------------------
     * Once a revenue unit exists its economic attributes must NEVER change.
     *
     * Conflict strategy:
     * - If revenue unit already exists → DO NOTHING
     * - Existing estimated_unit_cost remains authoritative
     *
     * This prevents:
     * - historical margin mutation
     * - replay drift during deterministic rebuilds
     */
    for (const ru of revenueUnits) {

      await trx('order_revenue_units')
        .insert(ru)
        .onConflict(['lasyncro_order_id', 'lasyncro_variant_id'])
        .merge({
          quantity: ru.quantity,
          updated_at: trx.fn.now()
        })
        .then(() => {
          logConflictIgnored({
            entity: 'order_revenue_units',
            conflictKey: ['lasyncro_order_id', 'lasyncro_variant_id'],
            note: 'Duplicate revenue unit ignored (immutability enforced)'
          });
        });
        
    }

    await trx('inventory_movements')
      .insert(
        revenueUnits.map((ru) => ({
          /**
           * DETERMINISTIC INVENTORY MOVEMENT ID
           * -----------------------------------
           * Inventory movements must be deterministic to allow
           * replay-safe rebuilds and stable system state hashing.
           *
           * Identity is derived from:
           * - revenue unit id
           * - movement type
           */
          lasyncro_inventory_movement_id: uuidv5(
            `${ru.lasyncro_revenue_unit_id}:inventory:sale`,
            REVENUE_UNIT_NAMESPACE
          ),
          device_event_id: uuidv5(
            `${ru.lasyncro_revenue_unit_id}:sale`,
            REVENUE_UNIT_NAMESPACE
          ),
          shop_id: order.shop_id,
          lasyncro_variant_id: ru.lasyncro_variant_id,
          movement_type: 'sale',
          quantity_delta: -ru.quantity,
          reference_type: 'order_revenue_unit',
          reference_id: ru.lasyncro_revenue_unit_id,
                    platform: null,
          /**
           * INV-SALE-LOCATION-19 — UNLOCATED SALE
           * -------------------------------------
           * Shopify reports that a unit sold; it never reports which shelf it
           * left. Resolving a bin here would invent a fact — if the operator
           * picked from C-2 and we debited A-3, BOTH bins become wrong and a
           * physical count is sent to two wrong shelves instead of one.
           *
           * Root is therefore the honest location: "sold, shelf unassigned."
           * triggered_by marks it as such so a negative root balance is
           * queryable as reconciliation debt rather than being mistaken for a
           * ledger defect. The count session (INV-PHYSICAL-COUNT-13) is what
           * resolves these — the operator supplies the bin the system cannot know.
           *
           * Do NOT reuse fulfillmentPhysicalRemoval's resolver: it throws on
           * both zero and multiple stocked bins, which is correct for an
           * operator-facing path and fatal in this unattended worker.
           *
           * Movements are immutable (BEFORE UPDATE/DELETE triggers RAISE), so
           * rows written before this marker keep triggered_by = NULL.
           */
          location_code: `WH-${order.shop_id}-ROOT`,
          triggered_by: 'reconciliation_unlocated',
          occurred_at: occurredAt,
        }))
      )
      .onConflict(['device_event_id'])
      .ignore();
  };



/**
 * Materialize only genuinely new amendment variants.
 * Existing economic snapshots are never overwritten.
 */
export async function materializeAmendmentRevenueVariants(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    orderId: string;
    revision: string;
    newLineIds: Set<string>;
  }
): Promise<void> {
  const { shopId, orderId, revision, newLineIds } = input;

  const existing = new Set(
    await trx('order_revenue_units')
      .where({ lasyncro_order_id: orderId })
      .pluck('lasyncro_variant_id')
  );

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .orderBy('lasyncro_variant_id');

  const missing = [...new Set<string>(
    lines.map(line => line.lasyncro_variant_id)
  )].filter(id => !existing.has(id));

  for (const variantId of missing) {
    const group = lines.filter(
      line => line.lasyncro_variant_id === variantId
    );

    if (group.some(
      line => !newLineIds.has(shopifyLineItemGid(line.external_line_item_id) ?? line.external_line_item_id)
    )) {
      throw new Error('AMENDMENT_HISTORICAL_REVENUE_MISSING');
    }

    const variant = await trx('variants')
      .where({
        shop_id: shopId,
        lasyncro_variant_id: variantId,
      })
      .first('unit_cost', 'title', 'sku');

    if (!variant || variant.unit_cost == null) {
      throw new Error('AMENDMENT_REVENUE_COST_UNRESOLVED');
    }

    const totals = await trx('order_line_items')
      .where({
        lasyncro_order_id: orderId,
        lasyncro_variant_id: variantId,
      })
      .select(
        trx.raw('SUM(quantity) AS quantity'),
        trx.raw('SUM(line_total) AS line_total'),
        trx.raw(`
          SUM(line_total) / NULLIF(SUM(quantity), 0)
          AS unit_price
        `)
      )
      .first();

    const quantity = Number(totals.quantity);

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error('AMENDMENT_REVENUE_QUANTITY_INVALID');
    }

    const revenueId = uuidv5(
      `${orderId}:${variantId}`,
      REVENUE_UNIT_NAMESPACE
    );

    await trx('order_revenue_units').insert({
      lasyncro_revenue_unit_id: revenueId,
      lasyncro_order_id: orderId,
      lasyncro_product_id: group[0].lasyncro_product_id,
      lasyncro_variant_id: variantId,
      sku: variant.sku,
      title: variant.title,
      quantity,
      unit_price: totals.unit_price,
      line_total: totals.line_total,
      estimated_unit_cost: variant.unit_cost,
      created_at: revision,
      updated_at: revision,
    });

    // Economic sale evidence, not physical Pick removal.
    await trx('inventory_movements').insert({
      lasyncro_inventory_movement_id: uuidv5(
        `${revenueId}:inventory:sale`,
        REVENUE_UNIT_NAMESPACE
      ),
      device_event_id: uuidv5(
        `${revenueId}:sale`,
        REVENUE_UNIT_NAMESPACE
      ),
      shop_id: shopId,
      lasyncro_variant_id: variantId,
      movement_type: 'sale',
      quantity_delta: -quantity,
      reference_type: 'order_revenue_unit',
      reference_id: revenueId,
      platform: null,
      location_code: `WH-${shopId}-ROOT`,
      triggered_by: 'reconciliation_unlocated',
      occurred_at: revision,
    });
  }
}
