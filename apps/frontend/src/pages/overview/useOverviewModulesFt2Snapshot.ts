import { useQuery } from '@tanstack/react-query';
import { hideRefused, readUnlessRefused, type Refused } from '../../utils/refusedRead';
import { axiosInstance } from 'api/axiosConfig';
import { FT2DateRange } from '@lasyncro/ui-ft2';


export type OverviewModulesFt2Snapshot = {
  orders: {
    context?: {
      ordersObserved?: number | null;
    };
    totals?: {
      revenueTotal?: number | null;
      /**
       * Orders FT2 does not expose currency.
       * Overview must not reintroduce it.
       */
      // currency removed per FT2 contract
      /* currency?: string | null; */
    };
  } | null;

  products: {
    context?: {
      productsObserved?: number | null;
    };
  } | null;

  customers: {
    context?: {
      customersPresent?: boolean | null;
    };
  } | null;

  pulse: {
    revenueToday?: number | null;
    revenueDeltaVsYesterday?: number | null;
    atRiskRevenue?: number | null;
    blockedRevenue?: number | null;
    topBlockingType?: string | null;
    // OV-V1 structured Operations Pulse truth (backend OverviewPulse).
    blockedOrderCount?: number | null;
    inventoryWaitingCount?: number | null;
    inventoryBlockedRevenue?: number | null;
    pastSlaCount?: number | null;
    pastSlaRevenue?: number | null;
  } | null;
};

const DEFAULT_RANGE: FT2DateRange = { preset: 'past_30_days', from: null, to: null };

export function useOverviewModulesFt2Snapshot(range: FT2DateRange = DEFAULT_RANGE, enabled = true) {
  const result = hideRefused(useQuery<OverviewModulesFt2Snapshot | Refused>({
    queryKey: ['overview', 'modules-ft2', range.preset],
    enabled,
    queryFn: () => readUnlessRefused<OverviewModulesFt2Snapshot>(async () => {
      const { data } = await axiosInstance.get(
        '/api/v1/modules/overview/modules-ft2',{
        params:
          range.preset === 'custom'
            ? {
                preset: 'custom',
                from: range.from,
                to: range.to,
              }
            : {
                preset: range.preset,
            },
        });
      return data;
    }),
    // After a refusal it keeps asking, more slowly: only a successful read brings the figures back.
    refetchInterval: (query) => (query.state.data == null ? 5000 : 'refused' in query.state.data ? 30_000 : false),
  }));
  return result;
}
