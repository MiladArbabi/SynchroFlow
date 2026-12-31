// MAP-05 P5-B S4 — units in Problem Center that match a blocked order's shortage (B5, B8). Real routes, restricted role.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { evaluateInventoryConstraint } from 'api-src/services/constraints/evaluators/inventoryConstraintEvaluator';
import { projectOrderConstraints } from 'api-src/projections/orderConstraintProjection';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60_000);
const app = createApp();
afterAll(async () => { await db.destroy(); });
const URL = '/api/v1/wms/recoverable-shortages';
type Tier = 'starter' | 'core' | 'growth' | 'scale';

async function shop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const product = crypto.randomUUID(), variant = crypto.randomUUID();
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `p5bs4-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const user = (role: 'owner' | 'operator') => withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `p5bs4-${role}-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: role, role }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role });
    // One lifecycle row per shop.
    if (role === 'owner') await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    return row.id as number;
  });
  const userId = await user('owner');
  await withTenant(shopId, async (trx) => {
    const warehouse_id = crypto.randomUUID(), root = `WH-${shopId}-ROOT`;
    await trx('warehouses').insert({ warehouse_id, shop_id: shopId, name: 'Main', root_location_code: root, is_default: true, active: true });
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id, location_code: root, type: 'warehouse', active: true });
    for (const [location_code, zone_type] of [['A-1', 'pick'], ['PB-1', 'problem']]) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id, location_code, parent_location_code: root, type: 'bin', zone_type, active: true });
    }
    await trx('products').insert({ lasyncro_product_id: product, shop_id: shopId, title: 'Mug', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: shopId, sku: `MUG-${unique}`, title: 'Blue', unit_cost: '1.00', status: 'active' });
  });
  const setTier = (tier: Tier) => withTenant(shopId, (trx) => transitionShopSubscription({
    shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'p5b_s4_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify',
  }, trx));
  await setTier('growth');
  const token = (tier: Tier = 'growth', id = userId, role = 'owner') => issueTestToken({ userId: id, shopId, tier, roles: [role] });
  const read = (auth = token()) => request(app).get(URL).set('Authorization', `Bearer ${auth}`);
  const items = async () => { const res = await read(); expect(res.status).toBe(200); return res.body.items as any[]; };

  const order = (quantity: number, extra: Record<string, unknown> = {}) => withTenant(shopId, async (trx) => {
    const now = new Date(), orderId = crypto.randomUUID(), lineId = crypto.randomUUID();
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, aggregate_version: 1, payment_state: 'paid', currency: 'USD', total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
      shipping_name: 'Jane Doe', shipping_address1: '1 Street', shipping_city: 'London', shipping_zip: 'NW1 6XE', shipping_country_code: 'GB', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now, ...extra });
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: product, lasyncro_variant_id: variant, title: 'Mug', quantity, fulfilled_quantity: 0, unit_price: '10.00', line_total: '10.00', estimated_unit_cost: '1.00' });
    await trx('order_line_items').insert({ lasyncro_line_item_id: lineId, lasyncro_order_id: orderId, lasyncro_product_id: product, lasyncro_variant_id: variant, title: 'Mug', quantity, unit_price: '10.00', line_total: '10.00', created_at: now, updated_at: now });
    return { orderId, lineId };
  });
  const status = (orderId: string, value: string) => withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: value, status_updated_at: new Date(), created_at: new Date(), updated_at: new Date() });
  });
  /** An order the real constraint evaluator blocks for stock. */
  const blocked = async (quantity: number) => {
    const { orderId } = await order(quantity);
    await status(orderId, 'pending');
    await withTenant(shopId, async (trx) => {
      const found = await evaluateInventoryConstraint(trx, orderId, shopId);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await projectOrderConstraints(trx, orderId, shopId, 1, new Date(), found);
    });
    return orderId;
  };
  const stock = (quantity: number) => withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variant, location_code: 'A-1', on_hand_quantity: quantity, reserved_quantity: 0, committed_quantity: 0, available_quantity: quantity, last_evaluated_at: new Date() });
  });
  const task = (row: Record<string, unknown>) => withTenant(shopId, async (trx) => {
    const [made] = await trx('problem_center_tasks').insert({ shop_id: shopId, source: 'pick', status: 'open', lasyncro_variant_id: variant, quantity: 2, problem_bin_location: 'PB-1', ...row }).returning('problem_task_id');
    return made.problem_task_id as string;
  });
  /** Units of a cancelled order, picked and set aside. */
  const cancelledCase = async (quantity: number, extra: Record<string, unknown> = {}) => {
    const { orderId } = await order(quantity);
    await status(orderId, 'cancelled');
    return task({ exception_type: 'order_cancelled', source_exception_id: orderId, quantity, ...extra });
  };
  const resolve = (id: string, resolution_action: string) => request(app).post(`/api/v1/wms/problem-center/${id}/resolve`)
    .set('Authorization', `Bearer ${token()}`).send({ resolution_action, device_event_id: crypto.randomUUID() });
  /** Everything a read must leave alone. */
  const state = () => withTenant(shopId, async (trx) => JSON.stringify({
    truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy('location_code'),
    movements: await trx('inventory_movements').where({ shop_id: shopId }).count(),
    tasks: await trx('problem_center_tasks').where({ shop_id: shopId }).orderBy('problem_task_id'),
    stows: await trx('stow_tasks').where({ shop_id: shopId }).count(),
    constraints: await trx('order_constraints as c').join('orders as o', 'o.lasyncro_order_id', 'c.lasyncro_order_id').where('o.shop_id', shopId).orderBy('c.constraint_id').select('c.constraint_id', 'c.is_active'),
  }));
  return { shopId, variant, userId, user, setTier, token, read, items, order, blocked, stock, task, cancelledCase, resolve, state };
}

describe('B5 held stock is information, never available', () => {
  it('a) names the matching units and the shortage, and changes nothing', async () => {
    const s = await shop();
    await s.stock(1);
    await s.blocked(3);
    await s.cancelledCase(2);
    const before = await s.state();
    const res = await s.read();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ complete: true, items: [{ variant_id: s.variant, product_title: 'Mug', variant_title: 'Blue', sku: expect.stringMatching(/^MUG-/), short: 2, blocked_orders: 1, recoverable_units: 2 }] });
    expect(await s.state()).toBe(before);
  });

  it('partial recovery: the whole shortage stays beside the smaller number of units', async () => {
    const s = await shop();
    await s.blocked(5);
    await s.cancelledCase(2);
    expect(await s.items()).toMatchObject([{ short: 5, recoverable_units: 2 }]);
  });

  it('several cases add up once each', async () => {
    const s = await shop();
    await s.blocked(5);
    await s.cancelledCase(2);
    await s.cancelledCase(1, { status: 'investigating' });
    expect(await s.items()).toMatchObject([{ short: 5, recoverable_units: 3 }]);
  });

  it('b) shows nothing for a case the server would not re-stow', async () => {
    const s = await shop();
    await s.blocked(2);
    const { orderId } = await s.order(1);
    await s.task({ exception_type: 'quarantined_unit' });
    await s.task({ exception_type: 'item_missing' });
    await s.task({ exception_type: 'order_cancelled', source_exception_id: null });
    await s.task({ exception_type: 'order_cancelled', source_exception_id: crypto.randomUUID() });
    await s.task({ source: 'returns', exception_type: 'repackaging_required', source_exception_id: orderId });
    expect(await s.items()).toEqual([]);
  });

  it('an amended order counts only while Shopify removed its items', async () => {
    const s = await shop();
    await s.blocked(2);
    const kept = await s.order(1), removed = await s.order(1, { shopify_amendment_pending: JSON.stringify({ kind: 'cancelled_items' }) });
    await s.task({ exception_type: 'order_amended', source_exception_id: kept.lineId, quantity: 1 });
    expect(await s.items()).toEqual([]);
    await s.task({ exception_type: 'order_amended', source_exception_id: removed.lineId, quantity: 1 });
    expect(await s.items()).toMatchObject([{ recoverable_units: 1 }]);
  });

  it('c) after re-stow the units are one stow obligation and leave the figure; the order stays blocked', async () => {
    const s = await shop();
    const orderId = await s.blocked(2);
    const id = await s.cancelledCase(2);
    expect(await s.items()).toMatchObject([{ recoverable_units: 2 }]);
    expect((await s.resolve(id, 're_stow')).status).toBe(200);
    expect(await s.items()).toEqual([]);
    const stows = await withTenant(s.shopId, (trx) => trx('stow_tasks').where({ shop_id: s.shopId, source_task_id: id }).select('quantity', 'status'));
    expect(stows).toEqual([{ quantity: 2, status: 'pending' }]);
    const active = await withTenant(s.shopId, (trx) => trx('order_constraints').where({ lasyncro_order_id: orderId, is_active: true }).select('constraint_type'));
    expect(active).toEqual([{ constraint_type: 'inventory' }]);
  });

  it.each(['write_off', 'discard'])('%s takes the units out of the figure', async (action) => {
    const s = await shop();
    await s.blocked(4);
    const id = await s.cancelledCase(2);
    await s.cancelledCase(1);
    expect(await s.items()).toMatchObject([{ recoverable_units: 3 }]);
    expect((await s.resolve(id, action)).status).toBe(200);
    expect(await s.items()).toMatchObject([{ short: 4, recoverable_units: 1 }]);
  });

  it('d) two orders short the same item share one figure', async () => {
    const s = await shop();
    await s.blocked(2);
    await s.blocked(3);
    await s.cancelledCase(2);
    expect(await s.items()).toMatchObject([{ short: 5, blocked_orders: 2, recoverable_units: 2 }]);
  });

  it('nothing is short: held units are no recovery', async () => {
    const s = await shop();
    await s.cancelledCase(2);
    expect(await s.items()).toEqual([]);
  });

  it('an item the opening count has not reached has an unknown shortage, not a number', async () => {
    const s = await shop();
    await s.blocked(2);
    await s.cancelledCase(2);
    await withTenant(s.shopId, (trx) => trx('shop_wms_settings').insert({ shop_id: s.shopId, bootstrap_model: 'reconcile_opening_expectation_v2' }).onConflict('shop_id').merge(['bootstrap_model']));
    expect(await s.items()).toMatchObject([{ short: null, recoverable_units: 2 }]);
  });
});

describe('B8 plan, role, tenant', () => {
  it.each([['starter', 403], ['core', 403], ['growth', 200], ['scale', 200]] as const)('%s answers %i', async (tier, expected) => {
    const s = await shop();
    await s.blocked(2);
    await s.cancelledCase(2);
    await s.setTier(tier);
    const res = await s.read(s.token(tier));
    expect(res.status).toBe(expected);
    if (expected === 403) expect(res.body).not.toHaveProperty('items');
  });

  it('c) a downgrade closes the figure and leaves the resolution workflow', async () => {
    const s = await shop();
    await s.blocked(2);
    const id = await s.cancelledCase(2);
    expect(await s.items()).toHaveLength(1);
    await s.setTier('core');
    expect((await s.read(s.token('core'))).status).toBe(403);
    const core = await request(app).post(`/api/v1/wms/problem-center/${id}/resolve`).set('Authorization', `Bearer ${s.token('core')}`).send({ resolution_action: 're_stow' });
    expect(core.status).toBe(200);
  });

  it('d) an operator needs Problem Center access', async () => {
    const s = await shop();
    await s.blocked(2);
    await s.cancelledCase(2);
    const operator = await s.user('operator');
    expect((await s.read(s.token('growth', operator, 'operator'))).status).toBe(403);
    await withTenant(s.shopId, (trx) => trx('problem_center_access_grants').insert({ shop_id: s.shopId, user_id: operator, granted_by: s.userId }));
    const res = await s.read(s.token('growth', operator, 'operator'));
    expect(res.status).toBe(200);
    expect(res.body.items).toMatchObject([{ recoverable_units: 2 }]);
  });

  it('e) a second shop sees none of the first', async () => {
    const [first, second] = [await shop(), await shop()];
    await first.blocked(2);
    await first.cancelledCase(2);
    expect(await first.items()).toHaveLength(1);
    expect(await second.items()).toEqual([]);
  });
});
