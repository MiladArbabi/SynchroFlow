import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER VIEW order_revenue_units_net
    SET (security_invoker = true);
  `);
}

export async function down(_knex: Knex): Promise<void> {
  // Intentionally preserve tenant isolation during rollback.
}
