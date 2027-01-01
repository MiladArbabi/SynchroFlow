// apps/backend/src/services/suppliers/supplierRating.service.ts
//
// Supplier Rating Service
// -----------------------
// Recomputes on_time_rate, fill_rate, avg_delivery_days for a supplier.
//
// Called after every receive action:
//   - httpUpdatePoStatus (status → received / partially_received / shipped+date)
//   - httpReceiveShipment (legacy direct-receive path)
//   - closeReceiveJob (WMS receive job close — FEAT-004)
//
// defect_rate is intentionally NOT recomputed here.
// It is sourced from receive_exceptions and recomputed separately
// after closeReceiveJob via recomputeSupplierDefectRate (Issue 004).
//
// avg_delivery_days: mean of (actual - expected) in days across complete, dated POs.
//   Negative = early. Positive = late.

import { Knex } from 'knex';

/**
 * Recomputes on_time_rate, fill_rate, and avg_delivery_days for a supplier.
 * Must be called within an active transaction that has SET LOCAL app.current_tenant.
 */
export async function recomputeSupplierRating(
  trx: Knex | Knex.Transaction,
  shopId: number,
  supplierId: number
): Promise<void> {
  const pos = await (trx as any)('purchase_orders as po')
    .leftJoin('purchase_order_line_items as li', function (this: any) {
      this.on('li.po_id', 'po.id').andOn('li.shop_id', (trx as any).raw('?', [shopId]));
    })
    .where({ 'po.supplier_id': supplierId, 'po.shop_id': shopId })
    .whereIn('po.status', ['received', 'partially_received'])
    .groupBy('po.id', 'po.status', 'po.expected_delivery_date', 'po.actual_delivery_date')
    .select(
      'po.id',
      'po.status',
      'po.expected_delivery_date',
      'po.actual_delivery_date',
      (trx as any).raw('COALESCE(SUM(li.quantity_ordered), 0) as total_ordered'),
      (trx as any).raw('COALESCE(SUM(li.quantity_received), 0) as total_received')
    );

  if (pos.length === 0) return;

  const totalOrdered = pos.reduce((sum: number, p: any) => sum + Number(p.total_ordered), 0);
  const totalReceived = pos.reduce((sum: number, p: any) => sum + Number(p.total_received), 0);

  // Release D, D2: only a complete order with both dates can be on time or late.
  // Without one, both figures are unknown, never 0%. Mirrored by migration 0295.
  const settled = pos.filter((p: any) => p.status === 'received' && p.actual_delivery_date && p.expected_delivery_date);
  const on_time_rate = settled.length > 0
    ? (settled.filter((p: any) => new Date(p.actual_delivery_date) <= new Date(p.expected_delivery_date)).length / settled.length) * 100
    : null;
  const fill_rate = totalOrdered > 0 ? (totalReceived / totalOrdered) * 100 : null;

  const avg_delivery_days =
    settled.length > 0
      ? settled.reduce((sum: number, p: any) => {
          const diff =
            (new Date(p.actual_delivery_date).getTime() -
              new Date(p.expected_delivery_date).getTime()) /
            (1000 * 60 * 60 * 24);
          return sum + diff;
        }, 0) / settled.length
      : null;

  await (trx as any)('suppliers')
    .where({ id: supplierId, shop_id: shopId })
    .update({
      on_time_rate: on_time_rate !== null ? on_time_rate.toFixed(2) : null,
      fill_rate: fill_rate !== null ? fill_rate.toFixed(2) : null,
      avg_delivery_days: avg_delivery_days !== null ? avg_delivery_days.toFixed(2) : null,
      updated_at: new Date(),
    });
}

/**
 * Recomputes defect_rate for a supplier from receive_exceptions.
 * Called after closeReceiveJob — receive exceptions reflect supplier quality,
 * not fulfilment errors (those live in pick exceptions).
 *
 * defect_rate = defective units / all delivered units (accepted, rejected and held).
 * Release D, D2: a resolved defect was still delivered defective, so it counts.
 * A superseded one was a miscount (S8-C5 Recount) and does not. Only finished
 * lines count; packaging_damage etc. are not defects. Mirrored by migration 0295.
 */
export async function recomputeSupplierDefectRate(
  trx: Knex | Knex.Transaction,
  shopId: number,
  supplierId: number
): Promise<void> {
  const { rows } = await trx.raw(`
    SELECT SUM(d.units) AS defective,
           SUM(GREATEST(l.quantity_accepted + l.quantity_rejected + COALESCE(l.quantity_held_recoverable, 0), d.units)) AS delivered
    FROM receive_job_lines l
    JOIN receive_jobs j ON j.receive_job_id = l.receive_job_id AND j.shop_id = l.shop_id AND j.status::text <> 'cancelled'
    JOIN purchase_orders po ON po.id = j.po_id AND po.shop_id = l.shop_id
    CROSS JOIN LATERAL (SELECT COALESCE(SUM(e.quantity_affected), 0) AS units FROM receive_exceptions e
      WHERE e.shop_id = l.shop_id AND e.receive_job_line_id = l.receive_job_line_id
        AND e.exception_type = 'defect' AND e.superseded_at IS NULL) d
    WHERE l.shop_id = :shopId AND po.supplier_id = :supplierId AND l.inspection_complete`, { shopId, supplierId });

  const delivered = Number(rows[0]?.delivered ?? 0);
  if (delivered === 0) return;
  const defect_rate = (Number(rows[0].defective) / delivered) * 100;

  await (trx as any)('suppliers')
    .where({ id: supplierId, shop_id: shopId })
    .update({
      defect_rate: defect_rate.toFixed(2),
      updated_at: new Date(),
    });
}
