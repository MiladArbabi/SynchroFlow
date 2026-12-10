import type { Knex } from 'knex';

/**
 * MIGRATION 0260 — test vs commercial carrier bookings (SF-SHIP-S4-CARRIER-INTEROPERABILITY-001, attempt 11)
 * ------------------------------------------------------------------------------------------------------
 * Additive. Existing rows are commercial (false).
 *   carrier_label_purchase_attempts.test_booking  decided once at intent (provider test mode); sf_app has no UPDATE
 *                                                  privilege on it, so it cannot change after the attempt is created.
 *   order_shipment_tracking.test_label             copied from the attempt; ship confirmation refuses dispatch (and so
 *                                                  any Shopify fulfillment writeback) for an order with a test label.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE carrier_label_purchase_attempts ADD COLUMN test_booking boolean NOT NULL DEFAULT false;
    ALTER TABLE order_shipment_tracking ADD COLUMN test_label boolean NOT NULL DEFAULT false;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE order_shipment_tracking DROP COLUMN test_label;
    ALTER TABLE carrier_label_purchase_attempts DROP COLUMN test_booking;
  `);
}
