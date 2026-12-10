import type { Knex } from 'knex';

/**
 * MIGRATION 0257 — carrier interoperability (SF-SHIP-S4-CARRIER-INTEROPERABILITY-001)
 * --------------------------------------------------------------------------------
 * Additive. Nothing is backfilled.
 *   shop_shipping_rules.preferred_provider  the merchant's explicit label provider (existing Carrier Settings surface,
 *                                           no parallel settings). NULL = no explicit preference (eligible Shopify
 *                                           Shipping, else the single configured carrier).
 *   shop_carrier_settings.booking_agreement  explicit Shipmondo agreement choice (no default; unset → refused).
 *   carrier_label_purchase_attempts.provider_api  + 'shipmondo' (new adapter) and 'external' (a label generated outside
 *                                           SynchroFlow, associated with one parcel by an owner/admin; never purchased).
 */
const OLD_APIS = ['shippo', 'sendcloud_v3', 'sendcloud_v2'];
const NEW_APIS = [...OLD_APIS, 'shipmondo', 'external'];
const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE shop_shipping_rules ADD COLUMN preferred_provider varchar(32) NULL
      CONSTRAINT shop_shipping_rules_preferred_provider_ck
      CHECK (preferred_provider IN ('shopify_shipping', 'shippo', 'sendcloud', 'shipmondo'));
    GRANT UPDATE (preferred_provider) ON shop_shipping_rules TO sf_app;
    -- Whose carrier agreement a booking is charged under (Shipmondo: 'provider' = Shipmondo's agreement, billed by
    -- Shipmondo; 'own' = the merchant's own carrier agreement). Explicit merchant choice; NULL = not chosen → refused.
    ALTER TABLE shop_carrier_settings ADD COLUMN booking_agreement varchar(16) NULL
      CONSTRAINT shop_carrier_settings_booking_agreement_ck CHECK (booking_agreement IN ('provider', 'own'));
    ALTER TABLE carrier_label_purchase_attempts DROP CONSTRAINT carrier_label_purchase_attempts_provider_api_check;
    ALTER TABLE carrier_label_purchase_attempts ADD CONSTRAINT carrier_label_purchase_attempts_provider_api_check
      CHECK (provider_api IN (${list(NEW_APIS)}));
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE carrier_label_purchase_attempts DROP CONSTRAINT carrier_label_purchase_attempts_provider_api_check;
    ALTER TABLE carrier_label_purchase_attempts ADD CONSTRAINT carrier_label_purchase_attempts_provider_api_check
      CHECK (provider_api IN (${list(OLD_APIS)}));
    ALTER TABLE shop_carrier_settings DROP COLUMN booking_agreement;
    REVOKE UPDATE (preferred_provider) ON shop_shipping_rules FROM sf_app;
    ALTER TABLE shop_shipping_rules DROP COLUMN preferred_provider;
  `);
}
