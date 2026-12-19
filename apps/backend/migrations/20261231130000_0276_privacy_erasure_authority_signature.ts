import type { Knex } from 'knex';

/**
 * SF-PRIVACY-AUTHORITY-SIGNATURE-001
 *
 * Migration 0275 calls privacy_erasure_active(OLD.shop_id), but 0266 defines
 * privacy_erasure_active(text). PostgreSQL does not implicitly cast integer to
 * text here. The erasure helper compares the tenant text exactly against
 * erasing_tenant::text, so 0276 passes the integer shop identity through its
 * canonical decimal-text representation.
 *
 * This is a forward correction for databases where 0275 is already applied.
 * Fresh databases receive the same result because 0276 runs after 0275.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_cohort_receipt_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP = 'DELETE'
         AND public.privacy_erasure_active(OLD.shop_id::text) THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'OPENING_COHORT_RECEIPT_IMMUTABLE';
    END$fn$;
  `);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_identity_capture_seal_only()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP = 'DELETE'
         AND public.privacy_erasure_active(OLD.shop_id::text) THEN
        RETURN OLD;
      END IF;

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
      IF EXISTS (
        SELECT 1 FROM opening_supplement_identity_scans s
         WHERE s.shop_id = OLD.shop_id
           AND NOT (s.unit_id = ANY (NEW.frozen_unit_ids))
      ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_FROZEN_SET_MISMATCH';
      END IF;
      RETURN NEW;
    END$fn$;
  `);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_identity_scan_append_only()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE
      capture opening_supplement_identity_captures%ROWTYPE;
    BEGIN
      IF TG_OP = 'DELETE'
         AND public.privacy_erasure_active(OLD.shop_id::text) THEN
        RETURN OLD;
      END IF;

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
  `);
}

export async function down(knex: Knex): Promise<void> {
  // The 0276 rollback cannot safely restore the known-broken integer-call
  // behavior. Keep the corrected trigger definitions while rolling back only
  // the migration ledger entry.
  await up(knex);
}
