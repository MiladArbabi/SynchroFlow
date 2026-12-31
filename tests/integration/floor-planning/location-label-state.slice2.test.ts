// Release D, canonical address, slice 2 (owner-ratified A1, A2 and L1 to L5; CA-1, CA-2, CA-9 to CA-11).
//
// Generating a label records which address it carries and when, for one label and for a sheet alike. Anything that is refused or
// fails records nothing. Runs on a disposable synchroflow_test_* database only.
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import request from 'supertest';
import { PDFPage } from 'pdf-lib';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import * as barcodeGenerator from 'api-src/services/shared/barcodeGenerator';
import { lockLocationHierarchy } from 'api-src/services/inventory/locationHierarchy.service';
import { resolveLocationIdentity } from 'api-src/services/wms/locationIdentity.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60_000);
const app = createApp();
let admin: Knex;
beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('DISPOSABLE_TEST_CONTEXT_REQUIRED');
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  admin = knexLib({ client: 'pg', connection: { host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGMIGRATION_USER,
    password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE }, pool: { min: 0, max: 2 } });
});
afterAll(async () => { if (admin) await admin.destroy(); });
afterEach(() => { jest.restoreAllMocks(); });

const LONG = 'POSITION-WITH-A-VERY-LONG-NAME-0001';
type Label = { address: string | null; at: Date | null };

async function fixture() {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `label-state-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@test.example`, password_hash: 'not_a_real_hash',
      first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    const warehouseId = crypto.randomUUID();
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: 'ROOT', is_default: true, active: true });
    const rows: Array<[string, string | null, string, string?]> = [
      ['ROOT', null, 'warehouse'], ['A2', 'ROOT', 'lane'], ['A3', 'ROOT', 'lane'], ['R1', 'A2', 'bin'], ['S1', 'R1', 'bin', 'OLD-9'],
      ['B1', 'A2', 'bin'], ['F1', 'ROOT', 'bin'], ['OFF', 'A2', 'bin'], [LONG, 'A2', 'bin'],
    ];
    for (const [code, parent, type, barcode] of rows) await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
      location_code: code, parent_location_code: parent, type, zone_type: type === 'bin' ? 'pick' : null, active: true, barcode: barcode ?? null });
    await trx('warehouse_locations').where({ shop_id: shopId, location_code: 'OFF' }).update({ active: false });
    return Number(user.id);
  });
  const token = issueTestToken({ shopId, userId, tier: 'growth' });
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) =>
    request(app)[method](`/api/v1/floor-planning${path}`).set('Authorization', `Bearer ${token}`).send(body);
  return {
    shopId,
    single: (code: string, address?: string) => call('post', `/zones/${code}/print`, address == null ? {} : { address }),
    sheet: (locationCodes: string[], formatId = 'zebra-4x6', addresses?: Record<string, string>) =>
      call('post', '/zones/print-batch', { locationCodes, formatId, ...(addresses ? { addresses } : {}) }),
    check: (locationCodes: string[]) => call('post', '/zones/print-compatibility', { locationCodes }),
    create: (body: object) => call('post', '/zones', { type: 'bin', zone_type: 'pick', ...body }),
    patch: (code: string, body: object) => call('patch', `/zones/${code}`, body),
    remove: (code: string) => call('delete', `/zones/${code}`),
    states: async () => {
      const res = await call('get', '/layout');
      expect(res.status).toBe(200);
      return Object.fromEntries(res.body.zones.map((z: any) => [z.location_code, z.label_state])) as Record<string, string>;
    },
    labels: () => withTenant(shopId, async (trx) => Object.fromEntries((await trx('warehouse_locations').where({ shop_id: shopId }).select('*'))
      .map((r: any) => [r.location_code, { address: r.label_address, at: r.last_printed_at }])) as Record<string, Label>),
    resolve: (value: string) => withTenant(shopId, async (trx) => (await resolveLocationIdentity(trx, shopId, value))?.location_code ?? null),
  };
}

async function drawn(run: () => PromiseLike<request.Response>) {
  const text = jest.spyOn(PDFPage.prototype, 'drawText'), png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  const res = await run();
  const out = { status: res.status, texts: text.mock.calls.map((c) => String(c[0])), encoded: png.mock.calls.map((c) => String(c[0])) };
  text.mockRestore(); png.mockRestore();
  return out;
}
const STALE = { status: 409, code: 'LABEL_SELECTION_STALE' };
const refused = (res: request.Response) => ({ status: res.status, code: res.body.code });
const signal = <T,>() => { let done!: (value: T) => void; const promise = new Promise<T>((resolve) => { done = resolve; }); return { promise, done }; };

describe('A1, A2: the printed address is the encoded one, in every format', () => {
  it.each([['single', 'S1', 'A2-R1-S1'], ['avery-5160', 'S1', 'A2-R1-S1'], ['avery-5163', 'S1', 'A2-R1-S1'], ['zebra-4x6', 'S1', 'A2-R1-S1'],
    ['dymo-1x2', 'F1', 'F1'], ['single', 'F1', 'F1']])('%s: %s prints and encodes %s, without a SCAN line or the override', async (format, code, address) => {
    const f = await fixture();
    expect(await drawn(() => (format === 'single' ? f.single(code) : f.sheet([code], format)))).toEqual({ status: 200, texts: [address], encoded: [address] });
    // Slice 1: what the label says is what a scan resolves, to the unchanged internal code.
    expect(await f.resolve(address)).toBe(code);
  });
  it('an aisle placard: its own address first, then what stands in it', async () => {
    const f = await fixture();
    const out = await drawn(() => f.single('A2'));
    expect(out).toMatchObject({ status: 200, encoded: ['A2'] });
    expect(out.texts[0]).toBe('A2');
    expect(out.texts.join(' ')).not.toContain('SCAN');
  });
});

describe('L1: one label and a sheet record the same', () => {
  it('address and date, once for the whole sheet; codes and overrides stay', async () => {
    const f = await fixture();
    expect((await f.single('S1', 'A2-R1-S1')).status).toBe(200);
    expect((await f.sheet(['R1', 'B1'], 'zebra-4x6', { R1: 'A2-R1', B1: 'A2-B1' })).status).toBe(200);
    const after = await f.labels();
    expect([after.S1.address, after.R1.address, after.B1.address]).toEqual(['A2-R1-S1', 'A2-R1', 'A2-B1']);
    expect(after.S1.at).toBeInstanceOf(Date);
    expect(after.R1.at).toEqual(after.B1.at);
    expect([after.A2, after.F1]).toEqual([{ address: null, at: null }, { address: null, at: null }]);
    expect(await f.resolve('OLD-9')).toBe('S1');
  });
  it('another shop with the same codes is not touched', async () => {
    const a = await fixture(), b = await fixture();
    expect((await a.sheet(['S1', 'R1'])).status).toBe(200);
    expect(Object.values(await b.labels()).every((l) => l.address == null && l.at == null)).toBe(true);
  });
});

describe('L2, L4, L5: a refusal or failure records nothing', () => {
  it('the format check and the layout', async () => {
    const f = await fixture(), before = await f.labels();
    expect((await f.check(['S1', 'R1'])).status).toBe(200);
    await f.states();
    expect(await f.labels()).toEqual(before);
  });
  it('a changed address, an inactive or a missing location stops the whole sheet, and one label too', async () => {
    const f = await fixture(), before = await f.labels();
    const changed = await f.sheet(['R1', 'B1'], 'zebra-4x6', { R1: 'A2-R1', B1: 'A9-B1' });
    expect(refused(changed)).toEqual(STALE);
    expect(changed.body.locations).toEqual(['B1']);
    const inactive = await f.sheet(['R1', 'OFF']);
    expect(refused(inactive)).toEqual(STALE);
    expect(inactive.body.locations).toEqual(['OFF']);
    expect(refused(await f.sheet(['R1', 'NO-SUCH']))).toEqual(STALE);
    expect(refused(await f.single('B1', 'A9-B1'))).toEqual(STALE);
    expect(refused(await f.single('OFF'))).toEqual(STALE);
    expect((await f.single('NO-SUCH')).status).toBe(404);
    expect(await f.labels()).toEqual(before);
  });
  it('an address whose bars would be too narrow, alone or in a sheet', async () => {
    const f = await fixture(), before = await f.labels();
    const check = await f.check([LONG, 'B1', 'S1']);
    expect(check.body.formats).toEqual({ 'avery-5160': [LONG], 'avery-5163': [LONG], 'zebra-4x6': [LONG], 'dymo-1x2': ['B1', LONG, 'S1'] });
    for (const [format, codes] of Object.entries<string[]>(check.body.formats)) {
      const res = await f.sheet([LONG, 'B1', 'S1'], format);
      expect({ ...refused(res), incompatible: res.body.incompatible }).toEqual({ status: 422, code: 'LABEL_FORMAT_INCOMPATIBLE', incompatible: codes });
    }
    expect((await f.single(LONG)).status).toBe(422);
    expect(await f.labels()).toEqual(before);
  });
  it('a failed PDF', async () => {
    const f = await fixture(), before = await f.labels();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(barcodeGenerator, 'generateCode128Png').mockRejectedValue(new Error('raster failed'));
    expect((await f.single('B1')).status).toBe(500);
    expect((await f.sheet(['B1', 'R1'])).status).toBe(500);
    expect(await f.labels()).toEqual(before);
  });
});

describe('L3: label state', () => {
  it('a new parent marks exactly what stands beneath it; moving back restores Current', async () => {
    const f = await fixture();
    expect((await f.states()).S1).toBe('not_generated');
    expect((await f.sheet(['A2', 'R1', 'S1', 'B1', 'F1'])).status).toBe(200);
    const all = { A2: 'current', R1: 'current', S1: 'current', B1: 'current', F1: 'current', A3: 'not_generated' };
    expect(await f.states()).toMatchObject(all);
    expect((await f.patch('R1', { position_x: 3, position_y: 3, width: 1, depth: 1, orientation: 90 })).status).toBe(200);
    expect(await f.states()).toMatchObject(all);
    expect((await f.patch('R1', { parent_location_code: 'A3' })).status).toBe(200);
    expect(await f.states()).toMatchObject({ ...all, R1: 'reprint', S1: 'reprint' });
    expect((await f.patch('R1', { parent_location_code: 'A2' })).status).toBe(200);
    expect(await f.states()).toMatchObject(all);
  });
  it('a date from before addresses were recorded asks for a new label', async () => {
    const f = await fixture();
    await withTenant(f.shopId, (trx) => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'B1' }).update({ last_printed_at: trx.fn.now() }));
    expect((await f.states()).B1).toBe('reprint');
    expect((await f.single('B1')).status).toBe(200);
    expect((await f.states()).B1).toBe('current');
  });
});

describe('CA-10: an address on another location’s last label stays reserved', () => {
  const COLLISION = { status: 409, error: 'LOCATION_ADDRESS_COLLISION' };
  const outcome = (res: request.Response) => ({ status: res.status, error: res.body.error });
  it('refused as code, address, override and new parent until that label is generated again', async () => {
    const f = await fixture();
    expect((await f.create({ location_code: 'R9' })).status).toBe(201);
    expect((await f.single('R1')).status).toBe(200);
    expect((await f.patch('R1', { parent_location_code: 'A3' })).status).toBe(200);
    // The old label on the rack names nothing now; it never names another location.
    expect(await f.resolve('A2-R1')).toBeNull();
    const before = await f.labels();
    expect(outcome(await f.create({ location_code: 'A2-R1' }))).toEqual(COLLISION);
    expect(outcome(await f.create({ location_code: 'A2-R1', parent_location_code: 'A2' }))).toEqual(COLLISION);
    expect(outcome(await f.patch('R9', { barcode: 'A2-R1' }))).toEqual(COLLISION);
    expect(await f.labels()).toEqual(before);
    // The location itself is not held back by its own old label.
    expect((await f.patch('R1', { width: 2, depth: 1 })).status).toBe(200);
    expect((await f.patch('R1', { barcode: 'A2-R1' })).status).toBe(200);
    expect((await f.patch('R1', { barcode: 'R1-OVR' })).status).toBe(200);
    expect((await f.single('R1')).status).toBe(200);
    expect((await f.create({ location_code: 'A2-R1' })).status).toBe(201);
    expect(await f.resolve('A2-R1')).toBe('A2-R1');
  });
  it('a removed location holds nothing back', async () => {
    const f = await fixture();
    expect((await f.single('B1')).status).toBe(200);
    expect((await f.patch('B1', { parent_location_code: 'A3' })).status).toBe(200);
    expect((await f.create({ location_code: 'A2-B1' })).status).toBe(409);
    expect((await f.remove('B1')).status).toBe(200);
    expect((await f.create({ location_code: 'A2-B1' })).status).toBe(201);
  });
  it('a label is refused while another location answers to the same address (a collision from before the rule)', async () => {
    const f = await fixture();
    await withTenant(f.shopId, async (trx) => {
      const { warehouse_id } = await trx('warehouses').where({ shop_id: f.shopId }).first('warehouse_id');
      await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id, location_code: 'A2-B1', parent_location_code: 'ROOT', type: 'bin', zone_type: 'pick', active: true });
    });
    const before = await f.labels();
    expect(outcome(await f.sheet(['B1', 'R1']))).toEqual(COLLISION);
    expect(await f.labels()).toEqual(before);
    expect((await f.single('R1')).status).toBe(200);
  });
});

describe('concurrency', () => {
  it('a parent can change while the PDF is made; the label is then refused', async () => {
    const f = await fixture(), before = await f.labels();
    const reached = signal<void>(), release = signal<void>(), real = barcodeGenerator.generateCode128Png;
    jest.spyOn(barcodeGenerator, 'generateCode128Png').mockImplementation(async (value) => { reached.done(); await release.promise; return real(value); });
    const label = f.sheet(['R1', 'B1']).then((r) => r);
    await reached.promise;
    // Answered while the PDF is still being made: generation holds no lock.
    expect((await f.patch('R1', { parent_location_code: 'A3' })).status).toBe(200);
    release.done();
    expect(refused(await label)).toEqual(STALE);
    expect(await f.labels()).toEqual(before);
  });
  it('recording waits for a change that is being saved, and then judges its result', async () => {
    const f = await fixture(), before = await f.labels();
    const locked = signal<number>(), release = signal<void>();
    const writer = withTenant(f.shopId, async (trx) => {
      await lockLocationHierarchy(trx, f.shopId);
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R1' }).update({ parent_location_code: 'A3' });
      locked.done(Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid));
      await release.promise;
    });
    const pid = await locked.promise;
    const label = f.single('R1', 'A2-R1').then((r) => r);
    let waited = false;
    for (const until = Date.now() + 10_000; !waited && Date.now() < until;) {
      waited = (await systemTransaction((trx) => trx.raw(
        `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND locktype = 'advisory' AND ? = ANY(pg_blocking_pids(pid))) AS w`, [pid]))).rows[0].w;
    }
    release.done(); await writer;
    expect(waited).toBe(true);
    expect(refused(await label)).toEqual(STALE);
    expect(await f.labels()).toEqual(before);
  });
  it('overlapping sheets both finish and leave one consistent record', async () => {
    const f = await fixture();
    const results = await Promise.all([f.sheet(['R1', 'S1', 'B1']), f.sheet(['B1', 'S1', 'R1']), f.single('S1')]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const after = await f.labels();
    expect([after.R1.address, after.S1.address, after.B1.address]).toEqual(['A2-R1', 'A2-R1-S1', 'A2-B1']);
    expect(after.R1.at).toEqual(after.B1.at);
  });
});

describe('migration 0299', () => {
  const load = () => require('../../../apps/backend/migrations/20270123120000_0299_location_label_address') as { up(k: Knex): Promise<void>; down(k: Knex): Promise<void> };
  /** Everything in here is rolled back. */
  const inside = async (body: (trx: Knex.Transaction) => Promise<void>) => {
    const undo = new Error('UNDO');
    await admin.transaction(async (trx) => { await trx.raw('SET LOCAL row_security = off'); await body(trx); throw undo; }).catch((error) => { if (error !== undo) throw error; });
  };
  /** Only in the rolled-back transaction: the label addresses of the tests above. */
  const clear = async (trx: Knex.Transaction) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx.raw('UPDATE public.warehouse_locations SET label_address = NULL WHERE label_address IS NOT NULL');
    await trx.raw('SET LOCAL session_replication_role = origin');
  };
  const column = async (trx: Knex.Transaction) => (await trx.raw(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'warehouse_locations' AND column_name = 'label_address'`)).rows;
  it('adds one nullable text column without a backfill; back and forward keeps every row and date', async () => {
    const f = await fixture();
    await withTenant(f.shopId, (trx) => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'F1' }).update({ last_printed_at: trx.fn.now() }));
    await inside(async (trx) => {
      await clear(trx);
      const all = () => trx('warehouse_locations').where({ shop_id: f.shopId }).orderBy('location_code').select('*');
      const before = await all();
      await load().down(trx);
      expect(await column(trx)).toEqual([]);
      await load().up(trx);
      expect(await column(trx)).toEqual([{ data_type: 'text', is_nullable: 'YES', column_default: null }]);
      expect(await all()).toEqual(before);
    });
  });
  it('refuses to go back while an address is stored, in any shop', async () => {
    const f = await fixture();
    expect((await f.single('F1')).status).toBe(200);
    await inside(async (trx) => { await expect(load().down(trx)).rejects.toThrow(/label addresses are stored/); });
    expect((await f.labels()).F1.address).toBe('F1');
  });
  it('going back waits for a label that is being recorded, and then refuses', async () => {
    const f = await fixture(), written = signal<void>(), release = signal<void>(), started = signal<number>();
    const writer = withTenant(f.shopId, async (trx) => {
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'F1' }).update({ label_address: 'F1' });
      written.done(); await release.promise;
    });
    await written.promise;
    const outcome = inside(async (trx) => {
      await clear(trx);
      started.done(Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid));
      await expect(load().down(trx)).rejects.toThrow(/label addresses are stored/);
    }).then(() => null, (error) => error);
    const pid = await started.promise;
    let waited = false;
    for (const until = Date.now() + 5000; !waited && Date.now() < until;) {
      waited = (await systemTransaction((trx) => trx.raw(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = ? AND NOT granted
        AND relation = 'public.warehouse_locations'::regclass) AS w`, [pid]))).rows[0].w;
    }
    release.done(); await writer;
    expect(await outcome).toBeNull();
    expect(waited).toBe(true);
    expect((await f.labels()).F1.address).toBe('F1');
  });
});
