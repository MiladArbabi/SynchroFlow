import { readFileSync } from 'fs';
import { join } from 'path';
import knexFactory from 'knex';

/**
 * SF-PACK-PROBLEM-CENTER-UNIFICATION-001 D2 — the legacy ACTIONABLE pending Pack
 * decision list (Problem Center) excludes cycle-owned requests; history is intact.
 * Executes the real httpListPackDecisions with db.transaction backed by a fake
 * transaction on the real knex pg builder (no database).
 */
const mockPg = knexFactory({ client: 'pg' });
const mockLog: { sql: string; bindings: readonly unknown[] }[] = [];
let mockRows: Record<string, unknown>[] = [];

jest.mock('@lasyncro/backend-core/db.js', () => {
  const transaction = async (cb: (trx: unknown) => unknown) => {
    const trx: any = (table: string) => {
      const b: any = mockPg(table);
      b.then = (res: any, rej: any) => Promise.resolve().then(() => {
        const s = b.toSQL(); mockLog.push({ sql: s.sql, bindings: s.bindings }); return mockRows;
      }).then(res, rej);
      return b;
    };
    trx.raw = async () => ({ rows: [] });
    return cb(trx);
  };
  const db: any = Object.assign((t: string) => mockPg(t), { transaction, raw: (...a: any[]) => (mockPg.raw as any)(...a) });
  return { __esModule: true, default: db, withTenant: jest.fn(), systemQuery: jest.fn(), systemTransaction: jest.fn(),
    setTenantContext: jest.fn(), runWithTenantContext: jest.fn() };
}, { virtual: false });

// The controller's import graph initializes the Shopify client at load time; use the
// same non-secret CI placeholders as the integration runner, then load lazily.
let httpListPackDecisions: (req: any, res: any) => Promise<unknown>;
beforeAll(() => {
  process.env.SHOPIFY_API_KEY ??= 'ci-shopify-key';
  process.env.SHOPIFY_API_SECRET ??= 'ci-shopify-secret';
  process.env.SHOPIFY_API_VERSION ??= '2025-04';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ({ httpListPackDecisions } = require('../../../../apps/backend/src/api/wms/wms.controller'));
});

async function call(query: Record<string, string>, shopId = 1) {
  mockLog.length = 0;
  let status = 200; let body: any;
  const res: any = { status(c: number) { status = c; return res; }, json(b: unknown) { body = b; return res; } };
  await httpListPackDecisions({ user: { shopId }, query } as any, res);
  return { status, body, sql: mockLog[0]?.sql ?? '', bindings: mockLog[0]?.bindings ?? [] };
}

beforeEach(() => { mockRows = [{ id: 'legacy-1', status: 'pending', exception_cycle_id: null }]; });

it('pending (Problem Center actionable list): cycle-owned requests are excluded; legacy pending stays', async () => {
  const r = await call({ status: 'pending' });
  expect(r.status).toBe(200);
  expect(r.sql).toContain('"pdr"."status" = ?');
  expect(r.bindings).toContain('pending');
  expect(r.sql).toContain('"pdr"."exception_cycle_id" is null');
  expect(r.body.requests).toEqual(mockRows); // non-cycle pending decisions are passed through unchanged
});

it('default status (none given) is pending and gets the same exclusion', async () => {
  const r = await call({});
  expect(r.sql).toContain('"pdr"."exception_cycle_id" is null');
});

it.each([['all', { status: 'all', order_id: 'o1' }], ['approved', { status: 'approved' }], ['rejected', { status: 'rejected' }]])(
  'history (%s) is unchanged: cycle records remain retrievable', async (_n, q) => {
    const r = await call(q as Record<string, string>);
    expect(r.sql).not.toContain('exception_cycle_id');
    if ((q as any).order_id) expect(r.bindings).toContain('o1');
  });

it('tenant isolation: every query is bound to the caller shop', async () => {
  const r = await call({ status: 'pending' }, 42);
  expect(r.sql).toContain('"pdr"."shop_id" = ?');
  expect(r.bindings).toContain(42);
  expect(r.bindings).not.toContain(1);
});

it('legacy resolution restriction intact: cycle-owned requests are still refused by the legacy resolver', () => {
  const svc = readFileSync(join(__dirname, '../../../../apps/backend/src/services/wms/packDecision.service.ts'), 'utf8');
  expect(svc).toContain("if (existing.exception_cycle_id) throw new Error('PACK_EXCEPTION_RESOLUTION_DEPENDENCIES_REQUIRED');");
});
