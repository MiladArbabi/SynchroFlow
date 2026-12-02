import { readFileSync } from 'fs';
import { join } from 'path';
import knexFactory from 'knex';

import { readPackCycleProjection } from '../../../../apps/backend/src/services/wms/packCycleProjection.service';

/**
 * SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S1) — read-only Pack cycle projection.
 * No database: a fake transaction on the real knex pg builder records SQL and
 * answers per table. Scenario 3 itself was verified read-only against acceptance.
 */
const pg = knexFactory({ client: 'pg' });
function fakeTrx(answer: (table: string, sql: string, method: string) => unknown) {
  const log: { table: string; sql: string; bindings: readonly unknown[] }[] = [];
  const trx: any = (table: string) => {
    const b: any = pg(table);
    b.then = (res: any, rej: any) => Promise.resolve().then(() => {
      const s = b.toSQL();
      log.push({ table, sql: s.sql, bindings: s.bindings });
      return answer(table, s.sql, s.method);
    }).then(res, rej);
    return b;
  };
  trx.raw = pg.raw.bind(pg);
  return { trx, log };
}

const SHOP = 3;
const rows = {
  pdr: [
    { lasyncro_order_id: 'o1', pick_batch_id: 'b1', exception_cycle_id: 'c1', lasyncro_line_item_id: 'l1', exception_type: 'packaging_defect',
      source_exception_ids: ['s1'], raised_at: 't0', warehouse_status: 'packing', external_order_id: '100', product_title: 'Mug', variant_title: 'Default Title', sku: 'M', quantity: 2 },
    { lasyncro_order_id: 'o1', pick_batch_id: 'b1', exception_cycle_id: 'c1', lasyncro_line_item_id: 'l2', exception_type: 'short_pick',
      source_exception_ids: ['s2', 's3'], raised_at: 't1', warehouse_status: 'packing', external_order_id: '100', product_title: 'Kettle', variant_title: 'Copper', sku: 'K', quantity: 3 },
    { lasyncro_order_id: 'o2', pick_batch_id: 'b2', exception_cycle_id: 'c2', lasyncro_line_item_id: 'l9', exception_type: 'item_missing',
      source_exception_ids: ['s9'], raised_at: 't2', warehouse_status: 'cancelled', external_order_id: null, product_title: 'Pan', variant_title: null, sku: 'P', quantity: 1 },
  ],
  tasks: [{ problem_task_id: 't-s1', source_pick_exception_id: 's1', source_exception_id: 's1' },
    { problem_task_id: 't-s2', source_pick_exception_id: 's2', source_exception_id: 's2' }],
  open: [{ pick_exception_id: 's1', exception_type: 'packaging_defect', quantity_required: 1, quantity_found: 0 },
    { pick_exception_id: 's2', exception_type: 'short_pick', quantity_required: 3, quantity_found: 1 },
    { pick_exception_id: 's3', exception_type: 'item_missing', quantity_required: 1, quantity_found: 0 }],
  defects: [{ source_exception_id: 's1', lasyncro_unit_id: 'LSU-1' }],
  acquired: [{ lasyncro_line_item_id: 'l1', quantity: 1 }],
  regs: [{ registration_id: 'r1', lasyncro_unit_id: 'LSU-1', problem_bin_location: 'PB', lasyncro_line_item_id: 'l1' }],
};
const answer = (cycle: (sql: string) => boolean) => (table: string, sql: string) => {
  if (table === 'pack_decision_requests as pdr') return rows.pdr;
  if (table === 'problem_center_tasks') return cycle(sql) ? rows.tasks : [];
  if (table === 'pick_exceptions') return cycle(sql) ? rows.open : [];
  if (table === 'pack_defect_unit_evidence') return cycle(sql) ? rows.defects : [];
  if (table === 'pack_replacement_acquisitions') return cycle(sql) ? rows.acquired : [];
  if (table === 'problem_bin_registration_operations as r') return cycle(sql) ? rows.regs : [];
  return [];
};

it('one entry per active cycle with claims, exact item, line association, required/acquired progress', async () => {
  let current = '';
  const { trx } = fakeTrx((t, sql, m) => {
    if (t === 'pack_decision_requests as pdr') return answer(() => true)(t, sql);
    return answer(() => current === 'c1')(t, sql);
  });
  const origThen = trx; void origThen;
  // Track which cycle the per-cycle queries belong to (projection iterates cycles in order).
  const wrapped: any = (table: string) => {
    const b = trx(table);
    const then = b.then;
    b.then = (res: any, rej: any) => {
      const s = b.toSQL();
      if (s.bindings.includes('o1') || s.bindings.includes('c1') || s.bindings.includes('s1')) current = 'c1';
      else if (s.bindings.includes('o2') || s.bindings.includes('c2') || s.bindings.includes('s9')) current = 'c2';
      return then.call(b, res, rej);
    };
    return b;
  };
  wrapped.raw = trx.raw;
  const cycles = await readPackCycleProjection(wrapped, SHOP);
  expect(cycles.map((c) => c.exception_cycle_id)).toEqual(['c1', 'c2']);
  const c1 = cycles[0];
  expect(c1).toMatchObject({ cancelled: false, claimed_problem_task_ids: ['t-s1', 't-s2'],
    outbound_registrations: [{ registration_id: 'r1', lasyncro_unit_id: 'LSU-1', problem_bin_location: 'PB', lasyncro_line_item_id: 'l1' }] });
  expect(c1.lines).toEqual([
    expect.objectContaining({ lasyncro_line_item_id: 'l1', source_exception_ids: ['s1'], problem_task_ids: ['t-s1'], defect_units: ['LSU-1'],
      replacement_required: 1, replacement_acquired: 1 }),
    expect.objectContaining({ lasyncro_line_item_id: 'l2', source_exception_ids: ['s2', 's3'], problem_task_ids: ['t-s2'], defect_units: [],
      replacement_required: 3 /* (3−1) + (1−0) */, replacement_acquired: 0 }),
  ]);
  expect(cycles[1]).toMatchObject({ cancelled: true, claimed_problem_task_ids: [] });
});

it('read-only and tenant-scoped: no locks, every per-cycle read bound to the shop, active-epoch definition', async () => {
  const { trx, log } = fakeTrx(answer(() => true));
  await readPackCycleProjection(trx, SHOP);
  for (const q of log) {
    expect(q.sql).not.toMatch(/for (update|share|no key update)|insert|update |delete/i);
    expect(q.bindings).toContain(SHOP);
  }
  const head = log[0];
  expect(head.sql).toContain('ows.pack_verification_epoch = pdr.exception_cycle_id');
  expect(head.bindings).toContain('pending');
  const claims = log.find((q) => q.table === 'problem_center_tasks')!;
  expect(claims.sql).toMatch(/"source" in \(\?, \?\)/);
  expect(claims.sql).toMatch(/"source_pick_exception_id" in .* or "source_exception_id" in/);
});

describe('D1 — product naming from the tenant catalog', () => {
  it('catalog title first, order-line title only as fallback; SKU likewise; joins bound to the cycle tenant', async () => {
    const { trx, log } = fakeTrx(answer(() => true));
    await readPackCycleProjection(trx, SHOP);
    const head = log[0].sql;
    expect(head).toContain('COALESCE(p.title, oli.title) AS product_title');
    expect(head).toContain('COALESCE(v.sku, oli.sku) AS sku');
    expect(head).not.toMatch(/"oli"\."title" as "product_title"/);
    // Tenant isolation: a same-id variant/product of another shop can never name this line.
    expect(head).toMatch(/left join "variants" as "v" on "v"\."lasyncro_variant_id" = "oli"\."lasyncro_variant_id" and "v"\."shop_id" = "pdr"\."shop_id"/);
    expect(head).toMatch(/left join "products" as "p" on "p"\."lasyncro_product_id" = "v"\."lasyncro_product_id" and "p"\."shop_id" = "pdr"\."shop_id"/);
    expect(head).toContain('"v"."title" as "variant_title"');
  });

  it('passes the catalog title, a missing-catalog fallback and the variant through unchanged per line', async () => {
    const { trx } = fakeTrx((t) => (t === 'pack_decision_requests as pdr' ? [
      { ...rows.pdr[0], product_title: 'Canvas Weekender Bag', variant_title: 'Default Title', sku: 'CWB-002' },
      { ...rows.pdr[1], product_title: 'Order line only', variant_title: null, sku: 'LINE-SKU' },
      { ...rows.pdr[1], lasyncro_line_item_id: 'l3', product_title: 'Kettle', variant_title: 'Copper', sku: 'K-CU' },
    ] : []));
    const [c] = await readPackCycleProjection(trx, SHOP);
    expect(c.lines.map((l) => [l.product_title, l.variant_title, l.sku, l.lasyncro_line_item_id])).toEqual([
      ['Canvas Weekender Bag', 'Default Title', 'CWB-002', 'l1'],
      ['Order line only', null, 'LINE-SKU', 'l2'],
      ['Kettle', 'Copper', 'K-CU', 'l3'],
    ]);
  });
});

it('controller: operational origin from the persisted exception stage; the stored source is never rewritten', () => {
  const c = readFileSync(join(__dirname, '../../../../apps/backend/src/api/wms/wms.controller.ts'), 'utf8');
  const start = c.indexOf('export const httpGetProblemTasks');
  const end = c.indexOf('\n};', start);
  const handler = c.slice(start, end);
  expect(handler).toContain(".leftJoin('pick_exceptions as pe_src'");
  expect(handler).toContain("CASE WHEN pct.source::text = 'pick' AND pe_src.stage::text = 'pack' THEN 'pack' ELSE pct.source::text END AS source");
  expect(handler).toContain("'pct.source as recorded_source'");
  expect(handler).toContain('readPackCycleProjection(trx, shopId)');
  expect(handler).toContain('canReadPackCycles ?'); // Problem Center access still gates cycles
  expect(handler).not.toMatch(/\.update\(|\.insert\(/);
});
