import type { Knex } from 'knex';

/**
 * 0239 — SF-PACK-B2-1-FULFILLMENT-INTEGRITY-033
 *
 * Cumulative fulfillment removal linkage and evidence-bound status regression.
 *
 * Preserves inventory_movements append-only behavior, device-event uniqueness,
 * reference uniqueness, tenant isolation, and historical migrations.
 *
 * No historical backfill or production-data mutation.
 */

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE fulfillment_removal_increments (
      increment_id uuid PRIMARY KEY,
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      lasyncro_order_id uuid NOT NULL
        REFERENCES orders(lasyncro_order_id) ON DELETE RESTRICT,
      lasyncro_line_item_id uuid NOT NULL
        REFERENCES order_line_items(lasyncro_line_item_id) ON DELETE RESTRICT,
      lasyncro_inventory_movement_id uuid NOT NULL UNIQUE
        REFERENCES inventory_movements(lasyncro_inventory_movement_id)
        ON DELETE RESTRICT,
      cumulative_removed_quantity integer NOT NULL
        CHECK (cumulative_removed_quantity > 0),
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX fulfillment_removal_increments_line_idx
      ON fulfillment_removal_increments
      (shop_id, lasyncro_line_item_id);

    ALTER TABLE fulfillment_removal_increments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE fulfillment_removal_increments FORCE ROW LEVEL SECURITY;

    CREATE POLICY fulfillment_removal_increments_tenant
      ON fulfillment_removal_increments
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    CREATE FUNCTION guard_fulfillment_removal_increment()
    RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION
          'fulfillment_removal_increments is append-only';
      END IF;

      IF current_setting('synchroflow.projection', true)
         IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION
          '[PROJECTION_WRITE_VIOLATION] fulfillment_removal_increments';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM inventory_movements m
        JOIN order_line_items l
          ON l.lasyncro_line_item_id = NEW.lasyncro_line_item_id
        JOIN orders o
          ON o.lasyncro_order_id = l.lasyncro_order_id
        WHERE m.lasyncro_inventory_movement_id =
                NEW.lasyncro_inventory_movement_id
          AND m.shop_id = NEW.shop_id
          AND o.shop_id = NEW.shop_id
          AND o.lasyncro_order_id = NEW.lasyncro_order_id
          AND m.lasyncro_variant_id = l.lasyncro_variant_id
          AND m.movement_type = 'fulfillment_removal'
          AND m.reference_type = 'fulfillment_removal_increment'
          AND m.reference_id = NEW.increment_id
          AND m.quantity_delta < 0
          AND NEW.cumulative_removed_quantity >= -m.quantity_delta
      ) THEN
        RAISE EXCEPTION
          'FULFILLMENT_REMOVAL_INCREMENT_LINK_INVALID';
      END IF;

      RETURN NEW;
    END;
    $body$;

    CREATE TRIGGER fulfillment_removal_increment_guard
      BEFORE INSERT OR UPDATE OR DELETE
      ON fulfillment_removal_increments
      FOR EACH ROW
      EXECUTE FUNCTION guard_fulfillment_removal_increment();

    REVOKE ALL ON fulfillment_removal_increments FROM sf_app;
    GRANT SELECT, INSERT ON fulfillment_removal_increments TO sf_app;
  `);

  /**
   * Replace the existing trigger function without replacing its trigger.
   *
   * The only downgrade exception requires:
   * - fulfilled -> partially_fulfilled
   * - projection-writer context
   * - fulfilled_at cleared
   * - per-line Shopify ledger evidence of actual partial fulfillment
   * - all other fulfillment-status columns unchanged
   *
   * An arbitrary session flag alone cannot authorize regression.
   *
   * Warehouse shipment does NOT block this exception (owner decision W1, SF-PACK-B2-1 commercial/physical
   * integrity): commercial fulfillment is Shopify's, physical shipment is the warehouse's. A ledger-backed
   * Shopify cancellation regresses the commercial status even after order_warehouse_status = 'shipped'; the
   * warehouse status itself remains protected by its own 0088 monotonic trigger.
   */
  await knex.raw(`
    CREATE OR REPLACE FUNCTION enforce_fulfillment_status_monotonic()
    RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE
      old_rank integer;
      new_rank integer;
      any_fulfilled boolean;
      remaining_unfulfilled boolean;
    BEGIN
      old_rank := CASE OLD.status
        WHEN 'pending' THEN 0
        WHEN 'processing' THEN 1
        WHEN 'partially_fulfilled' THEN 2
        WHEN 'fulfilled' THEN 3
        WHEN 'cancelled' THEN 4
        WHEN 'failed' THEN 5
        ELSE 0
      END;

      new_rank := CASE NEW.status
        WHEN 'pending' THEN 0
        WHEN 'processing' THEN 1
        WHEN 'partially_fulfilled' THEN 2
        WHEN 'fulfilled' THEN 3
        WHEN 'cancelled' THEN 4
        WHEN 'failed' THEN 5
        ELSE 0
      END;

      IF OLD.status = 'cancelled'
         AND NEW.status <> 'cancelled' THEN
        RAISE EXCEPTION
          'Cancelled fulfillment cannot transition';
      END IF;

      IF new_rank < old_rank THEN
        IF OLD.status = 'fulfilled'
           AND NEW.status = 'partially_fulfilled'
           AND NEW.fulfilled_at IS NULL
           AND current_setting('synchroflow.projection', true) = 'true'
           AND (
             to_jsonb(NEW) -
               ARRAY['status', 'status_updated_at', 'fulfilled_at']
           ) = (
             to_jsonb(OLD) -
               ARRAY['status', 'status_updated_at', 'fulfilled_at']
           )
           AND EXISTS (
             SELECT 1 FROM orders o
             WHERE o.lasyncro_order_id = NEW.lasyncro_order_id
               AND o.shop_id =
                 current_setting('app.current_tenant')::integer
           )
        THEN
          SELECT
            COALESCE(bool_or(x.fulfilled_quantity > 0), false),
            COALESCE(
              bool_or(x.fulfilled_quantity < x.ordered_quantity),
              false
            )
          INTO any_fulfilled, remaining_unfulfilled
          FROM (
            SELECT
              l.quantity AS ordered_quantity,
              COALESCE(
                SUM(f.quantity) FILTER (
                  WHERE f.fulfillment_status = 'success'
                ), 0
              ) AS fulfilled_quantity
            FROM order_line_items l
            LEFT JOIN order_line_shopify_fulfillments f
              ON f.lasyncro_line_item_id = l.lasyncro_line_item_id
             AND f.lasyncro_order_id = l.lasyncro_order_id
             AND f.shop_id =
               current_setting('app.current_tenant')::integer
            WHERE l.lasyncro_order_id = NEW.lasyncro_order_id
              AND l.quantity > 0
            GROUP BY l.lasyncro_line_item_id, l.quantity
          ) x;

          IF any_fulfilled AND remaining_unfulfilled THEN
            RETURN NEW;
          END IF;
        END IF;

        -- Preserve the historical monotonic replay behavior.
        RETURN OLD;
      END IF;

      RETURN NEW;
    END;
    $body$;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // FORCE RLS would scope the emptiness check to one tenant (or fail without app.current_tenant) for a
  // non-superuser owner; lift it inside the migration transaction so the guard sees every tenant's rows.
  await knex.raw(`
    ALTER TABLE fulfillment_removal_increments NO FORCE ROW LEVEL SECURITY;

    DO $body$
    BEGIN
      IF EXISTS (SELECT 1 FROM fulfillment_removal_increments) THEN
        RAISE EXCEPTION
          '0239 rollback blocked: incremental removals exist';
      END IF;
    END;
    $body$;

    DROP TABLE fulfillment_removal_increments;
    DROP FUNCTION guard_fulfillment_removal_increment();

    CREATE OR REPLACE FUNCTION enforce_fulfillment_status_monotonic()
    RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE
      old_rank integer;
      new_rank integer;
    BEGIN
      old_rank := CASE OLD.status
        WHEN 'pending' THEN 0
        WHEN 'processing' THEN 1
        WHEN 'partially_fulfilled' THEN 2
        WHEN 'fulfilled' THEN 3
        WHEN 'cancelled' THEN 4
        WHEN 'failed' THEN 5
        ELSE 0
      END;

      new_rank := CASE NEW.status
        WHEN 'pending' THEN 0
        WHEN 'processing' THEN 1
        WHEN 'partially_fulfilled' THEN 2
        WHEN 'fulfilled' THEN 3
        WHEN 'cancelled' THEN 4
        WHEN 'failed' THEN 5
        ELSE 0
      END;

      IF OLD.status = 'cancelled'
         AND NEW.status <> 'cancelled' THEN
        RAISE EXCEPTION
          'Cancelled fulfillment cannot transition';
      END IF;

      IF new_rank < old_rank THEN
        RETURN OLD;
      END IF;

      RETURN NEW;
    END;
    $body$;
  `);
}
