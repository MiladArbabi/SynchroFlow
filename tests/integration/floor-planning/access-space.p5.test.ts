/**
 * MAP-05 Package 5: rack access space (migration 0300). Contract: overview-isometric-map-decision-contract.md, P5-1 to P5-12.
 * Runs on a disposable synchroflow_test_* database only.
 */
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createMember } from '../wms/pick-assign-sf-01.fixture';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);
const app = createApp();
let admin: Knex;
beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('DISPOSABLE_TEST_CONTEXT_REQUIRED');
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  admin = knexLib({ client: 'pg', connection: { host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGMIGRATION_USER,
    password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE }, pool: { min: 0, max: 2 } });
});
afterAll(async () => { if (admin) await admin.destroy(); });

async function fixture(tier: 'growth' | 'starter' = 'growth') {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => { const id = await createTenantShop(trx, `access-space-${suffix}`); await setTenantContext(trx, id); return id; });
  const warehouseId = crypto.randomUUID(), productId = crypto.randomUUID(), variantId = crypto.randomUUID();
  const userId = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@test.example`, password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier, allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'legacy_opening_balance_v1' });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: 'ROOT', is_default: true });
    const at = { shop_id: shopId, warehouse_id: warehouseId, active: true };
    await trx('warehouse_locations').insert({ ...at, location_code: 'ROOT', type: 'warehouse', position_x: 0, position_y: 0, width: 40, depth: 30 });
    const under = { ...at, parent_location_code: 'ROOT', zone_type: 'pick' };
    await trx('warehouse_locations').insert([
      { ...under, location_code: 'AISLE', type: 'lane', position_x: 2, position_y: 3, width: 4, depth: 1 },
      { ...under, location_code: 'R-1', type: 'bin', position_x: 10, position_y: 3, width: 1, depth: 0.5, rack_levels: 3 },
      { ...under, location_code: 'R-2', type: 'bin', position_x: 10, position_y: 4, width: 1, depth: 0.5, rack_levels: 3 },
      { ...under, location_code: 'PACK', type: 'bin', zone_type: 'pack', position_x: 20, position_y: 3, width: 2, depth: 1 },
    ]);
    await trx('warehouse_locations').insert({ ...at, location_code: 'R-1-L1', type: 'bin', zone_type: 'pick', parent_location_code: 'R-1', rack_level: 1 });
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId, title: 'Stock', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_product_id: productId, lasyncro_variant_id: variantId, title: 'Stock', sku: `AS-${suffix}`, unit_cost: '1.00', status: 'active' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: 'R-1',
      on_hand_quantity: 7, reserved_quantity: 2, committed_quantity: 0, available_quantity: 5, last_evaluated_at: new Date() });
    return Number(user.id);
  });
  return { shopId, userId, token: issueTestToken({ shopId, userId, tier }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const patch = (f: Fixture, code: string, body: object, token = f.token) =>
  request(app).patch(`/api/v1/floor-planning/zones/${code}`).set('Authorization', `Bearer ${token}`).send(body);
const row = (f: Fixture, code: string) => withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: code }).first());
const access = async (f: Fixture, code: string) => { const r = await row(f, code); return [r.access_front_m, r.access_rear_m, r.orientation].map(v => v === null ? null : Number(v)); };
const read = async (f: Fixture, path: 'layout' | 'grid') => {
  const response = await request(app).get(`/api/v1/floor-planning/${path}`).set('Authorization', `Bearer ${f.token}`);
  expect(response.status).toBe(200);
  return JSON.stringify(response.body);
};

describe('R2, R3, R10: storage', () => {
  it('starts as Not set, round-trips to a millimetre on both reads, and clears', async () => {
    const f = await fixture();
    expect(await access(f, 'R-1')).toEqual([null, null, 0]);
    expect((await patch(f, 'R-1', { access_front_m: 1.234, access_rear_m: 0.001, orientation: 180 })).status).toBe(200);
    expect(await access(f, 'R-1')).toEqual([1.234, 0.001, 180]);
    for (const path of ['layout', 'grid'] as const) expect(await read(f, path)).toMatch(/"access_front_m":"?1\.234"?/);
    expect((await patch(f, 'R-1', { access_front_m: null })).status).toBe(200);
    expect(await access(f, 'R-1')).toEqual([null, 0.001, 180]);
  });
  it.each([0, -1, 1000, 1.2345, '1.2'])('refuses %p and keeps what was saved', async bad => {
    const f = await fixture();
    await patch(f, 'R-1', { access_front_m: 1 });
    expect((await patch(f, 'R-1', { access_front_m: bad })).status).toBe(400);
    expect(await access(f, 'R-1')).toEqual([1, null, 0]);
  });
  it('the database refuses a size out of range too', async () => {
    const f = await fixture();
    await expect(withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-1' }).update({ access_rear_m: 0 }))).rejects.toThrow(/access_space_check_0300/);
  });
  it('changes nothing else of a rack with stock and a reservation', async () => {
    const f = await fixture();
    const rest = async () => { const { access_front_m: _a, access_rear_m: _b, updated_at: _c, ...other } = await row(f, 'R-1'); return other; };
    const stock = () => withTenant(f.shopId, trx => trx('inventory_truth').where({ shop_id: f.shopId }).select('*'));
    const before = [await rest(), await stock()];
    expect((await patch(f, 'R-1', { access_front_m: 2, access_rear_m: 2 })).status).toBe(200);
    expect([await rest(), await stock()]).toEqual(before);
  });
});

describe('R8, R9: access space never refuses a placement', () => {
  it('a blocked access space, and one past the floor, are saved; a rack is placed inside one', async () => {
    const f = await fixture();
    expect((await patch(f, 'R-1', { access_rear_m: 5, access_front_m: 50 })).status).toBe(200);
    expect((await patch(f, 'R-2', { position_x: 10, position_y: 3.6 })).status).toBe(200);
    expect(await access(f, 'R-1')).toEqual([50, 5, 0]);
  });
});

describe('R11, R12: lifecycle and kinds', () => {
  it('stations, aisles and shelf positions cannot have it; a rack that becomes a station loses it', async () => {
    const f = await fixture();
    for (const code of ['PACK', 'AISLE', 'R-1-L1', 'ROOT']) expect([code, (await patch(f, code, { access_front_m: 1 })).status]).toEqual([code, 400]);
    await patch(f, 'R-2', { access_front_m: 1, access_rear_m: 1 });
    expect((await patch(f, 'R-2', { zone_type: 'pack' })).status).toBe(200);
    expect((await access(f, 'R-2')).slice(0, 2)).toEqual([null, null]);
  });
  it('a rack that is deactivated and returned keeps it', async () => {
    const f = await fixture();
    await patch(f, 'R-2', { access_front_m: 1.5 });
    expect((await patch(f, 'R-2', { active: false })).status).toBe(200);
    expect((await patch(f, 'R-2', { active: true })).status).toBe(200);
    expect((await access(f, 'R-2'))[0]).toBe(1.5);
  });
});

describe('R6, R13: Multiply, plans, roles and shops', () => {
  const copy = (f: Fixture) => request(app).post('/api/v1/floor-planning/zones/duplicate').set('Authorization', `Bearer ${f.token}`)
    .send({ location_codes: ['R-2'], offsets: [{ x: 20, y: 16 }, { x: 22, y: 16 }] });
  it('copies have the same depths and front', async () => {
    const f = await fixture();
    await patch(f, 'R-2', { access_front_m: 1.2, access_rear_m: 0.4, orientation: 270 });
    const response = await copy(f);
    expect([response.status, response.body.error]).toEqual([201, undefined]);
    const copies = await withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, orientation: 270 }).whereNot({ location_code: 'R-2' }));
    expect(copies.map(c => [Number(c.access_front_m), Number(c.access_rear_m)])).toEqual([[1.2, 0.4], [1.2, 0.4]]);
  });
  it('Basic sets it on one rack and cannot multiply', async () => {
    const f = await fixture('starter');
    expect((await patch(f, 'R-2', { access_front_m: 1 })).status).toBe(200);
    expect((await copy(f)).status).toBe(403);
  });
  it('an operator and another shop change nothing', async () => {
    const f = await fixture(), other = await fixture();
    const operator = (await createMember(f.shopId, 'operator')).token;
    expect((await patch(f, 'R-2', { access_front_m: 1 }, operator)).status).toBe(403);
    await patch(other, 'R-2', { access_front_m: 9 });
    expect((await access(f, 'R-2'))[0]).toBeNull();
  });
});

describe('R16: migration 0300', () => {
  const load = () => require('../../../apps/backend/migrations/20270124120000_0300_rack_access_space') as { up(k: Knex): Promise<void>; down(k: Knex): Promise<void> };
  const inside = async (body: (trx: Knex.Transaction) => Promise<void>) => {
    const undo = new Error('UNDO');
    await admin.transaction(async trx => { await trx.raw('SET LOCAL row_security = off'); await body(trx); throw undo; }).catch(error => { if (error !== undo) throw error; });
  };
  const columns = async (trx: Knex.Transaction) => (await trx.raw(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='warehouse_locations' ORDER BY 1`)).rows.map((r: any) => r.column_name);
  const clear = async (trx: Knex.Transaction) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx.raw('UPDATE public.warehouse_locations SET access_front_m = NULL, access_rear_m = NULL WHERE access_front_m IS NOT NULL OR access_rear_m IS NOT NULL');
    await trx.raw('SET LOCAL session_replication_role = origin');
  };
  const pidOf = async (trx: Knex.Transaction) => Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const heldUp = async (pid: number) => {
    for (let i = 0; i < 100; i += 1) {
      if ((await admin.raw('SELECT 1 FROM pg_stat_activity WHERE pid = ? AND wait_event_type = ?', [pid, 'Lock'])).rows.length) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  };
  it('goes back and forward without changing an existing row', async () => {
    const f = await fixture();
    await inside(async trx => {
      await clear(trx);
      const all = () => trx('warehouse_locations').where({ shop_id: f.shopId }).orderBy('location_code').select('*');
      const before = await all(), named = await columns(trx);
      await load().down(trx);
      expect(await columns(trx)).toEqual(named.filter((n: string) => !n.startsWith('access_')));
      await load().up(trx);
      expect([await columns(trx), await all()]).toEqual([named, before]);
    });
  });
  it.each(['access_front_m', 'access_rear_m'])('refuses to go back while any shop uses %s', async field => {
    const f = await fixture();
    await patch(f, 'R-1', { [field]: 1 });
    await inside(async trx => { await expect(load().down(trx)).rejects.toThrow('0300 down refused: rack access space is configured'); });
    expect((await access(f, 'R-1')).filter(Boolean)).toEqual([1]);
  });
  it('going back waits for a size that is being saved, and then refuses', async () => {
    const f = await fixture();
    let written!: () => void, release!: () => void, started!: (pid: number) => void;
    const isWritten = new Promise<void>(r => { written = r; }), mayEnd = new Promise<void>(r => { release = r; }), pid = new Promise<number>(r => { started = r; });
    const writer = withTenant(f.shopId, async trx => {
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-1' }).update({ access_front_m: 1 });
      written(); await mayEnd;
    });
    await isWritten;
    const outcome = inside(async trx => {
      started(await pidOf(trx));
      expect(await load().down(trx).then(() => 'dropped', e => String(e.message))).toMatch(/0300 down refused/);
    }).then(() => null, e => e);
    const waited = await heldUp(await pid);
    release(); await writer;
    expect([await outcome, waited]).toEqual([null, true]);
  });
});
