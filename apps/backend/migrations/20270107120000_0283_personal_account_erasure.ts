import type { Knex } from 'knex';

const assignments = [
  { table: 'pick_batches', active: "status IN ('pending', 'picking')", actors: ['assigned_operator_id', 'picked_by'] },
  { table: 'pick_batches', active: "status IN ('pending', 'picking', 'pick_complete', 'packing')", actors: ['assigned_packer_id', 'packed_by'] },
  { table: 'pack_order_sessions', active: "status = 'active'", actors: ['operator_id', 'takeover_authorized_operator_id', 'takeover_authorized_by'] },
  { table: 'receive_jobs', active: "status NOT IN ('closed', 'cancelled')", actors: ['assigned_operator_id'] },
  { table: 'stow_tasks', active: "status NOT IN ('completed', 'cancelled')", actors: ['assigned_operator_id', 'claimed_by'] },
  { table: 'problem_center_tasks', active: "status IN ('open', 'investigating')", actors: ['assigned_operator_id', 'claimed_by'] },
  { table: 'inventory_recount_tasks', active: "status NOT IN ('committed', 'cancelled')", actors: ['assigned_to', 'claimed_by'] },
  { table: 'return_jobs', active: "status <> 'complete'", actors: ['claimed_by'] },
] as const;

// Account-owned rows. Notification events and deliveries follow their existing
// membership FK. Operational rows that merely reference a historical actor stay.
const personalRows = [
  'shopify_session_handoffs', 'integration_oauth_states', 'refresh_tokens', 'user_sessions',
  'auth_session_cutoffs', 'push_subscriptions', 'user_states', 'user_milestones',
  'operator_schedules', 'operator_availability', 'shop_memberships',
] as const;
const subjectRows = [...personalRows, 'shop_founder_identity'] as const;

export async function up(knex: Knex): Promise<void> {
  const relevantTables = [...new Set(['users', 'shop_founder_identity', 'notification_events',
    ...personalRows, ...assignments.map(entry => entry.table)])];
  await knex.raw(`
    CREATE TABLE public.personal_account_erasure_audit (
      case_id uuid PRIMARY KEY,
      actor_id integer NOT NULL UNIQUE,
      operator_ref text NOT NULL,
      identity_verification_ref uuid NOT NULL,
      deletion_confirmation_ref uuid NOT NULL,
      database_erased_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    ALTER TABLE public.personal_account_erasure_audit ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.personal_account_erasure_audit FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON public.personal_account_erasure_audit FROM PUBLIC, sf_app, sf_privacy_executor;
    DO $$ BEGIN
      EXECUTE format('CREATE POLICY erasure_audit_owner ON public.personal_account_erasure_audit TO %I USING (true) WITH CHECK (true)', current_user);
    END $$;
    CREATE TRIGGER personal_account_erasure_audit_immutable
      BEFORE UPDATE OR DELETE ON public.personal_account_erasure_audit
      FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable();

    ALTER TABLE public.users ALTER COLUMN shop_id DROP NOT NULL;
    ALTER TABLE public.users ADD COLUMN personal_erased_at timestamptz;
    ALTER TABLE public.users ADD CONSTRAINT personal_erasure_actor_scope
      CHECK ((shop_id IS NULL) = (personal_erased_at IS NOT NULL));

    -- The restricted support function owner is the existing privacy completion
    -- principal. These policies also permit it to run under FORCE RLS.
    DO $policy$ DECLARE target text;
    BEGIN
      FOREACH target IN ARRAY ARRAY[${relevantTables.map(t => `'${t}'`).join(',')}] LOOP
        EXECUTE format('CREATE POLICY personal_erasure_owner_read ON public.%I FOR SELECT TO %I USING (true)', target, current_user);
      END LOOP;
      FOREACH target IN ARRAY ARRAY[${personalRows.map(t => `'${t}'`).join(',')}] LOOP
        EXECUTE format('CREATE POLICY personal_erasure_owner_delete ON public.%I FOR DELETE TO %I USING (true)', target, current_user);
      END LOOP;
      EXECUTE format('CREATE POLICY personal_erasure_owner_update ON public.users FOR UPDATE TO %I USING (true) WITH CHECK (true)', current_user);
    END $policy$;

    CREATE FUNCTION public.personal_erasure_guard_actor() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.personal_erased_at IS NOT NULL THEN
        RAISE EXCEPTION 'PERSONAL_ERASURE_ACTOR_INACTIVE';
      END IF;
      IF NEW.personal_erased_at IS NOT NULL AND (
        TG_OP = 'INSERT' OR current_user <> (SELECT pg_get_userbyid(proowner) FROM pg_proc
          WHERE oid = 'public.erase_personal_account(integer,uuid,text,jsonb)'::regprocedure)
      ) THEN RAISE EXCEPTION 'PERSONAL_ERASURE_ACTOR_INACTIVE'; END IF;
      RETURN NEW;
    END $guard$;
    REVOKE ALL ON FUNCTION public.personal_erasure_guard_actor() FROM PUBLIC;
    CREATE TRIGGER personal_erasure_guard_actor
      BEFORE INSERT OR UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.personal_erasure_guard_actor();

    CREATE FUNCTION public.personal_erasure_reject_inactive_actor(p_actor integer) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $guard$
    DECLARE erased_at timestamptz;
    BEGIN
      -- Synchronize with the subject row locked by the executor. A writer
      -- that reaches this barrier after erasure sees the new actor state.
      SELECT personal_erased_at INTO erased_at FROM public.users WHERE id = p_actor FOR SHARE;
      IF erased_at IS NOT NULL THEN RAISE EXCEPTION 'PERSONAL_ERASURE_ACTOR_INACTIVE'; END IF;
    END $guard$;
    REVOKE ALL ON FUNCTION public.personal_erasure_reject_inactive_actor(integer)
      FROM PUBLIC, sf_app, sf_privacy_executor;

    CREATE FUNCTION public.personal_erasure_guard_subject_row() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $guard$
    DECLARE field text;
    BEGIN
      FOREACH field IN ARRAY TG_ARGV LOOP
        PERFORM public.personal_erasure_reject_inactive_actor((to_jsonb(NEW)->>field)::integer);
      END LOOP;
      RETURN NEW;
    END $guard$;
    REVOKE ALL ON FUNCTION public.personal_erasure_guard_subject_row() FROM PUBLIC, sf_app, sf_privacy_executor;
    ${subjectRows.map(table => {
      const col = table === 'shop_founder_identity' ? 'founder_user_id' : 'user_id';
      return `CREATE TRIGGER personal_erasure_guard_subject_row BEFORE INSERT OR UPDATE OF ${col}
        ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.personal_erasure_guard_subject_row('${col}');`;
    }).join('\n')}

    ${assignments.map(({ table, active, actors }, index) => `
      CREATE TRIGGER personal_erasure_guard_work_${index}
        BEFORE INSERT OR UPDATE OF status, ${actors.join(', ')} ON public.${table}
        FOR EACH ROW WHEN (${active.replace(/\bstatus\b/g, 'NEW.status')})
        EXECUTE FUNCTION public.personal_erasure_guard_subject_row(${actors.map(actor => `'${actor}'`).join(', ')});`).join('\n')}

    CREATE FUNCTION public.erase_personal_account(p_actor integer, p_case uuid, p_operator text, p_evidence jsonb)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
      SET lock_timeout = '2s' SET app.current_tenant = '' AS $erasure$
    DECLARE
      subject public.users%ROWTYPE;
      existing public.personal_account_erasure_audit%ROWTYPE;
      row_found integer;
    BEGIN
      IF p_case IS NULL OR p_actor IS NULL OR p_actor <= 0
        OR p_operator IS NULL OR p_operator !~ '^[A-Za-z0-9._-]{3,80}$'
        OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object'
        OR NOT jsonb_exists_all(p_evidence, ARRAY['identity_verification', 'deletion_confirmation', 'subject_user_id', 'case_id'])
        OR (p_evidence - 'identity_verification' - 'deletion_confirmation' - 'subject_user_id' - 'case_id') <> '{}'::jsonb
        OR p_evidence->'subject_user_id' IS DISTINCT FROM to_jsonb(p_actor)
        OR lower(p_evidence->>'case_id') IS DISTINCT FROM p_case::text
        OR COALESCE(p_evidence->>'identity_verification', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        OR COALESCE(p_evidence->>'deletion_confirmation', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        OR lower(p_evidence->>'identity_verification') = lower(p_evidence->>'deletion_confirmation')
      THEN RAISE EXCEPTION 'PERSONAL_ERASURE_EVIDENCE_REQUIRED'; END IF;

      -- Membership is the canonical workspace authority. Serialize against
      -- owner removals/changes and concurrent erasures until commit.
      LOCK TABLE public.shop_memberships IN SHARE ROW EXCLUSIVE MODE;
      SELECT * INTO existing FROM public.personal_account_erasure_audit WHERE case_id = p_case;
      IF FOUND AND (existing.actor_id <> p_actor
        OR existing.identity_verification_ref <> (p_evidence->>'identity_verification')::uuid
        OR existing.deletion_confirmation_ref <> (p_evidence->>'deletion_confirmation')::uuid)
      THEN RAISE EXCEPTION 'PERSONAL_ERASURE_CASE_MISMATCH'; END IF;

      SELECT * INTO subject FROM public.users WHERE id = p_actor FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PERSONAL_ERASURE_SUBJECT_NOT_FOUND'; END IF;
      IF subject.personal_erased_at IS NOT NULL AND existing.case_id IS NULL THEN
        RAISE EXCEPTION 'PERSONAL_ERASURE_CASE_MISMATCH';
      END IF;

      IF existing.case_id IS NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.shop_memberships m
          WHERE m.user_id = p_actor AND m.role = 'owner' AND m.revoked_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.shop_memberships alternative JOIN public.users u ON u.id = alternative.user_id
            WHERE alternative.shop_id = m.shop_id AND alternative.role = 'owner'
              AND alternative.revoked_at IS NULL AND alternative.user_id <> p_actor
              AND u.shop_id = m.shop_id AND u.personal_erased_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.shop_memberships other
                WHERE other.user_id = u.id AND other.revoked_at IS NULL AND other.shop_id <> m.shop_id)
          )
        ) THEN RAISE EXCEPTION 'PERSONAL_ERASURE_SOLE_OWNER'; END IF;
        IF EXISTS (SELECT 1 FROM public.shop_founder_identity WHERE founder_user_id = p_actor) THEN
          RAISE EXCEPTION 'PERSONAL_ERASURE_FOUNDER_DISPOSITION_REQUIRED';
        END IF;
        PERFORM set_config('app.current_tenant', subject.shop_id::text, true);
        IF EXISTS (
          SELECT 1 FROM public.shops s WHERE s.id = subject.shop_id
          AND (lower(s.name) = lower(subject.email || '''s Shop')
            OR lower(s.name) = lower(subject.first_name || '''s Shop'))
        ) THEN RAISE EXCEPTION 'PERSONAL_ERASURE_WORKSPACE_NAME_REVIEW'; END IF;
        PERFORM set_config('app.current_tenant', '', true);
        IF ${assignments.map(({ table, active, actors }) => `EXISTS (
          SELECT 1 FROM public.${table} WHERE (${active}) AND p_actor IN (${actors.join(', ')}))`).join(' OR ')}
        THEN RAISE EXCEPTION 'PERSONAL_ERASURE_ACTIVE_ASSIGNMENT'; END IF;

        ${personalRows.map(table => `DELETE FROM public.${table} WHERE user_id = p_actor;`).join('\n')}
        UPDATE public.users SET shop_id = NULL, personal_erased_at = clock_timestamp(),
          email = gen_random_uuid()::text || '@erased.invalid', password_hash = 'ERASED',
          first_name = NULL, last_name = NULL, role = 'operator',
          preferred_mode = NULL, detected_mode = NULL, shopify_connected = false, stripe_connected = false,
          orders_per_month_segment = NULL, entry_channel = 'erased',
          profile_prompt_dismissed_at = NULL, email_verified_at = NULL,
          email_verification_token = NULL, email_verification_expires_at = NULL,
          password_reset_token = NULL, password_reset_expires_at = NULL, updated_at = clock_timestamp()
          WHERE id = p_actor;
        GET DIAGNOSTICS row_found = ROW_COUNT;
        IF row_found <> 1 THEN RAISE EXCEPTION 'PERSONAL_ERASURE_POSTCONDITIONS'; END IF;
      END IF;

      IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_actor AND personal_erased_at IS NOT NULL
          AND shop_id IS NULL AND password_hash = 'ERASED' AND email LIKE '%@erased.invalid'
          AND first_name IS NULL AND last_name IS NULL AND email_verified_at IS NULL
          AND password_reset_token IS NULL AND email_verification_token IS NULL
          AND NOT shopify_exclusive_provenance)
        OR ${[...personalRows, 'notification_events'].map(table =>
          `EXISTS (SELECT 1 FROM public.${table} WHERE user_id = p_actor)`).join(' OR ')}
        OR EXISTS (SELECT 1 FROM public.shop_founder_identity WHERE founder_user_id = p_actor)
      THEN RAISE EXCEPTION 'PERSONAL_ERASURE_POSTCONDITIONS'; END IF;

      IF existing.case_id IS NOT NULL THEN RETURN 'ALREADY_ERASED'; END IF;
      INSERT INTO public.personal_account_erasure_audit
        (case_id, actor_id, operator_ref, identity_verification_ref, deletion_confirmation_ref)
        VALUES (p_case, p_actor, p_operator, (p_evidence->>'identity_verification')::uuid,
          (p_evidence->>'deletion_confirmation')::uuid);
      RETURN 'DATABASE_ERASED';
    END $erasure$;
    REVOKE ALL ON FUNCTION public.erase_personal_account(integer, uuid, text, jsonb)
      FROM PUBLIC, sf_app, sf_privacy_executor;
  `);
}

export async function down(knex: Knex): Promise<void> {
  const relevantTables = [...new Set(['users', 'shop_founder_identity', 'notification_events',
    ...personalRows, ...assignments.map(entry => entry.table)])];
  await knex.raw(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.personal_account_erasure_audit) THEN
        RAISE EXCEPTION 'PERSONAL_ERASURE_DOWN_WOULD_DISCARD_AUDIT';
      END IF;
    END $$;
    ${assignments.map(({ table }, index) =>
      `DROP TRIGGER personal_erasure_guard_work_${index} ON public.${table};`).join('\n')}
    ${subjectRows.map(table => `DROP TRIGGER personal_erasure_guard_subject_row ON public.${table};`).join('\n')}
    DROP TRIGGER personal_erasure_guard_actor ON public.users;
    DROP FUNCTION public.personal_erasure_guard_actor();
    DROP FUNCTION public.personal_erasure_guard_subject_row();
    DROP FUNCTION public.personal_erasure_reject_inactive_actor(integer);
    DROP FUNCTION public.erase_personal_account(integer, uuid, text, jsonb);
    ALTER TABLE public.users DROP CONSTRAINT personal_erasure_actor_scope,
      DROP COLUMN personal_erased_at, ALTER COLUMN shop_id SET NOT NULL;
    ${relevantTables.map(table => `DROP POLICY personal_erasure_owner_read ON public.${table};`).join('\n')}
    ${personalRows.map(table => `DROP POLICY personal_erasure_owner_delete ON public.${table};`).join('\n')}
    DROP POLICY personal_erasure_owner_update ON public.users;
    DROP TABLE public.personal_account_erasure_audit;
  `);
}
