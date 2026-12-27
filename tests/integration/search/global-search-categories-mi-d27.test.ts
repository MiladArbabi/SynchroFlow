// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 1 — MI-D27 / MI-D21 (backend).
//
// Global Search category filtering happens at the backend SOURCE: a category
// queries only its own source, so the six-result cap is never applied to a
// merged list that was truncated before the category was chosen. Location
// discovery reuses existing location identities (code + barcode) and is
// permission-aware: the same warehouse.floor_planning + floor-planning:read
// gate as the spatial inspection destination it opens.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(30000);

const app = createApp();

type Role = 'owner' | 'admin' | 'operator';
type Tier = 'starter' | 'core' | 'growth';

beforeAll(() => { process.env.JWT_SECRET ||= 'test_jwt_secret'; });

async function fixture(tier: Tier) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `search-mi-d27-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const users: Partial<Record<Role, number>> = {};
  const warehouseId = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    for (const role of ['owner', 'operator'] as const) {
      const [user] = await trx('users').insert({
        shop_id: shopId, email: `${role}-${suffix}@test.example`,
        password_hash: 'not_a_real_hash', first_name: role, role,
      }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
      users[role] = Number(user.id);
    }
    await trx('user_lifecycle_snapshot').insert({
      shop_id: shopId, user_id: users.owner, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID(),
    });
    await trx('shop_subscriptions').insert({
      shop_id: shopId, tier, allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null,
    });
    await trx('warehouses').insert({
      shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: 'ROOT', is_default: true,
    });
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: warehouseId, location_code: 'ROOT', type: 'warehouse', active: true,
    });
  });
  const token = (role: Role) => issueTestToken({ shopId, userId: users[role] as number, tier, roles: [role] });
  return { shopId, warehouseId, token };
}

async function seedLocation(shopId: number, warehouseId: string, code: string, barcode: string | null = null) {
  await withTenant(shopId, (trx) => trx('warehouse_locations').insert({
    shop_id: shopId, warehouse_id: warehouseId, location_code: code, type: 'bin',
    parent_location_code: 'ROOT', barcode, active: true, zone_type: 'pick',
  }));
}

async function seedVariant(shopId: number, sku: string) {
  const productId = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('products').insert({
      lasyncro_product_id: productId, shop_id: shopId, title: 'Category widget', status: 'active', product_type: 'physical',
    });
    await trx('variants').insert({
      lasyncro_variant_id: crypto.randomUUID(), lasyncro_product_id: productId, shop_id: shopId,
      sku, title: sku, unit_cost: '1.00', status: 'active',
    });
  });
}

async function seedOrder(shopId: number, externalOrderId: string) {
  const orderId = crypto.randomUUID();
  const now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
      total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify', external_order_id: externalOrderId,
    });
  });
  return orderId;
}

async function seedBatch(shopId: number, status: 'pending' | 'pack_complete') {
  const id = crypto.randomUUID();
  await withTenant(shopId, (trx) => trx('pick_batches').insert({
    pick_batch_id: id, shop_id: shopId, status, release_trigger: 'manual',
    max_line_items: 50, total_line_items: 1, total_units: 1, released_by: null, released_at: new Date(),
  }));
  return id;
}

const search = (token: string, q: string, type?: string) =>
  request(app).get('/api/v1/search').query(type ? { q, type } : { q }).set('Authorization', `Bearer ${token}`);

describe('MI-D27 — Global Search category filtering at the source', () => {
  it('a category is filtered before the six-result cap, not after merged truncation', async () => {
    const { shopId, token } = await fixture('growth');
    // Seven Product prefix matches outrank one Order text match in All.
    for (let i = 1; i <= 7; i += 1) await seedVariant(shopId, `87731-${i}`);
    const orderId = await seedOrder(shopId, '9987731');

    const all = await search(token('owner'), '87731');
    expect(all.status).toBe(200);
    expect(all.body.results).toHaveLength(6);
    expect(all.body.results.every((r: { type: string }) => r.type === 'variant')).toBe(true);

    const orders = await search(token('owner'), '87731', 'order');
    expect(orders.status).toBe(200);
    expect(orders.body.results).toEqual([expect.objectContaining({ type: 'order', id: orderId })]);

    const products = await search(token('owner'), '87731', 'variant');
    expect(products.body.results).toHaveLength(6);
    expect(products.body.results.every((r: { type: string }) => r.type === 'variant')).toBe(true);
  });

  it('the Batches category returns active batches only', async () => {
    const { shopId, token } = await fixture('growth');
    const active = await seedBatch(shopId, 'pending');
    const done = await seedBatch(shopId, 'pack_complete');

    const activeRes = await search(token('owner'), active.slice(0, 8), 'batch');
    expect(activeRes.body.results).toEqual([expect.objectContaining({ type: 'batch', id: active })]);
    const doneRes = await search(token('owner'), done.slice(0, 8), 'batch');
    expect(doneRes.body.results).toEqual([]);
  });

  it('the Locations category resolves existing identities by code and barcode, tenant-scoped, without warehouse roots', async () => {
    const { shopId, warehouseId, token } = await fixture('growth');
    const other = await fixture('growth');
    await seedLocation(shopId, warehouseId, 'LOCQ1-A-01');
    await seedLocation(shopId, warehouseId, 'BIN-77', 'LOCQ1-SCAN');
    await seedLocation(other.shopId, other.warehouseId, 'LOCQ1-FOREIGN');

    const res = await search(token('owner'), 'LOCQ1', 'location');
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: { type: string; id: string }) => `${r.type}:${r.id}`).sort())
      .toEqual(['location:BIN-77', 'location:LOCQ1-A-01']);

    const exact = await search(token('owner'), 'LOCQ1-SCAN', 'location');
    expect(exact.body.results[0]).toEqual(expect.objectContaining({ type: 'location', id: 'BIN-77', match: 'exact' }));

    const root = await search(token('owner'), 'ROOT', 'location');
    expect(root.body.results).toEqual([]);

    const all = await search(token('owner'), 'LOCQ1-A');
    expect(all.body.results).toEqual([expect.objectContaining({ type: 'location', id: 'LOCQ1-A-01' })]);
  });

  it('location discovery is permission-aware: operators never see locations; owners do on every plan (PLAN-ACCESS-01 A2)', async () => {
    const growth = await fixture('growth');
    await seedLocation(growth.shopId, growth.warehouseId, 'LOCQ2-A-01');

    const operatorExplicit = await search(growth.token('operator'), 'LOCQ2', 'location');
    expect(operatorExplicit.status).toBe(403);
    const operatorAll = await search(growth.token('operator'), 'LOCQ2');
    expect(operatorAll.status).toBe(200);
    expect(operatorAll.body.results).toEqual([]);

    const basic = await fixture('starter');
    await seedLocation(basic.shopId, basic.warehouseId, 'LOCQ3-A-01');
    const basicExplicit = await search(basic.token('owner'), 'LOCQ3', 'location');
    expect(basicExplicit.status).toBe(200);
    expect(basicExplicit.body.results).toHaveLength(1);
    expect((await search(basic.token('operator'), 'LOCQ3', 'location')).status).toBe(403);

    const core = await fixture('core');
    await seedLocation(core.shopId, core.warehouseId, 'LOCQ4-A-01');
    const coreExplicit = await search(core.token('owner'), 'LOCQ4', 'location');
    expect(coreExplicit.status).toBe(200);
    expect(coreExplicit.body.results).toHaveLength(1);
  });
});
