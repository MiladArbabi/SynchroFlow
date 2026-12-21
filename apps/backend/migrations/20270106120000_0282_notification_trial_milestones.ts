import type { Knex } from 'knex';

// D12: shop-scoped reminder identity; recipient delivery remains in notification_events.
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE public.notification_trial_milestones (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
      trial_deadline timestamptz NOT NULL,
      milestone_days smallint NOT NULL CHECK (milestone_days IN (7, 3, 1)),
      outcome text NOT NULL DEFAULT 'recorded' CHECK (outcome IN ('recorded', 'pending', 'cancelled', 'failed', 'accepted')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT notification_trial_milestones_identity UNIQUE (shop_id, trial_deadline, milestone_days),
      CONSTRAINT notification_trial_milestones_shop_id UNIQUE (shop_id, id)
    );
    CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.notification_trial_milestones
      FOR EACH ROW EXECUTE FUNCTION public.privacy_erased_shop_write_fence();
    ALTER TABLE public.notification_trial_milestones ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.notification_trial_milestones FORCE ROW LEVEL SECURITY;
    CREATE POLICY notification_trial_milestones_tenant ON public.notification_trial_milestones
      FOR ALL TO sf_app USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer AND shop_id > 0)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer AND shop_id > 0);
    GRANT SELECT, INSERT, UPDATE ON public.notification_trial_milestones TO sf_app;
    GRANT SELECT (shop_id), DELETE ON public.notification_trial_milestones TO sf_privacy_executor;
    CREATE POLICY privacy_erasure_select ON public.notification_trial_milestones FOR SELECT TO sf_privacy_executor
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    CREATE POLICY privacy_erasure_delete ON public.notification_trial_milestones FOR DELETE TO sf_privacy_executor
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    ALTER TABLE public.notification_events ADD COLUMN trial_milestone_id uuid;
    ALTER TABLE public.notification_events ADD CONSTRAINT notification_events_trial_milestone_fk
      FOREIGN KEY (shop_id, trial_milestone_id) REFERENCES public.notification_trial_milestones (shop_id, id);
    CREATE UNIQUE INDEX notification_events_trial_milestone_unique ON public.notification_events (trial_milestone_id)
      WHERE trial_milestone_id IS NOT NULL;
    CREATE FUNCTION public.notification_trial_milestone_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.outcome = 'accepted' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'NOTIFICATION_TRIAL_ACCEPTED_IMMUTABLE';
      END IF;
      IF TG_OP = 'UPDATE' AND (NEW.shop_id, NEW.trial_deadline, NEW.milestone_days) IS DISTINCT FROM (OLD.shop_id, OLD.trial_deadline, OLD.milestone_days) THEN
        RAISE EXCEPTION 'NOTIFICATION_TRIAL_IDENTITY_IMMUTABLE';
      END IF;
      IF public.privacy_shop_erased(NEW.shop_id) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER notification_trial_milestone_guard BEFORE INSERT OR UPDATE ON public.notification_trial_milestones
      FOR EACH ROW EXECUTE FUNCTION public.notification_trial_milestone_guard();
    CREATE FUNCTION public.notification_trial_event_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.trial_milestone_id IS NOT NULL AND NOT public.privacy_erasure_active(OLD.shop_id::text) THEN
        UPDATE public.notification_trial_milestones SET outcome = 'cancelled', updated_at = now()
          WHERE shop_id = OLD.shop_id AND id = OLD.trial_milestone_id AND outcome IN ('recorded', 'pending');
      END IF;
      RETURN OLD;
    END $$;
    CREATE TRIGGER notification_trial_event_deleted BEFORE DELETE ON public.notification_events
      FOR EACH ROW EXECUTE FUNCTION public.notification_trial_event_deleted();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    SET LOCAL row_security = off;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.notification_trial_milestones) THEN
        RAISE EXCEPTION 'NOTIFICATION_TRIAL_MILESTONE_DOWN_WOULD_ERASE_EVIDENCE';
      END IF;
    END $$;
    DROP TRIGGER notification_trial_event_deleted ON public.notification_events;
    DROP FUNCTION public.notification_trial_event_deleted();
    DROP INDEX public.notification_events_trial_milestone_unique;
    ALTER TABLE public.notification_events DROP CONSTRAINT notification_events_trial_milestone_fk;
    ALTER TABLE public.notification_events DROP COLUMN trial_milestone_id;
    DROP TABLE public.notification_trial_milestones;
    DROP FUNCTION public.notification_trial_milestone_guard();
  `);
}
