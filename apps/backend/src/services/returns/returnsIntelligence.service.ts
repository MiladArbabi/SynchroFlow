// apps/backend/src/services/returns/returnsIntelligence.service.ts

import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { returnedUnitsSql } from './returnedUnits.js';

/**
 * RETURNS INTELLIGENCE SERVICE (RT-01)
 * -------------------------------------
 * Computes return rate, revenue leakage, and restocking rate
 * from refund_executions, order_revenue_units, and inventory_movements.
 *
 * SOURCES:
 * - refund_executions → which orders were refunded
 * - order_revenue_units → line item revenue and cost per order
 * - inventory_movements (refund_return) → restocking events
 *
 * INVARIANTS:
 * - Read-only — never writes to projection tables
 * - Shop-scoped — always filters by shop_id
 * - Returns empty arrays when no data exists
 */

export type ReturnsSummary = {
  total_refunds: number;
  total_revenue_refunded: number;
  total_margin_leakage: number;
  avg_return_rate_pct: number;
  total_units_returned: number;
  total_units_refunded: number;
  total_units_restocked: number;
  restock_rate_pct: number | null;
  // Money-based headline KPI: of refund $ tied to a return_job, how much
  // reached job.status = 'complete'? Scoped to jobs with a known refund
  // (Type A always, Type B once/if a refund is initiated).
  recovery_rate_pct: number;
  recovery_jobs_complete: number;
  recovery_jobs_total: number;
};

export type ReturnsByVariant = {
  lasyncro_variant_id: string;
  variant_title: string | null;
  sku: string | null;
  total_refunds: number;
  total_units_returned: number;
  total_units_refunded: number;
  total_units_restocked: number;
  revenue_leakage: number;
  margin_leakage: number | null;
  refund_rate_pct: number;
  restock_rate_pct: number | null;
};

export type ReturnsIntelligenceResult = {
  summary: ReturnsSummary;
  by_variant: ReturnsByVariant[];
  // Why returns happened — ranked by count. null reason = not captured.
  by_reason: ReturnReasonBreakdown[];
  // Physical condition of returned items — drives restock vs write-off decisions.
  condition_buckets: ConditionBuckets;
};

export type ReturnReasonBreakdown = {
  reason: string | null;  // null = not captured at time of refund
  count: number;
  revenue_lost: number;
  pct_of_total: number;
};

export type ConditionBuckets = {
  resellable: number;
  repackable: number;
  damaged: number;
  unsellable: number;
  // Items back in warehouse with no condition recorded yet — need attention
  unassessed: number;
};

export interface OrphanedReturnJob {
  return_job_id: string;
  origin: 'customer_return' | 'undelivered_return';
  status: string;
  created_at: Date;
  hours_since_event: number;
  refund_amount: number;
  severity: 'ok' | 'warning' | 'critical';
}

/**
 * computeReturnsIntelligence
 * --------------------------
 * Main entry point. Returns shop-level summary and per-variant breakdown.
 */
export async function computeReturnsIntelligence(
  shopId: number
): Promise<ReturnsIntelligenceResult> {
  return db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

    /**
     * SHOP-LEVEL SUMMARY
     * ------------------
     * Aggregate refund revenue and margin leakage.
     */
    // Join through refund_execution_line_items to scope to refunded lines only.
    // Direct join on lasyncro_order_id fans out to all line items — incorrect.
    const summaryRow = await trx('refund_execution_line_items as reli')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
      // Left: the returns desk also receives units nobody has refunded.
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'reli.lasyncro_refund_execution_id')
      .where('o.shop_id', shopId)
      .select(
        trx.raw('COUNT(DISTINCT re.lasyncro_refund_execution_id) as total_refunds'),
        trx.raw('COUNT(DISTINCT re.lasyncro_order_id) as refunded_orders'),
        trx.raw(`
          COALESCE(SUM(
            CASE
              WHEN reli.lasyncro_refund_execution_id IS NOT NULL AND oru.estimated_unit_cost IS NOT NULL
              THEN oru.line_total - (oru.quantity * oru.estimated_unit_cost)
              ELSE NULL
            END
          ), 0) as total_margin_leakage
        `),
        // Release D, D2: refunded and returned are separate figures.
        trx.raw('COALESCE(SUM(reli.refunded_quantity) FILTER (WHERE reli.lasyncro_refund_execution_id IS NOT NULL), 0) as total_units_refunded'),
        trx.raw(`COALESCE(SUM(${returnedUnitsSql('reli', 'o.shop_id')}), 0) as total_units_returned`),
      )
      .first();

    /**
     * RESTOCKED UNITS
     * ---------------
     * Count refund_return movements for this shop.
     */
    // Release D: the same population as "returned". Undelivered parcels put away are not restocked returns.
    const restocked = () => trx('stow_tasks as st')
      .join('return_jobs as rj', function () { this.on('rj.return_job_id', 'st.return_job_id').andOn('rj.shop_id', 'st.shop_id'); })
      .where({ 'st.shop_id': shopId, 'st.trigger': 'return_restock', 'rj.origin': 'customer_return' });
    const restockRow = await restocked().sum('st.quantity_placed as total_restocked').first();

    const totalRefunds = Number(summaryRow?.total_refunds ?? 0);
    // ISS-254: use actual cash refunded (total_refund_amount) not order line totals
    // Separate query avoids fan-out from the reli→oru join in summaryRow
    const revenueRefundedRow = await trx('refund_executions as re')
      .join('orders as o', 'o.lasyncro_order_id', 're.lasyncro_order_id')
      .where('o.shop_id', shopId)
      .sum('re.total_refund_amount as total')
      .first();
    const totalRevenueRefunded = Number(revenueRefundedRow?.total ?? 0);
    const totalMarginLeakage = Number(summaryRow?.total_margin_leakage ?? 0);
    const totalUnitsReturned = Number(summaryRow?.total_units_returned ?? 0);
    const totalUnitsRestocked = Number(restockRow?.total_restocked ?? 0);
    const restockRatePct = totalUnitsReturned > 0
      ? Math.min(100, Math.round((totalUnitsRestocked / totalUnitsReturned) * 1000) / 10)
      : null;

    /**
     * TOTAL ORDERS (for return rate computation)
     */
    const totalOrdersRow = await trx('orders')
      .where({ shop_id: shopId })
      .count('lasyncro_order_id as total')
      .first();
    const totalOrders = Number(totalOrdersRow?.total ?? 1);
    const avgReturnRatePct = Math.round((Number(summaryRow?.refunded_orders ?? 0) / totalOrders) * 1000) / 10;

    /**
     * RECOVERY RATE (headline KPI, money-based)
     * ------------------------------------------
     * Scoped to return_jobs with a known refund_execution_id — Type A
     * always, Type B only once a refund is issued. Jobs with no refund
     * yet aren't "unrecovered money," they're simply not money-tracked yet.
     */
    const recoveryRow = await trx('return_jobs as rj')
      .join('refund_executions as re', 're.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .where('rj.shop_id', shopId)
      .select(
        trx.raw(`COALESCE(SUM(re.total_refund_amount) FILTER (WHERE rj.status = 'complete'), 0) as recovered_amount`),
        trx.raw('COALESCE(SUM(re.total_refund_amount), 0) as total_trackable_amount'),
        trx.raw(`COUNT(*) FILTER (WHERE rj.status = 'complete') as jobs_complete`),
        trx.raw('COUNT(*) as jobs_total'),
      )
      .first();

    const recoveredAmount = Number(recoveryRow?.recovered_amount ?? 0);
    const totalTrackableAmount = Number(recoveryRow?.total_trackable_amount ?? 0);
    const recoveryRatePct = totalTrackableAmount > 0
      ? Math.round((recoveredAmount / totalTrackableAmount) * 1000) / 10
      : 100;
    const jobsComplete = Number(recoveryRow?.jobs_complete ?? 0);
    const jobsTotal = Number(recoveryRow?.jobs_total ?? 0);

    const summary: ReturnsSummary = {
      total_refunds: totalRefunds,
      total_revenue_refunded: totalRevenueRefunded,
      total_margin_leakage: totalMarginLeakage,
      avg_return_rate_pct: avgReturnRatePct,
      total_units_returned: totalUnitsReturned,
      total_units_refunded: Number(summaryRow?.total_units_refunded ?? 0),
      total_units_restocked: totalUnitsRestocked,
      restock_rate_pct: restockRatePct,
      recovery_rate_pct: recoveryRatePct,
      recovery_jobs_complete: jobsComplete,
      recovery_jobs_total: jobsTotal,
    };

    /**
     * PER-VARIANT BREAKDOWN
     * ---------------------
     * Return rate, revenue leakage, and restock rate per variant.
     */
    const variantRows = await trx('refund_execution_line_items as reli')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
      // Left: the returns desk also receives units nobody has refunded.
      .leftJoin('refund_executions as re', 're.lasyncro_refund_execution_id', 'reli.lasyncro_refund_execution_id')
      .leftJoin('variants as v', 'v.lasyncro_variant_id', 'oru.lasyncro_variant_id')
      .where('o.shop_id', shopId)
      .groupBy('oru.lasyncro_variant_id', 'v.title', 'oru.sku')
      .select(
        'oru.lasyncro_variant_id',
        'v.title as variant_title',
        'oru.sku',
        trx.raw('COUNT(DISTINCT re.lasyncro_refund_execution_id) as total_refunds'),
        trx.raw('COUNT(DISTINCT re.lasyncro_order_id) as refunded_orders'),
        trx.raw('SUM(reli.refunded_quantity) FILTER (WHERE reli.lasyncro_refund_execution_id IS NOT NULL) as total_units_refunded'),
        trx.raw(`SUM(${returnedUnitsSql('reli', 'o.shop_id')}) as total_units_returned`),
        trx.raw('COALESCE(SUM(reli.refunded_amount), 0) as revenue_leakage'),
        trx.raw(`
          SUM(
            CASE
              WHEN reli.lasyncro_refund_execution_id IS NOT NULL AND oru.estimated_unit_cost IS NOT NULL
              THEN oru.line_total - (oru.quantity * oru.estimated_unit_cost)
              ELSE NULL
            END
          ) as margin_leakage
        `),
      );

    /**
     * RESTOCK RATE PER VARIANT
     * ------------------------
     */
    const restockByVariant = await restocked()
      .groupBy('st.lasyncro_variant_id')
      .select(
        'st.lasyncro_variant_id',
        trx.raw('SUM(st.quantity_placed) as restocked_quantity'),
      );

    const restockMap = new Map(
      restockByVariant.map((r: any) => [r.lasyncro_variant_id, Number(r.restocked_quantity)])
    );

    /**
     * TOTAL ORDERS PER VARIANT (for return rate)
     */
    const ordersPerVariant = await trx('order_revenue_units as oru')
      .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
      .where('o.shop_id', shopId)
      .groupBy('oru.lasyncro_variant_id')
      .select(
        'oru.lasyncro_variant_id',
        trx.raw('COUNT(DISTINCT oru.lasyncro_order_id) as order_count'),
      );

    const ordersPerVariantMap = new Map(
      ordersPerVariant.map((r: any) => [r.lasyncro_variant_id, Number(r.order_count)])
    );

    const byVariant: ReturnsByVariant[] = variantRows.map((row: any) => {
      const unitsReturned = Number(row.total_units_returned ?? 0);
      const unitsRestocked = restockMap.get(row.lasyncro_variant_id) ?? 0;
      const variantOrderCount = ordersPerVariantMap.get(row.lasyncro_variant_id) ?? 1;
      const refundCount = Number(row.total_refunds ?? 0);

      return {
        lasyncro_variant_id: row.lasyncro_variant_id,
        variant_title: row.variant_title ?? null,
        sku: row.sku ?? null,
        total_refunds: refundCount,
        total_units_returned: unitsReturned,
        total_units_refunded: Number(row.total_units_refunded ?? 0),
        total_units_restocked: unitsRestocked,
        revenue_leakage: Number(row.revenue_leakage ?? 0),
        margin_leakage: row.margin_leakage != null ? Number(row.margin_leakage) : null,
        // Refunds against orders: it says nothing about whether the item came back.
        refund_rate_pct: Math.round((Number(row.refunded_orders ?? 0) / variantOrderCount) * 1000) / 10,
        restock_rate_pct: unitsReturned > 0
          ? Math.min(100, Math.round((unitsRestocked / unitsReturned) * 1000) / 10)
          : null,
      };
    });

    /**
     * BY REASON BREAKDOWN
     * -------------------
     * Groups refund_executions by return_reason.
     * null reason = operator did not capture — surfaced as signal in UI.
     */
    const reasonRows = await trx('refund_executions as re')
      .join('orders as o', 'o.lasyncro_order_id', 're.lasyncro_order_id')
      .join('refund_execution_line_items as reli', 'reli.lasyncro_refund_execution_id', 're.lasyncro_refund_execution_id')
      .where('o.shop_id', shopId)
      .groupBy('re.return_reason')
      .select(
        're.return_reason as reason',
        trx.raw('COUNT(DISTINCT re.lasyncro_refund_execution_id) as count'),
        trx.raw('COALESCE(SUM(reli.refunded_amount), 0) as revenue_lost'),
      )
      .orderBy('count', 'desc');

    const byReason: ReturnReasonBreakdown[] = reasonRows.map((row: any) => ({
      reason:       row.reason ?? null,
      count:        Number(row.count),
      revenue_lost: Number(row.revenue_lost),
      pct_of_total: totalRefunds > 0
        ? Math.round((Number(row.count) / totalRefunds) * 1000) / 10
        : 0,
    }));

    /**
     * CONDITION BUCKETS
     * -----------------
     * Counts returned units by physical condition assessed by operator.
     * unassessed = item_condition IS NULL — stock in warehouse with no decision.
     */
    const conditionRows = await trx('refund_execution_line_items as reli')
      .join('order_revenue_units as oru', 'oru.lasyncro_revenue_unit_id', 'reli.lasyncro_revenue_unit_id')
      .join('orders as o', 'o.lasyncro_order_id', 'oru.lasyncro_order_id')
      .where('o.shop_id', shopId)
      .groupBy('reli.item_condition')
      .select(
        'reli.item_condition as condition',
        trx.raw(`SUM(${returnedUnitsSql('reli', 'o.shop_id')}) as unit_count`),
      );

    const conditionMap = new Map(
      conditionRows.map((r: any) => [r.condition ?? 'unassessed', Number(r.unit_count)])
    );

    const conditionBuckets: ConditionBuckets = {
      resellable: conditionMap.get('resellable') ?? 0,
      repackable: conditionMap.get('repackable') ?? 0,
      damaged:    conditionMap.get('damaged')    ?? 0,
      unsellable: conditionMap.get('unsellable') ?? 0,
      unassessed: conditionMap.get('unassessed') ?? 0,
    };

    return { summary, by_variant: byVariant, by_reason: byReason, condition_buckets: conditionBuckets };
  });
}

/**
 * ORPHANED RETURN JOBS (RT2-03, extended)
 * ------------------------------
 * Type A orphan: refund fired, no line item has been processed yet.
 * Ages off hours since refund/job creation.
 *
 * Type B orphan: carrier reported undelivered/RTS, no owner decision
 * made yet. No refund exists to measure from — ages off job creation.
 * Previously invisible entirely (excluded by the Type-A-only inner join).
 *
 * Severity: 'ok' (below warning threshold, collapsed by default in UI),
 * 'warning', or 'critical' — thresholds from shop_operational_settings.
 * Sub-threshold jobs are now included, not silently dropped.
 */
export async function getOrphanedReturnJobs(shopId: number): Promise<OrphanedReturnJob[]> {
  return withTenant(shopId, async (trx) => {
    const settings = await trx('shop_operational_settings')
      .where('shop_id', shopId)
      .select('returns_aging_warning_hours', 'returns_aging_critical_hours')
      .first();

    const warningHours = settings?.returns_aging_warning_hours ?? 48;
    const criticalHours = settings?.returns_aging_critical_hours ?? 168;

    const severityFor = (hours: number): 'ok' | 'warning' | 'critical' =>
      hours >= criticalHours ? 'critical' : hours >= warningHours ? 'warning' : 'ok';

    const typeARows = await trx('return_jobs as rj')
      .join('refund_executions as re', 're.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .leftJoin('refund_execution_line_items as reli', 'reli.lasyncro_refund_execution_id', 'rj.lasyncro_refund_execution_id')
      .where('rj.shop_id', shopId)
      .where('rj.origin', 'customer_return')
      .where('rj.status', '!=', 'complete')
      .groupBy('rj.return_job_id', 'rj.status', 'rj.created_at', 're.total_refund_amount')
      .havingRaw('COUNT(reli.lasyncro_refund_line_item_id) FILTER (WHERE reli.processed_at IS NOT NULL) = 0')
      .select(
        'rj.return_job_id',
        'rj.status',
        'rj.created_at',
        're.total_refund_amount',
        trx.raw("EXTRACT(EPOCH FROM (NOW() - rj.created_at)) / 3600 as hours_since_event"),
      );

    const typeBRows = await trx('return_jobs as rj')
      .where('rj.shop_id', shopId)
      .where('rj.origin', 'undelivered_return')
      .where('rj.status', '!=', 'complete')
      .select(
        'rj.return_job_id',
        'rj.status',
        'rj.created_at',
        trx.raw("EXTRACT(EPOCH FROM (NOW() - rj.created_at)) / 3600 as hours_since_event"),
      );

    const combined = [
      ...typeARows.map((row: any) => ({
        ...row,
        origin: 'customer_return' as const,
        refund_amount: Number(row.total_refund_amount ?? 0),
      })),
      ...typeBRows.map((row: any) => ({
        ...row,
        origin: 'undelivered_return' as const,
        refund_amount: 0,
      })),
    ];

    return combined
      .map((row: any) => {
        const hours = Number(row.hours_since_event);
        return {
          return_job_id: row.return_job_id,
          origin: row.origin,
          status: row.status,
          created_at: row.created_at,
          hours_since_event: Math.round(hours * 10) / 10,
          refund_amount: row.refund_amount,
          severity: severityFor(hours),
        };
      })
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  });
}