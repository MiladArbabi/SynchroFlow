import type { Knex } from 'knex';

/**
 * MIGRATION 0255 — Label intelligence (SF-SHIP-S3-LABEL-INTELLIGENCE-001, owner rulings D1–D4)
 * ------------------------------------------------------------------------------------------
 * Additive only. No existing row is rewritten and nothing is backfilled.
 *
 *   variants (+columns)           Shopify-owned product measurements (S3-3). NULL = unknown, never 0.
 *                                 measurement_source_updated_at = InventoryItem.updatedAt of the value
 *                                 written (stale-update fence). packed_*_mm is reserved for Shopify
 *                                 2027-01 InventoryItemMeasurement.packedDimensions and is not populated
 *                                 while the backend runs an older Admin API version.
 *   order_delivery_commitments    the customer-selected delivery commitment of one order (S3-1), from
 *                                 Shopify shipping lines and fulfillment-order delivery methods. One row
 *                                 per order; replaced only by a source at least as new (source_updated_at).
 *                                 Absent row = unknown (never fabricated).
 *   shop_shipping_rules           merchant label rules (S3-2): service mappings, explicit authorization
 *                                 of provider-side rules, optimization preference.
 *   pack_parcel_measurements      append-only actual parcel measurements (S3-3). A closed parcel is
 *                                 immutable (0254), so measurements live here; the latest row wins.
 *   carrier_label_purchase_attempts (+label_scope, measurement_snapshot, selection_snapshot)
 *                                 S3-5: an attempt is either order-scoped (legacy contract) or
 *                                 parcel-scoped. The measurement and selection the purchase used are
 *                                 frozen on the attempt (immutable once set).
 *   carrier_label_attempt_parcels which parcels one purchase attempt covers. A provider-required grouped
 *                                 booking covers several parcels with ONE attempt; current adapters cover
 *                                 one. At most one ACTIVE claim per parcel (DB-enforced); a claim is
 *                                 released only when its attempt becomes failed_definitive or voided.
 *   printer_role 'shipping_label' S3-6: a configured printer role for carrier labels.
 */
export async function up(knex: Knex): Promise<void> {
  // Transactional (protected migration tail). PostgreSQL ≥ 12 allows ADD VALUE in a transaction; the new value
  // is not used by this migration (same pattern as 0232).
  await knex.raw(`ALTER TYPE printer_role ADD VALUE IF NOT EXISTS 'shipping_label'`);

  {
    const trx = knex; // the migration runner owns the transaction
    await trx.raw(`
      ALTER TABLE variants
        ADD COLUMN weight_g numeric(12,3) NULL CHECK (weight_g > 0 AND weight_g <= 1000000000),
        ADD COLUMN requires_shipping boolean NULL,
        ADD COLUMN measurement_source_updated_at timestamptz NULL,
        ADD COLUMN packed_length_mm numeric(10,1) NULL CHECK (packed_length_mm > 0),
        ADD COLUMN packed_width_mm numeric(10,1) NULL CHECK (packed_width_mm > 0),
        ADD COLUMN packed_height_mm numeric(10,1) NULL CHECK (packed_height_mm > 0),
        ADD CONSTRAINT variants_packed_dimensions_all_or_none_ck CHECK (
          (packed_length_mm IS NULL AND packed_width_mm IS NULL AND packed_height_mm IS NULL)
          OR (packed_length_mm IS NOT NULL AND packed_width_mm IS NOT NULL AND packed_height_mm IS NOT NULL)
        );

      CREATE TABLE order_delivery_commitments (
        shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
        -- shipping: a carrier service was selected; non_shipping: pickup / local / retail / none;
        -- absent: the authoritative source carried no shipping line and no delivery method.
        commitment_kind varchar(16) NOT NULL CHECK (commitment_kind IN ('shipping', 'non_shipping', 'absent')),
        method_type varchar(24) NULL,
        service_code text NULL,
        service_title text NULL,
        service_source text NULL,
        carrier_identifier text NULL,
        delivery_category text NULL,
        presented_name text NULL,
        min_delivery_at timestamptz NULL,
        max_delivery_at timestamptz NULL,
        shipping_lines jsonb NOT NULL DEFAULT '[]'::jsonb,
        source_kind varchar(24) NOT NULL CHECK (source_kind IN ('rest_webhook', 'graphql_snapshot')),
        source_updated_at timestamptz NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (shop_id, lasyncro_order_id)
      );

      CREATE TABLE shop_shipping_rules (
        shop_id integer PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
        allow_provider_rules boolean NOT NULL DEFAULT false,
        unmapped_action varchar(16) NOT NULL DEFAULT 'refuse' CHECK (unmapped_action IN ('refuse', 'provider_rules')),
        optimize varchar(16) NOT NULL DEFAULT 'cheapest' CHECK (optimize IN ('cheapest', 'fastest')),
        mappings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mappings) = 'array'),
        updated_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
        updated_at timestamptz NOT NULL DEFAULT now(),
        -- Provider-side rules for unmapped services require their explicit authorization.
        CONSTRAINT shop_shipping_rules_provider_rules_ck CHECK (unmapped_action <> 'provider_rules' OR allow_provider_rules)
      );

      CREATE TABLE pack_parcel_measurements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        parcel_id uuid NOT NULL,
        lasyncro_order_id uuid NOT NULL,
        pick_batch_id uuid NOT NULL,
        weight_g numeric(12,3) NULL CHECK (weight_g > 0 AND weight_g <= 1000000000),
        length_mm integer NULL CHECK (length_mm > 0 AND length_mm <= 10000),
        width_mm integer NULL CHECK (width_mm > 0 AND width_mm <= 10000),
        height_mm integer NULL CHECK (height_mm > 0 AND height_mm <= 10000),
        measured_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        measured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT pack_parcel_measurements_dims_ck CHECK (
          (length_mm IS NULL AND width_mm IS NULL AND height_mm IS NULL)
          OR (length_mm IS NOT NULL AND width_mm IS NOT NULL AND height_mm IS NOT NULL)
        ),
        CONSTRAINT pack_parcel_measurements_nonempty_ck CHECK (weight_g IS NOT NULL OR length_mm IS NOT NULL),
        CONSTRAINT pack_parcel_measurements_parcel_fk FOREIGN KEY (shop_id, parcel_id, lasyncro_order_id, pick_batch_id)
          REFERENCES pack_parcels(shop_id, id, lasyncro_order_id, pick_batch_id) ON DELETE CASCADE
      );
      CREATE INDEX pack_parcel_measurements_parcel_idx ON pack_parcel_measurements (shop_id, parcel_id, measured_at DESC);

      ALTER TABLE carrier_label_purchase_attempts
        ADD COLUMN label_scope varchar(8) NOT NULL DEFAULT 'order' CHECK (label_scope IN ('order', 'parcel')),
        ADD COLUMN measurement_snapshot jsonb NULL,
        ADD COLUMN selection_snapshot jsonb NULL;

      -- The one-open-attempt-per-order rule stays for the order-scoped (legacy) contract only. Parcel-scoped
      -- exclusivity is enforced per parcel by carrier_label_attempt_parcels below.
      DROP INDEX carrier_label_attempts_open_order_uq;
      CREATE UNIQUE INDEX carrier_label_attempts_open_order_uq
        ON carrier_label_purchase_attempts (shop_id, lasyncro_order_id)
        WHERE label_scope = 'order' AND state IN ('intent', 'calling', 'uncertain', 'manual_required', 'purchased');

      CREATE TABLE carrier_label_attempt_parcels (
        shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        attempt_id uuid NOT NULL REFERENCES carrier_label_purchase_attempts(id) ON DELETE RESTRICT,
        parcel_id uuid NOT NULL REFERENCES pack_parcels(id) ON DELETE RESTRICT,
        lasyncro_order_id uuid NOT NULL,
        released_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (attempt_id, parcel_id)
      );
      -- One label-purchasing authority per parcel: at most one unreleased claim.
      CREATE UNIQUE INDEX carrier_label_attempt_parcels_active_uq
        ON carrier_label_attempt_parcels (shop_id, parcel_id) WHERE released_at IS NULL;
      CREATE INDEX carrier_label_attempt_parcels_order_idx ON carrier_label_attempt_parcels (shop_id, lasyncro_order_id);

      -- ── guards ──────────────────────────────────────────────────────────────
      CREATE OR REPLACE FUNCTION guard_carrier_label_attempt_s3()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.label_scope IS DISTINCT FROM OLD.label_scope THEN
          RAISE EXCEPTION 'carrier_label_purchase_attempts: label scope is immutable';
        END IF;
        IF (OLD.measurement_snapshot IS NOT NULL AND NEW.measurement_snapshot IS DISTINCT FROM OLD.measurement_snapshot)
           OR (OLD.selection_snapshot IS NOT NULL AND NEW.selection_snapshot IS DISTINCT FROM OLD.selection_snapshot) THEN
          RAISE EXCEPTION 'carrier_label_purchase_attempts: purchase evidence is immutable';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER carrier_label_attempts_s3_guard BEFORE UPDATE ON carrier_label_purchase_attempts
        FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_attempt_s3();

      -- One label authority per order across scopes: an order-scoped attempt and an open parcel-scoped attempt never
      -- coexist (the per-order unique index covers order scope only; the parcel claim index covers parcel scope).
      CREATE OR REPLACE FUNCTION guard_carrier_label_attempt_scope_mix()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtextextended('carrier_label_scope:' || NEW.shop_id || ':' || NEW.lasyncro_order_id, 0));
        IF EXISTS (SELECT 1 FROM carrier_label_purchase_attempts a
                   WHERE a.shop_id = NEW.shop_id AND a.lasyncro_order_id = NEW.lasyncro_order_id
                     AND a.label_scope <> NEW.label_scope
                     AND a.state IN ('intent', 'calling', 'uncertain', 'manual_required', 'purchased')) THEN
          RAISE EXCEPTION 'carrier_label_purchase_attempts: an open % -scoped attempt already exists for this order',
            CASE WHEN NEW.label_scope = 'order' THEN 'parcel' ELSE 'order' END USING ERRCODE = '23505';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER carrier_label_attempts_s3_scope_mix BEFORE INSERT ON carrier_label_purchase_attempts
        FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_attempt_scope_mix();

      -- A claim is released exactly when its attempt can no longer hold a label (failed_definitive / voided).
      CREATE OR REPLACE FUNCTION release_carrier_label_attempt_parcels()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.state IN ('failed_definitive', 'voided') AND OLD.state IS DISTINCT FROM NEW.state THEN
          UPDATE carrier_label_attempt_parcels SET released_at = clock_timestamp()
          WHERE attempt_id = NEW.id AND shop_id = NEW.shop_id AND released_at IS NULL;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER carrier_label_attempts_s3_release AFTER UPDATE OF state ON carrier_label_purchase_attempts
        FOR EACH ROW EXECUTE FUNCTION release_carrier_label_attempt_parcels();

      CREATE OR REPLACE FUNCTION guard_carrier_label_attempt_parcels()
      RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        attempt_state text;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'carrier_label_attempt_parcels rows cannot be deleted';
        END IF;
        IF TG_OP = 'INSERT' THEN
          SELECT a.state INTO attempt_state FROM carrier_label_purchase_attempts a
          WHERE a.id = NEW.attempt_id AND a.shop_id = NEW.shop_id AND a.lasyncro_order_id = NEW.lasyncro_order_id
            AND a.label_scope = 'parcel';
          IF attempt_state IS DISTINCT FROM 'intent' THEN
            RAISE EXCEPTION 'carrier_label_attempt_parcels: parcels are claimed only by a new parcel-scoped attempt';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pack_parcels p WHERE p.id = NEW.parcel_id AND p.shop_id = NEW.shop_id
                         AND p.lasyncro_order_id = NEW.lasyncro_order_id AND p.status = 'closed') THEN
            RAISE EXCEPTION 'carrier_label_attempt_parcels: only a closed parcel of this order can be claimed';
          END IF;
          IF NEW.released_at IS NOT NULL THEN
            RAISE EXCEPTION 'carrier_label_attempt_parcels: a claim is created active';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.shop_id IS DISTINCT FROM OLD.shop_id OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
           OR NEW.parcel_id IS DISTINCT FROM OLD.parcel_id OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
           OR NEW.created_at IS DISTINCT FROM OLD.created_at
           OR (OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at)
           OR (OLD.released_at IS NULL AND NEW.released_at IS NULL) THEN
          RAISE EXCEPTION 'carrier_label_attempt_parcels: a claim changes only by being released once';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM carrier_label_purchase_attempts a WHERE a.id = NEW.attempt_id
                       AND a.state IN ('failed_definitive', 'voided')) THEN
          RAISE EXCEPTION 'carrier_label_attempt_parcels: a claim is released only with its failed or voided attempt';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER carrier_label_attempt_parcels_guard BEFORE INSERT OR UPDATE OR DELETE ON carrier_label_attempt_parcels
        FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_attempt_parcels();

      CREATE OR REPLACE FUNCTION guard_pack_parcel_measurements()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'pack_parcel_measurements is append-only: % is not allowed', TG_OP;
      END $$;
      CREATE TRIGGER pack_parcel_measurements_guard BEFORE UPDATE OR DELETE ON pack_parcel_measurements
        FOR EACH ROW EXECUTE FUNCTION guard_pack_parcel_measurements();

      -- ── tenant isolation (0235 / 0254 pattern) ────────────────────────────────
      ALTER TABLE order_delivery_commitments ENABLE ROW LEVEL SECURITY;
      ALTER TABLE order_delivery_commitments FORCE ROW LEVEL SECURITY;
      CREATE POLICY order_delivery_commitments_tenant_isolation_policy ON order_delivery_commitments
        USING (shop_id = current_setting('app.current_tenant')::int)
        WITH CHECK (shop_id = current_setting('app.current_tenant')::int);
      ALTER TABLE shop_shipping_rules ENABLE ROW LEVEL SECURITY;
      ALTER TABLE shop_shipping_rules FORCE ROW LEVEL SECURITY;
      CREATE POLICY shop_shipping_rules_tenant_isolation_policy ON shop_shipping_rules
        USING (shop_id = current_setting('app.current_tenant')::int)
        WITH CHECK (shop_id = current_setting('app.current_tenant')::int);
      ALTER TABLE pack_parcel_measurements ENABLE ROW LEVEL SECURITY;
      ALTER TABLE pack_parcel_measurements FORCE ROW LEVEL SECURITY;
      CREATE POLICY pack_parcel_measurements_tenant_isolation_policy ON pack_parcel_measurements
        USING (shop_id = current_setting('app.current_tenant')::int)
        WITH CHECK (shop_id = current_setting('app.current_tenant')::int);
      ALTER TABLE carrier_label_attempt_parcels ENABLE ROW LEVEL SECURITY;
      ALTER TABLE carrier_label_attempt_parcels FORCE ROW LEVEL SECURITY;
      CREATE POLICY carrier_label_attempt_parcels_tenant_isolation_policy ON carrier_label_attempt_parcels
        USING (shop_id = current_setting('app.current_tenant')::int)
        WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

      -- ── narrowed grants ───────────────────────────────────────────────────────
      REVOKE ALL ON order_delivery_commitments FROM sf_app;
      GRANT SELECT, INSERT ON order_delivery_commitments TO sf_app;
      GRANT UPDATE (commitment_kind, method_type, service_code, service_title, service_source, carrier_identifier,
        delivery_category, presented_name, min_delivery_at, max_delivery_at, shipping_lines, source_kind,
        source_updated_at, recorded_at) ON order_delivery_commitments TO sf_app;
      REVOKE ALL ON shop_shipping_rules FROM sf_app;
      GRANT SELECT, INSERT ON shop_shipping_rules TO sf_app;
      GRANT UPDATE (allow_provider_rules, unmapped_action, optimize, mappings, updated_by, updated_at)
        ON shop_shipping_rules TO sf_app;
      REVOKE ALL ON pack_parcel_measurements FROM sf_app;
      GRANT SELECT, INSERT ON pack_parcel_measurements TO sf_app;
      REVOKE ALL ON carrier_label_attempt_parcels FROM sf_app;
      GRANT SELECT, INSERT ON carrier_label_attempt_parcels TO sf_app;
      GRANT UPDATE (released_at) ON carrier_label_attempt_parcels TO sf_app;
      GRANT UPDATE (measurement_snapshot, selection_snapshot) ON carrier_label_purchase_attempts TO sf_app;
    `);
  }
}

export async function down(knex: Knex): Promise<void> {
  {
    const trx = knex; // the migration runner owns the transaction
    await trx.raw(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM carrier_label_purchase_attempts WHERE label_scope = 'parcel') THEN
          RAISE EXCEPTION '0255 down refused: parcel-scoped label purchases exist (their evidence cannot be dropped)';
        END IF;
      END $$;
      DROP TABLE carrier_label_attempt_parcels;
      DROP TRIGGER carrier_label_attempts_s3_scope_mix ON carrier_label_purchase_attempts;
      DROP FUNCTION guard_carrier_label_attempt_scope_mix();
      DROP TRIGGER carrier_label_attempts_s3_release ON carrier_label_purchase_attempts;
      DROP TRIGGER carrier_label_attempts_s3_guard ON carrier_label_purchase_attempts;
      DROP FUNCTION release_carrier_label_attempt_parcels();
      DROP FUNCTION guard_carrier_label_attempt_s3();
      DROP FUNCTION guard_carrier_label_attempt_parcels();
      DROP INDEX carrier_label_attempts_open_order_uq;
      CREATE UNIQUE INDEX carrier_label_attempts_open_order_uq
        ON carrier_label_purchase_attempts (shop_id, lasyncro_order_id)
        WHERE state IN ('intent', 'calling', 'uncertain', 'manual_required', 'purchased');
      ALTER TABLE carrier_label_purchase_attempts
        DROP COLUMN selection_snapshot, DROP COLUMN measurement_snapshot, DROP COLUMN label_scope;
      DROP TABLE pack_parcel_measurements;
      DROP FUNCTION guard_pack_parcel_measurements();
      DROP TABLE shop_shipping_rules;
      DROP TABLE order_delivery_commitments;
      ALTER TABLE variants
        DROP CONSTRAINT variants_packed_dimensions_all_or_none_ck,
        DROP COLUMN packed_height_mm, DROP COLUMN packed_width_mm, DROP COLUMN packed_length_mm,
        DROP COLUMN measurement_source_updated_at, DROP COLUMN requires_shipping, DROP COLUMN weight_g;
    `);
  }
  // printer_role 'shipping_label' cannot be removed from an enum; it is left in place.
}
