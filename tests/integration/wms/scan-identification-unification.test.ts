// SF-INTEGRATION-SCAN-INFO-UNIFICATION — one identification service behind
// GET /wms/scan-info and POST /wms/scan/resolve. Legacy (mobile) resolve
// shape and precedence are unchanged; identify:true is the web opt-in.
// Disposable PostgreSQL harness only.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
beforeAll(() => {
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.JWT_SECRET ||= 'test_jwt_secret';
});
afterAll(async () => { await db.destroy(); });

async function fixture(role = 'owner') {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => { const id = await createTenantShop(trx, `scanuni-${suffix}`); await setTenantContext(trx, id); return id; });
  const productId = crypto.randomUUID(), variantId = crypto.randomUUID(), warehouseId = crypto.randomUUID(), orderId = crypto.randomUUID();
  const root = `WH-${shopId}-ROOT`, barcode = `EAN-${suffix}`, alias = `PRINT-${suffix}`, lsu = `LSU-${suffix}`, externalOrderId = String(BigInt('0x' + suffix) % 9000000000000n + 1000000000000n);
  const { userId, invoice } = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `scanuni-${suffix}@test.invalid`, password_hash: 'test', role }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'core', billing_provider: 'shopify' }).onConflict('shop_id').merge({ tier: 'core' });
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId, title: 'Widget', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_product_id: productId, lasyncro_variant_id: variantId, title: 'Blue', sku: `SKU-${suffix}`, barcode, unit_cost: 99, status: 'active' });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: root, is_default: true, active: true });
    for (const code of [root, 'A']) await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId, location_code: code, type: code === root ? 'warehouse' : 'bin', parent_location_code: code === root ? null : root, zone_type: code === root ? null : 'pick', active: true });
    await trx('barcode_print_jobs').insert({ shop_id: shopId, lasyncro_variant_id: variantId, quantity: 1, barcode_value: alias, status: 'pending', created_by: user.id });
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: 'Scan supplier', active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id, status: 'shipped' }).returning('id');
    const [poLine] = await trx('purchase_order_line_items').insert({ shop_id: shopId, po_id: po.id, lasyncro_variant_id: variantId, description: 'Widget', quantity_ordered: 1, quantity_received: 1 }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id, status: 'closed', total_variants: 1, total_units: 1 }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id, po_line_item_id: poLine.id, lasyncro_variant_id: variantId, quantity_expected: 1, quantity_accepted: 1, inspection_complete: true }).returning('receive_job_line_id');
    await trx('inventory_units').insert({ shop_id: shopId, lasyncro_variant_id: variantId, lasyncro_unit_id: lsu, receive_job_line_id: line.receive_job_line_id, receive_sequence: 1, status: 'stowed', current_location_code: 'A' });
    const now = new Date();
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD', total_price: '40.00', subtotal_price: '40.00', total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    await trx('external_order_identity_map').insert({ lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify', external_order_id: externalOrderId });
    let row = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).first('wms_barcode');
    if (!row?.wms_barcode) {
      await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).update({ wms_barcode: `LSO-${suffix.slice(0, 8).toUpperCase()}` });
      row = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).first('wms_barcode');
    }
    return { userId: Number(user.id), invoice: row.wms_barcode as string };
  });
  const token = issueTestToken({ shopId, userId, tier: 'core', roles: [role] });
  return { shopId, userId, variantId, orderId, barcode, alias, lsu, externalOrderId, invoice, token };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const resolve = (f: Fixture, body: Record<string, unknown>) =>
  request(app).post('/api/v1/wms/scan/resolve').set('Authorization', `Bearer ${f.token}`).send(body);
const info = (f: Fixture, scan: string) =>
  request(app).get('/api/v1/wms/scan-info').query({ scan }).set('Authorization', `Bearer ${f.token}`);

async function state(f: Fixture) {
  return withTenant(f.shopId, async trx => {
    const out: Record<string, string[]> = {};
    for (const table of ['inventory_truth', 'inventory_units', 'inventory_movements', 'stow_tasks', 'orders', 'barcode_print_jobs', 'pick_batches', 'pack_order_sessions', 'alerts']) {
      out[table] = (await trx(table).where({ shop_id: f.shopId }).select('*')).map(r => JSON.stringify(r)).sort();
    }
    return out;
  });
}

describe('legacy POST /scan/resolve (mobile) contract and precedence are unchanged', () => {
  it('L1 location, product, invoice, order and opt-in unit keep their legacy shapes', async () => {
    const f = await fixture('owner');
    const before = await state(f);
    const location = await resolve(f, { scanned_value: 'A' });
    expect(location.status).toBe(200);
    expect(location.body).toMatchObject({ type: 'location', location_code: 'A' });
    const product = await resolve(f, { scanned_value: f.alias });
    expect(product.body).toMatchObject({ type: 'product', lasyncro_variant_id: f.variantId, unit_cost: '99.00' });
    const invoice = await resolve(f, { scanned_value: f.invoice });
    expect(invoice.body).toMatchObject({ type: 'invoice_scan', lasyncro_order_id: f.orderId, external_order_id: f.externalOrderId });
    const order = await resolve(f, { scanned_value: f.externalOrderId });
    expect(order.body).toMatchObject({ type: 'order', lasyncro_order_id: f.orderId, external_order_id: f.externalOrderId });
    const unit = await resolve(f, { scanned_value: f.lsu, include_unit: true });
    expect(unit.body).toMatchObject({ type: 'unit', lasyncro_unit_id: f.lsu, lasyncro_variant_id: f.variantId, status: 'stowed', current_location_code: 'A', receive: null, order: null, action: null });
    // Catalog-only identifiers stay out of the legacy precedence (mobile parity).
    expect((await resolve(f, { scanned_value: f.barcode })).status).toBe(404);
    expect((await resolve(f, { scanned_value: f.lsu })).status).toBe(404);
    expect(await state(f)).toEqual(before);
  });

  it('L2 operator legacy product resolution never carries purchase cost', async () => {
    const f = await fixture('operator');
    const product = await resolve(f, { scanned_value: f.alias });
    expect(product.body.type).toBe('product');
    expect(product.body).not.toHaveProperty('unit_cost');
  });
  it('L3 legacy product matching keeps HEAD semantics: invoice-label print jobs, identity row before print job', async () => {
    const f = await fixture('owner');
    const invoiceLabel = `INVLBL-${f.lsu}`, nullMapped = `MAPPED-${f.lsu}`, otherVariant = crypto.randomUUID();
    await withTenant(f.shopId, async trx => {
      // An invoice-label print job carrying a variant still resolves as that product for mobile.
      await trx('barcode_print_jobs').insert({ shop_id: f.shopId, lasyncro_variant_id: f.variantId, quantity: 1, barcode_value: invoiceLabel, label_type: 'invoice', status: 'pending', created_by: f.userId });
      // nullMapped: external identity row -> variant A, print job -> variant B. HEAD never consults print
      // jobs once an identity row matches. (A null-variant identity row is schema-impossible: NOT NULL FK.)
      const { lasyncro_product_id } = await trx('variants').where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId }).first('lasyncro_product_id');
      await trx('variants').insert({ shop_id: f.shopId, lasyncro_product_id, lasyncro_variant_id: otherVariant, title: 'Red', sku: `SKU-R-${f.lsu}`, unit_cost: 1, status: 'active' });
      await trx('external_product_identity_map').insert({ id: crypto.randomUUID(), shop_id: f.shopId, lasyncro_variant_id: f.variantId, platform: 'shopify', external_product_id: `P-${f.lsu}`, barcode: nullMapped });
      await trx('barcode_print_jobs').insert({ shop_id: f.shopId, lasyncro_variant_id: otherVariant, quantity: 1, barcode_value: nullMapped, status: 'pending', created_by: f.userId });
    });
    const before = await state(f);
    expect((await resolve(f, { scanned_value: invoiceLabel })).body).toMatchObject({ type: 'product', lasyncro_variant_id: f.variantId });
    expect((await resolve(f, { scanned_value: nullMapped })).body).toMatchObject({ type: 'product', lasyncro_variant_id: f.variantId });
    expect(await state(f)).toEqual(before);
    // Web identification keeps invoice labels out of the product namespace.
    expect((await resolve(f, { scanned_value: invoiceLabel, identify: true })).body.matches.filter((m: { kind: string }) => m.kind === 'product')).toHaveLength(0);
  });
});

describe('shared identification: web opt-in and Scan Info', () => {
  it('I1 identify:true returns every match with explicit kinds; LSU carries its authorized action only there', async () => {
    const f = await fixture('owner');
    const before = await state(f);
    const lsu = await resolve(f, { scanned_value: f.lsu, identify: true });
    expect(lsu.status).toBe(200);
    expect(lsu.body.status).toBe('found');
    expect(lsu.body.matches[0]).toMatchObject({ kind: 'lsu', variant_id: f.variantId, lsu: { identity: f.lsu, status: 'stowed', location_code: 'A', receive: null, order: null }, action: null });
    const viaInfo = await info(f, f.lsu);
    // Same authorized LSU information through both entry points; Scan Info carries no action.
    expect(viaInfo.body.matches[0].lsu).toEqual(lsu.body.matches[0].lsu);
    expect(viaInfo.body.matches[0].lsu).toEqual({ identity: f.lsu, status: 'stowed', location_code: 'A', receive: null, order: null });
    expect(viaInfo.body.matches[0]).not.toHaveProperty('action');
    expect(await state(f)).toEqual(before);
  });

  it('I2 product, location, invoice and order identify through both endpoints with the same entities', async () => {
    const f = await fixture('operator');
    for (const [scan, kind] of [[f.barcode, 'product'], [f.alias, 'product'], ['A', 'location'], [f.invoice, 'order'], [f.externalOrderId, 'order']] as const) {
      const a = await resolve(f, { scanned_value: scan, identify: true });
      const b = await info(f, scan);
      expect({ scan, status: a.status }).toEqual({ scan, status: 200 });
      expect(a.body.status).toBe('found');
      expect(a.body.matches[0].kind).toBe(kind);
      expect(b.body).toEqual(a.body);
    }
    const invoice = await info(f, f.invoice);
    expect(invoice.body.matches[0]).toMatchObject({ kind: 'order', via: 'invoice', lasyncro_order_id: f.orderId, external_order_id: f.externalOrderId });
  });

  it('I3 ambiguous identifiers return every match for explicit selection, never one silently', async () => {
    const f = await fixture('operator');
    await withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'A' }).update({ barcode: f.alias }));
    for (const out of [await resolve(f, { scanned_value: f.alias, identify: true }), await info(f, f.alias)]) {
      expect(out.body.status).toBe('ambiguous');
      expect(out.body.matches.map((m: { kind: string }) => m.kind).sort()).toEqual(['location', 'product']);
    }
  });

  it('I4 no sensitive financial fields in any shared identification response, even for owners', async () => {
    const f = await fixture('owner');
    for (const scan of [f.barcode, f.alias, 'A', f.invoice, f.externalOrderId, f.lsu]) {
      for (const out of [await resolve(f, { scanned_value: scan, identify: true }), await info(f, scan)]) {
        expect(JSON.stringify(out.body)).not.toMatch(/unit_cost|margin|total_price|inventory_value/);
      }
    }
  });

  it('I5 cross-tenant identifiers are refused in every namespace and endpoint', async () => {
    const a = await fixture('owner');
    const b = await fixture('owner');
    for (const scan of [a.barcode, a.alias, a.lsu, a.invoice, a.externalOrderId]) {
      expect((await resolve(b, { scanned_value: scan, identify: true })).body).toEqual({ status: 'not_found', matches: [] });
      expect((await info(b, scan)).body).toEqual({ status: 'not_found', matches: [] });
      expect((await resolve(b, { scanned_value: scan, include_unit: true })).status).toBe(404);
    }
  });

  it('I6 capability boundaries are preserved: Starter keeps Scan Info but not the operations resolver', async () => {
    const f = await fixture('owner');
    await withTenant(f.shopId, trx => trx('shop_subscriptions').where({ shop_id: f.shopId }).update({ tier: 'starter' }));
    const starter = { ...f, token: issueTestToken({ shopId: f.shopId, userId: f.userId, tier: 'starter', roles: ['owner'] }) };
    expect((await info(starter, f.barcode)).status).toBe(200);
    expect((await resolve(starter, { scanned_value: f.barcode, identify: true })).status).toBe(403);
  });
});
