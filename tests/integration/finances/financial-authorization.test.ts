// SF-INTEGRATION-FINANCIAL-AUTHORIZATION-IMPLEMENT-001 — owner-ratified financial authorization.
//
// Operators keep selling prices, order values/totals and operational product data.
// Owner/admin exclusively keep purchase/landed cost, margins, revenue analytics,
// profitability and cost editing. Two independent LOCKED actions:
//   finances:sensitive:read — sensitive financial reads (403 or server-side redaction)
//   products:cost:write     — product cost editing
// Saved shop_role_permissions rows cannot grant either action to an operator.
//
// Pattern: GH-1222 — real Express app, real disposable Postgres, real middleware,
// real tenant + memberships, authoritative tier via transitionShopSubscription.

import request from 'supertest';
import crypto from 'crypto';
import express from 'express';
import { createApp } from 'api-src/bootstrap/express';
import financesRoutes from 'api-src/api/finances/finances.routes';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { ACTION_ROLE_MAP, LOCKED_ACTIONS } from 'api-src/services/permissions/permissionPolicy';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);

const app = createApp();
// The finances router is not mounted by createApp() today (EXP-FINANCES-ORPHANED-139).
// Its guards are verified on the real router, mounted at its canonical path.
const financesApp = express();
financesApp.use(express.json());
financesApp.use('/api/v1/modules/finances', financesRoutes);
const appFor = (path: string) => (path.startsWith('/api/v1/modules/finances') ? financesApp : app);

type Role = 'owner' | 'admin' | 'operator';
const ROLES: Role[] = ['owner', 'admin', 'operator'];
const READ = 'finances:sensitive:read';
const WRITE = 'products:cost:write';

let SHOP_ID: number;
const USERS = {} as Record<Role, number>;
const BARCODE = `FA-${crypto.randomBytes(5).toString('hex')}`;
let PRODUCT_ID: string;
let COSTED_VARIANT: string;
let MISSING_COST_VARIANT: string;
let ORDER_ID: string;

const as = (role: Role) => ({
  Authorization: `Bearer ${issueTestToken({ userId: USERS[role], shopId: SHOP_ID, tier: 'scale', roles: [role] })}`,
});

async function variantCost(id: string): Promise<string | null> {
  const row = await withTenant(SHOP_ID, (trx) =>
    trx('variants').where({ shop_id: SHOP_ID, lasyncro_variant_id: id }).first('unit_cost'));
  return row?.unit_cost ?? null;
}

beforeAll(async () => {
  const unique = crypto.randomBytes(6).toString('hex');
  SHOP_ID = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `fin-auth-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  for (const role of ROLES) {
    USERS[role] = await withTenant(SHOP_ID, async (trx) => {
      const [row] = await trx('users').insert({
        shop_id: SHOP_ID, email: `fin-auth-${role}-${unique}@test.example`,
        password_hash: 'not_a_real_hash', first_name: role, role,
      }).returning('id');
      await trx('shop_memberships').insert({ shop_id: SHOP_ID, user_id: row.id, role, revoked_at: null });
      return Number(row.id);
    });
  }
  PRODUCT_ID = crypto.randomUUID();
  COSTED_VARIANT = crypto.randomUUID();
  MISSING_COST_VARIANT = crypto.randomUUID();
  ORDER_ID = crypto.randomUUID();
  await withTenant(SHOP_ID, async (trx) => {
    await trx('user_lifecycle_snapshot').insert({
      shop_id: SHOP_ID, user_id: USERS.owner, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID(),
    });
    await transitionShopSubscription({
      shopId: SHOP_ID, to: { tier: 'scale', status: 'active', billingProvider: 'shopify' },
      source: 'financial_authorization_test', reason: 'test_tier_fixture',
      actorType: 'shopify', actingProvider: 'shopify',
    }, trx);
    await trx('products').insert({ shop_id: SHOP_ID, lasyncro_product_id: PRODUCT_ID, title: 'Fin product', status: 'active', product_type: 'physical' });
    await trx('variants').insert([
      { shop_id: SHOP_ID, lasyncro_product_id: PRODUCT_ID, lasyncro_variant_id: COSTED_VARIANT, sku: `${BARCODE}-SKU`, barcode: BARCODE, title: 'Costed', unit_cost: '7.50', status: 'active' },
      { shop_id: SHOP_ID, lasyncro_product_id: PRODUCT_ID, lasyncro_variant_id: MISSING_COST_VARIANT, sku: `${BARCODE}-NOCOST`, title: 'Missing cost', unit_cost: '0', status: 'active' },
    ]);
    await trx('external_product_identity_map').insert({
      id: crypto.randomUUID(), lasyncro_variant_id: COSTED_VARIANT, shop_id: SHOP_ID, platform: 'shopify',
      external_product_id: `ext-${unique}`, external_variant_id: `extv-${unique}`, barcode: BARCODE,
    });
    const now = new Date();
    await trx('orders').insert({
      lasyncro_order_id: ORDER_ID, shop_id: SHOP_ID, payment_state: 'paid', currency: 'USD',
      total_price: '100.00', subtotal_price: '90.00', total_tax: '10.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
    });
    await trx('order_line_items').insert({
      lasyncro_line_item_id: crypto.randomUUID(), lasyncro_order_id: ORDER_ID,
      lasyncro_product_id: PRODUCT_ID, lasyncro_variant_id: COSTED_VARIANT, sku: `${BARCODE}-SKU`,
      title: 'Fin line', quantity: 3, unit_price: '30.00', line_total: '90.00', created_at: now, updated_at: now,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx.raw(`SET LOCAL "synchroflow.reconciliation" = 'true'`);
    await trx('order_margin_snapshot').insert({
      lasyncro_order_id: ORDER_ID, aggregate_version: 1, shop_id: SHOP_ID,
      gross_revenue: '100.00', estimated_cost: '22.50', gross_margin: '77.50', margin_pct: '0.775',
    });
    await trx('order_constraints').insert({
      constraint_id: crypto.randomUUID(), lasyncro_order_id: ORDER_ID, constraint_type: 'operational',
      block_type: 'operational_block', started_at: now, is_active: true, write_source: 'financial-authorization-g8',
    });
  });
});

afterAll(async () => {
  await db.destroy();
});

describe('policy: two independent LOCKED owner/admin actions', () => {
  it('P1 both actions exist, default to owner/admin and are LOCKED', () => {
    expect(ACTION_ROLE_MAP[READ]).toEqual(['owner', 'admin']);
    expect(ACTION_ROLE_MAP[WRITE]).toEqual(['owner', 'admin']);
    expect(LOCKED_ACTIONS.has(READ)).toBe(true);
    expect(LOCKED_ACTIONS.has(WRITE)).toBe(true);
  });
});

const SENSITIVE_READS: Array<[string, () => string]> = [
  ['finances ft2', () => '/api/v1/modules/finances/ft2'],
  ['finances epistemic', () => '/api/v1/modules/finances/epistemic?from=2026-11-01&to=2026-12-01'],
  ['finances margin', () => '/api/v1/modules/finances/margin'],
  ['finances margin sku', () => '/api/v1/modules/finances/margin/sku'],
  ['finances margin trend', () => '/api/v1/modules/finances/margin/trend'],
  ['finances intelligence', () => '/api/v1/modules/finances/intelligence'],
  ['order profitability', () => `/api/v1/orders/${ORDER_ID}/profitability`],
  ['variant cost list', () => '/api/v1/modules/products/variants/costs'],
];

describe('G3/G4/G5: sensitive financial reads are owner/admin only', () => {
  it.each(SENSITIVE_READS)('R1 operator is refused %s with 403 ACTION_FORBIDDEN', async (_label, path) => {
    const res = await request(appFor(path())).get(path()).set(as('operator'));
    expect({ status: res.status, error: res.body?.error, action: res.body?.action })
      .toEqual({ status: 403, error: 'ACTION_FORBIDDEN', action: READ });
  });

  it.each(SENSITIVE_READS)('R2 owner and admin are admitted to %s', async (_label, path) => {
    for (const role of ['owner', 'admin'] as const) {
      const res = await request(appFor(path())).get(path()).set(as(role));
      expect({ role, status: res.status }).toEqual({ role, status: 200 });
    }
  });

  it('R0 production app does not mount the finances router (unreachable today)', async () => {
    const res = await request(app).get('/api/v1/modules/finances/margin').set(as('owner'));
    expect(res.status).toBe(404);
  });

  it('R3 owner profitability still carries the margin', async () => {
    const res = await request(app).get(`/api/v1/orders/${ORDER_ID}/profitability`).set(as('owner'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ revenue: 100, margin: 77.5 });
  });
});

describe('G3: product cost editing is owner/admin only, with no mutation on refusal', () => {
  it('W1 operator PATCH cost -> 403 products:cost:write and the cost is unchanged', async () => {
    const before = await variantCost(COSTED_VARIANT);
    const res = await request(app).patch(`/api/v1/modules/products/variants/${COSTED_VARIANT}/cost`)
      .set(as('operator')).send({ unit_cost: 1.25 });
    expect({ status: res.status, error: res.body?.error, action: res.body?.action })
      .toEqual({ status: 403, error: 'ACTION_FORBIDDEN', action: WRITE });
    expect(await variantCost(COSTED_VARIANT)).toBe(before);
  });

  it('W2 operator bulk cost upload -> 403 products:cost:write and costs are unchanged', async () => {
    const before = [await variantCost(COSTED_VARIANT), await variantCost(MISSING_COST_VARIANT)];
    const res = await request(app).post('/api/v1/modules/products/variants/costs/bulk')
      .set(as('operator')).send({ rows: [{ sku: `${BARCODE}-SKU`, unit_cost: 2 }, { sku: `${BARCODE}-NOCOST`, unit_cost: 3 }] });
    expect({ status: res.status, error: res.body?.error, action: res.body?.action })
      .toEqual({ status: 403, error: 'ACTION_FORBIDDEN', action: WRITE });
    expect([await variantCost(COSTED_VARIANT), await variantCost(MISSING_COST_VARIANT)]).toEqual(before);
  });

  it('W3 admin enters a previously missing cost', async () => {
    const res = await request(app).patch(`/api/v1/modules/products/variants/${MISSING_COST_VARIANT}/cost`)
      .set(as('admin')).send({ unit_cost: 4.2 });
    expect(res.status).toBe(200);
    expect(Number(await variantCost(MISSING_COST_VARIANT))).toBe(4.2);
  });
});

describe('G1/G2/G7: operational reads stay available with financial fields redacted', () => {
  it('S1 operator scan resolves the product without unit_cost; owner sees unit_cost', async () => {
    const op = await request(app).post('/api/v1/wms/scan/resolve').set(as('operator')).send({ scanned_value: BARCODE });
    expect(op.status).toBe(200);
    expect(op.body).toMatchObject({ type: 'product', sku: `${BARCODE}-SKU` });
    expect(op.body).not.toHaveProperty('unit_cost');
    const owner = await request(app).post('/api/v1/wms/scan/resolve').set(as('owner')).send({ scanned_value: BARCODE });
    expect(owner.status).toBe(200);
    expect(Number(owner.body.unit_cost)).toBe(7.5);
  });

  it('S2 operator catalog keeps items but omits unit_cost and cost_state; owner keeps both', async () => {
    for (const path of ['/api/v1/modules/products/items', '/api/v1/modules/products/catalog']) {
      const op = await request(app).get(path).set(as('operator'));
      expect(op.status).toBe(200);
      const row = op.body.variants.find((v: { lasyncro_variant_id: string }) => v.lasyncro_variant_id === COSTED_VARIANT);
      expect(row).toMatchObject({ sku: `${BARCODE}-SKU`, product_title: 'Fin product', barcode: BARCODE });
      expect(row).not.toHaveProperty('unit_cost');
      expect(row).not.toHaveProperty('cost_state');
      const owner = await request(app).get(path).set(as('owner'));
      const ownerRow = owner.body.variants.find((v: { lasyncro_variant_id: string }) => v.lasyncro_variant_id === COSTED_VARIANT);
      expect(ownerRow).toMatchObject({ unit_cost: 7.5, cost_state: 'present' });
    }
  });

  it('S3 operator summary returns finances: null for operators and keeps operational data', async () => {
    const op = await request(app).get('/api/v1/modules/products/operator-summary').set(as('operator'));
    expect(op.status).toBe(200);
    expect(op.body.finances).toBeNull();
    expect(JSON.stringify(op.body)).not.toMatch(/margin|unit_cost/);
    const owner = await request(app).get('/api/v1/modules/products/operator-summary').set(as('owner'));
    expect(owner.status).toBe(200);
    expect(owner.body.finances).not.toBeNull();
    expect(JSON.stringify(owner.body.finances)).toMatch(/margin/);
    expect(Object.keys(op.body).sort()).toEqual(Object.keys(owner.body).sort());
  });

  it('G8 constrained orders redact margin for operators and keep operational order data', async () => {
    const pick = (body: any) => body.data.find((r: { order_id: string }) => r.order_id === ORDER_ID);
    const op = await request(app).get('/api/v1/orders/constrained').set(as('operator'));
    expect(op.status).toBe(200);
    const opRow = pick(op.body);
    expect(opRow).toBeDefined();
    expect(opRow).toMatchObject({ gross_margin: null, margin_pct: null, constraint_type: 'operational' });
    expect(Number(opRow.revenue)).toBe(100);
    for (const role of ['owner', 'admin'] as const) {
      const full = await request(app).get('/api/v1/orders/constrained').set(as(role));
      expect(full.status).toBe(200);
      const row = pick(full.body);
      expect(Number(row.gross_margin)).toBe(77.5);
      expect(Number(row.margin_pct)).toBe(0.775);
      expect(Object.keys(row).sort()).toEqual(Object.keys(opRow).sort());
    }
  });

  it('D1 dead capital and inventory value (unit_cost valuations) are null for operators', async () => {
    const op = await request(app).get('/api/v1/modules/products/operator-summary').set(as('operator'));
    const owner = await request(app).get('/api/v1/modules/products/operator-summary').set(as('owner'));
    expect(op.status).toBe(200);
    expect(owner.status).toBe(200);
    expect(owner.body.demand).not.toBeNull();
    expect(typeof owner.body.demand.dead_capital_value).toBe('number');
    expect(typeof owner.body.demand.total_inventory_value).toBe('number');
    expect(op.body.demand).toMatchObject({ dead_capital_value: null, total_inventory_value: null });
    expect(op.body.demand.reorder_now).toEqual(owner.body.demand.reorder_now);
    expect(op.body.demand.stockout_count).toEqual(owner.body.demand.stockout_count);
  });

  it('D2 demand redacts unit_cost and total_inventory_value for operators and keeps planning signals', async () => {
    // Demand counts stock only at an active pickable location.
    await withTenant(SHOP_ID, async (trx) => {
      const warehouseId = crypto.randomUUID();
      const root = `WH-${SHOP_ID}-FA`;
      await trx('warehouses').insert({ shop_id: SHOP_ID, warehouse_id: warehouseId, name: 'FA', root_location_code: root, is_default: true, active: true });
      await trx('warehouse_locations').insert([
        { shop_id: SHOP_ID, warehouse_id: warehouseId, location_code: root, type: 'warehouse', parent_location_code: null, zone_type: null, active: true },
        { shop_id: SHOP_ID, warehouse_id: warehouseId, location_code: 'FA-A', type: 'bin', parent_location_code: root, zone_type: 'pick', active: true },
      ]);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').insert({ shop_id: SHOP_ID, lasyncro_variant_id: COSTED_VARIANT, location_code: 'FA-A', on_hand_quantity: 4, reserved_quantity: 0, committed_quantity: 0, available_quantity: 4, last_evaluated_at: new Date() });
    });
    const op = await request(app).get('/api/v1/modules/demand').set(as('operator'));
    expect(op.status).toBe(200);
    expect(op.body.variants.length).toBeGreaterThan(0);
    expect(op.body.summary.total_inventory_value).toBeNull();
    for (const v of op.body.variants) expect(v.unit_cost).toBeNull();
    for (const role of ['owner', 'admin'] as const) {
      const full = await request(app).get('/api/v1/modules/demand').set(as(role));
      expect(full.status).toBe(200);
      const costed = full.body.variants.find((v: { lasyncro_variant_id: string }) => v.lasyncro_variant_id === COSTED_VARIANT);
      expect(costed.unit_cost).toBe(7.5);
      expect(full.body.summary.total_inventory_value).toBe(30);
      const strip = (b: any) => ({ ...b, computed_at: undefined, variants: b.variants.map((v: any) => ({ ...v, unit_cost: null })), summary: { ...b.summary, total_inventory_value: null } });
      expect(strip(full.body)).toEqual({ ...op.body, computed_at: undefined });
    }
  });

  it('A1 stock reorder alert revenue_impact (cost x qty) is null for operators; other alerts and owner values intact', async () => {
    const reorderKey = `demand:stockout_risk:${COSTED_VARIANT}:fa`;
    const slaKey = `fa:sla:${ORDER_ID}`;
    await withTenant(SHOP_ID, (trx) => trx('alerts').insert([
      { shop_id: SHOP_ID, alert_key: reorderKey, source: 'demand', alert_type: 'stockout_risk', severity: 'critical',
        title: 'Reorder', message: 'Reorder soon', entity_id: COSTED_VARIANT, entity_type: 'variant', revenue_impact: '75.00',
        is_active: true, category: 'stock_reorder', audience: 'all' },
      { shop_id: SHOP_ID, alert_key: slaKey, source: 'orders', alert_type: 'sla_breach', severity: 'warning',
        title: 'SLA', message: 'SLA risk', entity_id: ORDER_ID, entity_type: 'order', revenue_impact: '40.00',
        is_active: true, category: 'fulfillment', audience: 'all' },
    ]));
    const pick = (body: any, key: string) => body.data.find((a: { alert_key: string }) => a.alert_key === key);
    const op = await request(app).get('/api/v1/alerts').set(as('operator'));
    expect(op.status).toBe(200);
    expect(pick(op.body, reorderKey)).toMatchObject({ revenue_impact: null, title: 'Reorder', message: 'Reorder soon' });
    expect(Number(pick(op.body, slaKey).revenue_impact)).toBe(40);
    for (const role of ['owner', 'admin'] as const) {
      const full = await request(app).get('/api/v1/alerts').set(as(role));
      expect(Number(pick(full.body, reorderKey).revenue_impact)).toBe(75);
    }
  });

  it('S4 G6 unchanged: operator order details keep selling prices and order totals', async () => {
    const op = await request(app).get(`/api/v1/orders/${ORDER_ID}`).set(as('operator'));
    const owner = await request(app).get(`/api/v1/orders/${ORDER_ID}`).set(as('owner'));
    expect(op.status).toBe(200);
    expect(op.body).toMatchObject({ total: '100.00', subtotal: '90.00', tax: '10.00' });
    expect(op.body.lineItems[0]).toMatchObject({ unit_price: '30.00', line_total: '90.00' });
    expect({ total: op.body.total, lineItems: op.body.lineItems })
      .toEqual({ total: owner.body.total, lineItems: owner.body.lineItems });
  });
});

describe('LOCKED: saved permission settings cannot grant operators either action', () => {
  it('L1 persisted operator grants are ignored for reads and cost writes', async () => {
    await withTenant(SHOP_ID, (trx) => trx('shop_role_permissions').insert([
      { shop_id: SHOP_ID, action: READ, role: 'operator', granted: true, locked: false, updated_at: new Date() },
      { shop_id: SHOP_ID, action: WRITE, role: 'operator', granted: true, locked: false, updated_at: new Date() },
    ]).onConflict(['shop_id', 'action', 'role']).merge(['granted', 'locked', 'updated_at']));
    const read = await request(financesApp).get('/api/v1/modules/finances/margin').set(as('operator'));
    expect({ status: read.status, action: read.body?.action }).toEqual({ status: 403, action: READ });
    const before = await variantCost(COSTED_VARIANT);
    const write = await request(app).patch(`/api/v1/modules/products/variants/${COSTED_VARIANT}/cost`)
      .set(as('operator')).send({ unit_cost: 9.99 });
    expect({ status: write.status, action: write.body?.action }).toEqual({ status: 403, action: WRITE });
    expect(await variantCost(COSTED_VARIANT)).toBe(before);
    const scan = await request(app).post('/api/v1/wms/scan/resolve').set(as('operator')).send({ scanned_value: BARCODE });
    expect(scan.status).toBe(200);
    expect(scan.body).not.toHaveProperty('unit_cost');
  });

  it('L2 read and write remain independent route requirements', async () => {
    const read = await request(app).get('/api/v1/modules/products/variants/costs').set(as('operator'));
    const write = await request(app).patch(`/api/v1/modules/products/variants/${COSTED_VARIANT}/cost`)
      .set(as('operator')).send({ unit_cost: 1 });
    expect([read.body?.action, write.body?.action]).toEqual([READ, WRITE]);
  });
});
