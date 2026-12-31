// D4-B (OPS-GUIDANCE-01 B1–B3) — an operational alert stays in the inbox exactly
// while the canonical record behind it is outstanding. Real routes and DB under
// the restricted role; only the push transport is replaced.
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { acknowledgeUncertainWriteback } from 'api-src/services/wms/shopifyFulfillmentWriteback.service';
import { flagPhysicalCommercialMismatch } from 'api-src/services/fulfillment/shopifyFulfillmentLedger.service';
import { ingestCarrierTrackingObservation } from 'api-src/api/webhooks/ingestCarrierTrackingObservation';
import { raisePackDecisionRequest, resolvePackDecisionRequest } from 'api-src/services/wms/packDecision.service';
import {
  fireBatchReadyToPackAlert,
  fireBatchReadyToShipAlert,
  fireReceiveExceptionAlert,
  fireStowExceptionAlert,
} from 'api-src/services/wms/wmsAlerts.service';
import { app, claim, fixture, release, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn(async () => undefined),
}));

jest.setTimeout(240_000);

let fx: Fx;
let shopId: number;
beforeAll(async () => { fx = await fixture(); shopId = fx.shop.shopId; });

const owner = () => ({ Authorization: `Bearer ${fx.shop.ownerToken}` });

/** The inbox the Ops Console reads. */
async function inbox(): Promise<any[]> {
  const res = await request(app).get('/api/v1/alerts').set(owner());
  expect(res.status).toBe(200);
  return res.body.data;
}
const inboxKeys = async () => (await inbox()).map((a) => a.alert_key as string);
const row = (key: string) => withTenant(shopId, (trx) => trx('alerts').where({ shop_id: shopId, alert_key: key }).first());

const resolveTask = (taskId: string, action: string) =>
  request(app).post(`/api/v1/wms/problem-center/${taskId}/resolve`).set(owner())
    .send({ resolution_action: action, resolution_notes: 'd4b' });

async function claimed() {
  const batch = await release(fx, fx.A.userId);
  const res = await claim(fx.A.token, batch.batchId);
  expect(res.status).toBe(200);
  return { ...batch, generation: res.body.pick_claim_generation as string };
}

/** A claimed batch whose two lines can each be short (quantity 2). */
async function claimedPairs() {
  const orderIds = [await seedOrder(shopId, fx.variants[0], 2), await seedOrder(shopId, fx.variants[1], 2)];
  const released = await request(app).post('/api/v1/wms/batch/release').set(owner())
    .send({ priority_order_ids: orderIds, exclusive: true, assigned_operator_id: fx.A.userId });
  expect(released.status).toBe(201);
  const batchId = released.body.pick_batch_id as string;
  const allocations = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).orderBy('allocation_id').select('*'));
  const res = await claim(fx.A.token, batchId);
  expect(res.status).toBe(200);
  return { batchId, allocations, generation: res.body.pick_claim_generation as string };
}

const tasksOf = (batchId: string) => withTenant(shopId, (trx) => trx('problem_center_tasks as t')
  .join('pick_exceptions as e', 'e.pick_exception_id', 't.source_exception_id')
  .where({ 't.shop_id': shopId, 'e.pick_batch_id': batchId })
  .orderBy('t.created_at').select('t.problem_task_id', 't.source_exception_id', 't.status'));

const settle = (batchId: string, exceptionId?: string) => withTenant(shopId, async (trx) => {
  const where = { shop_id: shopId, pick_batch_id: batchId, ...(exceptionId ? { pick_exception_id: exceptionId } : {}) };
  await trx('pick_exceptions').where(where).update({ resolved: true, resolved_at: new Date() });
});

describe('B2 — exception alerts follow every outstanding exception', () => {
  it('survives investigating, partial resolution and dismissal-free reads; closes with the last one', async () => {
    const other = await claimedPairs();
    const short = async (b: typeof other, allocation: any) => {
      const barcode = await withTenant(shopId, async (trx) => (await trx('variants')
        .where({ shop_id: shopId, lasyncro_variant_id: allocation.lasyncro_variant_id }).first('barcode'))?.barcode);
      const res = await request(app).post(`/api/v1/wms/batch/${b.batchId}/exception`)
        .set('Authorization', `Bearer ${fx.A.token}`).send({
          lasyncro_line_item_id: allocation.lasyncro_line_item_id, lasyncro_variant_id: allocation.lasyncro_variant_id,
          reservation_allocation_id: allocation.allocation_id, location_code: allocation.location_code,
          exception_type: 'short_pick', stage: 'pick', quantity_required: Number(allocation.quantity),
          quantity_found: Number(allocation.quantity) - 1, device_event_id: crypto.randomUUID(),
          pick_claim_generation: b.generation, scanned_product_value: barcode,
        });
      expect(res.status === 201 ? 'ok' : JSON.stringify(res.body)).toBe('ok');
    };
    await short(other, other.allocations[0]);
    const batch = await claimedPairs();
    for (const allocation of batch.allocations.slice(0, 2)) {
      await short(batch, allocation);
    }
    const key = `wms:exception:pick:${batch.batchId}`;
    const otherKey = `wms:exception:pick:${other.batchId}`;
    const tasks = await tasksOf(batch.batchId);
    expect(tasks).toHaveLength(2);

    const investigating = await resolveTask(tasks[0].problem_task_id, 'find_replacement');
    expect(investigating.status === 200 ? 'ok' : JSON.stringify(investigating.body)).toBe('ok');
    expect((await tasksOf(batch.batchId)).map((t) => t.status)).toContain('investigating');
    expect(await inboxKeys()).toEqual(expect.arrayContaining([key, otherKey]));

    // One exception settled at its source: the batch still has work.
    await settle(batch.batchId, tasks[0].source_exception_id);
    await withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: tasks[0].problem_task_id })
      .update({ status: 'resolved', resolved_at: new Date() }));
    expect(await inboxKeys()).toEqual(expect.arrayContaining([key, otherKey]));

    await settle(batch.batchId);
    // D4-B review: the second task is still open, so the batch still has work.
    expect(await inboxKeys()).toContain(key);
    await withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: tasks[1].problem_task_id })
      .update({ status: 'resolved', resolved_at: new Date() }));
    const keys = await inboxKeys();
    expect(keys).not.toContain(key);
    expect(keys).toContain(otherKey);
    expect((await row(key)).resolved_at).not.toBeNull();
  });

  it('keeps a pack exception while a decision is pending', async () => {
    const batch = await claimed();
    const allocation = batch.allocations[0];
    const orderId = await withTenant(shopId, async (trx) => (await trx('order_line_items')
      .where({ lasyncro_line_item_id: allocation.lasyncro_line_item_id }).first('lasyncro_order_id')).lasyncro_order_id);
    const decision = await withTenant(shopId, (trx) => raisePackDecisionRequest(trx, {
      shopId, pickBatchId: batch.batchId, lasyncroOrderId: orderId,
      lasyncroLineItemId: allocation.lasyncro_line_item_id, exceptionType: 'item_missing',
      question: 'ship_partial', raisedBy: fx.A.userId,
    } as any));
    const key = `wms:exception:pack:${batch.batchId}`;
    expect(await inboxKeys()).toContain(key);

    await withTenant(shopId, (trx) => resolvePackDecisionRequest(trx, {
      requestId: decision.id, shopId, resolvedBy: fx.shop.ownerId, status: 'approved', partialShipment: true,
    } as any));
    expect(await inboxKeys()).not.toContain(key);
  });

  it('keeps stow and receive exceptions until their own records are settled', async () => {
    const stowTaskId = crypto.randomUUID();
    const variantId = fx.variants[0].lasyncro_variant_id;
    await withTenant(shopId, async (trx) => {
      for (const type of ['damaged', 'missing']) {
        await trx('problem_center_tasks').insert({
          shop_id: shopId, status: 'open', source: 'stow', source_exception_id: stowTaskId,
          lasyncro_variant_id: variantId, quantity: 1, exception_type: type, problem_bin_location: 'PROBLEM', notes: 'd4b',
        });
        await fireStowExceptionAlert(trx, { shopId, stowTaskId, exceptionType: type, quantity: 1 });
      }
    });

    const poId = await withTenant(shopId, async (trx) => {
      const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `d4b ${crypto.randomUUID()}` }).returning('id');
      const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id, status: 'shipped' }).returning('id');
      await trx('purchase_order_line_items').insert({
        po_id: po.id, shop_id: shopId, lasyncro_variant_id: variantId, description: 'd4b', quantity_ordered: 2, unit_cost_cents: 100,
      });
      return po.id as string;
    });
    const job = await request(app).post(`/api/v1/suppliers/purchase-orders/${poId}/receive-jobs`)
      .set(owner()).send({ assigned_operator_id: fx.shop.ownerId });
    expect(job.status).toBe(201);
    const receiveJobId = job.body.receive_job_id as string;
    await withTenant(shopId, async (trx) => {
      const line = await trx('receive_job_lines').where({ shop_id: shopId, receive_job_id: receiveJobId }).first('receive_job_line_id');
      await trx('receive_exceptions').insert({
        shop_id: shopId, receive_job_id: receiveJobId, receive_job_line_id: line.receive_job_line_id,
        lasyncro_variant_id: variantId, exception_type: 'defect', quantity_affected: 1, raised_by: fx.shop.ownerId, raised_at: new Date(),
      });
      await fireReceiveExceptionAlert(trx, { shopId, receiveJobId, lasyncroVariantId: variantId, exceptionType: 'defect' });
    });

    const damaged = `wms:stow:exception:${stowTaskId}:damaged`;
    const missing = `wms:stow:exception:${stowTaskId}:missing`;
    const received = `wms:receive:exception:${receiveJobId}:${variantId}`;
    expect(await inboxKeys()).toEqual(expect.arrayContaining([damaged, missing, received]));

    await withTenant(shopId, (trx) => trx('problem_center_tasks')
      .where({ source_exception_id: stowTaskId, exception_type: 'damaged' }).update({ status: 'resolved', resolved_at: new Date() }));
    let keys = await inboxKeys();
    expect(keys).not.toContain(damaged);
    expect(keys).toEqual(expect.arrayContaining([missing, received]));

    // Receive evidence is immutable: its Problem Center task is what settles it.
    const receiveTask = (status: string) => withTenant(shopId, async (trx) => {
      const e = await trx('receive_exceptions').where({ receive_job_id: receiveJobId }).first('receive_exception_id');
      const where = { shop_id: shopId, source: 'receive', source_exception_id: e.receive_exception_id };
      if (await trx('problem_center_tasks').where(where).first('problem_task_id')) {
        await trx('problem_center_tasks').where(where).update({ status });
      } else {
        await trx('problem_center_tasks').insert({
          ...where, status, lasyncro_variant_id: variantId, quantity: 1, exception_type: 'defect',
          problem_bin_location: 'PROBLEM', notes: 'd4b',
        });
      }
    });
    await receiveTask('investigating');
    expect(await inboxKeys()).toContain(received);
    await receiveTask('resolved');
    keys = await inboxKeys();
    expect(keys).not.toContain(received);
    expect(keys).toContain(missing);
  });
});

describe('B3 — warehouse notices retire with the batch lifecycle', () => {
  const setBatch = (batchId: string, status: string) =>
    withTenant(shopId, (trx) => trx('pick_batches').where({ pick_batch_id: batchId }).update({ status }));

  it('retires each notice when its own batch moves on, not when it is acknowledged', async () => {
    const first = await release(fx, fx.A.userId);
    const second = await release(fx, fx.A.userId);
    const released = (id: string) => `wms:batch:released:${id}`;
    const before = await inbox();
    expect(before.map((a) => a.alert_key)).toEqual(expect.arrayContaining([released(first.batchId), released(second.batchId)]));

    const notice = before.find((a) => a.alert_key === released(second.batchId));
    expect((await request(app).post(`/api/v1/alerts/${notice.id}/acknowledge`).set(owner())).status).toBeLessThan(300);
    expect((await claim(fx.A.token, first.batchId)).status).toBe(200);
    const keys = await inboxKeys();
    expect(keys).not.toContain(released(first.batchId));
    expect(keys).toContain(released(second.batchId));

    await setBatch(first.batchId, 'pick_complete');
    await withTenant(shopId, (trx) => fireBatchReadyToPackAlert(trx, { shopId, batchId: first.batchId, isActive: true }));
    expect(await inboxKeys()).toContain(`wms:batch:ready_to_pack:${first.batchId}`);
    await setBatch(first.batchId, 'packing');
    expect(await inboxKeys()).not.toContain(`wms:batch:ready_to_pack:${first.batchId}`);

    const orders = await withTenant(shopId, (trx) => trx('pick_batch_orders')
      .where({ pick_batch_id: first.batchId }).pluck('lasyncro_order_id'));
    const setOrders = (ids: string[], status: string) => withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      for (const lasyncro_order_id of ids) {
        await trx('order_warehouse_status')
          .insert({ lasyncro_order_id, status, status_updated_at: new Date() })
          .onConflict('lasyncro_order_id').merge(['status']);
      }
    });
    await setOrders(orders, 'packed');
    await withTenant(shopId, (trx) => fireBatchReadyToShipAlert(trx, { shopId, batchId: first.batchId, isActive: true }));
    await setOrders([orders[0]], 'shipped');
    expect(await inboxKeys()).toContain(`wms:batch:ready_to_ship:${first.batchId}`);
    await setOrders(orders, 'shipped');
    expect(await inboxKeys()).not.toContain(`wms:batch:ready_to_ship:${first.batchId}`);
  });
});

describe('B1 — shipping alerts close on their authoritative outcome', () => {
  const orderAlert = (orderId: string, type: string, key: string) => withTenant(shopId, (trx) => trx('alerts').insert({
    shop_id: shopId, alert_key: key, source: 'd4b', alert_type: type, severity: 'warning', title: type, message: type,
    entity_id: orderId, entity_type: 'order', is_active: true, category: 'data_trust', audience: 'operator',
  }));
  const lineOf = (orderId: string) => withTenant(shopId, (trx) =>
    trx('order_line_items').where({ lasyncro_order_id: orderId }).first('lasyncro_line_item_id'));
  const shopifyFulfills = async (orderId: string, quantity: number) => {
    const line = await lineOf(orderId);
    await withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_line_shopify_fulfillments').insert({
        shop_id: shopId, lasyncro_order_id: orderId, shopify_fulfillment_id: crypto.randomUUID(), external_line_item_id: 'gid',
        lasyncro_line_item_id: line.lasyncro_line_item_id, quantity, fulfillment_status: 'success',
        source_event_time: new Date(), source_domain_event_id: 1,
      });
    });
  };

  it('closes an unknown-outcome alert only once the attempt is settled', async () => {
    const orderId = await seedOrder(shopId, fx.variants[0], 1);
    const attemptId = crypto.randomUUID();
    await withTenant(shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({
      shop_id: shopId, attempt_id: attemptId, lasyncro_order_id: orderId, state: 'pending', request: JSON.stringify({}),
    }));
    await withTenant(shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'uncertain' }));
    const key = `shopify_writeback:${attemptId}:uncertain`;
    await orderAlert(orderId, 'shopify_writeback_uncertain', key);
    expect(await inboxKeys()).toContain(key);

    const done = await acknowledgeUncertainWriteback({ shopId, lasyncroOrderId: orderId, attemptId, userId: fx.shop.ownerId, note: 'checked' });
    expect(done.httpStatus).toBe(200);
    expect(await inboxKeys()).not.toContain(key);
  });

  it('keeps one mismatch per order, closes it when Shopify is complete and reopens it if that reverts', async () => {
    const orderId = await seedOrder(shopId, fx.variants[0], 2);
    const skippedKey = `shopify_writeback:${crypto.randomUUID()}:skipped`;
    await orderAlert(orderId, 'shopify_writeback_skipped', skippedKey);
    const flag = () => withTenant(shopId, (trx) => flagPhysicalCommercialMismatch(trx, {
      shopId, lasyncroOrderId: orderId, occurredAt: new Date(), trigger: 'd4b',
    }));
    const mismatches = async () => (await inbox()).filter(
      (a) => a.entity_id === orderId && a.alert_type === 'physical_shipment_commercial_mismatch');

    await flag();
    expect(await mismatches()).toHaveLength(1);
    await shopifyFulfills(orderId, 1);
    await flag();
    expect(await mismatches()).toHaveLength(1);
    expect(await inboxKeys()).toContain(skippedKey);

    await shopifyFulfills(orderId, 1);
    expect(await mismatches()).toHaveLength(0);
    expect(await inboxKeys()).not.toContain(skippedKey);

    await withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: orderId }).update({ fulfillment_status: 'cancelled' });
    });
    await flag();
    expect(await mismatches()).toHaveLength(1);
  });

  it('closes carrier alerts on a later recognised status and on a completed return', async () => {
    const orderId = await seedOrder(shopId, fx.variants[0], 1);
    const trackingId = crypto.randomUUID();
    const trackingNumber = `D4B-${crypto.randomBytes(6).toString('hex')}`;
    await withTenant(shopId, (trx) => trx('order_shipment_tracking').insert({
      id: trackingId, shop_id: shopId, lasyncro_order_id: orderId, carrier_code: 'sendcloud',
      tracking_number: trackingNumber, created_at: new Date(),
    }));
    await withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_warehouse_status')
        .insert({ lasyncro_order_id: orderId, status: 'shipped', status_updated_at: new Date() })
        .onConflict('lasyncro_order_id').merge(['status']);
    });
    let minute = 0;
    const carrier = (rawStatus: string) => withTenant(shopId, (trx) => ingestCarrierTrackingObservation(trx, {
      shopId, businessCarrierCode: 'sendcloud', statusNamespace: 'shippo', trackingNumber, rawStatus,
      eventTimestamp: new Date(Date.now() - 600_000 + (minute += 1) * 60_000), location: null, rawPayload: {},
    }));
    const unknown = `carrier_webhook:${trackingId}:carrier_unknown_status`;
    const returned = `carrier_webhook:${trackingId}:carrier_return`;

    await carrier('d4b-unmapped');
    expect(await inboxKeys()).toContain(unknown);
    await carrier('TRANSIT');
    expect(await inboxKeys()).not.toContain(unknown);

    await carrier('RETURNED');
    expect(await inboxKeys()).toContain(returned);
    await withTenant(shopId, (trx) => trx('return_jobs').where({ shop_id: shopId, lasyncro_order_id: orderId })
      .update({ status: 'complete', completed_at: new Date() }));
    expect(await inboxKeys()).not.toContain(returned);
  });
});
