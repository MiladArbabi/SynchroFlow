import type { Knex } from 'knex';

/**
 * 0301 — Release D, MAP-05 P6-B C2: a shop without a timezone says so.
 *
 * `shops.timezone` was NOT NULL DEFAULT 'UTC', so a shop that never supplied a timezone looked like a real UTC shop. NULL now means
 * "not set", and there is no default. Three kinds of rows:
 *  - 'UTC' chosen by the merchant ('manual') stays.
 *  - 'UTC' marked 'shopify' cannot be told from the old default, and what Shopify answered at the time is stored nowhere. It becomes
 *    NULL: the merchant confirms it once in Settings, or the next connection to Shopify fills it in.
 *  - A name from an older list that Postgres does not read gets its current name. The place and its clock do not change.
 * Every other value stays, also one that cannot be read: the application treats it as not set and asks for it.
 */
export const config = { transaction: true };

/** Names that browsers and Node still use, with their current names. A copy: a migration does not change with the application. */
export const LEGACY_ZONE_NAMES: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.shops ALTER COLUMN timezone DROP NOT NULL, ALTER COLUMN timezone DROP DEFAULT');
  // FORCE row-level security also hides every shop from the owning role. Lifted inside this transaction only (as in 0295).
  await knex.raw('ALTER TABLE public.shops NO FORCE ROW LEVEL SECURITY');
  await knex.raw(`UPDATE public.shops SET timezone = NULL WHERE timezone = 'UTC' AND timezone_source = 'shopify'`);
  await knex.raw(`UPDATE public.shops s SET timezone = n.current_name
    FROM jsonb_each_text(?::jsonb) AS n(older_name, current_name) WHERE s.timezone = n.older_name`, [JSON.stringify(LEGACY_ZONE_NAMES)]);
  await knex.raw('ALTER TABLE public.shops FORCE ROW LEVEL SECURITY');
}

export async function down(knex: Knex): Promise<void> {
  // The earlier schema cannot say "not set"; going back would present those shops as UTC shops. The lock comes first, so the answer
  // stays true until the column is changed. Row security off: a role that cannot see every shop gets an error, not "none".
  await knex.raw('LOCK TABLE public.shops IN ACCESS EXCLUSIVE MODE');
  await knex.raw('ALTER TABLE public.shops NO FORCE ROW LEVEL SECURITY');
  await knex.raw('SET LOCAL row_security = off');
  const unset = await knex.raw('SELECT 1 FROM public.shops WHERE timezone IS NULL LIMIT 1');
  if (unset.rows.length > 0) throw new Error('0301 down refused: a shop has no timezone, and the earlier schema would show it as UTC');
  await knex.raw(`ALTER TABLE public.shops ALTER COLUMN timezone SET DEFAULT 'UTC', ALTER COLUMN timezone SET NOT NULL`);
  await knex.raw('ALTER TABLE public.shops FORCE ROW LEVEL SECURITY');
}
