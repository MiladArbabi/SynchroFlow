import type { Knex } from 'knex';

/**
 * MIGRATION 0254 — Parcel infrastructure (SF-SHIP-OPERATIONS-S1-001, ratified S1 rulings F1–F4)
 * -------------------------------------------------------------------------------------------
 * Additive only. No existing table, column, constraint, grant or row is changed, and there is
 * no data conversion or backfill: orders already in Pack finish under the legacy contract (F2).
 *
 *   packaging_profiles    merchant-configured reusable packaging (F3: schema + authorized API).
 *   pack_parcels          durable parcel identity per (shop, order, batch), independent of the
 *                         Pack session generation. At most one `open` parcel per order/batch.
 *                         Lifecycle in S1: open → closed (next_parcel | contents_verified)
 *                         or open → discarded (empty_at_completion). Closed/discarded are terminal
 *                         here; controlled reopening is a later, separately authorized change.
 *                         `closed` is LOGICAL contents closure only (F1): it never records
 *                         physical sealing, label readiness or dispatch.
 *   pack_parcel_contents  append-only allocation of each committed pack_scan_log row to exactly
 *                         one parcel (PK = scan_id). It mirrors the scan's identity, which a
 *                         trigger verifies against pack_scan_log: exact LSU rows keep the unit,
 *                         generic rows never carry one (a count is never a fictitious unit).
 *                         Rows are written only into the open parcel, except a re-verification
 *                         under a new verification epoch of what a closed parcel already holds
 *                         (the same exact unit, or a generic count of the same line), which stays
 *                         there. Exact units never move between parcels; ambiguous generic counts
 *                         are refused by the service (fail closed), never guessed.
 *
 * FK behaviour follows pack_scan_log / pack_order_sessions: shop, batch and order CASCADE;
 * operators RESTRICT. Tenant isolation: ENABLE + FORCE RLS on app.current_tenant (0235 pattern).
 * Grants: 0105's default privileges are narrowed. sf_app can never DELETE, TRUNCATE or rewrite
 * identity columns.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE packaging_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      name varchar(120) NOT NULL CHECK (btrim(name) <> '' AND name = btrim(name)),
      packaging_type varchar(16) NOT NULL
        CHECK (packaging_type IN ('box', 'mailer', 'envelope', 'tube', 'custom')),
      length_mm integer NULL CHECK (length_mm > 0 AND length_mm <= 10000),
      width_mm integer NULL CHECK (width_mm > 0 AND width_mm <= 10000),
      height_mm integer NULL CHECK (height_mm > 0 AND height_mm <= 10000),
      tare_weight_g integer NULL CHECK (tare_weight_g >= 0 AND tare_weight_g <= 1000000),
      max_load_g integer NULL CHECK (max_load_g > 0 AND max_load_g <= 1000000),
      cost_amount numeric(12, 2) NULL CHECK (cost_amount >= 0),
      cost_currency char(3) NULL CHECK (cost_currency ~ '^[A-Z]{3}$'),
      active boolean NOT NULL DEFAULT true,
      created_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      -- Dimensions are all known or all unknown; a cost always names its currency.
      CONSTRAINT packaging_profiles_dimensions_ck CHECK (
        (length_mm IS NULL AND width_mm IS NULL AND height_mm IS NULL)
        OR (length_mm IS NOT NULL AND width_mm IS NOT NULL AND height_mm IS NOT NULL)
      ),
      CONSTRAINT packaging_profiles_cost_ck CHECK ((cost_amount IS NULL) = (cost_currency IS NULL)),
      CONSTRAINT packaging_profiles_shop_id_uq UNIQUE (shop_id, id)
    );
    CREATE UNIQUE INDEX packaging_profiles_active_name_uq
      ON packaging_profiles (shop_id, lower(name)) WHERE active;

    CREATE TABLE pack_parcels (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      pick_batch_id uuid NOT NULL REFERENCES pick_batches(pick_batch_id) ON DELETE CASCADE,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
      sequence integer NOT NULL CHECK (sequence >= 1),
      status varchar(16) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'closed', 'discarded')),
      closure_basis varchar(24) NULL
        CHECK (closure_basis IN ('next_parcel', 'contents_verified', 'empty_at_completion')),
      opened_session_id uuid NOT NULL REFERENCES pack_order_sessions(id),
      opened_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      opened_at timestamptz NOT NULL DEFAULT now(),
      open_event_id varchar(64) NULL CHECK (open_event_id IS NULL OR btrim(open_event_id) <> ''),
      closed_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      closed_at timestamptz NULL,
      packaging_profile_id uuid NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pack_parcels_lifecycle_ck CHECK (
        (status = 'open' AND closure_basis IS NULL AND closed_at IS NULL AND closed_by IS NULL)
        OR (status = 'closed' AND closure_basis IN ('next_parcel', 'contents_verified') AND closed_at IS NOT NULL)
        OR (status = 'discarded' AND closure_basis = 'empty_at_completion' AND closed_at IS NOT NULL)
      ),
      CONSTRAINT pack_parcels_sequence_uq UNIQUE (shop_id, lasyncro_order_id, pick_batch_id, sequence),
      CONSTRAINT pack_parcels_identity_uq UNIQUE (shop_id, id, lasyncro_order_id, pick_batch_id),
      CONSTRAINT pack_parcels_profile_fk FOREIGN KEY (shop_id, packaging_profile_id)
        REFERENCES packaging_profiles(shop_id, id)
    );
    CREATE UNIQUE INDEX pack_parcels_one_open_uq
      ON pack_parcels (shop_id, lasyncro_order_id, pick_batch_id) WHERE status = 'open';
    CREATE UNIQUE INDEX pack_parcels_open_event_uq
      ON pack_parcels (shop_id, lasyncro_order_id, open_event_id) WHERE open_event_id IS NOT NULL;
    CREATE INDEX pack_parcels_batch_idx ON pack_parcels (shop_id, pick_batch_id);

    CREATE TABLE pack_parcel_contents (
      scan_id uuid PRIMARY KEY REFERENCES pack_scan_log(scan_id) ON DELETE CASCADE,
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      parcel_id uuid NOT NULL,
      pick_batch_id uuid NOT NULL,
      lasyncro_order_id uuid NOT NULL,
      lasyncro_line_item_id uuid NOT NULL,
      lasyncro_unit_id varchar(20) NULL,
      quantity integer NOT NULL CHECK (quantity >= 1),
      verification_epoch uuid NULL,
      allocated_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      allocated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT pack_parcel_contents_exact_ck CHECK (lasyncro_unit_id IS NULL OR quantity = 1),
      CONSTRAINT pack_parcel_contents_parcel_fk FOREIGN KEY (shop_id, parcel_id, lasyncro_order_id, pick_batch_id)
        REFERENCES pack_parcels(shop_id, id, lasyncro_order_id, pick_batch_id) ON DELETE CASCADE
    );
    CREATE INDEX pack_parcel_contents_parcel_idx ON pack_parcel_contents (shop_id, parcel_id);
    CREATE INDEX pack_parcel_contents_order_idx
      ON pack_parcel_contents (shop_id, lasyncro_order_id, pick_batch_id, verification_epoch);
    CREATE INDEX pack_parcel_contents_unit_idx
      ON pack_parcel_contents (shop_id, pick_batch_id, lasyncro_unit_id) WHERE lasyncro_unit_id IS NOT NULL;

    -- ── guards ────────────────────────────────────────────────────────────────

    CREATE OR REPLACE FUNCTION guard_pack_parcels()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      expected_sequence integer;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'PACK_PARCEL_IMMUTABLE: pack_parcels rows cannot be deleted' USING ERRCODE = 'check_violation';
      END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'open' THEN
          RAISE EXCEPTION 'PACK_PARCEL_INVALID: parcels are created open' USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pack_order_sessions s
          WHERE s.id = NEW.opened_session_id AND s.shop_id = NEW.shop_id AND s.status = 'active'
            AND s.pick_batch_id = NEW.pick_batch_id AND s.lasyncro_order_id = NEW.lasyncro_order_id
        ) THEN
          RAISE EXCEPTION 'PACK_PARCEL_INVALID: a parcel opens only under the order''s active Pack session'
            USING ERRCODE = 'check_violation';
        END IF;
        SELECT COALESCE(max(p.sequence), 0) + 1 INTO expected_sequence
        FROM pack_parcels p
        WHERE p.shop_id = NEW.shop_id AND p.lasyncro_order_id = NEW.lasyncro_order_id
          AND p.pick_batch_id = NEW.pick_batch_id;
        IF NEW.sequence <> expected_sequence THEN
          RAISE EXCEPTION 'PACK_PARCEL_INVALID: sequence % expected %', NEW.sequence, expected_sequence
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END IF;
      IF OLD.status <> 'open' THEN
        RAISE EXCEPTION 'PACK_PARCEL_IMMUTABLE: a closed parcel is immutable' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.pick_batch_id IS DISTINCT FROM OLD.pick_batch_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.sequence IS DISTINCT FROM OLD.sequence
         OR NEW.opened_session_id IS DISTINCT FROM OLD.opened_session_id
         OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
         OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
         OR NEW.open_event_id IS DISTINCT FROM OLD.open_event_id
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'PACK_PARCEL_IMMUTABLE: parcel identity is immutable' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pack_parcels_guard_insert BEFORE INSERT ON pack_parcels
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcels();
    CREATE TRIGGER pack_parcels_guard_update BEFORE UPDATE ON pack_parcels
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcels();
    CREATE TRIGGER pack_parcels_guard_delete BEFORE DELETE ON pack_parcels
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcels();

    -- Contents mirror exactly one confirmed Pack scan (read through the caller's RLS).
    CREATE OR REPLACE FUNCTION guard_pack_parcel_contents()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      parcel_status text;
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'PACK_PARCEL_CONTENTS_APPEND_ONLY: % is not allowed', TG_OP USING ERRCODE = 'check_violation';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pack_scan_log s
        WHERE s.scan_id = NEW.scan_id AND s.shop_id = NEW.shop_id AND s.status = 'confirmed'
          AND s.pick_batch_id = NEW.pick_batch_id AND s.lasyncro_order_id = NEW.lasyncro_order_id
          AND s.lasyncro_line_item_id = NEW.lasyncro_line_item_id
          AND s.lasyncro_unit_id IS NOT DISTINCT FROM NEW.lasyncro_unit_id
          AND s.quantity_confirmed = NEW.quantity
          AND (to_jsonb(s)->>'verification_epoch') IS NOT DISTINCT FROM NEW.verification_epoch::text
      ) THEN
        RAISE EXCEPTION 'PACK_PARCEL_CONTENTS_IDENTITY: contents must mirror one confirmed Pack scan'
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT p.status INTO parcel_status FROM pack_parcels p
      WHERE p.id = NEW.parcel_id AND p.shop_id = NEW.shop_id
        AND p.lasyncro_order_id = NEW.lasyncro_order_id AND p.pick_batch_id = NEW.pick_batch_id
      FOR SHARE;
      IF parcel_status IS NULL THEN
        RAISE EXCEPTION 'PACK_PARCEL_CONTENTS_IDENTITY: parcel does not belong to this order and batch'
          USING ERRCODE = 'check_violation';
      END IF;
      -- An exact unit never moves between parcels: once allocated, every later verification of it
      -- (a new epoch) stays in the parcel that physically holds it.
      IF NEW.lasyncro_unit_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM pack_parcel_contents c
        WHERE c.shop_id = NEW.shop_id AND c.pick_batch_id = NEW.pick_batch_id
          AND c.lasyncro_order_id = NEW.lasyncro_order_id
          AND c.lasyncro_unit_id = NEW.lasyncro_unit_id AND c.parcel_id <> NEW.parcel_id
      ) THEN
        RAISE EXCEPTION 'PACK_PARCEL_UNIT_RELOCATION: an exact unit stays in its parcel'
          USING ERRCODE = 'check_violation';
      END IF;
      -- A closed parcel accepts only a re-verification (new epoch) of what it already holds: the same
      -- exact unit, or a generic count of the same line (the service proves the count is not a relocation).
      IF parcel_status <> 'open' AND NOT EXISTS (
        SELECT 1 FROM pack_parcel_contents c
        WHERE c.shop_id = NEW.shop_id AND c.parcel_id = NEW.parcel_id
          AND c.verification_epoch IS DISTINCT FROM NEW.verification_epoch
          AND (
            (NEW.lasyncro_unit_id IS NOT NULL AND c.lasyncro_unit_id = NEW.lasyncro_unit_id)
            OR (NEW.lasyncro_unit_id IS NULL AND c.lasyncro_unit_id IS NULL
                AND c.lasyncro_line_item_id = NEW.lasyncro_line_item_id)
          )
      ) THEN
        RAISE EXCEPTION 'PACK_PARCEL_NOT_OPEN: contents are added only to the open parcel'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pack_parcel_contents_guard_insert BEFORE INSERT ON pack_parcel_contents
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcel_contents();
    CREATE TRIGGER pack_parcel_contents_guard_update BEFORE UPDATE ON pack_parcel_contents
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcel_contents();
    CREATE TRIGGER pack_parcel_contents_guard_delete BEFORE DELETE ON pack_parcel_contents
      FOR EACH ROW EXECUTE FUNCTION guard_pack_parcel_contents();

    -- ── tenant isolation ─────────────────────────────────────────────────────

    ALTER TABLE packaging_profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE packaging_profiles FORCE ROW LEVEL SECURITY;
    CREATE POLICY packaging_profiles_tenant_isolation_policy ON packaging_profiles
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    ALTER TABLE pack_parcels ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_parcels FORCE ROW LEVEL SECURITY;
    CREATE POLICY pack_parcels_tenant_isolation_policy ON pack_parcels
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    ALTER TABLE pack_parcel_contents ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_parcel_contents FORCE ROW LEVEL SECURITY;
    CREATE POLICY pack_parcel_contents_tenant_isolation_policy ON pack_parcel_contents
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    -- ── narrowed grants (0105 default privileges would grant full DML) ──────

    REVOKE ALL ON packaging_profiles FROM sf_app;
    GRANT SELECT, INSERT ON packaging_profiles TO sf_app;
    GRANT UPDATE (
      name, packaging_type, length_mm, width_mm, height_mm, tare_weight_g, max_load_g,
      cost_amount, cost_currency, active, updated_at
    ) ON packaging_profiles TO sf_app;

    REVOKE ALL ON pack_parcels FROM sf_app;
    GRANT SELECT, INSERT ON pack_parcels TO sf_app;
    GRANT UPDATE (status, closure_basis, closed_by, closed_at, packaging_profile_id) ON pack_parcels TO sf_app;

    REVOKE ALL ON pack_parcel_contents FROM sf_app;
    GRANT SELECT, INSERT ON pack_parcel_contents TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE pack_parcel_contents;
    DROP TABLE pack_parcels;
    DROP TABLE packaging_profiles;
    DROP FUNCTION guard_pack_parcel_contents();
    DROP FUNCTION guard_pack_parcels();
  `);
}
