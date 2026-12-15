// L1.3 FS-D48 — originating-screen restoration for explicit Free Scan
// handoffs (Count, Find Replacement, Return decision). In-memory per tab and
// owner-scoped: a different shop, user or session generation never consumes
// another owner's origin.
import { getSessionGeneration } from 'utils/authStore';

export interface FreeScanOrigin {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  scrollTop: number;
  owner: string;
  /** 2C FS-D48: component-local view state registered by the origin screen. */
  views: Record<string, unknown>;
}

// 2C FS-D48 — registry of component-local view state (filters, sort, search,
// paging, read-only selections). Screens keep their own useState authority;
// they only expose a getter (snapshotted at handoff) and an applier (called
// once on restoration). Consequential bulk selections are never registered.
const viewRegistry = new Map<string, () => unknown>();
let pendingViews: { pathname: string; owner: string; views: Record<string, unknown> } | null = null;

export function registerFreeScanViewState(key: string, get: () => unknown): () => void {
  viewRegistry.set(key, get);
  return () => { if (viewRegistry.get(key) === get) viewRegistry.delete(key); };
}

/** Consumes the pending value for key when pathname and owner match the restored origin. */
export function takePendingFreeScanView(key: string, pathname: string, owner: string): { value: unknown } | null {
  if (!pendingViews || pendingViews.pathname !== pathname || pendingViews.owner !== owner) return null;
  if (!(key in pendingViews.views)) return null;
  const value = pendingViews.views[key];
  delete pendingViews.views[key];
  return { value };
}

/** Test/lifecycle seam: drops any unconsumed view restoration. */
export function clearPendingFreeScanViews(): void { pendingViews = null; }

export const APP_SCROLL_ROOT_ATTR = 'data-app-scroll-root';

let stash: { target: string; origin: FreeScanOrigin } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export function originOwner(shopId: unknown, userId: unknown): string {
  return `${shopId}:${userId}:${getSessionGeneration()}`;
}

function scrollRoot(): HTMLElement | null {
  return document.querySelector(`[${APP_SCROLL_ROOT_ATTR}]`);
}

export function captureFreeScanOrigin(
  location: { pathname: string; search: string; hash: string; state: unknown },
  owner: string,
): FreeScanOrigin {
  const { pathname, search, hash, state } = location;
  const views: Record<string, unknown> = {};
  viewRegistry.forEach((get, key) => { views[key] = get(); });
  return { pathname, search, hash, state: state ?? null, scrollTop: scrollRoot()?.scrollTop ?? 0, owner, views };
}

export function stashFreeScanOrigin(target: string, origin: FreeScanOrigin): void {
  stash = { target, origin };
  emit();
}

export function peekFreeScanOrigin(target: string, owner: string): FreeScanOrigin | null {
  return stash && stash.target === target && stash.origin.owner === owner ? stash.origin : null;
}

/** Removes and returns the origin for target when owned by owner; drops a foreign one. */
export function takeFreeScanOrigin(target: string, owner: string): FreeScanOrigin | null {
  if (!stash || stash.target !== target) return null;
  const { origin } = stash;
  stash = null;
  emit();
  return origin.owner === owner ? origin : null;
}

export function subscribeFreeScanOrigin(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

type Navigate = (to: { pathname: string; search: string; hash: string }, options: { replace: boolean; state: unknown }) => void;

export function restoreFreeScanOrigin(navigate: Navigate, origin: FreeScanOrigin): void {
  pendingViews = { pathname: origin.pathname, owner: origin.owner, views: { ...origin.views } };
  navigate({ pathname: origin.pathname, search: origin.search, hash: origin.hash }, { replace: true, state: origin.state });
  emit();
  const top = origin.scrollTop;
  if (top > 0) {
    // Content may still be loading after the route swap: retry for a bounded
    // number of frames until the root is tall enough to hold the offset.
    let frames = 0;
    const apply = () => {
      const root = scrollRoot();
      if (root) root.scrollTop = top;
      if ((!root || root.scrollTop < top) && ++frames < 30) requestAnimationFrame(apply);
    };
    requestAnimationFrame(apply);
  }
}
