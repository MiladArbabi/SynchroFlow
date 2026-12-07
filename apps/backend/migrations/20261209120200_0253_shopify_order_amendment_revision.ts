import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('orders', table => {
    table.timestamp('shopify_amendment_revision_at', {
      useTz: true,
    }).nullable();

    table.jsonb('shopify_amendment_pending').nullable();

    table.string('shopify_amendment_revision_hash', 64)
      .nullable();
  });

  await knex.raw(`
    ALTER TABLE orders
    ADD CONSTRAINT orders_shopify_amendment_revision_check
    CHECK (
      (
        shopify_amendment_revision_at IS NULL
        AND shopify_amendment_revision_hash IS NULL
      )
      OR
      (
        shopify_amendment_revision_at IS NOT NULL
        AND shopify_amendment_revision_hash IS NOT NULL
        AND shopify_amendment_revision_hash ~ '^[0-9a-f]{64}$'
      )
    )
  `);

  await knex.raw(`
    CREATE OR REPLACE VIEW order_revenue_units_net
    WITH (security_invoker = true) AS
    SELECT
      ru.*,
      COALESCE(ref.refunded_quantity, 0::bigint)
        AS refunded_quantity,
      CASE
        WHEN o.shopify_amendment_revision_hash IS NULL
          THEN ru.quantity -
            COALESCE(ref.refunded_quantity, 0::bigint)
        ELSE amended."netQuantity"
      END AS net_quantity,
      CASE
        WHEN o.shopify_amendment_revision_hash IS NULL
          THEN (
            ru.quantity -
            COALESCE(ref.refunded_quantity, 0::bigint)
          )::numeric * ru.unit_price
        ELSE amended."netRevenue"
      END AS net_revenue
    FROM order_revenue_units ru
    JOIN orders o
      ON o.lasyncro_order_id = ru.lasyncro_order_id
    LEFT JOIN LATERAL (
      SELECT SUM(rel.refunded_quantity) AS refunded_quantity
      FROM refund_execution_line_items rel
      WHERE rel.lasyncro_revenue_unit_id =
        ru.lasyncro_revenue_unit_id
    ) ref ON true
    LEFT JOIN domain_events de
      ON de.shop_id = o.shop_id
      AND de.event_type = 'orders/amendment_applied'
      AND de.external_event_id =
        'system:shopify:' ||
        o.shopify_amendment_revision_hash ||
        ':amendment'
    LEFT JOIN LATERAL (
      SELECT f."netQuantity", f."netRevenue"
      FROM jsonb_to_recordset(
        de.event_payload::jsonb -> 'variant_financials'
      ) AS f(
        "variantId" uuid,
        "netQuantity" bigint,
        "netRevenue" numeric
      )
      WHERE f."variantId" = ru.lasyncro_variant_id
    ) amended ON true;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE OR REPLACE VIEW order_revenue_units_net
    WITH (security_invoker = true) AS
    SELECT
      ru.*,
      COALESCE(SUM(rel.refunded_quantity), 0) AS refunded_quantity,
      (
        ru.quantity - COALESCE(SUM(rel.refunded_quantity), 0)
      ) AS net_quantity,
      (
        ru.quantity - COALESCE(SUM(rel.refunded_quantity), 0)
      ) * ru.unit_price AS net_revenue
    FROM order_revenue_units ru
    LEFT JOIN refund_execution_line_items rel
      ON rel.lasyncro_revenue_unit_id =
        ru.lasyncro_revenue_unit_id
    GROUP BY ru.lasyncro_revenue_unit_id;
  `);

  await knex.raw(`
    ALTER TABLE orders
    DROP CONSTRAINT orders_shopify_amendment_revision_check
  `);

  await knex.schema.alterTable('orders', table => {
    table.dropColumn('shopify_amendment_pending');
    table.dropColumn('shopify_amendment_revision_at');
    table.dropColumn('shopify_amendment_revision_hash');
  });
}
