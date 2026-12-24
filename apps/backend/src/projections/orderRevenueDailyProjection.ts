import { Knex } from 'knex';
import { hasPaidRevenue } from '../services/shopify/shopifyOrderFinancials.service.js';

/**
 * ORDER REVENUE DAILY PROJECTION
 * ------------------------------
 * Aggregates deterministic daily revenue metrics.
 *
 * Source tables:
 * - order_revenue_units_net
 * - orders
 *
 * Guarantees:
 * - deterministic aggregation
 * - replay-safe rebuild
 */
export async function projectRevenueDaily(
  trx: Knex.Transaction,
  shopId: string,
  aggregateVersion: number,
  eventAnchor: Date
) {

  // AMD-2: every day with orders is read, so a day that no longer has a paid one can be returned to zero.
  const paid = hasPaidRevenue();
  const days: any[] = await trx('order_revenue_units_net as runet')
    .join('orders as o', 'o.lasyncro_order_id', 'runet.lasyncro_order_id')
    .join('shops as s', 's.id', 'o.shop_id')
    .leftJoin('order_risk_snapshot as ors', 'ors.lasyncro_order_id', 'o.lasyncro_order_id')
    .where('o.shop_id', shopId)
    .select(
      trx.raw(`(o.order_created_at AT TIME ZONE COALESCE(s.timezone, 'UTC'))::date as revenue_date`),
      trx.raw(`COALESCE(SUM(runet.net_revenue) FILTER (WHERE ${paid}), 0) as gross_revenue`),
      trx.raw(`COUNT(DISTINCT o.lasyncro_order_id) FILTER (WHERE ${paid}) as order_count`),
      trx.raw(`COALESCE(SUM(runet.net_revenue) FILTER (WHERE ${paid} AND ors.is_at_risk = true), 0) as at_risk_revenue`)
    )
    .groupByRaw(`(o.order_created_at AT TIME ZONE COALESCE(s.timezone, 'UTC'))::date`);
  const dailyRows = days.filter((day) => Number(day.order_count) > 0);

  // A day whose orders have all been refunded or voided keeps no earlier figure.
  const unpaidDays = days.filter((day) => Number(day.order_count) === 0).map((day) => day.revenue_date);
  if (unpaidDays.length) {
    await trx('revenue_projection_daily').where({ shop_id: shopId }).whereIn('revenue_date', unpaidDays)
      .update({ gross_revenue: 0, order_count: 0, at_risk_revenue: 0, evaluated_at: eventAnchor, updated_at: new Date() });
  }

  for (const row of dailyRows) {

    await trx('revenue_projection_daily')
      .insert({
        shop_id: shopId,
        revenue_date: row.revenue_date,
        gross_revenue: Number(row.gross_revenue ?? 0),
        order_count: Number(row.order_count ?? 0),
        at_risk_revenue: Number(row.at_risk_revenue ?? 0),
        /**
         * DETERMINISTIC TIMESTAMP RULE
         * ----------------------------
         * Projection timestamps must derive from
         * canonical domain event time.
         *
         * Wall-clock timestamps break deterministic rebuilds.
         */
        evaluated_at: eventAnchor
      })
      // CONFLICT POLICY:
      // - Type: DAILY_REVENUE_AGGREGATION
      // - Strategy: UPSERT_EXPLICIT
      // - Rationale: ensure deterministic aggregation rebuilds per (shop_id, date)
      .onConflict(['shop_id', 'revenue_date'])
      .merge({
        // EXPLICIT MERGE POLICY: deterministic daily aggregation overwrite
        gross_revenue: trx.raw('EXCLUDED.gross_revenue'),
        order_count: trx.raw('EXCLUDED.order_count'),
        at_risk_revenue: trx.raw('EXCLUDED.at_risk_revenue'),
        evaluated_at: trx.raw('EXCLUDED.evaluated_at'),
        updated_at: new Date(),
      });
  }
}
