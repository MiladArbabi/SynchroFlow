// apps/frontend/src/pages/problem-center/usePackCycleWorkspace.ts
//
// SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S4) — host-owned Pack cycle workspace.
//
// Every in-progress Pack recovery lives HERE, keyed by exception_cycle_id, not
// in the detail components: polling, selection changes and remounts never lose
// an operation id, a frozen request, scanner input or an uncertain outcome.
//
// Recovery drafts (sessionStorage) are scoped to tenant + actor + cycle (+ line)
// and are written BEFORE a consequential request is sent. They are cleared only
// on a definitive server answer, never on an ambiguous failure. Nothing is ever
// sent on mount: a restored draft only offers "Confirm again", which resends the
// identical request with the identical operation id.
import { useSyncExternalStore } from 'react';
import type { PackCycle } from '@lasyncro/problem-center';

export type Disposition = 'usable' | 'damaged';

export type PackPreview = {
  outcome: 'full' | 'partial';
  targets: { lineId: string; approvedTarget: number; remainingDeficit: number }[];
  dispositions: { registrationId: string; disposition: Disposition }[];
  acquisitions: { lineId: string; kind: string; quantity: number }[];
  managementRequired: boolean;
  missingLossEvidenceRequired: string[];
};

export type ResolveBody = {
  batch_id: string;
  cycle_id: string;
  operation_id: string;
  missing_evidence: { source_exception_id: string; recount_line_id: string }[];
  disposition_overrides?: { registration_id: string; disposition: Disposition }[];
};

export type FinderChoice = { source: string; kind: string; location: string; exact: boolean };

export type AcquirePayload = {
  batch_id: string; cycle_id: string; source_exception_id: string; operation_id: string; confirm: true;
  kind: string; location_code: string; quantity: number; lsus?: string[]; product_barcode?: string;
};

export type Finder = {
  lineId: string;
  choice: FinderChoice | null;
  operationId: string;
  locationScan: string;
  scanValue: string;
  scans: string[];
  quantity: number;
  /** The frozen payload of a pickup whose outcome is unknown. */
  pending: AcquirePayload | null;
};

export type CycleWork = {
  dispositions: Record<string, Disposition>;
  missingEvidence: Record<string, string>;
  operationId: string;
  preview: PackPreview | null;
  checked: ResolveBody | null;
  /** Confirm sent, outcome unknown: only the identical request may be resent. */
  pendingConfirm: ResolveBody | null;
  done: boolean;
  busy: boolean;
  error: string | null;
  finder: Finder | null;
  acquiring: boolean;
  acquireError: string | null;
  acquireNotice: string | null;
  /** Cycle snapshot kept after Confirm, so the success state survives the poll. */
  receipt: PackCycle | null;
};

export const uuid = () => (globalThis.crypto?.randomUUID?.() ??
  'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)));

export type Scope = { shopId: number | string | null | undefined; userId: number | string | null | undefined };

const scoped = (s: Scope) => `${s.shopId ?? 'shop?'}:${s.userId ?? 'user?'}`;
export const resolveDraftKey = (s: Scope, cycleId: string) => `lasyncro:pack-resolve:v2:${scoped(s)}:${cycleId}`;
export const acquireDraftKey = (s: Scope, cycleId: string, lineId: string) => `lasyncro:pack-acquire:v2:${scoped(s)}:${cycleId}:${lineId}`;

export const storage = {
  read<T>(key: string): T | null {
    try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
  },
  write(key: string, value: unknown) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* the mounted store keeps the draft */ }
  },
  remove(key: string) {
    try { sessionStorage.removeItem(key); } catch { /* the server answer is authoritative */ }
  },
};

function initial(scope: Scope, cycle: PackCycle): CycleWork {
  const pendingConfirm = storage.read<ResolveBody>(resolveDraftKey(scope, cycle.exception_cycle_id));
  let finder: Finder | null = null;
  for (const line of cycle.lines) {
    const p = storage.read<AcquirePayload>(acquireDraftKey(scope, cycle.exception_cycle_id, line.lasyncro_line_item_id));
    if (p && p.cycle_id === cycle.exception_cycle_id) {
      finder = { lineId: line.lasyncro_line_item_id, operationId: p.operation_id, pending: p,
        choice: { source: p.source_exception_id, kind: p.kind, location: p.location_code, exact: Array.isArray(p.lsus) },
        locationScan: p.location_code, scanValue: '', scans: p.lsus ?? (p.product_barcode ? [p.product_barcode] : []), quantity: p.quantity };
      break;
    }
  }
  return {
    dispositions: Object.fromEntries((pendingConfirm?.disposition_overrides ?? []).map((d) => [d.registration_id, d.disposition])),
    missingEvidence: Object.fromEntries((pendingConfirm?.missing_evidence ?? []).map((m) => [m.source_exception_id, m.recount_line_id])),
    operationId: pendingConfirm?.operation_id ?? uuid(),
    preview: null, checked: null, pendingConfirm: pendingConfirm && pendingConfirm.cycle_id === cycle.exception_cycle_id ? pendingConfirm : null,
    done: false, busy: false, error: null,
    finder, acquiring: false, acquireError: null, acquireNotice: null, receipt: null,
  };
}

/** One store per host page. Entries outlive selection and polling. */
export class PackCycleStore {
  private entries = new Map<string, CycleWork>();
  private listeners = new Set<() => void>();
  constructor(public scope: Scope) {}

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit() { this.listeners.forEach((l) => l()); }

  get(cycle: PackCycle): CycleWork {
    let w = this.entries.get(cycle.exception_cycle_id);
    if (!w) { w = initial(this.scope, cycle); this.entries.set(cycle.exception_cycle_id, w); }
    return w;
  }
  peek(cycleId: string) { return this.entries.get(cycleId) ?? null; }
  update(cycle: PackCycle, patch: Partial<CycleWork> | ((w: CycleWork) => Partial<CycleWork>)) {
    const cur = this.get(cycle);
    const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
    this.entries.set(cycle.exception_cycle_id, next);
    this.emit();
  }
  /** Any consequential request in flight (selection stays put). */
  busy() { for (const w of this.entries.values()) if (w.busy || w.acquiring) return true; return false; }
  receipts(): PackCycle[] {
    return [...this.entries.values()].filter((w) => w.done && w.receipt).map((w) => ({ ...w.receipt!, resolved_locally: true }));
  }
}

export function useCycleWork(store: PackCycleStore, cycle: PackCycle): CycleWork {
  return useSyncExternalStore(store.subscribe, () => store.get(cycle));
}

export function useStoreVersion(store: PackCycleStore) {
  return useSyncExternalStore(store.subscribe, () => `${store.busy()}:${store.receipts().map((r) => r.exception_cycle_id).join(',')}`);
}

// ── progressive disclosure: one stage, one primary action ─────────────────────

export type PackStage =
  | 'cancelled' | 'done' | 'confirm_uncertain' | 'review'
  | 'pickup' | 'condition' | 'replace' | 'ready';

export type LineNeed = { lineId: string; required: number; acquired: number; missing: number };

/**
 * Which lines still need stock. A defect line needs a replacement ONLY when its
 * set-aside unit was judged damaged; a usable original returns to the order, so
 * no replacement is asked for. Missing-item lines need the item (found or
 * replaced) but the operator may also resolve without it (management path).
 */
export function lineNeeds(cycle: PackCycle, w: Pick<CycleWork, 'dispositions'>): LineNeed[] {
  const regs = cycle.outbound_registrations ?? [];
  return cycle.lines.map((l) => {
    const required = l.replacement_required ?? 0;
    const acquired = l.replacement_acquired ?? 0;
    const lineRegs = regs.filter((r) => (r.lasyncro_line_item_id ?? l.lasyncro_line_item_id) === l.lasyncro_line_item_id);
    const isDefect = (l.defect_units ?? []).length > 0 || lineRegs.length > 0;
    const damaged = lineRegs.filter((r) => w.dispositions[r.registration_id] === 'damaged').length;
    const want = isDefect ? Math.min(required, damaged) : required;
    return { lineId: l.lasyncro_line_item_id, required: want, acquired, missing: Math.max(0, want - acquired) };
  });
}

export function packStage(cycle: PackCycle, w: CycleWork): PackStage {
  if (w.done) return 'done';
  if (cycle.cancelled) return 'cancelled';
  if (w.pendingConfirm) return 'confirm_uncertain';
  if (w.preview) return 'review';
  if (w.finder) return 'pickup';
  const regs = cycle.outbound_registrations ?? [];
  if (regs.some((r) => !w.dispositions[r.registration_id])) return 'condition';
  return lineNeeds(cycle, w).some((n) => n.missing > 0) ? 'replace' : 'ready';
}
