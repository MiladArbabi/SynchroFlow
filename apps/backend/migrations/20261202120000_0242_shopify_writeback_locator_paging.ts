import type { Knex } from 'knex';

/**
 * 0242 — SF-PACK-B2-1 independent-review H1-B: starvation-free cross-tenant discovery for the writeback recovery sweep.
 *
 * 0241's list_unresolved_shopify_writebacks() returns only the OLDEST 500 unresolved attempts. Attempts that stay
 * unresolved by design (uncertain awaiting an operator, queued for a shop whose Shopify connection is gone) therefore
 * fill that window permanently, and newer eligible attempts of every tenant are never recovered.
 *
 * This adds a keyset-paged locator, filtered by state, so the sweep can (a) walk queued/pending attempts completely on
 * every pass and (b) walk uncertain attempts with a rotating cursor under a per-pass budget. Same posture as 0241:
 * SECURITY DEFINER, pinned search_path, discovery columns only (attempt id, shop id, created_at as the cursor key);
 * every row is re-read and changed under its own tenant by the caller. Inputs are validated: only the three unresolved
 * states, page size clamped to 1..500.
 *
 * Additive: 0241 and its function are not modified. No table or data change, so down() needs no guard.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE FUNCTION public.list_unresolved_shopify_writebacks_page(
      p_states text[],
      p_after_created_at timestamptz,
      p_after_attempt_id uuid,
      p_limit integer
    )
    RETURNS TABLE (attempt_id uuid, shop_id integer, created_at timestamptz)
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $fn$
    BEGIN
      IF p_states IS NULL OR cardinality(p_states) = 0
         OR NOT (p_states <@ ARRAY['queued', 'pending', 'uncertain']::text[]) THEN
        RAISE EXCEPTION 'list_unresolved_shopify_writebacks_page: states must be a nonempty subset of queued, pending, uncertain';
      END IF;
      IF (p_after_created_at IS NULL) <> (p_after_attempt_id IS NULL) THEN
        RAISE EXCEPTION 'list_unresolved_shopify_writebacks_page: cursor requires both created_at and attempt_id';
      END IF;

      RETURN QUERY
        SELECT w.attempt_id, w.shop_id, w.created_at
        FROM public.shopify_fulfillment_writebacks AS w
        WHERE w.state = ANY (p_states)
          AND (p_after_created_at IS NULL OR (w.created_at, w.attempt_id) > (p_after_created_at, p_after_attempt_id))
        ORDER BY w.created_at, w.attempt_id
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
    END
    $fn$;
    REVOKE ALL ON FUNCTION public.list_unresolved_shopify_writebacks_page(text[], timestamptz, uuid, integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.list_unresolved_shopify_writebacks_page(text[], timestamptz, uuid, integer) TO sf_app;

    -- Keyset order for the paged walk (the 0241 age index is (state, created_at) without the tiebreaker).
    CREATE INDEX shopify_fulfillment_writebacks_unresolved_keyset_idx
      ON shopify_fulfillment_writebacks (created_at, attempt_id)
      WHERE state IN ('queued', 'pending', 'uncertain');
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP INDEX shopify_fulfillment_writebacks_unresolved_keyset_idx;
    DROP FUNCTION public.list_unresolved_shopify_writebacks_page(text[], timestamptz, uuid, integer);
  `);
}
