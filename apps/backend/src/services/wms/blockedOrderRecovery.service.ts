import type { Knex } from 'knex';
import { projectOrderConstraints } from '../../projections/orderConstraintProjection.js';
import type { ConstraintEvaluationResult } from '../constraints/constraint.types.js';
import { evaluateCustomerConstraint } from '../constraints/evaluators/customerConstraintEvaluator.js';
import { readInventoryDemand } from '../constraints/evaluators/inventoryConstraintEvaluator.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import { readReleaseCapacity, sumReleaseCapacityByVariant } from '../inventory/releaseCapacity.service.js';
import { HAS_USABLE_WMS_LINE_SQL, orderPoolRankingSql, ordersForPool } from '../orders/orderPoolEligibility.js';

/**
 * WHO GETS THE STOCK (PLAN-ACCESS-01, owner 2026-12-27)
 * -----------------------------------------------------
 * Orders in the Order Pool keep their place: their demand comes off first. All
 * others share the rest in pool priority. An order enters only if all of it fits,
 * and only then does it use stock. The same rule serves two callers:
 *
 * - recoverBlockedOrders: stock came back, so blocked orders are checked together.
 * - missingStockForEntry: one order is new, needs more units, or lost another block.
 *
 * This decides eligibility, not reservation: it writes stock blocks and nothing
 * else. Release reserves, and checks stock again under row locks.
 *
 * Lock order: 1305, then orders by ID, then 1306 (entry to the pool). Whoever
 * holds 1306 must not then wait for 1305 or for another order, so order events,
 * which already hold their order, can take it.
 */
const MAX_CHANGED_ORDERS = 200;
/** A turn also ends after this, so a slow one keeps what it did. */
const TURN_MS = 20_000;
/** IDs per statement. PostgreSQL takes at most 65,535 parameters. */
const PAGE = 5_000;
const pages = <T>(all: T[]): T[][] =>
  Array.from({ length: Math.ceil(all.length / PAGE) }, (_, i) => all.slice(i * PAGE, (i + 1) * PAGE));

type Demand = Map<string, Map<string, number>>;
interface PoolOrder { id: string; aggregate_version: number | null; short: boolean; other: boolean; usable: boolean }

const activeBlock = (type: string) => `EXISTS (SELECT 1 FROM order_constraints oc
  WHERE oc.lasyncro_order_id = o.lasyncro_order_id AND oc.is_active AND oc.constraint_type ${type} 'inventory')`;

const poolColumns = (trx: Knex.Transaction) => ['o.lasyncro_order_id as id', 'o.aggregate_version',
  trx.raw(`${activeBlock('=')} AS short`), trx.raw(`${activeBlock('<>')} AS other`), trx.raw(`${HAS_USABLE_WMS_LINE_SQL} AS usable`)];

/** Every order waiting for release, in pool priority. */
async function readPool(trx: Knex.Transaction, shopId: number): Promise<PoolOrder[]> {
  const settings = await trx('shop_operational_settings').where({ shop_id: shopId }).first('fulfillment_sla_hours');
  return ordersForPool(trx, shopId).orderByRaw(orderPoolRankingSql(settings?.fulfillment_sla_hours)).select(poolColumns(trx));
}

const isReady = (order: PoolOrder) => !order.short && !order.other && order.usable;

/** The demand and free stock of many orders, read in pages: a queue can be longer than one statement can name. */
function stockFor(trx: Knex.Transaction, shopId: number) {
  const demand: Demand = new Map();
  const left = new Map<string, number>(); // negative until the variant's stock is read
  const stockRead = new Set<string>();
  const take = (lines?: ReadonlyMap<string, number>) =>
    lines?.forEach((quantity, variantId) => left.set(variantId, (left.get(variantId) ?? 0) - quantity));
  return {
    demand,
    take,
    async readDemand(orderIds: string[]) {
      for (const ids of pages(orderIds.filter((id) => !demand.has(id)))) {
        for (const row of await readInventoryDemand(trx, ids)) {
          const lines = demand.get(row.lasyncro_order_id) ?? new Map<string, number>();
          lines.set(row.lasyncro_variant_id, Number(row.remaining_quantity));
          demand.set(row.lasyncro_order_id, lines);
        }
      }
    },
    /** Stock not yet promised. Read after the pool: a release in between can only make it too low, never too high. */
    async readStock(variantIds: Iterable<string>) {
      for (const ids of pages([...new Set(variantIds)].filter((id) => id && !stockRead.has(id)))) {
        const free = sumReleaseCapacityByVariant(await readReleaseCapacity(trx, { shopId, variantIds: ids, lock: 'none' }));
        ids.forEach((id) => { stockRead.add(id); left.set(id, (left.get(id) ?? 0) + (free.get(id) ?? 0)); });
      }
    },
    variantsOf: (orderIds: string[]) => orderIds.flatMap((id) => [...(demand.get(id)?.keys() ?? [])]),
    shortOf: (lines: ReadonlyMap<string, number>) => new Set([...lines]
      .filter(([variantId, quantity]) => quantity > 0 && (left.get(variantId) ?? 0) < quantity).map(([variantId]) => variantId)),
  };
}

async function readOrderDemand(trx: Knex.Transaction, shopId: number, orderId: string): Promise<Map<string, number>> {
  const stock = stockFor(trx, shopId);
  await stock.readDemand([orderId]);
  return stock.demand.get(orderId) ?? new Map();
}

/** Serializes entry to the pool, so two orders cannot both enter on the same units. Held until commit. */
export async function lockPoolEntry(trx: Knex.Transaction, shopId: number, wait = true): Promise<void> {
  if (wait) {
    await trx.raw('SELECT pg_advisory_xact_lock(1306, ?)', [shopId]);
    return;
  }
  const { rows } = await trx.raw('SELECT pg_try_advisory_xact_lock(1306, ?) AS locked', [shopId]);
  if (!rows[0].locked) throw new Error('POOL_ENTRY_BUSY');
}

// ── One order enters ─────────────────────────────────────────────────────────

/** The demand an order already has a place for: it is in the pool, or in a batch. Read before changing the order. */
export async function readPoolPlace(trx: Knex.Transaction, shopId: number, orderId: string): Promise<ReadonlyMap<string, number>> {
  const batched = await trx('pick_batch_orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).first('lasyncro_order_id');
  const [order] = batched ? [] : await ordersForPool(trx, shopId).where('o.lasyncro_order_id', orderId).select(poolColumns(trx)) as PoolOrder[];
  if (!batched && !(order && isReady(order))) return new Map();
  return readOrderDemand(trx, shopId, orderId);
}

/**
 * The products an order lacks stock for if it entered the pool now. Units it
 * already has a place for stay its own; only the rest competes. Empty when it may enter.
 */
export async function missingStockForEntry(
  trx: Knex.Transaction, shopId: number, orderId: string, place: ReadonlyMap<string, number>
): Promise<Set<string>> {
  const now = await readOrderDemand(trx, shopId, orderId);
  const more = new Map([...now].map(([variantId, quantity]): [string, number] => [variantId, quantity - (place.get(variantId) ?? 0)])
    .filter(([, quantity]) => quantity > 0));
  if (more.size === 0) return new Set();

  await lockPoolEntry(trx, shopId);
  const pool = await readPool(trx, shopId);
  if (!pool.some((order) => order.id === orderId && order.usable)) return new Set(); // not entering the pool
  const competing = pool.filter((order) => order.id !== orderId && !order.other && (order.short || order.usable)).map((order) => order.id);
  const { demand, take, shortOf, ...stock } = stockFor(trx, shopId);
  await stock.readDemand(competing);
  await stock.readStock([...stock.variantsOf(competing), ...now.keys()]);

  pool.filter((order) => order.id !== orderId && isReady(order)).forEach((order) => take(demand.get(order.id)));
  take(new Map([...now].map(([variantId, quantity]) => [variantId, Math.min(quantity, place.get(variantId) ?? 0)])));
  for (const order of pool) {
    if (order.id === orderId) break;
    const lines = order.short && !order.other ? demand.get(order.id) : undefined;
    if (lines && shortOf(lines).size === 0) take(lines); // stock came back and recovery has yet to return it
  }
  return shortOf(more);
}

/**
 * For changes made outside an order event: an order needs more units, or another
 * block was lifted. It waits for stock unless it may enter. Schedule the shop job too.
 */
export async function enterPoolOrWait(
  trx: Knex.Transaction, shopId: number, orderId: string, place: ReadonlyMap<string, number> = new Map()
): Promise<void> {
  const [order] = await ordersForPool(trx, shopId).where('o.lasyncro_order_id', orderId).select(poolColumns(trx)) as PoolOrder[];
  if (!order || !isReady(order)) return;
  const missing = await missingStockForEntry(trx, shopId, orderId, place);
  if (missing.size === 0) return;
  if (!order.aggregate_version) throw new Error('POOL_ENTRY_ORDER_VERSION_MISSING');
  await writeStockBlocks(trx, shopId, order, [...missing].map((targetId) => stockBlock(targetId, true)));
}

const stockBlock = (targetId: string, isActive: boolean): ConstraintEvaluationResult =>
  ({ type: 'inventory', isActive, targetId, meta: { blockType: isActive ? 'oversell' : null } });

async function writeStockBlocks(trx: Knex.Transaction, shopId: number, order: PoolOrder, changes: ConstraintEvaluationResult[]) {
  // The projection-writer guard: this is the canonical projector, outside the event engine.
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await projectOrderConstraints(trx, order.id, shopId, order.aggregate_version!, new Date(), changes);
}

// ── Stock comes back ─────────────────────────────────────────────────────────

/** Returns false when more orders remain for a next run. */
export async function recoverBlockedOrders(
  trx: Knex.Transaction,
  shopId: number,
  options: { wait?: boolean; maxChangedOrders?: number; turnMs?: number } = {}
): Promise<boolean> {
  // The lock every release takes first: neither can run inside the other.
  await lockLocationHierarchy(trx, shopId);

  // Same order as release and cancellation. A caller that already holds stock
  // rows must not wait here: a cancellation holds its order and wants that stock.
  const { rows: [locked] } = await trx.raw(`SELECT count(*)::int AS orders FROM (
    SELECT 1 FROM orders o WHERE o.shop_id = ? AND ${activeBlock('=')}
    ORDER BY o.lasyncro_order_id FOR UPDATE OF o ${options.wait === false ? 'NOWAIT' : ''}) blocked`, [shopId]);
  if (locked.orders === 0) return true;
  await lockPoolEntry(trx, shopId, options.wait !== false);
  return shareStockAmongBlockedOrders(trx, shopId, options.maxChangedOrders, options.turnMs);
}

/**
 * The decision itself, under the locks of recoverBlockedOrders.
 * An order with another blocking reason stays blocked and holds no stock; its stock
 * block goes only when the stock left after every waiting order covers it.
 *
 * Stops after `maxChangedOrders` or `turnMs`, but never before its first change. The next run starts again from the top: orders
 * returned by this one are in the pool then, so priority and totals still hold.
 */
async function shareStockAmongBlockedOrders(
  trx: Knex.Transaction, shopId: number, maxChangedOrders = MAX_CHANGED_ORDERS, turnMs = TURN_MS
): Promise<boolean> {
  const stopAt = Date.now() + turnMs;
  const pool = await readPool(trx, shopId);
  const waiting = pool.filter((order) => order.short && !order.other);
  const held = pool.filter((order) => order.short && order.other);
  if (waiting.length + held.length === 0) return true;
  const { demand, take, shortOf, ...stock } = stockFor(trx, shopId);
  const ready = pool.filter(isReady).map((order) => order.id);
  await stock.readDemand(ready);
  ready.forEach((id) => take(demand.get(id)));

  const blocked = new Map<string, Set<string>>();
  const readPage = async (orderIds: string[]) => {
    await stock.readDemand(orderIds);
    await stock.readStock(stock.variantsOf(orderIds));
    for (const row of await trx('order_constraints').whereIn('lasyncro_order_id', orderIds)
      .where({ constraint_type: 'inventory', is_active: true }).select('lasyncro_order_id', 'target_id')) {
      blocked.set(row.lasyncro_order_id, (blocked.get(row.lasyncro_order_id) ?? new Set()).add(row.target_id));
    }
  };

  let changed = 0;
  const write = async (order: PoolOrder, changes: ConstraintEvaluationResult[]) => {
    if (changes.length === 0) return;
    await writeStockBlocks(trx, shopId, order, changes);
    changed += 1;
  };
  const stockChanges = (orderId: string, short: Set<string>): ConstraintEvaluationResult[] => {
    const before = blocked.get(orderId)!;
    return [
      ...[...before].filter((variantId) => !short.has(variantId)).map((variantId) => stockBlock(variantId, false)),
      ...[...short].filter((variantId) => variantId && !before.has(variantId)).map((variantId) => stockBlock(variantId, true)),
    ];
  };

  let returned = 0;
  let complete = true;
  const queue = [...waiting, ...held];
  for (const [index, order] of queue.entries()) { // grows: see the address check
    if (changed >= maxChangedOrders || (changed > 0 && Date.now() >= stopAt)) { complete = false; break; }
    if (index % PAGE === 0) await readPage(queue.slice(index, index + PAGE).map((each) => each.id));
    const lines = demand.get(order.id);
    if (!lines) continue; // demand unknown: never a reason to unblock
    if (!order.aggregate_version) {
      console.error('[BLOCKED_ORDER_RECOVERY_NO_VERSION]', { shopId, orderId: order.id });
      continue; // cannot be written, so it must not use stock either
    }
    const short = shortOf(lines);
    if (index < waiting.length && short.size === 0) {
      // An incomplete address that was never recorded must not slip into the pool.
      const address = await evaluateCustomerConstraint(trx, order.id, shopId);
      if (address.isActive) {
        await write(order, [address]);
        queue.push(order); // held from now on, so its stock block is checked with the others
        continue;
      }
      take(lines);
      returned += 1;
    }
    await write(order, stockChanges(order.id, short));
  }
  console.info('[BLOCKED_ORDER_RECOVERY]', { shopId, waiting: waiting.length, held: held.length, returned, complete });
  return complete;
}
