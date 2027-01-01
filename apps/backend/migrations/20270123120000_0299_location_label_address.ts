import type { Knex } from 'knex';

/**
 * Release D, canonical warehouse address, slice 2 (CA-9) — which address a location's last generated label carries.
 *
 * Additive only: one nullable column, nothing is backfilled. last_printed_at (0108) keeps the date. Together with the address of
 * today they give the label state, which is calculated and never stored: a date without an address is from before this migration.
 * No history: only the last label counts.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.warehouse_locations ADD COLUMN label_address text NULL');
}

export async function down(knex: Knex): Promise<void> {
  // Never discard what stands on labels in the warehouse. The lock comes first: it waits for labels that are being recorded and holds
  // back new ones until the column is gone, so the answer stays true. Row security off: a role that cannot see every shop gets an
  // error, not "none".
  await knex.raw('LOCK TABLE public.warehouse_locations IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  const used = await knex.raw('SELECT 1 FROM public.warehouse_locations WHERE label_address IS NOT NULL LIMIT 1');
  if (used.rows.length > 0) throw new Error('0299 down refused: label addresses are stored');
  await knex.raw('ALTER TABLE public.warehouse_locations DROP COLUMN label_address');
}
