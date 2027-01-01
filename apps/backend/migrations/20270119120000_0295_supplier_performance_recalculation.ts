import type { Knex } from 'knex';

/**
 * 0295 — Release D, D2: recalculate the stored On time and Defects of existing suppliers once.
 *
 * They are otherwise recalculated only when a delivery is received, so a wrong figure would stay visible until then.
 * Same rules as supplierRating.service.ts. Writes three figures (and updated_at) on suppliers and nothing else: no stock, order,
 * delivery or defect record changes. A supplier without the records a figure needs keeps what it has.
 */
export const config = { transaction: true };

const TABLES = ['suppliers', 'purchase_orders', 'receive_jobs', 'receive_job_lines', 'receive_exceptions'];

export async function up(knex: Knex): Promise<void> {
  // FORCE row-level security also hides every shop's rows from the owning role. Lifted inside this transaction only.
  for (const table of TABLES) await knex.raw(`ALTER TABLE public.${table} NO FORCE ROW LEVEL SECURITY`);
  await knex.raw(`
    UPDATE public.suppliers s
       SET on_time_rate = r.on_time_rate, avg_delivery_days = r.avg_delivery_days, updated_at = now()
      FROM (
        SELECT shop_id, supplier_id,
               ROUND(100.0 * COUNT(*) FILTER (WHERE dated AND actual_delivery_date <= expected_delivery_date)
                 / NULLIF(COUNT(*) FILTER (WHERE dated), 0), 2) AS on_time_rate,
               ROUND(AVG(actual_delivery_date - expected_delivery_date) FILTER (WHERE dated), 2) AS avg_delivery_days
          FROM (SELECT *, status = 'received' AND actual_delivery_date IS NOT NULL AND expected_delivery_date IS NOT NULL AS dated
                  FROM public.purchase_orders WHERE status IN ('received', 'partially_received')) po
         GROUP BY shop_id, supplier_id
      ) r
     WHERE s.shop_id = r.shop_id AND s.id = r.supplier_id`);
  await knex.raw(`
    UPDATE public.suppliers s
       SET defect_rate = r.defect_rate, updated_at = now()
      FROM (
        SELECT po.shop_id, po.supplier_id,
               ROUND(100.0 * SUM(d.units) / NULLIF(SUM(GREATEST(l.quantity_accepted + l.quantity_rejected + COALESCE(l.quantity_held_recoverable, 0), d.units)), 0), 2) AS defect_rate
          FROM public.receive_job_lines l
          JOIN public.receive_jobs j ON j.receive_job_id = l.receive_job_id AND j.shop_id = l.shop_id AND j.status::text <> 'cancelled'
          JOIN public.purchase_orders po ON po.id = j.po_id AND po.shop_id = l.shop_id
         CROSS JOIN LATERAL (SELECT COALESCE(SUM(e.quantity_affected), 0) AS units FROM public.receive_exceptions e
                 WHERE e.shop_id = l.shop_id AND e.receive_job_line_id = l.receive_job_line_id
                   AND e.exception_type = 'defect' AND e.superseded_at IS NULL) d
         WHERE l.inspection_complete
         GROUP BY po.shop_id, po.supplier_id
      ) r
     WHERE s.shop_id = r.shop_id AND s.id = r.supplier_id AND r.defect_rate IS NOT NULL`);
  for (const table of TABLES) await knex.raw(`ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY`);
}

/** The earlier figures were wrong and are not kept; the next delivery recalculates them with the deployed rules. */
export async function down(): Promise<void> {}
