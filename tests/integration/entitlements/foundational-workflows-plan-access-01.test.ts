/**
 * PLAN-ACCESS-01 B3 — purchase orders, receiving, stowing, returns, carrier and sender setup, and order problems on
 * the plans that include them. Real routes, services and disposable PostgreSQL. No provider call.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, fixture, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));
// The shop has Shopify installed; nothing here may reach it.
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  createShopifyGraphQLClient: () => ({ request: jest.fn().mockRejectedValue(new Error('no provider call in this suite')) }),
}));
jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

type Tier = 'starter' | 'core' | 'growth' | 'scale';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (token: string, method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
  const req = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set(headers);
  return body ? req.send(body) : req;
};
const ok = (res: request.Response) => {
  if (res.status >= 300) throw new Error(`${res.request.method} ${res.request.url}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const refusedForPlan = (res: request.Response, requiredTier: Tier) =>
  expect({ status: res.status, body: res.body }).toMatchObject({ status: 403, body: { error: 'COMMERCIAL_ACCESS_DENIED', requiredTier } });
const refusedForRole = (res: request.Response) => {
  expect(res.status).toBe(403);
  expect(res.body.error).not.toBe('COMMERCIAL_ACCESS_DENIED');
};

async function plan(fx: Fx, tier: Tier) {
  await withTenant(fx.shop.shopId, async (trx) => {
    const row = { tier, status: 'active', trial_ends_at: null, current_period_end: null, billing_provider: 'stripe', stripe_customer_id: 'cus_b3' };
    if (await trx('shop_subscriptions').where({ shop_id: fx.shop.shopId }).first('id')) await trx('shop_subscriptions').where({ shop_id: fx.shop.shopId }).update(row);
    else await trx('shop_subscriptions').insert({ shop_id: fx.shop.shopId, ...row });
  });
}
/** Basic with all 50 places of this month used. */
async function basicAtLimit(): Promise<Fx> {
  const fx = await fixture();
  await plan(fx, 'starter');
  const at = new Date();
  await withTenant(fx.shop.shopId, (trx) => trx('orders').insert(Array.from({ length: 50 }, () => ({
    lasyncro_order_id: crypto.randomUUID(), shop_id: fx.shop.shopId, payment_state: 'paid', currency: 'USD', total_price: '1.00',
    subtotal_price: '1.00', total_tax: '0.00', order_created_at: at, order_updated_at: at, created_at: at, updated_at: at,
    admitted_plan: 'starter', admitted_at: at,
  }))));
  const next = await seedOrder(fx.shop.shopId, fx.variants[0], 1);
  const release = await call(fx.shop.ownerToken, 'post', '/wms/batch/release', { priority_order_ids: [next], exclusive: true });
  expect(release.body).toMatchObject({ pick_batch_id: null, order_limit: { remaining: 0 } });
  return fx;
}
const onHand = async (fx: Fx, variantId: string) => Number((await withTenant(fx.shop.shopId, (trx) => trx('inventory_truth')
  .where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId }).sum({ q: 'on_hand_quantity' }).first()))?.q ?? 0);
async function bin(fx: Fx): Promise<string> {
  const code = `B3-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  await withTenant(fx.shop.shopId, async (trx) => {
    const root = await trx('warehouse_locations').where({ shop_id: fx.shop.shopId, location_code: `WH-${fx.shop.shopId}-ROOT` }).first('warehouse_id', 'location_code');
    await trx('warehouse_locations').insert({ shop_id: fx.shop.shopId, warehouse_id: root.warehouse_id, location_code: code,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: root.location_code });
  });
  return code;
}

/** Purchase orders need an installed shop and a variant that Shopify knows. */
async function shopifyCatalog(fx: Fx, variantId: string) {
  await withTenant(fx.shop.shopId, async (trx) => {
    if (!await trx('shopify_app_installations').where({ shop_id: fx.shop.shopId }).whereNull('uninstalled_at').first('id')) {
      await trx('shopify_app_installations').insert({ shop_id: fx.shop.shopId, shop_domain: `b3-${crypto.randomBytes(5).toString('hex')}.myshopify.com`, scopes: 'read_products' });
    }
    await trx('products').whereIn('lasyncro_product_id', trx('variants').where({ lasyncro_variant_id: variantId }).select('lasyncro_product_id')).update({ status: 'active' });
    // Without a barcode of its own, the product gets a LaSyncro label and is stowed by count.
    await trx('variants').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId }).update({ barcode: null });
    await trx('external_product_identity_map').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId }).del();
    await trx('external_product_identity_map').insert({ id: crypto.randomUUID(), shop_id: fx.shop.shopId, lasyncro_variant_id: variantId, platform: 'shopify',
      external_product_id: `gid://shopify/Product/${crypto.randomInt(1_000_000, 9_999_999)}`,
      external_variant_id: `gid://shopify/ProductVariant/${crypto.randomInt(1_000_000, 9_999_999)}`, external_inventory_item_id: null });
  });
}

/** The owner dispatches the receipt. The receiving worker also puts away the accepted units. */
async function buyReceiveStow(fx: Fx, worker?: Fx['A'], draft?: (variantId: string, supplierId: number) => Promise<{ id: string }>) {
  const me = fx.shop.ownerToken, variant = fx.variants[1].lasyncro_variant_id, before = await onHand(fx, variant), binCode = await bin(fx);
  await shopifyCatalog(fx, variant);
  const supplier = ok(await call(me, 'post', '/suppliers', { name: `Supplier ${crypto.randomUUID()}` })).supplier;
  const po = draft ? await draft(variant, supplier.id) : ok(await call(me, 'post', '/suppliers/purchase-orders', {
    supplier_id: supplier.id, line_items: [{ lasyncro_variant_id: variant, description: 'B3 line', quantity_ordered: 3, unit_cost_cents: 400 }],
  }, { 'Idempotency-Key': crypto.randomUUID() })).purchase_order;
  for (const status of ['ordered', 'shipped']) ok(await call(me, 'patch', `/suppliers/purchase-orders/${po.id}/status`, { status }));
  const receiver = worker?.token ?? me;
  const jobId = ok(await call(me, 'post', `/suppliers/purchase-orders/${po.id}/receive-jobs`, { assigned_operator_id: worker?.userId ?? fx.shop.ownerId })).receive_job_id;
  ok(await call(receiver, 'post', `/suppliers/receive-jobs/${jobId}/claim`, {}));
  const line = await withTenant(fx.shop.shopId, (trx) => trx('receive_job_lines').where({ shop_id: fx.shop.shopId, receive_job_id: jobId }).first('receive_job_line_id'));
  const lineId = line.receive_job_line_id;
  ok(await call(receiver, 'post', `/suppliers/receive-jobs/${jobId}/lines/${lineId}/confirm-count`, { quantity_confirmed: 3, device_event_id: crypto.randomUUID() }));
  ok(await call(receiver, 'post', `/suppliers/receive-jobs/${jobId}/inspect`, { receive_job_line_id: lineId, quantity_accepted: 3, quantity_rejected: 0, device_event_id: crypto.randomUUID() }));
  ok(await call(receiver, 'post', `/wms/receive-job-lines/${lineId}/product-code/labels`, {}));
  ok(await call(receiver, 'post', `/wms/receive-job-lines/${lineId}/product-code/confirmed`, {}));
  ok(await call(receiver, 'post', `/suppliers/receive-jobs/${jobId}/close`, { actual_delivery_date: '2026-12-20' }));
  const task = ok(await call(me, 'get', '/wms/stow-tasks')).stow_tasks.find((t: any) => t.lasyncro_variant_id === variant && t.status === 'pending');
  ok(await call(receiver, 'patch', `/wms/stow-tasks/${task.stow_task_id}/location`, { location_code: binCode }));
  if (worker) {
    const readTask = () => withTenant(fx.shop.shopId, (trx) => trx('stow_tasks')
      .where({ shop_id: fx.shop.shopId, stow_task_id: task.stow_task_id }).first());
    const beforeDowngrade = await readTask();
    expect(beforeDowngrade).toMatchObject({ status: 'pending', claimed_by: null, receive_job_line_id: lineId, location_code: binCode });
    await plan(fx, 'starter');
    const members = ok(await call(me, 'get', '/members')).members;
    for (const member of [worker, fx.B]) {
      expect(members).toContainEqual(expect.objectContaining({ user_id: member.userId, has_seat: false }));
    }
    const denied = await call(fx.B.token, 'post', `/wms/stow-tasks/${task.stow_task_id}/claim`, {});
    expect({ status: denied.status, code: denied.body.code }).toEqual({ status: 403, code: 'WORK_SEAT_REQUIRED' });
    expect(await readTask()).toEqual(beforeDowngrade);
  }
  ok(await call(receiver, 'post', `/wms/stow-tasks/${task.stow_task_id}/claim`, {}));
  const stowed = ok(await call(receiver, 'post', `/wms/stow-tasks/${task.stow_task_id}/confirm`, {
    mode: 'quantity', operation_id: crypto.randomUUID(), quantity_placed: 3, product_scan: task.product_code, location_code: binCode }));
  expect(stowed).toMatchObject({ status: 'completed', quantity_placed: 3 });
  expect(await onHand(fx, variant)).toBe(before + 3);
  expect(ok(await call(me, 'get', '/suppliers/purchase-orders')).purchase_orders.find((p: any) => p.id === po.id)).toMatchObject({ status: 'received' });
  return { supplierId: supplier.id as number, poId: po.id as string };
}

/** A dispatched order of three units, with the barcode on its invoice. */
async function shippedOrder(fx: Fx) {
  const variant = fx.variants[0], orderId = await seedOrder(fx.shop.shopId, variant, 3), barcode = `LSO-${crypto.randomBytes(6).toString('hex')}`, code = `B3${crypto.randomBytes(5).toString('hex')}`;
  await withTenant(fx.shop.shopId, async (trx) => {
    const now = new Date();
    await trx('orders').where({ shop_id: fx.shop.shopId, lasyncro_order_id: orderId }).update({ wms_barcode: barcode });
    await trx('variants').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variant.lasyncro_variant_id }).update({ barcode: code });
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id, title: 'B3 sale', quantity: 3,
      fulfilled_quantity: 3, unit_price: '10.00', line_total: '30.00', estimated_unit_cost: '4.00' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_warehouse_status').insert({ lasyncro_order_id: orderId, status: 'shipped', packed_at: now, shipped_at: now })
      .onConflict('lasyncro_order_id').merge();
  });
  return { orderId, barcode, code, variantId: variant.lasyncro_variant_id };
}

it('B4: the original receiver can first claim a pending downstream stow after a downgrade', async () => {
  const fx = await fixture();
  await plan(fx, 'growth');
  await buyReceiveStow(fx, fx.A);
});

it.each(['core', 'starter'])('T29: after Growth to %s, a draft made from planned orders is opened, ordered and received', async (tier) => {
  const fx = await fixture(), me = fx.shop.ownerToken;
  await plan(fx, 'growth');
  await buyReceiveStow(fx, undefined, async (variant, supplierId) => {
    await withTenant(fx.shop.shopId, (trx) => trx('suppliers').where({ id: supplierId }).update({ lead_time_days: 7 }));
    ok(await call(me, 'post', '/suppliers/reorder-requests', { lasyncro_variant_id: variant, supplier_id: supplierId, qty_requested: 3, source: 'manual' }));
    ok(await call(me, 'post', '/suppliers/reorder-requests/convert', { supplier_id: supplierId }));
    const po = ok(await call(me, 'get', '/suppliers/purchase-orders')).purchase_orders.find((p: any) => p.status === 'draft');
    await plan(fx, tier);
    const lines = ok(await call(me, 'get', `/suppliers/purchase-orders/${po.id}/line-items`)).line_items;
    expect(lines).toEqual([expect.objectContaining({ lasyncro_variant_id: variant, quantity_ordered: 3, waiting_orders: expect.objectContaining({ orders: expect.any(Array) }) })]);
    return po;
  });
});

describe('Basic with its 50 orders used', () => {
  let fx: Fx;
  beforeAll(async () => { fx = await basicAtLimit(); });

  it('orders from a supplier, receives and stows; stock rises once', async () => { await buyReceiveStow(fx); });

  it('scans a return, inspects, restocks, decides and completes it', async () => {
    const me = fx.shop.ownerToken, order = await shippedOrder(fx);
    const jobId = ok(await call(me, 'post', '/modules/returns/scan', { scanned_value: order.barcode })).returnJobId;
    const add = (item_condition: string, extra = {}) => call(me, 'post', `/modules/returns/jobs/${jobId}/lines`,
      { scanned_value: order.code, quantity_received: 1, item_condition, ...extra });
    ok(await add('resellable'));
    const restock = await withTenant(fx.shop.shopId, (trx) => trx('stow_tasks').where({ shop_id: fx.shop.shopId, trigger: 'return_restock', lasyncro_variant_id: order.variantId }));
    expect(restock).toEqual([expect.objectContaining({ quantity: 1, status: 'pending' })]);
    const damaged = ok(await add('damaged', { condition_notes: 'Broken' })).lasyncro_refund_line_item_id;
    // No refund exists yet. The owner still sees the item, the job waits for the decision, and no refund is invented.
    const waiting = async () => ok(await call(me, 'get', '/modules/returns/items')).data;
    expect(await waiting()).toEqual([expect.objectContaining({ return_job_id: jobId, total_refund_amount: 0,
      lines: [expect.objectContaining({ id: damaged, item_condition: 'damaged', owner_decision: null })] })]);
    expect((await call(me, 'post', `/modules/returns/jobs/${jobId}/complete`, { return_reason: 'changed_mind' })).status).toBeGreaterThanOrEqual(400);
    // The decision is a manager's: an operator is refused for the role, not the plan.
    refusedForRole(await call(fx.A.token, 'patch', `/modules/returns/items/${damaged}/decision`, { decision: 'contact_customer' }));
    ok(await call(me, 'patch', `/modules/returns/items/${damaged}/decision`, { decision: 'contact_customer' }));
    // The last decision completes the job.
    expect(ok(await call(me, 'get', `/modules/returns/jobs/${jobId}`)).data).toMatchObject({ status: 'complete' });
    expect(await waiting()).toEqual([]);
    expect(await withTenant(fx.shop.shopId, (trx) => trx('refund_executions').where({ lasyncro_order_id: order.orderId }))).toEqual([]);
  });

  it('sets up its sender address and carrier updates; an operator reads and cannot change them', async () => {
    const me = fx.shop.ownerToken;
    const address = { name: 'Shop', street1: 'Street 1', city: 'Stockholm', postal_code: '11122', country_code: 'SE', phone: '+46700000000' };
    refusedForRole(await call(fx.A.token, 'post', '/wms/sender-addresses', address));
    const id = ok(await call(me, 'post', '/wms/sender-addresses', address)).address.id;
    ok(await call(me, 'patch', `/wms/sender-addresses/${id}`, { city: 'Uppsala' }));
    expect(ok(await call(fx.A.token, 'get', '/wms/sender-addresses')).addresses).toEqual([expect.objectContaining({ id, city: 'Uppsala', is_default: true })]);
    ok(await call(me, 'delete', `/wms/sender-addresses/${id}`));

    refusedForRole(await call(fx.A.token, 'put', '/wms/carrier-webhook-tokens', { carrier_code: 'shippo' }));
    const token = ok(await call(me, 'put', '/wms/carrier-webhook-tokens', { carrier_code: 'shippo' }));
    ok(await call(me, 'get', '/wms/carrier-webhook-tokens?carrier_code=shippo'));
    ok(await call(me, 'post', `/wms/carrier-webhook-tokens/${token.id}/rotate`, {}));
    ok(await call(me, 'delete', `/wms/carrier-webhook-tokens/${token.id}`));
  });

  it('an operator reports a stow problem; one task reaches the owner and stock waits for the resolution', async () => {
    const variant = fx.variants[0].lasyncro_variant_id, taskId = crypto.randomUUID(), before = await onHand(fx, variant), problemBin = await bin(fx);
    expect(await withTenant(fx.shop.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: fx.shop.shopId }).update({ problem_bin_location: problemBin }))).toBe(1);
    await withTenant(fx.shop.shopId, (trx) => trx('stow_tasks').insert({ stow_task_id: taskId, shop_id: fx.shop.shopId,
      lasyncro_variant_id: variant, quantity: 2, status: 'in_progress', trigger: 'return_restock', claimed_by: fx.A.userId }));
    const report = ok(await call(fx.A.token, 'post', `/wms/stow-tasks/${taskId}/exception`, { exception_type: 'product_defect', quantity: 1 }));
    const tasks = ok(await call(fx.shop.ownerToken, 'get', '/wms/problem-center')).problem_tasks.filter((t: any) => t.source === 'stow');
    expect(tasks).toEqual([expect.objectContaining({ prob_label: report.prob_label, exception_type: 'product_defect', quantity: 1, status: 'open' })]);
    expect(await onHand(fx, variant)).toBe(before);
  });

  it('sees the problems of an order; an operator without Problem Center access does not', async () => {
    const path = `/wms/problem-center/pick-exceptions?order_id=${crypto.randomUUID()}`;
    expect(ok(await call(fx.shop.ownerToken, 'get', path))).toEqual({ exceptions: [], total_unresolved: 0 });
    refusedForRole(await call(fx.A.token, 'get', path));
  });

  it('the return overview and settings need Core; intelligence needs Growth; nothing is written', async () => {
    const me = fx.shop.ownerToken;
    for (const path of ['/modules/returns', '/modules/returns/settings', '/wms/analytics']) refusedForPlan(await call(me, 'get', path), 'core');
    refusedForPlan(await call(me, 'patch', '/modules/returns/settings', {}), 'core');
    await advancedRefused(fx);
  });
});

async function advancedRefused(fx: Fx) {
  const me = fx.shop.ownerToken, variant = fx.variants[0].lasyncro_variant_id;
  for (const path of ['/modules/returns/correlation', '/suppliers/sourcing-worklist', '/suppliers/sourcing-recommendations/never-ordered',
    `/suppliers/sourcing-recommendations/${variant}`, '/suppliers/preferences', '/suppliers/reorder-requests', '/wms/live-activity']) {
    refusedForPlan(await call(me, 'get', path), 'growth');
  }
  refusedForPlan(await call(me, 'post', '/suppliers/reorder-requests', { lasyncro_variant_id: variant, quantity: 5 }), 'growth');
  refusedForPlan(await call(me, 'post', '/suppliers/reorder-requests/convert', {}), 'growth');
  expect(await withTenant(fx.shop.shopId, (trx) => trx('reorder_requests').where({ shop_id: fx.shop.shopId }))).toEqual([]);
}

describe('Core and Growth', () => {
  it('Core buys, receives and stows; advanced purchasing and supplier performance start at Growth', async () => {
    const fx = await fixture();
    await plan(fx, 'core');
    const { supplierId, poId } = await buyReceiveStow(fx);
    await advancedRefused(fx);
    ok(await call(fx.shop.ownerToken, 'get', '/modules/returns'));
    ok(await call(fx.shop.ownerToken, 'get', '/modules/returns/settings'));

    const scores = { on_time_rate: '91.00', fill_rate: '97.00', defect_rate: '2.00', avg_delivery_days: '4.00' };
    await withTenant(fx.shop.shopId, (trx) => trx('suppliers').where({ shop_id: fx.shop.shopId, id: supplierId }).update(scores));
    const read = async () => {
      const me = fx.shop.ownerToken;
      const supplier = ok(await call(me, 'get', '/suppliers')).suppliers.find((s: any) => Number(s.id) === Number(supplierId));
      const updated = ok(await call(me, 'patch', `/suppliers/${supplierId}`, { notes: 'Call first' })).supplier;
      const po = ok(await call(me, 'get', '/suppliers/purchase-orders')).purchase_orders.find((p: any) => p.id === poId);
      return { supplier, updated, po };
    };
    for (const tier of ['starter', 'core'] as Tier[]) {
      await plan(fx, tier);
      const { supplier, updated, po } = await read();
      for (const row of [supplier, updated]) expect(row).toMatchObject({ on_time_rate: null, fill_rate: null, defect_rate: null, avg_delivery_days: null });
      expect(supplier).toMatchObject({ total_pos: expect.anything(), name: expect.any(String) });
      expect(po).toMatchObject({ supplier_on_time_rate: null, supplier_fill_rate: null, supplier_avg_delivery_days: null });
    }
    await plan(fx, 'growth');
    const { supplier, updated, po } = await read();
    for (const row of [supplier, updated]) expect(row).toMatchObject(scores);
    expect(po).toMatchObject({ supplier_on_time_rate: '91.00', supplier_fill_rate: '97.00', supplier_avg_delivery_days: '4.00' });
    ok(await call(fx.shop.ownerToken, 'get', '/suppliers/sourcing-worklist'));
  });
});
