import type { Knex } from 'knex';

/**
 * GH-1076 privacy erasure evolution for L2 tables.
 *
 * 0266 established the privacy executor's tenant-scoped DELETE contract.
 * Tables added after 0266 must be enrolled explicitly; this migration grants
 * only DELETE and shop_id SELECT, adds matching RLS policies, and allows the
 * immutable opening-cohort and identity-capture triggers to admit erasure
 * deletes inside the 0266 erasure session. Normal application deletes remain
 * immutable.
 */
export const config = { transaction: true };

const ERASURE_TABLES = [
  'shop_founder_identity',
  'auth_session_cutoffs',
  'shopify_session_handoffs',
  'shopify_webhook_registration_recoveries',
  'opening_cohort_supersession_receipts',
  'opening_supplement_identity_captures',
  'opening_supplement_identity_scans',
] as const;

export async function up(knex: Knex): Promise<void> {
  for (const table of ERASURE_TABLES) {
    await knex.raw(`
      REVOKE ALL ON public.${table} FROM sf_privacy_executor;
      GRANT DELETE ON public.${table} TO sf_privacy_executor;
      GRANT SELECT (shop_id) ON public.${table} TO sf_privacy_executor;
      DROP POLICY IF EXISTS privacy_erasure_select ON public.${table};
      DROP POLICY IF EXISTS privacy_erasure_delete ON public.${table};
      CREATE POLICY privacy_erasure_select
        ON public.${table} FOR SELECT TO sf_privacy_executor
        USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
      CREATE POLICY privacy_erasure_delete
        ON public.${table} FOR DELETE TO sf_privacy_executor
        USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    `);
  }

  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_cohort_receipt_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP = 'DELETE'
         AND public.privacy_erasure_active(OLD.shop_id) THEN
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
         AND public.privacy_erasure_active(OLD.shop_id) THEN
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

  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_identity_scan_append_only()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE
      capture opening_supplement_identity_captures%ROWTYPE;
    BEGIN
      IF TG_OP = 'DELETE'
         AND public.privacy_erasure_active(OLD.shop_id) THEN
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
  await knex.raw(`
    CREATE OR REPLACE FUNCTION opening_cohort_receipt_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      RAISE EXCEPTION 'OPENING_COHORT_RECEIPT_IMMUTABLE';
    END$fn$;
  `);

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

  // Restore the capture function to its pre-0275 seal-only shape.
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

  for (const table of ERASURE_TABLES) {
    await knex.raw(`
      DROP POLICY IF EXISTS privacy_erasure_select ON public.${table};
      DROP POLICY IF EXISTS privacy_erasure_delete ON public.${table};
      REVOKE DELETE ON public.${table} FROM sf_privacy_executor;
      REVOKE SELECT (shop_id) ON public.${table} FROM sf_privacy_executor;
    `);
  }
}
