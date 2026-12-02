import type { Knex } from 'knex';

/** Prospective guards only: existing receipts and validators are untouched. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE FUNCTION public.require_problem_center_loss_management(s integer, a integer)
    RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
    BEGIN
      IF s IS NULL OR a IS NULL OR s IS DISTINCT FROM
          NULLIF(current_setting('app.current_tenant', true), '')::integer THEN
        RAISE EXCEPTION 'PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED'
          USING ERRCODE = 'P0001', CONSTRAINT = 'problem_center_loss_management_required';
      END IF;
      -- Do not acquire hierarchy locks after the caller's row locks. NOWAIT
      -- avoids waiting on a reverse-order demotion; contention is retryable.
      PERFORM 1 FROM public.shop_memberships
        WHERE shop_id = s AND user_id = a AND revoked_at IS NULL
          AND role IN ('owner', 'admin') FOR SHARE NOWAIT;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED'
          USING ERRCODE = 'P0001', CONSTRAINT = 'problem_center_loss_management_required';
      END IF;
    END $$;

    CREATE FUNCTION public.guard_problem_center_loss_management()
    RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
    BEGIN
      IF TG_TABLE_NAME = 'problem_bin_resolution_events' THEN
        IF NEW.outcome = 'written_off' THEN
          PERFORM public.require_problem_center_loss_management(NEW.shop_id, NEW.operator_id);
        END IF;
      ELSIF TG_TABLE_NAME = 'problem_bin_registration_resolutions' THEN
        IF NEW.request->>'action' = 'write_off' OR NEW.result->>'outcome' = 'written_off' THEN
          PERFORM public.require_problem_center_loss_management(NEW.shop_id, NEW.operator_id);
        END IF;
      ELSIF TG_TABLE_NAME = 'receive_held_recovery_events' THEN
        IF NEW.outcome::text = 'discarded' THEN
          PERFORM public.require_problem_center_loss_management(NEW.shop_id, NEW.recorded_by);
        END IF;
      ELSIF TG_TABLE_NAME = 'problem_center_tasks' THEN
        IF NEW.resolution_action IN ('discard', 'write_off') THEN
          IF TG_OP = 'INSERT' THEN
            PERFORM public.require_problem_center_loss_management(NEW.shop_id, NEW.resolved_by);
          ELSIF ROW(NEW.shop_id, NEW.source, NEW.lasyncro_unit_id, NEW.status,
              NEW.resolution_action, NEW.resolution_notes, NEW.resolved_by, NEW.resolved_at)
            IS DISTINCT FROM ROW(OLD.shop_id, OLD.source, OLD.lasyncro_unit_id, OLD.status,
              OLD.resolution_action, OLD.resolution_notes, OLD.resolved_by, OLD.resolved_at) THEN
            PERFORM public.require_problem_center_loss_management(NEW.shop_id, NEW.resolved_by);
          END IF;
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER aa_loss_management_guard BEFORE INSERT ON public.problem_bin_resolution_events
      FOR EACH ROW EXECUTE FUNCTION public.guard_problem_center_loss_management();
    CREATE TRIGGER aa_loss_management_guard BEFORE INSERT ON public.problem_bin_registration_resolutions
      FOR EACH ROW EXECUTE FUNCTION public.guard_problem_center_loss_management();
    CREATE TRIGGER aa_loss_management_guard BEFORE INSERT ON public.receive_held_recovery_events
      FOR EACH ROW EXECUTE FUNCTION public.guard_problem_center_loss_management();
    CREATE TRIGGER aa_loss_management_guard BEFORE INSERT OR UPDATE ON public.problem_center_tasks
      FOR EACH ROW EXECUTE FUNCTION public.guard_problem_center_loss_management();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TRIGGER aa_loss_management_guard ON public.problem_center_tasks;
    DROP TRIGGER aa_loss_management_guard ON public.receive_held_recovery_events;
    DROP TRIGGER aa_loss_management_guard ON public.problem_bin_registration_resolutions;
    DROP TRIGGER aa_loss_management_guard ON public.problem_bin_resolution_events;
    DROP FUNCTION public.guard_problem_center_loss_management();
    DROP FUNCTION public.require_problem_center_loss_management(integer, integer);
  `);
}
