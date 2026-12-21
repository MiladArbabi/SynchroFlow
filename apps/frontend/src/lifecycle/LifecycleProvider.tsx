/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable react-hooks/exhaustive-deps */
// apps/frontend/src/lifecycle/LifecycleProvider.tsx
import React, { useEffect, useReducer } from 'react';
import { ShopLifecycleContext } from './ShopLifecycleContext';
import { lifecycleReducer } from './lifecycleReducer';
import { UILifecyclePhase } from './types';
import { useIntegration } from 'contexts/integration';
import { useAuth } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useLifecycleEffects } from './lifecycleEffects';
import Loader from 'ui-component/loaders/Loader';
import { deriveInitialLifecycleState } from './deriveInitialLifecycleState';

const LIFECYCLE_POLL_INTERVAL_MS = 3000;
const LIFECYCLE_REQUEST_TIMEOUT_MS = 10000;

type LifecycleProviderProps = {
  children: React.ReactNode;

  /**
   * TEST ONLY:
   * Allows deterministic lifecycle injection.
   * When provided, NO network request is made.
   */
  initialPhase?: UILifecyclePhase;
};

/**
 * LifecycleProvider
 * -----------------
 * Single authority for frontend lifecycle truth.
 *
 * Responsibilities:
 * - Fetch /api/v1/lifecycle
 * - Map backend → UI lifecycle phase
 * - Provide lifecycle context
 *
 * Non-responsibilities:
 * - Rendering decisions
 * - FT1 / FT2 UX
 * - Gating logic
 */
export function LifecycleProvider({
  children,
}: LifecycleProviderProps) {
  
  const { user, isLoading: authLoading } = useAuth();
  const shopId = user?.shop_id ?? null;

  const initialState = React.useMemo(
      () => deriveInitialLifecycleState(shopId),
    []
  );

  const [state, dispatch] = useReducer(lifecycleReducer, initialState);
  // Shop whose phase the backend has confirmed. Until it matches, lifecycle is unknown.
  const [resolvedShopId, setResolvedShopId] = React.useState<number | null>(null);

  const integration = useIntegration();
  const [ft2RestoreResolved, setFt2RestoreResolved] = React.useState(false);
  const hasFT2Seal =
    shopId != null &&
    localStorage.getItem(`shop:${shopId}:ft2-seen`) === 'true';

  /**
   * ❌ REMOVED: Integration-driven lifecycle mutation
   * -----------------------------------------------
   * Integration state must NOT control lifecycle phase.
   * Backend lifecycle projection is the ONLY authority.
   *
   * Retained for observability only.
   */
  useEffect(() => {
    if (!integration.bootResolved) return;

    if (integration.hasIntegration) {
      /* console.info('[INTEGRATION_SIGNAL_OBSERVED]', {
        hasIntegration: integration.hasIntegration,
      }); */
    }
  }, [integration.bootResolved, integration.hasIntegration]);

  /**
   * ❌ REMOVED: One-time lifecycle fetch
   * -----------------------------------
   * Lifecycle must be driven ONLY by polling.
   *
   * Having both:
   * - initial fetch
   * - polling
   *
   * creates:
   * - race conditions
   * - duplicate dispatch
   *
   * Polling is the single source of truth.
   */
  useEffect(() => {
    if (authLoading || !user) {
      console.info('[LIFECYCLE][BLOCKED_NO_AUTH]', {
        authLoading,
        hasUser: !!user,
      });
      return;
    }

    /* console.info('[LIFECYCLE][POLLING_WILL_HANDLE_FETCH]', {
      shopId: user?.shop_id,
    }); */

    /**
     * INTENTIONALLY NO-OP
     * -------------------
     * Boot resolution now occurs only after the first
     * successful lifecycle poll response.
     */

  }, [authLoading, user?.shop_id]);

  /**
   * ❌ NO FRONTEND LIFECYCLE EVENTS
   * ------------------------------
   * Lifecycle transitions must NEVER be triggered via window events.
   * Backend polling is the ONLY source of truth.
   */

  const isHydratedTerminal =
    state.phase === 'FT1_READY' || state.phase === 'FT2_READY';

  /**
   * 🔥 LIFECYCLE SYNC (SOURCE OF TRUTH)
   * -----------------------------------
   * One loop per shop: hydrate immediately, then poll while nonterminal.
   *
   * - The next poll is scheduled only after the previous request settles,
   *   so requests never overlap.
   * - A request is abandoned after LIFECYCLE_REQUEST_TIMEOUT_MS so a hung
   *   connection cannot stall the loop.
   * - FT2_READY is forward-only on the backend: polling stops.
   * - Hidden tabs are not polled; returning to the tab syncs immediately.
   * - Shop change, logout and unmount abort the request and discard replies.
   */
  useEffect(() => {
    if (!shopId || authLoading) return;

    let disposed = false;
    let terminal = false;
    let inFlight: AbortController | null = null;
    let nextPoll: ReturnType<typeof setTimeout> | undefined;

    async function syncLifecycle() {
      clearTimeout(nextPoll);
      if (disposed || terminal || inFlight) return;

      const controller = new AbortController();
      inFlight = controller;
      let deadline: ReturnType<typeof setTimeout> | undefined;

      try {
        const res = await Promise.race([
          axiosInstance.get('/api/v1/lifecycle', { signal: controller.signal }),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => {
              controller.abort();
              reject(new Error('LIFECYCLE_REQUEST_TIMEOUT'));
            }, LIFECYCLE_REQUEST_TIMEOUT_MS);
          }),
        ]);

        if (disposed) return;

        const backendPhase = res?.data?.phase;
        if (!backendPhase) throw new Error('LIFECYCLE_PHASE_MISSING');
        terminal = backendPhase === 'FT2_READY';
        dispatch({ type: 'BACKEND_PHASE_SYNC', phase: backendPhase });
        setResolvedShopId(shopId);
      } catch (err) {
        if (!disposed) console.error('[LIFECYCLE_SYNC_FAILED]', err);
      } finally {
        clearTimeout(deadline);
        inFlight = null;

        if (!disposed && !terminal && document.visibilityState !== 'hidden') {
          nextPoll = setTimeout(syncLifecycle, LIFECYCLE_POLL_INTERVAL_MS);
        }
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        clearTimeout(nextPoll);
        return;
      }
      void syncLifecycle();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    void syncLifecycle();

    return () => {
      disposed = true;
      clearTimeout(nextPoll);
      inFlight?.abort();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [shopId, authLoading]);

  /* ---------------- FT2 restore ---------------- */

  useEffect(() => {
    if (isHydratedTerminal) return;
    
    /**
     * ❌ REMOVED: Frontend-driven FT2 restore
     * --------------------------------------
     * FT2 must ONLY come from backend lifecycle.
     * LocalStorage cannot mutate lifecycle phase.
     *
     * Retained ONLY for audit visibility.
     */
    if (hasFT2Seal && integration.hasIntegration) {
      console.warn('[FT2_RESTORE_IGNORED_FRONTEND]', {
        reason: 'frontend cannot set lifecycle phase',
      });

      setFt2RestoreResolved(true);
      return;
    }

    if (hasFT2Seal && !integration.hasIntegration && shopId) {
      localStorage.removeItem(`shop:${shopId}:ft2-seen`);
    }

    if (!state.bootResolved) return;
    if (!state.integrationExists) return;
    if (!shopId) return;

    // FT2 is terminal — lifecycle will not progress further, stop polling
    if (isHydratedTerminal) return;

    let cancelled = false;

    async function restoreFT2() {
      try {
        console.log('[FT2_RESTORE_FROM_API]');

        // FT2 evaluation is advisory only
        // Lifecycle phase must be set by backend confirm
      } finally {
        if (!cancelled) {
          setFt2RestoreResolved(true);
        }
      }
    }

    restoreFT2();

    return () => {
      cancelled = true;
    };
  }, [
    integration.bootResolved,
    integration.hasIntegration,
    shopId,
    hasFT2Seal,
  ]);

  /* ---------------- Side effects ---------------- */

  useLifecycleEffects({
    state,
    dispatch,
    shopId,
  });

  /**
   * CRITICAL: HARD PRE-RENDER GUARD
   * --------------------------------
   * Publish no lifecycle context until the backend has confirmed a phase for
   * the current shop: unknown must never read as FT_MINUS_ONE. Later request
   * failures keep the last confirmed phase.
   */
  if (shopId == null || resolvedShopId !== shopId) {
    /* console.info('[LIFECYCLE_PROVIDER_BOOT_BLOCK]', {
      phase: state.phase,
      ts: performance.now(),
    }); */

    return <Loader />;
  }

  const isBooting = false;

  return (
    <ShopLifecycleContext.Provider 
      value={{
        ...state,
        // Not polled. Readiness is validated on demand at FT2 confirmation.
        readiness: null,
        isBooting,
      }}
    >
      {children}
    </ShopLifecycleContext.Provider>
  );
}