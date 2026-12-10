import type { Knex } from 'knex';

/**
 * MIGRATION 0259 — nShift Delivery label purchasing (SF-SHIP-S4-CARRIER-INTEROPERABILITY-001, attempt 10)
 * ------------------------------------------------------------------------------------------------------
 * Additive. Nothing is backfilled.
 *   carrier_label_purchase_attempts.provider_api  + 'nshift'
 *   shop_shipping_rules.preferred_provider        + 'nshift'
 */
const APIS_BEFORE = ['shippo', 'sendcloud_v3', 'sendcloud_v2', 'shipmondo', 'external', 'shopify_shipping'];
const PREF_BEFORE = ['shopify_shipping', 'shippo', 'sendcloud', 'shipmondo'];
const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

const sql = (apis: string[], prefs: string[]) => `
  ALTER TABLE carrier_label_purchase_attempts DROP CONSTRAINT carrier_label_purchase_attempts_provider_api_check;
  ALTER TABLE carrier_label_purchase_attempts ADD CONSTRAINT carrier_label_purchase_attempts_provider_api_check
    CHECK (provider_api IN (${list(apis)}));
  ALTER TABLE shop_shipping_rules DROP CONSTRAINT shop_shipping_rules_preferred_provider_ck;
  ALTER TABLE shop_shipping_rules ADD CONSTRAINT shop_shipping_rules_preferred_provider_ck
    CHECK (preferred_provider IN (${list(prefs)}));
`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw(sql([...APIS_BEFORE, 'nshift'], [...PREF_BEFORE, 'nshift']));
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(sql(APIS_BEFORE, PREF_BEFORE));
}
