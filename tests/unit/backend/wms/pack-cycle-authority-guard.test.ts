import { readFileSync } from 'fs';
import { join } from 'path';
import knexFactory from 'knex';

import {
  evaluateProblemResolutionEligibility,
  findActivePackCycleOwner,
} from '../../../../apps/backend/src/services/wms/problemCenterResolutionPolicy';

/**
 * SF-PACK-CYCLE-AUTHORITY-GUARD-001 — generic Problem Center resolution never
 * mutates a task owned by an active Pack exception cycle.
 *
 * No database: a fake transaction built on the real knex pg query builder
 * records the exact SQL the guard emits and answers per table. PostgreSQL lock
 * behaviour itself is asserted at the contract level (statement order + FOR
 * SHARE against the writers' FOR UPDATE).
 */
const pg = knexFactory({ client: 'pg' });
type Sql = { sql: string; bindings: readonly unknown[]; method: string };

function fakeTrx(answer: (q: Sql, table: string) => unknown) {
  const log: (Sql & { table: string })[] = [];
  const trx: any = (table: string) => {
    const b: any = pg(table);
    b.then = (res: any, rej: any) => {
      const s = b.toSQL();
      const q = { sql: s.sql, bindings: s.bindings, method: s.method, table };
      log.push(q);
      return Promise.resolve().then(() => answer(q, table)).then(res, rej);
    };
    return b;
  };
  trx.raw = pg.raw.bind(pg);
  return { trx, log };
}

const SHOP = 7;
const PE = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const CYCLE = '33333333-3333-4333-8333-333333333333';
const task = (c: object = {}) => ({
  source: 'pick', exception_type: 'item_missing', source_exception_id: PE,
  source_pick_exception_id: PE, lasyncro_variant_id: 'v-1', ...c,
});

/** Tenant has PE → ORDER; `cycle` decides what the ownership query returns. */
const world = (cycle: unknown, extra: (q: Sql, t: string) => unknown = () => undefined) =>
  fakeTrx((q, t) => {
    if (t === 'pick_exceptions as pe' && q.method === 'select') return [{ lasyncro_order_id: ORDER }];
    if (t === 'order_warehouse_status') return [{ lasyncro_order_id: ORDER }];
    if (t === 'pack_decision_requests as d') return cycle;
    return extra(q, t);
  });

describe('active cycle-owned task', () => {
  it.each(['find_replacement', 'transfer_to_recount', 'write_off', 'discard', 're_stow', 'quarantine'] as const)(
    '%s is refused deterministically with pack_cycle_owned', async (action) => {
      const { trx, log } = world({ lasyncro_order_id: ORDER, exception_cycle_id: CYCLE });
      expect(await evaluateProblemResolutionEligibility(trx, SHOP, task(), action))
        .toEqual({ eligible: false, reason: 'pack_cycle_owned' });
      // Refused by the guard: no further evidence read follows the ownership query.
      expect(log.map((q) => q.table)).toEqual(['pick_exceptions as pe', 'order_warehouse_status', 'pack_decision_requests as d']);
    });

  it('also covers a Pack-stage defect task and a source-corrected pack task', async () => {
    for (const t of [task({ exception_type: 'packaging_defect' }), task({ source: 'pack' })]) {
      const { trx } = world({ lasyncro_order_id: ORDER, exception_cycle_id: CYCLE });
      expect(await findActivePackCycleOwner(trx, SHOP, t)).toEqual({ orderId: ORDER, cycleId: CYCLE });
    }
  });

  it('ownership is exact: tenant, pending, current epoch, source membership, not cancelled', async () => {
    const { trx, log } = world({ lasyncro_order_id: ORDER, exception_cycle_id: CYCLE });
    await findActivePackCycleOwner(trx, SHOP, task());
    const [orders, lock, owner] = log;
    expect(orders.sql).toContain('"pe"."shop_id" = ?');
    expect(orders.sql).toContain('"o"."shop_id" = ?');
    expect(orders.bindings.filter((b) => b === SHOP)).toHaveLength(2);
    expect(orders.bindings).toContain(PE);
    expect(owner.sql).toContain('"d"."shop_id" = ?');
    expect(owner.sql).toContain('"d"."status" = ?');
    expect(owner.bindings).toEqual(expect.arrayContaining([SHOP, 'pending', ORDER, [PE]]));
    expect(owner.sql).toContain('d.exception_cycle_id = w.pack_verification_epoch');
    expect(owner.sql).toContain("w.status::text <> 'cancelled'");
    // One array binding → one PostgreSQL array literal (never ARRAY['{…}']).
    expect(owner.sql).toContain('d.source_exception_ids && ?::uuid[]');
    expect(lock.sql).toMatch(/for share$/);
  });
});

describe('legitimate paths preserved', () => {
  it('unrelated shortage task (no active cycle): find_replacement stays eligible', async () => {
    const { trx } = world(undefined);
    expect(await evaluateProblemResolutionEligibility(trx, SHOP, task(), 'find_replacement'))
      .toEqual({ eligible: true, basis: 'no_stock_effect' });
  });

  it('shortage task never linked to any order in this tenant: no lock, no cycle read', async () => {
    const { trx, log } = fakeTrx(() => []);
    expect(await evaluateProblemResolutionEligibility(trx, SHOP, task(), 'find_replacement'))
      .toEqual({ eligible: true, basis: 'no_stock_effect' });
    expect(log.map((q) => q.table)).toEqual(['pick_exceptions as pe']);
  });

  it('cancelled order: the cycle is excluded by SQL and the recount handoff proceeds', async () => {
    const { trx, log } = world(undefined, (q, t) =>
      t === 'pick_exceptions as pe' && q.method === 'first' ? { location_code: 'A-1', lasyncro_order_id: ORDER } : undefined);
    expect(await evaluateProblemResolutionEligibility(trx, SHOP, task(), 'transfer_to_recount'))
      .toEqual({ eligible: true, basis: 'no_stock_effect' });
    expect(log[2].sql).toContain("w.status::text <> 'cancelled'");
    expect(log[3].sql).toContain('"ows"."status" = ?'); // findCancelledShortageRecountTarget ran
  });

  it('historical / completed cycle (resolved request or rotated epoch) does not restrict', async () => {
    // The SQL requires status = pending AND the CURRENT epoch; a completed or
    // superseded cycle returns no row.
    const { trx, log } = world(undefined);
    expect(await findActivePackCycleOwner(trx, SHOP, task())).toBeNull();
    expect(log[2].bindings).toContain('pending');
    expect(log[2].sql).toContain('d.exception_cycle_id = w.pack_verification_epoch');
  });

  it.each([
    ['stow incident', task({ source: 'stow' })],
    ['returns incident', task({ source: 'returns', exception_type: 'repackaging_required', source_pick_exception_id: null })],
    ['order_cancelled (order id source, no pick exception)', task({ exception_type: 'order_cancelled', source_pick_exception_id: null, source_exception_id: 'not-a-uuid' })],
    ['no source identity', task({ source_pick_exception_id: null, source_exception_id: null })],
  ])('%s: guard issues no query', async (_n, t) => {
    const { trx, log } = fakeTrx(() => { throw new Error('no query expected'); });
    expect(await findActivePackCycleOwner(trx, SHOP, t)).toBeNull();
    expect(log).toHaveLength(0);
  });
});

describe('cross-tenant isolation', () => {
  it('another tenant’s cycle on a same-id exception cannot be matched: every hop is bound to this shop', async () => {
    const { trx, log } = world({ lasyncro_order_id: ORDER, exception_cycle_id: CYCLE });
    await findActivePackCycleOwner(trx, 99, task());
    expect(log[0].bindings.filter((b) => b === 99)).toHaveLength(2);
    expect(log[0].bindings).not.toContain(SHOP);
    expect(log[2].bindings).toContain(99);
    expect(log[2].bindings).not.toContain(SHOP);
  });
});

describe('concurrent ownership changes (lock contract)', () => {
  const src = (p: string) => readFileSync(join(__dirname, '../../../../apps/backend/src', p), 'utf8');

  it('takes FOR SHARE on the order rows, in deterministic order, BEFORE reading ownership', async () => {
    const { trx, log } = world(undefined);
    await findActivePackCycleOwner(trx, SHOP, task());
    expect(log[1].table).toBe('order_warehouse_status');
    expect(log[1].sql).toMatch(/order by "lasyncro_order_id" asc for share$/);
    expect(log[1].sql).not.toMatch(/for update/);
    expect(log.findIndex((q) => q.table === 'pack_decision_requests as d')).toBeGreaterThan(1);
  });

  it('every cycle writer serializes on the same row with FOR UPDATE', () => {
    // Creation / linking of an existing Pick source into a cycle.
    expect(src('services/wms/packExceptionCycle.service.ts'))
      .toMatch(/trx\('order_warehouse_status'\)\.where\(\{ lasyncro_order_id: orderId \}\)\.forUpdate\(\)/);
    // Atomic resolution and its epoch rotation run under the order lock.
    expect(src('services/wms/packOrderResolution.service.ts'))
      .toMatch(/lockForUpdate\(trx, trx\('order_warehouse_status'\)/);
    expect(src('services/wms/packAtomicResolution.service.ts')).toMatch(/\.forUpdate\(\)\s*\.noWait\(\)/);
  });

  it('generic resolve decides eligibility under the task lock and before any task write', () => {
    const c = src('api/wms/wms.controller.ts');
    const start = c.indexOf('const task = await trx(\'problem_center_tasks\')\n        .where({ problem_task_id: taskId, shop_id: shopId })');
    const lock = c.indexOf('.forUpdate()', start);
    const evalAt = c.indexOf('evaluateProblemResolutionEligibility(trx, shopId, task, action)', start);
    const write = c.indexOf("await trx('problem_center_tasks')\n        .where({ problem_task_id: taskId })\n        .update(", start);
    expect(start).toBeGreaterThan(0);
    expect(lock).toBeGreaterThan(start);
    expect(evalAt).toBeGreaterThan(lock);
    expect(write).toBeGreaterThan(evalAt);
    expect(c).toMatch(/code: 'RESOLUTION_NOT_ELIGIBLE',\s*reason: ineligibleReason/);
  });
});

describe('certified Pack atomic path unaffected', () => {
  it('the guard is used only by the generic resolve policy, never by Pack services', () => {
    const dir = join(__dirname, '../../../../apps/backend/src/services/wms');
    for (const f of ['packAtomicResolution.service.ts', 'packOrderResolution.service.ts', 'packOrderResolutionCommand.service.ts',
      'packReplacement.service.ts', 'packExceptionCycle.service.ts']) {
      const s = readFileSync(join(dir, f), 'utf8');
      expect(s).not.toContain('findActivePackCycleOwner');
      expect(s).not.toContain('problemCenterResolutionPolicy');
    }
  });
});
