// S6 — Collection and initial carrier movement monitoring.
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';

export const PARCEL_MONITORING_SQL = `
WITH parcels AS (
  SELECT p.id, p.lasyncro_order_id, p.sequence,
    d.departed_at, d.source AS departure_source,
    ows.status AS warehouse_status, ows.packed_at,
    r.collection_overdue_hours, r.initial_movement_hours,
    t.id AS tracking_id, t.latest_status,
    t.tracking_number, t.carrier_code,
    dc.commitment_kind, dc.max_delivery_at, t.latest_event_at,
    EXISTS (
      SELECT 1 FROM shop_carrier_settings c
      WHERE c.shop_id = p.shop_id
        AND c.carrier_code = t.carrier_code
        AND c.is_active = true
    ) AS connected
  FROM pack_parcels p
  LEFT JOIN shop_shipping_rules r ON r.shop_id = p.shop_id
  LEFT JOIN order_warehouse_status ows
    ON ows.lasyncro_order_id = p.lasyncro_order_id
    AND ows.pick_batch_id = p.pick_batch_id
  LEFT JOIN order_delivery_commitments dc
    ON dc.shop_id = p.shop_id
    AND dc.lasyncro_order_id = p.lasyncro_order_id
  LEFT JOIN pack_parcel_departures d
    ON d.shop_id = p.shop_id AND d.parcel_id = p.id
  LEFT JOIN carrier_label_attempt_parcels ap
    ON ap.shop_id = p.shop_id AND ap.parcel_id = p.id
    AND ap.released_at IS NULL
  LEFT JOIN carrier_label_purchase_attempts a
    ON a.id = ap.attempt_id AND a.shop_id = p.shop_id
    AND a.state = 'purchased'
  LEFT JOIN order_shipment_tracking t
    ON t.id = a.shipment_tracking_id
    AND t.shop_id = p.shop_id
    AND t.lasyncro_order_id = p.lasyncro_order_id
  WHERE p.shop_id = ? AND p.status = 'closed'
    AND t.test_label IS NOT TRUE
)
SELECT id, lasyncro_order_id, sequence,
  'overdue_collection' AS kind
FROM parcels
WHERE departed_at IS NULL
  AND warehouse_status IN ('packed', 'partially_shipped')
  AND commitment_kind = 'shipping'
  AND collection_overdue_hours IS NOT NULL
  AND packed_at <= now() - make_interval(hours => collection_overdue_hours)
UNION ALL
SELECT id, lasyncro_order_id, sequence,
  'label_without_movement' AS kind
FROM parcels
WHERE departed_at IS NOT NULL
  AND departure_source = 'operator'
  AND initial_movement_hours IS NOT NULL
  AND departed_at <= now() - make_interval(hours => initial_movement_hours)
  AND carrier_code IN ('shippo', 'sendcloud')
  AND connected AND tracking_number IS NOT NULL
  AND (latest_status IS NULL OR latest_status = 'announced')
  AND NOT EXISTS (
    SELECT 1 FROM parcel_tracking_events e
    WHERE e.shipment_tracking_id = parcels.tracking_id
      AND e.event_type::text IN (
        'in_transit', 'out_for_delivery', 'delivered', 'returned'
      )
  )
UNION ALL
SELECT id, lasyncro_order_id, sequence,
  'delivery_commitment_missed' AS kind
FROM parcels
WHERE departed_at IS NOT NULL
  AND commitment_kind = 'shipping'
  AND max_delivery_at <= now()
  AND connected
  AND carrier_code IN ('shippo', 'sendcloud')
  AND NULLIF(btrim(tracking_number), '') IS NOT NULL
  AND latest_event_at IS NOT NULL
  AND latest_status IN (
    'announced', 'in_transit', 'out_for_delivery'
  )
`;

export async function runParcelHandoffMonitoringCycle(): Promise<void> {
  const tenants = await systemQuery(
    db.raw('SELECT * FROM public.list_parcel_monitoring_tenants()')
  );

  for (const { shop_id: shopId } of tenants.rows) {
    try {
      await withTenant(shopId, async trx => {
        const { rows } = await trx.raw(PARCEL_MONITORING_SQL, [shopId]);

        const alerts = rows.map(row => ({
          shop_id: shopId,
          alert_key: `shipment_monitoring:${row.id}:${row.kind}`,
          alert_type: row.kind,
          source: 'carrier_webhook',
          severity: 'warning',
          title: row.kind === 'overdue_collection'
            ? 'Carrier collection overdue'
            : row.kind === 'label_without_movement'
              ? 'No initial carrier update'
              : 'Delivery not confirmed by deadline',
          message: row.kind === 'overdue_collection'
            ? `Package ${row.sequence}: handover has not been recorded. Check collection.`
            : row.kind === 'label_without_movement'
              ? `Package ${row.sequence}: no carrier movement reported after handover. Check with the carrier.`
              : `Package ${row.sequence}: the recorded delivery deadline has passed without confirmed delivery. Check with the carrier.`,
          entity_id: row.lasyncro_order_id,
          entity_type: 'order',
          category: 'revenue_at_risk',
          audience: 'all',
          is_active: true,
          resolved_at: null,
        }));

        const active = await trx('alerts')
          .where({ shop_id: shopId, is_active: true })
          .where('alert_key', 'like', 'shipment_monitoring:%')
          .whereIn('alert_type', [
            'overdue_collection', 'label_without_movement',
            'delivery_commitment_missed',
          ])
          .select('alert_key');

        const existing = new Set(active.map(a => a.alert_key));
        const due = new Set(alerts.map(a => a.alert_key));
        const pending = alerts.filter(a => !existing.has(a.alert_key));
        const resolved = active
          .map(a => a.alert_key)
          .filter(key => !due.has(key));

        if (pending.length) {
          await trx('alerts').insert(pending)
            .onConflict(['shop_id', 'alert_key'])
            .merge([
              'is_active', 'message', 'resolved_at', 'updated_at',
            ]);
        }

        if (resolved.length) {
          await trx('alerts')
            .where({ shop_id: shopId })
            .whereIn('alert_key', resolved)
            .update({
              is_active: false,
              resolved_at: trx.fn.now(),
              updated_at: trx.fn.now(),
            });
        }
      });
    } catch (error) {
      console.error('[PARCEL_MONITORING_FAILED]', {
        shopId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
