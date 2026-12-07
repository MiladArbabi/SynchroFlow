/**
 * Shared operational demand expression.
 * Historical revenue quantities remain immutable.
 * Amended orders derive demand from canonical line commitments
 * and successful Shopify fulfillment evidence.
 *
 * Requires order_revenue_units aliased as oru.
 */
export const EFFECTIVE_ORDER_DEMAND_SQL = `
  CASE WHEN EXISTS (
    SELECT 1
    FROM orders o
    WHERE o.lasyncro_order_id = oru.lasyncro_order_id
      AND o.shopify_amendment_revision_hash IS NOT NULL
  ) THEN (
    SELECT SUM(GREATEST(
      l.quantity - COALESCE((
        SELECT SUM(f.quantity)
        FROM order_line_shopify_fulfillments f
        WHERE f.lasyncro_line_item_id = l.lasyncro_line_item_id
          AND f.lasyncro_order_id = l.lasyncro_order_id
          AND f.fulfillment_status = 'success'
      ), 0),
      0
    ))
    FROM order_line_items l
    WHERE l.lasyncro_order_id = oru.lasyncro_order_id
      AND l.lasyncro_variant_id = oru.lasyncro_variant_id
  )
  ELSE oru.quantity - oru.fulfilled_quantity
  END
`;
