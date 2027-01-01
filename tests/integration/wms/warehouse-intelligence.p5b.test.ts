// MAP-05 P5-B S1 — a figure on the Overview map is the work its list offers (B1, B2, B3, B8). Real routes, restricted role.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60_000);
const app = createApp();
afterAll(async () => { await db.destroy(); });

async function shop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const product = crypto.randomUUID(), variant = crypto.randomUUID();
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `p5b-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `p5b-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    const warehouse_id = crypto.randomUUID(), root = `WH-${shopId}-ROOT`;
    await trx('warehouses').insert({ warehouse_id, shop_id: shopId, name: 'Main', root_location_code: root, is_default: true, active: true });
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id, location_code: root, type: 'warehouse', active: true });
    for (const [location_code, zone_type] of [['DOCK-1', 'receive'], ['A-1', 'pick']]) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id, location_code, type: 'bin', zone_type, active: true });
    }
    await trx('products').insert({ lasyncro_product_id: product, shop_id: shopId, title: 'Mug', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: shopId, sku: `MUG-${unique}`, title: 'Blue', unit_cost: '1.00', status: 'active' });
    return row.id as number;
  });
  const setTier = (tier: 'starter' | 'core' | 'growth' | 'scale') => withTenant(shopId, (trx) => transitionShopSubscription({
    shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'p5b_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify',
  }, trx));
  await setTier('growth');
  const get = (url: string) => request(app).get(url).set('Authorization', `Bearer ${issueTestToken({ userId, shopId, tier: 'growth', roles: ['owner'] })}`);
  const live = async () => { const res = await get('/api/v1/wms/live-activity'); expect(res.status).toBe(200); return res.body; };
  const list = async () => { const res = await get('/api/v1/wms/stow-tasks'); expect(res.status).toBe(200); return res.body.stow_tasks as any[]; };
  const task = (extra: Record<string, unknown> = {}) => withTenant(shopId, async (trx) => {
    const [row] = await trx('stow_tasks').insert({ shop_id: shopId, lasyncro_variant_id: variant, quantity: 5, status: 'pending', trigger: 'return_restock', ...extra }).returning('stow_task_id');
    return row.stow_task_id as string;
  });
  /** A batch with one order per line: ordered, picked and packed quantities as the scans recorded them. */
  const batch = (status: string, lines: Array<{ ordered: number; picked: number; packed?: number; member?: boolean }>) => withTenant(shopId, async (trx) => {
    const now = new Date(), pick_batch_id = crypto.randomUUID();
    const sum = (key: 'ordered' | 'picked') => lines.reduce((n, l) => n + l[key], 0);
    await trx('pick_batches').insert({ pick_batch_id, shop_id: shopId, status, release_trigger: 'manual', max_line_items: 10, total_line_items: lines.length,
      total_units: sum('ordered'), units_picked: sum('picked'), units_packed: lines.reduce((n, l) => n + (l.packed ?? 0), 0), released_at: now });
    for (const line of lines) {
      const orderId = crypto.randomUUID(), lineId = crypto.randomUUID();
      await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, currency: 'USD', total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
      await trx('order_line_items').insert({ lasyncro_line_item_id: lineId, lasyncro_order_id: orderId, lasyncro_product_id: product, lasyncro_variant_id: variant, title: 'Mug', quantity: line.ordered, unit_price: '10.00', line_total: '10.00', created_at: now, updated_at: now });
      if (line.member !== false) await trx('pick_batch_orders').insert({ pick_batch_id, lasyncro_order_id: orderId, shop_id: shopId });
      await trx('pick_scan_log').insert({ shop_id: shopId, pick_batch_id, lasyncro_line_item_id: lineId, lasyncro_variant_id: variant, location_code: 'A-1', quantity_confirmed: line.picked, status: 'confirmed', scanned_by: userId, scanned_at: now });
      if (line.packed) await trx('pack_scan_log').insert({ shop_id: shopId, pick_batch_id, lasyncro_order_id: orderId, lasyncro_line_item_id: lineId, lasyncro_variant_id: variant, quantity_confirmed: line.packed, status: 'confirmed', scanned_by: userId, scanned_at: now });
    }
    return pick_batch_id;
  });
  return { shopId, variant, setTier, get, live, list, task, batch };
}

describe('stow', () => {
  it('B1 counts an unlocated task once, at no location, and moves it when it gets one', async () => {
    const s = await shop();
    const id = await s.task();
    expect((await s.live()).stowPressure).toMatchObject({ pending_count: 1, total_units: 5, by_location: [], unlocated: { tasks: 1, units: 5, stow_task_id: id } });
    await withTenant(s.shopId, (trx) => trx('stow_tasks').where({ stow_task_id: id }).update({ location_code: 'A-1' }));
    expect((await s.live()).stowPressure).toMatchObject({ pending_count: 1, total_units: 5, by_location: [{ location_code: 'A-1', pending_units: 5, pending_tasks: 1, stow_task_id: id }], unlocated: { tasks: 0, units: 0, stow_task_id: null } });
  });

  it('B2 keeps what stands at a dock apart from the work to stow it', async () => {
    const s = await shop();
    // Units at a dock come from a receipt: the supplier's order, the receiving job and its line.
    const line = await withTenant(s.shopId, async (trx) => {
      const one = async (table: string, row: Record<string, unknown>, key = 'id') => (await trx(table).insert({ shop_id: s.shopId, ...row }).returning(key))[0][key];
      const supplier_id = await one('suppliers', { name: 'Supplier', active: true });
      const po_id = await one('purchase_orders', { supplier_id, status: 'shipped' });
      const po_line_item_id = await one('purchase_order_line_items', { po_id, lasyncro_variant_id: s.variant, description: 'Mug', quantity_ordered: 5, quantity_received: 5 });
      const receive_job_id = await one('receive_jobs', { po_id, status: 'closed', total_variants: 1, total_units: 5 }, 'receive_job_id');
      return one('receive_job_lines', { receive_job_id, po_line_item_id, lasyncro_variant_id: s.variant, quantity_expected: 5, quantity_accepted: 5, inspection_complete: true }, 'receive_job_line_id');
    });
    await withTenant(s.shopId, (trx) => trx('inventory_units').insert(Array.from({ length: 5 }, (_, i) => ({
      receive_job_line_id: line, receive_sequence: i + 1, lasyncro_unit_id: `LSU-${crypto.randomBytes(6).toString('hex').toUpperCase()}`, shop_id: s.shopId, lasyncro_variant_id: s.variant, status: 'received', current_location_code: 'DOCK-1', received_at: new Date() }))));
    const without = await s.live();
    expect(without.receiveAtDock).toEqual([{ location_code: 'DOCK-1', units: 5 }]);
    expect(without.stowPressure).toMatchObject({ pending_count: 0, total_units: 0 });
    await s.task({ location_code: 'DOCK-1' });
    const both = await s.live();
    expect(both.receiveAtDock).toEqual([{ location_code: 'DOCK-1', units: 5 }]);
    expect(both.stowPressure).toMatchObject({ pending_count: 1, total_units: 5 });
  });

  it('B3a counts exactly the tasks the stow list offers, with the units still to place', async () => {
    const s = await shop();
    await s.task({ location_code: 'A-1' });
    await s.task({ location_code: 'A-1', status: 'in_progress', quantity_placed: 2 });
    await s.task({ location_code: 'A-1', status: 'completed' });
    await s.task({ location_code: 'A-1', trigger: 'inbound_stock' });
    const { stowPressure } = await s.live();
    expect(await s.list()).toHaveLength(2);
    expect(stowPressure).toMatchObject({ pending_count: 2, total_units: 8, by_location: [{ location_code: 'A-1', pending_tasks: 2, pending_units: 8, stow_task_id: null }] });
  });
});

describe('packing', () => {
  it('B3b awaiting pack is what was picked, not what the batch was built with', async () => {
    const s = await shop();
    await s.batch('pick_complete', [{ ordered: 10, picked: 8 }]);
    expect((await s.live()).awaitingPackUnits).toBe(8);
  });

  it('leaves out units of an order the floor work has taken out of the batch, and more than was ordered', async () => {
    const s = await shop();
    await s.batch('pick_complete', [{ ordered: 3, picked: 3 }, { ordered: 4, picked: 4, member: false }, { ordered: 1, picked: 2 }]);
    expect((await s.live()).awaitingPackUnits).toBe(4);
  });

  it('counts a batch in packing by what is picked and not yet packed', async () => {
    const s = await shop();
    await s.batch('packing', [{ ordered: 10, picked: 8, packed: 3 }]);
    const live = await s.live();
    expect(live.packingUnits).toBe(5);
    expect(live.awaitingPackUnits).toBe(0);
  });
});

describe('B8 plan and tenant', () => {
  it.each(['starter', 'core'] as const)('%s gets no live figures and keeps its stow list', async (tier) => {
    const s = await shop();
    await s.task();
    await s.setTier(tier);
    expect((await s.get('/api/v1/wms/live-activity')).status).toBe(403);
    expect(await s.list()).toHaveLength(1);
  });

  it('a second shop sees none of it', async () => {
    const [a, b] = [await shop(), await shop()];
    await a.task();
    await a.batch('pick_complete', [{ ordered: 2, picked: 2 }]);
    const live = await b.live();
    expect(live.stowPressure).toMatchObject({ pending_count: 0, total_units: 0, unlocated: { tasks: 0, units: 0 } });
    expect(live.awaitingPackUnits).toBe(0);
    expect(live.cancelledAwaitingPickup).toEqual({ total: 0, orders: [] });
  });
});
