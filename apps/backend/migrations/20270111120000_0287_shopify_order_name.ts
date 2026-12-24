import type { Knex } from 'knex';

/**
 * 0287 — Release B: keep Shopify's own order name (the merchant's reference, custom prefix and suffix included)
 * on the canonical external order identity.
 *
 * Additive: one nullable column, filled for existing orders from the Shopify payloads already stored for them. No
 * provider call and no other row or value changes. An order with no stored name stays NULL; a later sync or order
 * update fills it. Nothing is ever derived from the numeric ID.
 */
export const config = { transaction: true };

const TABLES = ['external_order_identity_map', 'domain_events'];

/** Runs as the table owner across shops; each name is matched to its identity within the same shop only. */
export const RECOVER_ORDER_NAMES_SQL = `
  UPDATE public.external_order_identity_map m
     SET external_order_name = s.name
    FROM (
      SELECT DISTINCT ON (e.shop_id, external_order_id)
             e.shop_id,
             regexp_replace(e.event_payload->>'id', '^gid://shopify/Order/', '') AS external_order_id,
             e.event_payload->>'name' AS name
        FROM public.domain_events e
       WHERE e.event_type IN ('orders/create', 'orders/sync', 'orders/paid')
         AND btrim(COALESCE(e.event_payload->>'name', '')) <> ''
       ORDER BY e.shop_id, external_order_id, e.id DESC
    ) s
   WHERE m.shop_id = s.shop_id AND m.platform = 'shopify'
     AND m.external_order_id = s.external_order_id AND m.external_order_name IS NULL`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.external_order_identity_map ADD COLUMN external_order_name text NULL');
  for (const table of TABLES) await knex.raw(`ALTER TABLE public.${table} NO FORCE ROW LEVEL SECURITY`);
  await knex.raw(RECOVER_ORDER_NAMES_SQL);
  for (const table of TABLES) await knex.raw(`ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE public.external_order_identity_map DROP COLUMN external_order_name');
}
