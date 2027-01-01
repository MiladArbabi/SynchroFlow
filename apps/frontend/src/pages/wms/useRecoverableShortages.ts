// apps/frontend/src/pages/wms/useRecoverableShortages.ts
// MAP-05 P5-B S4: Problem Center units that match the shortage of blocked orders. Information only.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import { useAuth } from 'contexts/AuthContext';
import { getSessionGeneration } from '../../utils/authStore';

export interface RecoverableShortage {
  variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  /** What all waiting orders miss of this item; null while it is not counted yet. */
  short: number | null;
  blocked_orders: number;
  recoverable_units: number;
}

/** `complete` false: more cases are open than were checked, so the units are a minimum. */
type Answer = { items: RecoverableShortage[]; complete: boolean };
type Denied = { denied: true };

/**
 * A refusal is kept as the answer, so it replaces the figures and outlasts failed reads and a closed panel (gcTime).
 * Only a successful read replaces it.
 */
async function read(): Promise<Answer | Denied> {
  try {
    return (await axiosInstance.get('/api/v1/wms/recoverable-shortages')).data;
  } catch (error) {
    if ((error as { response?: { status?: number } } | null)?.response?.status === 403) return { denied: true };
    throw error;
  }
}

export function useRecoverableShortages(enabled: boolean) {
  const { user } = useAuth();
  // Figures from before this panel opened prove nothing about access now: plan or permission may have changed since.
  const [openedAt] = useState(() => Date.now());
  const query = useQuery<Answer | Denied>({
    queryKey: ['wms', 'recoverable-shortages', user?.shop_id, user?.id, getSessionGeneration()],
    queryFn: read,
    gcTime: Infinity,
    refetchInterval: 30_000,
    staleTime: 0,
    retry: false,
    enabled,
  });
  const denied = query.data != null && 'denied' in query.data;
  const data = enabled && query.data != null && !('denied' in query.data) && query.dataUpdatedAt >= openedAt ? query.data : undefined;
  // Without a confirmed read, only an owner or admin is told that the figures are unknown: they always have Problem Center access.
  const mayKnow = data != null || user?.role === 'owner' || user?.role === 'admin';
  return { data, failed: enabled && query.isError && !denied && mayKnow };
}
