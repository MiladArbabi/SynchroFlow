// apps/backend/src/api/orders/orders.outbound.controller.ts

import { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  PERIOD_UNAVAILABLE,
  outboundPeriodBounds,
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
 * Canonical Outbound read model: packed, partially dispatched and dispatched orders.
 *
 * DELIBERATELY SEPARATE FROM /orders/fulfilled — do not merge them.
 *
 *   /orders/fulfilled  reads commercial fulfillment truth
 *                      (order_fulfillment_status), which a Shopify-only
 *                      fulfillment can satisfy without any physical shipment.
 *
 *   THIS endpoint      reads warehouse dispatch truth from order_warehouse_status
 *                      and parcel departure evidence.
 *
 * MEMBERSHIP
 * - packed, partially_shipped or shipped with a packed/shipped timestamp.
 * - cancelled only when a shipment physically left (shipped_at).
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
 * - period (week | month | all) bounds shipped_at (packed_at before dispatch) in the SHOP timezone
 *   (shops.timezone): week starts Monday 00:00 local, month starts on the
 *   first local calendar day 00:00. No rolling windows, never fulfilled_at.
 *   Without a usable timezone the answer says so (period_unavailable) and gives no figures.
 * - state (all | ready_to_dispatch | partially_dispatched | needs_action |
 *   missing_tracking | in_transit | delivered)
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
    const membersSql = outboundMembersSql(period, true);
    const ledgerWhere = outboundLedgerWhere(state, q);

    const result = await withTenant(shopId, async (trx) => {
      const shop = await trx('shops').where({ id: shopId }).first('timezone');
      const bounds = outboundPeriodBounds(period, shop?.timezone ?? null);
      if (bounds === 'unavailable') return null;
      const bindings = { shopId, like: likeContains(q), limit, offset, ...bounds };
      const summaryResult = await trx.raw(
        `
        WITH m AS (${membersSql})
        SELECT
          COUNT(*)::int AS outbound_count,
          COUNT(*) FILTER (WHERE m.dispatch_status <> 'packed')::int AS dispatched_count,
          COUNT(*) FILTER (WHERE m.dispatch_status IN ('shipped', 'cancelled'))::int AS shipped_count,
          COUNT(*) FILTER (WHERE m.dispatch_status <> 'packed' AND NOT m.missing_tracking)::int AS with_tracking_count,
          COUNT(*) FILTER (WHERE m.dispatch_status <> 'packed' AND m.missing_tracking)::int AS missing_tracking_count,
          COUNT(*) FILTER (WHERE m.dispatch_status <> 'packed' AND m.tracking_monitoring = 'monitored')::int AS monitored_count,
          AVG(EXTRACT(EPOCH FROM (m.shipped_at - m.order_created_at)) / 3600.0)
            FILTER (WHERE m.dispatch_status IN ('shipped', 'cancelled') AND m.order_created_at IS NOT NULL) AS avg_time_to_ship_hours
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
          m.dispatch_status,
          m.order_cancelled,
          m.dispatch_readiness,
          m.departed_count,
          m.parcels,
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
          m.missing_tracking,
          m.shipping_alerts,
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
      const dispatchedCount = Number(s.dispatched_count);
      const withTracking = Number(s.with_tracking_count);

      return {
        rows: rowsResult.rows,
        total: Number(countResult.rows[0].total),
        summary: {
          shipped_count: shippedCount,
          outbound_count: Number(s.outbound_count),
          monitored_count: Number(s.monitored_count),
          with_tracking_count: withTracking,
          missing_tracking_count: Number(s.missing_tracking_count),
          tracking_coverage_pct: dispatchedCount === 0 ? null : (withTracking / dispatchedCount) * 100,
          avg_time_to_ship_hours:
            s.avg_time_to_ship_hours === null ? null : Number(s.avg_time_to_ship_hours),
        },
      };
    });

    // MAP-05 P6-B C2: which orders are in the period cannot be known without the shop's timezone. "All" still answers.
    if (!result) {
      return res.status(200).json({ orders: [], total: null, page, limit, state, period, summary: null, period_unavailable: PERIOD_UNAVAILABLE });
    }
    const { rows, total, summary } = result;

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

/** One authoritative Outbound order, including its individually identified parcels. */
export const httpGetOutboundOrder = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const orderId = req.params.orderId;
  if (typeof orderId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) {
    return res.status(400).json({ error: 'Invalid order ID' });
  }
  try {
    const result = await withTenant(shopId, trx => trx.raw(
      `WITH m AS (${outboundMembersSql('all', true)}) SELECT m.* FROM m WHERE m.lasyncro_order_id = :orderId`,
      { shopId, orderId },
    ));
    const order = result.rows[0];
    return order ? res.status(200).json({ order }) : res.status(404).json({ error: 'Outbound order not found' });
  } catch (error) {
    console.error('[OUTBOUND_ORDER_FETCH_FAILED]', { shopId, error: (error as Error).message });
    return res.status(500).json({ error: 'Failed to fetch outbound order' });
  }
};
