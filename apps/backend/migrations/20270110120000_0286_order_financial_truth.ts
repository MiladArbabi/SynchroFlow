import type { Knex } from 'knex';

/**
 * 0286 — AMD-2 (GH-1388): Shopify's present financial figures for an order, kept apart from its creation totals.
 *
 *   orders             current value, collected, refunded and outstanding money, Shopify's payment status, and the
 *                      time Shopify stated them. NULL means "not known yet"; readers then use the creation values.
 *                      payment_state stays the operational "was paid" flag that fulfilment eligibility reads.
 *   refund_executions  money returned by successful refund transactions, and money still pending.
 *   order_revenue_units_net
 *                      same columns and rows. An unamended unit whose unit price is only the rounding of its line
 *                      total (a discount spread over units) now returns the exact line total.
 *
 * Additive: no existing row, column, grant or policy changes. DOWN restores the 0253 view and drops the columns.
 */
export const config = { transaction: true };

const STATUSES = ['authorized', 'expired', 'paid', 'partially_paid', 'partially_refunded', 'pending', 'refunded', 'voided'];

const netView = (unamendedRevenue: string) => `
    CREATE OR REPLACE VIEW order_revenue_units_net
    WITH (security_invoker = true) AS
    SELECT
      ru.*,
      COALESCE(ref.refunded_quantity, 0::bigint) AS refunded_quantity,
      CASE
        WHEN o.shopify_amendment_revision_hash IS NULL
          THEN ru.quantity - COALESCE(ref.refunded_quantity, 0::bigint)
        ELSE amended."netQuantity"
      END AS net_quantity,
      CASE
        WHEN o.shopify_amendment_revision_hash IS NULL THEN ${unamendedRevenue}
        ELSE amended."netRevenue"
      END AS net_revenue
    FROM order_revenue_units ru
    JOIN orders o ON o.lasyncro_order_id = ru.lasyncro_order_id
    LEFT JOIN LATERAL (
      SELECT SUM(rel.refunded_quantity) AS refunded_quantity
      FROM refund_execution_line_items rel
      WHERE rel.lasyncro_revenue_unit_id = ru.lasyncro_revenue_unit_id
    ) ref ON true
    LEFT JOIN domain_events de
      ON de.shop_id = o.shop_id
      AND de.event_type = 'orders/amendment_applied'
      AND de.external_event_id = 'system:shopify:' || o.shopify_amendment_revision_hash || ':amendment'
    LEFT JOIN LATERAL (
      SELECT f."netQuantity", f."netRevenue"
      FROM jsonb_to_recordset(de.event_payload::jsonb -> 'variant_financials')
        AS f("variantId" uuid, "netQuantity" bigint, "netRevenue" numeric)
      WHERE f."variantId" = ru.lasyncro_variant_id
    ) amended ON true;`;

const REMAINING = '(ru.quantity - COALESCE(ref.refunded_quantity, 0::bigint))::numeric';
const BY_UNIT_PRICE = `(${REMAINING} * ru.unit_price)`;
/** Only a difference that rounding the unit price to two decimals can explain. */
const BY_LINE_TOTAL = `(
          CASE
            WHEN ru.quantity > 0 AND ABS(ru.line_total - ru.quantity * ru.unit_price) <= ru.quantity * 0.005
              THEN ROUND(ru.line_total * ${REMAINING} / ru.quantity, 2)
            ELSE ${BY_UNIT_PRICE}
          END)`;

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('orders', (table) => {
    table.string('shopify_financial_status', 32).nullable();
    table.decimal('current_total_price', 12, 2).nullable();
    table.decimal('current_subtotal_price', 12, 2).nullable();
    table.decimal('current_total_tax', 12, 2).nullable();
    table.decimal('total_received', 12, 2).nullable();
    table.decimal('total_refunded', 12, 2).nullable();
    table.decimal('total_outstanding', 12, 2).nullable();
    table.timestamp('financials_source_at', { useTz: true }).nullable();
  });
  await knex.raw(`
    ALTER TABLE orders ADD CONSTRAINT orders_shopify_financials_check CHECK (
      (shopify_financial_status IS NULL) = (financials_source_at IS NULL)
      AND (shopify_financial_status IS NULL OR shopify_financial_status IN (${STATUSES.map((s) => `'${s}'`).join(', ')}))
      AND (financials_source_at IS NOT NULL OR num_nonnulls(current_total_price, current_subtotal_price,
        current_total_tax, total_received, total_refunded, total_outstanding) = 0)
      AND num_nonnulls(current_total_price, current_subtotal_price, current_total_tax) IN (0, 3)
      AND num_nonnulls(total_received, total_refunded, total_outstanding) IN (0, 3)
      AND current_total_price >= 0 AND current_subtotal_price >= 0 AND current_total_tax >= 0
      AND total_refunded >= 0 AND total_received >= total_refunded
    )`);

  await knex.schema.alterTable('refund_executions', (table) => {
    table.decimal('returned_amount', 14, 2).nullable();
    table.decimal('pending_amount', 14, 2).nullable();
  });
  await knex.raw(netView(BY_LINE_TOTAL));
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(netView(BY_UNIT_PRICE));
  await knex.schema.alterTable('refund_executions', (table) => {
    table.dropColumns('returned_amount', 'pending_amount');
  });
  await knex.raw('ALTER TABLE orders DROP CONSTRAINT orders_shopify_financials_check');
  await knex.schema.alterTable('orders', (table) => {
    table.dropColumns('shopify_financial_status', 'current_total_price', 'current_subtotal_price', 'current_total_tax',
      'total_received', 'total_refunded', 'total_outstanding', 'financials_source_at');
  });
}
