import type { Knex } from 'knex';

/**
 * 0240 — SF-PACK-B2-1 shipment integrity hardening (F3): durable Shopify fulfillment writeback attempts.
 *
 * Before 0240 the only durable writeback identity was order_warehouse_status.shopify_fulfillment_id — one slot
 * per order, written only after a successful response. It could not recognise a second LaSyncro-originated
 * Shopify fulfillment as an echo, and it recorded nothing when the outcome of a fulfillmentCreate call was
 * unknown (timeout, crash after send), so a later attempt could blindly re-send it.
 *
 * One row per attempt, written in its own committed transaction BEFORE the external call:
 *   pending   → succeeded (with the Shopify fulfillment id) | failed (definitive Shopify rejection)
 *             | uncertain (no definitive answer: the fulfillment may or may not exist in Shopify)
 * succeeded / failed / uncertain are terminal for this table. An unresolved attempt (pending or uncertain)
 * blocks every further automatic attempt for the order (partial unique index): uncertain outcomes are never
 * retried blindly; they are surfaced to an operator.
 *
 * Invariants (database-enforced): tenant isolation (ENABLE + FORCE RLS), no DELETE, immutable identity and
 * request, legal state transitions only, set-once Shopify fulfillment id, one id per shop.
 * Additive only; starts empty; no backfill. order_warehouse_status.shopify_fulfillment_id is kept as is.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE shopify_fulfillment_writebacks (
      attempt_id uuid PRIMARY KEY,
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE RESTRICT,
      state varchar(16) NOT NULL
        CHECK (state IN ('pending', 'succeeded', 'failed', 'uncertain')),
      request jsonb NOT NULL,
      shopify_fulfillment_id varchar(128) NULL,
      outcome_detail text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      resolved_at timestamptz NULL,
      CONSTRAINT shopify_fulfillment_writebacks_succeeded_has_id
        CHECK (state <> 'succeeded' OR shopify_fulfillment_id IS NOT NULL)
    );

    CREATE UNIQUE INDEX shopify_fulfillment_writebacks_fulfillment_uq
      ON shopify_fulfillment_writebacks (shop_id, shopify_fulfillment_id)
      WHERE shopify_fulfillment_id IS NOT NULL;

    CREATE UNIQUE INDEX shopify_fulfillment_writebacks_one_unresolved_uq
      ON shopify_fulfillment_writebacks (shop_id, lasyncro_order_id)
      WHERE state IN ('pending', 'uncertain');

    CREATE INDEX shopify_fulfillment_writebacks_order_idx
      ON shopify_fulfillment_writebacks (shop_id, lasyncro_order_id);

    ALTER TABLE shopify_fulfillment_writebacks ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_fulfillment_writebacks FORCE ROW LEVEL SECURITY;
    CREATE POLICY shopify_fulfillment_writebacks_tenant_isolation_policy
      ON shopify_fulfillment_writebacks
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    CREATE FUNCTION guard_shopify_fulfillment_writebacks()
    RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks rows cannot be deleted';
      END IF;

      IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'pending' OR NEW.shopify_fulfillment_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
          RAISE EXCEPTION 'shopify_fulfillment_writebacks: attempts start pending and unresolved';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.request IS DISTINCT FROM OLD.request
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: identity is immutable';
      END IF;

      IF OLD.state <> 'pending' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: % attempt is terminal', OLD.state;
      END IF;

      IF NEW.state NOT IN ('succeeded', 'failed', 'uncertain') THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: illegal transition pending -> %', NEW.state;
      END IF;

      IF NEW.state <> 'succeeded' AND NEW.shopify_fulfillment_id IS NOT NULL THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: only a succeeded attempt carries a fulfillment id';
      END IF;

      NEW.resolved_at := COALESCE(NEW.resolved_at, now());
      RETURN NEW;
    END;
    $body$;

    CREATE TRIGGER shopify_fulfillment_writebacks_guard
      BEFORE INSERT OR UPDATE OR DELETE ON shopify_fulfillment_writebacks
      FOR EACH ROW EXECUTE FUNCTION guard_shopify_fulfillment_writebacks();

    REVOKE ALL ON shopify_fulfillment_writebacks FROM sf_app;
    GRANT SELECT, INSERT ON shopify_fulfillment_writebacks TO sf_app;
    GRANT UPDATE (state, shopify_fulfillment_id, outcome_detail, resolved_at)
      ON shopify_fulfillment_writebacks TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Same rationale as 0239: lift FORCE RLS so the emptiness guard sees every tenant's rows.
  await knex.raw(`
    ALTER TABLE shopify_fulfillment_writebacks NO FORCE ROW LEVEL SECURITY;

    DO $body$
    BEGIN
      IF EXISTS (SELECT 1 FROM shopify_fulfillment_writebacks) THEN
        RAISE EXCEPTION '0240 rollback blocked: writeback attempts exist';
      END IF;
    END;
    $body$;

    DROP TABLE shopify_fulfillment_writebacks;
    DROP FUNCTION guard_shopify_fulfillment_writebacks();
  `);
}
