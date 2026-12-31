/**
 * Release D, decision D2: a unit the returns desk received back from a customer (a refund
 * alone is not a return) counts against a supplier only when the
 * units that were picked for it are known and all came from that supplier.
 * Real route, real PostgreSQL under forced RLS. Disposable database only.
 */
import crypto from 'crypto';
import request from 'supertest';

import { createApp } from 'api-src/bootstrap/express';
import { getProductsOperatorFacts } from 'api-src/services/products-operator/ProductsOperatorFacts.service';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(120_000);
const app = createApp();
const now = new Date('2026-12-01T12:00:00.000Z');

beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});
afterAll(async () => { await db.destroy(); });

type Shop = { shopId: number; userId: number; token: string };
type Item = { productId: string; variantId: string };
type Delivery = { jobId: string; lineId: string };

async function createShop(): Promise<Shop> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `d2-attribution-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `d2-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner',
    }).returning('id');
    const id = Number(row.id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({
      shop_id: shopId, user_id: id, phase: 'FT2', since: now, last_event_id: crypto.randomUUID(),
    }).onConflict().ignore();
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', billing_provider: 'stripe', stripe_customer_id: null })
      .onConflict('shop_id').merge(['tier']);
    return id;
  });
  return { shopId, userId, token: issueTestToken({ userId, shopId, tier: 'growth' }) };
}

const item = (s: Shop, title = 'Wool sweater'): Promise<Item> => withTenant(s.shopId, async (trx) => {
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  await trx('products').insert({ lasyncro_product_id: productId, shop_id: s.shopId, title, status: 'active', product_type: 'physical' });
  await trx('variants').insert({
    lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: s.shopId, title, status: 'active',
    sku: `D2-${crypto.randomBytes(4).toString('hex')}`, unit_cost: '5.00',
  });
  return { productId, variantId };
});

const supplier = (s: Shop, name: string): Promise<number> => withTenant(s.shopId, async (trx) => {
  const [row] = await trx('suppliers').insert({ shop_id: s.shopId, name, active: true }).returning('id');
  return Number(row.id ?? row);
});

const deliver = (s: Shop, supplierId: number, i: Item, accepted: number): Promise<Delivery> => withTenant(s.shopId, async (trx) => {
  const shop_id = s.shopId;
  const [po] = await trx('purchase_orders').insert({ shop_id, supplier_id: supplierId, status: 'received' }).returning('id');
  const [poLine] = await trx('purchase_order_line_items').insert({
    po_id: po.id, shop_id, lasyncro_variant_id: i.variantId, description: 'Line', quantity_ordered: accepted, quantity_received: accepted,
  }).returning('id');
  const [job] = await trx('receive_jobs').insert({ shop_id, po_id: po.id, status: 'closed', total_variants: 1, total_units: accepted }).returning('receive_job_id');
  const [line] = await trx('receive_job_lines').insert({
    shop_id, receive_job_id: job.receive_job_id, po_line_item_id: poLine.id, lasyncro_variant_id: i.variantId,
    quantity_expected: accepted, quantity_accepted: accepted, inspection_complete: true,
  }).returning('receive_job_line_id');
  return { jobId: job.receive_job_id, lineId: line.receive_job_line_id };
});

/** One order line, the units picked for it, a refund, and the units checked in at the returns desk. `how` says what the pick proved about each unit. */
const sellAndRefund = (s: Shop, i: Item, picked: Array<{ from: Delivery; how: 'scanned' | 'quantity' | 'unverified' }>, refunded: number,
  opts: { ordered?: number; undone?: boolean; back?: number | null; origin?: 'customer_return' | 'undelivered_return' } = {}) => withTenant(s.shopId, async (trx) => {
  const shop_id = s.shopId;
  const orderId = crypto.randomUUID();
  const lineId = crypto.randomUUID();
  const revenueId = crypto.randomUUID();
  const quantity = opts.ordered ?? picked.length;
  await trx('orders').insert({
    lasyncro_order_id: orderId, shop_id, payment_state: 'paid', currency: 'USD', total_price: '100.00', subtotal_price: '100.00',
    total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
  });
  const line = {
    lasyncro_order_id: orderId, lasyncro_product_id: i.productId, lasyncro_variant_id: i.variantId, sku: null, title: 'Line',
    quantity, unit_price: '10.00', line_total: (10 * quantity).toFixed(2),
  };
  await trx('order_line_items').insert({ ...line, lasyncro_line_item_id: lineId, created_at: now, updated_at: now });
  await trx('order_revenue_units').insert({ ...line, lasyncro_revenue_unit_id: revenueId, fulfilled_quantity: quantity, estimated_unit_cost: '5.00' });

  if (picked.length > 0) {
    const batchId = crypto.randomUUID();
    const scanId = crypto.randomUUID();
    await trx('pick_batches').insert({
      shop_id, pick_batch_id: batchId, status: 'picking', released_at: now, release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: quantity,
    });
    await trx('pick_scan_log').insert({
      scan_id: scanId, shop_id, pick_batch_id: batchId, lasyncro_line_item_id: lineId, lasyncro_variant_id: i.variantId,
      location_code: 'A-1', quantity_confirmed: picked.length, status: opts.undone ? 'undone' : 'confirmed', scanned_by: s.userId, scanned_at: now,
    });
    for (const { from, how } of picked) {
      const lasyncro_unit_id = `LSU-${crypto.randomUUID().slice(0, 12)}`;
      const { n } = (await trx('inventory_units').where({ shop_id, receive_job_line_id: from.lineId }).count({ n: '*' }).first())!;
      await trx('inventory_units').insert({
        shop_id, lasyncro_unit_id, lasyncro_variant_id: i.variantId, status: 'shipped', receive_sequence: Number(n) + 1,
        receive_job_line_id: from.lineId, identity_unverified: how === 'unverified',
      });
      if (how === 'quantity') {
        await trx('pick_scan_unit_settlement').insert({
          scan_id: scanId, shop_id, lasyncro_unit_id, origin_status: 'stowed', origin_location_code: 'A-1',
        });
      } else {
        await trx('pick_scan_unit_lineage').insert({ scan_id: scanId, shop_id, lasyncro_unit_id });
      }
    }
  }

  /** null: nobody checked it in. The desk also takes in units nobody has refunded yet. */
  const { back = refunded, origin = 'customer_return' } = opts;
  const checkedIn = back === null ? {} : { quantity_received: back, item_condition: 'resellable', processed_by: s.userId, processed_at: now };
  const job = { shop_id, origin, lasyncro_order_id: orderId, status: back === null ? 'pending' : 'complete' };
  if (refunded === 0) {
    const [{ return_job_id }] = await trx('return_jobs').insert(job).returning('return_job_id');
    await trx('refund_execution_line_items').insert({
      lasyncro_refund_line_item_id: crypto.randomUUID(), lasyncro_revenue_unit_id: revenueId, return_job_id,
      refunded_quantity: back, source: 'scan_intake_manual', created_at: now, ...checkedIn,
    });
    return;
  }
  const refundId = crypto.randomUUID();
  await trx('refund_executions').insert({
    lasyncro_refund_execution_id: refundId, lasyncro_order_id: orderId, platform: 'shopify', external_refund_id: `d2-${refundId}`,
    total_refund_amount: (10 * refunded).toFixed(2), executed_at: now, created_at: now, updated_at: now,
  });
  await trx('refund_execution_line_items').insert({
    lasyncro_refund_line_item_id: crypto.randomUUID(), lasyncro_refund_execution_id: refundId, lasyncro_revenue_unit_id: revenueId,
    refunded_quantity: refunded, refunded_amount: (10 * refunded).toFixed(2), source: 'refund_webhook', created_at: now, ...checkedIn,
  });
  await trx('return_jobs').insert({ ...job, lasyncro_refund_execution_id: refundId });
});

const read = async (s: Shop) => {
  const res = await request(app).get('/api/v1/modules/returns/correlation').set('Authorization', `Bearer ${s.token}`);
  expect([res.status, res.body.error]).toEqual([200, undefined]);
  return {
    rows: res.body.data.map((r: any) => ({
      supplier: r.supplier_name, job: r.receive_job_id, returned: Number(r.units_returned), refunded: Number(r.units_refunded), received: Number(r.units_received),
      rate: r.return_rate_pct === null ? null : Number(r.return_rate_pct), lost: Number(r.revenue_lost),
    })),
    suppliers: (res.body.suppliers ?? []).map((r: any) => ({
      supplier: r.supplier_name, returned: Number(r.units_returned), refunded: Number(r.units_refunded), received: Number(r.units_received),
      rate: r.return_rate_pct === null ? null : Number(r.return_rate_pct), items: Number(r.sku_count),
    })),
  };
};
const unknown = (returned: number) => ({ supplier: null, job: null, returned, refunded: returned, received: 0, rate: null, lost: 10 * returned });

describe('D2: returns count against the supplier the unit came from', () => {
  it('one returned unit counts once, for its own supplier, not for every supplier of the item', async () => {
    const s = await createShop();
    const i = await item(s);
    const good = await deliver(s, await supplier(s, 'Good supplier'), i, 100);
    const bad = await deliver(s, await supplier(s, 'Bad supplier'), i, 10);
    await sellAndRefund(s, i, [{ from: bad, how: 'scanned' }], 1);
    const { rows, suppliers } = await read(s);
    expect(rows).toEqual([{ supplier: 'Bad supplier', job: bad.jobId, returned: 1, refunded: 1, received: 10, rate: 10, lost: 10 }]);
    expect(rows.some((r: any) => r.job === good.jobId)).toBe(false);
    expect(suppliers).toEqual([{ supplier: 'Bad supplier', returned: 1, refunded: 1, received: 10, rate: 10, items: 1 }]);
  });

  it.each([
    ['picked by quantity, not by unit', 'quantity'],
    ['a unit whose identity was never verified', 'unverified'],
  ] as const)('supplier unknown: %s', async (_name, how) => {
    const s = await createShop();
    const i = await item(s);
    const only = await deliver(s, await supplier(s, 'Only supplier'), i, 10);
    await sellAndRefund(s, i, [{ from: only, how }], 1);
    expect((await read(s)).rows).toEqual([unknown(1)]);
  });

  it('supplier unknown: never picked in LaSyncro, an undone pick, or only part of the line scanned', async () => {
    const s = await createShop();
    const i = await item(s);
    const only = await deliver(s, await supplier(s, 'Only supplier'), i, 10);
    await sellAndRefund(s, i, [], 1, { ordered: 1 });
    await sellAndRefund(s, i, [{ from: only, how: 'scanned' }], 1, { undone: true });
    await sellAndRefund(s, i, [{ from: only, how: 'scanned' }], 1, { ordered: 2 });
    expect((await read(s)).rows).toEqual([unknown(3)]);
  });

  it('two suppliers in one line: the returned one cannot be told, so neither is charged', async () => {
    const s = await createShop();
    const i = await item(s);
    const a = await deliver(s, await supplier(s, 'A'), i, 10);
    const b = await deliver(s, await supplier(s, 'B'), i, 10);
    await sellAndRefund(s, i, [{ from: a, how: 'scanned' }, { from: b, how: 'scanned' }], 1);
    expect((await read(s)).rows).toEqual([unknown(1)]);
  });

  it('two deliveries of one supplier: the supplier is known, the batch is not', async () => {
    const s = await createShop();
    const i = await item(s);
    const id = await supplier(s, 'Same supplier');
    const first = await deliver(s, id, i, 10);
    const second = await deliver(s, id, i, 30);
    await sellAndRefund(s, i, [{ from: first, how: 'scanned' }, { from: second, how: 'scanned' }], 1);
    const { rows, suppliers } = await read(s);
    expect(rows).toEqual([{ ...unknown(1), supplier: 'Same supplier' }]);
    expect(suppliers).toEqual([{ supplier: 'Same supplier', returned: 1, refunded: 1, received: 40, rate: 2.5, items: 1 }]);
  });

  it('a supplier rate uses everything received from it, not only deliveries with a return', async () => {
    const s = await createShop();
    const i = await item(s);
    const other = await item(s, 'Scarf');
    const id = await supplier(s, 'Northwind');
    const faulty = await deliver(s, id, i, 10);
    await deliver(s, id, i, 40);
    await deliver(s, id, other, 50);
    await sellAndRefund(s, i, [{ from: faulty, how: 'scanned' }], 1);
    await sellAndRefund(s, i, [], 2, { ordered: 2 });
    const { rows, suppliers } = await read(s);
    // Known rates come first; an unknown rate never leads the list.
    expect(rows).toEqual([{ supplier: 'Northwind', job: faulty.jobId, returned: 1, refunded: 1, received: 10, rate: 10, lost: 10 }, unknown(2)]);
    expect(suppliers).toEqual([
      { supplier: 'Northwind', returned: 1, refunded: 1, received: 100, rate: 1, items: 1 },
      { supplier: null, returned: 2, refunded: 2, received: 0, rate: null, items: 1 },
    ]);
  });

  it.each([
    ['refunded, but never checked in', 3, null, {}],
    ['refunded, and nothing arrived', 3, 0, {}],
    ['a parcel that could not be delivered', 3, 3, { origin: 'undelivered_return' }],
  ] as const)('a refund is money, not a return: %s', async (_name, refunded, back, opts) => {
    const s = await createShop();
    const i = await item(s);
    const from = await deliver(s, await supplier(s, 'Northwind'), i, 10);
    await sellAndRefund(s, i, Array(3).fill({ from, how: 'scanned' }), refunded, { back, ...opts });
    const { rows, suppliers } = await read(s);
    expect(rows).toEqual([{ supplier: 'Northwind', job: from.jobId, returned: 0, refunded: 3, received: 10, rate: null, lost: 30 }]);
    expect(suppliers).toEqual([{ supplier: 'Northwind', returned: 0, refunded: 3, received: 10, rate: null, items: 1 }]);
  });

  it('counts what arrived, not what was refunded, and a return nobody refunded', async () => {
    const s = await createShop();
    const i = await item(s);
    const from = await deliver(s, await supplier(s, 'Northwind'), i, 10);
    await sellAndRefund(s, i, Array(3).fill({ from, how: 'scanned' }), 3, { back: 1 });
    await sellAndRefund(s, i, [{ from, how: 'scanned' }], 0, { back: 1 });
    await sellAndRefund(s, i, [{ from, how: 'scanned' }], 0, { back: 1, origin: 'undelivered_return' });
    expect((await read(s)).rows).toEqual([{ supplier: 'Northwind', job: from.jobId, returned: 2, refunded: 3, received: 10, rate: 20, lost: 30 }]);
  });

  it('one shop never sees another shop', async () => {
    const [a, b] = [await createShop(), await createShop()];
    const i = await item(a);
    const only = await deliver(a, await supplier(a, 'A only'), i, 10);
    await sellAndRefund(a, i, [{ from: only, how: 'scanned' }], 1);
    expect(await read(b)).toEqual({ rows: [], suppliers: [] });
    expect((await read(a)).rows).toHaveLength(1);
  });
});

describe('D2: a refund is not a return on any other surface either', () => {
  it('overview, product facts and CSV export count only what the returns desk received', async () => {
    const s = await createShop();
    const from = await deliver(s, await supplier(s, 'Northwind'), await item(s, 'Delivered'), 10);
    const refundOnly = await item(s, 'Refund only');
    const sentBack = await item(s, 'Sent back');
    const scanned = { from, how: 'scanned' as const };
    await sellAndRefund(s, refundOnly, [scanned, scanned, scanned], 3, { back: null });
    await sellAndRefund(s, sentBack, [scanned, scanned], 2, { back: 1 });
    const auth = { Authorization: `Bearer ${s.token}` };

    const overview = await request(app).get('/api/v1/modules/returns').set(auth);
    expect([overview.status, overview.body.error]).toEqual([200, undefined]);
    expect(overview.body.summary).toMatchObject({ total_units_returned: 1, total_units_refunded: 5 });
    const row = (i: Item) => overview.body.by_variant.find((v: any) => v.lasyncro_variant_id === i.variantId);
    expect(row(refundOnly)).toMatchObject({ total_units_returned: 0, total_units_refunded: 3, restock_rate_pct: null, refund_rate_pct: 100 });
    expect(row(sentBack)).toMatchObject({ total_units_returned: 1, total_units_refunded: 2 });
    expect(overview.body.condition_buckets).toMatchObject({ resellable: 1, unassessed: 0 });

    const facts = await withTenant(s.shopId, (trx) => getProductsOperatorFacts(
      { shopId: s.shopId, period: { from: '2026-01-01', to: '2027-12-31' } }, trx));
    expect(facts.topReturned.map((r) => [r.lasyncro_variant_id, r.unitsReturned, r.unitsRefunded])).toEqual([
      [sentBack.variantId, 1, 2], [refundOnly.variantId, 0, 3],
    ]);

    const csv = await request(app).post('/api/v1/exports/returns').set(auth).send({});
    expect(csv.status).toBe(200);
    const [header, ...lines] = csv.text.trim().split('\n').map((line) => line.split(','));
    const column = (name: string) => lines.map((line) => Number(line[header.indexOf(name)])).sort((a, b) => a - b);
    expect(column('units_returned')).toEqual([0, 1]);
    expect(column('units_refunded')).toEqual([2, 3]);
  });

  it('a return received before any refund counts as returned, not as refunded', async () => {
    const s = await createShop();
    const from = await deliver(s, await supplier(s, 'Northwind'), await item(s, 'Delivered'), 10);
    const early = await item(s, 'Back before refund');
    await sellAndRefund(s, early, [{ from, how: 'scanned' }], 0, { back: 1 });

    const overview = await request(app).get('/api/v1/modules/returns').set({ Authorization: `Bearer ${s.token}` });
    expect([overview.status, overview.body.error]).toEqual([200, undefined]);
    expect(overview.body.summary).toMatchObject({ total_refunds: 0, total_units_returned: 1, total_units_refunded: 0 });
    expect(overview.body.by_variant).toEqual([expect.objectContaining({
      lasyncro_variant_id: early.variantId, total_units_returned: 1, total_units_refunded: 0, total_refunds: 0, refund_rate_pct: 0,
    })]);
    expect(overview.body.condition_buckets).toMatchObject({ resellable: 1 });

    const facts = await withTenant(s.shopId, (trx) => getProductsOperatorFacts(
      { shopId: s.shopId, period: { from: '2026-01-01', to: '2027-12-31' } }, trx));
    expect(facts.topReturned.map((r) => [r.lasyncro_variant_id, r.unitsReturned, r.unitsRefunded])).toEqual([[early.variantId, 1, 0]]);
  });
});

describe('D2: unknown supplier performance is not penalized', () => {
  /** [on time, fill, defect] per supplier; returns the recommended order. */
  const ranked = async (rows: Array<[string, string | null, string | null, string | null]>) => {
    const s = await createShop();
    const i = await item(s);
    for (const [name, on_time_rate, fill_rate, defect_rate] of rows) {
      const id = await supplier(s, name);
      await deliver(s, id, i, 10);
      await withTenant(s.shopId, (trx) => trx('suppliers').where({ id }).update({ on_time_rate, fill_rate, defect_rate }));
    }
    const res = await request(app).get(`/api/v1/suppliers/sourcing-recommendations/${i.variantId}`).set({ Authorization: `Bearer ${s.token}` });
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    return res.body.recommendations;
  };
  const names = (list: any[]) => list.map((r) => r.name ?? r.supplier_name);

  it('compares only what is known for every supplier, and stays unknown on screen', async () => {
    const list = await ranked([['Late', '40.00', '80.00', '0.00'], ['New', null, '100.00', '0.00'], ['Punctual', '90.00', '90.00', '0.00']]);
    expect(names(list)).toEqual(['New', 'Punctual', 'Late']);
    expect(list[0].on_time_rate).toBeNull();
  });

  it('an unknown defect rate is not read as no defects', async () => {
    const list = await ranked([['Unchecked', '80.00', '100.00', null], ['Checked', '90.00', '100.00', '5.00']]);
    expect(names(list)).toEqual(['Checked', 'Unchecked']);
  });

  it('with every figure known, all three count', async () => {
    const list = await ranked([['Faulty', '90.00', '100.00', '30.00'], ['Sound', '80.00', '100.00', '0.00']]);
    expect(names(list)).toEqual(['Sound', 'Faulty']);
  });
});
