/**
 * MAP-01 F02 — counting work per location, from the existing count endpoints. Read only.
 * The task list and the opening progress share their cache entries with Warehouse Operations and the Ops Console.
 * A read that is not permitted, or that fails, leaves the locations unmarked: unknown is not an obligation.
 */
import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import { useAuth } from 'contexts/AuthContext';
import { usePlanEntitlement } from '../../hooks/usePlanEntitlement';
import { projectLocationCountWork, type CountTask, type LocationWork, type OpeningCountView } from '../overview/mapInventoryStates';

const PLACED = new Set(['dispatched', 'claimed', 'counting', 'manual_review']);

export function useLocationCountWork(enabled: boolean): Record<string, LocationWork> {
  const { can } = usePlanEntitlement();
  const { user } = useAuth();
  const readable = enabled && can('wms.recount') === true;
  const tasks = useQuery<CountTask[]>({
    queryKey: ['wms', 'recount-tasks'],
    queryFn: () => axiosInstance.get('/api/v1/wms/recount-tasks').then((r) => r.data.tasks),
    enabled: readable, refetchInterval: 15_000, retry: false,
  });
  const opening = useQuery<{ progress?: OpeningCountView }>({
    queryKey: ['wms', 'opening-inventory', 'progress'],
    queryFn: async () => (await axiosInstance.get('/api/v1/wms/opening-inventory/progress')).data,
    enabled: readable, refetchInterval: 15_000, retry: false,
  });
  const known = readable && !tasks.isError ? tasks.data : undefined;
  // The list names one location at most. A count of several locations names them in its own lines.
  const several = (known ?? []).filter((task) => PLACED.has(task.status) && task.purpose !== 'opening_inventory' && !task.scope_location_code);
  const lines = useQueries({
    queries: several.map((task) => ({
      queryKey: ['wms', 'recount-task-locations', task.recount_task_id],
      queryFn: async (): Promise<string[]> => {
        const { data } = await axiosInstance.get(`/api/v1/wms/recount-tasks/${encodeURIComponent(task.recount_task_id)}/lines`);
        return [...new Set((data.lines as { location_code: string }[]).map((line) => line.location_code))];
      },
      enabled: readable, staleTime: 60_000, retry: false,
    })),
  });
  const located = JSON.stringify(Object.fromEntries(several.map((task, i) => [task.recount_task_id, lines[i]?.data ?? []])));
  const progress = readable && !opening.isError ? opening.data?.progress : undefined;
  const id = typeof user?.id === 'number' ? user.id : null, manages = user?.role === 'owner' || user?.role === 'admin';
  return useMemo(() => projectLocationCountWork(known ?? [], progress, JSON.parse(located), { id, manages }), [known, progress, located, id, manages]);
}
