import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, seedOrder, type Fx } from './pick-assign-sf-01.fixture';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { changeProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';
import * as recoveryService from 'api-src/services/wms/packRegistrationRecovery.service';
const uuid = () => crypto.randomUUID();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;
const saved = { cycles: process.env.PACK_EXCEPTION_CYCLES_ENABLED, registration: process.env.PROBLEM_BIN_REGISTRATION_ENABLED };
beforeAll(() => { process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true'; process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true'; });
afterAll(async () => { for (const [key, value] of [['PACK_EXCEPTION_CYCLES_ENABLED', saved.cycles], ['PROBLEM_BIN_REGISTRATION_ENABLED', saved.registration]]) { if (value === undefined) delete process.env[key!]; else process.env[key!] = value; } await db.destroy(); });
jest.setTimeout(240_000);
async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `CERT-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const root = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: root.warehouse_id, location_code: bin,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx) });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: rootOf(fx) })
      .where('available_quantity', '>=', qty)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]), available_quantity: trx.raw('available_quantity - ?', [qty]) })).toBe(1);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date() });
  });
  return bin;
}

async function problemBin(shopId: number) {
  return withTenant(shopId, async (trx) => {
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const code = `CERT-PB-${crypto.randomBytes(3).toString('hex')}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: code, type: 'bin',
      parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: code, updated_at: trx.fn.now() });
    return code;
  });
}

async function labelledUnits(fx: Fx, variantId: string, bin: string, count: number) {
  const shopId = fx.shop.shopId;
  return withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `CERT ${uuid()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id,
      lasyncro_variant_id: variantId, quantity_expected: count }).returning('receive_job_line_id');
    for (let i = 1; i <= count; i++) {
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`,
        lasyncro_variant_id: variantId, receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed',
        current_location_code: bin, label_printed_at: new Date() });
    }
    return (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id })
      .orderBy('id').pluck('lasyncro_unit_id')) as string[];
  });
}

/** Order of `qty` labelled units picked exactly (or short with `found` LSUs); Pack session open by A. */
async function labelledOrder(qty: number, found = qty) {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const v = fx.variants[0];
  const bin = await stockBin(fx, v.lasyncro_variant_id, qty);
  const lsus = await labelledUnits(fx, v.lasyncro_variant_id, bin, qty);
  const pb = await problemBin(shopId);
  const orderId = await seedOrder(shopId, v, qty);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const picked = lsus.slice(0, found);
  const pick = found === qty
    ? await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
        reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, quantity_confirmed: qty,
        lasyncro_unit_ids: picked, pick_claim_generation: gen })
    : await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(bearer(fx.A.token)).send({
        lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
        reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, exception_type: 'short_pick',
        stage: 'pick', quantity_required: qty, quantity_found: found, lasyncro_unit_ids: picked,
        device_event_id: uuid(), pick_claim_generation: gen });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  const lineId = alloc.lasyncro_line_item_id as string;
  const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(fx.A.token)).send({});
  expect(open.status).toBe(200);
  const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id })
    .first('barcode'))).barcode as string;
  return { fx, shopId, v, bin, pb, lsus, picked, orderId, batchId, lineId, sessionId: open.body.pack_session.id as string, barcode };
}
type L = Awaited<ReturnType<typeof labelledOrder>>;

const reportDefect = (l: L, lsu: string, eventId = uuid()) =>
  request(app).post(`/api/v1/wms/batch/${l.batchId}/exception`).set(bearer(l.fx.A.token)).send({
    lasyncro_line_item_id: l.lineId, lasyncro_variant_id: l.v.lasyncro_variant_id, exception_type: 'product_defect',
    stage: 'pack', quantity_required: 1, quantity_found: 0, lasyncro_unit_id: lsu, device_event_id: eventId,
    pack_session_id: l.sessionId });


const route = '/api/v1/wms/problem-bin/pack-outbound/register';
const snapshot = (shopId: number) => withTenant(shopId, async trx => ({
  movements: await trx('inventory_movements').where({ shop_id: shopId }).orderBy('lasyncro_inventory_movement_id').select('*'),
  truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy(['lasyncro_variant_id', 'location_code']).select('*'),
  registrations: await trx('problem_bin_registration_operations').where({ shop_id: shopId }).select('*'),
  units: await trx('inventory_units').where({ shop_id: shopId }).orderBy('id').select('*'),
}));
it('real HTTP preview is mutation-free; scope/session/custody refusals and actor-isolated replay preserve inventory', async () => {
  const l = await labelledOrder(2);
  const report = await reportDefect(l, l.picked[0]);
  expect(report.status).toBe(201);
  const cycle = report.body.exception_cycle_id;
  expect(cycle).toEqual(expect.any(String));
  const base = { batch_id: l.batchId, order_id: l.orderId, cycle_id: cycle, pack_session_id: l.sessionId,
    lasyncro_unit_id: l.picked[0], problem_bin_location: l.pb };
  const before = await snapshot(l.shopId);
  expect((await request(app).post(route).send({ ...base, confirm: false })).status).toBe(401);
  const preview = await request(app).post(route).set(bearer(l.fx.A.token)).send({ ...base, confirm: false });
  expect({ status: preview.status, body: preview.body }).toMatchObject({ status: 200, body: { preview: true, lasyncro_unit_id: l.picked[0], order_id: l.orderId } });
  expect(await snapshot(l.shopId)).toEqual(before);
  const wrongCycle = await request(app).post(route).set(bearer(l.fx.A.token)).send({ ...base, confirm: false, cycle_id: uuid() });
  expect(wrongCycle.body.error).toBe('PACK_OUTBOUND_SCOPE_INVALID');
  const foreign = await request(app).post(route).set(bearer(l.fx.B.token)).send({ ...base, confirm: false });
  expect(foreign.body.error).toBe('PACK_SESSION_SUPERSEDED');
  const payload = { ...base, confirm: true, operation_id: uuid(), custody_version: preview.body.custody_version };
  const stale = await request(app).post(route).set(bearer(l.fx.A.token)).send({ ...payload, custody_version: 'stale' });
  expect(stale.status).toBe(409);
  expect(stale.body.error).toBe('FREE_STOW_CUSTODY_CHANGED');
  expect(await snapshot(l.shopId)).toEqual(before);
  const confirmed = await request(app).post(route).set(bearer(l.fx.A.token)).send(payload);
  expect({ status: confirmed.status, body: confirmed.body }).toMatchObject({ status: 200, body: { preview: false, custody_basis: 'outbound', movement_ids: [] } });
  const after = await snapshot(l.shopId);
  expect(after.movements).toEqual(before.movements);
  expect(after.truth).toEqual(before.truth);
  expect(after.registrations).toHaveLength(1);
  const replay = await request(app).post(route).set(bearer(l.fx.A.token)).send(payload);
  expect(replay.status).toBe(200); expect(replay.body).toEqual(confirmed.body);
  expect(await snapshot(l.shopId)).toEqual(after);
  const registrationFlag=process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
  const cycleFlag=process.env.PACK_EXCEPTION_CYCLES_ENABLED;
  try {
    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';
    process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'false';
    const ungatedReplay=await request(app).post(route).set(bearer(l.fx.A.token)).send(payload);
    expect(ungatedReplay.status).toBe(200);
    expect(ungatedReplay.body).toEqual(confirmed.body);
    expect(await snapshot(l.shopId)).toEqual(after);
  } finally {
    if(registrationFlag===undefined)delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;else process.env.PROBLEM_BIN_REGISTRATION_ENABLED=registrationFlag;
    if(cycleFlag===undefined)delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;else process.env.PACK_EXCEPTION_CYCLES_ENABLED=cycleFlag;
  }
  const released = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/release`)
    .set(bearer(l.fx.A.token)).send({ pack_session_id: l.sessionId });
  expect(released.status).toBe(200);
  const bOpen = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.B.token)).send({});
  expect(bOpen.status).toBe(200);
  const ack = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/custody-ack`)
    .set(bearer(l.fx.B.token)).send({ pack_session_id: bOpen.body.pack_session.id });
  expect(ack.status).toBe(200);
  const otherActor = await request(app).post(route).set(bearer(l.fx.B.token)).send({ ...payload, pack_session_id: bOpen.body.pack_session.id });
  expect(otherActor.body.error).toBe('PROBLEM_BIN_REPLAY_CONFLICT');
  expect(await snapshot(l.shopId)).toEqual(after);
  await withTenant(l.shopId, async trx => {
    await unwindCancelledOrder(trx, l.shopId, l.orderId);
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: l.orderId }).update({ status: 'cancelled' });
  });
  const queue = await request(app).get('/api/v1/wms/problem-center').set(bearer(l.fx.shop.ownerToken));
  expect(queue.status).toBe(200);
  expect(queue.body.pack_cycles[0]).toMatchObject({ cancelled: true, outbound_registrations: [
    { registration_id: payload.operation_id, lasyncro_unit_id: l.picked[0], problem_bin_location: l.pb } ] });
});
it('additive order and Problem Center fields are tenant scoped and require canonical recovery visibility', async () => {
  const l = await labelledOrder(2, 1);
  const open = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.A.token)).send({});
  expect(open.status).toBe(200);
  expect(open.body.line_items[0].open_shortages).toEqual([expect.objectContaining({ exception_type: 'short_pick', deficit: 1 })]);
  const source = open.body.line_items[0].open_shortages[0].source_exception_id;
  const linked = await request(app).post(`/api/v1/wms/batch/${l.batchId}/exception`).set(bearer(l.fx.A.token)).send({
    stage: 'pack', exception_type: 'short_pick', lasyncro_line_item_id: l.lineId, lasyncro_variant_id: l.v.lasyncro_variant_id,
    quantity_required: 2, quantity_found: 1, source_exception_id: source, device_event_id: uuid(), pack_session_id: l.sessionId });
  expect(linked.status).toBe(201);
  const refreshed = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.A.token)).send({});
  expect(refreshed.body.exception_cycle_id).toBe(linked.body.exception_cycle_id);
  const stockBefore = await snapshot(l.shopId);
  const warehouseStock = await request(app).post(route).set(bearer(l.fx.A.token)).send({ confirm: false,
    batch_id: l.batchId, order_id: l.orderId, cycle_id: linked.body.exception_cycle_id, pack_session_id: l.sessionId,
    lasyncro_unit_id: l.lsus[1], problem_bin_location: l.pb });
  expect(warehouseStock.status).toBe(409);
  expect(await snapshot(l.shopId)).toEqual(stockBefore);
  const list = (token: string) => request(app).get('/api/v1/wms/problem-center').set(bearer(token));
  const beforeGrant=await list(l.fx.A.token);
  expect(beforeGrant.status).toBe(403);
  expect(beforeGrant.body.pack_cycles).toBeUndefined();
  await withTenant(l.shopId, trx => changeProblemCenterAccess(trx, l.shopId, l.fx.shop.ownerId, l.fx.A.userId, true));
  const visible = await list(l.fx.A.token);
  expect(visible.status).toBe(200);
  expect(visible.body.pack_cycles).toEqual([expect.objectContaining({ lasyncro_order_id: l.orderId, exception_cycle_id: linked.body.exception_cycle_id })]);
  const other = await fixture();
  expect((await list(other.shop.ownerToken)).body.pack_cycles).toEqual([]);
  const foreignOrder = await request(app).post(route).set(bearer(other.shop.ownerToken)).send({ confirm: false,
    batch_id: l.batchId, order_id: l.orderId, cycle_id: linked.body.exception_cycle_id, pack_session_id: l.sessionId,
    lasyncro_unit_id: l.picked[0], problem_bin_location: l.pb });
  expect(foreignOrder.status).toBe(409);
  expect(foreignOrder.body.error).toBe('PACK_ORDER_NOT_IN_BATCH');
  expect(await snapshot(l.shopId)).toEqual(stockBefore);
});

it('reconstructs exact registration receipts across independent Pack reads and concurrent confirms', async () => {
  const l = await labelledOrder(2);
  const event = uuid();
  const url = `/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/registration-recovery`;
  const read = () => request(app).get(url).set(bearer(l.fx.A.token)).set('X-Pack-Session-Id', l.sessionId);
  const first = await read();
  expect(first.status).toBe(200);
  expect(first.headers['cache-control']).toBe('no-store');
  expect(first.body).toMatchObject({ cycle_state: 'none', reports: [] });
  const a = await reportDefect(l, l.picked[0], event);
  expect(a.status).toBe(201);
  expect((await reportDefect(l, l.picked[1])).status).toBe(201);
  const pending = await read().query({ report_event_id: event });
  expect(pending.body.report_event.state).toBe('committed');
  expect(pending.body.reports.map((r: any) => r.registration_state)).toEqual(['not_registered', 'not_registered']);
  const before = await snapshot(l.shopId);
  const base = { batch_id: l.batchId, order_id: l.orderId, cycle_id: a.body.exception_cycle_id, pack_session_id: l.sessionId,
    lasyncro_unit_id: l.picked[0], problem_bin_location: l.pb };
  const send = (body: object) => request(app).post(route).set(bearer(l.fx.A.token)).send(body);
  const preview = await send({ ...base, confirm: false });
  expect(preview.status).toBe(200);
  const payload = { ...base, confirm: true, custody_version: preview.body.custody_version, operation_id: uuid() };
  const attempts = await Promise.all([send(payload), send(payload)]);
  expect(attempts.some(r => r.status === 200)).toBe(true);
  const after = await snapshot(l.shopId);
  expect(after.registrations).toHaveLength(1);
  expect(after.movements).toEqual(before.movements);
  expect(after.truth).toEqual(before.truth);
  const observed = await read();
  expect(observed.body).toMatchObject({ pack_gate: 'blocked', cycle_state: 'open' });
  expect(observed.body.reports).toEqual(expect.arrayContaining([
    expect.objectContaining({ lasyncro_unit_id: l.picked[0], registration_state: 'registered',
      receipt: { operation_id: payload.operation_id, problem_bin_location: l.pb } }),
    expect.objectContaining({ lasyncro_unit_id: l.picked[1], registration_state: 'not_registered', receipt: null }),
  ]));
  const other = await fixture();
  for (const token of [other.A.token, l.fx.B.token]) {
    const denied = await request(app).get(url).set(bearer(token)).set('X-Pack-Session-Id', l.sessionId);
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(denied.body.reports).toBeUndefined();
  }
  expect(await snapshot(l.shopId)).toEqual(after);
});

// SF-PACK-INTEGRATION-ALIGNMENT-001 — final registration-recovery certification (C5, C7, C9, C10, isolation).
const recoveryUrl = (l: L, batch = l.batchId, order = l.orderId) => `/api/v1/wms/batch/${batch}/pack/orders/${order}/registration-recovery`;
const readAs = (l: L, token: string, session: string, batch?: string, order?: string) =>
  request(app).get(recoveryUrl(l, batch, order)).set(bearer(token)).set('X-Pack-Session-Id', session);
const unitRow = (body: any, lsu: string) => body.reports.find((r: any) => r.lasyncro_unit_id === lsu);
const actualRecovery = jest.requireActual('api-src/services/wms/packRegistrationRecovery.service').readPackRegistrationRecovery;
async function captureTrxSettings(call: () => Promise<any>) {
  const seen: any = {};
  const spy = jest.spyOn(recoveryService, 'readPackRegistrationRecovery').mockImplementationOnce(async (trx: any, scope: any) => {
    seen.isolation = (await trx.raw('SHOW transaction_isolation')).rows[0].transaction_isolation;
    seen.readOnly = (await trx.raw('SHOW transaction_read_only')).rows[0].transaction_read_only;
    seen.tenant = (await trx.raw(`SELECT current_setting('app.current_tenant', true) AS t`)).rows[0].t;
    seen.writeError = await trx.transaction((s: any) => s('pack_order_sessions').where({ id: scope.sessionId }).update({ status: 'active' }))
      .then(() => null, (e: any) => e.code);
    return actualRecovery(trx, scope);
  });
  try { return { res: await call(), seen }; } finally { spy.mockRestore(); }
}
async function registered(l: L) {
  const a = await reportDefect(l, l.picked[0]);
  expect(a.status).toBe(201);
  const base = { batch_id: l.batchId, order_id: l.orderId, cycle_id: a.body.exception_cycle_id, pack_session_id: l.sessionId,
    lasyncro_unit_id: l.picked[0], problem_bin_location: l.pb };
  const preview = await request(app).post(route).set(bearer(l.fx.A.token)).send({ ...base, confirm: false });
  expect(preview.status).toBe(200);
  return { cycle: a.body.exception_cycle_id as string, payload: { ...base, confirm: true, custody_version: preview.body.custody_version } };
}

it('isolation: GET runs REPEATABLE READ READ ONLY and open runs REPEATABLE READ, both under tenant context', async () => {
  const l = await labelledOrder(1);
  const get = await captureTrxSettings(() => readAs(l, l.fx.A.token, l.sessionId));
  expect(get.res.status).toBe(200);
  expect(get.seen).toEqual({ isolation: 'repeatable read', readOnly: 'on', tenant: String(l.shopId), writeError: '25006' });
  const open = await captureTrxSettings(() => request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`)
    .set(bearer(l.fx.A.token)).send({}));
  expect(open.res.status).toBe(200);
  expect(open.seen).toMatchObject({ isolation: 'repeatable read', readOnly: 'off', tenant: String(l.shopId), writeError: null });
});

it('C5/C7: a second authorized session recovers the committed receipt; wrong batch, order or session recovers nothing', async () => {
  const l = await labelledOrder(2);
  const { payload } = await registered(l);
  const op = uuid();
  expect((await request(app).post(route).set(bearer(l.fx.A.token)).send({ ...payload, operation_id: op })).status).toBe(200);
  const before = await snapshot(l.shopId);
  for (const [batch, order, session] of [[uuid(), l.orderId, l.sessionId], [l.batchId, uuid(), l.sessionId], [l.batchId, l.orderId, uuid()]]) {
    const wrong = await readAs(l, l.fx.A.token, session, batch, order);
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(wrong.body.reports).toBeUndefined();
    expect(JSON.stringify(wrong.body)).not.toContain(op);
  }
  expect((await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/release`)
    .set(bearer(l.fx.A.token)).send({ pack_session_id: l.sessionId })).status).toBe(200);
  const stale = await readAs(l, l.fx.A.token, l.sessionId);
  expect(stale.status).toBeGreaterThanOrEqual(400);
  expect(stale.body.reports).toBeUndefined();
  const bOpen = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.B.token)).send({});
  expect(bOpen.status).toBe(200);
  expect(bOpen.body.registration_recovery.reports).toEqual(expect.arrayContaining([expect.objectContaining({
    lasyncro_unit_id: l.picked[0], registration_state: 'registered', receipt: { operation_id: op, problem_bin_location: l.pb } })]));
  const bSession = bOpen.body.pack_session.id as string;
  const bRead = await readAs(l, l.fx.B.token, bSession);
  expect(bRead.status).toBe(200);
  expect(bRead.body).toMatchObject({ operator_id: l.fx.B.userId, pack_session_id: bSession, cycle_state: 'open', pack_gate: 'blocked' });
  expect(unitRow(bRead.body, l.picked[0])).toMatchObject({ registration_state: 'registered', receipt: { operation_id: op, problem_bin_location: l.pb } });
  expect((await readAs(l, l.fx.A.token, bSession)).body.reports).toBeUndefined();
  const after = await snapshot(l.shopId);
  expect(after.movements).toEqual(before.movements);
  expect(after.truth).toEqual(before.truth);
  expect(after.registrations).toEqual(before.registrations);
});

it('C9: competing operation ids converge on one receipt; reads racing the write never see a partial or foreign receipt', async () => {
  const l = await labelledOrder(2);
  const { payload } = await registered(l);
  const before = await snapshot(l.shopId);
  const ops = [uuid(), uuid()];
  const send = (op: string) => request(app).post(route).set(bearer(l.fx.A.token)).send({ ...payload, operation_id: op });
  const read = () => readAs(l, l.fx.A.token, l.sessionId);
  const results = await Promise.all([read(), send(ops[0]), read(), send(ops[1]), read(), read()]);
  const writes = [results[1], results[3]];
  const after = await snapshot(l.shopId);
  expect(after.registrations).toHaveLength(1);
  const winner = after.registrations[0].operation_id as string;
  expect(ops).toContain(winner);
  const ok = writes.filter(r => r.status === 200);
  expect(ok).toHaveLength(1);
  expect(ok[0].body).toMatchObject({ preview: false });
  const loser = writes.find(r => r.status !== 200)!;
  expect(loser.status).toBeGreaterThanOrEqual(400);
  for (const r of [results[0], results[2], results[4], results[5]]) {
    expect(r.status).toBe(200);
    const row = unitRow(r.body, l.picked[0]);
    expect(['not_registered', 'registered']).toContain(row.registration_state);
    if (row.registration_state === 'registered') expect(row.receipt).toEqual({ operation_id: winner, problem_bin_location: l.pb });
    else expect(row.receipt).toBeNull();
  }
  for (const op of ops) {
    const replay = await send(op);
    if (op === winner) expect(replay.status).toBe(200); else expect(replay.status).toBeGreaterThanOrEqual(400);
  }
  const final = await read();
  expect(unitRow(final.body, l.picked[0])).toMatchObject({ registration_state: 'registered', receipt: { operation_id: winner } });
  const end = await snapshot(l.shopId);
  expect(end.registrations).toEqual(after.registrations);
  expect(end.movements).toEqual(before.movements);
  expect(end.truth).toEqual(before.truth);
});

it('C10: hold, resolved / fresh-verification and a newer active cycle are derived from server state', async () => {
  const l = await labelledOrder(2, 1);
  const open = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.A.token)).send({});
  const source = open.body.line_items[0].open_shortages[0].source_exception_id;
  const linked = await request(app).post(`/api/v1/wms/batch/${l.batchId}/exception`).set(bearer(l.fx.A.token)).send({
    stage: 'pack', exception_type: 'short_pick', lasyncro_line_item_id: l.lineId, lasyncro_variant_id: l.v.lasyncro_variant_id,
    quantity_required: 2, quantity_found: 1, source_exception_id: source, device_event_id: uuid(), pack_session_id: l.sessionId });
  expect(linked.status).toBe(201);
  const first = linked.body.exception_cycle_id as string;
  const hold = await readAs(l, l.fx.A.token, l.sessionId);
  expect(hold.body).toMatchObject({ cycle_state: 'open', exception_cycle_id: first, pack_gate: 'blocked' });
  expect(hold.body.reports).toEqual([expect.objectContaining({ source_exception_id: source, registration_state: 'not_applicable', receipt: null })]);
  await withTenant(l.shopId, trx => changeProblemCenterAccess(trx, l.shopId, l.fx.shop.ownerId, l.fx.A.userId, true));
  const acquired = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${l.orderId}/lines/${l.lineId}/replacement`)
    .set(bearer(l.fx.A.token)).send({ batch_id: l.batchId, cycle_id: first, source_exception_id: source, kind: 'located_original',
      location_code: l.bin, quantity: 1, lsus: [l.lsus[1]], operation_id: uuid(), confirm: true });
  expect({ status: acquired.status, body: acquired.body }).toMatchObject({ status: 200 });
  const resolved = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${l.orderId}/resolve`).set(bearer(l.fx.A.token))
    .send({ batch_id: l.batchId, cycle_id: first, operation_id: uuid(), confirm: true });
  expect({ status: resolved.status, body: resolved.body }).toMatchObject({ status: 200 });
  const reopened = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/open`).set(bearer(l.fx.A.token)).send({});
  expect(reopened.status).toBe(200);
  const s2 = reopened.body.pack_session.id as string;
  if (reopened.body.pack_session.custody_ack_required) {
    expect((await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/custody-ack`)
      .set(bearer(l.fx.A.token)).send({ pack_session_id: s2 })).status).toBe(200);
  }
  const fresh = await readAs(l, l.fx.A.token, s2);
  expect(fresh.body).toMatchObject({ cycle_state: 'resolved', exception_cycle_id: first, pack_gate: 'fresh_verification_allowed' });
  const newer = await request(app).post(`/api/v1/wms/batch/${l.batchId}/exception`).set(bearer(l.fx.A.token)).send({
    lasyncro_line_item_id: l.lineId, lasyncro_variant_id: l.v.lasyncro_variant_id, exception_type: 'product_defect',
    stage: 'pack', quantity_required: 1, quantity_found: 0, lasyncro_unit_id: l.picked[0], device_event_id: uuid(), pack_session_id: s2 });
  expect(newer.status).toBe(201);
  const second = newer.body.exception_cycle_id as string;
  expect(second).not.toBe(first);
  const current = await readAs(l, l.fx.A.token, s2);
  expect(current.body).toMatchObject({ cycle_state: 'open', exception_cycle_id: second, pack_gate: 'blocked' });
  expect(current.body.reports).toEqual([expect.objectContaining({ lasyncro_unit_id: l.picked[0], registration_state: 'not_registered', receipt: null })]);
  expect(current.body.reports.some((r: any) => r.source_exception_id === source)).toBe(false);
});
