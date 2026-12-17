import type { Knex } from 'knex';

/**
 * GH-1372 — exhaustive scan-identity capture for a LABELLED opening cohort (D2).
 *
 * 0273 supersedes a whole cohort at once, but only while the cohort is provably
 * system-unbound. The moment any member carries a label issuance that is
 * refused (OPENING_COHORT_LABEL_ISSUED): a printed identity may be on a
 * physical unit, so the set cannot be retired wholesale and `Q - count` units
 * may not be chosen by age or table order.
 *
 * The ratified alternative is to stop guessing and establish identity. The
 * operator scans the identities that are STILL THERE; the units absent from
 * that scan are then known exactly, by set difference against an authoritative
 * frozen set. Only those are retired.
 *
 * opening_supplement_identity_captures
 *   One capture per supplemental recount line. It is OPEN while scanning, then
 *   SEALED by an explicit, attributable operator declaration that the scan is
 *   exhaustive. Sealing — and only sealing — freezes the authoritative set at
 *   the bin, with its fingerprint. The declaration is the evidence that absence
 *   means absence rather than an unfinished scan, so it is recorded once and is
 *   immutable thereafter.
 *
 * opening_supplement_identity_scans
 *   Append-only, one row per (line, unit): scanning twice captures once, by the
 *   primary key rather than by application care. No scan may follow the seal.
 *
 * inventory_unit_lifecycle_status 'opening_scan_retired'
 *   Terminal. Reaching it requires a SEALED capture whose frozen set contains
 *   the unit and whose scans do NOT — enforced in the database, so a unit the
 *   operator declared PRESENT can never be retired by any application path.
 *
 * Deliberate difference from 0273's guard: label_printed_at and reprint_count
 * are NOT required to be clean here. This path exists precisely because the
 * cohort is labelled; refusing a labelled unit would make it unreachable. The
 * label is what made exhaustive identity capture necessary, and the sealed
 * capture is what replaces the system-unbound proof. Custody predicates (held,
 * quarantined, unverified identity) stay mandatory — a unit in someone's
 * custody is not merely unscanned.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    `ALTER TYPE inventory_unit_lifecycle_status ADD VALUE IF NOT EXISTS 'opening_scan_retired';`
  );

  await knex.raw(`
    CREATE TABLE opening_supplement_identity_captures (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      recount_line_id uuid NOT NULL,
      capture_id uuid NOT NULL,
      recount_task_id uuid NOT NULL,
      supplements_task_id uuid NOT NULL,
      lasyncro_variant_id uuid NOT NULL,
      location_code text NOT NULL,
      opened_by integer NOT NULL CHECK (opened_by > 0),
      opened_at timestamptz NOT NULL DEFAULT now(),
      sealed_at timestamptz,
      declared_by integer CHECK (declared_by IS NULL OR declared_by > 0),
      frozen_unit_ids uuid[],
      frozen_fingerprint text,
      origin_line_ids uuid[],
      PRIMARY KEY (shop_id, recount_line_id),
      CONSTRAINT opening_identity_capture_seal_complete CHECK (
        (sealed_at IS NULL AND declared_by IS NULL AND frozen_unit_ids IS NULL
          AND frozen_fingerprint IS NULL AND origin_line_ids IS NULL)
        OR
        (sealed_at IS NOT NULL AND declared_by IS NOT NULL AND frozen_unit_ids IS NOT NULL
          AND frozen_fingerprint IS NOT NULL AND origin_line_ids IS NOT NULL)
      ),
      CONSTRAINT opening_identity_capture_origin_present CHECK (
        origin_line_ids IS NULL OR cardinality(origin_line_ids) > 0
      )
    );

    CREATE UNIQUE INDEX opening_supplement_identity_captures_id
      ON opening_supplement_identity_captures (shop_id, capture_id);
    CREATE INDEX opening_supplement_identity_captures_bin
      ON opening_supplement_identity_captures (shop_id, lasyncro_variant_id, location_code);

    CREATE TABLE opening_supplement_identity_scans (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      recount_line_id uuid NOT NULL,
      unit_id uuid NOT NULL,
      lasyncro_unit_id text NOT NULL,
      scanned_value text NOT NULL,
      scanned_by integer NOT NULL CHECK (scanned_by > 0),
      scanned_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, recount_line_id, unit_id),
      CONSTRAINT opening_identity_scans_capture_fk
        FOREIGN KEY (shop_id, recount_line_id)
        REFERENCES opening_supplement_identity_captures (shop_id, recount_line_id)
        ON DELETE RESTRICT
    );

    ALTER TABLE opening_supplement_identity_captures ENABLE ROW LEVEL SECURITY;
    ALTER TABLE opening_supplement_identity_captures FORCE ROW LEVEL SECURITY;
    CREATE POLICY opening_supplement_identity_captures_tenant
      ON opening_supplement_identity_captures
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    ALTER TABLE opening_supplement_identity_scans ENABLE ROW LEVEL SECURITY;
    ALTER TABLE opening_supplement_identity_scans FORCE ROW LEVEL SECURITY;
    CREATE POLICY opening_supplement_identity_scans_tenant
      ON opening_supplement_identity_scans
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    REVOKE ALL ON opening_supplement_identity_captures FROM PUBLIC, sf_app;
    -- UPDATE is granted for the SEAL alone; the trigger below permits no other.
    GRANT SELECT, INSERT, UPDATE ON opening_supplement_identity_captures TO sf_app;
    REVOKE ALL ON opening_supplement_identity_scans FROM PUBLIC, sf_app;
    GRANT SELECT, INSERT ON opening_supplement_identity_scans TO sf_app;

    -- 0266 invariant: every erasable shop_id table carries the erased-period write fence.
    CREATE TRIGGER privacy_erased_shop_write_fence
      BEFORE INSERT ON public.opening_supplement_identity_captures
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();
    CREATE TRIGGER privacy_erased_shop_write_fence
      BEFORE INSERT ON public.opening_supplement_identity_scans
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();
  `);

  // The capture may travel exactly one way: OPEN → SEALED, once. Every other
  // column is fixed at creation, and a sealed capture is frozen entirely.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_identity_capture_seal_only()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_IMMUTABLE';
      END IF;

      IF OLD.sealed_at IS NOT NULL THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_SEALED';
      END IF;

      IF NEW.sealed_at IS NULL THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_IMMUTABLE';
      END IF;

      IF NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.recount_line_id IS DISTINCT FROM OLD.recount_line_id
         OR NEW.capture_id IS DISTINCT FROM OLD.capture_id
         OR NEW.recount_task_id IS DISTINCT FROM OLD.recount_task_id
         OR NEW.supplements_task_id IS DISTINCT FROM OLD.supplements_task_id
         OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id
         OR NEW.location_code IS DISTINCT FROM OLD.location_code
         OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
         OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_IMMUTABLE';
      END IF;

      -- Every identity already scanned must appear in the frozen set, or the
      -- set difference that follows would be computed against the wrong truth.
      IF EXISTS (
        SELECT 1 FROM opening_supplement_identity_scans s
         WHERE s.shop_id = OLD.shop_id
           AND s.recount_line_id = OLD.recount_line_id
           AND NOT (s.unit_id = ANY (NEW.frozen_unit_ids))
      ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_FROZEN_SET_MISMATCH';
      END IF;

      RETURN NEW;
    END$fn$;

    CREATE TRIGGER opening_identity_capture_seal_only_trg
      BEFORE UPDATE OR DELETE ON opening_supplement_identity_captures
      FOR EACH ROW EXECUTE FUNCTION opening_identity_capture_seal_only();
  `);

  // Scans are append-only, and only while the capture is open.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_identity_scan_append_only()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE
      capture opening_supplement_identity_captures%ROWTYPE;
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'OPENING_SCAN_IMMUTABLE';
      END IF;

      SELECT * INTO capture
        FROM opening_supplement_identity_captures c
       WHERE c.shop_id = NEW.shop_id AND c.recount_line_id = NEW.recount_line_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_REQUIRED';
      END IF;

      IF capture.sealed_at IS NOT NULL THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_SEALED';
      END IF;

      -- An identity is only evidence if it is actually at this bin now.
      IF NOT EXISTS (
        SELECT 1 FROM inventory_units u
         WHERE u.shop_id = NEW.shop_id
           AND u.id = NEW.unit_id
           AND u.lasyncro_variant_id = capture.lasyncro_variant_id
           AND u.current_location_code = capture.location_code
      ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_UNIT_NOT_AT_BIN';
      END IF;

      RETURN NEW;
    END$fn$;

    CREATE TRIGGER opening_identity_scan_append_only_trg
      BEFORE INSERT OR UPDATE OR DELETE ON opening_supplement_identity_scans
      FOR EACH ROW EXECUTE FUNCTION opening_identity_scan_append_only();
  `);

  // The unit-side gate. As in 0273 every predicate is re-proved here, so the
  // database refuses a retirement even if a future writer attempts one.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_scan_retirement_guard()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE
      capture opening_supplement_identity_captures%ROWTYPE;
    BEGIN
      IF OLD.status::text = 'opening_scan_retired'
         AND NEW.status::text IS DISTINCT FROM 'opening_scan_retired' THEN
        RAISE EXCEPTION 'OPENING_SCAN_RETIREMENT_TERMINAL';
      END IF;

      IF NEW.status::text IS DISTINCT FROM 'opening_scan_retired'
         OR OLD.status::text = 'opening_scan_retired' THEN
        RETURN NEW;
      END IF;

      -- Custody must be clean. A label, unlike custody, is EXPECTED here: it is
      -- what made exhaustive identity capture necessary in the first place.
      IF OLD.status::text <> 'stowed'
         OR OLD.current_location_code IS NULL
         OR OLD.recount_line_id IS NULL
         OR OLD.source::text <> 'opening_inventory_reconcile'
         OR OLD.identity_unverified IS DISTINCT FROM false
         OR OLD.held_placed_at IS NOT NULL
         OR OLD.quarantined_from_location IS NOT NULL
         OR OLD.quarantined_from_status IS NOT NULL THEN
        RAISE EXCEPTION 'OPENING_SCAN_MEMBER_NOT_RETIREABLE';
      END IF;

      IF NEW.current_location_code IS NOT NULL
         OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id
         OR NEW.recount_line_id IS DISTINCT FROM OLD.recount_line_id THEN
        RAISE EXCEPTION 'OPENING_SCAN_RETIREMENT_SHAPE';
      END IF;

      SELECT * INTO capture
        FROM opening_supplement_identity_captures c
       WHERE c.shop_id = OLD.shop_id
         AND c.sealed_at IS NOT NULL
         AND c.lasyncro_variant_id = OLD.lasyncro_variant_id
         AND c.location_code = OLD.current_location_code
         AND OLD.id = ANY (c.frozen_unit_ids)
       LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_REQUIRED';
      END IF;

      -- The whole point: a unit the operator DECLARED PRESENT is never absent.
      IF EXISTS (
        SELECT 1 FROM opening_supplement_identity_scans s
         WHERE s.shop_id = capture.shop_id
           AND s.recount_line_id = capture.recount_line_id
           AND s.unit_id = OLD.id
      ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_UNIT_PRESENT';
      END IF;

      IF NOT (OLD.recount_line_id = ANY (capture.origin_line_ids)) THEN
        RAISE EXCEPTION 'OPENING_SCAN_ORIGIN_MISMATCH';
      END IF;

      RETURN NEW;
    END$fn$;

    CREATE TRIGGER opening_scan_retirement_guard_trg
      BEFORE UPDATE ON inventory_units
      FOR EACH ROW EXECUTE FUNCTION opening_scan_retirement_guard();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // As in 0272/0273: FORCE row-level security binds the owning migration role
  // too, so a guard running without `app.current_tenant` would see empty tables
  // and silently drop identity evidence. Lift FORCE inside this migration
  // transaction so the check below reads every tenant; a refusal rolls back
  // this change with it.
  await knex.raw(`
    ALTER TABLE opening_supplement_identity_scans NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE opening_supplement_identity_scans DISABLE ROW LEVEL SECURITY;
    ALTER TABLE opening_supplement_identity_captures NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE opening_supplement_identity_captures DISABLE ROW LEVEL SECURITY;
  `);
  const used = await knex.raw(`
    SELECT EXISTS (SELECT 1 FROM opening_supplement_identity_captures) AS captures,
           EXISTS (SELECT 1 FROM opening_supplement_identity_scans) AS scans,
           EXISTS (
             SELECT 1 FROM inventory_units WHERE status::text = 'opening_scan_retired'
           ) AS units
  `);
  const row = used.rows[0] ?? {};
  if (row.captures || row.scans || row.units) {
    throw new Error(
      '[MIGRATION_0274_DOWN_BLOCKED] Opening supplement identity captures, scans or scan-retired units exist; rollback would discard the scan evidence that authorized those retirements'
    );
  }
  await knex.raw(`
    DROP TRIGGER IF EXISTS opening_scan_retirement_guard_trg ON inventory_units;
    DROP FUNCTION IF EXISTS opening_scan_retirement_guard();
    DROP TRIGGER IF EXISTS opening_identity_scan_append_only_trg ON opening_supplement_identity_scans;
    DROP FUNCTION IF EXISTS opening_identity_scan_append_only();
    DROP TRIGGER IF EXISTS opening_identity_capture_seal_only_trg ON opening_supplement_identity_captures;
    DROP FUNCTION IF EXISTS opening_identity_capture_seal_only();
    DROP TABLE IF EXISTS opening_supplement_identity_scans;
    DROP TABLE IF EXISTS opening_supplement_identity_captures;
  `);
  // The 'opening_scan_retired' enum label is intentionally retained: PostgreSQL
  // cannot drop an enum value, and no row can carry it past the guard above.
}
