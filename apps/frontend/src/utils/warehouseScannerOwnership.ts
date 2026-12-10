import { useSyncExternalStore } from 'react';

let busy = false;
const listeners = new Set<() => void>();

export function setWarehouseScannerBusy(value: boolean) {
  if (busy === value) return;
  busy = value;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWarehouseScannerBusy() {
  return useSyncExternalStore(subscribe, () => busy, () => false);
}
