import type { Knex } from 'knex';

/**
 * GH-1372 REC-03 — retire against the current correction's capture.
 *
 * 0274 took any sealed capture that froze the unit. An earlier scan that saw
 * the unit then refused its retirement by a later count of the same bin. The
 * authoritative capture is now selected by correction and recount lineage.
 * Every other protection of the 0274 guard is unchanged.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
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
         -- Only the capture of the correction now being settled has authority:
         -- its line was not counted again, and no later correction supplements
         -- its task. Earlier captures stay as history.
         AND NOT EXISTS (
           SELECT 1 FROM inventory_recount_lines l
            WHERE l.shop_id = c.shop_id
              AND l.recount_of_line_id = c.recount_line_id)
         AND NOT EXISTS (
           SELECT 1 FROM inventory_recount_tasks t
            WHERE t.shop_id = c.shop_id
              AND t.supplements_task_id = c.recount_task_id)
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
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Keep the corrected function, as 0278 does: rollback removes only the
  // migration ledger entry and never restores a known fault.
  await up(knex);
}
