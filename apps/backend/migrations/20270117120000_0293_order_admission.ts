import type { Knex } from 'knex';

/**
 * PLAN-ACCESS-01 B2 (owner decision N3) — the plan and time an order was
 * started (released for picking).
 *
 * Both fields are optional and stay empty for every existing order: an order
 * already in a batch finishes normally and uses none of Basic's 50 places.
 * There is no default and no backfill, so existing rows are not rewritten.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.orders
      ADD COLUMN admitted_plan text,
      ADD COLUMN admitted_at timestamptz,
      ADD CONSTRAINT orders_admission_valid CHECK (
        (admitted_plan IS NULL) = (admitted_at IS NULL)
        AND (admitted_plan IS NULL OR admitted_plan IN ('starter', 'core', 'growth', 'scale'))
      );
    CREATE INDEX orders_basic_admission_idx ON public.orders (shop_id, admitted_at)
      WHERE admitted_plan = 'starter';
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP INDEX public.orders_basic_admission_idx;
    ALTER TABLE public.orders
      DROP CONSTRAINT orders_admission_valid,
      DROP COLUMN admitted_at,
      DROP COLUMN admitted_plan;
  `);
}
