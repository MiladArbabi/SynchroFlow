/**
 * GH-1392 M3.3a — what a phone Pick needs from the server. Run through scripts/ci/local-integration.sh.
 * PL: a phone may look a code up only inside the Pick it is doing, and learns only which of that Pick's products it is.
 * PM: a phone may read the warehouse map, without bin barcodes, and nothing else of Floor Planning.
 * PR: repeating the identical save ("Try again", D7) can never take stock twice.
 * Real createApp() boundary, forced RLS. Device authority over Pick writes: task-device-lock-1392.test.ts.
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { app, claim, evidence, fixture, release, type Fx, type Member } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
const PHONE = '/api/v1/phone';
const WMS = '/api/v1/wms';
const MAP = '/api/v1/floor-planning';
type Res = request.Response;
type Method = 'get' | 'post' | 'patch' | 'delete';
let fx: Fx;
let other: Fx;
let ip = 0;
const send = (method: Method, path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.144.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const T = <R>(f: Fx, fn: (trx: any) => Promise<R>) => withTenant(f.shop.shopId, fn) as Promise<R>;
const answer = (res: Res) => [res.status, res.body.code ?? res.body.error];

async function phoneFor(userId: number, scope: object = { type: 'all' }): Promise<string> {
  const { accessToken } = await issueAuthTokens({ userId, shopId: fx.shop.shopId, actorType: 'shop_user',
    authProvider: 'password', shopRoles: ['operator'], scopes: [], tokenVersion: 1 });
  const issued = await send('post', `${PHONE}/codes`, accessToken).send({ scope });
  expect(issued.status).toBe(201);
  const started = await send('post', `${PHONE}/sessions/start`)
    .send({ code: issued.body.code, requestKey: crypto.randomBytes(32).toString('base64url') });
  expect(started.status).toBe(201);
  return started.body.accessToken;
}
const device = (step: 'activate' | 'take-back', token: string, taskId: string) =>
  send('post', `${PHONE}/tasks/${step}`, token).send({ taskType: 'pick', taskId });
async function active(token: string, taskId: string) { expect((await device('activate', token, taskId)).status).toBe(200); }

async function pick(worker: Member = fx.A) {
  const { batchId, allocations } = await release(fx);
  const claimed = await claim(worker.token, batchId);
  expect(claimed.status).toBe(200);
  const of = (n: number) => allocations.find((a: any) => a.lasyncro_variant_id === fx.variants[n].lasyncro_variant_id)!;
  return { batchId, two: of(0), one: of(1), generation: claimed.body.pick_claim_generation as string };
}
type Work = Awaited<ReturnType<typeof pick>>;
async function onPhone(scope?: object) {
  const w = await pick();
  const phone = await phoneFor(fx.A.userId, scope);
  await active(phone, w.batchId);
  return { w, phone };
}

/** One save exactly as a phone stores it: sending it again repeats every byte, its event ID included. */
const lineOf = (w: Work, a: any) => ({ lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
  reservation_allocation_id: a.allocation_id, location_code: a.location_code, device_event_id: crypto.randomUUID(),
  pick_claim_generation: w.generation });
const scanOf = (w: Work, a: any) => ({ path: `${WMS}/pick/scan`,
  body: { pick_batch_id: w.batchId, ...lineOf(w, a), quantity_confirmed: Number(a.quantity) } });
const reportOf = (w: Work, a: any, found: number, exception_type = found ? 'short_pick' : 'item_missing') => ({
  path: `${WMS}/batch/${w.batchId}/exception`,
  body: { ...lineOf(w, a), exception_type, stage: 'pick', quantity_required: Number(a.quantity), quantity_found: found,
    ...(found ? { scanned_product_value: codes.two } : {}) } });
type Save = ReturnType<typeof scanOf> | ReturnType<typeof reportOf>;
const save = (token: string, s: Save) => send('post', s.path, token).send(s.body);
const outcome = (token: string, w: Work, s: Save) => send('get', `${WMS}/batch/${w.batchId}/pick-session`, token)
  .set('X-Pick-Claim-Generation', w.generation).query({
    operation_type: s.path.endsWith('scan') ? 'pick' : 'exception', lasyncro_line_item_id: s.body.lasyncro_line_item_id,
    reservation_allocation_id: s.body.reservation_allocation_id, device_event_id: s.body.device_event_id });
const now = (w: Work) => evidence(fx.shop.shopId, w.batchId);

const codes = { two: '', one: '', offPick: '', theirs: '' };
let unit = '';
const barcode = async (f: Fx, lasyncro_variant_id: string) => {
  const value = `EAN-M33-${crypto.randomBytes(5).toString('hex')}`;
  await T(f, trx => trx('variants').where({ shop_id: f.shop.shopId, lasyncro_variant_id }).update({ barcode: value }));
  return value;
};
/** A labelled unit of the first picked product, in stock. */
async function labelledUnit(): Promise<string> {
  const shop = { shop_id: fx.shop.shopId };
  const lasyncro_unit_id = `LSU-M33${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  await T(fx, async trx => {
    const root = await trx('warehouses').where(shop).first('root_location_code');
    const [supplier] = await trx('suppliers').insert({ ...shop, name: 'M33', active: true }).returning('id');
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
const lookUp = (token: string, scanned_value: string, task: object = {}) =>
  send('post', `${WMS}/barcode/resolve`, token).send({ scanned_value, ...task });

/** Queues the requests, in order, on the Pick's own row, proves that they overlap, then lets them go. */
async function overlapping(w: Work, fire: Array<() => PromiseLike<Res>>) {
  const trx = await admin.transaction();
  const pending: Promise<Res>[] = [];
  try {
    await trx.raw('SELECT 1 FROM pick_batches WHERE pick_batch_id = ? FOR UPDATE', [w.batchId]);
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    for (const f of fire) {
      pending.push(Promise.resolve(f()));
      let waiting = 0;
      for (let i = 0; i < 400 && waiting < pending.length; i++) {
        waiting = (await admin.raw(`WITH RECURSIVE chain(pid) AS (
            SELECT a.pid FROM pg_stat_activity a WHERE ? = ANY(pg_blocking_pids(a.pid))
            UNION SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid)))
          SELECT count(DISTINCT pid)::int AS n FROM chain`, [pid])).rows[0].n;
        if (waiting < pending.length) await new Promise(r => setTimeout(r, 25));
      }
      expect(waiting).toBe(pending.length);
    }
  } finally { await trx.commit(); }
  return Promise.all(pending);
}

/** Each group of Picks gets its own shop: one shop's seeded stock covers only so many. */
const ownShop = () => beforeAll(async () => {
  fx = await fixture();
  const third = await T(fx, trx => trx('variants').where({ shop_id: fx.shop.shopId })
    .whereNotIn('lasyncro_variant_id', fx.variants.map((v: any) => v.lasyncro_variant_id)).first('lasyncro_variant_id'));
  expect(third).toBeDefined();
  Object.assign(codes, { two: await barcode(fx, fx.variants[0].lasyncro_variant_id), one: await barcode(fx, fx.variants[1].lasyncro_variant_id),
    offPick: await barcode(fx, third.lasyncro_variant_id) });
});
afterAll(async () => { await admin.destroy(); await db.destroy(); });

describe('PR sending the identical save again never takes stock twice', () => {
  ownShop();
  const kinds: Array<[string, (w: Work) => Save, number, number]> = [
    ['a pick', w => scanOf(w, w.two), 2, 0],
    ['a shortage', w => reportOf(w, w.two, 1), 1, 1],
    ['nothing found', w => reportOf(w, w.two, 0), 0, 1],
  ];
  type State = Awaited<ReturnType<typeof now>>;
  const added = (before: State, after: State) => ({ scans: after.scans.length - before.scans.length,
    exceptions: after.exceptions.length - before.exceptions.length, picked: after.unitsPicked - before.unitsPicked });
  /** The units left the shelf once: one removal, one release of the reservation, and that many fewer in stock. */
  const removedOnce = (before: State, after: State, units: number) => {
    const known = new Set(before.movements.map((m: any) => m.lasyncro_inventory_movement_id));
    const rows = after.movements.filter((m: any) => !known.has(m.lasyncro_inventory_movement_id));
    expect(rows.filter((m: any) => m.movement_type === 'pick_removal').map((m: any) => Number(m.quantity_delta))).toEqual(units ? [-units] : []);
    expect(rows.filter((m: any) => m.movement_type === 'reservation_release').length).toBeLessThanOrEqual(1);
    const inStock = (state: State) => state.truth.reduce((sum: number, row: any) => sum + Number(row.on_hand_quantity), 0);
    expect(inStock(after) - inStock(before)).toBe(0 - units);
  };

  it.each(kinds)('%s sent again after its answer was lost: one record, unchanged stock (PR-1)', async (_name, make, picked, exceptions) => {
    const { w, phone } = await onPhone();
    const s = make(w);
    const before = await now(w);
    expect((await save(phone, s)).status).toBe(201);
    const once = await now(w);
    expect(added(before, once)).toEqual({ exceptions, picked, scans: picked ? 1 : 0 });
    removedOnce(before, once, picked);
    const again = await save(phone, s);
    if (s.path.endsWith('scan')) expect(answer(again)).toEqual([409, 'PICK_SCAN_ALREADY_RECORDED']);
    else expect([200, 201]).toContain(again.status);
    expect(await now(w)).toEqual(once);
    expect((await outcome(phone, w, s)).body.outcome).toMatchObject({ status: 'recorded', quantity_confirmed: picked });
  });

  it.each(kinds)('%s and its repeat arriving together: one record (PR-2)', async (_name, make, picked, exceptions) => {
    const { w, phone } = await onPhone();
    const s = make(w);
    const before = await now(w);
    const answers = await overlapping(w, [() => save(phone, s), () => save(phone, s)]);
    expect(answers[0].status).toBe(201);
    const after = await now(w);
    expect(added(before, after)).toEqual({ exceptions, picked, scans: picked ? 1 : 0 });
    removedOnce(before, after, picked);
  });

  it('a save that never arrived is unresolved, and sending it again records it once (PR-3)', async () => {
    const { w, phone } = await onPhone();
    const s = scanOf(w, w.two);
    const before = await now(w);
    expect((await outcome(phone, w, s)).body.outcome.status).toBe('unresolved');
    expect((await save(phone, s)).status).toBe(201);
    const after = await now(w);
    expect(added(before, after)).toEqual({ scans: 1, picked: 2, exceptions: 0 });
    removedOnce(before, after, 2);
  });

  it('a delayed pick that arrives after the shortage of the same item is refused (PR-4)', async () => {
    const { w, phone } = await onPhone();
    const delayed = scanOf(w, w.two);
    expect((await save(phone, reportOf(w, w.two, 1))).status).toBe(201);
    const before = await now(w);
    expect((await save(phone, delayed)).status).toBe(409);
    expect(await now(w)).toEqual(before);
  });

  it('after take back a repeat is refused; if the computer picked it, it stays picked once (PR-5)', async () => {
    const { w, phone } = await onPhone();
    const s = scanOf(w, w.two);
    expect((await device('take-back', fx.A.token, w.batchId)).status).toBe(200);
    const before = await now(w);
    expect(answer(await save(phone, s))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect(await now(w)).toEqual(before);
    expect((await save(fx.A.token, scanOf(w, w.two))).status).toBe(201);
    const picked = await now(w);
    removedOnce(before, picked, 2);
    // Only a newly started phone can continue a Pick that was taken back.
    const next = await phoneFor(fx.A.userId);
    await active(next, w.batchId);
    expect(answer(await save(next, s))).toEqual([409, 'PICK_SCAN_ALREADY_RECORDED']);
    expect(await now(w)).toEqual(picked);
  });
});

describe('PL a phone looks codes up only inside its Pick', () => {
  ownShop();
  beforeAll(async () => {
    unit = await labelledUnit();
    other = await fixture();
    codes.theirs = await barcode(other, other.variants[0].lasyncro_variant_id);
  });

  it.each([['all work'], ['one task']])('names the Pick\'s own products and nothing more: %s (PL-1)', async kind => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId, kind === 'one task' ? { type: 'task', taskType: 'pick', taskId: w.batchId } : undefined);
    await active(phone, w.batchId);
    const task = { pick_batch_id: w.batchId };
    const product = await lookUp(phone, codes.two, task);
    expect(product.status).toBe(200);
    // Exactly these fields: the resolver also attaches a unit the worker never scanned, its status and its bin.
    expect(product.body).toEqual({ lasyncro_variant_id: w.two.lasyncro_variant_id, resolution_method: expect.any(String) });
    expect(product.body.resolution_method).not.toBe('unit_barcode');
    expect((await lookUp(phone, codes.one, task)).body.lasyncro_variant_id).toBe(w.one.lasyncro_variant_id);
    expect((await lookUp(phone, unit, task)).body).toEqual({ lasyncro_variant_id: w.two.lasyncro_variant_id,
      resolution_method: 'unit_barcode', lasyncro_unit_id: unit });
  });

  it('a product outside the Pick, another shop\'s and an unknown code get one answer (PL-2)', async () => {
    const { w, phone } = await onPhone();
    const task = { pick_batch_id: w.batchId };
    const unknown = await lookUp(phone, 'NO-SUCH-CODE', task);
    expect(unknown.status).toBe(404);
    for (const code of [codes.offPick, codes.theirs, 'LSU-NOSUCH']) {
      // `purpose` names unexpected items in a Count only.
      for (const extra of [{}, { purpose: 'unexpected_item' }]) {
        const res = await lookUp(phone, code, { ...task, ...extra });
        expect([res.status, res.body]).toEqual([404, unknown.body]);
      }
    }
  });

  it('is refused without one task, with two, and for another task than the session\'s (PL-3)', async () => {
    const [w, second] = [await pick(), await pick()];
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
    await active(phone, w.batchId);
    for (const task of [{}, { pick_batch_id: 'nope' }, { pick_batch_id: [w.batchId] }, { pick_batch_id: second.batchId },
      { recount_task_id: w.batchId }, { pick_batch_id: w.batchId, recount_task_id: crypto.randomUUID() }]) {
      expect([task, ...answer(await lookUp(phone, codes.two, task))]).toEqual([task, 403, 'PHONE_ROUTE_FORBIDDEN']);
    }
  });

  it('is refused before activation, after take back, and for another worker\'s or shop\'s Pick (PL-4)', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId);
    const inactive = async (batchId: string) =>
      expect(answer(await lookUp(phone, codes.two, { pick_batch_id: batchId }))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    await inactive(w.batchId);
    await active(phone, w.batchId);
    expect((await lookUp(phone, codes.two, { pick_batch_id: w.batchId })).status).toBe(200);
    expect((await device('take-back', fx.A.token, w.batchId)).status).toBe(200);
    await inactive(w.batchId);
    await inactive((await pick(fx.B)).batchId);
    await inactive((await release(other)).batchId);
    await inactive(crypto.randomUUID());
  });

  it('the computer\'s lookup is unchanged (PL-5)', async () => {
    const res = await lookUp(fx.A.token, unit);
    expect([res.status, res.body]).toMatchObject([200, { resolution_method: 'unit_barcode', lasyncro_unit_id: unit, unit_status: 'stowed' }]);
    expect(res.body).toHaveProperty('current_location_code');
    expect((await lookUp(fx.A.token, codes.offPick)).status).toBe(200);
  });
});

describe('PM a phone reads the warehouse map and nothing else of Floor Planning', () => {
  it('gets the computer\'s map without bin barcodes; the computer\'s answer keeps them (PM-1)', async () => {
    await T(fx, async trx => {
      const shop = { shop_id: fx.shop.shopId };
      const warehouse = await trx('warehouses').where(shop).first('warehouse_id', 'root_location_code');
      await trx('warehouse_locations').insert({ ...shop, warehouse_id: warehouse.warehouse_id, location_code: 'M33-BIN', type: 'bin',
        parent_location_code: warehouse.root_location_code, barcode: 'M33-SECRET', zone_type: 'pick', active: true,
        position_x: 1, position_y: 1, width: 1, depth: 1, rack_levels: 2 });
    });
    const computer = await send('get', `${MAP}/grid`, fx.A.token);
    const phone = await send('get', `${MAP}/grid`, await phoneFor(fx.A.userId));
    expect([computer.status, phone.status]).toEqual([200, 200]);
    expect(computer.body.locations.find((l: any) => l.location_code === 'M33-BIN')).toMatchObject({ barcode: 'M33-SECRET', rack_levels: 2 });
    expect(phone.text).not.toMatch(/M33-SECRET|barcode/);
    expect(phone.body.locations).toEqual(computer.body.locations.map(({ barcode: _barcode, ...rest }: any) => rest));
  });

  it('layout, occupancy, bin history and every write stay closed (PM-2)', async () => {
    const phone = await phoneFor(fx.A.userId);
    const closed: Array<[Method, string]> = [['get', 'layout'], ['get', 'grid/occupancy'], ['get', 'grid/'], ['get', 'bin/M33-BIN/log'],
      ['get', 'bin/M33-BIN/stats'], ['get', `variant/${fx.variants[0].lasyncro_variant_id}/bins`],
      ['post', 'zones'], ['post', 'zones/duplicate'], ['patch', 'zones/positions'], ['patch', 'zones/M33-BIN'], ['delete', 'zones/M33-BIN'],
      ['delete', 'zones'], ['post', 'zones/M33-BIN/print'], ['post', 'zones/print-batch'],
      ['patch', `products/${fx.variants[0].lasyncro_variant_id}/barcode`]];
    for (const [method, path] of closed) {
      expect([method, path, ...answer(await send(method, `${MAP}/${path}`, phone).send({}))]).toEqual([method, path, 403, 'PHONE_ROUTE_FORBIDDEN']);
    }
  });
});
