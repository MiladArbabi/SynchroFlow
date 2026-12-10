import type { Knex } from 'knex';

/**
 * MIGRATION 0258 — native Shopify Shipping (SF-SHIP-S4-CARRIER-INTEROPERABILITY-001, attempt 5)
 * ------------------------------------------------------------------------------------------
 * Additive. Nothing is backfilled.
 *   shop_shipping_rules.shopify_shipping_confirmed_{by,at}  an owner/admin confirmed Shopify Shipping is set up for
 *        the store (Shopify Shipping terms accepted). No Admin API exposes that, so eligibility is never inferred and
 *        never established by a billable purchase. Recorded whole (who + when) or not at all.
 *   carrier_label_purchase_attempts.provider_api  + 'shopify_shipping'.
 */
const BEFORE = ['shippo', 'sendcloud_v3', 'sendcloud_v2', 'shipmondo', 'external'];
const AFTER = [...BEFORE, 'shopify_shipping'];
const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE shop_shipping_rules
      ADD COLUMN shopify_shipping_confirmed_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      ADD COLUMN shopify_shipping_confirmed_at timestamptz NULL,
      ADD CONSTRAINT shop_shipping_rules_shopify_shipping_confirmed_ck
        CHECK ((shopify_shipping_confirmed_by IS NULL) = (shopify_shipping_confirmed_at IS NULL));
    GRANT UPDATE (shopify_shipping_confirmed_by, shopify_shipping_confirmed_at) ON shop_shipping_rules TO sf_app;
    ALTER TABLE carrier_label_purchase_attempts DROP CONSTRAINT carrier_label_purchase_attempts_provider_api_check;
    ALTER TABLE carrier_label_purchase_attempts ADD CONSTRAINT carrier_label_purchase_attempts_provider_api_check
      CHECK (provider_api IN (${list(AFTER)}));
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE carrier_label_purchase_attempts DROP CONSTRAINT carrier_label_purchase_attempts_provider_api_check;
    ALTER TABLE carrier_label_purchase_attempts ADD CONSTRAINT carrier_label_purchase_attempts_provider_api_check
      CHECK (provider_api IN (${list(BEFORE)}));
    REVOKE UPDATE (shopify_shipping_confirmed_by, shopify_shipping_confirmed_at) ON shop_shipping_rules FROM sf_app;
    ALTER TABLE shop_shipping_rules DROP CONSTRAINT shop_shipping_rules_shopify_shipping_confirmed_ck,
      DROP COLUMN shopify_shipping_confirmed_at, DROP COLUMN shopify_shipping_confirmed_by;
  `);
}
