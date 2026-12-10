// S6 — Merchant-controlled shipment inactivity monitoring.
// Carrier exceptions remain handled by tracking ingestion.

import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { runParcelHandoffMonitoringCycle } from './parcelHandoffMonitoring.service.js';
import { isTransitStallDue } from './shipmentMonitoringPolicy.js';

export async function runCarrierStallDetectionCycle(): Promise<void> {
  const result = await systemQuery(
    db.raw('SELECT * FROM public.list_stalled_shipment_tenants()')
  );

  for (const locator of result.rows as Array<{
    id: string;
    shop_id: number;
  }>) {
    try {
      await withTenant(locator.shop_id, async (trx) => {
        // Re-read and lock current truth before changing any alert.
        const row = await trx('order_shipment_tracking')
          .where({ id: locator.id, shop_id: locator.shop_id })
          .forUpdate()
          .first();

        if (!row || row.latest_status === 'exception') return;

        const rules = await trx('shop_shipping_rules')
          .where({ shop_id: locator.shop_id })
          .first('transit_stall_hours');

        const supported = ['shippo', 'sendcloud'].includes(
          row.carrier_code
        );

        const connection = supported && row.tracking_number
          && !row.test_label
          ? await trx('shop_carrier_settings')
              .where({
                shop_id: locator.shop_id,
                carrier_code: row.carrier_code,
                is_active: true,
              })
              .first('carrier_code')
          : null;

        const due = isTransitStallDue({
          thresholdHours: rules?.transit_stall_hours ?? null,
          status: row.latest_status,
          eventAt: row.latest_event_at,
          hasCoverage: Boolean(connection),
          nowMs: Date.now(),
        });

        const alertKey =
          `carrier_webhook:${row.id}:carrier_stalled`;

        if (!due) {
          if (row.is_stalled) {
            await trx('order_shipment_tracking')
              .where({ id: row.id })
              .update({ is_stalled: false });
          }

          await trx('alerts')
            .where({
              shop_id: locator.shop_id,
              alert_key: alertKey,
              is_active: true,
            })
            .update({
              is_active: false,
              resolved_at: trx.fn.now(),
              updated_at: trx.fn.now(),
            });
          return;
        }

        if (row.is_stalled) return;

        const idleHours = Math.floor(
          (Date.now() - new Date(row.latest_event_at).getTime())
          / 3_600_000
        );

        await trx('order_shipment_tracking')
          .where({ id: row.id })
          .update({ is_stalled: true });

        await trx('alerts')
          .insert({
            shop_id: locator.shop_id,
            alert_key: alertKey,
            source: 'carrier_webhook',
            alert_type: 'carrier_stalled',
            severity: 'warning',
            title: 'Shipment needs attention',
            message: `Tracking ${row.tracking_number} has had no carrier update for ${idleHours}h.`,
            entity_id: row.lasyncro_order_id,
            entity_type: 'order',
            category: 'revenue_at_risk',
            audience: 'all',
            is_active: true,
            resolved_at: null,
          })
          .onConflict(['shop_id', 'alert_key'])
          .merge([
            'is_active', 'title', 'message', 'severity',
            'resolved_at', 'updated_at',
          ]);
      });
    } catch (error) {
      console.error('[CARRIER_STALL_DETECTION_ROW_FAILED]', {
        shipmentTrackingId: locator.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  console.info('[CARRIER_STALL_DETECTION_OK]', {
    candidates: result.rows.length,
  });

  await runParcelHandoffMonitoringCycle();
}
