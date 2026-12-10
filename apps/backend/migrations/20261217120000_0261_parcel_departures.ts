import type { Knex } from 'knex';

/**
 * MIGRATION 0261 — parcel departure evidence (SF-SHIP-S5-DISPATCH-RECONCILIATION-001)
 * ----------------------------------------------------------------------------------
 * Additive. One append-only row per physically departed package: when, from which evidence (carrier movement on
 * the package's own label, or an authorized operator handover) and by whom. UNIQUE per package makes every
 * confirmation idempotent; sf_app may only INSERT/SELECT (never rewrite or delete evidence).
 * Order dispatch status is derived from these rows against the order's closed packages.
 * Historical shipped orders get no rows (no fabricated parcel evidence).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE pack_parcel_departures (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      parcel_id uuid NOT NULL,
      lasyncro_order_id uuid NOT NULL,
      pick_batch_id uuid NOT NULL,
      source varchar(16) NOT NULL CHECK (source IN ('carrier', 'operator')),
      shipment_tracking_id uuid NULL REFERENCES order_shipment_tracking(id) ON DELETE RESTRICT,
      carrier_event_type varchar(32) NULL,
      departed_at timestamptz NOT NULL,
      recorded_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT pack_parcel_departures_parcel_fk FOREIGN KEY (shop_id, parcel_id, lasyncro_order_id, pick_batch_id)
        REFERENCES pack_parcels(shop_id, id, lasyncro_order_id, pick_batch_id) ON DELETE RESTRICT,
      CONSTRAINT pack_parcel_departures_once_uq UNIQUE (shop_id, parcel_id),
      CONSTRAINT pack_parcel_departures_evidence_ck CHECK (
        (source = 'carrier' AND shipment_tracking_id IS NOT NULL AND carrier_event_type IS NOT NULL)
        OR (source = 'operator' AND recorded_by IS NOT NULL)
      )
    );
    CREATE INDEX pack_parcel_departures_order_idx ON pack_parcel_departures (shop_id, lasyncro_order_id);

    ALTER TABLE pack_parcel_departures ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_parcel_departures FORCE ROW LEVEL SECURITY;
    CREATE POLICY pack_parcel_departures_tenant_isolation_policy ON pack_parcel_departures
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    REVOKE ALL ON pack_parcel_departures FROM sf_app;
    GRANT SELECT, INSERT ON pack_parcel_departures TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE pack_parcel_departures;`);
}
