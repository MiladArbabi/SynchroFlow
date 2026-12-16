// L1.3 FS-D48 — destination side of an explicit Free Scan handoff: exposes
// whether this owner has an origin for target, and restores it on demand.
// Without a Free Scan owner (e.g. outside the authenticated shell) there is
// never an origin.
import { useCallback, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFreeScanExecution } from './freeScanExecutionContext';
import { originOwner, peekFreeScanOrigin, restoreFreeScanOrigin, subscribeFreeScanOrigin, takeFreeScanOrigin } from './freeScanOrigin';

export function useFreeScanOriginReturn(target: string | null) {
  const navigate = useNavigate();
  const identity = useFreeScanExecution()?.identity ?? null;
  const shopId = identity?.shopId;
  const userId = identity?.userId;
  const origin = useSyncExternalStore(subscribeFreeScanOrigin,
    () => (target && identity ? peekFreeScanOrigin(target, originOwner(shopId, userId)) : null), () => null);
  const back = useCallback((): boolean => {
    if (!target || !identity) return false;
    // Owner is re-derived at the moment of use: a screen rendered before a
    // session-generation change can never restore a foreign origin (FS-D46).
    const taken = takeFreeScanOrigin(target, originOwner(shopId, userId));
    if (!taken) return false;
    restoreFreeScanOrigin(navigate, taken);
    return true;
  }, [target, identity, shopId, userId, navigate]);
  return { available: origin !== null, back };
}
