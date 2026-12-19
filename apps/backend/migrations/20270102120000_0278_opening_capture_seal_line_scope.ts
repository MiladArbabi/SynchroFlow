import type { Knex } from 'knex';

/**
 * GH-1372 — seal each identity capture against its own line's scans.
 *
 * 0276 corrected the privacy authority signature but also dropped the
 * recount_line_id predicate from the frozen-set check, so scans on any other
 * line in the shop refused a seal. This restores the 0274 line scope and keeps
 * the 0276 signature. 0276 stays unchanged because it is already applied.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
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
           AND s.recount_line_id = OLD.recount_line_id
           AND NOT (s.unit_id = ANY (NEW.frozen_unit_ids))
      ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_FROZEN_SET_MISMATCH';
      END IF;
      RETURN NEW;
    END$fn$;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Keep the corrected function, as 0276 does: rollback removes only the
  // migration ledger entry and never restores a known fault.
  await up(knex);
}
