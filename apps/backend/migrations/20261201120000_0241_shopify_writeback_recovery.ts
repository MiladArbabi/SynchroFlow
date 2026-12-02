import type { Knex } from 'knex';

/**
 * 0241 — SF-PACK-B2-1 independent-review H1: durable Shopify writeback intent and evidence-based recovery.
 *
 * 0240 made an attempt durable only immediately before the Shopify call, after the shipment had committed. A process
 * exit in between lost the writeback silently; a 'pending' row orphaned by a crash and every 'uncertain' row were
 * terminal with no resolution path, blocking the order forever. 0240 itself is NOT modified.
 *
 * Lifecycle after 0241 (database-enforced by the replaced guard):
 *
 *   (insert) queued   — written in the SAME transaction as the warehouse 'shipped' transition: intent is durable
 *                       exactly when the shipment is. Nothing has been sent.
 *   (insert) pending  — direct attempts (0240 behaviour, unchanged).
 *   queued   → pending                  claimed by the executor (short transaction) immediately before the call
 *   queued   → skipped                  Shopify's open scope did not match exactly; nothing was sent
 *   pending  → succeeded | failed | uncertain        (0240, unchanged; a stale pending is moved to uncertain)
 *   uncertain → reconciled_created      Shopify evidence: exactly one matching fulfillment created after the attempt
 *   uncertain → reconciled_not_created  Shopify evidence: nothing created and the expected quantities still open
 *   uncertain → acknowledged            explicit owner/admin resolution (user + note recorded); never re-sent
 *
 * Every other transition is refused. Only reconciled_not_created and failed/skipped release the order for a NEW
 * attempt; succeeded, reconciled_created and acknowledged block every further automatic attempt. The partial unique
 * index now covers queued, pending and uncertain (at most one unresolved attempt per order).
 *
 * Cross-tenant discovery for the recovery sweep uses a SECURITY DEFINER locator returning (attempt_id, shop_id)
 * only — the 0137/0182 posture. All reads and writes of the rows stay tenant-scoped under FORCE RLS.
 *
 * Additive; no backfill; existing rows keep their states. down() is guarded: it refuses while any row uses a
 * 0241-only state or column value.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE shopify_fulfillment_writebacks
      ADD COLUMN claimed_at timestamptz NULL,
      ADD COLUMN resolution_source varchar(16) NULL
        CHECK (resolution_source IS NULL OR resolution_source IN ('evidence', 'operator', 'recovery')),
      ADD COLUMN resolved_by_user_id integer NULL,
      ADD COLUMN resolution_note text NULL,
      ADD COLUMN resolution_evidence jsonb NULL;

    -- 0240 sized state for its four values (varchar(16)); 'reconciled_not_created' needs 22.
    ALTER TABLE shopify_fulfillment_writebacks ALTER COLUMN state TYPE varchar(32);
    ALTER TABLE shopify_fulfillment_writebacks DROP CONSTRAINT shopify_fulfillment_writebacks_state_check;
    ALTER TABLE shopify_fulfillment_writebacks ADD CONSTRAINT shopify_fulfillment_writebacks_state_check
      CHECK (state IN ('queued', 'pending', 'succeeded', 'failed', 'uncertain', 'skipped',
                       'reconciled_created', 'reconciled_not_created', 'acknowledged'));

    ALTER TABLE shopify_fulfillment_writebacks ADD CONSTRAINT shopify_fulfillment_writebacks_reconciled_has_id
      CHECK (state <> 'reconciled_created' OR shopify_fulfillment_id IS NOT NULL);
    ALTER TABLE shopify_fulfillment_writebacks ADD CONSTRAINT shopify_fulfillment_writebacks_operator_attributed
      CHECK (state <> 'acknowledged' OR (resolved_by_user_id IS NOT NULL AND resolution_note IS NOT NULL
                                         AND length(btrim(resolution_note)) > 0));

    DROP INDEX shopify_fulfillment_writebacks_one_unresolved_uq;
    CREATE UNIQUE INDEX shopify_fulfillment_writebacks_one_unresolved_uq
      ON shopify_fulfillment_writebacks (shop_id, lasyncro_order_id)
      WHERE state IN ('queued', 'pending', 'uncertain');

    CREATE OR REPLACE FUNCTION guard_shopify_fulfillment_writebacks()
    RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE
      legal boolean;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks rows cannot be deleted';
      END IF;

      IF TG_OP = 'INSERT' THEN
        IF NEW.state NOT IN ('queued', 'pending') OR NEW.shopify_fulfillment_id IS NOT NULL
           OR NEW.resolved_at IS NOT NULL OR NEW.resolution_source IS NOT NULL
           OR NEW.resolved_by_user_id IS NOT NULL OR NEW.resolution_evidence IS NOT NULL THEN
          RAISE EXCEPTION 'shopify_fulfillment_writebacks: attempts start pending and unresolved';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.request IS DISTINCT FROM OLD.request
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: identity is immutable';
      END IF;

      legal := (OLD.state = 'queued'    AND NEW.state IN ('pending', 'skipped'))
            OR (OLD.state = 'pending'   AND NEW.state IN ('succeeded', 'failed', 'uncertain'))
            OR (OLD.state = 'uncertain' AND NEW.state IN ('reconciled_created', 'reconciled_not_created', 'acknowledged'));
      IF NOT legal THEN
        IF OLD.state IN ('queued', 'pending', 'uncertain') THEN
          RAISE EXCEPTION 'shopify_fulfillment_writebacks: illegal transition % -> %', OLD.state, NEW.state;
        END IF;
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: % attempt is terminal', OLD.state;
      END IF;

      -- A Shopify fulfillment id is set once, only by a success or by evidence that the fulfillment exists.
      IF NEW.shopify_fulfillment_id IS DISTINCT FROM OLD.shopify_fulfillment_id
         AND NEW.state NOT IN ('succeeded', 'reconciled_created') THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: only a succeeded attempt carries a fulfillment id';
      END IF;

      -- Only the operator path may resolve to acknowledged, and only it may carry an operator identity.
      IF NEW.state = 'acknowledged' AND NEW.resolution_source IS DISTINCT FROM 'operator' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: acknowledged requires an operator resolution';
      END IF;
      IF NEW.state IN ('reconciled_created', 'reconciled_not_created')
         AND NEW.resolution_source IS DISTINCT FROM 'evidence' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: reconciliation requires Shopify evidence';
      END IF;
      IF NEW.state IN ('reconciled_created', 'reconciled_not_created') AND NEW.resolution_evidence IS NULL THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: reconciliation requires Shopify evidence';
      END IF;

      IF NEW.state = 'pending' THEN
        NEW.claimed_at := now();
      ELSE
        NEW.resolved_at := COALESCE(NEW.resolved_at, now());
      END IF;
      RETURN NEW;
    END;
    $body$;

    REVOKE ALL ON shopify_fulfillment_writebacks FROM sf_app;
    GRANT SELECT, INSERT ON shopify_fulfillment_writebacks TO sf_app;
    GRANT UPDATE (state, shopify_fulfillment_id, outcome_detail, resolved_at, claimed_at,
                  resolution_source, resolved_by_user_id, resolution_note, resolution_evidence)
      ON shopify_fulfillment_writebacks TO sf_app;

    CREATE INDEX shopify_fulfillment_writebacks_unresolved_age_idx
      ON shopify_fulfillment_writebacks (state, created_at)
      WHERE state IN ('queued', 'pending', 'uncertain');

    -- Cross-tenant discovery ONLY (attempt id + shop id); the sweep re-reads each row under its tenant.
    CREATE FUNCTION public.list_unresolved_shopify_writebacks()
    RETURNS TABLE (attempt_id uuid, shop_id integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
      SELECT w.attempt_id, w.shop_id
      FROM public.shopify_fulfillment_writebacks AS w
      WHERE w.state IN ('queued', 'pending', 'uncertain')
      ORDER BY w.created_at
      LIMIT 500
    $$;
    REVOKE ALL ON FUNCTION public.list_unresolved_shopify_writebacks() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.list_unresolved_shopify_writebacks() TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE shopify_fulfillment_writebacks NO FORCE ROW LEVEL SECURITY;

    DO $body$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM shopify_fulfillment_writebacks
        WHERE state NOT IN ('pending', 'succeeded', 'failed', 'uncertain')
           OR claimed_at IS NOT NULL OR resolution_source IS NOT NULL
      ) THEN
        RAISE EXCEPTION '0241 rollback blocked: recovery-lifecycle writeback attempts exist';
      END IF;
    END;
    $body$;

    ALTER TABLE shopify_fulfillment_writebacks FORCE ROW LEVEL SECURITY;

    DROP FUNCTION public.list_unresolved_shopify_writebacks();
    DROP INDEX shopify_fulfillment_writebacks_unresolved_age_idx;

    DROP INDEX shopify_fulfillment_writebacks_one_unresolved_uq;
    CREATE UNIQUE INDEX shopify_fulfillment_writebacks_one_unresolved_uq
      ON shopify_fulfillment_writebacks (shop_id, lasyncro_order_id)
      WHERE state IN ('pending', 'uncertain');

    ALTER TABLE shopify_fulfillment_writebacks DROP CONSTRAINT shopify_fulfillment_writebacks_operator_attributed;
    ALTER TABLE shopify_fulfillment_writebacks DROP CONSTRAINT shopify_fulfillment_writebacks_reconciled_has_id;
    ALTER TABLE shopify_fulfillment_writebacks DROP CONSTRAINT shopify_fulfillment_writebacks_state_check;
    ALTER TABLE shopify_fulfillment_writebacks ADD CONSTRAINT shopify_fulfillment_writebacks_state_check
      CHECK (state IN ('pending', 'succeeded', 'failed', 'uncertain'));
    ALTER TABLE shopify_fulfillment_writebacks ALTER COLUMN state TYPE varchar(16);

    CREATE OR REPLACE FUNCTION guard_shopify_fulfillment_writebacks()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks rows cannot be deleted';
      END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'pending' OR NEW.shopify_fulfillment_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
          RAISE EXCEPTION 'shopify_fulfillment_writebacks: attempts start pending and unresolved';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.request IS DISTINCT FROM OLD.request
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: identity is immutable';
      END IF;
      IF OLD.state <> 'pending' THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: % attempt is terminal', OLD.state;
      END IF;
      IF NEW.state NOT IN ('succeeded', 'failed', 'uncertain') THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: illegal transition pending -> %', NEW.state;
      END IF;
      IF NEW.state <> 'succeeded' AND NEW.shopify_fulfillment_id IS NOT NULL THEN
        RAISE EXCEPTION 'shopify_fulfillment_writebacks: only a succeeded attempt carries a fulfillment id';
      END IF;
      NEW.resolved_at := COALESCE(NEW.resolved_at, now());
      RETURN NEW;
    END;
    $fn$;

    REVOKE ALL ON shopify_fulfillment_writebacks FROM sf_app;
    GRANT SELECT, INSERT ON shopify_fulfillment_writebacks TO sf_app;
    GRANT UPDATE (state, shopify_fulfillment_id, outcome_detail, resolved_at)
      ON shopify_fulfillment_writebacks TO sf_app;

    ALTER TABLE shopify_fulfillment_writebacks
      DROP COLUMN resolution_evidence,
      DROP COLUMN resolution_note,
      DROP COLUMN resolved_by_user_id,
      DROP COLUMN resolution_source,
      DROP COLUMN claimed_at;
  `);
}
