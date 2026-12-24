// apps/frontend/src/pages/wms/usePickBatches.ts
//
// Fetches active pick batches for the Fulfillment Queue surface.
// Endpoint: GET /api/v1/wms/batches
// Excludes pack_complete and cancelled — server-side filtered.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';

export interface PickBatch {
  pick_batch_id: string;
  status: 'pending' | 'picking' | 'pick_complete' | 'packing' | 'pack_complete' | 'cancelled';
  release_trigger: 'auto' | 'manual';
  total_line_items: number;
  total_units: number;
  units_picked: number;
  units_packed: number;
  picked_by: number | null;
  packed_by: number | null;
  pick_claimed_at: string | null;
  pick_completed_at: string | null;
  pack_claimed_at: string | null;
  pack_completed_at: string | null;
  released_at: string;
  assigned_operator_id: number | null;
  assigned_packer_id: number | null;
  picker_name: string | null;
  packer_name: string | null;
  // SF-PICK-ASSIGN-01 — assignment and idle-recovery state.
  assigned_operator_name?: string | null;
  pick_assigned_at?: string | null;
  pick_last_activity_at?: string | null;
  pick_custody_ack_required?: boolean;
  /** Present only for the batch's current owner. */
  pick_claim_generation?: string | null;
  idle_minutes?: number | null;
  recovery_threshold_minutes?: number;
  recovery_eligible?: boolean;
}

export interface PickBatchLineItem {
  lasyncro_line_item_id: string;
  lasyncro_variant_id: string;
  lasyncro_order_id: string;
  reservation_allocation_id?: string | null;
  sku: string | null;
  title: string;
  quantity: number;
  location_code: string;
}

export function usePickBatches(options?: { refetchInterval?: number; enabled?: boolean }) {
  return useQuery<{ batches: PickBatch[] }>({
    queryKey: ['wms', 'batches'],
    queryFn: async () => {
      const { data } = await axiosInstance.get('/api/v1/wms/batches');
      return data;
    },
    // Default 30s; Order Flow passes a faster cadence for the live matrix/iso
    refetchInterval: options?.refetchInterval ?? 30_000,
    enabled: options?.enabled ?? true,
  });
}

export interface PickBatchOrderLineItem {
  lasyncro_line_item_id: string;
  lasyncro_order_id: string;
  lasyncro_variant_id: string;
  sku: string | null;
  product_title: string;
  variant_title: string | null;
  quantity: number;
  pack_scanned: boolean;
  has_tracked_unit: boolean;
}

export interface PickBatchOrder {
  lasyncro_order_id: string;
  external_order_id: string;
  external_order_name?: string | null;
  wms_barcode: string | null;
  total_price: number;
  currency: string;
  warehouse_status: string | null;
  line_items: PickBatchOrderLineItem[];
}

export function usePickBatchOrders(batchId: string | null) {
  return useQuery<{ orders: PickBatchOrder[] }>({
    queryKey: ['wms', 'batch-orders', batchId],
    queryFn: async () => {
      const { data } = await axiosInstance.get(
        `/api/v1/wms/batch/${batchId}/orders`,
      );
      return data;
    },
    enabled: !!batchId,
  });
}

export interface CancelBatchResult {
  pick_batch_id: string;
  status: 'cancelled';
  returned_order_count: number;
  released_reservation_count: number;
  released_units: number;
}

export function useCancelBatch() {
  const qc = useQueryClient();

  return useMutation<CancelBatchResult, Error, string>({
    mutationFn: async (batchId) => {
      const { data } = await axiosInstance.post(
        `/api/v1/wms/batch/${batchId}/cancel`,
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['wms', 'batches'] });
      qc.invalidateQueries({ queryKey: ['wms', 'order-pool'] });
      qc.invalidateQueries({ queryKey: ['orders', 'constrained'] });
    },
  });
}

export function usePickBatchLineItems(batchId: string | null) {
  return useQuery<{ line_items: PickBatchLineItem[] }>({
    queryKey: ['wms', 'batch-line-items', batchId],
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/wms/batch/${batchId}/line-items`);
      return data;
    },
    enabled: !!batchId,
  });
}
