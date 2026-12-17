import type { Knex } from 'knex';

/**
 * GH-1372 — opening-inventory recovery before the initial Shopify sync.
 *
 * inventory_recount_tasks.supplements_task_id
 *   A supplemental opening task links to the settled opening task it extends
 *   (C1). The original task, its lines, movements and LSUs stay immutable;
 *   lineage is a chain (each task is supplemented at most once). A task for a
 *   bin mapped after the cohort froze has no predecessor (C2, NULL link).
 *
 * Opening bin uniqueness (replaces inventory_recount_tasks_opening_bin_unique):
 *   - one ORIGINAL opening task per bin (supplements_task_id IS NULL);
 *   - at most one OPEN (not yet committed) opening task per bin, so a retried
 *     or concurrent supplement request can only ever resolve to one task.
 *
 * shop_wms_settings.opening_inventory_scope_revised_at
 *   Set whenever the opening scope is extended or supplemented. A frozen
 *   opening cutover generation created before it, with no execution, is
 *   superseded and must be regenerated from a fresh comparison (C4). The
 *   generation row itself is never modified.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE inventory_recount_tasks
      ADD COLUMN supplements_task_id uuid NULL;

    ALTER TABLE inventory_recount_tasks
      ADD CONSTRAINT inventory_recount_tasks_supplements_fk
      FOREIGN KEY (shop_id, supplements_task_id)
      REFERENCES inventory_recount_tasks (shop_id, recount_task_id)
      ON DELETE RESTRICT;

    ALTER TABLE inventory_recount_tasks
      ADD CONSTRAINT inventory_recount_tasks_supplements_opening_check
      CHECK (supplements_task_id IS NULL OR purpose = 'opening_inventory');

    CREATE UNIQUE INDEX inventory_recount_tasks_supplements_once
      ON inventory_recount_tasks (shop_id, supplements_task_id)
      WHERE supplements_task_id IS NOT NULL;

    DROP INDEX IF EXISTS inventory_recount_tasks_opening_bin_unique;

    CREATE UNIQUE INDEX inventory_recount_tasks_opening_bin_original_unique
      ON inventory_recount_tasks (shop_id, warehouse_id, scope_location_code)
      WHERE purpose = 'opening_inventory' AND supplements_task_id IS NULL;

    CREATE UNIQUE INDEX inventory_recount_tasks_opening_bin_open_unique
      ON inventory_recount_tasks (shop_id, warehouse_id, scope_location_code)
      WHERE purpose = 'opening_inventory' AND status <> 'committed';

    ALTER TABLE shop_wms_settings
      ADD COLUMN opening_inventory_scope_revised_at timestamptz NULL;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // inventory_recount_tasks FORCEs row-level security, which binds the owning
  // migration role too. Without this, the guard below runs with no
  // `app.current_tenant`, sees no rows for any tenant and discards supplement
  // lineage. FORCE is lifted only inside this migration transaction; a refusal
  // rolls it back untouched.
  await knex.raw('ALTER TABLE inventory_recount_tasks NO FORCE ROW LEVEL SECURITY');
  const used = await knex.raw(`
    SELECT EXISTS (
      SELECT 1 FROM inventory_recount_tasks WHERE supplements_task_id IS NOT NULL
    ) OR EXISTS (
      SELECT 1 FROM inventory_recount_tasks
       WHERE purpose = 'opening_inventory'
       GROUP BY shop_id, warehouse_id, scope_location_code
      HAVING count(*) > 1
    ) AS used
  `);
  if (used.rows[0]?.used) {
    throw new Error(
      '[MIGRATION_0272_DOWN_BLOCKED] Opening inventory supplements exist; rollback would discard lineage'
    );
  }
  await knex.raw(`
    ALTER TABLE inventory_recount_tasks FORCE ROW LEVEL SECURITY;
    ALTER TABLE shop_wms_settings DROP COLUMN IF EXISTS opening_inventory_scope_revised_at;
    DROP INDEX IF EXISTS inventory_recount_tasks_opening_bin_open_unique;
    DROP INDEX IF EXISTS inventory_recount_tasks_opening_bin_original_unique;
    CREATE UNIQUE INDEX inventory_recount_tasks_opening_bin_unique
      ON inventory_recount_tasks (shop_id, warehouse_id, scope_location_code)
      WHERE purpose = 'opening_inventory';
    DROP INDEX IF EXISTS inventory_recount_tasks_supplements_once;
    ALTER TABLE inventory_recount_tasks DROP CONSTRAINT IF EXISTS inventory_recount_tasks_supplements_opening_check;
    ALTER TABLE inventory_recount_tasks DROP CONSTRAINT IF EXISTS inventory_recount_tasks_supplements_fk;
    ALTER TABLE inventory_recount_tasks DROP COLUMN IF EXISTS supplements_task_id;
  `);
}
