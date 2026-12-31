// SF-SHIP-S6 — shipping exceptions transport for the Problem Center.
//
// Shipping problems (Shopify writeback outcomes, shipped-but-not-fulfilled
// orders, unmatched carrier pickups, carrier/collection attention) are now
// queue items of the ONE canonical Problem Center queue — there is no separate
// shipping banner, list or resolution engine. This module only reads the
// existing endpoint and posts to the existing resolve endpoint.
//
// The list is derived server-side from current state, so an item disappears by
// itself once its condition is resolved.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import type { ShippingProblem } from '@lasyncro/problem-center';
import { useAuth } from '../../contexts/AuthContext';
import { getSessionGeneration } from '../../utils/authStore';

export type { ShippingProblem };

export const SHIPPING_PROBLEMS_KEY = ['wms', 'problem-center', 'shipping'];
const POLL_MS = 30_000;

type ShippingProblemsResponse = { items: ShippingProblem[]; can_resolve?: boolean };

/**
 * `enabled` mirrors Problem Center access: the endpoint requires
 * warehouse.operations, so it is never called before access is granted.
 */
export function useShippingProblems(enabled: boolean) {
  const { user } = useAuth();
  const scopeReady = enabled && !!user?.shop_id && !!user?.id;
  const query = useQuery({
    queryKey: [...SHIPPING_PROBLEMS_KEY, user?.shop_id, user?.id, getSessionGeneration()],
    queryFn: async () =>
      (await axiosInstance.get<ShippingProblemsResponse>('/api/v1/wms/problem-center/shipping')).data,
    refetchInterval: POLL_MS,
    enabled: scopeReady,
  });
  return {
    // undefined (never loaded) is NOT an empty list: the module must be able to
    // tell "nothing wrong" from "not loaded".
    problems: query.data?.items,
    canResolve: query.data?.can_resolve === true,
    isError: scopeReady && query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

/** Operator copy for the outcome the existing resolve endpoint reported. */
export function writebackOutcomeNotice(action: 'authorize_resend' | 'reconcile' | 'acknowledge', outcome: unknown): string {
  if (action === 'acknowledge') return 'Acknowledged.';
  if (action === 'authorize_resend') {
    return outcome === 'reconciled_created'
      ? 'Shopify already has the fulfillment. Nothing was sent.'
      : 'Resend authorized.';
  }
  if (outcome === 'reconciled_created') return 'Shopify has the fulfillment. Resolved.';
  if (outcome === 'reconciled_not_created') return 'Shopify has no fulfillment for this order. Fulfill it in Shopify.';
  return 'Shopify could not confirm the outcome yet. Check again later or acknowledge.';
}

/** POST to the EXISTING writeback resolve endpoint. Returns the operator notice. */
export function useResolveShippingProblem() {
  const qc = useQueryClient();
  return async (problem: ShippingProblem, action: 'authorize_resend' | 'reconcile' | 'acknowledge', note: string): Promise<string> => {
    if (!problem.attempt_id) throw new Error('This exception has no Shopify attempt to resolve.');
    try {
      const res = await axiosInstance.post(
        `/api/v1/wms/orders/${problem.lasyncro_order_id}/shopify-writeback/${problem.attempt_id}/resolve`,
        action === 'reconcile' ? { action } : { action, note: note.trim() },
      );
      return writebackOutcomeNotice(action, res.data?.outcome ?? res.data?.state);
    } finally {
      await qc.invalidateQueries({ queryKey: SHIPPING_PROBLEMS_KEY });
    }
  };
}
