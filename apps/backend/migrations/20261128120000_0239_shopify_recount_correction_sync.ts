import type { Knex } from 'knex';

/** SF-SCAN-ACT-01 RC04-A (OD1) — durable Shopify publication intent for
 * committed recount corrections. Sibling of 0228 (I4); it cannot reuse
 * shopify_recovery_inventory_syncs, whose triggers admit only I3 +1
 * receive_recovery credits.
 *
 *   shopify_recount_correction_syncs
 *     one row per committed reconciliation_correction written by
 *     commitRecount, inserted in the SAME transaction as the movement.
 *     The insert trigger proves the exact ledger row (movement type, recount
 *     line reference, trigger, signed delta, variant, location). Identity,
 *     idempotency key, reference URI and frozen request are write-once; status
 *     transitions and the 23-hour automatic retry cutoff mirror 0228.
 *     held_no_baseline is never left by the application role: a correction
 *     whose inclusion in the Shopify cutover baseline cannot be proven is
 *     never published or skipped automatically (RC04-A clarification 2).
 *
 * RC04-A writes intent only. No dispatcher exists yet (RC04-B).
 */

const SYNC_STATUSES = [
  'held_no_baseline',
  'pending',
  'blocked_mapping',
  'blocked_credential',
  'dispatching',
  'ambiguous',
  'succeeded',
  'rejected',
  'held_expired',
] as const;

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE shopify_recount_correction_syncs (
      shop_id integer NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
      correction_movement_id uuid NOT NULL,
      recount_line_id uuid NOT NULL,
      lasyncro_variant_id uuid NOT NULL,
      location_code varchar(255) NOT NULL,
      quantity_delta integer NOT NULL,
      idempotency_key text NOT NULL,
      reference_document_uri text NOT NULL,
      status text NOT NULL,
      hold_reason text NULL,
      baseline_generation_id uuid NULL,
      request_inventory_item_gid text NULL,
      request_location_gid text NULL,
      request_payload_sha256 text NULL,
      request_frozen_at timestamptz NULL,
      first_dispatched_at timestamptz NULL,
      last_attempt_at timestamptz NULL,
      attempt_count integer NOT NULL DEFAULT 0,
      lease_token uuid NULL,
      lease_expires_at timestamptz NULL,
      provider_adjustment_group_gid text NULL,
      last_error text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, correction_movement_id),
      CONSTRAINT shopify_recount_correction_syncs_line_unique UNIQUE (shop_id, recount_line_id),
      CONSTRAINT shopify_recount_correction_syncs_key_unique UNIQUE (shop_id, idempotency_key),
      CONSTRAINT shopify_recount_correction_syncs_delta_nonzero CHECK (quantity_delta <> 0),
      CONSTRAINT shopify_recount_correction_syncs_status CHECK (status IN (${sqlList(SYNC_STATUSES)})),
      CONSTRAINT shopify_recount_correction_syncs_request_shape CHECK (
        (request_inventory_item_gid IS NULL) = (request_location_gid IS NULL)
        AND (request_inventory_item_gid IS NULL) = (request_payload_sha256 IS NULL)
        AND (request_inventory_item_gid IS NULL) = (request_frozen_at IS NULL)
      ),
      CONSTRAINT shopify_recount_correction_syncs_sha_shape CHECK (
        request_payload_sha256 IS NULL OR request_payload_sha256 ~ '^[0-9a-f]{64}$'
      ),
      CONSTRAINT shopify_recount_correction_syncs_lease_shape CHECK (
        (lease_token IS NULL) = (lease_expires_at IS NULL)
      ),
      CONSTRAINT shopify_recount_correction_syncs_baseline_required CHECK (
        status = 'held_no_baseline' OR baseline_generation_id IS NOT NULL
      ),
      CONSTRAINT shopify_recount_correction_syncs_held_reason CHECK (
        status <> 'held_no_baseline' OR hold_reason IS NOT NULL
      ),
      CONSTRAINT shopify_recount_correction_syncs_dispatch_shape CHECK (
        status NOT IN ('dispatching', 'ambiguous', 'succeeded', 'rejected', 'held_expired')
        OR (request_payload_sha256 IS NOT NULL AND first_dispatched_at IS NOT NULL)
      ),
      CONSTRAINT shopify_recount_correction_syncs_dispatching_leased CHECK (
        status <> 'dispatching' OR lease_token IS NOT NULL
      )
    );

    CREATE INDEX shopify_recount_correction_syncs_work_idx
      ON shopify_recount_correction_syncs (shop_id, status, last_attempt_at);

    CREATE FUNCTION enforce_shopify_recount_correction_sync()
    RETURNS trigger AS $$
    DECLARE
      allowed boolean;
    BEGIN
      IF TG_OP = 'UPDATE' THEN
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
          allowed := CASE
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
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER shopify_recount_correction_syncs_enforce
      BEFORE INSERT OR UPDATE ON shopify_recount_correction_syncs
      FOR EACH ROW EXECUTE FUNCTION enforce_shopify_recount_correction_sync();

    CREATE FUNCTION prevent_shopify_recount_correction_sync_delete()
    RETURNS trigger AS $$
    BEGIN
      IF session_user = 'sf_app' THEN
        RAISE EXCEPTION 'shopify_recount_correction_syncs rows are durable. DELETE is not allowed.';
      END IF;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER shopify_recount_correction_syncs_no_delete
      BEFORE DELETE ON shopify_recount_correction_syncs
      FOR EACH ROW EXECUTE FUNCTION prevent_shopify_recount_correction_sync_delete();

    ALTER TABLE shopify_recount_correction_syncs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_recount_correction_syncs FORCE ROW LEVEL SECURITY;
    CREATE POLICY shopify_recount_correction_syncs_tenant_isolation_policy
      ON shopify_recount_correction_syncs
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    -- The schema default ACL would otherwise hand sf_app UPDATE/DELETE (0211 lesson).
    REVOKE ALL ON shopify_recount_correction_syncs FROM sf_app;
    GRANT SELECT, INSERT, UPDATE ON shopify_recount_correction_syncs TO sf_app;

    -- Cross-tenant work discovery only (0175/0228 precedent) for the RC04-B
    -- dispatcher; held rows are not work.
    CREATE FUNCTION public.list_shopify_recount_correction_sync_tenants()
    RETURNS TABLE (shop_id integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
      SELECT DISTINCT sync.shop_id
        FROM public.shopify_recount_correction_syncs AS sync
       WHERE sync.status IN ('pending', 'blocked_mapping', 'blocked_credential', 'dispatching', 'ambiguous')
    $$;
    REVOKE ALL ON FUNCTION public.list_shopify_recount_correction_sync_tenants() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.list_shopify_recount_correction_sync_tenants() TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Fail closed: durable publication evidence wins over rollback convenience.
  await knex.raw('LOCK TABLE shopify_recount_correction_syncs IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  const result = await knex.raw('SELECT EXISTS (SELECT 1 FROM shopify_recount_correction_syncs) AS blocked');
  if (result.rows?.[0]?.blocked) {
    throw new Error('SHOPIFY_RECOUNT_CORRECTION_SYNC_ROLLBACK_BLOCKED: publication intent exists');
  }
  await knex.raw(`
    DROP FUNCTION IF EXISTS public.list_shopify_recount_correction_sync_tenants();
    DROP TABLE shopify_recount_correction_syncs;
    DROP FUNCTION enforce_shopify_recount_correction_sync();
    DROP FUNCTION prevent_shopify_recount_correction_sync_delete();
  `);
}
