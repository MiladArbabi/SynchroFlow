// MAP-05 P5-B S3 — stow work and return decisions, one Ops Console row each, for Growth and Scale.
// Read only, from the lists the pages show: a row clears when its list is empty, never by opening it.
import { useContext, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from '../../api/axiosConfig';
import { AuthContext } from '../../contexts/AuthContext';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { stowRoute } from '../../pages/wms/stowRoute';
import { readStowTasks, STOW_TASKS_KEY, stowUnitsToPlace } from '../../pages/wms/stowTasks';
import type { OpsRow } from './opsConsoleModel';

export interface WorkObligations {
  rows: OpsRow[];
  /** Sources whose last read failed, so that their silence is not taken for "nothing to do". */
  unavailable: string[];
  /** A first answer is still on its way. */
  pending: boolean;
}

const row = (id: string, label: string, action: string, route: string): OpsRow => ({
  id, section: 'NOW', status: 'actionable', label, tone: 'info', groupKey: id, a11yLabel: 'work waiting',
  action: { kind: 'navigate', label: action, route },
});
const refused = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status === 403;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function useWorkObligationRows(): WorkObligations {
  const user = (useContext(AuthContext)?.user ?? null) as { id?: number; shop_id?: number } | null;
  const { isResolved, decide } = useCommercialAccess();
  const consolidated = !!user && isResolved && decide('overview.live_map').allowed;
  const stowAllowed = consolidated && decide('warehouse.operations').allowed;
  const returnsAllowed = consolidated && decide('returns.intake').allowed;
  // Under the keys the pages refresh, with an entry per person, because the role decides whether there is an answer.
  const stow = useQuery({
    queryKey: [...STOW_TASKS_KEY, 'obligation', user?.shop_id, user?.id],
    queryFn: readStowTasks,
    enabled: stowAllowed, refetchInterval: 60_000, retry: false,
  });
  const returns = useQuery({
    queryKey: ['returns', 'items', 'obligation', user?.shop_id, user?.id],
    queryFn: async () => (await axiosInstance.get('/api/v1/modules/returns/items')).data.data as Array<{ return_job_id: string }>,
    enabled: returnsAllowed, refetchInterval: 60_000, retry: false,
  });
  // The role's permission is the server's to judge: a refusal means there is nothing to show, not that something broke.
  const stowShown = stowAllowed && !refused(stow.error), returnsShown = returnsAllowed && !refused(returns.error);
  const tasks = stowShown && Array.isArray(stow.data) ? stow.data : undefined;
  const decisions = returnsShown && Array.isArray(returns.data) ? returns.data.length : 0;
  const stowFailed = stowShown && stow.isError, returnsFailed = returnsShown && returns.isError;
  const pending = (stowAllowed && stow.isPending) || (returnsAllowed && returns.isPending);

  return useMemo(() => {
    const units = stowUnitsToPlace(tasks ?? []);
    return {
      rows: [
        ...(tasks?.length ? [row('stow-work', `${plural(tasks.length, 'stow task', 'stow tasks')} · ${plural(units, 'unit', 'units')}`, 'Open stow',
          stowRoute(tasks.length === 1 ? tasks[0].stow_task_id : null))] : []),
        ...(decisions > 0 ? [row('return-decisions', `${plural(decisions, 'return needs', 'returns need')} a decision`, 'Review returns', '/returns/items')] : []),
      ],
      unavailable: [...(stowFailed ? ['Stow tasks'] : []), ...(returnsFailed ? ['Return decisions'] : [])],
      pending,
    };
  }, [tasks, decisions, stowFailed, returnsFailed, pending]);
}
