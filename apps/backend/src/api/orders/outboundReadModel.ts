import { presentTotal } from '../../services/shopify/shopifyOrderFinancials.service.js';
import { readShopPeriod, type ShopPeriod } from '../../services/shop/shopClock.service.js';
import { ORDER_CANCELLED_SQL } from '../../services/wms/outboundPopulations.js';

// apps/backend/src/api/orders/outboundReadModel.ts
//
// CANONICAL OUTBOUND READ MODEL — the single definition of what Outbound IS.
//
// Extracted from orders.outbound.controller.ts (GET /api/v1/orders/outbound)
// so the ledger and the `orders-outbound` export read ONE definition of
// membership, period/state/search filters, tracking completeness and
// multi-parcel status semantics. Never re-implement any of this elsewhere:
// a second copy is how the export and the screen drift apart.
//
// MEMBERSHIP
// - The interactive Outbound ledger includes packed, partially_shipped and
//   shipped warehouse states. Its shipped-only export retains the old population
//   through includePreparation=false. Never use Shopify fulfillment as dispatch.
// - An order cancelled after it left stays a member: a shipment that happened is not erased.
//
// TRACKING COMPLETENESS
// - Test labels and voided-label tracking rows are excluded, so a voided or
//   test label never presents itself as this order's tracking.
// - Single-shipment orders read the latest order_shipment_tracking row
//   (created_at DESC, id DESC) through a LATERAL LIMIT 1.
//
// MULTI-PARCEL SEMANTICS
// - When the shipment has closed parcels, the parcel set is authoritative:
//   tracking_number and carrier are reported only when unambiguous across
//   every parcel, latest_status is the aggregate (exception > returned >
//   mixed > delivered > in_transit > announced), and tracked/delivered counts
//   say how complete the set is.

export const STATES = ['all', 'ready_to_dispatch', 'partially_dispatched', 'needs_action', 'missing_tracking', 'in_transit', 'delivered'] as const;
export const PERIODS = ['today', 'week', 'month', 'all'] as const;

export type OutboundState = (typeof STATES)[number];
export type OutboundPeriod = (typeof PERIODS)[number];

export const STATE_PREDICATES: Record<OutboundState, string | null> = {
  all: null,
  ready_to_dispatch: "m.dispatch_status = 'packed'",
  partially_dispatched: "m.dispatch_status = 'partially_shipped'",
  missing_tracking: 'm.missing_tracking',
  in_transit: 'm.has_transit',
  delivered: `m.latest_status = 'delivered'`,
  // A tracking number with latest_status NULL is not needs_action by itself.
  needs_action: `(
    m.missing_tracking
    OR m.is_stalled = true
    OR m.has_tracking_issue
    OR m.has_shipping_alert
  )`,
};

/** What a period without a usable shop timezone answers: not known, which is not the same as none. */
export const PERIOD_UNAVAILABLE = 'shop_timezone';

/**
 * The moments of a period on the shop clock (week from Monday), as bindings for outboundMembersSql: none for 'all', and
 * 'unavailable' when the shop has no timezone that can be read.
 */
export function outboundPeriodBounds(period: OutboundPeriod, timezone: string | null, now: Date = new Date()): { periodStart: Date; periodEnd: Date } | Record<string, never> | 'unavailable' {
  if (period === 'all') return {};
  const range: ShopPeriod | null = readShopPeriod(timezone, period, now);
  return range ? { periodStart: range.start, periodEnd: range.end } : 'unavailable';
}

/** Escape LIKE metacharacters so a search term matches literally. */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}


/**
 * The canonical Outbound population as SQL, ready to use as a CTE body.
 * Bindings: :shopId, and those of outboundPeriodBounds: `period` bounds shipped_at in the SHOP calendar.
 */
export function outboundMembersSql(period: OutboundPeriod, includePreparation = false): string {
  // Today is what has departed; week and month also hold what is packed, by the time it was packed.
  const at = includePreparation && period !== 'today' ? 'COALESCE(ows.shipped_at, ows.packed_at)' : 'ows.shipped_at';
  return `
      SELECT
        o.lasyncro_order_id,
        ${presentTotal()} AS total_price,
        o.currency,
        o.order_created_at,
        o.shipping_name,
        COALESCE(ows.shipped_at, ows.packed_at) AS shipped_at,
        ows.status AS dispatch_status,
        ${ORDER_CANCELLED_SQL} AS order_cancelled,
        ps.departed_count,
        ps.parcels,
        CASE
          WHEN ows.status IN ('shipped', 'cancelled') THEN 'dispatched'
          WHEN ps.parcel_count = 0 THEN 'no_closed_parcels'
          WHEN EXISTS (SELECT 1 FROM order_shipment_tracking test
            WHERE test.shop_id = o.shop_id AND test.lasyncro_order_id = o.lasyncro_order_id
              AND test.test_label IS TRUE) THEN 'test_label_blocked'
          ELSE 'handover_available'
        END AS dispatch_readiness,
        (
          SELECT eim.external_order_id
          FROM external_order_identity_map AS eim
          WHERE eim.lasyncro_order_id = o.lasyncro_order_id
            AND eim.shop_id = o.shop_id
          -- Canonical identity when an order has several mappings: the
          -- earliest by id (same rule as the Outbound export).
          ORDER BY eim.id ASC
          LIMIT 1
        ) AS external_order_id,
        (
          SELECT eim.external_order_name
          FROM external_order_identity_map AS eim
          WHERE eim.lasyncro_order_id = o.lasyncro_order_id
            AND eim.shop_id = o.shop_id
          -- Canonical identity when an order has several mappings: the
          -- earliest by id (same rule as the Outbound export).
          ORDER BY eim.id ASC
          LIMIT 1
        ) AS external_order_name,
        CASE WHEN ps.parcel_count > 0
          THEN ps.tracking_number ELSE ost.tracking_number END AS tracking_number,
        CASE WHEN ps.parcel_count > 0
          THEN ps.carrier ELSE ost.provider_carrier_code END AS carrier,
        CASE WHEN ps.parcel_count > 0
          THEN ps.carrier_provider ELSE ost.carrier_code END AS carrier_provider,
        CASE WHEN ps.parcel_count > 0
          THEN ps.latest_status ELSE ost.latest_status END AS latest_status,
        CASE WHEN ps.parcel_count > 0
          THEN ps.latest_event_at ELSE ost.latest_event_at END AS latest_event_at,
        CASE WHEN ps.parcel_count > 0
          THEN ps.is_stalled ELSE ost.is_stalled END AS is_stalled,
        ps.parcel_count,
        ps.tracked_count,
        ps.delivered_count,
        CASE WHEN ows.status = 'packed' THEN false
          WHEN ows.status = 'partially_shipped' AND ps.parcel_count > 0
            THEN ps.departed_missing_tracking_count > 0
          WHEN ps.parcel_count > 0 THEN ps.tracked_count < ps.parcel_count
          ELSE ost.tracking_number IS NULL END AS missing_tracking,
        CASE WHEN ps.parcel_count > 0
          THEN ps.has_transit
          ELSE COALESCE(ost.latest_status IN ('in_transit', 'out_for_delivery'), false)
        END AS has_transit,
        CASE WHEN ps.parcel_count > 0
          THEN ps.has_tracking_issue
          ELSE COALESCE(ost.latest_status IN ('exception', 'returned', 'unknown'), false)
        END AS has_tracking_issue,
        CASE
          WHEN ps.parcel_count > 0 THEN ps.monitoring
          WHEN ost.id IS NULL OR NOT COALESCE(ost.monitoring_connected, false)
            THEN 'unavailable'
          WHEN ost.latest_event_at IS NULL
            OR ost.latest_status IS NULL
            OR ost.latest_status = 'unknown' THEN 'unknown'
          ELSE 'monitored'
        END AS tracking_monitoring,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('alert_type', a.alert_type,
          'alert_key', a.alert_key) ORDER BY a.created_at), '[]'::jsonb)
          FROM alerts a WHERE a.shop_id = o.shop_id
            AND a.entity_type = 'order' AND a.entity_id = o.lasyncro_order_id::text
            AND a.is_active = true AND a.alert_type IN (
              'overdue_collection', 'label_without_movement', 'delivery_commitment_missed',
              'carrier_stalled', 'carrier_unknown_status', 'carrier_return',
              'carrier_handoff_ambiguous', 'physical_shipment_commercial_mismatch',
              'shopify_writeback_uncertain',
              'shopify_writeback_skipped', 'shopify_writeback_skipped_incomplete')) AS shipping_alerts,
        EXISTS (
          SELECT 1 FROM alerts a
          WHERE a.shop_id = o.shop_id
            AND a.entity_type = 'order'
            AND a.entity_id = o.lasyncro_order_id::text
            AND a.is_active = true
            AND a.alert_type IN (
              'overdue_collection', 'label_without_movement',
              'delivery_commitment_missed', 'carrier_stalled',
              'carrier_unknown_status', 'carrier_return',
              'physical_shipment_commercial_mismatch',
              'shopify_writeback_uncertain',
              'shopify_writeback_skipped', 'shopify_writeback_skipped_incomplete',
              'carrier_handoff_ambiguous'
            )
        ) AS has_shipping_alert
      FROM orders AS o
      JOIN order_warehouse_status AS ows
        ON ows.lasyncro_order_id = o.lasyncro_order_id
      LEFT JOIN LATERAL (
        SELECT t.*, (
          t.carrier_code IN ('shippo', 'sendcloud')
          AND NULLIF(btrim(t.tracking_number), '') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM shop_carrier_settings c
            WHERE c.shop_id = t.shop_id
              AND c.carrier_code = t.carrier_code
              AND c.is_active = true
          )
        ) AS monitoring_connected
        FROM order_shipment_tracking AS t
        WHERE t.lasyncro_order_id = o.lasyncro_order_id
          AND t.shop_id = o.shop_id
          AND t.test_label IS NOT TRUE
          AND NOT EXISTS (
            SELECT 1 FROM carrier_label_purchase_attempts a
            WHERE a.shop_id = t.shop_id
              AND a.shipment_tracking_id = t.id
              AND a.state = 'voided'
          )
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT 1
      ) AS ost ON true

      LEFT JOIN LATERAL (
        SELECT
          count(*)::int AS parcel_count,
          count(*) FILTER (WHERE x.departed_at IS NOT NULL)::int AS departed_count,
          count(*) FILTER (WHERE x.departed_at IS NOT NULL AND x.tracking_number IS NULL)::int
            AS departed_missing_tracking_count,
          COALESCE(jsonb_agg(jsonb_build_object(
            'parcel_id', x.parcel_id, 'sequence', x.sequence,
            'departed_at', x.departed_at, 'departure_source', x.departure_source,
            'tracking_number', x.tracking_number, 'carrier', x.carrier,
            'latest_status', x.latest_status, 'latest_event_at', x.latest_event_at,
            'monitoring', x.monitoring
          ) ORDER BY x.sequence), '[]'::jsonb) AS parcels,
          count(*) FILTER (WHERE x.tracking_number IS NOT NULL)::int AS tracked_count,
          count(*) FILTER (WHERE x.latest_status = 'delivered')::int AS delivered_count,
          CASE WHEN count(*) = 1 THEN min(x.tracking_number) END AS tracking_number,
          CASE WHEN count(DISTINCT x.carrier) = 1 THEN min(x.carrier) END AS carrier,
          CASE WHEN count(DISTINCT x.carrier_provider) = 1
            THEN min(x.carrier_provider) END AS carrier_provider,
          max(x.latest_event_at) AS latest_event_at,
          COALESCE(bool_or(x.is_stalled), false) AS is_stalled,
          COALESCE(bool_or(x.latest_status IN ('in_transit', 'out_for_delivery')), false)
            AS has_transit,
          COALESCE(bool_or(x.latest_status IN ('exception', 'returned', 'unknown')), false)
            AS has_tracking_issue,
          CASE
            WHEN bool_or(x.latest_status = 'exception') THEN 'exception'
            WHEN count(*) FILTER (WHERE x.latest_status = 'returned') = count(*)
              THEN 'returned'
            WHEN bool_or(x.latest_status = 'returned') THEN 'mixed'
            WHEN count(*) FILTER (WHERE x.latest_status = 'delivered') = count(*)
              THEN 'delivered'
            WHEN bool_or(x.latest_status IN ('in_transit', 'out_for_delivery'))
              THEN 'in_transit'
            WHEN count(*) FILTER (WHERE x.latest_status = 'announced') = count(*)
              THEN 'announced'
            WHEN bool_or(x.latest_status = 'unknown') THEN 'unknown'
            WHEN count(*) FILTER (WHERE x.latest_status = 'delivered') > 0
              THEN 'mixed'
            ELSE NULL
          END AS latest_status,
          CASE
            WHEN count(*) FILTER (WHERE x.monitoring = 'monitored') = count(*)
              THEN 'monitored'
            WHEN bool_or(x.monitoring = 'monitored') THEN 'partial'
            WHEN bool_or(x.monitoring = 'unknown') THEN 'unknown'
            ELSE 'unavailable'
          END AS monitoring
        FROM (
          SELECT
            p.id AS parcel_id,
            p.sequence,
            d.departed_at,
            d.source AS departure_source,
            NULLIF(btrim(t.tracking_number), '') AS tracking_number,
            t.provider_carrier_code AS carrier,
            t.carrier_code AS carrier_provider,
            t.latest_status,
            t.latest_event_at,
            t.is_stalled,
            CASE
              WHEN t.id IS NULL
                OR NULLIF(btrim(t.tracking_number), '') IS NULL
                OR t.carrier_code NOT IN ('shippo', 'sendcloud')
                OR NOT EXISTS (
                  SELECT 1 FROM shop_carrier_settings c
                  WHERE c.shop_id = t.shop_id
                    AND c.carrier_code = t.carrier_code
                    AND c.is_active = true
                ) THEN 'unavailable'
              WHEN t.latest_event_at IS NULL
                OR t.latest_status IS NULL
                OR t.latest_status = 'unknown' THEN 'unknown'
              ELSE 'monitored'
            END AS monitoring
          FROM pack_parcels p
          LEFT JOIN pack_parcel_departures d
            ON d.shop_id = p.shop_id AND d.parcel_id = p.id
          LEFT JOIN carrier_label_attempt_parcels ap
            ON ap.shop_id = p.shop_id
            AND ap.parcel_id = p.id
            AND ap.released_at IS NULL
          LEFT JOIN carrier_label_purchase_attempts a
            ON a.id = ap.attempt_id
            AND a.shop_id = p.shop_id
            AND a.state = 'purchased'
          LEFT JOIN order_shipment_tracking t
            ON t.id = a.shipment_tracking_id
            AND t.shop_id = p.shop_id
            AND t.lasyncro_order_id = p.lasyncro_order_id
            AND t.test_label IS NOT TRUE
          WHERE p.shop_id = o.shop_id
            AND p.lasyncro_order_id = o.lasyncro_order_id
            AND p.pick_batch_id = ows.pick_batch_id
            AND p.status = 'closed'
        ) x
      ) ps ON true

      WHERE o.shop_id = :shopId
        AND (${includePreparation ? "ows.status IN ('packed', 'partially_shipped', 'shipped')" : "ows.status = 'shipped'"}
          OR (ows.status = 'cancelled' AND ows.shipped_at IS NOT NULL))
        AND ${includePreparation ? 'COALESCE(ows.shipped_at, ows.packed_at)' : 'ows.shipped_at'} IS NOT NULL
        ${period === 'all' ? '' : `AND ${at} >= :periodStart AND ${at} < :periodEnd`}
    `;
}

/**
 * The ledger working set inside the members CTE (aliased `m`): the state
 * predicate and the search EXISTS. Bindings: :like when `q` is non-empty.
 * States are not mutually exclusive; search never joins, so a multi-line
 * order cannot fan out into several rows.
 */
export function outboundLedgerWhere(state: OutboundState, q: string): string {
  const statePredicate = STATE_PREDICATES[state];
  const searchPredicate = q
        ? `AND (
            m.external_order_id ILIKE :like
            OR m.external_order_name ILIKE :like
            OR m.shipping_name ILIKE :like
            OR EXISTS (
              SELECT 1
              FROM order_line_items AS oli
              LEFT JOIN variants AS v
                ON v.lasyncro_variant_id = oli.lasyncro_variant_id
              WHERE oli.lasyncro_order_id = m.lasyncro_order_id
                AND (oli.sku ILIKE :like OR v.sku ILIKE :like)
            )
          )`
        : '';

  return `
      WHERE true
        ${statePredicate ? `AND ${statePredicate}` : ''}
        ${searchPredicate}
    `;
}
