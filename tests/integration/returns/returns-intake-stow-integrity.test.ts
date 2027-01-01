/**
 * Release D — inventory integrity of returns: the desk never takes in more than the order shipped, a line is taken in
 * once, and a return Stow credits exactly the units it moves. A refused request changes nothing.
 */
import request from 'supertest';
import crypto from 'crypto';

import { createApp } from '../../../apps/backend/src/bootstrap/express';
import db, { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(120_000);

const app = createApp();
const now = new Date();
const BIN = 'A-1';

afterAll(async () => { await db.destroy(); });

async function createShop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `intake-integrity-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `intake-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner',
    }).returning('id');
    const id = Number(row.id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({
      shop_id: shopId, user_id: id, phase: 'FT2', since: now, last_event_id: crypto.randomUUID(),
    }).onConflict().ignore();
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', billing_provider: 'stripe', stripe_customer_id: null })
      .onConflict('shop_id').merge(['tier']);
    const warehouseId = crypto.randomUUID();
    const root = `WH-${shopId}-ROOT`;
    await trx('warehouses').insert({ warehouse_id: warehouseId, shop_id: shopId, name: 'Warehouse', root_location_code: root, is_default: true, active: true });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: root, type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: BIN, type: 'bin', parent_location_code: root, active: true, zone_type: 'pick' },
    ]);
    return id;
  });
  return { shopId, userId, auth: { Authorization: `Bearer ${issueTestToken({ userId, shopId, tier: 'growth' })}` } };
}
type Shop = Awaited<ReturnType<typeof createShop>>;

/** One variant, received once: `units` labelled units, the first `shipped` of them out of the warehouse. */
const stock = (s: Shop, units: number, shipped = units) => withTenant(s.shopId, async (trx) => {
  const shop_id = s.shopId;
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  await trx('products').insert({ lasyncro_product_id: productId, shop_id, title: 'Sweater', status: 'active', product_type: 'physical' });
  await trx('variants').insert({
    lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id, title: 'M', status: 'active', sku: `IN-${crypto.randomBytes(4).toString('hex')}`, unit_cost: '5.00',
  });
  const [sup] = await trx('suppliers').insert({ shop_id, name: `S ${crypto.randomUUID()}`, active: true }).returning('id');
  const [po] = await trx('purchase_orders').insert({ shop_id, supplier_id: sup.id, status: 'received' }).returning('id');
  const [poLine] = await trx('purchase_order_line_items').insert({
    po_id: po.id, shop_id, lasyncro_variant_id: variantId, description: 'Line', quantity_ordered: units, quantity_received: units,
  }).returning('id');
  const [job] = await trx('receive_jobs').insert({ shop_id, po_id: po.id, status: 'closed', total_variants: 1, total_units: units }).returning('receive_job_id');
  const [line] = await trx('receive_job_lines').insert({
    shop_id, receive_job_id: job.receive_job_id, po_line_item_id: poLine.id, lasyncro_variant_id: variantId,
    quantity_expected: units, quantity_accepted: units, inspection_complete: true,
  }).returning('receive_job_line_id');
  const labels = Array.from({ length: units }, () => `LSU-${crypto.randomUUID().slice(0, 12)}`);
  await trx('inventory_units').insert(labels.map((lasyncro_unit_id, n) => ({
    shop_id, lasyncro_unit_id, lasyncro_variant_id: variantId, receive_job_line_id: line.receive_job_line_id,
    receive_sequence: n + 1, status: n < shipped ? 'shipped' : 'received',
  })));
  return { productId, variantId, labels };
});
type Stock = Awaited<ReturnType<typeof stock>>;

/** A shipped order line with an open customer return. `refunded` adds a refund line that the desk has not processed. */
const sold = (s: Shop, item: Stock, ordered: number, refunded = 0) => withTenant(s.shopId, async (trx) => {
  const shop_id = s.shopId;
  const orderId = crypto.randomUUID();
  const revenueId = crypto.randomUUID();
  await trx('orders').insert({
    lasyncro_order_id: orderId, shop_id, payment_state: 'paid', currency: 'USD', total_price: '100.00', subtotal_price: '100.00',
    total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
  });
  await trx('order_revenue_units').insert({
    lasyncro_revenue_unit_id: revenueId, lasyncro_order_id: orderId, lasyncro_product_id: item.productId, lasyncro_variant_id: item.variantId,
    sku: null, title: 'Line', quantity: ordered, fulfilled_quantity: ordered, unit_price: '10.00', line_total: (10 * ordered).toFixed(2), estimated_unit_cost: '5.00',
  });
  let refundId: string | null = null;
  let lineId: string | null = null;
  if (refunded > 0) {
    refundId = crypto.randomUUID();
    lineId = crypto.randomUUID();
    await trx('refund_executions').insert({
      lasyncro_refund_execution_id: refundId, lasyncro_order_id: orderId, platform: 'shopify', external_refund_id: `in-${refundId}`,
      total_refund_amount: (10 * refunded).toFixed(2), executed_at: now, created_at: now, updated_at: now,
    });
    await trx('refund_execution_line_items').insert({
      lasyncro_refund_line_item_id: lineId, lasyncro_refund_execution_id: refundId, lasyncro_revenue_unit_id: revenueId,
      refunded_quantity: refunded, refunded_amount: (10 * refunded).toFixed(2), source: 'refund_webhook', created_at: now,
    });
  }
  const [{ return_job_id }] = await trx('return_jobs').insert({
    shop_id, origin: 'customer_return', lasyncro_order_id: orderId, status: 'pending', lasyncro_refund_execution_id: refundId,
  }).returning('return_job_id');
  return { jobId: String(return_job_id), lineId, orderId, revenueId };
});

const manual = (s: Shop, jobId: string, label: string, quantity: unknown) => request(app)
  .post(`/api/v1/modules/returns/jobs/${jobId}/lines`).set(s.auth).send({ scanned_value: label, quantity_received: quantity, item_condition: 'resellable' });
const desk = (s: Shop, jobId: string, lineId: string, quantity: unknown) => request(app)
  .patch(`/api/v1/modules/returns/jobs/${jobId}/lines/${lineId}`).set(s.auth).send({ quantity_received: quantity, item_condition: 'resellable' });

/** Everything an intake or a Stow may write. */
const state = (s: Shop) => withTenant(s.shopId, async (trx) => ({
  lines: await trx('refund_execution_line_items as l').join('order_revenue_units as u', 'u.lasyncro_revenue_unit_id', 'l.lasyncro_revenue_unit_id')
    .join('orders as o', 'o.lasyncro_order_id', 'u.lasyncro_order_id').where('o.shop_id', s.shopId)
    .orderBy('l.lasyncro_refund_line_item_id').select('l.quantity_received', 'l.processed_at'),
  tasks: await trx('stow_tasks').where({ shop_id: s.shopId }).orderBy('stow_task_id').select('quantity', 'quantity_placed', 'status'),
  problems: await trx('problem_center_tasks').where({ shop_id: s.shopId }).count({ n: '*' }).first(),
  units: await trx('inventory_units').where({ shop_id: s.shopId }).orderBy('lasyncro_unit_id').select('lasyncro_unit_id', 'status', 'current_location_code'),
  onHand: Number((await trx('inventory_truth').where({ shop_id: s.shopId }).sum({ q: 'on_hand_quantity' }).first())?.q ?? 0),
  moved: Number((await trx('inventory_movements').where({ shop_id: s.shopId }).sum({ q: 'quantity_delta' }).first())?.q ?? 0),
}));

/** Claims the return Stow task of the shop at the bin, as the station does. */
const claimStow = (s: Shop) => withTenant(s.shopId, async (trx) => {
  const task = await trx('stow_tasks').where({ shop_id: s.shopId, status: 'pending' }).first('stow_task_id');
  await trx('stow_tasks').where({ stow_task_id: task.stow_task_id })
    .update({ location_code: BIN, status: 'in_progress', claimed_by: s.userId, claimed_at: now });
  return String(task.stow_task_id);
});
const confirm = (s: Shop, taskId: string, body: object) => request(app).post(`/api/v1/wms/stow-tasks/${taskId}/confirm`).set(s.auth).send(body);

describe('return intake, both paths', () => {
  it('refuses more units than the order shipped, and changes nothing', async () => {
    const s = await createShop();
    const item = await stock(s, 3);
    const order = await sold(s, item, 2, 1);
    const before = await state(s);

    expect((await manual(s, order.jobId, item.labels[0], 3)).status).toBe(409);
    expect((await desk(s, order.jobId, order.lineId!, 3)).status).toBe(409);
    for (const quantity of [1.5, '1', -1]) expect((await desk(s, order.jobId, order.lineId!, quantity)).status).toBe(400);
    expect((await manual(s, order.jobId, item.labels[0], 1.5)).status).toBe(400);
    expect(await state(s)).toEqual(before);
  });

  it('takes a refund line in once: a repeat adds no second Stow', async () => {
    const s = await createShop();
    const order = await sold(s, await stock(s, 2), 2, 1);
    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    const before = await state(s);

    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(409);
    expect(await state(s)).toEqual(before);
    expect(before.tasks).toHaveLength(1);
  });

  it('refuses a refund line that belongs to another return', async () => {
    const s = await createShop();
    const item = await stock(s, 2);
    const [mine, other] = [await sold(s, item, 1, 1), await sold(s, item, 1, 1)];
    const before = await state(s);

    expect((await desk(s, mine.jobId, other.lineId!, 1)).status).toBe(404);
    expect(await state(s)).toEqual(before);
  });

  it('another shop can neither receive against a return nor place its Stow', async () => {
    const [s, outsider] = [await createShop(), await createShop()];
    const item = await stock(s, 1);
    const order = await sold(s, item, 1, 1);
    const before = await state(s);
    expect((await desk(outsider, order.jobId, order.lineId!, 1)).status).not.toBe(200);
    expect((await manual(outsider, order.jobId, item.labels[0], 1)).status).not.toBe(201);
    expect(await state(s)).toEqual(before);

    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    const taskId = await claimStow(s);
    const waiting = await state(s);
    expect((await confirm(outsider, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).not.toBe(200);
    expect(await state(s)).toEqual(waiting);
  });

  it('keeps partial returns, and the same unit resold and returned again', async () => {
    const s = await createShop();
    const item = await stock(s, 2);
    const first = await sold(s, item, 2);
    expect((await manual(s, first.jobId, item.labels[0], 1)).status).toBe(201);
    expect((await manual(s, first.jobId, item.labels[1], 1)).status).toBe(201);
    const second = await sold(s, item, 1);
    expect((await manual(s, second.jobId, item.labels[0], 1)).status).toBe(201);
  });

  it('receipt before refund: the later refund line cannot take the same unit in again, and is no shortfall', async () => {
    const s = await createShop();
    const item = await stock(s, 1);
    const order = await sold(s, item, 1, 1);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    const before = await state(s);

    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(409);
    expect(await state(s)).toEqual(before);

    expect((await desk(s, order.jobId, order.lineId!, 0)).status).toBe(200);
    const after = await state(s);
    expect(after.tasks).toEqual(before.tasks);
    expect(after.problems).toEqual(before.problems);
  });

  it('a refund arriving after the receipt covers it: only refunded units not yet received can be added', async () => {
    const s = await createShop();
    const item = await stock(s, 2);
    const order = await sold(s, item, 2, 1);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    const before = await state(s);

    const refused = await desk(s, order.jobId, order.lineId!, 1);
    expect([refused.status, refused.body.error]).toEqual([409, 'Already received before the refund arrived. Enter 0 for units already counted']);
    expect(await state(s)).toEqual(before);
    expect((await desk(s, order.jobId, order.lineId!, 0)).status).toBe(200);
  });

  it('a refund for more than arrived early takes in only the rest', async () => {
    const s = await createShop();
    const item = await stock(s, 3);
    const order = await sold(s, item, 3, 2);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);

    expect((await desk(s, order.jobId, order.lineId!, 2)).status).toBe(409);
    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    const done = await state(s);
    expect([done.tasks.reduce((n: number, t: any) => n + t.quantity, 0), done.problems]).toEqual([2, { n: '0' }]);
  });

  it('two scans at once take one unit in once', async () => {
    const s = await createShop();
    const item = await stock(s, 1);
    const order = await sold(s, item, 1);

    const results = await Promise.all([manual(s, order.jobId, item.labels[0], 1), manual(s, order.jobId, item.labels[0], 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await state(s)).tasks).toHaveLength(1);
  });
});

describe('return Stow settles units, movements, stock and task together', () => {
  /** Two units returned by one order and waiting at Stow; `extra` units are still waiting to be put away after receiving. */
  const waiting = async (shipped = 2, extra = 0) => {
    const s = await createShop();
    const item = await stock(s, shipped + extra, shipped);
    const order = await sold(s, item, 2);
    expect((await manual(s, order.jobId, item.labels[0], 2)).status).toBe(201);
    return { s, item, taskId: await claimStow(s) };
  };

  it('refuses a quantity above what the task holds', async () => {
    const { s, item, taskId } = await waiting(3);
    const before = await state(s);

    expect((await confirm(s, taskId, { quantity_placed: 3, lasyncro_unit_id: item.labels[0] })).status).toBe(409);
    for (const quantity of [0, -1, 1.5, '2']) expect((await confirm(s, taskId, { quantity_placed: quantity, lasyncro_unit_id: item.labels[0] })).status).toBe(400);
    expect(await state(s)).toEqual(before);
  });

  it('refuses a quantity it cannot match with units', async () => {
    const { s, item, taskId } = await waiting(1);
    const before = await state(s);

    expect((await confirm(s, taskId, { quantity_placed: 2, lasyncro_unit_id: item.labels[0] })).status).toBe(409);
    expect((await confirm(s, taskId, { quantity_placed: 2 })).status).toBe(409);
    expect(await state(s)).toEqual(before);
  });

  it('takes the units that are out before any still waiting after receiving', async () => {
    const { s, item, taskId } = await waiting(2, 1);
    expect((await confirm(s, taskId, { quantity_placed: 2, lasyncro_unit_id: item.labels[2] })).status).toBe(200);
    const done = await state(s);
    expect(done.units.find((u: any) => u.lasyncro_unit_id === item.labels[2])).toMatchObject({ status: 'received', current_location_code: null });
    expect([done.onHand, done.moved]).toEqual([2, 2]);
  });

  it('places the quantity once, in parts, also when the phone sends a unit it already placed', async () => {
    const { s, item, taskId } = await waiting();
    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).toBe(200);
    const half = await state(s);
    expect([half.onHand, half.moved, half.tasks[0].quantity_placed]).toEqual([1, 1, 1]);

    // A product-barcode scan hands back a unit of this item that is already on the shelf.
    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).toBe(200);
    const done = await state(s);
    expect([done.onHand, done.moved, done.tasks]).toEqual([2, 2, [{ quantity: 2, quantity_placed: 2, status: 'completed' }]]);
    expect(done.units.map((u: any) => [u.status, u.current_location_code])).toEqual([['stowed', BIN], ['stowed', BIN]]);

    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[1] })).status).not.toBe(200);
    expect(await state(s)).toEqual(done);
  });

  it('places the whole task by product scan alone', async () => {
    const { s, taskId } = await waiting();
    expect((await confirm(s, taskId, {})).status).toBe(200);
    const done = await state(s);
    expect([done.onHand, done.moved, done.tasks[0].status]).toEqual([2, 2, 'completed']);
  });

  it('a unit sold again and returned again is put away in the same bin', async () => {
    const s = await createShop();
    const item = await stock(s, 1);
    const returnAndStow = async () => {
      const order = await sold(s, item, 1);
      expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
      const taskId = await claimStow(s);
      expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).toBe(200);
    };
    await returnAndStow();
    // Sold and sent again.
    await withTenant(s.shopId, (trx) => trx('inventory_units').where({ shop_id: s.shopId, lasyncro_unit_id: item.labels[0] })
      .update({ status: 'shipped', current_location_code: null }));
    await returnAndStow();

    const done = await state(s);
    expect([done.moved, done.tasks.map((t: any) => t.status)]).toEqual([2, ['completed', 'completed']]);
  });

  /** A return whose only unit on record is still waiting after a receipt, in the given putaway state. */
  const waitingAfterReceiving = async (jobStatus: string, putaway?: string) => {
    const s = await createShop();
    const item = await stock(s, 1, 0);
    await withTenant(s.shopId, async (trx) => {
      const line = await trx('receive_job_lines').where({ shop_id: s.shopId }).first('receive_job_id', 'receive_job_line_id');
      await trx('receive_jobs').where({ receive_job_id: line.receive_job_id }).update({ status: jobStatus });
      if (putaway) await trx('stow_tasks').insert({
        shop_id: s.shopId, lasyncro_variant_id: item.variantId, quantity: 1, location_code: BIN, status: putaway,
        trigger: 'inbound_stock', receive_job_line_id: line.receive_job_line_id,
      });
    });
    const order = await sold(s, item, 1);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    const taskId = await withTenant(s.shopId, async (trx) => {
      const task = await trx('stow_tasks').where({ shop_id: s.shopId, trigger: 'return_restock' }).first('stow_task_id');
      await trx('stow_tasks').where({ stow_task_id: task.stow_task_id })
        .update({ location_code: BIN, status: 'in_progress', claimed_by: s.userId, claimed_at: now });
      return String(task.stow_task_id);
    });
    return { s, item, taskId };
  };

  it.each([
    ['the receipt is still open', 'inspection', undefined],
    ['its putaway is waiting', 'closed', 'pending'],
  ])('never uses a unit of a receipt while %s, scanned or not', async (_name, jobStatus, putaway) => {
    const { s, item, taskId } = await waitingAfterReceiving(jobStatus, putaway);
    const before = await state(s);

    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).toBe(409);
    expect((await confirm(s, taskId, { quantity_placed: 1 })).status).toBe(409);
    expect(await state(s)).toEqual(before);
  });

  it('a unit of a finished receipt with no putaway left can still be put back', async () => {
    const { s, item, taskId } = await waitingAfterReceiving('closed');
    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[0] })).status).toBe(200);
    expect((await state(s)).onHand).toBe(1);
  });

  const pickedUnit = (s: Shop, label: string) => withTenant(s.shopId, async (trx) => {
    const unit = await trx('inventory_units').where({ shop_id: s.shopId, lasyncro_unit_id: label }).first();
    return {
      unit,
      movements: await trx('inventory_movements').where({ shop_id: s.shopId, reference_id: unit.id }).orderBy('lasyncro_inventory_movement_id'),
    };
  });

  /** One returned unit awaiting Stow; another unit of the item is then in a picker's hands. */
  const withPickedUnit = async (returnedStillOut: boolean) => {
    const s = await createShop();
    const item = await stock(s, 2);
    const order = await sold(s, item, 1);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    const taskId = await claimStow(s);
    await withTenant(s.shopId, (trx) => trx('inventory_units').where({ shop_id: s.shopId })
      .whereIn('lasyncro_unit_id', returnedStillOut ? [item.labels[1]] : item.labels)
      .update({ status: 'picked', current_location_code: BIN, identity_unverified: true }));
    return { s, item, taskId };
  };

  it('a picked unit that is scanned stays untouched: the returned unit is placed instead', async () => {
    const { s, item, taskId } = await withPickedUnit(true);
    const before = await pickedUnit(s, item.labels[1]);

    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[1] })).status).toBe(200);
    expect(await pickedUnit(s, item.labels[1])).toEqual(before);
    expect((await state(s)).units.find((u: any) => u.lasyncro_unit_id === item.labels[0])).toMatchObject({ status: 'stowed' });
  });

  it('with only picked units on record, scanned or not, nothing is written', async () => {
    const { s, item, taskId } = await withPickedUnit(false);
    const before = [await state(s), await pickedUnit(s, item.labels[1])];

    expect((await confirm(s, taskId, { quantity_placed: 1, lasyncro_unit_id: item.labels[1] })).status).toBe(409);
    expect((await confirm(s, taskId, { quantity_placed: 1 })).status).toBe(409);
    expect([await state(s), await pickedUnit(s, item.labels[1])]).toEqual(before);
  });
});

describe('an early receipt is counted against later refunds once', () => {
  /** A further refund of one unit on the same order line, with its own return. */
  const refundAgain = (s: Shop, order: { orderId: string; revenueId: string }) => withTenant(s.shopId, async (trx) => {
    const refundId = crypto.randomUUID();
    const lineId = crypto.randomUUID();
    await trx('refund_executions').insert({
      lasyncro_refund_execution_id: refundId, lasyncro_order_id: order.orderId, platform: 'shopify', external_refund_id: `in-${refundId}`,
      total_refund_amount: '10.00', executed_at: now, created_at: now, updated_at: now,
    });
    await trx('refund_execution_line_items').insert({
      lasyncro_refund_line_item_id: lineId, lasyncro_refund_execution_id: refundId, lasyncro_revenue_unit_id: order.revenueId,
      refunded_quantity: 1, refunded_amount: '10.00', source: 'refund_webhook', created_at: now,
    });
    const [{ return_job_id }] = await trx('return_jobs').insert({
      shop_id: s.shopId, origin: 'customer_return', lasyncro_order_id: order.orderId, status: 'pending', lasyncro_refund_execution_id: refundId,
    }).returning('return_job_id');
    return { jobId: String(return_job_id), lineId };
  });
  const shortfalls = (s: Shop) => withTenant(s.shopId, (trx) => trx('problem_center_tasks')
    .where({ shop_id: s.shopId, exception_type: 'return_shortfall' }).pluck('quantity'));

  const oneEarlyTwoRefunds = async () => {
    const s = await createShop();
    const item = await stock(s, 2);
    const order = await sold(s, item, 2);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    return { s, first: await refundAgain(s, order), second: await refundAgain(s, order) };
  };

  it.each(['one after the other', 'at once'])('one unit early and two one-unit refunds saved %s leave one unit visibly missing', async (how) => {
    const { s, first, second } = await oneEarlyTwoRefunds();
    const save = (r: { jobId: string; lineId: string }) => desk(s, r.jobId, r.lineId, 0);
    const results = how === 'at once' ? await Promise.all([save(first), save(second)]) : [await save(first), await save(second)];
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await shortfalls(s)).toEqual([1]);

    // Saving the same lines again reports nothing twice.
    expect([(await save(first)).status, (await save(second)).status]).toEqual([200, 200]);
    expect(await shortfalls(s)).toEqual([1]);
  });

  it('the second unit arriving on either refund leaves nothing missing', async () => {
    const { s, first, second } = await oneEarlyTwoRefunds();
    expect((await desk(s, first.jobId, first.lineId, 1)).status).toBe(200);
    expect((await desk(s, second.jobId, second.lineId, 0)).status).toBe(200);
    expect(await shortfalls(s)).toEqual([]);
  });
});


describe('return shortfall tasks follow the saved receipt quantities', () => {
  const tasks = (s: Shop, type = 'return_shortfall') => withTenant(s.shopId, (trx) => trx('problem_center_tasks')
    .where({ shop_id: s.shopId, exception_type: type }).orderBy('created_at').orderBy('problem_task_id'));
  const brief = async (s: Shop) => (await tasks(s)).map((t: any) => [t.problem_task_id, t.quantity, t.status, t.resolution_action]);

  const missing = async (units: number) => {
    const s = await createShop();
    const item = await stock(s, units);
    const order = await sold(s, item, units, units);
    expect((await desk(s, order.jobId, order.lineId!, 0)).status).toBe(200);
    const [task] = await tasks(s);
    expect([task.quantity, task.status]).toEqual([units, 'open']);
    return { s, item, order, task };
  };

  it('nothing arrived, then everything: the shortage closes and is kept on record', async () => {
    const { s, order, task } = await missing(1);
    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    const [closed, ...more] = await tasks(s);
    expect(more).toEqual([]);
    expect(closed).toMatchObject({ problem_task_id: task.problem_task_id, quantity: 1, status: 'resolved', resolution_action: 'units_received', resolved_by: s.userId });
    expect(closed.resolved_at).not.toBeNull();
  });

  it('nothing arrived, then part: the same task shows what is still missing, once', async () => {
    const { s, order, task } = await missing(2);
    expect((await desk(s, order.jobId, order.lineId!, 0)).status).toBe(200);
    expect(await brief(s)).toEqual([[task.problem_task_id, 2, 'open', null]]);
    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    expect(await brief(s)).toEqual([[task.problem_task_id, 1, 'open', null]]);
  });

  it('leaves other exceptions and already resolved shortages as they are', async () => {
    const { s, order, item } = await missing(1);
    await withTenant(s.shopId, async (trx) => {
      const base = { shop_id: s.shopId, source: 'returns', lasyncro_variant_id: item.variantId, quantity: 1 };
      await trx('problem_center_tasks').insert([
        { ...base, source_exception_id: order.jobId, exception_type: 'repackaging_required', status: 'open' },
        { ...base, source_exception_id: crypto.randomUUID(), exception_type: 'return_shortfall', status: 'open' },
      ]);
    });
    const others = async () => [await tasks(s, 'repackaging_required'), (await tasks(s)).filter((t: any) => t.source_exception_id !== order.jobId)];
    const before = await others();
    expect((await desk(s, order.jobId, order.lineId!, 1)).status).toBe(200);
    expect(await others()).toEqual(before);
  });

  it('a later scan of the missing unit closes the shortage of a refund already saved', async () => {
    const s = await createShop();
    const item = await stock(s, 1);
    const order = await sold(s, item, 1, 1);
    expect((await desk(s, order.jobId, order.lineId!, 0)).status).toBe(200);
    expect((await manual(s, order.jobId, item.labels[0], 1)).status).toBe(201);
    expect((await tasks(s)).map((t: any) => [t.quantity, t.status])).toEqual([[1, 'resolved']]);
  });
});
