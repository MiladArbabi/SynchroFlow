import type { Knex } from 'knex';

/**
 * 0292 — GH-1392 S2.2. Lets the runtime role record which phone holds a Pick or Count, and release it.
 *
 * 0291 left task_device_locks read only. The runtime role may now add a hold and end one: it can never change whose
 * hold it is, reopen or delete one. The restrictive policies repeat the activation rules in the database, so a hold
 * can only exist for a started, unended phone session of the same shop, inside that session's scope, on work its own
 * worker has claimed and is still doing. Opening inventory, Stow and Receive are not possible.
 *
 * No data is read or changed. The 0291 tenant policy and erasure grants stay as they are.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    GRANT INSERT (shop_id, task_type, task_id, phone_session_id), UPDATE (released_at, release_reason)
      ON public.task_device_locks TO sf_app;

    CREATE POLICY task_device_locks_activation ON public.task_device_locks AS RESTRICTIVE FOR INSERT TO sf_app
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.phone_sessions s
        WHERE s.id = task_device_locks.phone_session_id AND s.shop_id = task_device_locks.shop_id
          AND s.started_at IS NOT NULL AND s.ended_at IS NULL AND s.ends_at > now()
          AND (s.scope = 'all' OR (s.task_type = task_device_locks.task_type AND lower(s.task_id) = task_device_locks.task_id))
          AND CASE task_device_locks.task_type
            WHEN 'pick' THEN EXISTS (SELECT 1 FROM public.pick_batches b
              WHERE b.shop_id = s.shop_id AND b.pick_batch_id = task_device_locks.task_id::uuid
                AND b.status = 'picking' AND b.picked_by = s.user_id)
            WHEN 'count' THEN EXISTS (SELECT 1 FROM public.inventory_recount_tasks t
              WHERE t.shop_id = s.shop_id AND t.recount_task_id = task_device_locks.task_id::uuid
                AND t.purpose = 'cycle_count' AND t.status IN ('claimed', 'counting') AND t.claimed_by = s.user_id)
            ELSE false END));

    CREATE POLICY task_device_locks_release ON public.task_device_locks AS RESTRICTIVE FOR UPDATE TO sf_app
      USING (released_at IS NULL) WITH CHECK (released_at IS NOT NULL AND release_reason IS NOT NULL);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP POLICY task_device_locks_release ON public.task_device_locks;
    DROP POLICY task_device_locks_activation ON public.task_device_locks;
    REVOKE INSERT (shop_id, task_type, task_id, phone_session_id), UPDATE (released_at, release_reason)
      ON public.task_device_locks FROM sf_app;
  `);
}
