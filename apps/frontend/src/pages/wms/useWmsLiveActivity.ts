// apps/frontend/src/pages/wms/useWmsLiveActivity.ts
//
// WMS LIVE ACTIVITY HOOK
// ----------------------
// Polls GET /api/v1/wms/live-activity every 15s.
// Provides picker positions, active batch progress, and stow pressure
// for the Overview live map. Closes WG-11.
// See overview-live-map-playbook.md §6.

import { useQuery } from '@tanstack/react-query';
import { hideRefused, readUnlessRefused, type Refused } from '../../utils/refusedRead';
import { axiosInstance } from 'api/axiosConfig';
import type { CarrierCutoff } from './analyticsV1Model';

/**
 * OV-142: named for pickers, carries packers too since OV-136.
 */
export interface PickerPosition {
  operator_id: string;
  location_code: string;
  /**
   * OV-132: null for packers (pack scans carry no location — OV-139) and for
   * pickers on a live batch who have not scanned a bin yet. Was typed
   * non-nullable before chunk 1, which the response never honoured.
   */
  last_scan_at: string | null;
  /**
   * OV-132: the batch's last activity. Never null on a live batch — presence
   * is derived from this, not from scan recency. Grade freshness on
   * last_scan_at where present, falling back to this when it is null.
   */
  batch_activity_at: string;
  batch_id: string;
}

export interface ActiveBatch {
  batch_id: string;
  status: 'picking' | 'packing';
  /** Units under an old, wrong name; use units_picked. */
  picked_lines: number;
  /** Units, as total_units is. */
  units_picked?: number;
  total_lines: number;
  total_units: number;
  units_packed: number;
}

export interface StowPendingAtLocation {
  location_code: string;
  pending_units: number;
  pending_tasks: number;
  /** Only when it is exactly one task. */
  stow_task_id?: string | null;
}

export interface StowPressure {
  pending_count: number;
  anchor_location: string;
  /** OV-129: per-bin breakdown — drives stow badges on the live map. */
  by_location: StowPendingAtLocation[];
  /** MAP-05 P5-B: units still to place in all of these tasks, with or without a location. */
  total_units?: number;
  /** Tasks without a location: one figure for the whole warehouse, never shown at a location. */
  unlocated?: { tasks: number; units: number; stow_task_id: string | null };
}

/** OV-131: units physically at a dock, keyed by real location_code. */
export interface ReceiveAtDock {
  location_code: string;
  units: number;
}

export interface CancelledAwaitingPickupOrder {
  lasyncro_order_id: string;
  external_order_id: string | null;
  external_order_name: string | null;
  pick_batch_id: string | null;
  parcels: Array<{ parcel_id: string; sequence: number }>;
}

export interface WmsLiveActivity {
  pickerPositions: PickerPosition[];
  activeBatches: ActiveBatch[];
  stowPressure: StowPressure;
  receiveAtDock: ReceiveAtDock[];
  /** Units picked and still to pack, in batches that wait for packing. */
  awaitingPackUnits: number;
  /** The same in batches being packed. */
  packingUnits?: number;
  /** OV-157: orders with shipped_at today — the outbound apron's main stack. */
  shippedToday: number | null;
  /** OV-157: packed but not shipped — staged, carrier hasn't collected. */
  packedNotShipped: number;
  /** Cancelled orders of which something packed is still here. `total` counts all, `orders` lists the first. */
  cancelledAwaitingPickup?: { total: number; orders: CancelledAwaitingPickupOrder[] };
  /** How many of that total have partly left. They are not in packedNotShipped, which counts whole orders. */
  cancelledPartlyDeparted?: number;
  /**
   * OV-132: minutes after which an operator marker renders stale (amber).
   * From shop_wms_settings.idle_alert_threshold_minutes, default 15.
   */
  staleThresholdMinutes: number;
  /** The shop's one daily cutoff. No order is assigned to it. */
  carrierCutoff?: CarrierCutoff;
}

export function useWmsLiveActivity(enabled = true) {
  return hideRefused(useQuery<WmsLiveActivity | Refused>({
    queryKey: ['wms', 'live-activity'],
    queryFn: () => readUnlessRefused<WmsLiveActivity>(async () => (await axiosInstance.get('/api/v1/wms/live-activity')).data),
    refetchInterval: 15_000,
    staleTime: 0,
    enabled,
  }));
}
