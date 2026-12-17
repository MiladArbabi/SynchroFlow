import type { Knex } from 'knex';

/**
 * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001 — Shopify founder authentication.
 *
 * - integration_oauth_states.purpose separates the offline credential grant
 *   (bound to a LaSyncro user) from the online per-user identity grant (bound
 *   to no user until Shopify proves who authorized it).
 * - shop_founder_identity binds exactly one verified Shopify account owner to
 *   the shop's founding LaSyncro owner. It is the only Shopify identity stored.
 * - refresh_tokens.auth_provider / verified_until keep session provenance and
 *   cap Shopify-originated sessions at the online grant's verified window.
 * - auth_session_cutoffs is a tenant-scoped "sessions issued before" boundary,
 *   checked by the per-request auth middleware.
 * - apply_shopify_founder_session_cutover() invalidates every session (refresh
 *   rows and outstanding access tokens) of the founding owners of Shopify-
 *   installed shops — the sessions issued before founder identity was verified.
 * - users.shopify_exclusive_provenance (trigger-owned, never forgeable) records
 *   that an owner account has only ever been reachable through Shopify: an App
 *   Store ghost owner whose unusable password was never replaced. Setting any
 *   password clears it for good. Only such accounts may be bound as founder
 *   without support-verified linkage. entry_channel alone proves nothing,
 *   because password recovery leaves it unchanged.
 * - refresh_tokens_founder_provenance_fence refuses refresh rows without
 *   auth_provider for founding owners of Shopify-installed shops. Pre-deploy
 *   runtime code never writes auth_provider, so from this migration onward it
 *   cannot issue or refresh a founder session, while every other session is
 *   untouched. This makes the cutover independent of deploy ordering.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE integration_oauth_states ALTER COLUMN user_id DROP NOT NULL;
    ALTER TABLE integration_oauth_states
      ADD COLUMN purpose text NOT NULL DEFAULT 'offline',
      ADD CONSTRAINT integration_oauth_states_purpose_check
        CHECK (purpose IN ('offline', 'online_install', 'online_launch')),
      ADD CONSTRAINT integration_oauth_states_purpose_user_check
        CHECK ((purpose = 'offline') = (user_id IS NOT NULL));

    CREATE TABLE shop_founder_identity (
      shop_id integer PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
      founder_user_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      shopify_user_id bigint NOT NULL CHECK (shopify_user_id > 0),
      claim_source text NOT NULL CHECK (claim_source IN ('install', 'legacy_claim')),
      claimed_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE shop_founder_identity ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shop_founder_identity FORCE ROW LEVEL SECURITY;
    CREATE POLICY shop_founder_identity_tenant_policy ON shop_founder_identity
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shop_founder_identity FROM PUBLIC;
    GRANT SELECT, INSERT ON shop_founder_identity TO sf_app;
    -- 0266 invariant: every erasable shop_id table carries the erased-period write fence.
    CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.shop_founder_identity
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();

    ALTER TABLE refresh_tokens
      ADD COLUMN auth_provider text NULL,
      ADD COLUMN verified_until timestamptz NULL,
      ADD CONSTRAINT refresh_tokens_shopify_verified_check
        CHECK (auth_provider IS DISTINCT FROM 'shopify' OR verified_until IS NOT NULL);

    CREATE TABLE auth_session_cutoffs (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sessions_valid_after timestamptz NOT NULL,
      reason text NOT NULL,
      PRIMARY KEY (shop_id, user_id)
    );
    ALTER TABLE auth_session_cutoffs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE auth_session_cutoffs FORCE ROW LEVEL SECURITY;
    CREATE POLICY auth_session_cutoffs_tenant_policy ON auth_session_cutoffs
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON auth_session_cutoffs FROM PUBLIC;
    GRANT SELECT ON auth_session_cutoffs TO sf_app;
    CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.auth_session_cutoffs
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();

    -- Privileged, idempotent cutover. Not executable by the runtime role.
    CREATE FUNCTION public.apply_shopify_founder_session_cutover()
      RETURNS integer
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
      AS $$
      DECLARE affected integer;
      BEGIN
        SET LOCAL row_security = off;
        WITH founders AS (
          SELECT DISTINCT m.shop_id, m.user_id
          FROM shop_memberships m
          WHERE m.role = 'owner' AND m.revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM shopify_app_installations i WHERE i.shop_id = m.shop_id)
            AND NOT public.privacy_shop_erased(m.shop_id)
            AND NOT EXISTS (SELECT 1 FROM auth_session_cutoffs c
              WHERE c.shop_id = m.shop_id AND c.user_id = m.user_id
                AND c.reason = 'shopify_founder_verification_cutover')
        ), marked AS (
          INSERT INTO auth_session_cutoffs (shop_id, user_id, sessions_valid_after, reason)
          -- JWT iat has 1 s resolution: void everything issued up to and including
          -- the cutover second.
          SELECT shop_id, user_id, date_trunc('second', now()) + interval '1 second',
            'shopify_founder_verification_cutover' FROM founders
          ON CONFLICT (shop_id, user_id) DO UPDATE
            SET sessions_valid_after = GREATEST(auth_session_cutoffs.sessions_valid_after, EXCLUDED.sessions_valid_after),
                reason = EXCLUDED.reason
          RETURNING shop_id, user_id
        ), revoked AS (
          UPDATE refresh_tokens r SET revoked_at = now()
          FROM marked
          WHERE r.shop_id = marked.shop_id AND r.user_id = marked.user_id AND r.revoked_at IS NULL
          RETURNING r.id
        )
        SELECT count(*) INTO affected FROM marked;
        RETURN affected;
      END
      $$;
    REVOKE ALL ON FUNCTION public.apply_shopify_founder_session_cutover() FROM PUBLIC;

    -- Legacy founder provenance: demonstrable only while the App Store ghost owner
    -- still has its unrecoverable internal address (no recovery mail can reach it).
    SET LOCAL row_security = off;
    ALTER TABLE users ADD COLUMN shopify_exclusive_provenance boolean NOT NULL DEFAULT false;
    UPDATE users SET shopify_exclusive_provenance = true
     WHERE entry_channel = 'shopify_app_store'
       AND email LIKE 'shopify-install+%@lasyncro.internal';

    CREATE FUNCTION public.users_shopify_provenance_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          NEW.shopify_exclusive_provenance :=
            NEW.entry_channel IS NOT DISTINCT FROM 'shopify_app_store'
            AND NEW.email LIKE 'shopify-install+%@lasyncro.internal';
        ELSE
          -- Monotonic: never re-granted; lost the moment any password is set.
          NEW.shopify_exclusive_provenance := OLD.shopify_exclusive_provenance
            AND NEW.password_hash IS NOT DISTINCT FROM OLD.password_hash;
        END IF;
        RETURN NEW;
      END
      $$;
    CREATE TRIGGER users_shopify_provenance_guard
      BEFORE INSERT OR UPDATE ON public.users
      FOR EACH ROW EXECUTE FUNCTION public.users_shopify_provenance_guard();

    CREATE FUNCTION public.refresh_tokens_founder_provenance_fence() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      BEGIN
        IF NEW.auth_provider IS NULL THEN
          PERFORM set_config('row_security', 'off', true);
          IF EXISTS (
            SELECT 1 FROM shop_memberships m
             WHERE m.shop_id = NEW.shop_id AND m.user_id = NEW.user_id AND m.role = 'owner'
               AND m.revoked_at IS NULL
               AND EXISTS (SELECT 1 FROM shopify_app_installations i WHERE i.shop_id = m.shop_id)
          ) THEN
            RAISE EXCEPTION 'FOUNDER_SESSION_PROVENANCE_REQUIRED' USING ERRCODE = 'P0001';
          END IF;
        END IF;
        RETURN NEW;
      END
      $$;
    REVOKE ALL ON FUNCTION public.refresh_tokens_founder_provenance_fence() FROM PUBLIC;
    CREATE TRIGGER refresh_tokens_founder_provenance_fence
      BEFORE INSERT ON public.refresh_tokens
      FOR EACH ROW EXECUTE FUNCTION public.refresh_tokens_founder_provenance_fence();

    SELECT public.apply_shopify_founder_session_cutover();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TRIGGER IF EXISTS refresh_tokens_founder_provenance_fence ON public.refresh_tokens;
    DROP FUNCTION IF EXISTS public.refresh_tokens_founder_provenance_fence();
    DROP TRIGGER IF EXISTS users_shopify_provenance_guard ON public.users;
    DROP FUNCTION IF EXISTS public.users_shopify_provenance_guard();
    ALTER TABLE users DROP COLUMN IF EXISTS shopify_exclusive_provenance;
    DROP FUNCTION IF EXISTS public.apply_shopify_founder_session_cutover();
    DROP TABLE IF EXISTS auth_session_cutoffs;
    ALTER TABLE refresh_tokens
      DROP CONSTRAINT IF EXISTS refresh_tokens_shopify_verified_check,
      DROP COLUMN IF EXISTS verified_until,
      DROP COLUMN IF EXISTS auth_provider;
    DROP TABLE IF EXISTS shop_founder_identity;
    DELETE FROM integration_oauth_states WHERE purpose <> 'offline';
    ALTER TABLE integration_oauth_states
      DROP CONSTRAINT IF EXISTS integration_oauth_states_purpose_user_check,
      DROP CONSTRAINT IF EXISTS integration_oauth_states_purpose_check,
      DROP COLUMN IF EXISTS purpose;
    ALTER TABLE integration_oauth_states ALTER COLUMN user_id SET NOT NULL;
  `);
}
