// apps/backend/src/api/orders/orders.outbound.controller.ts

import { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  PERIODS,
  STATES,
  likeContains,
  outboundLedgerWhere,
  outboundMembersSql,
  type OutboundPeriod,
  type OutboundState,
} from './outboundReadModel.js';

/**
 * GET /api/v1/orders/outbound
 * ---------------------------
 * Canonical Outbound read model: orders LaSyncro has PHYSICALLY shipped.
 *
 * DELIBERATELY SEPARATE FROM /orders/fulfilled — do not merge them.
 *
 *   /orders/fulfilled  reads commercial fulfillment truth
 *                      (order_fulfillment_status), which a Shopify-only
 *                      fulfillment can satisfy without any physical shipment.
 *
 *   THIS endpoint      reads physical shipment truth: order_warehouse_status
 *                      status = 'shipped' with shipped_at, written only by
 *                      confirmShipment (shipConfirmation.service.ts).
 *
 * MEMBERSHIP
 * - order_warehouse_status.status = 'shipped' AND shipped_at IS NOT NULL.
 * - partially_shipped is excluded; its Outbound representation is deferred.
 * - shipped → cancelled historical membership is deferred (not handled here).
 *
 * TRACKING
 * - order_shipment_tracking may carry several rows per order. Only the latest
 *   row (created_at DESC, the repository precedent, with id DESC as a total
 *   tie-breaker) is read, through a LATERAL LIMIT 1 — one ledger row per order.
 * - carrier          = provider_carrier_code (physical carrier, when known).
 * - carrier_provider = carrier_code (label provider: sendcloud | shippo).
 *   The provider is never reported as the physical carrier.
 *
 * DIMENSIONS
 * - period (week | month | all) bounds shipped_at in the SHOP timezone
 *   (shops.timezone): week starts Monday 00:00 local, month starts on the
 *   first local calendar day 00:00. No rolling windows, never fulfilled_at.
 * - state (all | needs_action | missing_tracking | in_transit | delivered)
 *   and q are ledger working-set filters. States are not mutually exclusive.
 *
 * SUMMARY
 * - Scoped to PERIOD ONLY. It never narrows with state, q, page or limit.
 * - No value-shipped aggregate: orders carry their own currency and
 *   mixed-currency summing is an open contract question.
 *
 * RULES
 * - Read-only
 * - Tenant isolation via withTenant() (RLS + tenant context); o.shop_id
 *   predicate is defence in depth
 * - Server owns filtering, total, sorting and pagination
 */

const SORT_FIELDS: Record<string, string> = {
  shipped_at: 'm.shipped_at',
  total_price: 'm.total_price',
  latest_event_at: 'm.latest_event_at',
  external_order_id: 'm.external_order_id',
};

function parseEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T | null {
  if (value === undefined || value === '') return fallback;
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

export const httpGetOutboundOrders = async (
  req: Request,
  res: Response
) => {
  try {
    const shopId = req.user?.shopId;
    if (!shopId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const state = parseEnum(req.query.state, STATES, 'all');
    if (!state) {
      return res.status(400).json({ error: `Invalid state. Expected one of: ${STATES.join(', ')}` });
    }
    const period = parseEnum(req.query.period, PERIODS, 'all');
    if (!period) {
      return res.status(400).json({ error: `Invalid period. Expected one of: ${PERIODS.join(', ')}` });
    }

    const page   = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit  = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 25));
    const offset = (page - 1) * limit;

    const sortField = SORT_FIELDS[req.query.sort as string] ?? SORT_FIELDS.shipped_at;
    const sortDir   = req.query.dir === 'asc' ? 'ASC' : 'DESC';

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    // ONE definition of membership, filters, tracking completeness and
    // multi-parcel semantics — shared with the `orders-outbound` export.
    const membersSql = outboundMembersSql(period);
    const ledgerWhere = outboundLedgerWhere(state, q);

    const bindings = { shopId, like: likeContains(q), limit, offset };

    const { rows, total, summary } = await withTenant(shopId, async (trx) => {
      const summaryResult = await trx.raw(
        `
        WITH m AS (${membersSql})
        SELECT
          COUNT(*)::int AS shipped_count,
          COUNT(*) FILTER (WHERE NOT m.missing_tracking)::int AS with_tracking_count,
          COUNT(*) FILTER (WHERE m.missing_tracking)::int AS missing_tracking_count,
          COUNT(*) FILTER (WHERE m.tracking_monitoring = 'monitored')::int AS monitored_count,
          AVG(EXTRACT(EPOCH FROM (m.shipped_at - m.order_created_at)) / 3600.0)
            FILTER (WHERE m.order_created_at IS NOT NULL) AS avg_time_to_ship_hours
        FROM m
        `,
        bindings
      );

      const countResult = await trx.raw(
        `
        WITH m AS (${membersSql})
        SELECT COUNT(*)::int AS total FROM m ${ledgerWhere}
        `,
        bindings
      );

      const rowsResult = await trx.raw(
        `
        WITH m AS (${membersSql})
        SELECT
          m.lasyncro_order_id,
          m.external_order_id,
          m.shipped_at,
          m.total_price,
          m.currency,
          m.tracking_number,
          m.carrier,
          m.carrier_provider,
          m.latest_status,
          m.latest_event_at,
          m.is_stalled,
          m.parcel_count,
          m.tracked_count,
          m.delivered_count,
          m.tracking_monitoring,
          m.has_shipping_alert
        FROM m
        ${ledgerWhere}
        ORDER BY ${sortField} ${sortDir} NULLS LAST, m.lasyncro_order_id ASC
        LIMIT :limit OFFSET :offset
        `,
        bindings
      );

      const s = summaryResult.rows[0];
      const shippedCount = Number(s.shipped_count);
      const withTracking = Number(s.with_tracking_count);

      return {
        rows: rowsResult.rows,
        total: Number(countResult.rows[0].total),
        summary: {
          shipped_count: shippedCount,
          monitored_count: Number(s.monitored_count),
          with_tracking_count: withTracking,
          missing_tracking_count: Number(s.missing_tracking_count),
          tracking_coverage_pct: shippedCount === 0 ? null : (withTracking / shippedCount) * 100,
          avg_time_to_ship_hours:
            s.avg_time_to_ship_hours === null ? null : Number(s.avg_time_to_ship_hours),
        },
      };
    });

    return res.status(200).json({
      orders: rows,
      total,
      page,
      limit,
      state,
      period,
      summary,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[OUTBOUND_ORDERS_FETCH_FAILED]', { error: message });
    return res.status(500).json({
      error: `Failed to fetch outbound orders: ${message}`,
    });
  }
};
