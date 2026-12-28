import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';

export type BillingUsageData = {
  tier: string;
  ingested_orders: number;
  shipped_orders: number;
  processed_orders: number;
  included_allowance: number;
  remaining_included: number;
  usage_percent: number;
  overage_units: number;
  overage_rate_cents: number | null;
  estimated_overage_cents: number;
  /** Charging is active for new additional orders in the current paid cycle. */
  overage_charged?: boolean;
  /** The paid period ended and its renewal is not confirmed: later orders are not charged. */
  overage_paused_since?: string | null;
  period_starts_at: string | null;
  period_ends_at: string | null;
  /** Basic only: the orders started this month and the places left. */
  order_admission?: { limit: number; used: number; remaining: number; resets_at: string } | null;
  /** Members besides the owner. */
  team?: { current: number; limit: number };
};

export function useBillingUsage(options: {
  enabled?: boolean;
  poll?: boolean;
} = {}) {
  const enabled = options.enabled ?? true;
  const poll = options.poll ?? false;

  return useQuery<BillingUsageData>({
    queryKey: ['billing-usage'],
    queryFn: async () => {
      const { data } = await axiosInstance.get('/api/v1/billing/usage');
      return data;
    },
    enabled,
    refetchInterval: enabled && poll ? 60_000 : false,
    placeholderData: (prev) => prev,
  });
}
