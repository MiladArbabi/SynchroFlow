import type { Knex } from 'knex';

/**
 * SF-L2-SHOPIFY-SESSION-HANDOFF-001 — browser-bound Shopify session handoff.
 *
 * - integration_oauth_states.browser_binding_hash binds every online (per-user)
 *   state to the browser that started it (login-CSRF defence). Each state has
 *   its own binding cookie, so concurrent launches never interfere.
 * - shopify_session_handoffs holds a hashed, short-lived, single-use handoff
 *   from the verified founder callback. Tokens are minted only when the browser
 *   exchanges it; nothing session-bearing ever travels in a URL.
 * - Each handoff has a non-secret correlation id (handoff_id) that names its own
 *   cookie, so concurrent tabs never overwrite each other. The id alone never
 *   authorizes: consume_shopify_session_handoff() atomically claims one unexpired,
 *   unconsumed handoff only when BOTH the id and the secret's hash match.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE integration_oauth_states
      ADD COLUMN browser_binding_hash text NULL,
      ADD CONSTRAINT integration_oauth_states_online_binding_check
        CHECK (purpose = 'offline' OR browser_binding_hash IS NOT NULL) NOT VALID;

    CREATE TABLE shopify_session_handoffs (
      id bigserial PRIMARY KEY,
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      handoff_id text NOT NULL UNIQUE CHECK (handoff_id ~ '^[0-9a-f]{32}$'),
      token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
      verified_until timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX shopify_session_handoffs_expires_idx ON shopify_session_handoffs (expires_at);
    ALTER TABLE shopify_session_handoffs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_session_handoffs FORCE ROW LEVEL SECURITY;
    CREATE POLICY shopify_session_handoffs_tenant_policy ON shopify_session_handoffs
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shopify_session_handoffs FROM PUBLIC;
    GRANT INSERT ON shopify_session_handoffs TO sf_app;
    GRANT USAGE ON SEQUENCE shopify_session_handoffs_id_seq TO sf_app;
    -- 0266 invariant: every erasable shop_id table carries the erased-period write fence.
    CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.shopify_session_handoffs
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();

    CREATE FUNCTION public.consume_shopify_session_handoff(p_handoff_id text, p_token_hash text)
      RETURNS TABLE (shop_id integer, user_id integer, verified_until timestamptz)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      BEGIN
        PERFORM set_config('row_security', 'off', true);
        DELETE FROM shopify_session_handoffs h WHERE h.expires_at < now() - interval '1 day';
        RETURN QUERY
          UPDATE shopify_session_handoffs h SET consumed_at = now()
           WHERE h.handoff_id = p_handoff_id AND h.token_hash = p_token_hash
             AND h.consumed_at IS NULL AND h.expires_at > now()
          RETURNING h.shop_id, h.user_id, h.verified_until;
      END
      $$;
    REVOKE ALL ON FUNCTION public.consume_shopify_session_handoff(text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.consume_shopify_session_handoff(text, text) TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP FUNCTION IF EXISTS public.consume_shopify_session_handoff(text, text);
    DROP TABLE IF EXISTS shopify_session_handoffs;
    ALTER TABLE integration_oauth_states
      DROP CONSTRAINT IF EXISTS integration_oauth_states_online_binding_check,
      DROP COLUMN IF EXISTS browser_binding_hash;
  `);
}
