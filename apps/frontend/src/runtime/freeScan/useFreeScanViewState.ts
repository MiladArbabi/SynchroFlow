// L1.3 2C FS-D48 — exposes one piece of an origin screen's component-local view
// state to Free Scan handoff capture, and re-applies it exactly once when the
// owner returns to the same pathname through the handoff's back path. The
// screen's own useState stays the single authority. Outside the Free Scan
// owner (isolated renders, no authenticated shell) the hook is inert.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useFreeScanExecution } from './freeScanExecutionContext';
import { originOwner, registerFreeScanViewState, subscribeFreeScanOrigin, takePendingFreeScanView } from './freeScanOrigin';

let version = 0;
subscribeFreeScanOrigin(() => { version += 1; });
const getVersion = () => version;

export function useFreeScanViewState<T>(key: string, value: T, apply: (value: T) => void): void {
  const owner = useFreeScanExecution();
  const pathname = owner?.pathname ?? null;
  const shopId = owner?.identity.shopId;
  const userId = owner?.identity.userId;
  const valueRef = useRef(value);
  valueRef.current = value;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const scoped = `${pathname}#${key}`;
  useEffect(() => (pathname === null ? undefined : registerFreeScanViewState(scoped, () => valueRef.current)), [scoped, pathname]);
  const tick = useSyncExternalStore(subscribeFreeScanOrigin, getVersion, getVersion);
  useEffect(() => {
    if (pathname === null) return;
    const pending = takePendingFreeScanView(scoped, pathname, originOwner(shopId, userId));
    if (pending) applyRef.current(pending.value as T);
  }, [tick, scoped, pathname, shopId, userId]);
}
