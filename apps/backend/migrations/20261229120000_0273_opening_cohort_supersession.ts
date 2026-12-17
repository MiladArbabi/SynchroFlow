import type { Knex } from 'knex';

/**
 * GH-1372 — owner-ratified whole-cohort opening supersession (D2).
 *
 * A downward supplemental opening count cannot name which physical LSU is
 * absent: the opening count records a numeric total, never the set of scanned
 * unit identities. Choosing `Q - count` unit IDs by age or table order is
 * prohibited. Instead, when the entire current unit set for one (variant, bin)
 * is provably system-unbound — every member opening-issued, no label issuance
 * claim of any kind, clean custody and history — the whole cohort is superseded
 * together, append-only, against one immutable receipt that fingerprints it.
 *
 * opening_cohort_supersession_receipts
 *   One receipt per supplemental recount line (deterministic, replay-safe). It
 *   lists and fingerprints the complete original cohort before any transition.
 *   Append-only: no UPDATE, no DELETE, enforced by grants and a trigger.
 *
 * inventory_unit_lifecycle_status 'opening_superseded'
 *   Terminal. The unit keeps its lineage and leaves the building: no location,
 *   no further status change. Reaching it requires a receipt naming the unit,
 *   a clean prior state and no label issuance — enforced in the database, so no
 *   application path can retire an opening unit by age or order.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    `ALTER TYPE inventory_unit_lifecycle_status ADD VALUE IF NOT EXISTS 'opening_superseded';`
  );

  await knex.raw(`
    CREATE TABLE opening_cohort_supersession_receipts (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      receipt_id uuid NOT NULL,
      recount_line_id uuid NOT NULL,
      recount_task_id uuid NOT NULL,
      supplements_task_id uuid NOT NULL,
      lasyncro_variant_id uuid NOT NULL,
      location_code text NOT NULL,
      operator_id integer NOT NULL CHECK (operator_id > 0),
      original_quantity integer NOT NULL CHECK (original_quantity > 0),
      counted_quantity integer NOT NULL CHECK (counted_quantity >= 0),
      cohort_unit_ids uuid[] NOT NULL,
      origin_line_ids uuid[] NOT NULL,
      cohort_fingerprint text NOT NULL,
      stock_version timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, receipt_id),
      CONSTRAINT opening_cohort_receipts_cohort_cardinality
        CHECK (cardinality(cohort_unit_ids) = original_quantity),
      CONSTRAINT opening_cohort_receipts_downward
        CHECK (counted_quantity < original_quantity),
      CONSTRAINT opening_cohort_receipts_origin_present
        CHECK (cardinality(origin_line_ids) > 0)
    );

    CREATE UNIQUE INDEX opening_cohort_supersession_receipts_line
      ON opening_cohort_supersession_receipts (shop_id, recount_line_id);
    CREATE INDEX opening_cohort_supersession_receipts_bin
      ON opening_cohort_supersession_receipts (shop_id, lasyncro_variant_id, location_code);

    ALTER TABLE opening_cohort_supersession_receipts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE opening_cohort_supersession_receipts FORCE ROW LEVEL SECURITY;
    CREATE POLICY opening_cohort_supersession_receipts_tenant
      ON opening_cohort_supersession_receipts
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    REVOKE ALL ON opening_cohort_supersession_receipts FROM PUBLIC, sf_app;
    GRANT SELECT, INSERT ON opening_cohort_supersession_receipts TO sf_app;

    -- 0266 invariant: every erasable shop_id table carries the erased-period write fence.
    CREATE TRIGGER privacy_erased_shop_write_fence
      BEFORE INSERT ON public.opening_cohort_supersession_receipts
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();
  `);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_cohort_receipt_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      RAISE EXCEPTION 'OPENING_COHORT_RECEIPT_IMMUTABLE';
    END$fn$;

    CREATE TRIGGER opening_cohort_receipt_immutable_trg
      BEFORE UPDATE OR DELETE ON opening_cohort_supersession_receipts
      FOR EACH ROW EXECUTE FUNCTION opening_cohort_receipt_immutable();
  `);

  // The unit-side gate. Every predicate is re-proved here, so the database
  // refuses an arbitrary retirement even if a future writer attempts one.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_cohort_supersession_guard()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE
      receipt opening_cohort_supersession_receipts%ROWTYPE;
    BEGIN
      IF OLD.status::text = 'opening_superseded'
         AND NEW.status::text IS DISTINCT FROM 'opening_superseded' THEN
        RAISE EXCEPTION 'OPENING_COHORT_SUPERSEDED_TERMINAL';
      END IF;

      IF NEW.status::text IS DISTINCT FROM 'opening_superseded'
         OR OLD.status::text = 'opening_superseded' THEN
        RETURN NEW;
      END IF;

      IF OLD.status::text <> 'stowed'
         OR OLD.current_location_code IS NULL
         OR OLD.recount_line_id IS NULL
         OR OLD.source::text <> 'opening_inventory_reconcile'
         OR OLD.identity_unverified IS DISTINCT FROM false
         OR OLD.label_printed_at IS NOT NULL
         OR COALESCE(OLD.reprint_count, 0) <> 0
         OR OLD.held_placed_at IS NOT NULL
         OR OLD.quarantined_from_location IS NOT NULL
         OR OLD.quarantined_from_status IS NOT NULL THEN
        RAISE EXCEPTION 'OPENING_COHORT_MEMBER_NOT_SYSTEM_UNBOUND';
      END IF;

      IF NEW.current_location_code IS NOT NULL
         OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id
         OR NEW.recount_line_id IS DISTINCT FROM OLD.recount_line_id THEN
        RAISE EXCEPTION 'OPENING_COHORT_SUPERSESSION_SHAPE';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unit_label_issuances l
         WHERE l.shop_id = OLD.shop_id AND l.unit_id = OLD.id
      ) THEN
        RAISE EXCEPTION 'OPENING_COHORT_LABEL_ISSUED';
      END IF;

      SELECT * INTO receipt
        FROM opening_cohort_supersession_receipts r
       WHERE r.shop_id = OLD.shop_id
         AND r.lasyncro_variant_id = OLD.lasyncro_variant_id
         AND r.location_code = OLD.current_location_code
         AND OLD.id = ANY (r.cohort_unit_ids)
       LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'OPENING_COHORT_RECEIPT_REQUIRED';
      END IF;

      IF NOT (OLD.recount_line_id = ANY (receipt.origin_line_ids)) THEN
        RAISE EXCEPTION 'OPENING_COHORT_ORIGIN_MISMATCH';
      END IF;

      RETURN NEW;
    END$fn$;

    CREATE TRIGGER opening_cohort_supersession_guard_trg
      BEFORE UPDATE ON inventory_units
      FOR EACH ROW EXECUTE FUNCTION opening_cohort_supersession_guard();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // FORCE row-level security applies to the owning role too, and the migration
  // role cannot `SET row_security = off`. A guard running with no
  // `app.current_tenant` would therefore see an empty table and happily drop
  // immutable custody evidence. Lift FORCE inside this migration transaction so
  // the guard reads every tenant: a refusal rolls the change back with it.
  await knex.raw(`
    ALTER TABLE opening_cohort_supersession_receipts NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE opening_cohort_supersession_receipts DISABLE ROW LEVEL SECURITY;
  `);
  const used = await knex.raw(`
    SELECT EXISTS (SELECT 1 FROM opening_cohort_supersession_receipts) AS receipts,
           EXISTS (
             SELECT 1 FROM inventory_units WHERE status::text = 'opening_superseded'
           ) AS units
  `);
  const row = used.rows[0] ?? {};
  if (row.receipts || row.units) {
    throw new Error(
      '[MIGRATION_0273_DOWN_BLOCKED] Opening cohort supersession receipts or superseded units exist; rollback would discard immutable custody evidence'
    );
  }
  await knex.raw(`
    DROP TRIGGER IF EXISTS opening_cohort_supersession_guard_trg ON inventory_units;
    DROP FUNCTION IF EXISTS opening_cohort_supersession_guard();
    DROP TRIGGER IF EXISTS opening_cohort_receipt_immutable_trg ON opening_cohort_supersession_receipts;
    DROP FUNCTION IF EXISTS opening_cohort_receipt_immutable();
    DROP TABLE IF EXISTS opening_cohort_supersession_receipts;
  `);
  // The 'opening_superseded' enum label is intentionally retained: PostgreSQL
  // cannot drop an enum value, and no row can carry it past the guard above.
}
