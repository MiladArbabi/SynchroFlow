/**
 * Release D, decision D2: On time and Defects say what the receiving records prove.
 *   On time  complete orders with both dates only, by their last delivery date.
 *   Defects  defective units / all delivered units, whether or not the defect was resolved.
 * Real PostgreSQL under forced RLS. Disposable database only.
 */
import crypto from 'crypto';
import knexFactory from 'knex';

import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { recomputeSupplierDefectRate, recomputeSupplierRating } from 'api-src/services/suppliers/supplierRating.service';
import { deriveSupplierEvidence } from 'api-src/services/inventory/stockProtectionBufferEvidence';

jest.setTimeout(120_000);
const admin = knexFactory({ client: 'pg', connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
beforeAll(() => { expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/); });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

const shop = () => systemTransaction(async (trx) => {
  const id = await createTenantShop(trx, `d2-performance-${crypto.randomBytes(6).toString('hex')}`);
  await setTenantContext(trx, id);
  return id;
});
const supplier = (shop_id: number, stored: object = {}) => withTenant(shop_id, async (trx) => {
  const [row] = await trx('suppliers').insert({ shop_id, name: `Supplier ${crypto.randomUUID()}`, active: true, ...stored }).returning('id');
  return Number(row.id ?? row);
});
const DUE = '2026-10-10';
const LATE = '2026-10-15';
type Order = { status?: string; due?: string | null; arrived?: string | null; ordered?: number; received?: number };
const order = (shop_id: number, supplier_id: number, o: Order = {}) => withTenant(shop_id, async (trx) => {
  const { status = 'received', due = DUE, arrived = DUE, ordered = 10, received = 10 } = o;
  const [po] = await trx('purchase_orders').insert({
    shop_id, supplier_id, status, expected_delivery_date: due, actual_delivery_date: arrived,
  }).returning('id');
  const [line] = await trx('purchase_order_line_items').insert({
    shop_id, po_id: po.id, description: 'Line', quantity_ordered: ordered, quantity_received: received,
  }).returning('id');
  return { poId: po.id, lineId: line.id };
});
type Line = { accepted: number; rejected?: number; held?: number; defects?: number; resolved?: boolean; type?: string; inspected?: boolean; job?: string };
const receive = async (shop_id: number, supplier_id: number, l: Line) => {
  const { poId, lineId } = await order(shop_id, supplier_id, { due: null, arrived: null });
  const { accepted, rejected = 0, held = 0, defects = 0, resolved = false, type = 'defect', inspected = true, job = 'closed' } = l;
  const delivered = accepted + rejected + held;
  await withTenant(shop_id, async (trx) => {
    const lasyncro_product_id = crypto.randomUUID();
    const lasyncro_variant_id = crypto.randomUUID();
    await trx('products').insert({ lasyncro_product_id, shop_id, title: 'Coat', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id, lasyncro_product_id, shop_id, title: 'Coat', status: 'active',
      sku: `D2P-${crypto.randomBytes(4).toString('hex')}`, unit_cost: '5.00' });
    const [{ receive_job_id }] = await trx('receive_jobs').insert({
      shop_id, po_id: poId, status: job, total_variants: 1, total_units: delivered, delivery_accounting_version: 2,
    }).returning('receive_job_id');
    const [{ receive_job_line_id }] = await trx('receive_job_lines').insert({
      shop_id, receive_job_id, po_line_item_id: lineId, lasyncro_variant_id, quantity_expected: delivered, inspection_complete: inspected,
      ...(inspected ? { quantity_accepted: accepted, quantity_rejected: rejected, quantity_held_recoverable: held,
        quantity_delivered: delivered, quantity_missing: 0, quantity_deferred: 0 } : {}),
    }).returning('receive_job_line_id');
    if (defects) await trx('receive_exceptions').insert({
      shop_id, receive_job_id, receive_job_line_id, lasyncro_variant_id, exception_type: type, quantity_affected: defects, resolved,
    });
  });
};
const stored = (shop_id: number, id: number) => withTenant(shop_id, async (trx) => {
  const row = await trx('suppliers').where({ shop_id, id }).first('on_time_rate', 'fill_rate', 'avg_delivery_days', 'defect_rate');
  return Object.fromEntries(Object.entries(row as object).map(([key, value]) => [key, value === null ? null : Number(value)]));
});
const rated = async (shopId: number, id: number) => {
  await withTenant(shopId, async (trx) => {
    await recomputeSupplierRating(trx, shopId, id);
    await recomputeSupplierDefectRate(trx, shopId, id);
  });
  return stored(shopId, id);
};

describe('On time', () => {
  it('counts complete orders with both dates; an undated or unfinished order is neither on time nor late', async () => {
    const s = await shop();
    const id = await supplier(s);
    await order(s, id);
    await order(s, id, { arrived: LATE });
    await order(s, id, { due: null });
    await order(s, id, { arrived: null });
    await order(s, id, { status: 'partially_received', received: 4 });
    await order(s, id, { status: 'partially_received', received: 4, arrived: LATE });
    expect(await rated(s, id)).toMatchObject({ on_time_rate: 50, avg_delivery_days: 2.5, fill_rate: 80 });
    // Stock protection reads the same supplier: one definition, one answer.
    const evidence = await withTenant(s, (trx) => deriveSupplierEvidence(trx, s, id));
    expect(evidence).toMatchObject({ onTimeRatePercent: 50, settledPoCount: 4 });
  });

  it.each([['undated', { due: null }], ['unfinished', { status: 'partially_received', received: 4 }]] as Array<[string, Order]>)(
    'is unknown, not 0%% or 100%%, when every order is %s, and an old figure is cleared', async (_name, only) => {
      const s = await shop();
      const id = await supplier(s, { on_time_rate: '100.00' });
      await order(s, id, only);
      expect(await rated(s, id)).toMatchObject({ on_time_rate: null, avg_delivery_days: null });
      expect((await withTenant(s, (trx) => deriveSupplierEvidence(trx, s, id))).onTimeRatePercent).toBeNull();
    });
});

describe('Defects', () => {
  it.each<[string, Line[], number]>([
    ['5 of 10 delivered units is 50%, not 100%', [{ accepted: 5, rejected: 5, defects: 5 }], 50],
    ['a resolved defect still counts', [{ accepted: 8, rejected: 2, defects: 2, resolved: true }], 20],
    ['a delivery with nothing usable is 100%', [{ accepted: 0, rejected: 10, defects: 10 }], 100],
    ['far more defective than accepted units can be stored', [{ accepted: 1, rejected: 19, defects: 19 }], 95],
    ['held units were delivered too', [{ accepted: 6, held: 4, defects: 4 }], 40],
    ['every finished delivery counts, also one without defects', [{ accepted: 90 }, { accepted: 0, rejected: 10, defects: 10 }], 10],
    ['damaged packaging is not a defect', [{ accepted: 8, rejected: 2, defects: 2, type: 'packaging_damage' }], 0],
    ['an unfinished line and a cancelled delivery prove nothing yet',
      [{ accepted: 10 }, { accepted: 0, defects: 3, inspected: false, job: 'inspection' }, { accepted: 0, rejected: 5, defects: 5, job: 'cancelled' }], 0],
  ])('%s', async (_name, lines, expected) => {
    const s = await shop();
    const id = await supplier(s);
    for (const line of lines) await receive(s, id, line);
    expect((await rated(s, id)).defect_rate).toBe(expected);
  });
});

it('0295 recalculates what is stored, in every shop, exactly as the service does, and changes nothing else', async () => {
  const wrong = { on_time_rate: '12.00', fill_rate: '77.00', avg_delivery_days: '9.00', defect_rate: '88.00' };
  const [a, b] = [await shop(), await shop()];
  const mixed = await supplier(a, wrong);
  await order(a, mixed);
  await order(a, mixed, { arrived: LATE });
  await receive(a, mixed, { accepted: 8, rejected: 2, defects: 2, resolved: true });
  const undated = await supplier(b, wrong);
  await order(b, undated, { due: null });
  const untouched = await supplier(b, wrong);
  await order(b, untouched, { status: 'ordered', arrived: null, received: 0 });
  const others = () => Promise.all([a, b].map((s) => withTenant(s, async (trx) => [
    await trx('purchase_orders').where({ shop_id: s }).orderBy('id'), await trx('receive_job_lines').where({ shop_id: s }).orderBy('receive_job_line_id'),
    await trx('receive_exceptions').where({ shop_id: s }).orderBy('receive_exception_id')])));
  const before = await others();

  const migration = await import('../../../apps/backend/migrations/20270119120000_0295_supplier_performance_recalculation');
  await admin.transaction((trx) => migration.up(trx));

  expect(await others()).toEqual(before);
  const after = await stored(a, mixed);
  expect(after).toEqual({ on_time_rate: 50, fill_rate: 77, avg_delivery_days: 2.5, defect_rate: 20 });
  expect(await rated(a, mixed)).toEqual({ ...after, fill_rate: 100 });
  expect(await stored(b, undated)).toEqual({ on_time_rate: null, fill_rate: 77, avg_delivery_days: null, defect_rate: 88 });
  expect(await stored(b, untouched)).toEqual({ on_time_rate: 12, fill_rate: 77, avg_delivery_days: 9, defect_rate: 88 });
  const { rows } = await admin.raw(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND NOT (relrowsecurity AND relforcerowsecurity)
    AND relname IN ('suppliers', 'purchase_orders', 'receive_jobs', 'receive_job_lines', 'receive_exceptions')`);
  expect(rows).toEqual([]);
});
