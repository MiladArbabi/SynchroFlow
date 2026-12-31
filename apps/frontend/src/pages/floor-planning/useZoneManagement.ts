import { geometryErrorMessage } from '../../../../../modules/floor-planning/src/ui/components/warehouseBoundary';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import { useToast } from '../../contexts/ToastContext';
import { printViaQz } from 'utils/qzPrint';
import { formatLocationAddress, type AddressableLocation, type ReturnPlacement } from '@lasyncro/shared';
import type { WarehouseLocationType } from '@lasyncro/shared/ui';

/**
 * useZoneManagement — CRUD mutations for warehouse_locations.
 * Invalidates grid + layout queries on success so UI refreshes automatically.
 */

interface CreateZonePayload {
  location_code: string;
  type: WarehouseLocationType;
  zone_type?: string | null;
  parent_location_code?: string;
  barcode?: string;
  /** Package 4: claim one level of the parent rack (optional). */
  rack_level?: number;
}

interface UpdateZonePayload {
  active?: boolean;
  barcode?: string;
  parent_location_code?: string;
  // Canvas editor fields — written on drag-end and resize-end
  position_x?: number | null;
  position_y?: number | null;
  width?: number | null;
  depth?: number | null;
  orientation?: number;
  rack_levels?: number | null;
  zone_type?: string | null;
  dock_face?: 'north' | 'south' | 'east' | 'west' | 'none' | null;
  access_front_m?: number | null;
  access_rear_m?: number | null;
}

/** Where returning locations went, in one message. Null when nothing returned. */
function returnMessage(placements: ReturnPlacement[] | undefined): string | null {
  if (!placements?.length) return null;
  if (placements.length === 1) {
    const [{ location_code: code, result }] = placements;
    if (result === 'restored') return `${code} is active and back at its place.`;
    if (result === 'relocated') return `${code} is active. Its old place is no longer free, so it now stands at the closest free place.`;
    return result === 'unplaced' ? `${code} is active but not on the floor. Place it from the palette.` : `${code} is active.`;
  }
  const named = (result: ReturnPlacement['result']) => placements.filter((placement) => placement.result === result).map((placement) => placement.location_code).join(', ');
  const moved = named('relocated'), loose = named('unplaced');
  return `${placements.length} locations are active.${moved && ` Moved to the closest free place: ${moved}.`}${loose && ` Not on the floor: ${loose}.`}`;
}
const inactiveMessage = (codes: string[]) => `${codes.length === 1 ? `${codes[0]} is` : `${codes.length} locations are`} inactive and off the map. Activate ${codes.length === 1 ? 'it' : 'them'} again in Edit layout.`;

/** Several locations at once, all or none (Core and above). */
export function useSetZonesActive() {
  const qc = useQueryClient();
  const { show } = useToast();
  return useMutation({
    mutationFn: ({ locationCodes, active }: { locationCodes: string[]; active: boolean }) =>
      axiosInstance.patch('/api/v1/floor-planning/zones/active', { location_codes: locationCodes, active })
        .then(r => r.data as { success: true; updated: number; placements: ReturnPlacement[] }),
    onError: (err) => show(geometryErrorMessage(err, 'Could not change these locations. Nothing was changed.'), 'error'),
    onSuccess: (data, { locationCodes, active }) => {
      const message = active ? returnMessage(data.placements) : inactiveMessage(locationCodes);
      if (message) show(message, 'success');
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
      void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
    },
  });
}

export function useCreateZone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateZonePayload) =>
      axiosInstance.post('/api/v1/floor-planning/zones', payload).then(r => r.data),
    onSuccess: (_data, payload) => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
      if (payload.type === 'bin' && (payload.zone_type == null || ['pick', 'storage'].includes(payload.zone_type))) {
        void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
      }
    },
  });
}

export function useUpdateZone() {
  const qc = useQueryClient();
  const { show } = useToast();
  const queryKey = ['floor-planning', 'layout'];
  return useMutation({
    mutationFn: ({ locationCode, ...payload }: UpdateZonePayload & { locationCode: string }) =>
      axiosInstance.patch(`/api/v1/floor-planning/zones/${locationCode}`, payload).then(r => r.data),
    // FP-09: optimistic update. Without this, the UI showed stale values
    // (e.g. rack_levels reverting) if the user navigated away before the
    // PATCH round-trip completed and invalidateQueries refetched — the
    // cache still held pre-edit data during that window. onMutate writes
    // the change into the cache immediately; onError rolls back if the
    // save actually fails; onSuccess still invalidates as the final
    // reconciliation against real server state.
    onMutate: async ({ locationCode, ...payload }) => {
      await qc.cancelQueries({ queryKey });
      const previous = qc.getQueryData<{ zones: Array<Record<string, unknown>> }>(queryKey);
      if (previous) {
        qc.setQueryData(queryKey, {
          ...previous,
          zones: previous.zones.map(z =>
            z.location_code === locationCode ? { ...z, ...payload } : z
          ),
        });
      }
      return { previous };
    },
    // FP-13: surface a toast when a rollback actually happens, so a
    // failed save doesn't just silently revert with no explanation -
    // previously the value would snap back with zero indication of why.
    onError: (err, _vars, context) => {
      if (context?.previous) qc.setQueryData(queryKey, context.previous);
      show(geometryErrorMessage(err, 'Failed to save changes — reverted to last saved value.'), 'error');
    },
    onSuccess: (data, payload) => {
      const message = payload.active === false ? inactiveMessage([payload.locationCode]) : returnMessage(data?.placements);
      if (message) show(message, 'success');
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
      if (payload.active !== undefined || payload.zone_type !== undefined) {
        void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
      }
    },
  });
}


export interface UpdateZonePosition {
  location_code: string;
  position_x: number;
  position_y: number;
}

export function useUpdateZonePositions() {
  const qc = useQueryClient();
  const { show } = useToast();
  const queryKey = ['floor-planning', 'layout'];

  return useMutation({
    mutationFn: (positions: UpdateZonePosition[]) =>
      axiosInstance
        .patch('/api/v1/floor-planning/zones/positions', { positions })
        .then(r => r.data),

    // C2b — one optimistic cache transition for the complete group.
    // Server persistence is transactional, so rollback is also whole-group.
    onMutate: async (positions) => {
      await qc.cancelQueries({ queryKey });

      const previous =
        qc.getQueryData<{ zones: Array<Record<string, unknown>> }>(queryKey);

      if (previous) {
        const byCode = new Map(
          positions.map(position => [position.location_code, position]),
        );

        qc.setQueryData(queryKey, {
          ...previous,
          zones: previous.zones.map(zone => {
            const code = String(zone.location_code ?? '');
            const next = byCode.get(code);

            return next
              ? {
                  ...zone,
                  position_x: next.position_x,
                  position_y: next.position_y,
                }
              : zone;
          }),
        });
      }

      return { previous };
    },

    onError: (err, _positions, context) => {
      if (context?.previous) {
        qc.setQueryData(queryKey, context.previous);
      }

      show(
        geometryErrorMessage(err, 'Failed to move selected components — reverted to their previous positions.'),
        'error',
      );
    },

    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}


export interface UpdateLayoutGroupPayload {
  location_codes: string[];
  state: 'inherited' | 'grouped' | 'independent';
  aisle_code?: string;
}

/** What racks and stations move with. The editor shows a refusal; this only keeps the page in step. */
export function useUpdateLayoutGroup() {
  const qc = useQueryClient();
  const queryKey = ['floor-planning', 'layout'];

  return useMutation({
    mutationFn: (payload: UpdateLayoutGroupPayload) =>
      axiosInstance.patch('/api/v1/floor-planning/zones/layout-group', payload).then(r => r.data),
    onSuccess: (_result, { location_codes, state, aisle_code }) => {
      const codes = new Set(location_codes);
      qc.setQueryData<{ zones: Array<Record<string, unknown>> }>(queryKey, (current) => current && {
        ...current,
        zones: current.zones.map((zone) => codes.has(String(zone.location_code))
          ? { ...zone, layout_group_code: state === 'grouped' ? aisle_code : state === 'independent' ? zone.location_code : null } : zone),
      });
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}


export interface DuplicateZonesPayload {
  location_codes: string[];
  /** One copy of the selection. */
  offset?: { x: number; y: number };
  /** Several copies, created together or not at all. */
  offsets?: Array<{ x: number; y: number }>;
  /** Name of the only copy of one location; otherwise the server numbers copies. */
  location_code?: string;
}

export interface DuplicateZonesResult {
  success: true;
  created: Array<{
    source_location_code: string;
    location_code: string;
  }>;
}

export function useDuplicateZones() {
  const qc = useQueryClient();
  const { show } = useToast();

  return useMutation({
    mutationFn: (payload: DuplicateZonesPayload) =>
      axiosInstance
        .post('/api/v1/floor-planning/zones/duplicate', payload)
        .then(r => r.data as DuplicateZonesResult),

    onError: (err) => {
      show(geometryErrorMessage(err, 'Could not create the copies. Try again.'), 'error');
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}

export function useDeleteZones() {
  const qc = useQueryClient();
  const { show } = useToast();

  return useMutation({
    mutationFn: (request: string[] | { locationCodes: string[]; moveChildrenTo?: string }) => {
      const { locationCodes, moveChildrenTo } = Array.isArray(request) ? { locationCodes: request, moveChildrenTo: undefined } : request;
      return axiosInstance
        .delete('/api/v1/floor-planning/zones', {
          data: { location_codes: locationCodes, ...(moveChildrenTo ? { move_children_to: moveChildrenTo } : {}) },
        })
        .then(r => r.data as { success: true; deleted: number });
    },

    onError: (err) => {
      show(geometryErrorMessage(err, 'Failed to delete selected components. Check for stock or dependent components.'), 'error');
    },
    onSuccess: (_data, payload) => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
      void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
    },
  });
}

export function useDeleteZone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (locationCode: string) =>
      axiosInstance.delete(`/api/v1/floor-planning/zones/${locationCode}`).then(r => r.data),
    onSuccess: (_data, payload) => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
      void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
    },
  });
}

export function useUpdateProductBarcode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ lasyncroVariantId, barcode }: { lasyncroVariantId: string; barcode: string }) =>
      axiosInstance.patch(`/api/v1/floor-planning/products/${lasyncroVariantId}/barcode`, { barcode }).then(r => r.data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}

/** The addresses the map and the label preview show now, so the server can refuse a label that would say something else. */
function shownAddresses(qc: QueryClient, codes: string[]): Record<string, string> | undefined {
  const zones = qc.getQueryData<{ zones: AddressableLocation[] }>(['floor-planning', 'layout'])?.zones;
  if (!zones) return undefined;
  const byCode = new Map(zones.map((zone) => [zone.location_code, zone]));
  return Object.fromEntries(codes.filter((code) => byCode.has(code)).map((code) => [code, formatLocationAddress(code, byCode)]));
}

/** Generated labels change the label state; a refusal means that the map shown here is out of date. */
function refreshLabelState(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ['floor-planning'] });
  void qc.invalidateQueries({ queryKey: ['onboarding', 'readiness'] });
}

// FP-15/FP-17a: responseType 'blob' is a local override for this one call
// — the backend now returns a real PDF, not JSON. FP-17a wires this into
// the QZ Tray delivery layer (role: location_label) as the primary path
// — silent thermal print when QZ Tray is running and a default
// location_label printer is configured. Falls back to opening the PDF
// in a new browser tab (native print dialog) when QZ dispatch fails or
// isn't configured, same as the original FP-15 behavior.
// UNIFIED-MAP-01: the print window delivers the label itself, so it asks for `deliver: false`.
export function usePrintBarcode({ deliver = true }: { deliver?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (locationCode: string) =>
      axiosInstance
        .post(`/api/v1/floor-planning/zones/${locationCode}/print`, { address: shownAddresses(qc, [locationCode])?.[locationCode] }, { responseType: 'blob' })
        .then(r => r.data as Blob),
    onSuccess: async (blob) => {
      // Single-location print from the canvas editor (outside the Barcodes tab).
      // SHOP-REVIEW-BARCODE-PRINT-05 only reworks the Barcodes surface; this
      // path keeps its existing best-effort behaviour, adapted to printViaQz's
      // structured result.
      if (deliver) {
        const dispatch = await printViaQz(blob, 'location_label', axiosInstance);
        if (dispatch.status !== 'dispatched') {
          const url = window.open(URL.createObjectURL(blob), '_blank');
          if (!url) console.warn('[FP-15] Label popup blocked — check browser popup settings');
        }
      }
    },
    onSettled: () => refreshLabelState(qc),
  });
}

// FP-16: batch print — mutationFn returns the raw Blob because
// PrintPreviewPanel opens it itself via the onBatchPrint callback prop.
export function useBatchPrintBarcodes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ locationCodes, formatId }: { locationCodes: string[]; formatId: string }) =>
      axiosInstance
        .post('/api/v1/floor-planning/zones/print-batch', { locationCodes, formatId, addresses: shownAddresses(qc, locationCodes) }, { responseType: 'blob' })
        .then(r => r.data as Blob),
    onSettled: () => refreshLabelState(qc),
  });
}

// SHOP-REV-01i: product label print. Mirrors usePrintBarcode's delivery
// path exactly — silent QZ dispatch first (role product_label), browser
// tab fallback when QZ Tray isn't running or has no printer for the role.
//
// The endpoint mints the LSP- identity on demand, so a product that has
// never had a barcode gets one on first print and the same value on every
// reprint. Invalidates floor-planning so the Barcodes tab reflects the
// newly minted code without a manual refresh.
export function usePrintProductBarcode() {
  const qc = useQueryClient();
  return useMutation({
    // SHOP-REVIEW-BARCODE-PRINT-05: this hook now only fetches the label PDF.
    // FloorPlanningPage.onPrintProductBarcode owns the QZ dispatch + fallback
    // outcome (submitPrint), and the Barcodes UI renders the durable
    // Open/Download recovery. Doing dispatch here as well would double-print.
    mutationFn: (lasyncroVariantId: string) =>
      axiosInstance
        .post(`/api/v1/floor-planning/products/${lasyncroVariantId}/print`, {}, { responseType: 'blob' })
        .then(r => r.data as Blob),
    onSuccess: () => {
      // The endpoint mints the LSP- identity on first print — refresh so the
      // Barcodes tab shows the newly minted code without a manual refresh.
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}

// SHOP-REV-01m: batch product label print. Mirrors useBatchPrintBarcodes —
// mutationFn returns the raw Blob and the caller (FloorPlanningPage) attempts
// QZ dispatch, returning null when it succeeded so PrintPreviewPanel skips
// opening a browser tab and the label isn't printed twice.
export function useBatchPrintProductBarcodes() {
  return useMutation({
    mutationFn: ({ lasyncroVariantIds, formatId }: { lasyncroVariantIds: string[]; formatId: string }) =>
      axiosInstance
        .post('/api/v1/floor-planning/products/print-batch', { lasyncroVariantIds, formatId }, { responseType: 'blob' })
        .then(r => r.data as Blob),
  });
}