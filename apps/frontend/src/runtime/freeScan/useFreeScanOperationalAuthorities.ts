// L1.3 FS-D35/D37/D38/D45/D46 — the Free Scan operational authorities,
// moved verbatim from WmsOperationsPage. They are built once per shell
// owner and consumed by both global and Warehouse-local Free Scan (FS-D36).
//
// Fence (replaces the page-mount fence `problemHostMounted`):
//   - hostAlive: the persistent provider is mounted (logout and a tenant
//     switch unmount it: AuthenticatedAppShell keys the subtree by shop);
//   - the captured scope token is current. It is regenerated on a shop or
//     user change AND on every change of the warehouse.operations decision,
//     so revocation followed by restoration never revives an adapter;
//   - the captured auth session generation is current;
//   - warehouse.operations is allowed now (page unmount used to provide this).
// Pending records are scoped by {shopId, userId} only: a stale fence throws
// but never clears them, so recovery survives close, unmount and re-login.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAuth } from 'contexts/AuthContext';
import { getSessionGeneration } from 'utils/authStore';
import { createPhysicalPresenceAdapter, getProblemBinRegistrationOutcome, getProblemBinOperationOutcome, resolveProblemBinOutcome } from '../../pages/wms/problemBinApi';
import { previewFreeStow, placeFreeStow, getFreeStowOutcome, resolveFreeStowOutcome } from '../../pages/wms/freeStowApi';
import { readPendingFreeStow, submitFreeStowOperation, recoverFreeStowOperation, resolvePendingFreeStowOperation, type FreeStowRecovery } from '../../../../../modules/wms/src/ui/freeStowPendingRecovery';
import { readPendingProblemBin, recoverProblemBinOperation, resolvePendingProblemBinOperation, type ProblemBinRecovery } from '../../../../../modules/wms/src/ui/problemBinPendingRecovery';
import type { PhysicalPresenceAdapter } from '../../../../../modules/wms/src/ui/components/ProblemBinPresenceFlow';

export interface FreeScanOperationalAuthorities {
  /** `${shop}:${user}:${generation}` of the adapters below. */
  ownerKey: string;
  freeStowRecovery: FreeStowRecovery;
  freeStowRecoveryReady: boolean;
  freeStowReadinessStatus: 'loading' | 'ready' | 'unavailable' | 'error';
  problemBinRecovery: ProblemBinRecovery;
  physicalPresence: PhysicalPresenceAdapter | undefined;
  /** A fence bound to the current owner, for the shared transports (FS-D45). */
  fence: () => <T>(run: () => Promise<T>) => Promise<T>;
}

export function useFreeScanOperationalAuthorities({ operationsAllowed, onFreeStowCommitted }: {
  operationsAllowed: boolean;
  onFreeStowCommitted: () => void;
}): FreeScanOperationalAuthorities {
  const { user } = useAuth();
  const userRole = (user as { role?: string } | null)?.role ?? 'operator';
  const currentUserId = user?.id ?? null;
  const problemScopeKey = `${user?.shop_id}:${currentUserId}`;
  const accessKey = `${problemScopeKey}:${operationsAllowed}`;
  const problemScopeRef = useRef({ key: accessKey, token: {} });
  if (problemScopeRef.current.key !== accessKey) problemScopeRef.current = { key: accessKey, token: {} };
  const hostAlive = useRef(true);
  useEffect(() => { hostAlive.current = true; return () => { hostAlive.current = false; }; }, []);
  const accessRef = useRef(operationsAllowed);
  accessRef.current = operationsAllowed;
  const problemAuthGeneration = getSessionGeneration();
  const committed = useRef(onFreeStowCommitted);
  committed.current = onFreeStowCommitted;

  const currentFor = (token: object) => () => hostAlive.current && problemScopeRef.current.token === token
    && getSessionGeneration() === problemAuthGeneration && accessRef.current;

  const physicalPresence = useMemo(() => {
    if (!user?.shop_id || !currentUserId) return undefined;
    return createPhysicalPresenceAdapter(problemScopeKey, problemAuthGeneration, currentFor(problemScopeRef.current.token));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessKey, user?.shop_id, currentUserId, problemAuthGeneration]);

  const problemBinRecovery = useMemo<ProblemBinRecovery>(() => {
    const scope = { shopId: Number(user?.shop_id), userId: Number(currentUserId) };
    const current = currentFor(problemScopeRef.current.token);
    const retired = async (): Promise<never> => { throw new Error('Use the physical presence registry.'); };
    return {
      scopeKey: `${problemScopeKey}:${problemAuthGeneration}`,
      writesEnabled: false,
      registration: { preview: retired, submit: retired },
      read: () => { if (!current()) throw new Error('Account changed. Reopen Problem Bin recovery.'); return readPendingProblemBin(scope); },
      submit: retired,
      probeConnection: async () => {
        if (!current() || !navigator.onLine)
          throw new Error('Connection unavailable.');

        // Read-only connectivity probe. This ID is never submitted.
        const id = crypto.randomUUID();
        const result = await getProblemBinRegistrationOutcome(id) as {
          status?: string; operation_identity?: string
        };

        if (!current() || !navigator.onLine
          || result?.status !== 'unresolved'
          || result.operation_identity !== id)
          throw new Error('Connection could not be verified.');
      },
      resolve: options => resolvePendingProblemBinOperation(
        scope, resolveProblemBinOutcome, current,
        { ...options, retainNoncommitment: false }
      ),
      check: () => recoverProblemBinOperation(scope, readPendingProblemBin(scope)?.version === 2 ? getProblemBinRegistrationOutcome : getProblemBinOperationOutcome, current),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessKey, user?.shop_id, currentUserId, problemAuthGeneration]);

  const freeStowAccess = useRef(false);
  freeStowAccess.current = operationsAllowed && ['owner', 'admin', 'operator'].includes(userRole);

  const freeStowRecovery = useMemo<FreeStowRecovery>(() => {
    const scope = { shopId: Number(user?.shop_id), userId: Number(currentUserId) };
    const current = currentFor(problemScopeRef.current.token);
    const allowed = operationsAllowed && ['owner', 'admin', 'operator'].includes(userRole);
    return {
      scopeKey: `${problemScopeKey}:${problemAuthGeneration}`, writesEnabled: allowed,
      read: () => { if (!current()) throw new Error('Account changed.'); return readPendingFreeStow(scope); },
      preview: async input => { if (!current() || !allowed) throw new Error('Free Stow unavailable.'); const result = await previewFreeStow(input); if (!current()) throw new Error('Account changed.'); return result; },
      probeConnection: async () => {
        if (!current()) throw new Error('Account changed.');
        const id = crypto.randomUUID();
        const result = await getFreeStowOutcome(id) as { status?: string; operation_identity?: string };
        if (!current()) throw new Error('Account changed.');
        if (result.status !== 'unresolved' || result.operation_identity !== id) throw new Error('Connection could not be verified.');
      },
      submit: async (body, replacement, observe) => {
        if (!current() || !freeStowAccess.current || !navigator.onLine) throw new Error('Free Stow unavailable.');
        const operation_id = crypto.randomUUID();
        const pending = 'mode' in body
          ? { version: 2 as const, ...scope, body: { ...body, operation_id } }
          : { version: 1 as const, ...scope, body: { ...body, operation_id } };
        const confirmed = await submitFreeStowOperation(pending, async request => {
          observe?.(pending);
          if (!current() || !freeStowAccess.current || !navigator.onLine) throw new Error('Free Stow unavailable.');
          return placeFreeStow(request);
        }, getFreeStowOutcome, current, replacement
          ? { pending: replacement, resolve: resolveFreeStowOutcome }
          : undefined);
        if (current()) committed.current();
        return confirmed;
      },
      check: async () => {
        // A recovered receipt is a confirmed movement (FS-D49).
        const confirmed = await recoverFreeStowOperation(scope, getFreeStowOutcome, current);
        if (current()) committed.current();
        return confirmed;
      },
      resolve: async options => {
        const outcome = await resolvePendingFreeStowOperation(
          scope, resolveFreeStowOutcome, current,
          { ...options, retainNoncommitment: true }
        );
        if (current() && outcome.status === 'recorded') committed.current();
        return outcome;
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessKey, problemAuthGeneration, operationsAllowed, userRole, user?.shop_id, currentUserId]);

  const fence = useCallback(() => {
    const current = currentFor(problemScopeRef.current.token);
    return async <T,>(run: () => Promise<T>): Promise<T> => {
      if (!current()) throw new Error('Account changed.');
      const result = await run();
      if (!current()) throw new Error('Account changed.');
      return result;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessKey, problemAuthGeneration]);

  return {
    ownerKey: `${problemScopeKey}:${problemAuthGeneration}`,
    freeStowRecovery,
    freeStowReadinessStatus: freeStowAccess.current ? 'ready' : 'unavailable',
    freeStowRecoveryReady: true,
    problemBinRecovery,
    physicalPresence,
    fence,
  };
}
