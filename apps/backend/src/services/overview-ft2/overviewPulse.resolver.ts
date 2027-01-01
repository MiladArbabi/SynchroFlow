// apps/backend/src/services/overview-ft2/overviewPulse.resolver.ts
//
// Business Pulse Resolver (OVR-04)
// --------------------------------
// Cross-domain financial "is the business winning today?" rail for the
// Overview right column. Distinct from Orders' Today's Flow: Flow counts
// work-in-progress queues; Pulse reports business OUTCOMES (money realized,
// at-risk, stuck).
//
// Sources (all per-shop, tenant-scoped, read in ONE transaction):
//   - order_revenue_units_net + orders  → today's gross revenue + yesterday delta
//     (the sales themselves, between moments of the Shop Clock)
//   - orders_operational_control_snapshot → at-risk / blocked revenue, plus the
//     OV-V1 structured blocked / inventory-waiting counts (latest row only)
//   - readCurrentFulfillmentSlaSummary   → OV-V1 current past-SLA count/value
//
// No customers/analytics dependency (customers module deprecated).
// Caller MUST set app.current_tenant before invoking.

import { readShopDate, readShopDayStart } from '../shop/shopClock.service.js';
import { hasPaidRevenue } from '../shopify/shopifyOrderFinancials.service.js';
import db from '@lasyncro/backend-core/db.js';
import { readCurrentFulfillmentSlaSummary } from '../orders/fulfillmentSla.service.js';

export interface OverviewPulse {
  /**
   * OV-122: gross revenue for the CURRENT date specifically — 0 when there
   * were no sales today. Previously this returned the latest available row
   * regardless of its date, so a shop with no recent orders saw stale figures
   * labelled "today" (the reviewer account displayed 45-day-old revenue).
   * A day with no sales is a real and unremarkable state; showing 0 is
   * accurate, whereas showing an old number is not.
   * P6-B C2: null when the shop's timezone is not known, so "today" is not known either.
   */
  revenueToday: number | null;
  /**
   * Delta vs the immediately preceding calendar day (also 0 when absent).
   * Both operands are now anchored to explicit dates, so this can no longer
   * compare two non-consecutive days that merely happen to be adjacent rows.
   */
  revenueDeltaVsYesterday: number | null;
  /** Revenue exposed but not yet lost (opctl). */
  atRiskRevenue: number | null;
  /** Revenue currently blocked from shipping (opctl). */
  blockedRevenue: number | null;
  /** Dominant block domain: inventory | customer | operational | none. */
  topBlockingType: string | null;

  // ── OV-V1 structured Operations Pulse truth ──────────────────────────────
  /** Latest snapshot constrained_orders (0 when no snapshot). */
  blockedOrderCount: number;
  /**
   * Latest snapshot queue_awaiting_inventory (0 when no snapshot). Never
   * constrained_orders and never a sum with it.
   */
  inventoryWaitingCount: number;
  /** Latest snapshot revenue_blocked_inventory (null when no snapshot). */
  inventoryBlockedRevenue: number | null;
  /** CURRENT breached order count — readCurrentFulfillmentSlaSummary. */
  pastSlaCount: number;
  /** CURRENT breached order value — readCurrentFulfillmentSlaSummary. */
  pastSlaRevenue: number;
}

/** Moments: yesterday runs until `today`, today until `end`. */
type RevenueWindow = { yesterday: Date; today: Date; end: Date };

/** Null when the shop's timezone cannot be read: "today" is then not known, and no other day is shown in its place. */
export function resolveShopRevenueWindow(timezone: string | null, now: Date = new Date()): RevenueWindow | null {
  const date = readShopDate(timezone, now);
  if (!date) return null;
  const start = (offset: number) => readShopDayStart(timezone,
    new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10))!;
  return { yesterday: start(-1), today: start(0), end: start(1) };
}

export async function getOverviewPulse(shopId: number, now: Date = new Date()): Promise<OverviewPulse> {
  return db.transaction(async (trx) => {
    // orders and orders_operational_control_snapshot have strict RLS
    // policies requiring app.current_tenant. Without SET LOCAL
    // both queries silently return zero rows even with an explicit shop_id filter.
    // This function owns its queries and therefore owns its own tenant context.
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

    const shopRow = await trx('shops')
      .where({ id: shopId })
      .first('timezone');
    const period = resolveShopRevenueWindow(shopRow?.timezone ?? null, now);

    // P6-B C3: the sales themselves, not the stored daily rows. A change of timezone (install, reconnect, reinstall, settings) moves
    // the moments above and no sale, so timezone and revenue always belong together, also while another transaction changes it.
    // Same meaning as the daily rows: net of refunds, paid orders only, by the moment of the order. No sales is 0, not "unknown".
    // P6-B C4: a day is rounded to two decimals after it is added up, as in the daily rows, and the difference is of the two amounts
    // shown. An amended order has six decimals. Postgres does the arithmetic, so there is no floating point in it.
    const day = (side: '>=' | '<') => `ROUND(COALESCE(SUM(runet.net_revenue) FILTER (WHERE o.order_created_at ${side} ?), 0), 2)`;
    const revenue = period && await trx('orders as o')
      .join('order_revenue_units_net as runet', 'runet.lasyncro_order_id', 'o.lasyncro_order_id')
      .where('o.shop_id', shopId)
      .where('o.order_created_at', '>=', period.yesterday).where('o.order_created_at', '<', period.end)
      .whereRaw(hasPaidRevenue())
      .first(
        trx.raw(`${day('>=')} as today`, [period.today]),
        trx.raw(`${day('>=')} - ${day('<')} as delta`, [period.today, period.today])
      );
    const revenueToday = revenue && Number(revenue.today);
    const revenueDeltaVsYesterday = revenue && Number(revenue.delta);

   // --- Operational revenue control: latest snapshot_date row ---
   // One read; every snapshot-derived field below comes from this same row.
   const opctl = await trx('orders_operational_control_snapshot')
      .where({ shop_id: shopId })
      .orderBy('snapshot_date', 'desc')
      .first(
        'at_risk_revenue',
        'blocked_revenue',
        'top_blocking_type',
        'constrained_orders',
        'queue_awaiting_inventory',
        'revenue_blocked_inventory'
      );

  // --- Current Fulfillment SLA: canonical live truth, same transaction ---
  const sla = await readCurrentFulfillmentSlaSummary(shopId, trx);

  return {
    revenueToday,
    revenueDeltaVsYesterday,
    atRiskRevenue:
      opctl?.at_risk_revenue != null ? Number(opctl.at_risk_revenue) : null,
    blockedRevenue:
      opctl?.blocked_revenue != null ? Number(opctl.blocked_revenue) : null,
    topBlockingType: opctl?.top_blocking_type ?? null,
    blockedOrderCount: Number(opctl?.constrained_orders ?? 0),
    inventoryWaitingCount: Number(opctl?.queue_awaiting_inventory ?? 0),
    inventoryBlockedRevenue:
      opctl?.revenue_blocked_inventory != null ? Number(opctl.revenue_blocked_inventory) : null,
    pastSlaCount: sla.breachedCount,
    pastSlaRevenue: sla.breachedRevenue,
    };
  });
}
