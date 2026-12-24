import type { Knex } from 'knex';

/**
 * 0291 — GH-1392 S2.1. Phone sign-in by QR code.
 *
 * phone_sessions: one row is one QR code and, once started, the one phone session it created. Only hashes of the
 * code, the password-check claim, the request key and the refresh tokens are stored. Who, what and until when a
 * code is for cannot be changed by the runtime role after insert.
 *
 * task_device_locks: which phone holds a task. The runtime role can only read it: S2.1 grants no way to give a
 * phone authority over a task. S2.2 adds explicit activation together with its write privileges.
 *
 * Removing someone from a shop ends their phone sessions and codes for good, in the same transaction, whichever
 * code path removes them. Adding them back later cannot revive one.
 *
 * Erasure: both tables join the 0266 shop-erasure contract (as 0275). Personal erasure (0283) deletes the person's
 * shop_memberships rows, and the membership keys below cascade to every code or session for or issued by them.
 */
export const config = { transaction: true };

const TABLES = ['phone_sessions', 'task_device_locks'] as const;
const TENANT = `shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE public.phone_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
      user_id integer NOT NULL,
      issued_by integer NOT NULL,
      scope text NOT NULL,
      task_type text,
      task_id text,
      code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT now(),
      code_expires_at timestamptz NOT NULL DEFAULT now() + interval '120 seconds',
      failed_attempts smallint NOT NULL DEFAULT 0,
      claim_hash text,
      claim_expires_at timestamptz,
      auth_provider text,
      verified_until timestamptz,
      started_at timestamptz,
      last_activity_at timestamptz,
      ends_at timestamptz,
      ended_at timestamptz,
      end_reason text,
      token_generation integer NOT NULL DEFAULT 0,
      current_token_hash text,
      previous_token_hash text,
      request_key_hash text,
      rotated_at timestamptz,
      token_used_at timestamptz,
      CONSTRAINT phone_sessions_worker_fk FOREIGN KEY (shop_id, user_id)
        REFERENCES public.shop_memberships (shop_id, user_id) ON DELETE CASCADE,
      CONSTRAINT phone_sessions_issuer_fk FOREIGN KEY (shop_id, issued_by)
        REFERENCES public.shop_memberships (shop_id, user_id) ON DELETE CASCADE,
      CONSTRAINT phone_sessions_scope_valid CHECK (
        (scope = 'all' AND task_type IS NULL AND task_id IS NULL)
        OR (scope = 'task' AND task_type IS NOT NULL AND task_id IS NOT NULL
          AND task_type ~ '^[a-z_]{1,32}$' AND task_id ~ '^[A-Za-z0-9_-]{1,64}$')),
      CONSTRAINT phone_sessions_code_lifetime CHECK (code_expires_at <= created_at + interval '120 seconds'),
      CONSTRAINT phone_sessions_attempts CHECK (failed_attempts BETWEEN 0 AND 5),
      CONSTRAINT phone_sessions_claim CHECK ((claim_hash IS NULL) = (claim_expires_at IS NULL)),
      CONSTRAINT phone_sessions_provider CHECK (auth_provider IS DISTINCT FROM 'shopify' OR verified_until IS NOT NULL),
      CONSTRAINT phone_sessions_started CHECK (started_at IS NULL OR (
        last_activity_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at <= started_at + interval '12 hours'
        AND (auth_provider IS DISTINCT FROM 'shopify' OR ends_at <= verified_until)
        AND auth_provider IS NOT NULL AND token_generation > 0 AND current_token_hash IS NOT NULL AND rotated_at IS NOT NULL))
    );
    CREATE INDEX phone_sessions_worker ON public.phone_sessions (shop_id, user_id, created_at);
    CREATE INDEX phone_sessions_issuer ON public.phone_sessions (shop_id, issued_by);

    CREATE TABLE public.task_device_locks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
      task_type text NOT NULL CHECK (task_type ~ '^[a-z_]{1,32}$'),
      task_id text NOT NULL CHECK (task_id ~ '^[A-Za-z0-9_-]{1,64}$'),
      phone_session_id uuid NOT NULL REFERENCES public.phone_sessions(id) ON DELETE CASCADE,
      activated_at timestamptz NOT NULL DEFAULT now(),
      released_at timestamptz,
      release_reason text
    );
    CREATE UNIQUE INDEX task_device_locks_one_active ON public.task_device_locks (shop_id, task_type, task_id)
      WHERE released_at IS NULL;
    CREATE INDEX task_device_locks_session ON public.task_device_locks (phone_session_id);

    CREATE TRIGGER personal_erasure_guard_subject_row BEFORE INSERT OR UPDATE OF user_id, issued_by
      ON public.phone_sessions FOR EACH ROW
      EXECUTE FUNCTION public.personal_erasure_guard_subject_row('user_id', 'issued_by');
  `);

  for (const table of TABLES) {
    await knex.raw(`
      ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;
      CREATE POLICY ${table}_tenant_policy ON public.${table} TO sf_app USING (${TENANT}) WITH CHECK (${TENANT});
      REVOKE ALL ON public.${table} FROM PUBLIC, sf_app, sf_privacy_executor;
      GRANT DELETE, SELECT (shop_id) ON public.${table} TO sf_privacy_executor;
      CREATE POLICY privacy_erasure_select ON public.${table} FOR SELECT TO sf_privacy_executor USING (${TENANT});
      CREATE POLICY privacy_erasure_delete ON public.${table} FOR DELETE TO sf_privacy_executor USING (${TENANT});
      CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.${table}
        FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();
    `);
  }

  await knex.raw(`
    GRANT SELECT, INSERT ON public.phone_sessions TO sf_app;
    GRANT UPDATE (failed_attempts, claim_hash, claim_expires_at, auth_provider, verified_until, started_at,
      last_activity_at, ends_at, ended_at, end_reason, token_generation, current_token_hash, previous_token_hash,
      request_key_hash, rotated_at, token_used_at) ON public.phone_sessions TO sf_app;
    GRANT SELECT ON public.task_device_locks TO sf_app;

    -- A phone opens a code before any tenant is known: resolve identity only, from the full secret's hash.
    CREATE FUNCTION public.resolve_phone_code(p_code_hash text) RETURNS jsonb
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public SET row_security = off AS $fn$
    BEGIN
      RETURN (SELECT jsonb_build_object('id', s.id, 'shop_id', s.shop_id, 'user_id', s.user_id)
        FROM public.phone_sessions s WHERE s.code_hash = p_code_hash);
    END $fn$;
    REVOKE ALL ON FUNCTION public.resolve_phone_code(text) FROM PUBLIC, sf_privacy_executor;
    GRANT EXECUTE ON FUNCTION public.resolve_phone_code(text) TO sf_app;

    -- Runs as whoever removes the member, under the same tenant policy as the removal itself.
    CREATE FUNCTION public.end_phone_sessions_on_membership_removal() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
    BEGIN
      UPDATE public.phone_sessions SET ended_at = clock_timestamp(), end_reason = 'access_removed'
        WHERE shop_id = NEW.shop_id AND ended_at IS NULL
          AND (user_id = NEW.user_id OR (issued_by = NEW.user_id AND started_at IS NULL));
      UPDATE public.refresh_tokens t SET revoked_at = clock_timestamp()
        FROM public.phone_sessions s
        WHERE s.shop_id = NEW.shop_id AND s.user_id = NEW.user_id
          AND t.shop_id = s.shop_id AND t.user_id = s.user_id AND t.session_id = s.id AND t.revoked_at IS NULL;
      RETURN NULL;
    END $fn$;
    REVOKE ALL ON FUNCTION public.end_phone_sessions_on_membership_removal() FROM PUBLIC, sf_app, sf_privacy_executor;
    CREATE TRIGGER end_phone_sessions_on_membership_removal AFTER UPDATE OF revoked_at ON public.shop_memberships
      FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
      EXECUTE FUNCTION public.end_phone_sessions_on_membership_removal();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Without phone_sessions nothing can end these sign-ins, so end them now.
  await knex.raw(`
    SET LOCAL row_security = off;
    UPDATE public.refresh_tokens t SET revoked_at = now()
      FROM public.phone_sessions s WHERE s.id = t.session_id AND t.revoked_at IS NULL;
    DROP TRIGGER end_phone_sessions_on_membership_removal ON public.shop_memberships;
    DROP FUNCTION public.end_phone_sessions_on_membership_removal();
    DROP FUNCTION public.resolve_phone_code(text);
    DROP TABLE public.task_device_locks;
    DROP TABLE public.phone_sessions;
  `);
}
