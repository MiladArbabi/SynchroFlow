import { Knex } from 'knex';
import { readShopDayStart, resolveShopTimezone } from '../services/shop/shopClock.service.js';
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
 * Days are the shop's: the Shop Clock gives the moment at which each begins, and Postgres only compares moments. Without a usable
 * timezone they are UTC days, so that the projection goes on. Overview does not read these rows: it adds up the sales of today and
 * yesterday itself (overviewPulse.resolver.ts), so it is right at once after a change of timezone that did not run this projection.
 *
 * Guarantees:
 * - deterministic aggregation
 * - replay-safe rebuild
 */
const DAY_MS = 86_400_000;
const dateOf = (dayNumber: number) => new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);

export async function projectRevenueDaily(
  trx: Knex.Transaction,
  shopId: string,
  aggregateVersion: number,
  eventAnchor: Date
) {

  // AMD-2: every day with orders is read, so a day that no longer has a paid one can be returned to zero.
  const paid = hasPaidRevenue();
  // Held until the end: a change of timezone waits for this projection, or this one reads the new timezone. Days never mix the two.
  const shop = await trx('shops').where({ id: shopId }).forShare().first('timezone');
  const zone = resolveShopTimezone(shop?.timezone) ?? 'UTC';
  // Which 24-hour stretches since 1970 have orders. A shop day of such an order starts at most one stretch earlier or later.
  const stretch = 'floor(extract(epoch from o.order_created_at) / 86400)::int';
  const stretches: number[] = (await trx('orders as o').where('o.shop_id', shopId).distinct(trx.raw(`${stretch} as n`))).map((row) => row.n);
  const dates = [...new Set(stretches.flatMap((n) => [n - 1, n, n + 1]))].sort((a, b) => a - b).map(dateOf);
  const starts = dates.map((date) => readShopDayStart(zone, date)!.toISOString());
  const days: any[] = await trx('order_revenue_units_net as runet')
    .join('orders as o', 'o.lasyncro_order_id', 'runet.lasyncro_order_id')
    // P6-B C4: risk is kept per version, so an order can have many rows. Only the current one counts, or its revenue would count
    // once for each.
    .joinRaw(`LEFT JOIN LATERAL (SELECT is_at_risk FROM order_risk_snapshot WHERE lasyncro_order_id = o.lasyncro_order_id
      ORDER BY aggregate_version DESC LIMIT 1) ors ON true`)
    .where('o.shop_id', shopId)
    // An order that arrived since the read above is counted by its own projection.
    .whereRaw(`${stretch} = ANY(?::int[])`, [stretches])
    .select(
      // The last day that had begun at the moment of the sale.
      trx.raw(`(?::text[])[width_bucket(o.order_created_at, ?::timestamptz[])] as revenue_date`, [dates, starts]),
      trx.raw(`COALESCE(SUM(runet.net_revenue) FILTER (WHERE ${paid}), 0) as gross_revenue`),
      trx.raw(`COUNT(DISTINCT o.lasyncro_order_id) FILTER (WHERE ${paid}) as order_count`),
      trx.raw(`COALESCE(SUM(runet.net_revenue) FILTER (WHERE ${paid} AND ors.is_at_risk = true), 0) as at_risk_revenue`)
    )
    .groupByRaw('1');
  const dailyRows = days.filter((day) => Number(day.order_count) > 0);

  // A day whose orders have all been refunded or voided keeps no earlier figure.
  const unpaidDays = days.filter((day) => Number(day.order_count) === 0).map((day) => day.revenue_date);
  if (unpaidDays.length) {
    await trx('revenue_projection_daily').where({ shop_id: shopId }).whereIn('revenue_date', unpaidDays)
      .update({ gross_revenue: 0, order_count: 0, at_risk_revenue: 0, evaluated_at: eventAnchor, updated_at: new Date() });
  }

  // After a change of timezone a sale can belong to the day before or after. Its earlier day keeps no figure, or it would count
  // twice. Only days that a sale still in the records can have been on in another timezone (UTC-12 to UTC+14): a day that no
  // record explains is left as it is.
  await trx('revenue_projection_daily as r').where('r.shop_id', shopId)
    .where((figure) => figure.whereNot('r.gross_revenue', 0).orWhereNot('r.order_count', 0).orWhereNot('r.at_risk_revenue', 0))
    .whereNotIn('r.revenue_date', days.map((day) => day.revenue_date))
    .whereExists(trx('order_revenue_units_net as n').join('orders as o', 'o.lasyncro_order_id', 'n.lasyncro_order_id').where('o.shop_id', shopId)
      .whereRaw(`o.order_created_at >= r.revenue_date::timestamp AT TIME ZONE 'UTC' - interval '14 hours'
        AND o.order_created_at < r.revenue_date::timestamp AT TIME ZONE 'UTC' + interval '36 hours'`).select(trx.raw('1')))
    .update({ gross_revenue: 0, order_count: 0, at_risk_revenue: 0, evaluated_at: eventAnchor, updated_at: new Date() });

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
