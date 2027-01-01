// apps/backend/src/services/wms/liveActivity.service.ts
//
// LIVE ACTIVITY SERVICE
// ---------------------
// Derives real-time floor state from existing tables — no new writers.
// operator_positions: only operators with physical-location evidence — a
//   picker's latest confirmed scan location. Packers have no location evidence
//   (pack scans carry none) and unscanned pickers have none yet, so neither is
//   placed on the floor; their batches still count in active_batches.
// active_batches: pick_batches in picking/packing status + line progress.
// stow_pressure: the stow tasks the stow list offers (floorPopulations.ts), per location and without one.
// Closes WG-11. See overview-live-map-playbook.md §6.
//
// ORD-UX-01: this implementation was extracted VERBATIM out of
// httpGetLiveActivity so two commercially distinct surfaces can read the same
// floor state without either duplicating the query logic or sharing a handler.
//
// CONTRACT-ENT-MOUNT-02 forbids one handler symbol being mounted behind
// divergent entitlement chains — a single function reachable through two
// different commercial gates. The fix is not a second name for the same
// handler; it is this service sitting BELOW two thin, independently gated
// controllers:
//
//     httpGetLiveActivity        (overview.live_map) ─┐
//                                                     ├─ getLiveActivity()
//     httpGetOrdersLiveActivity  (orders.live_map)  ─┘
//
// Both endpoints therefore return an identical payload by construction: there
// is exactly one place that builds it.

import { AWAITING_HANDOVER_SQL, departedWithin } from './outboundPopulations.js';
import db from '@lasyncro/backend-core/db.js';
import { readShopDay, readCarrierCutoff, type CarrierCutoff } from '../shop/shopClock.service.js';
import { readCancelledAwaitingPickup, readPackObligations, STOW_REMAINING_SQL, whereStowOffered, type CancelledAwaitingPickup } from './floorPopulations.js';

interface StowGroup {
  location_code: string | null;
  pending_units: number;
  pending_tasks: number;
  /** Only when the group is exactly one task. */
  stow_task_id: string | null;
}

export interface LiveActivityPayload {
  pickerPositions: Array<{
    operator_id: unknown;
    location_code: unknown;
    last_scan_at: unknown;
    batch_activity_at: unknown;
    batch_id: unknown;
  }>;
  activeBatches: Array<{
    batch_id: unknown;
    status: unknown;
    picked_lines: number;
    total_lines: number;
    total_units: number;
    units_packed: number;
    /** Units, as total_units is. `picked_lines` holds the same number under a wrong name and stays for older readers. */
    units_picked: number;
  }>;
  stowPressure: {
    /** Tasks, located or not. */
    pending_count: number;
    /** Units of those tasks still to place. */
    total_units: number;
    anchor_location: string;
    by_location: Array<StowGroup & { location_code: string }>;
    /** Tasks without a location: one figure for the whole warehouse. */
    unlocated: { tasks: number; units: number; stow_task_id: string | null };
  };
  receiveAtDock: Array<{ location_code: string; units: number }>;
  /** Units picked and still to pack: in batches that wait for packing, and in batches being packed. */
  awaitingPackUnits: number;
  packingUnits: number;
  /** Null when the shop's timezone cannot be read: which day it is, is then unknown. */
  shippedToday: number | null;
  packedNotShipped: number;
  cancelledAwaitingPickup: CancelledAwaitingPickup;
  /** How many of that total have partly left; packedNotShipped counts whole orders only. */
  cancelledPartlyDeparted: number;
  staleThresholdMinutes: number;
  /** MAP-05 P6-B: the shop's one daily cutoff. No order is assigned to it. */
  carrierCutoff: CarrierCutoff;
}

/**
 * Reads the tenant's live floor state. Read-only: the transaction exists to
 * scope `app.current_tenant` for RLS across the parallel queries, not to write.
 */
export async function getLiveActivity(shopId: number): Promise<LiveActivityPayload> {
  return db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

    const cutoffRow = await trx('shops as s').leftJoin('shop_operational_settings as sos', 'sos.shop_id', 's.id').where('s.id', shopId)
      .select('s.timezone', 'sos.daily_cpt_local').first();
    const shopDay = readShopDay(cutoffRow?.timezone ?? null);
    const departedToday = departedWithin(shopDay);

    const [
      pickerRows,
      batchRows,
      stowRows,
      receiveByBinRows,
      packObligations,
      wmsSettingsRow,
      outboundRow,
      cancelledPickups,
    ] = await Promise.all([
      // Pickers retain physical precision from their latest confirmed bin scan.
      // OV-132: liveness is a property of the BATCH, not of scan recency.
      // The old 4-hour filter on psl.scanned_at made an operator vanish
      // mid-batch whenever a walk between bins outran the window, and no
      // single value can satisfy both "picker crossing a long aisle" and
      // "batch genuinely abandoned". The batch decides presence; the scan
      // only supplies position, unbounded. Staleness is returned to the
      // client as last_scan_at and graded there (amber), never hidden.
      trx('pick_batches as pb')
        .select(
          'pb.picked_by as operator_id',
          'psl.location_code',
          'psl.scanned_at as last_scan_at',
          'pb.pick_batch_id',
          'pb.pick_last_activity_at as batch_activity_at'
        )
        .joinRaw(`
          LEFT JOIN LATERAL (
            SELECT s.location_code, s.scanned_at
            FROM pick_scan_log s
            WHERE s.pick_batch_id = pb.pick_batch_id
              AND s.scanned_by = pb.picked_by
              AND s.status = 'confirmed'
              AND s.location_code IS NOT NULL
            ORDER BY s.scanned_at DESC
            LIMIT 1
          ) psl ON TRUE
        `)
        .where('pb.shop_id', shopId)
        .where('pb.status', 'picking')
        .whereNotNull('pb.picked_by')
        .orderBy('pb.picked_by')
        .orderBy('pb.pick_last_activity_at', 'desc')
        .distinctOn('pb.picked_by'),

      // Active batches with line-level progress.
      trx('pick_batches as pb')
        .select(
          'pb.pick_batch_id',
          'pb.status',
          trx.raw('COALESCE(pb.units_picked, 0) AS picked_lines'),
          'pb.total_line_items',
          'pb.total_units',
          trx.raw('COALESCE(pb.units_packed, 0) AS units_packed')
        )
        .where('pb.shop_id', shopId)
        .whereIn('pb.status', ['picking', 'packing']),

      // MAP-05 P5-B: the tasks GET /wms/stow-tasks offers, per location, with the units still to place. A claimed task
      // counts too: only what is placed has left. Tasks without a location form a group of their own (location_code null)
      // and are never shown at a location. A group of one names its task, so that it can be opened.
      whereStowOffered(trx('stow_tasks').where('shop_id', shopId))
        .groupBy('location_code')
        .orderBy('location_code')
        .select(
          'location_code',
          trx.raw(`SUM(${STOW_REMAINING_SQL})::int AS pending_units`),
          trx.raw('COUNT(*)::int AS pending_tasks'),
          trx.raw('CASE WHEN COUNT(*) = 1 THEN MIN(stow_task_id::text) END AS stow_task_id')
        ),

      // OV-131: units physically sitting at a dock, keyed by their actual
      // recorded location. Deliberately NOT derived from receive_jobs —
      // that table has no location column at all, and its total_units is an
      // EXPECTED quantity from the PO, not an observation. The map reports
      // physical truth; job-level progress lives in the Warehouse module.
      trx('inventory_units')
        .where('shop_id', shopId)
        .where('status', 'received')
        .whereNotNull('current_location_code')
        .groupBy('current_location_code')
        .select('current_location_code as location_code')
        .count('lasyncro_unit_id as units'),

      readPackObligations(trx, shopId),
      // OV-132: staleness threshold, shared with the idle alert.
      trx('shop_wms_settings')
        .where('shop_id', shopId)
        .select('idle_alert_threshold_minutes')
        .first(),
      /**
       * OV-157: outbound apron. Playbook §5 reserved 'Shipped today' in the
       * layout from the start; §208 recorded that packed-not-shipped lived in
       * order_warehouse_status but was never exposed. Both ship here.
       *
       * order_warehouse_status has NO shop_id column — tenancy joins through
       * orders. Every other query here filters shopId directly; this one
       * cannot, and a missing join would leak across tenants.
       *
       * shipped_at is monotonic (migration 0088 trigger), so a row that
       * reports shipped today cannot silently revert.
       */
      trx('order_warehouse_status as ows')
        .join('orders as o', 'o.lasyncro_order_id', 'ows.lasyncro_order_id')
        .where('o.shop_id', shopId)
        .select(
          trx.raw(`COUNT(*) FILTER (WHERE ${departedToday.sql}) AS shipped_today`, departedToday.bindings),
          trx.raw(`COUNT(*) FILTER (WHERE ${AWAITING_HANDOVER_SQL}) AS packed_not_shipped`)
        )
        .first(),
      readCancelledAwaitingPickup(trx, shopId),
    ]);

    // C2E — spatial truth: a position is emitted only where there is physical
    // evidence, i.e. the picker's latest confirmed scan location, verbatim
    // (even a lane/frame). An unscanned picker is NOT anchored to the first
    // pick zone, and packers are NOT anchored to the first pack zone — pack
    // scans carry no location (OV-139), so a packer's position is unknown.
    // Their batches remain in activeBatches, so workflow counts are unchanged.
    // Freshness for located pickers is still reported verbatim (last_scan_at,
    // batch_activity_at) and graded by the client.
    const operatorPositions = pickerRows
      .filter(r => r.location_code != null && r.location_code !== '')
      .map(r => ({
        operator_id: String(r.operator_id),
        location_code: r.location_code as string,
        last_scan_at: r.last_scan_at ?? null,
        batch_activity_at: r.batch_activity_at,
        batch_id: r.pick_batch_id,
      }));

    const stowGroups = (stowRows as unknown as StowGroup[]).map(({ location_code, pending_units, pending_tasks, stow_task_id }) => ({
      location_code, pending_units: Number(pending_units), pending_tasks: Number(pending_tasks), stow_task_id }));
    const unlocated = stowGroups.find(group => group.location_code == null);

    return {
    // OV-142: field name retained for compatibility. C2E: only operators with
    // a confirmed scan location appear; each reports last_scan_at alongside
    // batch_activity_at. The client grades freshness; the server no longer
    // withholds a marker for being stale.
    pickerPositions: operatorPositions,
    activeBatches: batchRows.map(r => ({
        batch_id: r.pick_batch_id,
        status: r.status,
        picked_lines: Number(r.picked_lines),
        total_lines: Number(r.total_line_items),
        total_units: Number(r.total_units),
        units_packed: Number(r.units_packed),
        units_picked: Number(r.picked_lines),
      })),
      stowPressure: {
        pending_count: stowGroups.reduce((sum, group) => sum + group.pending_tasks, 0),
        total_units: stowGroups.reduce((sum, group) => sum + group.pending_units, 0),
        anchor_location: 'RECEIVE-1',
        by_location: stowGroups.flatMap(group => group.location_code == null ? [] : [{ ...group, location_code: group.location_code }]),
        unlocated: { tasks: unlocated?.pending_tasks ?? 0, units: unlocated?.pending_units ?? 0, stow_task_id: unlocated?.stow_task_id ?? null },
      },
      receiveAtDock: receiveByBinRows.map(r => ({
        location_code: r.location_code as string,
        units: Number(r.units),
      })),
      awaitingPackUnits: packObligations.awaiting,
      packingUnits: packObligations.packing,
      // OV-157: outbound apron counts. shippedToday is the only completion
      // signal on the Overview — every other number is a problem. packedNotShipped
      // is the urgent sub-stack: staged but not collected by the carrier.
      shippedToday: shopDay ? Number(outboundRow?.shipped_today ?? 0) : null,
      packedNotShipped: Number(outboundRow?.packed_not_shipped ?? 0),
      ...cancelledPickups,
      carrierCutoff: readCarrierCutoff(cutoffRow?.daily_cpt_local ?? null, cutoffRow?.timezone ?? null),
      // OV-132: the client grades marker staleness against this. Sourced from
      // shop_wms_settings so one tenant-configurable definition drives both the
      // idle alert and the map. idleAlert.service.ts bails when the row is
      // missing (:52) — the map cannot, since that would mean nothing is ever
      // stale, so it falls back to 15 minutes.
      staleThresholdMinutes: Number(
        wmsSettingsRow?.idle_alert_threshold_minutes ?? 15
      ),
    };
  });
}
