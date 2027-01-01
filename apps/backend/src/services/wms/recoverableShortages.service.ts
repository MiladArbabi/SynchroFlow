// MAP-05 P5-B S4 — units in Problem Center that match the shortage of blocked orders.
// Information only: never available, never reserved, never promised to an order.
import type { Knex } from 'knex';
import { getUnreleasedDemandByVariant } from '../inventory/effectiveOrderDemand.js';
import { readUncountedItems } from '../inventory/openingCountState.js';
import { readReleaseCapacity, sumReleaseCapacityByVariant } from '../inventory/releaseCapacity.service.js';
import { RESOLVABLE_PROBLEM_STATUSES, evaluateProblemResolutionEligibility, type ProblemTaskEvidence } from './problemCenterResolutionPolicy.js';
import { isReceiveHeldTaskRestowable } from './receiveHeldResolution.service.js';

export type RecoverableShortage = {
  variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  /** What all waiting orders still miss of this item. Null while the opening count has not reached it. */
  short: number | null;
  blocked_orders: number;
  /** Units in open cases for which the server would accept `re_stow` now. One figure per item, for all its orders together. */
  recoverable_units: number;
};

/** Each case is checked on its own evidence, so one answer checks a bounded number, oldest first. */
export const CASES_CHECKED = 100;

type OpenCase = ProblemTaskEvidence & {
  problem_task_id: string; quantity: number; lasyncro_unit_id: string | null; problem_bin_location: string | null;
};

/**
 * Runs in a READ ONLY transaction: the database refuses any write or row lock.
 * `complete` is false when more cases are open than were checked; the units are then a minimum.
 */
export async function readRecoverableShortages(trx: Knex.Transaction, shopId: number): Promise<{ items: RecoverableShortage[]; complete: boolean }> {
  await trx.raw('SET TRANSACTION READ ONLY');
  const blocked: Array<{ variant_id: string; orders: string }> = await trx('order_constraints as c')
    .join('orders as o', 'o.lasyncro_order_id', 'c.lasyncro_order_id')
    .where({ 'o.shop_id': shopId, 'c.constraint_type': 'inventory', 'c.is_active': true })
    .whereNotNull('c.target_id')
    .groupBy('c.target_id')
    .select(trx.raw('c.target_id::text AS variant_id'), trx.raw('COUNT(DISTINCT c.lasyncro_order_id) AS orders'));
  if (blocked.length === 0) return { items: [], complete: true };

  const found: OpenCase[] = await trx('problem_center_tasks')
    .where({ shop_id: shopId })
    .whereRaw('lasyncro_variant_id::text = ANY(?)', [blocked.map((row) => row.variant_id)])
    .whereIn('status', [...RESOLVABLE_PROBLEM_STATUSES])
    // Only narrows what is checked; the eligibility below decides.
    .whereRaw(`(source::text IN ('pick', 'returns') OR (source::text = 'receive' AND lasyncro_unit_id IS NOT NULL))`)
    .orderBy('created_at').orderBy('problem_task_id')
    .limit(CASES_CHECKED + 1)
    .select('problem_task_id', 'source', 'exception_type', 'source_exception_id', 'source_pick_exception_id',
      'lasyncro_variant_id', 'lasyncro_unit_id', 'problem_bin_location', 'quantity');

  const units = new Map<string, number>();
  for (const task of found.slice(0, CASES_CHECKED)) {
    // The same split as the resolve route: a held Receive unit has its own rules.
    const restowable = task.source === 'receive'
      ? await isReceiveHeldTaskRestowable(trx, shopId, { ...task, lasyncro_unit_id: task.lasyncro_unit_id! })
      : (await evaluateProblemResolutionEligibility(trx, shopId, task, 're_stow', false)).eligible;
    if (restowable) units.set(task.lasyncro_variant_id, (units.get(task.lasyncro_variant_id) ?? 0) + (task.source === 'receive' ? 1 : Number(task.quantity)));
  }
  const complete = found.length <= CASES_CHECKED;
  const variantIds = [...units.keys()];
  if (variantIds.length === 0) return { items: [], complete };

  const available = sumReleaseCapacityByVariant(await readReleaseCapacity(trx, { shopId, variantIds, lock: 'none' }));
  const needed = await getUnreleasedDemandByVariant(trx, shopId, variantIds);
  const uncounted = await readUncountedItems(trx, shopId, variantIds);
  const names = new Map((await trx('variants as v').leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .where('v.shop_id', shopId).whereIn('v.lasyncro_variant_id', variantIds)
    .select('v.lasyncro_variant_id as id', 'p.title as product_title', 'v.title as variant_title', 'v.sku')).map((row) => [row.id, row]));
  const orders = new Map(blocked.map((row) => [row.variant_id, Number(row.orders)]));

  const items = variantIds.map((id): RecoverableShortage => ({
    variant_id: id,
    product_title: names.get(id)?.product_title ?? null,
    variant_title: names.get(id)?.variant_title ?? null,
    sku: names.get(id)?.sku ?? null,
    short: uncounted.has(id) ? null : Math.max(0, (needed.get(id) ?? 0) - (available.get(id) ?? 0)),
    blocked_orders: orders.get(id) ?? 0,
    recoverable_units: units.get(id)!,
  }));
  // Stock already covers every waiting order: there is no shortage to match.
  return { items: items.filter((item) => item.short !== 0), complete };
}
