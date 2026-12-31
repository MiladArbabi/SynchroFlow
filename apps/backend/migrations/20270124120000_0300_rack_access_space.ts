import type { Knex } from 'knex';

/**
 * Release D, MAP-05 Package 5 (P5-1) — space a merchant wants free in front of and behind a rack.
 *
 * Additive only: two nullable columns, nothing is backfilled and there is no default. The existing `orientation` says which side
 * is the front. The space is drawn and can warn; it never takes part in overlap, placement or stock. That only storage racks have
 * it is a rule of the server.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE public.warehouse_locations
    ADD COLUMN access_front_m numeric(6,3) NULL,
    ADD COLUMN access_rear_m numeric(6,3) NULL,
    ADD CONSTRAINT warehouse_locations_access_space_check_0300 CHECK (
      (access_front_m IS NULL OR access_front_m BETWEEN 0.001 AND 999.999)
      AND (access_rear_m IS NULL OR access_rear_m BETWEEN 0.001 AND 999.999))`);
}

export async function down(knex: Knex): Promise<void> {
  // Never discard what a merchant entered. The lock comes first: it waits for sizes that are being saved and holds back new ones
  // until the columns are gone. Row security off: a role that cannot see every shop gets an error, not "none".
  await knex.raw('LOCK TABLE public.warehouse_locations IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  const used = await knex.raw('SELECT 1 FROM public.warehouse_locations WHERE access_front_m IS NOT NULL OR access_rear_m IS NOT NULL LIMIT 1');
  if (used.rows.length > 0) throw new Error('0300 down refused: rack access space is configured');
  await knex.raw(`ALTER TABLE public.warehouse_locations
    DROP CONSTRAINT warehouse_locations_access_space_check_0300,
    DROP COLUMN access_front_m,
    DROP COLUMN access_rear_m`);
}
