// D4-C — account obligations that had guidance elsewhere (the sidebar badge,
// the inbox notice and Settings) but none in To do. P6-B C2 adds the shop timezone. Read only; each row opens
// the page that already owns the action.
import { useContext, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SHOP_TIMEZONE_KEY, getShopTimezone, getShopifyPrivacyRequests } from '../../api/shopSettings';
import { axiosInstance } from '../../api/axiosConfig';
import { AuthContext } from '../../contexts/AuthContext';
import type { OpsRow } from './opsConsoleModel';

/** Connection states only the merchant can clear. Refreshing and reconnecting clear themselves. */
const LOST_CONNECTION = new Set([
  'UNINSTALLED', 'CONNECTION_UNCONFIRMED', 'REAUTH_REQUIRED', 'UNINSTALL_VERIFICATION_UNRESOLVED',
]);
/** FAILED is retried automatically; these two wait for the owner. */
/**
 * Only what the owner can still do: download a data request's review export.
 * Everything else waits on the founder or the system.
 */
export function merchantPrivacyRequests<T extends {
  topic: string; status: string;
}>(requests: T[]): T[] {
  return requests.filter((r) => r.topic === 'customers/data_request' && r.status === 'REVIEW_REQUIRED');
}
const CONNECTION = '/settings/connections?connection=shopify';

const row = (id: string, label: string, route: string, action: string): OpsRow => ({
  id, section: 'NOW', status: 'attention', label, tone: 'warning', groupKey: id,
  a11yLabel: 'warning severity', action: { kind: 'navigate', label: action, route },
});

export function useAccountObligationRows(): OpsRow[] {
  const user = (useContext(AuthContext)?.user ?? null) as { id?: number; shop_id?: number; role?: string } | null;
  const owner = user?.role === 'owner';
  // Same key and response as the sidebar badge: one read, one answer.
  const connection = useQuery<{ connectionState?: string }>({
    queryKey: ['shopify-connection-status'],
    queryFn: async () => (await axiosInstance.get('/api/v1/integrations/sync-status')).data,
    enabled: owner || user?.role === 'admin',
    retry: false,
  });
  const requests = useQuery({
    queryKey: ['ops-privacy-requests', user?.shop_id, user?.id],
    queryFn: getShopifyPrivacyRequests,
    enabled: owner,
    retry: false,
    refetchInterval: 60_000,
  });
  // P6-B C2: read once, not polled. Saving the setting invalidates it. A failed read says nothing.
  const timezone = useQuery({
    queryKey: [...SHOP_TIMEZONE_KEY, user?.shop_id, user?.id],
    queryFn: getShopTimezone,
    enabled: owner || user?.role === 'admin',
    retry: false,
    staleTime: 5 * 60_000,
  });
  const zoneStatus = timezone.data?.timezone_status;
  const zoneNeeded = zoneStatus === 'missing' || zoneStatus === 'invalid';
  const state = connection.data?.connectionState;
  const lost = !!state && LOST_CONNECTION.has(state);
  const waiting = merchantPrivacyRequests(Array.isArray(requests.data) ? requests.data : []);
  const count = waiting.length;
  const only = count === 1 ? waiting[0].id : null;

  return useMemo(() => [
    ...(lost ? [row('shopify-connection', 'Shopify connection needs attention', CONNECTION, 'Check connection')] : []),
    ...(count > 0 ? [row(
      'privacy-requests',
      count === 1 ? '1 privacy request to review' : `${count} privacy requests to review`,
      `${CONNECTION}&tab=privacy${only ? `&request=${encodeURIComponent(only)}` : ''}`,
      'Review',
    )] : []),
    ...(zoneNeeded ? [row('shop-timezone', 'Set your shop timezone', '/settings/localization', 'Set timezone')] : []),
  ], [lost, count, only, zoneNeeded]);
}
