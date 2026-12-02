import type { Knex } from 'knex';

/**
 * 0237 — SF-PACK-B2-1-SAFE-CUTOVER (O2, controlled maintenance cutover): legacy label-purchase quarantine.
 *
 * Before 0236 a label purchase left no durable record when the carrier charged but the database write failed.
 * Every order that existed before the label-safe release therefore has an UNKNOWN purchase history and must
 * never be offered a new purchase. Confirmed existing labels stay reusable (the gate returns them first).
 *
 * This migration runs ONCE during the maintenance window (runbook: all old API/worker machines destroyed first).
 * It captures a DURABLE identity for every pre-cutover order — not a timestamp:
 *   - lasyncro_order_id of every row in `orders`;
 *   - (shop_id, platform, external_order_id) from `external_order_identity_map`;
 *   - (shop_id, 'shopify', external_order_id) from every order event in the IMMUTABLE `domain_events` log
 *     (append-only, trigger-protected since 0018) — this also covers orders whose rows were deleted;
 *   - each external identity also keyed by the installation's permanent myshopify `shop_domain`.
 * No foreign keys: identities survive order deletion, re-import, Shopify replay (same external id) and a
 * re-created shop row for the same domain.
 *
 * Capture is refused (migration fails, app stays down = fail closed) unless:
 *   - the migrating role bypasses RLS (FORCE RLS would otherwise silently capture nothing);
 *   - NO runtime (sf_app) session is connected to this database (no old process can still act).
 *
 * Runtime contract (carrierLabel.service evaluateLabelEligibility): a NEW purchase needs the cutover row to exist,
 * the order to have an external identity first seen at/after the cutover, and no quarantine match on any key.
 * sf_app can only SELECT both tables; rows can never be updated or deleted by the application.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
        RAISE EXCEPTION '0237: the migrating role must bypass RLS to capture every tenant''s orders';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_stat_activity
                 WHERE datname = current_database() AND usename = 'sf_app' AND pid <> pg_backend_pid()) THEN
        RAISE EXCEPTION '0237: runtime (sf_app) sessions are connected — stop every API/worker machine before the label-safety cutover';
      END IF;
    END $$;

    CREATE TABLE carrier_label_safety_cutover (
      id smallint PRIMARY KEY CHECK (id = 1),
      captured_at timestamptz NOT NULL DEFAULT now(),
      captured_by text NOT NULL DEFAULT current_user,
      orders_captured integer NOT NULL,
      identities_captured integer NOT NULL
    );

    CREATE TABLE carrier_label_legacy_orders (
      id bigserial PRIMARY KEY,
      shop_id integer NOT NULL,
      shop_domain text NULL,
      platform varchar(32) NULL,
      external_order_id text NULL,
      lasyncro_order_id uuid NULL,
      source varchar(24) NOT NULL CHECK (source IN ('orders', 'identity_map', 'domain_events')),
      captured_at timestamptz NOT NULL DEFAULT now(),
      CHECK (lasyncro_order_id IS NOT NULL OR (platform IS NOT NULL AND external_order_id IS NOT NULL))
    );

    INSERT INTO carrier_label_legacy_orders (shop_id, shop_domain, platform, external_order_id, lasyncro_order_id, source)
    SELECT o.shop_id, inst.shop_domain, eim.platform, eim.external_order_id, o.lasyncro_order_id, 'orders'
    FROM orders o
    LEFT JOIN external_order_identity_map eim ON eim.lasyncro_order_id = o.lasyncro_order_id
    LEFT JOIN shopify_app_installations inst ON inst.shop_id = o.shop_id;

    INSERT INTO carrier_label_legacy_orders (shop_id, shop_domain, platform, external_order_id, source)
    SELECT DISTINCT ev.shop_id, inst.shop_domain, 'shopify', ev.external_order_id, 'domain_events'
    FROM (
      SELECT shop_id,
             substring(coalesce(event_payload->>'id', event_payload->>'order_id') FROM '([0-9]+)$') AS external_order_id
      FROM domain_events
      WHERE event_type LIKE 'orders/%'
    ) ev
    LEFT JOIN shopify_app_installations inst ON inst.shop_id = ev.shop_id
    WHERE ev.external_order_id IS NOT NULL;

    CREATE INDEX carrier_label_legacy_orders_order_idx ON carrier_label_legacy_orders (shop_id, lasyncro_order_id);
    CREATE INDEX carrier_label_legacy_orders_ext_idx ON carrier_label_legacy_orders (shop_id, platform, external_order_id);
    CREATE INDEX carrier_label_legacy_orders_domain_idx ON carrier_label_legacy_orders (shop_domain, platform, external_order_id);

    INSERT INTO carrier_label_safety_cutover (id, orders_captured, identities_captured)
    SELECT 1, (SELECT count(*) FROM orders), (SELECT count(*) FROM carrier_label_legacy_orders);

    -- Append-only: nothing (not even the table owner without disabling triggers) may rewrite the quarantine.
    CREATE OR REPLACE FUNCTION guard_carrier_label_legacy_quarantine()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION '% is immutable (label-safety quarantine)', TG_TABLE_NAME;
    END $$;
    CREATE TRIGGER carrier_label_legacy_orders_immutable
      BEFORE INSERT OR UPDATE OR DELETE ON carrier_label_legacy_orders
      FOR EACH STATEMENT EXECUTE FUNCTION guard_carrier_label_legacy_quarantine();
    CREATE TRIGGER carrier_label_legacy_orders_no_truncate
      BEFORE TRUNCATE ON carrier_label_legacy_orders
      FOR EACH STATEMENT EXECUTE FUNCTION guard_carrier_label_legacy_quarantine();
    CREATE TRIGGER carrier_label_safety_cutover_immutable
      BEFORE INSERT OR UPDATE OR DELETE ON carrier_label_safety_cutover
      FOR EACH STATEMENT EXECUTE FUNCTION guard_carrier_label_legacy_quarantine();
    CREATE TRIGGER carrier_label_safety_cutover_no_truncate
      BEFORE TRUNCATE ON carrier_label_safety_cutover
      FOR EACH STATEMENT EXECUTE FUNCTION guard_carrier_label_legacy_quarantine();

    -- Tenant isolation: a shop sees its own rows, and rows captured for its permanent Shopify domain
    -- (a re-created shop row for the same store stays quarantined).
    ALTER TABLE carrier_label_legacy_orders ENABLE ROW LEVEL SECURITY;
    ALTER TABLE carrier_label_legacy_orders FORCE ROW LEVEL SECURITY;
    CREATE POLICY carrier_label_legacy_orders_tenant_read ON carrier_label_legacy_orders FOR SELECT
      USING (
        shop_id = current_setting('app.current_tenant')::int
        OR shop_domain IN (SELECT i.shop_domain FROM shopify_app_installations i
                           WHERE i.shop_id = current_setting('app.current_tenant')::int)
      );
    -- The cutover row is global, non-tenant metadata (a timestamp and counts).
    ALTER TABLE carrier_label_safety_cutover ENABLE ROW LEVEL SECURITY;
    ALTER TABLE carrier_label_safety_cutover FORCE ROW LEVEL SECURITY;
    CREATE POLICY carrier_label_safety_cutover_read ON carrier_label_safety_cutover FOR SELECT USING (true);

    REVOKE ALL ON carrier_label_legacy_orders FROM sf_app;
    REVOKE ALL ON carrier_label_safety_cutover FROM sf_app;
    REVOKE ALL ON SEQUENCE carrier_label_legacy_orders_id_seq FROM sf_app;
    GRANT SELECT ON carrier_label_legacy_orders TO sf_app;
    GRANT SELECT ON carrier_label_safety_cutover TO sf_app;
  `);
}

/**
 * Deliberately irreversible. Dropping the quarantine would make every pre-cutover order look purchasable.
 * Rolling back means restoring a database backup taken BEFORE the cutover together with the matching release —
 * never running pre-safety code against a post-cutover database (runbook §6).
 */
export async function down(): Promise<void> {
  throw new Error('0237 is irreversible: the label-safety quarantine must never be dropped (see runbook)');
}
