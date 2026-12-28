import { geometryErrorMessage } from '../../../../../modules/floor-planning/src/ui/components/warehouseBoundary';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import { useToast } from '../../contexts/ToastContext';
import { printViaQz } from 'utils/qzPrint';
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
    onSuccess: (_data, payload) => {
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
    mutationFn: (locationCodes: string[]) =>
      axiosInstance
        .delete('/api/v1/floor-planning/zones', {
          data: { location_codes: locationCodes },
        })
        .then(r => r.data as { success: true; deleted: number }),

    onError: () => {
      show(
        'Failed to delete selected components. Check for stock or dependent components.',
        'error',
      );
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

// FP-15/FP-17a: responseType 'blob' is a local override for this one call
// — the backend now returns a real PDF, not JSON. FP-17a wires this into
// the QZ Tray delivery layer (role: location_label) as the primary path
// — silent thermal print when QZ Tray is running and a default
// location_label printer is configured. Falls back to opening the PDF
// in a new browser tab (native print dialog) when QZ dispatch fails or
// isn't configured, same as the original FP-15 behavior.
export function usePrintBarcode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (locationCode: string) =>
      axiosInstance
        .post(`/api/v1/floor-planning/zones/${locationCode}/print`, {}, { responseType: 'blob' })
        .then(r => r.data as Blob),
    onSuccess: async (blob) => {
      // Single-location print from the canvas editor (outside the Barcodes tab).
      // SHOP-REVIEW-BARCODE-PRINT-05 only reworks the Barcodes surface; this
      // path keeps its existing best-effort behaviour, adapted to printViaQz's
      // structured result.
      const dispatch = await printViaQz(blob, 'location_label', axiosInstance);
      if (dispatch.status !== 'dispatched') {
        const url = window.open(URL.createObjectURL(blob), '_blank');
        if (!url) console.warn('[FP-15] Label popup blocked — check browser popup settings');
      }
      void qc.invalidateQueries({ queryKey: ['floor-planning'] });
    },
  });
}

// FP-16: batch print — mutationFn returns the raw Blob (no onSuccess
// side-effect here) because PrintPreviewPanel needs to open the blob
// itself via the onBatchPrint callback prop; unlike usePrintBarcode,
// there's no last_printed_at invalidation tied to a single zone here.
export function useBatchPrintBarcodes() {
  return useMutation({
    mutationFn: ({ locationCodes, formatId }: { locationCodes: string[]; formatId: string }) =>
      axiosInstance
        .post('/api/v1/floor-planning/zones/print-batch', { locationCodes, formatId }, { responseType: 'blob' })
        .then(r => r.data as Blob),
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