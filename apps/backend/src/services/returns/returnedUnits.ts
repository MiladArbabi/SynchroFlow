/**
 * Release D, D2: a unit is returned once the returns desk checked it in from a
 * customer. A refund alone and an undelivered parcel are not returns.
 * `rel` is the alias of refund_execution_line_items, `shop` a trusted column naming the shop.
 */
export const returnedUnitsSql = (rel: string, shop: string): string => `CASE WHEN ${rel}.processed_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM return_jobs rj WHERE rj.shop_id = ${shop} AND rj.origin = 'customer_return'
    AND (rj.return_job_id = ${rel}.return_job_id
      OR (${rel}.return_job_id IS NULL AND rj.lasyncro_refund_execution_id = ${rel}.lasyncro_refund_execution_id))
) THEN COALESCE(${rel}.quantity_received, 0) ELSE 0 END`;
