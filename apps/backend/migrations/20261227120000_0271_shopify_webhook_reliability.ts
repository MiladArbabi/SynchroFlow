import type { Knex } from 'knex';

/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001
 *
 * GH-1225 (WR-07/WR-09): ledger identity is (shop_id, integration, external_event_id)
 * and (shop_id, integration, idempotency_key). The old global keys silently treated
 * another shop's event with the same id as a duplicate. Pre-deploy runtime code that
 * still targets ON CONFLICT (integration, external_event_id) now fails loudly (HTTP
 * 500, the event is not recorded), and Shopify redelivers it to the new code
 * (GH-1224 recovery). It is never silently discarded.
 *
 * GH-1102 (WR-06 / WR-D02): controlled webhook-registration recovery state, one row
 * per shop, driven by the existing domain-event outbox dispatcher loop. It uses no
 * domain_events or outbox rows, so the protected-tail dispatch functions and their
 * postconditions are untouched.
 *   - deduplication: one row per shop (PK) and one OPEN recovery at a time;
 *   - atomic claim: FOR UPDATE SKIP LOCKED, a fresh lease token per claim, and only
 *     the current token holder can record an outcome (a stale owner gets LEASE_LOST);
 *   - the budget is consumed AT CLAIM, so a worker dying after claiming (an expired
 *     lease) still uses an attempt; at most 8 claims, ever, per opened recovery;
 *   - exponential backoff 60s*2^n capped at 1h, at least 5 min after throttling;
 *   - permanent failures and disconnection end immediately as UNRESOLVED;
 *   - a recurring (sync) trigger never re-opens an UNRESOLVED shop. Only a new
 *     authorization (oauth) or an operator starts a fresh budget, and a later
 *     successful registration closes the escalation.
 */
const MAX_ATTEMPTS = 8;
const LEASE = "interval '5 minutes'";
const T = 'shopify_webhook_registration_recoveries';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    SET LOCAL row_security = off;

    ALTER TABLE integration_webhook_events
      DROP CONSTRAINT IF EXISTS integration_webhook_events_unique_event,
      DROP CONSTRAINT IF EXISTS integration_webhook_events_unique_idempotency;
    ALTER TABLE integration_webhook_events
      ADD CONSTRAINT integration_webhook_events_shop_unique_event
        UNIQUE (shop_id, integration, external_event_id),
      ADD CONSTRAINT integration_webhook_events_shop_unique_idempotency
        UNIQUE (shop_id, integration, idempotency_key);

    CREATE TABLE ${T} (
      shop_id integer PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
      status text NOT NULL CHECK (status IN ('OPEN', 'RESOLVED', 'UNRESOLVED')),
      trigger text NOT NULL CHECK (trigger IN ('oauth', 'sync', 'operator')),
      attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND ${MAX_ATTEMPTS}),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      lease_token uuid NULL,
      lease_until timestamptz NULL,
      last_error text NULL,
      opened_at timestamptz NOT NULL DEFAULT now(),
      closed_at timestamptz NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
      CHECK (status = 'OPEN' OR lease_token IS NULL)
    );
    CREATE INDEX ${T}_due_idx ON ${T} (next_attempt_at) WHERE status = 'OPEN';
    ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${T} FORCE ROW LEVEL SECURITY;
    CREATE POLICY ${T}_tenant_policy ON ${T}
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    -- Budget/lease state is written only through the SECURITY DEFINER functions below;
    -- default privileges must not let the app role reset attempts or steal leases.
    REVOKE ALL ON ${T} FROM PUBLIC;
    REVOKE ALL ON ${T} FROM sf_app;
    GRANT SELECT ON ${T} TO sf_app;
    -- 0266 invariant: every erasable shop_id table carries the erased-period write fence.
    CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.${T}
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();

    -- Returns ENQUEUED | ALREADY_OPEN | HELD_UNRESOLVED | RECORDED_UNRESOLVED.
    CREATE FUNCTION public.request_shopify_webhook_registration_recovery(
      p_shop_id integer, p_trigger text, p_unresolved_reason text DEFAULT NULL
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      DECLARE r public.${T}%ROWTYPE;
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        IF p_shop_id IS NULL OR p_trigger IS NULL OR p_trigger NOT IN ('oauth', 'sync', 'operator') THEN
          RAISE EXCEPTION 'SHOPIFY_WEBHOOK_RECOVERY_INPUT_INVALID';
        END IF;
        INSERT INTO public.${T} (shop_id, status, trigger) VALUES (p_shop_id, 'RESOLVED', p_trigger)
          ON CONFLICT (shop_id) DO NOTHING;
        SELECT * INTO r FROM public.${T} WHERE shop_id = p_shop_id FOR UPDATE;
        IF r.status = 'OPEN' THEN RETURN 'ALREADY_OPEN'; END IF;
        IF r.status = 'UNRESOLVED' AND p_trigger = 'sync' THEN RETURN 'HELD_UNRESOLVED'; END IF;
        IF p_unresolved_reason IS NOT NULL THEN
          UPDATE public.${T} SET status = 'UNRESOLVED', trigger = p_trigger, attempt_count = 0,
                 last_error = LEFT('UNRESOLVED:' || p_unresolved_reason, 2000),
                 opened_at = now(), closed_at = now(), updated_at = now()
           WHERE shop_id = p_shop_id;
          RETURN 'RECORDED_UNRESOLVED';
        END IF;
        UPDATE public.${T} SET status = 'OPEN', trigger = p_trigger, attempt_count = 0,
               next_attempt_at = now(), lease_token = NULL, lease_until = NULL, last_error = NULL,
               opened_at = now(), closed_at = NULL, updated_at = now()
         WHERE shop_id = p_shop_id;
        RETURN 'ENQUEUED';
      END
    $$;

    -- Rows whose budget was consumed by claims that never reported (expired lease)
    -- are closed as EXHAUSTED; otherwise at most one due row is CLAIMED.
    CREATE FUNCTION public.claim_shopify_webhook_registration_recovery()
    RETURNS TABLE (shop_id integer, lease_token uuid, attempt_count integer, outcome text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        RETURN QUERY
          WITH exhausted AS (
            SELECT x.shop_id FROM public.${T} x
             WHERE x.status = 'OPEN' AND x.attempt_count >= ${MAX_ATTEMPTS} AND x.lease_until < now()
             FOR UPDATE SKIP LOCKED
          )
          UPDATE public.${T} t SET status = 'UNRESOLVED', lease_token = NULL, lease_until = NULL,
                 closed_at = now(), updated_at = now(),
                 last_error = LEFT('UNRESOLVED:RETRY_BUDGET_EXHAUSTED:LEASE_EXPIRED:' || COALESCE(t.last_error, 'none'), 2000)
            FROM exhausted e WHERE t.shop_id = e.shop_id
          RETURNING t.shop_id, NULL::uuid, t.attempt_count, 'EXHAUSTED'::text;
        IF FOUND THEN RETURN; END IF;
        RETURN QUERY
          WITH candidate AS (
            SELECT c.shop_id FROM public.${T} c
             WHERE c.status = 'OPEN' AND c.attempt_count < ${MAX_ATTEMPTS}
               AND c.next_attempt_at <= now()
               AND (c.lease_until IS NULL OR c.lease_until < now())
             ORDER BY c.next_attempt_at, c.shop_id
             LIMIT 1
             FOR UPDATE SKIP LOCKED
          )
          UPDATE public.${T} t SET attempt_count = t.attempt_count + 1,
                 lease_token = gen_random_uuid(), lease_until = now() + ${LEASE}, updated_at = now()
            FROM candidate c WHERE t.shop_id = c.shop_id
          RETURNING t.shop_id, t.lease_token, t.attempt_count, 'CLAIMED'::text;
      END
    $$;

    -- Returns RETRY_SCHEDULED | UNRESOLVED | LEASE_LOST (caller no longer owns the claim).
    CREATE FUNCTION public.record_shopify_webhook_registration_recovery_failure(
      p_shop_id integer, p_lease_token uuid, p_error text, p_retryable boolean, p_throttled boolean
    ) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      DECLARE v_status text;
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        UPDATE public.${T} t SET
               status = CASE WHEN NOT p_retryable OR t.attempt_count >= ${MAX_ATTEMPTS} THEN 'UNRESOLVED' ELSE 'OPEN' END,
               closed_at = CASE WHEN NOT p_retryable OR t.attempt_count >= ${MAX_ATTEMPTS} THEN now() ELSE NULL END,
               next_attempt_at = now() + make_interval(secs => GREATEST(
                 LEAST(3600, 60 * power(2, LEAST(t.attempt_count, 6))::integer),
                 CASE WHEN p_throttled THEN 300 ELSE 0 END)),
               lease_token = NULL, lease_until = NULL, updated_at = now(),
               last_error = LEFT(CASE
                 WHEN NOT p_retryable THEN 'UNRESOLVED:PERMANENT:' || COALESCE(p_error, 'unknown')
                 WHEN t.attempt_count >= ${MAX_ATTEMPTS} THEN 'UNRESOLVED:RETRY_BUDGET_EXHAUSTED:' || COALESCE(p_error, 'unknown')
                 WHEN p_throttled THEN 'THROTTLED:' || COALESCE(p_error, 'unknown')
                 ELSE COALESCE(p_error, 'unknown') END, 2000)
         WHERE t.shop_id = p_shop_id AND t.status = 'OPEN' AND t.lease_token = p_lease_token
        RETURNING t.status INTO v_status;
        IF v_status IS NULL THEN RETURN 'LEASE_LOST'; END IF;
        RETURN CASE WHEN v_status = 'OPEN' THEN 'RETRY_SCHEDULED' ELSE 'UNRESOLVED' END;
      END
    $$;

    -- Returns true only for the current lease holder.
    CREATE FUNCTION public.resolve_shopify_webhook_registration_recovery(p_shop_id integer, p_lease_token uuid)
    RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        UPDATE public.${T} SET status = 'RESOLVED', lease_token = NULL, lease_until = NULL,
               last_error = NULL, closed_at = now(), updated_at = now()
         WHERE shop_id = p_shop_id AND status = 'OPEN' AND lease_token = p_lease_token;
        RETURN FOUND;
      END
    $$;

    -- A later complete registration closes the escalation (history kept in last_error).
    CREATE FUNCTION public.note_shopify_webhook_registration_success(p_shop_id integer)
    RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        UPDATE public.${T} SET status = 'RESOLVED', updated_at = now(),
               last_error = LEFT('RESOLVED_AFTER_' || COALESCE(last_error, 'UNRESOLVED'), 2000)
         WHERE shop_id = p_shop_id AND status = 'UNRESOLVED';
      END
    $$;

    REVOKE ALL ON FUNCTION public.request_shopify_webhook_registration_recovery(integer, text, text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.claim_shopify_webhook_registration_recovery() FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.record_shopify_webhook_registration_recovery_failure(integer, uuid, text, boolean, boolean) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.resolve_shopify_webhook_registration_recovery(integer, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.note_shopify_webhook_registration_success(integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.request_shopify_webhook_registration_recovery(integer, text, text) TO sf_app;
    GRANT EXECUTE ON FUNCTION public.claim_shopify_webhook_registration_recovery() TO sf_app;
    GRANT EXECUTE ON FUNCTION public.record_shopify_webhook_registration_recovery_failure(integer, uuid, text, boolean, boolean) TO sf_app;
    GRANT EXECUTE ON FUNCTION public.resolve_shopify_webhook_registration_recovery(integer, uuid) TO sf_app;
    GRANT EXECUTE ON FUNCTION public.note_shopify_webhook_registration_success(integer) TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    SET LOCAL row_security = off;
    DROP FUNCTION IF EXISTS public.note_shopify_webhook_registration_success(integer);
    DROP FUNCTION IF EXISTS public.resolve_shopify_webhook_registration_recovery(integer, uuid);
    DROP FUNCTION IF EXISTS public.record_shopify_webhook_registration_recovery_failure(integer, uuid, text, boolean, boolean);
    DROP FUNCTION IF EXISTS public.claim_shopify_webhook_registration_recovery();
    DROP FUNCTION IF EXISTS public.request_shopify_webhook_registration_recovery(integer, text, text);
    DROP TABLE IF EXISTS ${T};
    ALTER TABLE integration_webhook_events
      DROP CONSTRAINT IF EXISTS integration_webhook_events_shop_unique_event,
      DROP CONSTRAINT IF EXISTS integration_webhook_events_shop_unique_idempotency;
    ALTER TABLE integration_webhook_events
      ADD CONSTRAINT integration_webhook_events_unique_event UNIQUE (integration, external_event_id),
      ADD CONSTRAINT integration_webhook_events_unique_idempotency UNIQUE (integration, idempotency_key);
  `);
}
