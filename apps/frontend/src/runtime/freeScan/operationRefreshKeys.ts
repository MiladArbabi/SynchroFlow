// FS-D49 / MI-D07 — the one authority for which existing queries a CONFIRMED
// operation invalidates. Shared by the Free Scan host and the Warehouse page.
// FS-D40/D49/OD-4 — exact existing query authorities per operation. The
// Warehouse set mirrors useWms().refetch; the rest are the non-Warehouse
// consumers of the same facts. Default refetchType 'active' refetches only
// mounted, enabled observers, so entitlement-disabled queries stay gated.
const WAREHOUSE_OPERATIONS_KEYS: readonly (readonly unknown[])[] = [
  ['wms', 'batches'], ['wms', 'stow-tasks'], ['wms', 'settings'],
  ['wms', 'receive-jobs', 'open'], ['wms', 'recount-tasks'],
];
// Where a unit is: the live map, bin detail and per-variant bin lookups.
const LOCATION_KEYS: readonly (readonly unknown[])[] = [
  ['floor-planning', 'grid', 'occupancy'], ['floor-planning', 'variant-bins'],
  ['floor-planning', 'bin-stats'], ['floor-planning', 'bin-log'], ['wms', 'live-activity'],
];
// Sellable stock and the exceptions it surfaces (Inventory, Overview).
const STOCK_KEYS: readonly (readonly unknown[])[] = [['products', 'catalog'], ['overview']];
export type FreeScanConfirmedOperation =
  | { kind: 'free_stow' } | { kind: 'problem_bin' } | { kind: 'count' }
  | { kind: 'count_commit' } | { kind: 'opening_cutover' }
  | { kind: 'return_line'; returnJobId: string } | { kind: 'return_complete'; returnJobId: string };
/** FS-D49: exact authorities affected by one CONFIRMED operation. */
export function freeScanAffectedKeys(op: FreeScanConfirmedOperation): readonly (readonly unknown[])[] {
  switch (op.kind) {
    case 'free_stow': return [...WAREHOUSE_OPERATIONS_KEYS, ...LOCATION_KEYS, ...STOCK_KEYS];
    case 'problem_bin': return [...WAREHOUSE_OPERATIONS_KEYS, ...LOCATION_KEYS, ['problem-center'], ...STOCK_KEYS];
    case 'return_line': return [['return-job', op.returnJobId]];
    case 'return_complete': return [['return-job', op.returnJobId], ['returns'], ...STOCK_KEYS, ...WAREHOUSE_OPERATIONS_KEYS];
    case 'count': return [['wms', 'recount-tasks']];
    // MI-D07: a committed count or opening cutover changes inventory truth and
    // readiness, so every map's stock, location and readiness authority refreshes.
    case 'count_commit':
    case 'opening_cutover':
      return [...WAREHOUSE_OPERATIONS_KEYS, ...LOCATION_KEYS, ...STOCK_KEYS, ['onboarding', 'readiness']];
  }
}
