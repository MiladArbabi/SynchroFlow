import type { Knex } from 'knex';

/**
 * PLAN-ACCESS-01 B4 — the owner's choice of who has a work seat when a shop has
 * more members than its plan includes.
 *
 * Empty means "not chosen", which is right for every existing row: no default
 * and no backfill. It never removes access by itself; the plan's allowance and
 * this choice are read together (workSeat.service.ts).
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.shop_memberships ADD COLUMN seat_selected_at timestamptz');
  // One order can have several returns with different workers. Keep the exact
  // source of new restocks without guessing the provenance of older tasks.
  await knex.raw(`ALTER TABLE public.stow_tasks ADD COLUMN return_job_id uuid
    REFERENCES public.return_jobs(return_job_id) ON DELETE SET NULL`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.stow_tasks DROP COLUMN return_job_id');
  await knex.raw('ALTER TABLE public.shop_memberships DROP COLUMN seat_selected_at');
}
