// D4-B canonical Problem Center identity and verified resolution. Real routes
// and PostgreSQL under the restricted role; only the push transport is replaced.
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { retireResolvedAlerts } from 'api-src/services/alerts/operationalAlertLifecycle';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { expireStalePickAssignments } from 'api-src/services/wms/pickAssignment.service';
import { createProblemCenterTask } from 'api-src/services/wms/problemCenterTask.service';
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


const taskRow = (id: string) => withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: id }).first('*'));
const exceptionRow = (id: string) => withTenant(shopId, (trx) => trx('pick_exceptions').where({ pick_exception_id: id }).first('*'));
const queueTask = async (id: string) => {
  const res = await request(app).get('/api/v1/wms/problem-center?include=recent_resolved').set(owner());
  expect(res.status).toBe(200);
  return res.body.problem_tasks.find((t: any) => t.problem_task_id === id);
};
const resolve = (taskId: string, resolution_action: string, notes?: string) =>
  request(app).post(`/api/v1/wms/problem-center/${taskId}/resolve`).set(owner())
    .send({ resolution_action, resolution_notes: notes });
const movements = async () => Number((await withTenant(shopId, (trx) =>
  trx('inventory_movements').where({ shop_id: shopId }).count('* as n')))[0].n);

/** A second task on the same source exception, linked the legacy way only. */
async function sibling(s: Awaited<ReturnType<typeof shortage>>, exceptionType: string) {
  const id = crypto.randomUUID();
  await withTenant(shopId, (trx) => trx('problem_center_tasks').insert({
    problem_task_id: id, shop_id: shopId, status: 'open', source: 'pick', source_exception_id: s.exceptionId,
    lasyncro_variant_id: s.allocation.lasyncro_variant_id, quantity: 1, exception_type: exceptionType,
    problem_bin_location: `WH-${shopId}-PROBLEM`, notes: 'd4b-identity',
  }));
  return id;
}

describe('one source exception, one identity', () => {
  it('reuses the linked task instead of creating another for the same exception', async () => {
    const s = await shortage();
    const input = {
      shopId, source: 'pick' as const, sourceExceptionId: s.exceptionId,
      lasyncroVariantId: s.allocation.lasyncro_variant_id, quantity: 1, exceptionType: 'short_pick',
    };
    const again = await withTenant(shopId, (trx) => createProblemCenterTask(trx, input));
    expect(again).toMatchObject({ created: false, problem_task_id: s.taskId });
  });

  it('projects the shared source key for linked tasks', async () => {
    const s = await shortage();
    const other = await sibling(s, 'wrong_item');
    expect((await queueTask(s.taskId)).source_exception_key).toBe(s.exceptionId);
    expect((await queueTask(other)).source_exception_key).toBe(s.exceptionId);
  });
});

describe('investigation and transfer are not completion', () => {
  it('reports an investigation as unresolved and leaves the exception outstanding', async () => {
    const s = await shortage();
    const res = await resolve(s.taskId, 'find_replacement');
    expect(res.body).toMatchObject({ status: 'investigating', resolved: false });
    expect((await exceptionRow(s.exceptionId)).resolved).toBe(false);
    expect(await inboxKeys()).toContain(s.key);
  });

  it('refuses a recount for a live order and creates no count', async () => {
    const s = await shortage();
    const counts = await countTasks();
    expect((await transfer(s.taskId)).status).toBe(409);
    expect(await countTasks()).toBe(counts);
  });

  it('reports a recount transfer as a transfer, with one count under concurrent submits', async () => {
    const s = await cancelledShortage();
    const counts = await countTasks();
    const stock = await movements();
    const results = await Promise.all([transfer(s.taskId), transfer(s.taskId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await countTasks()).toBe(counts + 1);
    expect(await movements()).toBe(stock);
    expect(results.find((r) => r.status === 200)!.body).toMatchObject({ resolved: false, transferred_to_count: true });
    expect((await exceptionRow(s.exceptionId)).resolved).toBe(false);
  });
});

describe('a shared source stays open until every obligation is settled', () => {
  it('closes the exception with its last task only', async () => {
    const s = await cancelledShortage();
    const other = await sibling(s, 'wrong_item');
    expect((await transfer(s.taskId)).status).toBe(200);
    const investigated = await resolve(other, 'find_replacement');
    expect(investigated.status).toBe(200);
    expect((await exceptionRow(s.exceptionId)).resolved).toBe(false);
    expect(await inboxKeys()).toContain(s.key);
  });
});

describe('recount association is exact', () => {
  const state = async (s: { taskId: string; key: string }) => ({
    history: (await queueTask(s.taskId)).transfer_count_status,
    outstanding: (await inboxKeys()).includes(s.key),
  });
  const unsettled = { history: null, outstanding: true };
  /** Re-raises the notice so each probe starts from an active alert. */
  const reopen = (key: string) => withTenant(shopId, (trx) => trx('alerts')
    .where({ shop_id: shopId, alert_key: key }).update({ is_active: true, resolved_at: null }));

  async function transferred() {
    const s = await cancelledShortage();
    expect((await transfer(s.taskId)).status).toBe(200);
    return { ...s, notes: (await taskRow(s.taskId)).resolution_notes as string };
  }
  const patch = (id: string, values: Record<string, unknown>) =>
    withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: id }).update(values));

  it.each([
    ['variant', () => ({ lasyncro_variant_id: fx.variants[1].lasyncro_variant_id })],
    ['bin', () => ({ location_code: `WH-${shopId}-PROBLEM` })],
  ])('ignores a count whose line is for another %s', async (_what, wrong) => {
    const s = await transferred();
    const countId = /\(([0-9a-f-]{36})\)/.exec(s.notes)![1];
    await withTenant(shopId, (trx) => trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_task_id: countId, lasyncro_variant_id: s.allocation.lasyncro_variant_id })
      .update(wrong()));
    await reopen(s.key);
    expect(await state(s)).toEqual(unsettled);
  });

  it('ignores a count id that only appears in the operator note', async () => {
    const real = await transferred();
    const realCount = /\(([0-9a-f-]{36})\)/.exec(real.notes)![1];
    const s = await transferred();
    await patch(s.taskId, {
      resolution_notes: `Transferred to recount X (${crypto.randomUUID()}); order ${s.orderId} cancelled. see ${realCount}`,
    });
    await reopen(s.key);
    expect(await state(s)).toEqual(unsettled);
  });

  it('keeps a transfer outstanding when the order is not cancelled', async () => {
    const counted = await transferred();
    const countId = /\(([0-9a-f-]{36})\)/.exec(counted.notes)![1];
    const live = await shortage();
    // A historical handoff recorded against a live order, naming a count of the same product and bin.
    await patch(live.taskId, {
      status: 'resolved', resolution_action: 'transfer_to_recount', resolved_at: new Date(),
      resolution_notes: `Transferred to recount X (${countId}); order ${live.orderId} cancelled.`,
    });
    expect(await state(live)).toEqual(unsettled);
  });
});

describe('manual report linked to a source exception (POST /problem-center)', () => {
  const report = (s: Awaited<ReturnType<typeof shortage>>, source = 'pick', exception_type = 'short_pick') =>
    request(app).post('/api/v1/wms/problem-center').set(owner()).send({
      source, source_exception_id: s.exceptionId, lasyncro_variant_id: s.allocation.lasyncro_variant_id,
      quantity: 1, exception_type,
    });
  const effects = (exceptionId: string) => withTenant(shopId, async (trx) => ({
    tasks: (await trx('problem_center_tasks').where({ shop_id: shopId })
      .where((q) => q.where({ source_exception_id: exceptionId }).orWhere({ source_pick_exception_id: exceptionId }))
      .select('problem_task_id', 'source_exception_id', 'source_pick_exception_id')),
    printJobs: Number((await trx('barcode_print_jobs').where({ shop_id: shopId }).count('* as n'))[0].n),
    sequence: Number((await trx('shop_wms_settings').where({ shop_id: shopId }).first('prob_label_sequence')).prob_label_sequence),
  }));
  const dropTask = (id: string) => withTenant(shopId, (trx) => trx('problem_center_tasks').where({ problem_task_id: id }).delete());

  it.each([['pick', 'short_pick'], ['pack', 'missing_item']])('reuses the existing task on a %s replay with no label or print job', async (source, type) => {
    const s = await shortage();
    const before = await effects(s.exceptionId);
    const res = await report(s, source, type);
    expect({ status: res.status, id: res.body.problem_task_id }).toEqual({ status: 200, id: s.taskId });
    expect(await effects(s.exceptionId)).toEqual(before);
  });

  it('reuses a legacy link held only in source_exception_id', async () => {
    const s = await shortage();
    await dropTask(s.taskId);
    const legacy = await sibling(s, 'short_pick');
    const before = await effects(s.exceptionId);
    expect((await report(s)).body.problem_task_id).toBe(legacy);
    expect(await effects(s.exceptionId)).toEqual(before);
  });

  it('creates one task, label and print job under concurrent reports, linked both ways', async () => {
    const s = await shortage();
    await dropTask(s.taskId);
    const before = await effects(s.exceptionId);
    const results = await Promise.all([report(s), report(s), report(s)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.problem_task_id)).size).toBe(1);
    const after = await effects(s.exceptionId);
    expect(after.tasks).toEqual([expect.objectContaining({
      source_exception_id: s.exceptionId, source_pick_exception_id: s.exceptionId })]);
    expect([after.printJobs - before.printJobs, after.sequence - before.sequence]).toEqual([1, 1]);
  });
});
