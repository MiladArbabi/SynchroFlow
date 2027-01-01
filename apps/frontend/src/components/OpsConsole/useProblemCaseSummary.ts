// D4-C — how many Problem Center cases are outstanding, for the one Ops Console
// notification. Same reads and same queue builder as the Problem Center page, so
// one case is one case in both places. Read only.
import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { buildQueue, type ProblemTask } from '@lasyncro/problem-center';
import { axiosInstance } from '../../api/axiosConfig';
import { AuthContext } from '../../contexts/AuthContext';
import { useProblemCenter } from '../../pages/problem-center/useProblemCenter';
import { useShippingProblems } from '../../pages/problem-center/useShippingProblems';
import { usePackDecisions } from '../../pages/problem-center/usePackDecisions';
import type { ProblemCases } from './opsConsoleModel';

/** GET /wms/problem-center/shipping returns at most this many of each kind. */
const SHIPPING_KIND_LIMIT = 100;

/** The source records behind the outstanding cases, to match alerts against. */
export function caseReferences(
  queue: ReturnType<typeof buildQueue>,
  decisions: ReadonlyArray<{ pick_batch_id: string }>,
): Set<string> {
  const refs = new Set<string>(decisions.map((d) => `batch:${d.pick_batch_id}`));
  for (const item of queue.filter((i) => i.bucket !== 'resolved')) {
    for (const member of item.members ?? [item]) {
      const task: ProblemTask | undefined = member.task;
      if (task?.pick_batch_id) refs.add(`batch:${task.pick_batch_id}`);
      if (task?.source_exception_id) refs.add(`task:${task.source_exception_id}`);
      if (task?.receive_job_id) refs.add(`receive:${task.receive_job_id}:${task.lasyncro_variant_id}`);
      if (member.cycle) refs.add(`batch:${member.cycle.pick_batch_id}`);
      if (member.shipping) refs.add(`order:${member.shipping.lasyncro_order_id}:${member.shipping.kind}`);
    }
  }
  return refs;
}

/** Null when the shop or user has no Problem Center access, or nothing is loaded yet. */
export function useProblemCaseSummary(): ProblemCases | null {
  const user = (useContext(AuthContext)?.user ?? null) as { id?: number; shop_id?: number } | null;
  const access = useQuery<{ can_access?: boolean }>({
    queryKey: ['problem-center-access', user?.shop_id, user?.id],
    queryFn: async () => (await axiosInstance.get('/api/v1/wms/problem-center/access')).data,
    enabled: !!user?.shop_id && !!user?.id,
    staleTime: 60_000,
    retry: false,
  });
  const enabled = access.data?.can_access === true;
  const cases = useProblemCenter(enabled, 60_000);
  const decisions = usePackDecisions('pending', enabled);
  const shipping = useShippingProblems(enabled);

  const decisionsSettled = decisions.data !== undefined || decisions.isError;
  const shippingSettled = shipping.problems !== undefined || shipping.isError;
  if (!enabled || !cases.data || !decisionsSettled || !shippingSettled) return null;

  const problems = shipping.problems ?? [];
  const queue = buildQueue(
    cases.data.tasks, cases.data.pack_cycles ?? [],
    // Only counted here: the page supplies the references it displays.
    (decisions.data?.requests ?? []).map((r) => ({
      id: r.id, exception_type: r.exception_type, raised_at: r.raised_at, sku: r.sku,
      order_ref: '', item_label: '', batch_ref: '',
    })),
    { canResolve: false, canDecideLoss: false, recoverySync: cases.data.recovery_sync ?? null },
    undefined, problems,
  );
  // Legacy custody rows stand in for tasks the read removed from the list.
  const custody = (cases.data.custody ?? []) as Array<{ kind?: string }>;
  const perKind = new Map<string, number>();
  for (const problem of problems) perKind.set(problem.kind, (perKind.get(problem.kind) ?? 0) + 1);

  return {
    references: caseReferences(queue, decisions.data?.requests ?? []),
    count: queue.filter((item) => item.bucket !== 'resolved').length
      + custody.filter((item) => item.kind === 'legacy').length,
    incomplete: decisions.isError || shipping.isError || cases.isError
      || [...perKind.values()].some((n) => n >= SHIPPING_KIND_LIMIT),
  };
}

/**
 * D4-C — Problem Center cases resolved in the last 7 days, from its own records.
 * A transfer whose count is not committed and an investigation are not resolved.
 */
export function useResolvedProblemCount(active: boolean): number {
  const user = (useContext(AuthContext)?.user ?? null) as { id?: number; shop_id?: number } | null;
  const access = useQuery<{ can_access?: boolean }>({
    queryKey: ['problem-center-access', user?.shop_id, user?.id],
    queryFn: async () => (await axiosInstance.get('/api/v1/wms/problem-center/access')).data,
    enabled: active && !!user?.shop_id && !!user?.id,
    staleTime: 60_000,
    retry: false,
  });
  const enabled = active && access.data?.can_access === true;
  const cases = useProblemCenter(enabled, undefined, { includeRecentResolved: true });
  if (!enabled || !cases.data) return 0;
  return buildQueue(cases.data.tasks, [], [], { canResolve: false })
    .filter((item) => item.bucket === 'resolved').length;
}
