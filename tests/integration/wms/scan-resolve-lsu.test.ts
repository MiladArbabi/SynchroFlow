import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(30000);

const PATH = '/api/v1/wms/scan/resolve';
const app = createApp();
const unitId = () => `LSU-${crypto.randomBytes(4).toString('hex')}`;

beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) {
    throw new Error('DISPOSABLE_TEST_CONTEXT_REQUIRED');
  }
  process.env.JWT_SECRET ||= 'test_jwt_secret';
});

async function fixture(denyStow = false) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction((trx) => createTenantShop(trx, `quick-lsu-${suffix}`));
  return withTenant(shopId, async (trx) => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@test.example`,
      password_hash: 'test', first_name: 'Employee', role: 'operator' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'operator' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id, phase: 'FT2',
      since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', allow_overage: true,
      billing_provider: 'stripe', stripe_customer_id: null });
    if (denyStow) await trx('shop_role_permissions').insert({
      shop_id: shopId, role: 'operator', action: 'wms:stow:confirm', granted: false,
    }).onConflict(['shop_id', 'action', 'role']).merge({ granted: false });

    const productId = crypto.randomUUID();
    const variantId = crypto.randomUUID();
    const root = `WH-${suffix}`;
    const warehouseId = crypto.randomUUID();
    const bin = `PICK-${suffix}`;
    const barcode = `SKU-${suffix}`;
    const image = denyStow ? null : 'https://example.test/variant.png';
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId,
      title: 'Lamp', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_variant_id: variantId, lasyncro_product_id: productId,
      title: 'Blue', sku: denyStow ? null : barcode, image_url: image, unit_cost: '5.00', status: 'active' });
    await trx('external_product_identity_map').insert({ id: crypto.randomUUID(), shop_id: shopId, lasyncro_variant_id: variantId,
      platform: 'shopify', external_product_id: suffix, external_variant_id: suffix, barcode });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId,
      root_location_code: root, name: 'Quick Scan warehouse', is_default: true });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: root, type: 'warehouse', active: true },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: bin, parent_location_code: root,
        type: 'bin', active: true, zone_type: 'pick' },
    ]);
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: 'Supplier', active: true }).returning('id');
    const receipt = async (location: string | null, withTask: boolean) => {
      const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id,
        status: 'shipped' }).returning('id');
      const [poLine] = await trx('purchase_order_line_items').insert({ shop_id: shopId, po_id: po.id,
        lasyncro_variant_id: variantId, description: 'Lamp', quantity_ordered: 1, quantity_received: 1 }).returning('id');
      const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id,
        status: 'closed', total_variants: 1, total_units: 1 }).returning('receive_job_id');
      const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id,
        po_line_item_id: poLine.id, lasyncro_variant_id: variantId, quantity_expected: 1, quantity_accepted: 1,
        inspection_complete: true }).returning('receive_job_line_id');
      const lsu = unitId();
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_unit_id: lsu, lasyncro_variant_id: variantId,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: 1, status: 'received', current_location_code: location });
      const task = withTask ? (await trx('stow_tasks').insert({ shop_id: shopId, lasyncro_variant_id: variantId,
        receive_job_line_id: line.receive_job_line_id, po_id: po.id, quantity: 1, location_code: bin,
        status: 'pending', trigger: 'inbound_stock' }).returning('stow_task_id'))[0] : null;
      return { lsu, jobId: job.receive_job_id, taskId: task?.stow_task_id };
    };
    const exact = await receipt(root, true);
    const unrelated = await receipt(null, false);

    const orderId = crypto.randomUUID();
    const invoice = `LSO-${suffix.slice(0, 8)}`;
    const externalOrderId = BigInt(`0x${suffix}`).toString();
    const now = new Date();
    await trx('orders').insert({ shop_id: shopId, lasyncro_order_id: orderId, wms_barcode: invoice,
      currency: 'USD', payment_state: 'paid', total_price: '5.00', subtotal_price: '5.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    await trx('external_order_identity_map').insert({ shop_id: shopId, lasyncro_order_id: orderId,
      platform: 'shopify', external_order_id: externalOrderId });
    return { shopId, productId, variantId, root, bin, barcode, image, invoice, orderId, userId: Number(user.id), externalOrderId,
      exact, unrelated, token: issueTestToken({ shopId, userId: Number(user.id), roles: ['operator'], tier: 'growth' }) };
  });
}

function expectResolved(response: request.Response) {
  expect({ status: response.status, error: response.body.error }).toEqual({ status: 200, error: undefined });
}

function scan(token: string, value: string, includeUnit = true) {
  return request(app).post(PATH).set('Authorization', `Bearer ${token}`)
    .send({ scanned_value: value, ...(includeUnit ? { include_unit: true } : {}) });
}

it('returns only exact tenant lineage, preserves missing fields and performs no inventory or custody writes', async () => {
  const shop = await fixture();
  const foreign = await fixture(true);
  const snapshot = () => withTenant(shop.shopId, async (trx) => Promise.all(
    ['inventory_units', 'inventory_movements', 'stow_tasks', 'pick_scan_log', 'pack_scan_log', 'pack_order_sessions']
      .map((table) => trx(table).where({ shop_id: shop.shopId }).select('*').orderByRaw('to_jsonb(??)::text', [table])),
  ));
  const before = await snapshot();
  const exact = await scan(shop.token, shop.exact.lsu).expect(expectResolved);
  expect(exact.body).toEqual({
    type: 'unit', lasyncro_unit_id: shop.exact.lsu, lasyncro_variant_id: shop.variantId,
    lasyncro_product_id: shop.productId, product_title: 'Lamp', variant_title: 'Blue', sku: shop.barcode,
    image_url: shop.image, status: 'received', current_location_code: shop.root,
    receive: { receive_job_id: shop.exact.jobId, status: 'closed' }, order: null,
    action: { type: 'stow', task_id: shop.exact.taskId },
  });
  const unrelated = await scan(shop.token, shop.unrelated.lsu).expect(expectResolved);
  expect(unrelated.body).toMatchObject({ current_location_code: null, action: null,
    receive: { receive_job_id: shop.unrelated.jobId } });
  const denied = await scan(foreign.token, foreign.exact.lsu).expect(expectResolved);
  expect(denied.body).toMatchObject({ image_url: null, sku: null, action: null });
  for (const miss of [foreign.exact.lsu, unitId()]) {
    const result = await scan(shop.token, miss).expect(404);
    expect(result.body.error).toBe('SCAN_NOT_RESOLVED');
  }
  expect(await snapshot()).toEqual(before);
});

it('preserves legacy product, location, invoice and external order responses with and without the opt-in', async () => {
  const shop = await fixture();
  await scan(shop.token, shop.exact.lsu, false).expect(404);
  for (const [value, type] of [[shop.barcode, 'product'], [shop.bin, 'location'],
    [shop.invoice, 'invoice_scan'], [shop.externalOrderId, 'order']]) {
    const legacy = await scan(shop.token, value, false).expect(expectResolved);
    const optedIn = await scan(shop.token, value).expect(expectResolved);
    expect(legacy.body.type).toBe(type);
    expect(optedIn.body).toEqual(legacy.body);
  }
});

it('offers Pack only for a picked unit with exact custody and an eligible order', async () => {
  const shop = await fixture();
  const batchId = crypto.randomUUID();
  await withTenant(shop.shopId, async (trx) => {
    const now = new Date();
    const lineId = crypto.randomUUID();
    const scanId = crypto.randomUUID();
    await trx('order_line_items').insert({ lasyncro_line_item_id: lineId, lasyncro_order_id: shop.orderId,
      lasyncro_product_id: shop.productId, lasyncro_variant_id: shop.variantId, title: 'Lamp', quantity: 1,
      unit_price: '5.00', line_total: '5.00', created_at: now, updated_at: now });
    await trx('pick_batches').insert({ pick_batch_id: batchId, shop_id: shop.shopId, status: 'pick_complete',
      release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: 1, released_at: now });
    await trx('pick_batch_orders').insert({ shop_id: shop.shopId, pick_batch_id: batchId, lasyncro_order_id: shop.orderId });
    await trx('order_warehouse_status').insert({ lasyncro_order_id: shop.orderId,
      pick_batch_id: batchId, status: 'picked', status_updated_at: now });
    await trx('pick_scan_log').insert({ scan_id: scanId, shop_id: shop.shopId, pick_batch_id: batchId,
      lasyncro_line_item_id: lineId, lasyncro_variant_id: shop.variantId, location_code: shop.bin,
      quantity_confirmed: 1, status: 'confirmed', scanned_by: shop.userId, scanned_at: now });
    await trx('pick_scan_unit_lineage').insert({ scan_id: scanId, shop_id: shop.shopId, lasyncro_unit_id: shop.exact.lsu });
    await trx('inventory_units').where({ shop_id: shop.shopId }).update({ status: 'picked', current_location_code: null });
  });
  const result = await scan(shop.token, shop.exact.lsu).expect(expectResolved);
  expect(result.body).toMatchObject({ status: 'picked',
    order: { lasyncro_order_id: shop.orderId, external_order_id: shop.externalOrderId, pick_batch_id: batchId },
    action: { type: 'pack', batch_id: batchId, order_id: shop.orderId } });
  const unrelated = await scan(shop.token, shop.unrelated.lsu).expect(expectResolved);
  expect(unrelated.body).toMatchObject({ status: 'picked', order: null, action: null });
});

// ── Scan Info custody authorization (SF-INTEGRATION-SCAN-INFO-UNIFICATION, Option A) ──
async function pickExact(shop: Awaited<ReturnType<typeof fixture>>) {
  const batchId = crypto.randomUUID();
  await withTenant(shop.shopId, async (trx) => {
    const now = new Date();
    const lineId = crypto.randomUUID();
    const scanId = crypto.randomUUID();
    await trx('order_line_items').insert({ lasyncro_line_item_id: lineId, lasyncro_order_id: shop.orderId,
      lasyncro_product_id: shop.productId, lasyncro_variant_id: shop.variantId, title: 'Lamp', quantity: 1,
      unit_price: '5.00', line_total: '5.00', created_at: now, updated_at: now });
    await trx('pick_batches').insert({ pick_batch_id: batchId, shop_id: shop.shopId, status: 'pick_complete',
      release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: 1, released_at: now });
    await trx('pick_batch_orders').insert({ shop_id: shop.shopId, pick_batch_id: batchId, lasyncro_order_id: shop.orderId });
    await trx('order_warehouse_status').insert({ lasyncro_order_id: shop.orderId,
      pick_batch_id: batchId, status: 'picked', status_updated_at: now });
    await trx('pick_scan_log').insert({ scan_id: scanId, shop_id: shop.shopId, pick_batch_id: batchId,
      lasyncro_line_item_id: lineId, lasyncro_variant_id: shop.variantId, location_code: shop.bin,
      quantity_confirmed: 1, status: 'confirmed', scanned_by: shop.userId, scanned_at: now });
    await trx('pick_scan_unit_lineage').insert({ scan_id: scanId, shop_id: shop.shopId, lasyncro_unit_id: shop.exact.lsu });
    await trx('inventory_units').where({ shop_id: shop.shopId, lasyncro_unit_id: shop.exact.lsu })
      .update({ status: 'picked', current_location_code: null });
  });
  return batchId;
}
async function asStarter(shop: Awaited<ReturnType<typeof fixture>>) {
  await withTenant(shop.shopId, (trx) => trx('shop_subscriptions').where({ shop_id: shop.shopId }).update({ tier: 'starter' }));
  // Token deliberately claims 'growth': custody must follow the authoritative DB decision, not the JWT tier.
  return issueTestToken({ shopId: shop.shopId, userId: shop.userId, roles: ['operator'], tier: 'growth' });
}
async function custodySnapshot(shopId: number) {
  return withTenant(shopId, async (trx) => {
    const out: Record<string, string[]> = {};
    for (const table of ['inventory_units', 'inventory_movements', 'inventory_truth', 'stow_tasks', 'pick_batches',
      'pack_order_sessions', 'receive_jobs', 'orders']) {
      out[table] = (await trx(table).where({ shop_id: shopId }).select('*')).map((r) => JSON.stringify(r)).sort();
    }
    return out;
  });
}
const scanInfo = (token: string, value: string) =>
  request(app).get('/api/v1/wms/scan-info').query({ scan: value }).set('Authorization', `Bearer ${token}`);
const identify = (token: string, value: string) =>
  request(app).post(PATH).set('Authorization', `Bearer ${token}`).send({ scanned_value: value, identify: true });
const lsuOf = (response: request.Response) => response.body.matches.find((m: { kind: string }) => m.kind === 'lsu');

it('C1 Starter Scan Info on a received LSU keeps identity/status/location but no receive custody identifiers', async () => {
  const shop = await fixture();
  const token = await asStarter(shop);
  const before = await custodySnapshot(shop.shopId);
  const out = await scanInfo(token, shop.exact.lsu);
  expect(out.status).toBe(200);
  expect(lsuOf(out).lsu).toEqual({ identity: shop.exact.lsu, status: 'received', location_code: shop.root, receive: null, order: null });
  expect(JSON.stringify(out.body)).not.toContain(shop.exact.jobId);
  expect(lsuOf(out)).not.toHaveProperty('action');
  // Existing capability denial: Starter still cannot reach the operations resolver.
  expect((await identify(token, shop.exact.lsu)).status).toBe(403);
  expect(await custodySnapshot(shop.shopId)).toEqual(before);
});

it('C2 Starter Scan Info on a picked LSU excludes order, external order and pick batch identifiers', async () => {
  const shop = await fixture();
  const batchId = await pickExact(shop);
  const token = await asStarter(shop);
  const before = await custodySnapshot(shop.shopId);
  const out = await scanInfo(token, shop.exact.lsu);
  expect(out.status).toBe(200);
  expect(lsuOf(out).lsu).toEqual({ identity: shop.exact.lsu, status: 'picked', location_code: null, receive: null, order: null });
  for (const id of [shop.orderId, shop.externalOrderId, batchId]) expect(JSON.stringify(out.body)).not.toContain(id);
  expect(await custodySnapshot(shop.shopId)).toEqual(before);
});

it('C3 authorized users get identical non-null custody through Scan Info and Quick Scan identify; Scan Info has no action', async () => {
  const shop = await fixture();
  const received = shop.unrelated.lsu;
  const batchId = await pickExact(shop);
  const before = await custodySnapshot(shop.shopId);
  for (const [lsu, expected] of [
    [received, { status: 'received', receive: { receive_job_id: shop.unrelated.jobId, status: 'closed' }, order: null }],
    [shop.exact.lsu, { status: 'picked', order: { lasyncro_order_id: shop.orderId, external_order_id: shop.externalOrderId, pick_batch_id: batchId } }],
  ] as const) {
    const viaInfo = await scanInfo(shop.token, lsu);
    const viaQuick = await identify(shop.token, lsu);
    expect({ info: viaInfo.status, quick: viaQuick.status }).toEqual({ info: 200, quick: 200 });
    expect(lsuOf(viaInfo).lsu).toMatchObject(expected);
    expect(lsuOf(viaInfo).lsu).toEqual(lsuOf(viaQuick).lsu);
    expect(lsuOf(viaInfo)).not.toHaveProperty('action');
  }
  expect(await custodySnapshot(shop.shopId)).toEqual(before);
});
