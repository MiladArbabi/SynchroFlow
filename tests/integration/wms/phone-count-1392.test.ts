/**
 * GH-1392 M3.2a — what a phone Count needs from the server. Run through scripts/ci/local-integration.sh.
 * CD: unit label scans and "all units scanned" obey exclusive device authority. CR: a phone may look a code up only
 * inside the Count it is doing, and learns only which of that Count's products it is. CS: the session names its shop.
 * Real createApp() boundary, forced RLS.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { app, createMember, fixture, seedOrder, type Fx, type Member } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const PHONE = '/api/v1/phone';
const WMS = '/api/v1/wms';
let fx: Fx;
let other: Fx;
let ip = 0;
const send = (method: 'get' | 'post', path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.143.0.${ip}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const T = <R>(f: Fx, fn: (trx: any) => Promise<R>) => withTenant(f.shop.shopId, fn) as Promise<R>;
const answer = (res: request.Response) => [res.status, res.body.code ?? res.body.error];

async function phoneFor(userId: number, scope: object = { type: 'all' }, f = fx): Promise<string> {
  const { accessToken } = await issueAuthTokens({ userId, shopId: f.shop.shopId, actorType: 'shop_user',
    authProvider: 'password', shopRoles: ['operator'], scopes: [], tokenVersion: 1 });
  const issued = await send('post', `${PHONE}/codes`, accessToken).send({ scope });
  expect(issued.status).toBe(201);
  const started = await send('post', `${PHONE}/sessions/start`)
    .send({ code: issued.body.code, requestKey: crypto.randomBytes(32).toString('base64url') });
  expect(started.status).toBe(201);
  return started.body.accessToken;
}
const device = (step: 'activate' | 'take-back', token: string, taskId: string) =>
  send('post', `${PHONE}/tasks/${step}`, token).send({ taskType: 'count', taskId });
async function active(token: string, taskId: string) { expect((await device('activate', token, taskId)).status).toBe(200); }

/** A Count of the shop's first product only; `worker` already took it. */
async function count(worker: Member, f = fx) {
  const shop_id = f.shop.shopId;
  return T(f, async trx => {
    const warehouse = await trx('warehouses').where({ shop_id }).first('warehouse_id', 'root_location_code');
    const generation = crypto.randomUUID();
    const [task] = await trx('inventory_recount_tasks').insert({ shop_id, warehouse_id: warehouse.warehouse_id,
      label: `CNT-M32-${crypto.randomBytes(4).toString('hex')}`, scope: 'location', status: 'claimed', blind: true,
      created_by: f.shop.ownerId, claimed_by: worker.userId, claimed_at: new Date(), claim_generation: generation,
    }).returning('recount_task_id');
    const [line] = await trx('inventory_recount_lines').insert({ shop_id, recount_task_id: task.recount_task_id,
      lasyncro_variant_id: f.variants[0].lasyncro_variant_id, location_code: warehouse.root_location_code,
      expected_quantity: 5 }).returning(['recount_line_id', 'location_code']);
    return { taskId: task.recount_task_id as string, lineId: line.recount_line_id as string,
      location: line.location_code as string, generation };
  });
}
type Work = Awaited<ReturnType<typeof count>>;
const saveCount = (token: string, w: Work, counted_quantity: number) =>
  send('post', `${WMS}/recount-tasks/${w.taskId}/lines/${w.lineId}/count`, token).send({ counted_quantity,
    count_method: 'bin_quantity', operation_id: crypto.randomUUID(), claim_generation: w.generation });
const identity = (token: string, w: Work, step: 'identity-scans' | 'identity-seal', scanned_value?: string) =>
  send('post', `${WMS}/recount-tasks/${w.taskId}/lines/${w.lineId}/${step}`, token)
    .send({ claim_generation: w.generation, ...(scanned_value ? { scanned_value } : {}) });

const codes = { mine: '', offTask: '', theirs: '' };
let unit = '';
const barcode = async (f: Fx, n: number) => {
  const value = `EAN-M32-${crypto.randomBytes(5).toString('hex')}`;
  await T(f, trx => trx('variants').where({ shop_id: f.shop.shopId, lasyncro_variant_id: f.variants[n].lasyncro_variant_id })
    .update({ barcode: value }));
  return value;
};
/** A labelled unit of the counted product, in the counted bin. */
async function labelledUnit(): Promise<string> {
  const shop = { shop_id: fx.shop.shopId };
  const lasyncro_unit_id = `LSU-M32${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  await T(fx, async trx => {
    const root = await trx('warehouses').where(shop).first('root_location_code');
    const [supplier] = await trx('suppliers').insert({ ...shop, name: 'M32', active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ ...shop, supplier_id: supplier.id, status: 'shipped' }).returning('id');
    const [job] = await trx('receive_jobs').insert({ ...shop, po_id: po.id, status: 'closed', total_variants: 1, total_units: 1 })
      .returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ ...shop, receive_job_id: job.receive_job_id,
      lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, quantity_expected: 1 }).returning('receive_job_line_id');
    await trx('inventory_units').insert({ ...shop, lasyncro_unit_id, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id,
      receive_job_line_id: line.receive_job_line_id, receive_sequence: 1, status: 'stowed',
      current_location_code: root.root_location_code, label_printed_at: new Date() });
  });
  return lasyncro_unit_id;
}
/** An open stock review of the counted product: what makes a Count ask for unit labels. */
async function underReview() {
  const shop = { shop_id: fx.shop.shopId };
  const orderId = await seedOrder(fx.shop.shopId, fx.variants[0], 1);
  await T(fx, async trx => {
    const line = await trx('order_line_items').where({ lasyncro_order_id: orderId }).first('lasyncro_line_item_id');
    const event = await trx('domain_events').where(shop).first('id');
    await trx('inventory_reconciliation_conflicts').insert({ ...shop, conflict_type: 'fulfillment_partial_allocation',
      source_platform: 'shopify', source_domain_event_id: event.id, lasyncro_order_id: orderId,
      lasyncro_line_item_id: line.lasyncro_line_item_id, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id,
      quantity: 1, occurred_at: new Date() });
  });
}
const captured = (w: Work) => T(fx, async trx => ({
  captures: await trx('opening_supplement_identity_captures').where({ recount_line_id: w.lineId }),
  scans: await trx('opening_supplement_identity_scans').where({ recount_line_id: w.lineId }),
  units: await trx('inventory_units').where({ shop_id: fx.shop.shopId }).orderBy('id'),
}));
const lookUp = (token: string, scanned_value: string, recount_task_id?: string) =>
  send('post', `${WMS}/barcode/resolve`, token).send({ scanned_value, ...(recount_task_id ? { recount_task_id } : {}) });

beforeAll(async () => {
  fx = await fixture();
  other = await fixture();
  Object.assign(codes, { mine: await barcode(fx, 0), offTask: await barcode(fx, 1), theirs: await barcode(other, 0) });
  unit = await labelledUnit();
  await underReview();
});
afterAll(async () => { await db.destroy(); });

describe('CD unit labels obey device authority', () => {
  it('while a phone has the Count, the computer can neither scan a unit nor finish scanning (CD-1, CD-2)', async () => {
    const w = await count(fx.A);
    const phone = await phoneFor(fx.A.userId);
    await active(phone, w.taskId);
    expect((await saveCount(phone, w, 1)).status).toBe(200);
    const before = await captured(w);
    expect(answer(await identity(fx.A.token, w, 'identity-scans', unit))).toEqual([409, 'TASK_ON_PHONE']);
    expect(answer(await identity(fx.A.token, w, 'identity-seal'))).toEqual([409, 'TASK_ON_PHONE']);
    expect(await captured(w)).toEqual(before);
    // The routes stay closed to phones: unit labels are scanned on the computer (D4).
    expect(answer(await identity(phone, w, 'identity-scans', unit))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    expect(answer(await identity(phone, w, 'identity-seal'))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    expect(await captured(w)).toEqual(before);
  });

  it('taking the Count back keeps what the phone saved, and the computer finishes the labels (CD-3)', async () => {
    const w = await count(fx.A);
    const phone = await phoneFor(fx.A.userId);
    await active(phone, w.taskId);
    expect((await saveCount(phone, w, 1)).status).toBe(200);
    expect((await device('take-back', fx.A.token, w.taskId)).status).toBe(200);
    const line = await T(fx, trx => trx('inventory_recount_lines').where({ recount_line_id: w.lineId }).first());
    expect(Number(line.counted_quantity)).toBe(1);
    const scanned = await identity(fx.A.token, w, 'identity-scans', unit);
    expect([scanned.status, scanned.body]).toEqual([200, { scanned_units: 1 }]);
    const sealed = await identity(fx.A.token, w, 'identity-seal');
    expect([sealed.status, sealed.body]).toEqual([200, { scanned_units: 1 }]);
  });

  it('a Count that never went to a phone is scanned on the computer as before (CD-4)', async () => {
    const w = await count(fx.A);
    expect((await saveCount(fx.A.token, w, 1)).status).toBe(200);
    expect((await identity(fx.A.token, w, 'identity-scans', unit)).status).toBe(200);
    expect((await identity(fx.A.token, w, 'identity-seal')).status).toBe(200);
    expect((await captured(w)).captures[0].sealed_at).not.toBeNull();
  });
});

describe('CR a phone looks a code up only inside its own Count', () => {
  it('answers with the product and how it matched, and nothing else (CR-1)', async () => {
    const w = await count(fx.B);
    const phone = await phoneFor(fx.B.userId);
    await active(phone, w.taskId);
    const variant = fx.variants[0].lasyncro_variant_id;
    const product = await lookUp(phone, codes.mine, w.taskId);
    expect([product.status, product.body]).toEqual([200, { lasyncro_variant_id: variant, resolution_method: 'barcode' }]);
    const label = await lookUp(phone, unit, w.taskId);
    expect([label.status, label.body]).toEqual([200, { lasyncro_variant_id: variant, resolution_method: 'unit_barcode' }]);
  });

  it('a product outside the Count, another shop\'s and an unknown code all get the same answer (CR-2)', async () => {
    const w = await count(fx.B);
    const phone = await phoneFor(fx.B.userId);
    await active(phone, w.taskId);
    const unknown = await lookUp(phone, 'EAN-M32-nothing', w.taskId);
    expect(unknown.status).toBe(404);
    for (const code of [codes.offTask, codes.theirs]) {
      const res = await lookUp(phone, code, w.taskId);
      expect([res.status, res.body]).toEqual([404, unknown.body]);
    }
  });

  it('needs the Count to be active on this phone: not waiting, taken back, someone else\'s or another shop\'s (CR-3)', async () => {
    const w = await count(fx.B);
    const phone = await phoneFor(fx.B.userId);
    const refused = [409, 'PHONE_TASK_NOT_ACTIVE'];
    expect(answer(await lookUp(phone, codes.mine, w.taskId))).toEqual(refused);
    await active(phone, w.taskId);
    expect((await lookUp(phone, codes.mine, w.taskId)).status).toBe(200);
    const theirs = await count(fx.C);
    const theirPhone = await phoneFor(fx.C.userId);
    await active(theirPhone, theirs.taskId);
    expect(answer(await lookUp(phone, codes.mine, theirs.taskId))).toEqual(refused);
    expect(answer(await lookUp(phone, codes.theirs, (await count(other.A, other)).taskId))).toEqual(refused);
    expect(answer(await lookUp(phone, codes.mine, crypto.randomUUID()))).toEqual(refused);
    expect((await device('take-back', fx.B.token, w.taskId)).status).toBe(200);
    expect(answer(await lookUp(phone, codes.mine, w.taskId))).toEqual(refused);
  });

  it('is no general lookup: without a Count, or outside a one-task session, it is closed (CR-4)', async () => {
    const w = await count(fx.B);
    const mine = await count(fx.B);
    const phone = await phoneFor(fx.B.userId, { type: 'task', taskType: 'count', taskId: w.taskId });
    await active(phone, w.taskId);
    expect((await lookUp(phone, codes.mine, w.taskId)).status).toBe(200);
    for (const task of [undefined, 'not-a-task', mine.taskId]) {
      expect(answer(await lookUp(phone, codes.mine, task))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    }
  });

  it('changes no count, stock or unit (CR-5)', async () => {
    const w = await count(fx.B);
    const phone = await phoneFor(fx.B.userId);
    await active(phone, w.taskId);
    const state = () => T(fx, async trx => {
      const rows: Record<string, unknown> = {};
      for (const table of ['inventory_truth', 'inventory_movements', 'inventory_units', 'inventory_recount_tasks', 'inventory_recount_lines', 'recount_operation_receipts', 'task_device_locks']) {
        rows[table] = (await trx(table).where({ shop_id: fx.shop.shopId })).map((row: unknown) => JSON.stringify(row)).sort();
      }
      return rows;
    });
    const before = await state();
    for (const code of [codes.mine, unit, codes.offTask]) await lookUp(phone, code, w.taskId);
    expect(await state()).toEqual(before);
  });

  it('names a shop product outside the Count only to report it, and the report writes no stock (CR-7)', async () => {
    const w = await count(fx.B);
    const phone = await phoneFor(fx.B.userId);
    const identify = (code: string, taskId: unknown = w.taskId, token = phone) => send('post', `${WMS}/barcode/resolve`, token)
      .send({ scanned_value: code, recount_task_id: taskId, purpose: 'unexpected_item' });
    expect(answer(await identify(codes.offTask))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    await active(phone, w.taskId);
    const variant = fx.variants[1].lasyncro_variant_id;
    const named = await T(fx, trx => trx('variants as v').join('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
      .where('v.lasyncro_variant_id', variant).first('p.title as product_title', 'v.title as variant_title'));
    const found = await identify(codes.offTask);
    expect([found.status, found.body]).toEqual([200, { lasyncro_variant_id: variant, resolution_method: 'barcode', ...named }]);
    for (const code of [codes.theirs, 'EAN-M32-nothing']) {
      const res = await identify(code);
      expect([res.status, res.body]).toEqual([404, { error: 'No variant found for scanned value' }]);
    }
    expect(answer(await identify(codes.offTask, null))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    const stock = () => T(fx, async trx => [await trx('inventory_truth').where({ shop_id: fx.shop.shopId }).orderBy(['lasyncro_variant_id', 'location_code']),
      await trx('inventory_movements').where({ shop_id: fx.shop.shopId }).count('* as n').first()]);
    const before = await stock();
    const report = await send('post', `${WMS}/recount-tasks/${w.taskId}/findings`, phone).send({ client_event_id: crypto.randomUUID(),
      lasyncro_variant_id: variant, location_code: w.location, finding_type: 'unexpected_item', quantity: 2,
      operation_id: crypto.randomUUID(), claim_generation: w.generation });
    expect([200, 201]).toContain(report.status);
    expect(await stock()).toEqual(before);
  });

  it('the computer\'s lookup is unchanged, custody included (CR-6)', async () => {
    const res = await lookUp(fx.B.token, unit);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, resolution_method: 'unit_barcode',
      lasyncro_unit_id: unit, unit_status: 'stowed' });
    expect(res.body.current_location_code).toEqual(expect.any(String));
    expect((await lookUp(fx.B.token, codes.offTask)).body.lasyncro_variant_id).toBe(fx.variants[1].lasyncro_variant_id);
  });
});

it('the phone corrects its saved count through the existing correction, and only while it has the Count (CC-1)', async () => {
  const w = await count(fx.A);
  const phone = await phoneFor(fx.A.userId);
  await active(phone, w.taskId);
  expect((await saveCount(phone, w, 3)).status).toBe(200);
  const correct = (token: string, lineId: string, counted_quantity: number) => send('post', `${WMS}/recount-tasks/${w.taskId}/lines/${lineId}/count`, token)
    .send({ counted_quantity, count_method: 'bin_quantity', correction: true, operation_id: crypto.randomUUID(), claim_generation: w.generation });
  const stock = () => T(fx, trx => trx('inventory_truth').where({ shop_id: fx.shop.shopId }).orderBy(['lasyncro_variant_id', 'location_code']));
  const before = await stock();
  expect(answer(await correct(fx.A.token, w.lineId, 5))).toEqual([409, 'TASK_ON_PHONE']);
  const res = await correct(phone, w.lineId, 4);
  expect([res.status, res.body]).toEqual([200, { recount_line_id: w.lineId, replacement_line_id: expect.any(String), recorded: true }]);
  const { lines } = (await send('get', `${WMS}/recount-tasks/${w.taskId}/lines`, phone)).body;
  expect(lines.map((l: any) => [l.recount_line_id, l.counted_quantity])).toEqual([[res.body.replacement_line_id, 4]]);
  expect(JSON.stringify([res.body, lines])).not.toMatch(/expected_quantity|variance|window_delta/);
  expect((await correct(phone, w.lineId, 9)).status).toBe(409);
  expect(await stock()).toEqual(before);
});

it('the phone gets the scans that confirm its bin, without a shop-wide lookup; a shared value is left out (Release D slice 1)', async () => {
  const w = await count(fx.A);
  const shop_id = fx.shop.shopId;
  const add = (location_code: string, parent_location_code: string, type: string, barcode: string | null = null) => T(fx, async trx => {
    const root = await trx('warehouse_locations').where({ shop_id, location_code: w.location }).first('warehouse_id');
    await trx('warehouse_locations').insert({ shop_id, warehouse_id: root.warehouse_id, location_code, parent_location_code, type,
      zone_type: type === 'bin' ? 'pick' : null, barcode, active: true });
  });
  await add('S1-A', w.location, 'lane');
  await add('S1-B', 'S1-A', 'bin', 'S1 label');
  await T(fx, trx => trx('inventory_recount_lines').where({ recount_line_id: w.lineId }).update({ location_code: 'S1-B' }));
  const phone = await phoneFor(fx.A.userId);
  await active(phone, w.taskId);
  const scans = async () => (await send('get', `${WMS}/recount-tasks/${w.taskId}/lines`, phone)).body.lines[0].location_scans;
  expect(await scans()).toEqual(['S1-B', 'S1 label', 'S1-A-S1-B']);
  await add('S1-A-S1-B', w.location, 'bin');
  expect(await scans()).toEqual(['S1-B', 'S1 label']);
  // Other spellings are other locations, so they never appear in this bin's list (correction B2).
  await add('s1-b', w.location, 'bin', 'LOC-S1-B');
  expect(await scans()).toEqual(['S1-B', 'S1 label']);
  // The device boundary is unchanged: a phone still cannot look up any location.
  expect(answer(await send('post', `${WMS}/location/resolve`, phone).send({ scanned_value: 'S1-B' }))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
});

it('a phone session names its own shop, which Count recovery is bound to (CS-1)', async () => {
  const worker = await createMember(fx.shop.shopId, 'phone-count-shop');
  const res = await send('get', `${PHONE}/session`, await phoneFor(worker.userId));
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ shopId: fx.shop.shopId, worker: { id: worker.userId } });
});
