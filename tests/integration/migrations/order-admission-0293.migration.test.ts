/** PLAN-ACCESS-01 B2 — 0293 down and up on a database with existing orders and an open batch. */
import crypto from 'crypto';
import knexFactory from 'knex';
import type { Knex } from 'knex';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

jest.setTimeout(120_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await admin.destroy(); await db.destroy(); });
const migration = () => jest.requireActual('../../../apps/backend/migrations/20270117120000_0293_order_admission');
const columns = async () => (await admin('information_schema.columns').where({ table_schema: 'public', table_name: 'orders' })
  .whereIn('column_name', ['admitted_plan', 'admitted_at']).orderBy('column_name')).map((c: any) => [c.column_name, c.is_nullable, c.column_default]);

it('keeps existing orders and open batches, leaves both fields empty, and enforces both or neither', async () => {
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `admission-0293-${crypto.randomUUID()}`);
    await setTenantContext(trx, id);
    return id;
  });
  await admin.transaction((trx: Knex.Transaction) => migration().down(trx));
  expect(await columns()).toEqual([]);
  const orderId = crypto.randomUUID(), batchId = crypto.randomUUID(), now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD', total_price: '1.00',
      subtotal_price: '1.00', total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    await trx('pick_batches').insert({ pick_batch_id: batchId, shop_id: shopId, status: 'packing', release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: 1, released_at: now });
    await trx('pick_batch_orders').insert({ pick_batch_id: batchId, lasyncro_order_id: orderId, shop_id: shopId });
  });
  const read = () => withTenant(shopId, async (trx) => ({ order: await trx('orders').where({ lasyncro_order_id: orderId }).first(),
    batch: await trx('pick_batches').where({ pick_batch_id: batchId }).first(), member: await trx('pick_batch_orders').where({ pick_batch_id: batchId }).first() }));
  const before = await read();

  await admin.transaction((trx: Knex.Transaction) => migration().up(trx));
  expect(await columns()).toEqual([['admitted_at', 'YES', null], ['admitted_plan', 'YES', null]]);
  const after = await read();
  expect(after).toEqual({ ...before, order: { ...before.order, admitted_plan: null, admitted_at: null } });

  const set = (value: object) => withTenant(shopId, (trx) => trx('orders').where({ lasyncro_order_id: orderId }).update(value));
  await expect(set({ admitted_plan: 'starter' })).rejects.toThrow(/orders_admission_valid/);
  await expect(set({ admitted_at: now })).rejects.toThrow(/orders_admission_valid/);
  await expect(set({ admitted_plan: 'gold', admitted_at: now })).rejects.toThrow(/orders_admission_valid/);
  await expect(set({ admitted_plan: 'starter', admitted_at: now })).resolves.toBe(1);
  await expect(set({ admitted_plan: null, admitted_at: null })).resolves.toBe(1);
});
