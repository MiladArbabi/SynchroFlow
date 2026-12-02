import type { Knex } from 'knex';
import { lockForUpdate } from './packResolutionReadMode.service.js';

export class PackRetryableConflict extends Error {
  readonly code = 'PACK_RETRYABLE_CONFLICT';
  constructor() { super('Pack work changed. Please try again.'); }
}

// Transaction-local bookkeeping prevents a nested service from adding an order
// lock after the outer caller has locked a batch. No cross-transaction cache.
const scopes = new WeakMap<Knex.Transaction, { shopId: number; orders: Set<string>; batchPhase: boolean }>();

export async function anchorPackOrders(trx: Knex.Transaction, shopId: number, orderIds: string[]): Promise<boolean> {
  let scope = scopes.get(trx);
  if (!scope) {
    scope = { shopId, orders: new Set(), batchPhase: false };
    scopes.set(trx, scope);
  }
  if (scope.shopId !== shopId) throw new PackRetryableConflict();
  const pending = [...new Set(orderIds)].filter((id) => !scope.orders.has(id)).sort();
  if (!pending.length) return true;
  if (scope.batchPhase) throw new PackRetryableConflict();
  // Explicit tenant predicate AND caller's FORCE RLS. Foreign orders are never
  // locked; absence fails closed at the caller's existing resource boundary.
  const rows = await lockForUpdate(trx, trx('orders').where({ shop_id: shopId })
    .whereIn('lasyncro_order_id', pending).orderBy('lasyncro_order_id', 'asc'))
    .select('lasyncro_order_id');
  for (const row of rows) scope.orders.add(row.lasyncro_order_id);
  return rows.length === pending.length;
}

export function enterPackBatchPhase(trx: Knex.Transaction): void {
  const scope = scopes.get(trx);
  if (!scope) throw new PackRetryableConflict();
  scope.batchPhase = true;
}

export function assertPackOrdersAnchored(trx: Knex.Transaction, shopId: number, ids: string[]): void {
  const scope = scopes.get(trx);
  if (!scope || scope.shopId !== shopId || ids.some((id) => !scope.orders.has(id))) throw new PackRetryableConflict();
}

export function isPackRetryableConflict(error: unknown): boolean {
  if (error instanceof PackRetryableConflict) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return code === '40P01' || code === '40001' || code === '55P03';
}
