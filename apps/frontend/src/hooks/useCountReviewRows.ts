// OPS-UX-01 — counts waiting for an owner/admin decision, as Ops Console NOW rows.
// Closing a count with differences raises no alert, so the Console reads the
// canonical count list itself. Same query key as the Operations page (one cache).
import { useContext, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from '../api/axiosConfig';
import { AuthContext } from '../contexts/AuthContext';
import type { OpsRow } from '../components/OpsConsole/opsConsoleModel';
import { usePlanEntitlement } from './usePlanEntitlement';

interface RecountTaskRow {
  recount_task_id: string;
  label: string;
  status: string;
  purpose?: string | null;
}

export function buildCountReviewRows(tasks: readonly RecountTaskRow[]): OpsRow[] {
  return tasks
    // Opening-count bins are already one obligation: the opening-count Setup row.
    .filter((task) => task.status === 'manual_review' && task.purpose !== 'opening_inventory')
    .map((task) => ({
      id: `count-review:${task.recount_task_id}`,
      section: 'NOW' as const,
      status: 'attention' as const,
      label: `${task.label}: count needs review`,
      tone: 'warning' as const,
      groupKey: 'count-review',
      a11yLabel: 'warning severity',
      action: {
        kind: 'navigate' as const,
        label: 'Review',
        route: `/warehouse/operations?reviewCountId=${encodeURIComponent(task.recount_task_id)}`,
      },
    }));
}

/** Empty for operators, unentitled shops and failed reads. The backend stays the authority. */
export function useCountReviewRows(): OpsRow[] {
  const { can } = usePlanEntitlement();
  const role = (useContext(AuthContext)?.user as { role?: string } | null | undefined)?.role;
  const enabled = (role === 'owner' || role === 'admin') && can('wms.recount');
  const { data } = useQuery<RecountTaskRow[]>({
    queryKey: ['wms', 'recount-tasks'],
    queryFn: () => axiosInstance.get('/api/v1/wms/recount-tasks').then((r) => r.data.tasks),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
  return useMemo(() => (enabled && Array.isArray(data) ? buildCountReviewRows(data) : []), [enabled, data]);
}
