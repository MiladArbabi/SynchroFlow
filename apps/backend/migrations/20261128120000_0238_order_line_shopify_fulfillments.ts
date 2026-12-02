import type { Knex } from 'knex';

/**
 * 0238 — SF-PACK-B2-1-FULFILLMENT-INTEGRITY (contract 031 C2): per-line Shopify fulfillment ledger.
 *
 * One row per (shop, Shopify fulfillment, Shopify line item). It records how many units of one order line a
 * single Shopify Fulfillment covers and that fulfillment's CURRENT status, so the projector can derive the
 * authoritative per-line fulfilled quantity (C3) without rescanning domain_events.
 *
 * Ordering (C2): an upsert only replaces a row when the incoming observation is strictly newer by
 * (source_event_time, source_domain_event_id). Duplicate, repeated and out-of-order deliveries are therefore
 * idempotent. That rule lives in the projector's ON CONFLICT ... WHERE clause.
 *
 * Unmapped lines (C1): a Shopify line id that does not resolve to an order line of this order is still recorded,
 * with lasyncro_line_item_id NULL. Such rows never count toward any line (no "all lines" fallback) and are the
 * durable evidence of the anomaly.
 *
 * Invariants (database-enforced):
 *   - Deterministic uniqueness on (shop_id, shopify_fulfillment_id, external_line_item_id).
 *   - Identity columns are immutable; rows are never deleted (history of what Shopify asserted).
 *   - Only the projection engine writes (synchroflow.projection = 'true', 0076 pattern).
 * Tenant isolation: ENABLE + FORCE RLS on app.current_tenant (0234-0236 pattern); sf_app may insert and update
 * observation columns only.
 *
 * Additive only. No backfill: the table starts empty. Historical events are NOT replayed by this migration
 * (see the 033 historical-initialization strategy).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE order_line_shopify_fulfillments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
      shopify_fulfillment_id varchar(128) NOT NULL,
      external_line_item_id varchar(255) NOT NULL,
      lasyncro_line_item_id uuid NULL REFERENCES order_line_items(lasyncro_line_item_id) ON DELETE CASCADE,
      quantity integer NOT NULL CHECK (quantity >= 0),
      fulfillment_status varchar(16) NOT NULL
        CHECK (fulfillment_status IN ('pending', 'open', 'success', 'cancelled', 'error', 'failure')),
      source_event_time timestamptz NOT NULL,
      source_domain_event_id bigint NOT NULL REFERENCES domain_events(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT order_line_shopify_fulfillments_identity_uq
        UNIQUE (shop_id, shopify_fulfillment_id, external_line_item_id)
    );

    CREATE INDEX order_line_shopify_fulfillments_order_idx
      ON order_line_shopify_fulfillments (shop_id, lasyncro_order_id);
    CREATE INDEX order_line_shopify_fulfillments_line_idx
      ON order_line_shopify_fulfillments (shop_id, lasyncro_line_item_id)
      WHERE lasyncro_line_item_id IS NOT NULL;

    ALTER TABLE order_line_shopify_fulfillments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE order_line_shopify_fulfillments FORCE ROW LEVEL SECURITY;
    CREATE POLICY order_line_shopify_fulfillments_tenant_isolation_policy
      ON order_line_shopify_fulfillments
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    CREATE OR REPLACE FUNCTION guard_order_line_shopify_fulfillments()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'order_line_shopify_fulfillments rows cannot be deleted';
      END IF;
      IF current_setting('synchroflow.projection', true) IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION '[PROJECTION_WRITE_VIOLATION] table=order_line_shopify_fulfillments must be written only by projection.engine';
      END IF;
      IF TG_OP = 'UPDATE' AND (
           NEW.id IS DISTINCT FROM OLD.id
        OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
        OR NEW.shopify_fulfillment_id IS DISTINCT FROM OLD.shopify_fulfillment_id
        OR NEW.external_line_item_id IS DISTINCT FROM OLD.external_line_item_id
        OR NEW.lasyncro_line_item_id IS DISTINCT FROM OLD.lasyncro_line_item_id
        OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
        RAISE EXCEPTION 'order_line_shopify_fulfillments: identity is immutable';
      END IF;
      IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := now();
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER order_line_shopify_fulfillments_guard_write
      BEFORE INSERT OR UPDATE ON order_line_shopify_fulfillments
      FOR EACH ROW EXECUTE FUNCTION guard_order_line_shopify_fulfillments();
    CREATE TRIGGER order_line_shopify_fulfillments_guard_delete
      BEFORE DELETE ON order_line_shopify_fulfillments
      FOR EACH ROW EXECUTE FUNCTION guard_order_line_shopify_fulfillments();

    -- 0105's default privileges grant SELECT/INSERT/UPDATE/DELETE on every new table;
    -- narrow them to insert + the observation columns only.
    REVOKE ALL ON order_line_shopify_fulfillments FROM sf_app;
    GRANT SELECT, INSERT ON order_line_shopify_fulfillments TO sf_app;
    GRANT UPDATE (
      quantity, fulfillment_status, source_event_time, source_domain_event_id, updated_at
    ) ON order_line_shopify_fulfillments TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Owner-approved guard (independent review MIG-0238): never drop a nonempty ledger — it is the only record of what
  // Shopify asserted per line. FORCE RLS would scope the emptiness check to one tenant (or fail without
  // app.current_tenant) for a non-superuser owner; lift it inside the migration transaction so the guard sees every
  // tenant's rows. A refusal raises, so the transaction (including NO FORCE) rolls back and nothing changes.
  await knex.raw(`
    ALTER TABLE order_line_shopify_fulfillments NO FORCE ROW LEVEL SECURITY;

    DO $body$
    BEGIN
      IF EXISTS (SELECT 1 FROM order_line_shopify_fulfillments) THEN
        RAISE EXCEPTION '0238 rollback blocked: per-line Shopify fulfillment ledger rows exist';
      END IF;
    END;
    $body$;

    DROP TABLE order_line_shopify_fulfillments;
    DROP FUNCTION guard_order_line_shopify_fulfillments();
  `);
}
