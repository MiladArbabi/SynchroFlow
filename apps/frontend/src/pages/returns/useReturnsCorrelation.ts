// apps/frontend/src/pages/returns/useReturnsCorrelation.ts
import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';

export type CorrelationRow = {
  lasyncro_variant_id: string;
  variant_title: string | null;
  sku: string | null;
  receive_job_id: string | null;
  batch_received_at: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  /** Units the returns desk received back from customers. */
  units_returned: number;
  /** Units refunded, whether or not they came back. Absent on older responses. */
  units_refunded?: number;
  units_received: number; // quantity_accepted from receive job — batch denominator (A-013)
  return_rate_pct: number | null;
  revenue_lost: number;
};

/** A supplier with at least one return or refund. `supplier_id` null: the supplier could not be proven. */
export type SupplierReturns = Pick<CorrelationRow, 'supplier_id' | 'supplier_name' | 'units_returned' | 'units_refunded' | 'units_received' | 'return_rate_pct'>
  & { sku_count: number };

export type ReturnsCorrelationResponse = {
  data: CorrelationRow[];
  suppliers?: SupplierReturns[];
};

/**
 * COMMERCIAL-ACCESS-ARCH-01 P0-A3-3: `enabled` lets a commercially gated
 * surface stop ACQUIRING premium correlation data, not merely stop rendering
 * it. Defaults to true so any caller omitting the argument is unchanged.
 */
export function useReturnsCorrelation(enabled = true) {
  return useQuery<ReturnsCorrelationResponse>({
    enabled,
    queryKey: ['returns', 'correlation'],
    queryFn: async () => {
      const { data } = await axiosInstance.get(
        '/api/v1/modules/returns/correlation'
      );
      return data;
    },
    refetchInterval: 300_000,
    placeholderData: (prev) => prev,
  });
}