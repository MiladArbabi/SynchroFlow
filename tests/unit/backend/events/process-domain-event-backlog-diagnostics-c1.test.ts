/**
 * SF-CI-RECONCILIATION-BACKLOG-001 C1 — backlog violation diagnostics.
 *
 * DB-free: `db` is replaced by an in-memory, tenant-filtered fake (rows of other
 * tenants are invisible, as under the order_reconciliation_intents SELECT policy
 * with app.current_tenant set). The real processDomainEvent runs, including its
 * composite cursor, which the fake evaluates from the production callback.
 *
 * Contract:
 *  - identifier and failure condition unchanged; REBUILD_MODE still only warns
 *  - each remaining intent reports id, order, intent/order versions, created_at,
 *    existed_at_baseline, selected, version_mismatch
 *  - only the current tenant's intents; never systemQuery; no observed payload
 *  - diagnostic failure never masks or replaces the violation
 */
type Row = Record<string, any>;
const mockStore: Record<string, Row[]> = {};
// Fails exactly one query shape: (table, query state) → error to throw, or undefined.
let failWhen: (table: string, st: any) => Error | undefined = () => undefined;
let tenant = 0;
let mockProjectionInserts: Row[] = [];

function cursorPredicate(fn: Function): (r: Row) => boolean {
  const clauses: Array<{ or: boolean; test: (r: Row) => boolean }> = [];
  const cmp = (col: string, op: string, val: any) => (r: Row) => {
    const a = r[col] instanceof Date ? r[col].getTime() : r[col];
    const b = val instanceof Date ? val.getTime() : val;
    return op === '>' ? a > b : op === '=' ? a === b : op === '<' ? a < b : false;
  };
  const ctx: any = {
    whereRaw: () => { clauses.push({ or: false, test: () => true }); return ctx; },
    where: (c: string, op: string, v: any) => { clauses.push({ or: false, test: cmp(c, op, v) }); return ctx; },
    andWhere: (c: string, op: string, v: any) => { clauses.push({ or: false, test: cmp(c, op, v) }); return ctx; },
    orWhere: (sub: Function) => { clauses.push({ or: true, test: cursorPredicate(sub) }); return ctx; },
  };
  fn.call(ctx);
  return (r) => clauses.reduce<boolean | null>((acc, c) =>
    acc === null ? c.test(r) : c.or ? acc || c.test(r) : acc && c.test(r), null) ?? true;
}

function mockBuilder(table: string) {
  const st: any = { filters: [], order: [], limit: Infinity, first: false, op: 'select', count: false, raw: false };
  const b: any = {
    select(...cols: any[]) { st.raw = cols.some((c) => c && c.__raw); return b; },
    orderBy(col: string, dir = 'asc') { st.order.push([col, dir]); return b; },
    where(arg: any) {
      st.filters.push(typeof arg === 'function' ? cursorPredicate(arg)
        : (r: Row) => Object.entries(arg).every(([k, v]) => String(r[k]) === String(v)));
      return b;
    },
    whereIn(col: string, vals: any[]) { st.filters.push((r: Row) => vals.map(String).includes(String(r[col]))); return b; },
    forUpdate() { return b; }, skipLocked() { return b; }, onConflict() { return b; }, merge() { return b; },
    limit(n: number) { st.limit = n; return b; },
    first() { st.first = true; return b; },
    count() { st.count = true; return b; },
    delete() { st.op = 'delete'; return b; },
    insert(row: Row) { st.op = 'insert'; st.row = row; return b; },
    then(res: any, rej: any) { return run().then(res, rej); },
  };
  async function run() {
    const injected = failWhen(table, st);
    if (injected) throw injected;
    mockStore[table] ||= [];
    // Simulated RLS: only the current tenant's rows are visible.
    const visible = mockStore[table].filter((r) => r.shop_id === undefined || r.shop_id === tenant);
    let rows = visible.filter((r) => st.filters.every((f: any) => f(r)));
    if (st.op === 'insert') { mockStore[table].push({ shop_id: tenant, ...st.row }); return [st.row]; }
    if (st.op === 'delete') { mockStore[table] = mockStore[table].filter((r) => !rows.includes(r)); return rows.length; }
    if (st.count) return st.first ? { count: String(rows.length) } : [{ count: String(rows.length) }];
    for (const [col, dir] of [...st.order].reverse()) {
      rows = [...rows].sort((x, y) => {
        const a = x[col] instanceof Date ? x[col].getTime() : x[col];
        const c = y[col] instanceof Date ? y[col].getTime() : y[col];
        return (a < c ? -1 : a > c ? 1 : 0) * (dir === 'desc' ? -1 : 1);
      });
    }
    rows = rows.slice(0, st.limit).map((r) => (st.raw ? { ...r, created_at_text: r.created_at.toISOString() } : { ...r }));
    return st.first ? rows[0] : rows;
  }
  return b;
}

const mockSystemQuery = jest.fn();
jest.mock('@lasyncro/backend-core/db.js', () => {
  const db: any = (table: string) => mockBuilder(table);
  db.raw = (sql: string) => ({ __raw: sql });
  db.fn = { now: () => new Date(0) };
  db.transaction = (cb: any) => cb(db);
  return { __esModule: true, default: db, systemQuery: mockSystemQuery };
});
jest.mock('../../../../apps/backend/src/projection/projection.engine', () => ({
  projectDomainEvent: jest.fn(async () => {
    for (const row of mockProjectionInserts) mockStore.order_reconciliation_intents.push({ ...row });
  }),
}));
jest.mock('../../../../apps/backend/src/projections/orderInventoryConstraintProjection', () => ({
  projectOrderInventoryConstraints: jest.fn(),
}));
jest.mock('../../../../apps/backend/src/workers/reconciliation/reconciliation.handlers', () => ({
  reconcileOrderFulfillment: jest.fn(async () => {}),
}));
jest.mock('../../../../apps/backend/src/workers/projections/shopOperationalSnapshot.worker', () => ({
  computeShopOperationalSnapshot: jest.fn(),
}));
jest.mock('../../../../apps/backend/src/conflict-resolution/conflict.logger', () => ({
  logConflictResolved: jest.fn(),
}));

const { processDomainEvent } = require('../../../../apps/backend/src/events/processDomainEvent');

const SHOP = 7;
const OTHER = 8;
const t = (s: number) => new Date(Date.UTC(2026, 11, 8, 12, 0, s));
const intent = (id: string, order: string, version: number, at: Date, shop = SHOP) => ({
  reconciliation_intent_id: id, lasyncro_order_id: order, aggregate_version: version,
  created_at: at, shop_id: shop, observed: JSON.stringify({ observedAt: at, source: 'secret-payload' }),
});

function diagnostics(err: Error) {
  const line = err.message.split('\n')[1] ?? '';
  const json = line.replace('[RECONCILIATION_BACKLOG_DIAGNOSTICS] ', '');
  return JSON.parse(json);
}

let warn: jest.SpyInstance;
beforeEach(() => {
  tenant = SHOP;
  mockProjectionInserts = [];
  failWhen = () => undefined;
  mockStore.domain_events = [{ id: 1, shop_id: SHOP, event_time: t(0) }];
  mockStore.orders = [
    { lasyncro_order_id: 'order-a', shop_id: SHOP, aggregate_version: 1 },
    { lasyncro_order_id: 'order-b', shop_id: SHOP, aggregate_version: 3 },
    { lasyncro_order_id: 'order-x', shop_id: OTHER, aggregate_version: 1 },
  ];
  mockStore.order_reconciliation_intents = [intent('x-1', 'order-x', 1, t(50), OTHER)];
  mockStore.shop_snapshot_jobs = [];
  mockSystemQuery.mockClear();
  delete process.env.REBUILD_MODE;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('C1 — reconciliation backlog violation diagnostics', () => {
  it('passes and adds no diagnostics when the tenant has no remaining intent (other tenants ignored)', async () => {
    mockProjectionInserts = [intent('a-1', 'order-a', 1, t(1))];
    await expect(processDomainEvent(1)).resolves.toBeUndefined();
    expect(mockStore.order_reconciliation_intents.map((r) => r.reconciliation_intent_id)).toEqual(['x-1']);
  });

  it('identifies a selected intent left by a version mismatch', async () => {
    mockProjectionInserts = [intent('a-1', 'order-a', 1, t(1)), intent('b-2', 'order-b', 2, t(2))];
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);

    expect(err.message.split('\n')[0]).toBe('[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=1');
    expect(diagnostics(err)).toEqual({
      shown: 1,
      intents: [{
        reconciliation_intent_id: 'b-2', order_id: 'order-b', intent_version: 2, order_version: 3,
        created_at: t(2).toISOString(), existed_at_baseline: false, selected: true, version_mismatch: true,
      }],
    });
  });

  it('distinguishes baseline intents and new intents the composite cursor excluded (no mismatch)', async () => {
    // Pre-existing intent at t(30); the new intent's business time t(10) is earlier.
    mockStore.order_reconciliation_intents.push(intent('p-1', 'order-a', 1, t(30)));
    mockProjectionInserts = [intent('n-1', 'order-b', 3, t(10))];
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);

    expect(err.message.split('\n')[0]).toBe('[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=2');
    const byId = Object.fromEntries(diagnostics(err).intents.map((i: any) => [i.reconciliation_intent_id, i]));
    expect(byId['p-1']).toMatchObject({ existed_at_baseline: true, selected: false, version_mismatch: false, intent_version: 1, order_version: 1 });
    expect(byId['n-1']).toMatchObject({ existed_at_baseline: false, selected: false, version_mismatch: false, intent_version: 3, order_version: 3 });
  });

  it('never shows another tenant, never uses systemQuery, never emits the observed payload', async () => {
    mockProjectionInserts = [intent('b-2', 'order-b', 2, t(2))];
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);
    expect(err.message).not.toMatch(/x-1|order-x|secret-payload|observed/);
    expect(mockSystemQuery).not.toHaveBeenCalled();
  });

  it('bounds the listed intents to five while the count stays exact', async () => {
    mockProjectionInserts = Array.from({ length: 7 }, (_, i) => intent(`b-${i}`, 'order-b', 2, t(i + 1)));
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);
    expect(err.message.split('\n')[0]).toBe('[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=7');
    expect(diagnostics(err).intents).toHaveLength(5);
  });

  it('keeps the violation when diagnostic retrieval fails', async () => {
    mockProjectionInserts = [intent('b-2', 'order-b', 2, t(2))];
    // Only the diagnostic order lookup (whereIn list, no .first()) fails.
    failWhen = (table, st) => (table === 'orders' && st.op === 'select' && !st.first
      ? Object.assign(new Error('boom'), { code: '57014' }) : undefined);
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);
    expect(err.message).toBe(
      '[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=1\n[RECONCILIATION_BACKLOG_DIAGNOSTICS] unavailable code=57014'
    );
  });

  it('reports existed_at_baseline as unknown when baseline capture fails, without changing processing', async () => {
    mockProjectionInserts = [intent('b-2', 'order-b', 2, t(2))];
    // Only the baseline id capture (limit 1001) fails; selection and processing are untouched.
    failWhen = (table, st) => (table === 'order_reconciliation_intents' && st.limit === 1001
      ? new Error('capture failed') : undefined);
    const err: Error = await processDomainEvent(1).catch((e: Error) => e);
    expect(err.message.split('\n')[0]).toBe('[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=1');
    expect(diagnostics(err).intents[0]).toMatchObject({
      reconciliation_intent_id: 'b-2', existed_at_baseline: 'unknown', selected: true, version_mismatch: true,
    });
  });

  it('keeps rebuild semantics: warns without throwing or querying diagnostics', async () => {
    process.env.REBUILD_MODE = 'true';
    mockProjectionInserts = [intent('b-2', 'order-b', 2, t(2))];
    await expect(processDomainEvent(1)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[REBUILD][INTENT_BACKLOG_DETECTED]', { remaining_intents: 1 });
  });
});
