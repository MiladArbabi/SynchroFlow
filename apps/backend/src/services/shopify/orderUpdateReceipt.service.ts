export function pendingShopifyOrderUpdateSql(
  alias: 'o' | 'amendment_order'
): string {
  return `EXISTS (
    SELECT 1
    FROM external_order_identity_map eim
    JOIN integration_webhook_events e
      ON e.shop_id = eim.shop_id
      AND e.payload->>'admin_graphql_api_id' =
          'gid://shopify/Order/' || eim.external_order_id
    WHERE eim.shop_id = ${alias}.shop_id
      AND eim.lasyncro_order_id = ${alias}.lasyncro_order_id
      AND eim.platform = 'shopify'
      AND e.integration = 'shopify'
      AND e.event_type = 'orders/updated'
      AND e.verified = true
      AND e.processing_status IN ('received', 'failed')
  )`;
}
