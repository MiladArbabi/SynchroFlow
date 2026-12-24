import type { Knex } from 'knex';
import { hasPaidRevenue, outstandingPayment } from '../../../services/shopify/shopifyOrderFinancials.service.js';

/**
 * REVENUE METRICS
 * ----------------
 * Isolated revenue computation.
 * Pure read layer.
 */
export async function computeRevenueMetrics(
  trx: Knex.Transaction,
  shopId: string,
  snapshotCutoff: Date
) {

  /**
   * SAFE ACCESS: enforce DB row contracts for revenue metrics
   */
  type SumRow = { sum: number | string | null };

  function requireRow<T>(row: T | undefined, label: string): T {
    if (!row) {
      throw new Error(`[revenue.metrics] Missing ${label} — DB contract violation`);
    }
    return row;
  }

  const realizedRevenueRow = await trx('order_revenue_units_net as runet')
    .join('orders as o', 'o.lasyncro_order_id', 'runet.lasyncro_order_id')
    .where('o.shop_id', shopId)
    .andWhere('o.order_created_at', '<=', snapshotCutoff)
    .sum('runet.net_revenue as sum')
    .first();

  const realizedRevenue = Number(
    requireRow(realizedRevenueRow as SumRow | undefined, 'realizedRevenueRow').sum ?? 0
  );

  const pendingRevenueRow = await trx('order_revenue_units_net as runet')
    .join('orders as o', 'o.lasyncro_order_id', 'runet.lasyncro_order_id')
    .where('o.shop_id', shopId)
    .andWhere('o.order_created_at', '<=', snapshotCutoff)
    .whereRaw(hasPaidRevenue())
    /**
     * CRITICAL: enforce single fulfillment truth via NOT EXISTS
     * Prevents row multiplication from multiple fulfillment records
     */
    .whereNotExists(
      trx('order_fulfillment_status as ofs')
        .select(1)
        .whereRaw('ofs.lasyncro_order_id = o.lasyncro_order_id')
        .andWhere('ofs.status', 'fulfilled')
    )
    .sum('runet.net_revenue as sum')
    .first();

  const pendingRevenue = Number(
    requireRow(pendingRevenueRow as SumRow | undefined, 'pendingRevenueRow').sum ?? 0
  );

  // Money customers still owe. Not revenue exposed to operational delays: that is blocked_revenue (constraints) and
  // sla_breach_24h_revenue (SLA). The persisted name at_risk_revenue is kept for schema and API compatibility.
  const atRiskRevenueRow = await trx('orders as o')
    .where('o.shop_id', shopId)
    .andWhere('o.order_created_at', '<=', snapshotCutoff)
    .whereNotExists(
      trx('order_fulfillment_status as ofs')
        .select(1)
        .whereRaw('ofs.lasyncro_order_id = o.lasyncro_order_id')
        .andWhere('ofs.status', 'cancelled')
    )
    .select(trx.raw(`SUM(${outstandingPayment()}) AS sum`))
    .first();

  const atRiskRevenue = Number(
    requireRow(atRiskRevenueRow as SumRow | undefined, 'atRiskRevenueRow').sum ?? 0
  );

  return {
    realizedRevenue,
    pendingRevenue,
    atRiskRevenue,
  };
}