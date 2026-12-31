// D4-B independent-review corrections. Real routes and PostgreSQL under the
// restricted role; only the push transport is replaced.
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { retireResolvedAlerts } from 'api-src/services/alerts/operationalAlertLifecycle';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { expireStalePickAssignments } from 'api-src/services/wms/pickAssignment.service';
import { fireReceiveExceptionAlert, fireStowExceptionAlert } from 'api-src/services/wms/wmsAlerts.service';
import { app, claim, complete, fixture, release, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn(async () => undefined),
}));

jest.setTimeout(240_000);

let fx: Fx;
let shopId: number;
beforeAll(async () => {
  fx = await fixture();
  shopId = fx.shop.shopId;
  await withTenant(shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shopId })
    .update({ problem_bin_location: `WH-${shopId}-PROBLEM` }));
});

const owner = () => ({ Authorization: `Bearer ${fx.shop.ownerToken}` });
const inboxKeys = async () => {
  const res = await request(app).get('/api/v1/alerts').set(owner());
  expect(res.status).toBe(200);
  return res.body.data.map((a: any) => a.alert_key as string);
};
const alertRow = (key: string) =>
  withTenant(shopId, (trx) => trx('alerts').where({ shop_id: shopId, alert_key: key }).first());
const retire = (trx: any) => retireResolvedAlerts(trx, shopId);
const retireNow = () => withTenant(shopId, retire);

/** A real short pick of a two-unit line: one pick exception and its Problem Center task. */
async function shortage() {
  const orderId = await seedOrder(shopId, fx.variants[0], 2);
  const released = await request(app).post('/api/v1/wms/batch/release').set(owner())
    .send({ priority_order_ids: [orderId], exclusive: true, assigned_operator_id: fx.A.userId });
  expect(released.status).toBe(201);
  const batchId = released.body.pick_batch_id as string;
  const [allocation] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const generation = (await claim(fx.A.token, batchId)).body.pick_claim_generation as string;
  const barcode = (await withTenant(shopId, (trx) => trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: allocation.lasyncro_variant_id }).first('barcode'))).barcode;
  const short = await request(app).post(`/api/v1/wms/batch/${batchId}/exception`)
    .set('Authorization', `Bearer ${fx.A.token}`).send({
      lasyncro_line_item_id: allocation.lasyncro_line_item_id, lasyncro_variant_id: allocation.lasyncro_variant_id,
      reservation_allocation_id: allocation.allocation_id, location_code: allocation.location_code,
      exception_type: 'short_pick', stage: 'pick', quantity_required: 2, quantity_found: 1,
      device_event_id: crypto.randomUUID(), pick_claim_generation: generation, scanned_product_value: barcode,
    });
  expect(short.status).toBe(201);
  const task = await withTenant(shopId, (trx) => trx('problem_center_tasks as t')
    .join('pick_exceptions as e', 'e.pick_exception_id', 't.source_pick_exception_id')
    .where({ 't.shop_id': shopId, 'e.pick_batch_id': batchId })
    .first('t.problem_task_id', 't.source_pick_exception_id'));
  return {
    orderId, batchId, allocation, generation, key: `wms:exception:pick:${batchId}`,
    taskId: task.problem_task_id as string, exceptionId: task.source_pick_exception_id as string,
  };
}

async function cancelledShortage() {
  const s = await shortage();
  expect((await complete(fx.A.token, s.batchId, s.generation)).status).toBe(200);
  await withTenant(shopId, (trx) => unwindCancelledOrder(trx, shopId, s.orderId));
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: s.orderId }).update({ status: 'cancelled' });
  });
  return s;
}

const transfer = (taskId: string) => request(app).post(`/api/v1/wms/problem-center/${taskId}/resolve`)
  .set(owner()).send({ resolution_action: 'transfer_to_recount' });
const countTasks = async () => Number((await withTenant(shopId, (trx) =>
  trx('inventory_recount_tasks').where({ shop_id: shopId }).count('* as n')))[0].n);

describe('1 · recount handoff', () => {
  it('keeps the obligation when the count does not cover the product and bin', async () => {
    const s = await cancelledShortage();
    const where = { shop_id: shopId, lasyncro_variant_id: s.allocation.lasyncro_variant_id, location_code: s.allocation.location_code };
    const before = await withTenant(shopId, (trx) => trx('inventory_truth').where(where)
      .first('on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'available_quantity'));
    await withTenant(shopId, (trx) => trx('inventory_truth').where(where)
      .update({ on_hand_quantity: 0, reserved_quantity: 0, committed_quantity: 0, available_quantity: 0 }));
    try {
      const counts = await countTasks();
      const res = await transfer(s.taskId);
      expect({ status: res.status, reason: res.body.reason })
        .toEqual({ status: 409, reason: 'recount_does_not_cover_variant' });
      expect(await countTasks()).toBe(counts);
      expect((await withTenant(shopId, (trx) => trx('problem_center_tasks')
        .where({ problem_task_id: s.taskId }).first('status'))).status).toBe('open');
      expect(await inboxKeys()).toContain(s.key);

      // A transfer whose count never covered it is still an open obligation.
      await withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: s.taskId }).update({
        status: 'resolved', resolution_action: 'transfer_to_recount', resolved_at: new Date(),
        resolution_notes: `Transferred to recount X (${crypto.randomUUID()})`,
      }));
      expect(await inboxKeys()).toContain(s.key);
    } finally {
      await withTenant(shopId, (trx) => trx('inventory_truth').where(where).update(before));
    }
  });

  it('closes the alert once the count covers it, and reports a transfer rather than a completion', async () => {
    const s = await cancelledShortage();
    expect(await inboxKeys()).toContain(s.key);
    const res = await transfer(s.taskId);
    expect(res.status === 200 ? 'ok' : JSON.stringify(res.body)).toBe('ok');
    expect(await inboxKeys()).not.toContain(s.key);
    const queue = await request(app).get('/api/v1/wms/problem-center?include=recent_resolved').set(owner());
    const task = queue.body.problem_tasks.find((t: any) => t.problem_task_id === s.taskId);
    expect(task).toMatchObject({ resolution_action: 'transfer_to_recount', transfer_count_status: 'dispatched' });
  });
});

describe('2 · tasks that share one source exception', () => {
  it('keeps the pick alert while a sibling task is open, even once the exception is marked resolved', async () => {
    const s = await shortage();
    const siblingId = crypto.randomUUID();
    await withTenant(shopId, async (trx) => {
      await trx('problem_center_tasks').insert({
        problem_task_id: siblingId, shop_id: shopId, status: 'open', source: 'pick', source_exception_id: s.exceptionId,
        lasyncro_variant_id: s.allocation.lasyncro_variant_id, quantity: 1, exception_type: 'wrong_item',
        problem_bin_location: 'PROBLEM', notes: 'd4b-review',
      });
      await trx('problem_center_tasks').where({ problem_task_id: s.taskId })
        .update({ status: 'resolved', resolved_at: new Date() });
      await trx('pick_exceptions').where({ pick_exception_id: s.exceptionId })
        .update({ resolved: true, resolved_at: new Date() });
    });
    expect(await inboxKeys()).toContain(s.key);
    await withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: siblingId })
      .update({ status: 'resolved', resolved_at: new Date() }));
    expect(await inboxKeys()).not.toContain(s.key);
  });

  it('keeps the receive alert until every held unit of one exception is resolved', async () => {
    const variantId = fx.variants[0].lasyncro_variant_id;
    const { receiveJobId, taskIds } = await withTenant(shopId, async (trx) => {
      const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `d4b ${crypto.randomUUID()}` }).returning('id');
      const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
      const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
      const [line] = await trx('receive_job_lines').insert({
        shop_id: shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: variantId, quantity_expected: 2,
      }).returning('receive_job_line_id');
      const [exception] = await trx('receive_exceptions').insert({
        shop_id: shopId, receive_job_id: job.receive_job_id, receive_job_line_id: line.receive_job_line_id,
        lasyncro_variant_id: variantId, exception_type: 'defect', quantity_affected: 2,
        raised_by: fx.shop.ownerId, raised_at: new Date(),
      }).returning('receive_exception_id');
      const ids: string[] = [crypto.randomUUID(), crypto.randomUUID()];
      for (const problem_task_id of ids) {
        await trx('problem_center_tasks').insert({
          problem_task_id, shop_id: shopId, status: 'open', source: 'receive',
          source_exception_id: exception.receive_exception_id, lasyncro_variant_id: variantId, quantity: 1,
          exception_type: 'defect', problem_bin_location: 'PROBLEM', notes: 'd4b-review',
        });
      }
      await fireReceiveExceptionAlert(trx, { shopId, receiveJobId: job.receive_job_id, lasyncroVariantId: variantId, exceptionType: 'defect' });
      return { receiveJobId: job.receive_job_id as string, taskIds: ids };
    });
    const key = `wms:receive:exception:${receiveJobId}:${variantId}`;
    const done = (id: string) => withTenant(shopId, (trx) => trx('problem_center_tasks')
      .where({ problem_task_id: id }).update({ status: 'resolved', resolved_at: new Date() }));
    await done(taskIds[0]);
    expect(await inboxKeys()).toContain(key);
    await done(taskIds[1]);
    expect(await inboxKeys()).not.toContain(key);
  });
});

describe('3 · reconciliation under PostgreSQL concurrency', () => {
  /** A released notice whose batch no longer exists: stale by the canonical record. */
  async function staleNotice() {
    const batchId = crypto.randomUUID();
    const key = `wms:batch:released:${batchId}`;
    await withTenant(shopId, (trx) => trx('alerts').insert({
      shop_id: shopId, alert_key: key, source: 'wms', alert_type: 'wms_batch_released', severity: 'info',
      title: 't', message: 'm', entity_id: batchId, entity_type: 'pick_batch', is_active: true,
      category: 'warehouse_floor', audience: 'operator',
    }));
    return key;
  }
  const stowTask = (trx: any, stowTaskId: string) => trx('problem_center_tasks').insert({
    shop_id: shopId, status: 'open', source: 'stow', source_exception_id: stowTaskId,
    lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, quantity: 1, exception_type: 'damaged',
    problem_bin_location: 'PROBLEM', notes: 'd4b-review',
  });
  const raiseStow = async (trx: any, stowTaskId: string) => {
    await stowTask(trx, stowTaskId);
    await fireStowExceptionAlert(trx, { shopId, stowTaskId, exceptionType: 'damaged', quantity: 1 });
  };
  /** Runs `work` in a transaction that stays open until release(). */
  function held<T>(work: (trx: any) => Promise<T>) {
    let release!: () => void;
    let ready!: (value: T) => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const result = new Promise<T>((resolve) => { ready = resolve; });
    const committed = withTenant(shopId, async (trx) => { ready(await work(trx)); await gate; });
    return { result, committed, release };
  }
  const unblocked = <T>(work: Promise<T>) => {
    let timer: NodeJS.Timeout;
    return Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('BLOCKED')), 4_000);
    })]).finally(() => clearTimeout(timer));
  };

  it('takes no row lock and writes nothing when nothing has settled', async () => {
    const stowTaskId = crypto.randomUUID();
    await withTenant(shopId, (trx) => raiseStow(trx, stowTaskId));
    await retireNow();
    const version = () => withTenant(shopId, (trx) => trx('alerts')
      .where({ shop_id: shopId, is_active: true }).orderBy('id')
      .select(trx.raw('id, xmin::text AS xmin, xmax::text AS xmax')));
    const before = await version();
    expect(before.length).toBeGreaterThan(0);
    expect(await retireNow()).toBe(0);
    expect(await version()).toEqual(before);
  });

  it('neither waits for nor retires an obligation being raised again', async () => {
    const stowTaskId = crypto.randomUUID();
    const key = `wms:stow:exception:${stowTaskId}:damaged`;
    await withTenant(shopId, (trx) => raiseStow(trx, stowTaskId));
    await withTenant(shopId, (trx) => trx('problem_center_tasks')
      .where({ source_exception_id: stowTaskId }).update({ status: 'resolved', resolved_at: new Date() }));
    const producer = held((trx) => raiseStow(trx, stowTaskId));
    try {
      await producer.result;
      await unblocked(retireNow());
    } finally {
      producer.release();
      await producer.committed;
    }
    await retireNow();
    expect((await alertRow(key)).is_active).toBe(true);
  });

  it('is idempotent across concurrent readers', async () => {
    await retireNow();
    const key = await staleNotice();
    const first = held(retire);
    try {
      expect(await first.result).toBe(1);
      expect(await unblocked(retireNow())).toBe(0);
    } finally {
      first.release();
      await first.committed;
    }
    const settled = await alertRow(key);
    expect(settled.is_active).toBe(false);
    expect(await retireNow()).toBe(0);
    expect((await alertRow(key)).resolved_at).toEqual(settled.resolved_at);
  });

  it('leaves the alert untouched when the surrounding transaction rolls back', async () => {
    await retireNow();
    const key = await staleNotice();
    await expect(withTenant(shopId, async (trx) => {
      expect(await retire(trx)).toBe(1);
      throw new Error('ROLLBACK');
    })).rejects.toThrow('ROLLBACK');
    expect(await alertRow(key)).toMatchObject({ is_active: true, resolved_at: null });
  });
});

describe('4 · claimable pending batches', () => {
  it('keeps the released notice when an unclaimed assignment expires back to the pool', async () => {
    const batch = await release(fx, fx.A.userId);
    await withTenant(shopId, (trx) => trx('pick_batches').where({ pick_batch_id: batch.batchId })
      .update({ pick_assigned_at: trx.raw(`now() - interval '2 days'`) }));
    const { expired } = await withTenant(shopId, (trx) => expireStalePickAssignments(trx, shopId));
    expect(expired).toContain(batch.batchId);
    expect(await inboxKeys()).toContain(`wms:batch:released:${batch.batchId}`);
  });
});
