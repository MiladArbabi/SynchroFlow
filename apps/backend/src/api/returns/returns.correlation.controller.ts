// apps/backend/src/api/returns/returns.correlation.controller.ts
//
// GET /api/v1/modules/returns/correlation
// ----------------------------------------
// Which supplier, and which delivery, did a returned unit come from?
//
// Release D, D2: a returned line counts for a supplier only when the units picked
// for it are known and all came from that supplier:
//   returned line -> order line -> confirmed pick -> unit scanned at picking
//   -> delivery line -> purchase order -> supplier
// The variant alone never decides it: several suppliers can deliver the same
// item. The return itself does not record which unit came back, so when a line
// holds units of two suppliers the supplier is unknown. Units settled by
// quantity were never identified, and a unit swapped at packing is not tracked
// per line, so both are unknown too. Unknown returns are shown, never shared
// out and never rated.

import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';

/**
 * `attributed`: every returned or refunded line of the shop with its supplier and delivery, or null where that is not
 * proven. `quantity` is what the returns desk received back from customers; `refunded` and `amount` are money. A refund
 * alone never counts as a return, and a parcel that could not be delivered says nothing about the supplier.
 */
// One grouped pass over all evidence: joining these lists to each other makes the time grow with the square of the returns.
const ATTRIBUTED_RETURNS = `
  WITH returned AS (
    SELECT o.lasyncro_order_id AS order_id, oru.lasyncro_variant_id AS variant_id,
           COALESCE(SUM(rel.quantity_received) FILTER (WHERE rel.processed_at IS NOT NULL AND COALESCE(own.origin, refund_job.origin) = 'customer_return'), 0) AS quantity,
           COALESCE(SUM(rel.refunded_quantity) FILTER (WHERE rel.lasyncro_refund_execution_id IS NOT NULL), 0) AS refunded,
           COALESCE(SUM(rel.refunded_amount) FILTER (WHERE rel.lasyncro_refund_execution_id IS NOT NULL), 0) AS amount
    FROM refund_execution_line_items rel
    JOIN order_revenue_units oru ON oru.lasyncro_revenue_unit_id = rel.lasyncro_revenue_unit_id
    JOIN orders o ON o.lasyncro_order_id = oru.lasyncro_order_id
    LEFT JOIN return_jobs own ON own.return_job_id = rel.return_job_id AND own.shop_id = :shopId
    LEFT JOIN return_jobs refund_job ON rel.return_job_id IS NULL AND refund_job.shop_id = :shopId
      AND refund_job.lasyncro_refund_execution_id = rel.lasyncro_refund_execution_id
    WHERE o.shop_id = :shopId
    GROUP BY 1, 2
    HAVING COALESCE(SUM(rel.quantity_received) FILTER (WHERE rel.processed_at IS NOT NULL AND COALESCE(own.origin, refund_job.origin) = 'customer_return'), 0) > 0
      OR bool_or(rel.lasyncro_refund_execution_id IS NOT NULL)
  ), line AS (
    SELECT r.order_id, r.variant_id, oli.lasyncro_line_item_id AS line_id, oli.quantity
    FROM returned r
    JOIN order_line_items oli ON oli.lasyncro_order_id = r.order_id AND oli.lasyncro_variant_id = r.variant_id
  ), pick AS (
    SELECT l.order_id, l.variant_id, psl.scan_id
    FROM line l
    JOIN pick_scan_log psl ON psl.shop_id = :shopId AND psl.lasyncro_line_item_id = l.line_id AND psl.status = 'confirmed'
  ), unit AS (
    SELECT DISTINCT p.order_id, p.variant_id, iu.lasyncro_unit_id, rj.receive_job_id, po.supplier_id,
           (po.supplier_id IS NOT NULL AND iu.identity_unverified IS NOT TRUE) AS proven
    FROM pick p
    JOIN pick_scan_unit_lineage pul ON pul.scan_id = p.scan_id AND pul.shop_id = :shopId
    JOIN inventory_units iu ON iu.shop_id = :shopId AND iu.lasyncro_unit_id = pul.lasyncro_unit_id
    LEFT JOIN receive_job_lines rjl ON rjl.receive_job_line_id = iu.receive_job_line_id AND rjl.shop_id = :shopId
    LEFT JOIN receive_jobs rj ON rj.receive_job_id = rjl.receive_job_id AND rj.shop_id = :shopId
    LEFT JOIN purchase_orders po ON po.id = rj.po_id AND po.shop_id = :shopId
  ), evidence (order_id, variant_id, returned, refunded, amount, ordered, unit, proven, supplier_id, receive_job_id, untracked) AS (
    SELECT r.order_id, r.variant_id, r.quantity, r.refunded, r.amount, 0, NULL, NULL::boolean, NULL::int, NULL::uuid, false FROM returned r
    UNION ALL
    SELECT l.order_id, l.variant_id, 0, 0, 0, l.quantity, NULL, NULL, NULL, NULL, false FROM line l
    UNION ALL
    SELECT u.order_id, u.variant_id, 0, 0, 0, 0, u.lasyncro_unit_id, u.proven, u.supplier_id, u.receive_job_id, false FROM unit u
    UNION ALL
    SELECT p.order_id, p.variant_id, 0, 0, 0, 0, NULL, NULL, NULL, NULL, true
    FROM pick p
    JOIN pick_scan_unit_settlement pus ON pus.scan_id = p.scan_id AND pus.shop_id = :shopId AND pus.released_at IS NULL
    UNION ALL
    SELECT l.order_id, l.variant_id, 0, 0, 0, 0, NULL, NULL, NULL, NULL, true
    FROM line l
    JOIN pack_replacement_acquisitions pra ON pra.shop_id = :shopId AND pra.lasyncro_line_item_id = l.line_id
  ), judged AS (
    SELECT variant_id, SUM(returned) AS quantity, SUM(refunded) AS refunded, SUM(amount) AS amount,
           MIN(supplier_id) AS supplier_id, MIN(receive_job_id::text)::uuid AS receive_job_id, COUNT(DISTINCT receive_job_id) AS jobs,
           COALESCE(bool_and(proven), false) AND COUNT(DISTINCT supplier_id) = 1 AND COUNT(unit) >= SUM(ordered) AND NOT bool_or(untracked) AS known
    FROM evidence
    GROUP BY order_id, variant_id
  ), attributed AS (
    SELECT variant_id, quantity, refunded, amount, CASE WHEN known THEN supplier_id END AS supplier_id,
           CASE WHEN known AND jobs = 1 THEN receive_job_id END AS receive_job_id
    FROM judged
  )`;

/** No returned unit means no rate, never 0%: a refund says nothing about whether the item came back. */
const RATE = 'CASE WHEN received > 0 AND returned > 0 THEN ROUND(returned / received * 100, 1) END';

export const httpGetReturnsCorrelation = async (req: Request, res: Response) => {
  try {
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    const { data, suppliers } = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      /**
       * One row for each item and delivery. A-013: the rate divides by what
       * that delivery brought in and was accepted, not by everything ever sold.
       */
      const batches = await trx.raw(`${ATTRIBUTED_RETURNS}, batch AS (
          SELECT a.variant_id, a.supplier_id, a.receive_job_id, SUM(a.quantity) AS returned, SUM(a.refunded) AS refunded, SUM(a.amount) AS amount,
                 COALESCE((SELECT SUM(rjl.quantity_accepted) FROM receive_job_lines rjl
                   WHERE rjl.shop_id = :shopId AND rjl.receive_job_id = a.receive_job_id AND rjl.lasyncro_variant_id = a.variant_id), 0) AS received
          FROM attributed a
          GROUP BY a.variant_id, a.supplier_id, a.receive_job_id
        )
        SELECT b.variant_id AS lasyncro_variant_id, v.title AS variant_title, v.sku, b.receive_job_id, rj.closed_at AS batch_received_at,
               b.supplier_id, s.name AS supplier_name, b.returned AS units_returned, b.refunded AS units_refunded, b.received AS units_received,
               ${RATE} AS return_rate_pct, b.amount AS revenue_lost
        FROM batch b
        LEFT JOIN variants v ON v.lasyncro_variant_id = b.variant_id AND v.shop_id = :shopId
        LEFT JOIN receive_jobs rj ON rj.receive_job_id = b.receive_job_id AND rj.shop_id = :shopId
        LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.shop_id = :shopId
        ORDER BY return_rate_pct DESC NULLS LAST, units_returned DESC, units_refunded DESC, b.variant_id, b.receive_job_id
        LIMIT 50`, { shopId });

      /**
       * One row for each supplier with a return or refund, over everything accepted from
       * it. Adding up the rows above would leave out deliveries nobody returned
       * from, and anything past the limit.
       */
      const totals = await trx.raw(`${ATTRIBUTED_RETURNS}, total AS (
          SELECT a.supplier_id, SUM(a.quantity) AS returned, SUM(a.refunded) AS refunded, COUNT(DISTINCT a.variant_id)::int AS sku_count,
                 COALESCE((SELECT SUM(rjl.quantity_accepted) FROM receive_job_lines rjl
                   JOIN receive_jobs rj ON rj.receive_job_id = rjl.receive_job_id AND rj.shop_id = :shopId
                   JOIN purchase_orders po ON po.id = rj.po_id AND po.shop_id = :shopId
                   WHERE rjl.shop_id = :shopId AND po.supplier_id = a.supplier_id), 0) AS received
          FROM attributed a
          GROUP BY a.supplier_id
        )
        SELECT t.supplier_id, s.name AS supplier_name, t.returned AS units_returned, t.refunded AS units_refunded, t.received AS units_received,
               ${RATE} AS return_rate_pct, t.sku_count
        FROM total t
        LEFT JOIN suppliers s ON s.id = t.supplier_id AND s.shop_id = :shopId
        ORDER BY return_rate_pct DESC NULLS LAST, units_returned DESC, units_refunded DESC, t.supplier_id`, { shopId });

      return { data: batches.rows, suppliers: totals.rows };
    });

    return res.status(200).json({ data, suppliers });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[RETURNS_CORRELATION_FAILED]', { error: message });
    return res.status(500).json({ error: `Failed to fetch returns correlation: ${message}` });
  }
};
