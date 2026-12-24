import type { Knex } from 'knex';

/**
 * 0288 — D6 (GH-1391): let an ordinary count settle an open stock review of unit-tracked stock, and let a merchant
 * close a held Shopify correction by a matching, read-only Shopify check. Extends 0239 and 0273–0279; adds no table.
 *
 *   opening_cohort_supersession_receipts, opening_supplement_identity_captures
 *       supplements_task_id may be NULL. NULL means the evidence belongs to an ordinary cycle count, which is accepted
 *       only while the product has an open stock review (review_count_evidence_guard).
 *   opening_cohort_supersession_receipts.explained_quantity
 *       unit records above the stock of the bin that automatic fulfillment deductions explain.
 *   inventory_units guards
 *       An opening correction is checked exactly as before. For a count under review: whole-set replacement also accepts
 *       a unit whose identity a recorded quantity pick at that bin left unverified; exact-scan retirement also accepts
 *       received units, and requires the sealed scan to equal the counted quantity.
 *   shopify_recount_correction_syncs 'reconciled'
 *       Terminal and immutable: Shopify was read and already agreed, so the correction is never published. Reached only
 *       from a correction never sent, after the product's stock reviews are settled.
 *
 * DOWN refuses while any evidence of these kinds exists, in any shop.
 */
export const config = { transaction: true };

const STOCK_REVIEW_TYPES = `'fulfillment_location_ambiguous', 'fulfillment_location_not_found', 'fulfillment_after_stock_count',
  'fulfillment_partial_allocation', 'fulfillment_cancelled_after_removal', 'refulfilled_after_reconciliation'`;
const SYNC_STATUSES = `'held_no_baseline', 'pending', 'blocked_mapping', 'blocked_credential', 'dispatching', 'ambiguous',
  'succeeded', 'rejected', 'held_expired'`;
const EVIDENCE_TABLES = ['opening_cohort_supersession_receipts', 'opening_supplement_identity_captures'];

const RECONCILED_RULES = {
  terminal: `
        IF OLD.status = 'reconciled' THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_RECONCILED_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;`,
  transition: `
            WHEN NEW.status = 'reconciled' THEN
              OLD.first_dispatched_at IS NULL AND OLD.lease_token IS NULL
              AND (OLD.status = 'pending' OR (OLD.status = 'held_no_baseline' AND OLD.hold_reason = 'FULFILLMENT_REVIEW'))
              AND EXISTS (SELECT 1 FROM inventory_reconciliation_conflicts c
                           WHERE c.shop_id = OLD.shop_id AND c.lasyncro_variant_id = OLD.lasyncro_variant_id
                             AND c.conflict_type IN (${STOCK_REVIEW_TYPES}) AND c.status = 'resolved')
              AND NOT EXISTS (SELECT 1 FROM inventory_reconciliation_conflicts c
                           WHERE c.shop_id = OLD.shop_id AND c.lasyncro_variant_id = OLD.lasyncro_variant_id
                             AND c.conflict_type IN (${STOCK_REVIEW_TYPES}) AND c.status = 'open')`,
};

/** The 0239 function, with the reconciled rules or without them (rollback). */
const syncGuard = (rules: { terminal: string; transition: string }) => `
    CREATE OR REPLACE FUNCTION enforce_shopify_recount_correction_sync()
    RETURNS trigger AS $$
    DECLARE
      allowed boolean;
    BEGIN
      IF TG_OP = 'UPDATE' THEN${rules.terminal}
        IF NEW.shop_id <> OLD.shop_id
           OR NEW.correction_movement_id <> OLD.correction_movement_id
           OR NEW.recount_line_id <> OLD.recount_line_id
           OR NEW.lasyncro_variant_id <> OLD.lasyncro_variant_id
           OR NEW.location_code <> OLD.location_code
           OR NEW.quantity_delta <> OLD.quantity_delta
           OR NEW.idempotency_key <> OLD.idempotency_key
           OR NEW.reference_document_uri <> OLD.reference_document_uri
           OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_IDENTITY_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.request_payload_sha256 IS NOT NULL AND (
             NEW.request_payload_sha256 IS DISTINCT FROM OLD.request_payload_sha256
             OR NEW.request_inventory_item_gid IS DISTINCT FROM OLD.request_inventory_item_gid
             OR NEW.request_location_gid IS DISTINCT FROM OLD.request_location_gid
             OR NEW.request_frozen_at IS DISTINCT FROM OLD.request_frozen_at) THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_REQUEST_FROZEN' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.first_dispatched_at IS NOT NULL
           AND NEW.first_dispatched_at IS DISTINCT FROM OLD.first_dispatched_at THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_FIRST_DISPATCH_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.baseline_generation_id IS NOT NULL
           AND NEW.baseline_generation_id IS DISTINCT FROM OLD.baseline_generation_id THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_BASELINE_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;

        IF NEW.status <> OLD.status THEN
          allowed := CASE${rules.transition}
            -- Clarification 2: a held correction is never published automatically.
            WHEN OLD.status = 'held_no_baseline' THEN
              session_user <> 'sf_app' AND NEW.status IN ('pending', 'rejected')
            WHEN OLD.status = 'pending' THEN
              NEW.status IN ('dispatching', 'blocked_mapping', 'blocked_credential')
            WHEN OLD.status IN ('blocked_mapping', 'blocked_credential') THEN
              NEW.status IN ('pending', 'blocked_mapping', 'blocked_credential')
            WHEN OLD.status = 'dispatching' THEN
              NEW.status IN ('succeeded', 'rejected', 'ambiguous')
            WHEN OLD.status = 'ambiguous' THEN
              NEW.status IN ('dispatching', 'held_expired', 'succeeded', 'rejected')
            WHEN OLD.status = 'held_expired' THEN
              session_user <> 'sf_app' AND NEW.status IN ('succeeded', 'rejected')
            ELSE false
          END;
          IF NOT allowed THEN
            RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_TRANSITION_INVALID: % -> %', OLD.status, NEW.status USING ERRCODE = 'P0001';
          END IF;
        END IF;

        IF OLD.status = 'ambiguous' AND NEW.status = 'dispatching'
           AND now() >= OLD.first_dispatched_at + interval '23 hours' THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_RETRY_WINDOW_EXPIRED' USING ERRCODE = 'P0001';
        END IF;
      ELSE
        IF NEW.status NOT IN ('held_no_baseline', 'pending') THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_INITIAL_STATUS_INVALID: %', NEW.status USING ERRCODE = 'P0001';
        END IF;
        IF NOT EXISTS (
          SELECT 1
            FROM inventory_movements m
           WHERE m.shop_id = NEW.shop_id
             AND m.lasyncro_inventory_movement_id = NEW.correction_movement_id
             AND m.movement_type::text = 'reconciliation_correction'
             AND m.reference_type = 'recount_line'
             AND m.reference_id = NEW.recount_line_id
             AND m.triggered_by = 'inventory_recount'
             AND m.quantity_delta = NEW.quantity_delta
             AND m.lasyncro_variant_id = NEW.lasyncro_variant_id
             AND m.location_code = NEW.location_code
        ) THEN
          RAISE EXCEPTION 'RECOUNT_CORRECTION_SYNC_MOVEMENT_INVALID: %', NEW.correction_movement_id USING ERRCODE = 'P0001';
        END IF;
      END IF;

      NEW.updated_at := now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;`;

export async function up(knex: Knex): Promise<void> {
  for (const table of EVIDENCE_TABLES) {
    await knex.raw(`ALTER TABLE public.${table} ALTER COLUMN supplements_task_id DROP NOT NULL`);
  }
  await knex.raw(`
    ALTER TABLE public.opening_cohort_supersession_receipts
      ADD COLUMN explained_quantity integer NOT NULL DEFAULT 0,
      ADD CONSTRAINT opening_cohort_receipts_explained CHECK (
        explained_quantity >= 0 AND (explained_quantity = 0 OR supplements_task_id IS NULL));

    CREATE FUNCTION review_count_evidence_guard()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.supplements_task_id IS NOT NULL THEN
        RETURN NEW;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM inventory_recount_lines l
          JOIN inventory_recount_tasks t ON t.shop_id = l.shop_id AND t.recount_task_id = l.recount_task_id
         WHERE l.shop_id = NEW.shop_id AND l.recount_line_id = NEW.recount_line_id
           AND l.recount_task_id = NEW.recount_task_id AND l.lasyncro_variant_id = NEW.lasyncro_variant_id
           AND l.location_code = NEW.location_code AND t.purpose = 'cycle_count'
           AND t.status::text = ANY (CASE TG_TABLE_NAME
                 WHEN 'opening_supplement_identity_captures' THEN ARRAY['claimed', 'counting']
                 ELSE ARRAY['manual_review'] END)
      ) THEN
        RAISE EXCEPTION 'REVIEW_COUNT_LINE_INVALID';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM inventory_reconciliation_conflicts c
         WHERE c.shop_id = NEW.shop_id AND c.lasyncro_variant_id = NEW.lasyncro_variant_id
           AND c.status = 'open' AND c.conflict_type IN (${STOCK_REVIEW_TYPES})
      ) THEN
        RAISE EXCEPTION 'REVIEW_COUNT_WITHOUT_OPEN_REVIEW';
      END IF;
      RETURN NEW;
    END$fn$;
  `);
  for (const table of EVIDENCE_TABLES) {
    await knex.raw(`CREATE TRIGGER review_count_evidence_guard_trg BEFORE INSERT ON public.${table}
      FOR EACH ROW EXECUTE FUNCTION review_count_evidence_guard()`);
  }

  // 0273, plus the one relaxation for a count under review.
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
         OR OLD.label_printed_at IS NOT NULL
         OR COALESCE(OLD.reprint_count, 0) <> 0
         OR OLD.held_placed_at IS NOT NULL
         OR OLD.quarantined_from_location IS NOT NULL
         OR OLD.quarantined_from_status IS NOT NULL
         -- Unverified only because a quantity was picked at this bin, and only for a count under review.
         OR (OLD.identity_unverified IS DISTINCT FROM false AND NOT (
           EXISTS (SELECT 1 FROM opening_cohort_supersession_receipts r
                    WHERE r.shop_id = OLD.shop_id AND r.supplements_task_id IS NULL
                      AND r.location_code = OLD.current_location_code AND OLD.id = ANY (r.cohort_unit_ids))
           AND EXISTS (SELECT 1 FROM pick_scan_unit_settlement s
                         JOIN inventory_units u ON u.shop_id = s.shop_id AND u.lasyncro_unit_id = s.lasyncro_unit_id
                        WHERE s.shop_id = OLD.shop_id AND s.origin_location_code = OLD.current_location_code
                          AND u.lasyncro_variant_id = OLD.lasyncro_variant_id))) THEN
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
  `);

  // 0279, plus the count under review. A capture of a count has authority only until that count is committed, and an
  // opening correction still being counted comes before anything already committed.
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

      SELECT c.* INTO capture
        FROM opening_supplement_identity_captures c
        JOIN inventory_recount_tasks task
          ON task.shop_id = c.shop_id AND task.recount_task_id = c.recount_task_id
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
         AND (c.supplements_task_id IS NOT NULL OR task.status::text = 'manual_review')
       ORDER BY (task.status::text = 'committed'), c.opened_at DESC
       LIMIT 1;

      -- Custody must be clean. A label, unlike custody, is EXPECTED here: it is
      -- what made exhaustive identity capture necessary in the first place.
      IF OLD.status::text <> 'stowed'
         OR OLD.current_location_code IS NULL
         OR OLD.held_placed_at IS NOT NULL
         OR OLD.quarantined_from_location IS NOT NULL
         OR OLD.quarantined_from_status IS NOT NULL
         OR ((capture.recount_line_id IS NULL OR capture.supplements_task_id IS NOT NULL) AND (
              OLD.recount_line_id IS NULL
              OR OLD.source::text <> 'opening_inventory_reconcile'
              OR OLD.identity_unverified IS DISTINCT FROM false)) THEN
        -- A received unit with no authoritative scan at all is refused for the missing scan.
        IF capture.recount_line_id IS NULL AND OLD.status::text = 'stowed' AND OLD.receive_job_line_id IS NOT NULL THEN
          RAISE EXCEPTION 'OPENING_SCAN_CAPTURE_REQUIRED';
        END IF;
        RAISE EXCEPTION 'OPENING_SCAN_MEMBER_NOT_RETIREABLE';
      END IF;

      IF NEW.current_location_code IS NOT NULL
         OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id
         OR NEW.recount_line_id IS DISTINCT FROM OLD.recount_line_id
         OR NEW.receive_job_line_id IS DISTINCT FROM OLD.receive_job_line_id THEN
        RAISE EXCEPTION 'OPENING_SCAN_RETIREMENT_SHAPE';
      END IF;

      IF capture.recount_line_id IS NULL THEN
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

      IF NOT (COALESCE(OLD.recount_line_id, OLD.receive_job_line_id) = ANY (capture.origin_line_ids)) THEN
        RAISE EXCEPTION 'OPENING_SCAN_ORIGIN_MISMATCH';
      END IF;

      -- An unscanned unit is absent only when everything counted was scanned.
      IF capture.supplements_task_id IS NULL AND (
           SELECT COUNT(*) FROM opening_supplement_identity_scans s
            WHERE s.shop_id = capture.shop_id AND s.recount_line_id = capture.recount_line_id
         ) IS DISTINCT FROM (
           SELECT l.counted_quantity::bigint FROM inventory_recount_lines l
            WHERE l.shop_id = capture.shop_id AND l.recount_line_id = capture.recount_line_id
         ) THEN
        RAISE EXCEPTION 'OPENING_SCAN_INCOMPLETE';
      END IF;

      RETURN NEW;
    END$fn$;
  `);

  await knex.raw(`
    ALTER TABLE public.shopify_recount_correction_syncs
      ADD COLUMN reconciled_at timestamptz NULL,
      ADD COLUMN reconciled_by integer NULL,
      ADD COLUMN reconciled_shopify_quantity integer NULL,
      ADD COLUMN reconciled_expected_quantity integer NULL,
      DROP CONSTRAINT shopify_recount_correction_syncs_status,
      DROP CONSTRAINT shopify_recount_correction_syncs_baseline_required,
      ADD CONSTRAINT shopify_recount_correction_syncs_status CHECK (status IN (${SYNC_STATUSES}, 'reconciled')),
      ADD CONSTRAINT shopify_recount_correction_syncs_baseline_required CHECK (
        status IN ('held_no_baseline', 'reconciled') OR baseline_generation_id IS NOT NULL),
      ADD CONSTRAINT shopify_recount_correction_syncs_reconciled CHECK (
        CASE WHEN status = 'reconciled'
          THEN num_nonnulls(reconciled_at, reconciled_by, reconciled_shopify_quantity, reconciled_expected_quantity) = 4
               AND reconciled_shopify_quantity = reconciled_expected_quantity AND first_dispatched_at IS NULL
          ELSE num_nonnulls(reconciled_at, reconciled_by, reconciled_shopify_quantity, reconciled_expected_quantity) = 0
        END);
  `);
  await knex.raw(syncGuard(RECONCILED_RULES));
}

export async function down(knex: Knex): Promise<void> {
  // FORCE row-level security also hides other shops' rows from the owning role. Lifted inside this transaction, so a
  // refusal restores it.
  const tables = [...EVIDENCE_TABLES, 'shopify_recount_correction_syncs', 'inventory_units'];
  for (const table of tables) {
    await knex.raw(`LOCK TABLE public.${table} IN ACCESS EXCLUSIVE MODE`);
    await knex.raw(`ALTER TABLE public.${table} NO FORCE ROW LEVEL SECURITY`);
  }
  const used = await knex.raw(`
    SELECT EXISTS (SELECT 1 FROM opening_cohort_supersession_receipts WHERE supplements_task_id IS NULL)
        OR EXISTS (SELECT 1 FROM opening_supplement_identity_captures WHERE supplements_task_id IS NULL)
        OR EXISTS (SELECT 1 FROM inventory_units
                    WHERE status::text = 'opening_scan_retired' AND receive_job_line_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM shopify_recount_correction_syncs WHERE status = 'reconciled') AS blocked
  `);
  if (used.rows[0]?.blocked) {
    throw new Error('[MIGRATION_0288_DOWN_BLOCKED] Counts have settled reviews or Shopify corrections with this evidence; rollback would discard it');
  }
  for (const table of tables) await knex.raw(`ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY`);

  await knex.raw(syncGuard({ terminal: '', transition: '' }));
  await knex.raw(`
    ALTER TABLE public.shopify_recount_correction_syncs
      DROP CONSTRAINT shopify_recount_correction_syncs_reconciled,
      DROP CONSTRAINT shopify_recount_correction_syncs_status,
      DROP CONSTRAINT shopify_recount_correction_syncs_baseline_required,
      ADD CONSTRAINT shopify_recount_correction_syncs_status CHECK (status IN (${SYNC_STATUSES})),
      ADD CONSTRAINT shopify_recount_correction_syncs_baseline_required CHECK (
        status = 'held_no_baseline' OR baseline_generation_id IS NOT NULL),
      DROP COLUMN reconciled_at, DROP COLUMN reconciled_by,
      DROP COLUMN reconciled_shopify_quantity, DROP COLUMN reconciled_expected_quantity;
  `);
  // The unit guards stay, as 0278 and 0279 keep theirs: with no such evidence possible, their added branches cannot run.
  for (const table of EVIDENCE_TABLES) {
    await knex.raw(`DROP TRIGGER review_count_evidence_guard_trg ON public.${table}`);
    await knex.raw(`ALTER TABLE public.${table} ALTER COLUMN supplements_task_id SET NOT NULL`);
  }
  await knex.raw(`
    DROP FUNCTION review_count_evidence_guard();
    ALTER TABLE public.opening_cohort_supersession_receipts
      DROP CONSTRAINT opening_cohort_receipts_explained, DROP COLUMN explained_quantity;
  `);
}
