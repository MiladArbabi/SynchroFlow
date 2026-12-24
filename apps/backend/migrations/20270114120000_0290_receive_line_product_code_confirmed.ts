import type { Knex } from 'knex';

/**
 * 0290 — GH-1396. Records, per Receive line, that the operator confirmed the laSyncro product code (LSP-) is on the
 * box or bin and at the packing table, with who confirmed it and when.
 *
 * This is product-level evidence only. It never says an individual unit was labelled or scanned: that stays
 * inventory_units.label_printed_at. NULL means "never confirmed"; there is no backfill.
 *
 * As in 0209, losing the user never deletes the evidence: the actor becomes NULL and the time stays.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('receive_job_lines', (t) => {
    t.timestamp('product_code_confirmed_at', { useTz: true }).nullable();
    t.integer('product_code_confirmed_by').nullable().references('id').inTable('users').onDelete('SET NULL');
  });
  await knex.raw(`
    ALTER TABLE receive_job_lines ADD CONSTRAINT receive_line_product_code_confirmation_valid
      CHECK (product_code_confirmed_by IS NULL OR product_code_confirmed_at IS NOT NULL)
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Fail closed, as 0209 does: recorded operator evidence outranks rollback convenience.
  await knex.raw('LOCK TABLE receive_job_lines IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  if (await knex('receive_job_lines').whereNotNull('product_code_confirmed_at').first('receive_job_line_id')) {
    throw new Error('MIGRATION_0290_DOWN_BLOCKED: recorded product-code confirmations exist');
  }
  await knex.raw('ALTER TABLE receive_job_lines DROP CONSTRAINT receive_line_product_code_confirmation_valid');
  await knex.schema.alterTable('receive_job_lines', (t) => {
    t.dropColumns('product_code_confirmed_at', 'product_code_confirmed_by');
  });
}
