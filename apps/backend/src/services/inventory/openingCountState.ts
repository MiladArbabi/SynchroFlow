import type { Knex } from 'knex';
import { RECONCILE_OPENING_EXPECTATION_V2 } from './bootstrapModel.js';

/**
 * Which of these items has the opening count not reached yet? Until that count
 * is done, an item without a stock record is unknown, not zero. Afterwards no
 * record means none was found. Read-only, one query whatever the answer.
 *
 * The count is done once the counted stock was accepted or sent to Shopify, so a bin added
 * later never makes known stock unknown again. Before that, every active stock
 * bin needs a settled opening task, as in getShopOpeningInventoryProgress.
 */
export async function readUncountedItems(trx: Knex.Transaction, shopId: number, variantIds: string[]): Promise<Set<string>> {
  const { rows } = await trx.raw(`
    WITH task AS (
      SELECT t.warehouse_id, t.scope_location_code, t.status::text AS status
      FROM inventory_recount_tasks t
      WHERE t.shop_id = :shopId AND t.purpose = 'opening_inventory'
        AND NOT EXISTS (SELECT 1 FROM inventory_recount_tasks later
          WHERE later.shop_id = t.shop_id AND later.supplements_task_id = t.recount_task_id)
    )
    SELECT item.variant_id::text AS variant_id
    FROM shop_wms_settings s
    CROSS JOIN unnest(CAST(:variantIds AS uuid[])) AS item(variant_id)
    WHERE s.shop_id = :shopId AND s.bootstrap_model = :model
      AND s.opening_inventory_shopify_synced_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM inventory_truth it
        WHERE it.shop_id = s.shop_id AND it.lasyncro_variant_id = item.variant_id)
      AND NOT EXISTS (SELECT 1 FROM opening_inventory_cutovers c
        WHERE c.shop_id = s.shop_id AND (c.physical_truth_accepted_at IS NOT NULL OR c.completed_at IS NOT NULL))
      AND (
        NOT EXISTS (SELECT 1 FROM task)
        OR EXISTS (SELECT 1 FROM task WHERE status <> 'committed')
        OR EXISTS (SELECT 1 FROM warehouse_locations wl
          WHERE wl.shop_id = s.shop_id AND wl.type = 'bin' AND wl.active AND wl.zone_type IN ('pick', 'storage')
            AND wl.warehouse_id IN (SELECT warehouse_id FROM task)
            AND NOT EXISTS (SELECT 1 FROM task
              WHERE task.warehouse_id = wl.warehouse_id AND task.scope_location_code = wl.location_code))
      )`, { shopId, variantIds, model: RECONCILE_OPENING_EXPECTATION_V2 });
  return new Set(rows.map((row: { variant_id: string }) => row.variant_id));
}
