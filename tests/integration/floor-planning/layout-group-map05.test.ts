/**
 * MAP-05 Package 2, slice 3 — spatial grouping, separate from operational identity (migration 0298).
 * Rules S2-1a … S2-2c and S3-1 … S3-6: docs/blueprints/overview-isometric-map-decision-contract.md.
 * Runs on a disposable synchroflow_test_* database only.
 */
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { loadLocationAddresses } from 'api-src/services/inventory/locationAddress.service';
import { releaseBatch } from 'api-src/services/wms/pickBatch.service';
import { createMember, seedOrder } from '../wms/pick-assign-sf-01.fixture';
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

/** AISLE-01 is the operational parent of R-IN; R-1, R-2 and AISLE-02 stand under the root. R-1 holds stock with a reservation. */
async function fixture(tier: 'growth' | 'starter' = 'growth') {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `layout-group-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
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
      { ...under, location_code: 'AISLE-01', type: 'lane', position_x: 2, position_y: 3, width: 4, depth: 1 },
      { ...under, location_code: 'AISLE-02', type: 'lane', position_x: 2, position_y: 9, width: 4, depth: 1 },
      { ...under, location_code: 'R-1', type: 'bin', position_x: 10, position_y: 3, width: 1, depth: 0.5, rack_levels: 3 },
      { ...under, location_code: 'R-2', type: 'bin', position_x: 12, position_y: 3, width: 1, depth: 0.5, rack_levels: 3 },
    ]);
    await trx('warehouse_locations').insert({ ...under, location_code: 'R-IN', type: 'bin', parent_location_code: 'AISLE-01', position_x: 2, position_y: 2, width: 1, depth: 0.5, rack_levels: 3 });
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId, title: 'Stock', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_product_id: productId, lasyncro_variant_id: variantId, title: 'Stock', sku: `LG-${suffix}`, unit_cost: '1.00', status: 'active' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    for (const code of ['R-1', 'R-IN']) await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: code,
      on_hand_quantity: 7, reserved_quantity: 2, committed_quantity: 0, available_quantity: 5, last_evaluated_at: new Date() });
    return Number(user.id);
  });
  return { shopId, warehouseId, userId, variantId, productId, token: issueTestToken({ shopId, userId, tier }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const call = (f: Fixture, method: 'patch' | 'post' | 'delete', path: string, body: object = {}) =>
  request(app)[method](`/api/v1/floor-planning/zones${path}`).set('Authorization', `Bearer ${f.token}`).send(body);
const group = (f: Fixture, location_codes: string[], state: string, aisle_code?: string) => call(f, 'patch', '/layout-group', { location_codes, state, aisle_code });
const rows = (f: Fixture, table: string) => withTenant(f.shopId, trx => trx(table).where({ shop_id: f.shopId }).select('*').orderByRaw('to_jsonb(??)::text', [table]));
/** What the editor gets after a reload. */
async function groups(f: Fixture): Promise<Record<string, string | null>> {
  const response = await request(app).get('/api/v1/floor-planning/layout').set('Authorization', `Bearer ${f.token}`);
  expect(response.status).toBe(200);
  return Object.fromEntries(response.body.zones.map((zone: any) => [zone.location_code, zone.layout_group_code]));
}
/** Everything about the locations except the group itself and the time of the change. */
const identities = async (f: Fixture) => (await rows(f, 'warehouse_locations')).map(({ layout_group_code: _group, updated_at: _at, ...rest }: any) => rest)
  .sort((a: any, b: any) => a.location_code.localeCompare(b.location_code));

describe('S3-1 grouping is saved without touching anything operational', () => {
  it('existing locations start as inherited', async () => {
    const f = await fixture();
    expect(new Set(Object.values(await groups(f)))).toEqual(new Set([null]));
  });
  it('groups a stocked and an empty rack, survives a reload, and leaves identity, address, parent and stock alone', async () => {
    const f = await fixture();
    const addresses = () => withTenant(f.shopId, async trx => JSON.stringify([...(await loadLocationAddresses(trx, f.shopId) as any)]));
    const before = { identities: await identities(f), stock: await rows(f, 'inventory_truth'), addresses: await addresses() };
    expect((await group(f, ['R-1', 'R-2'], 'grouped', 'AISLE-02')).body).toEqual({ success: true, updated: 2 });
    expect(await groups(f)).toMatchObject({ 'R-1': 'AISLE-02', 'R-2': 'AISLE-02', 'R-IN': null });
    expect({ identities: await identities(f), stock: await rows(f, 'inventory_truth'), addresses: await addresses() }).toEqual(before);
  });
  it('knows three states, also for a stocked rack inside its operational aisle', async () => {
    const f = await fixture();
    expect((await group(f, ['R-IN'], 'independent')).status).toBe(200);
    expect((await groups(f))['R-IN']).toBe('R-IN');
    expect((await group(f, ['R-IN'], 'grouped', 'AISLE-02')).status).toBe(200);
    expect((await groups(f))['R-IN']).toBe('AISLE-02');
    expect((await group(f, ['R-IN'], 'inherited')).status).toBe(200);
    expect((await groups(f))['R-IN']).toBeNull();
    expect((await identities(f)).find((row: any) => row.location_code === 'R-IN').parent_location_code).toBe('AISLE-01');
  });
  it('moving a group keeps it', async () => {
    const f = await fixture();
    await group(f, ['R-1'], 'grouped', 'AISLE-02');
    const moved = await call(f, 'patch', '/positions', { positions: [{ location_code: 'AISLE-02', position_x: 3, position_y: 12 }, { location_code: 'R-1', position_x: 11, position_y: 6 }] });
    expect(moved.status).toBe(200);
    expect((await groups(f))['R-1']).toBe('AISLE-02');
  });
});

describe('S3-1 open work', () => {
  it('a rack with a released pick batch is grouped, moved to another aisle and freed; the work and its reservation stay exactly as they were', async () => {
    const f = await fixture();
    const order = await seedOrder(f.shopId, { lasyncro_variant_id: f.variantId, lasyncro_product_id: f.productId }, 1);
    const batch = await withTenant(f.shopId, trx => releaseBatch(trx, f.shopId, 'manual', f.userId, undefined, undefined, [order], true));
    expect(batch).not.toBeNull();
    const work = async () => Object.fromEntries(await Promise.all(['pick_batches', 'pick_reservation_allocations', 'inventory_truth', 'inventory_movements', 'orders', 'order_line_items'].map(async table =>
      [table, table === 'order_line_items' ? await withTenant(f.shopId, trx => trx(table).where({ lasyncro_order_id: order }).select('*')) : await rows(f, table)])));
    const before = await work(), kept = await identities(f);
    expect(before.pick_batches).toHaveLength(1);
    expect(before.pick_reservation_allocations).toHaveLength(1);
    const rack = before.pick_reservation_allocations[0].location_code;
    expect(['R-1', 'R-IN']).toContain(rack);
    // The work is really open: the same rack cannot be switched off.
    expect((await call(f, 'patch', `/${rack}`, { active: false })).status).toBe(409);
    for (const [state, aisle] of [['grouped', 'AISLE-02'], ['grouped', 'AISLE-01'], ['independent', undefined], ['inherited', undefined]] as const) {
      expect((await group(f, [rack], state, aisle)).status).toBe(200);
      expect(await work()).toEqual(before);
    }
    expect(await identities(f)).toEqual(kept);
  });
});

describe('S3-2 refusals change nothing', () => {
  it('an operator cannot group, ungroup or reassign', async () => {
    const f = await fixture(), operator = await createMember(f.shopId, 'layout-operator');
    const before = await rows(f, 'warehouse_locations');
    for (const body of [{ state: 'grouped', aisle_code: 'AISLE-02' }, { state: 'independent' }, { state: 'inherited' }]) {
      const response = await request(app).patch('/api/v1/floor-planning/zones/layout-group').set('Authorization', `Bearer ${operator.token}`).send({ location_codes: ['R-1'], ...body });
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 403, error: 'ACTION_FORBIDDEN' });
    }
    expect(await rows(f, 'warehouse_locations')).toEqual(before);
    expect((await group(f, ['R-1'], 'grouped', 'AISLE-02')).status).toBe(200);
  });
  it.each([
    ['an unknown aisle', ['R-1'], 'grouped', 'NOPE', 409], ['a rack as target', ['R-1'], 'grouped', 'R-2', 409], ['the warehouse as target', ['R-1'], 'grouped', 'ROOT', 409],
    ['an aisle as member', ['R-1', 'AISLE-01'], 'grouped', 'AISLE-02', 400], ['an unknown rack', ['R-1', 'NOPE'], 'independent', undefined, 404],
    ['no aisle', ['R-1'], 'grouped', undefined, 400], ['an aisle that is not used', ['R-1'], 'independent', 'AISLE-02', 400], ['an unknown state', ['R-1'], 'other', undefined, 400],
    ['no racks', [], 'independent', undefined, 400], ['a rack twice', ['R-1', 'R-1'], 'independent', undefined, 400],
  ])('%s', async (_name, codes, state, aisle, status) => {
    const f = await fixture(), before = await rows(f, 'warehouse_locations');
    expect((await group(f, codes as string[], state as string, aisle as string | undefined)).status).toBe(status);
    expect(await rows(f, 'warehouse_locations')).toEqual(before);
  });
  it('another shop: neither its racks nor its aisles can be used', async () => {
    const [a, b] = [await fixture(), await fixture()];
    await withTenant(b.shopId, trx => trx('warehouse_locations').insert({ shop_id: b.shopId, warehouse_id: b.warehouseId, location_code: 'B-AISLE', type: 'lane', parent_location_code: 'ROOT', active: true, zone_type: 'pick' }));
    const before = await rows(b, 'warehouse_locations');
    expect((await group(a, ['R-1'], 'grouped', 'B-AISLE')).status).toBe(409);
    expect((await group(a, ['B-AISLE'], 'independent')).status).toBe(404);
    expect((await group(a, ['R-1'], 'grouped', 'AISLE-02')).status).toBe(200);
    expect(await rows(b, 'warehouse_locations')).toEqual(before);
  });
  it('another warehouse of the same shop is refused', async () => {
    const f = await fixture(), other = crypto.randomUUID();
    await withTenant(f.shopId, async trx => {
      await trx('warehouses').insert({ shop_id: f.shopId, warehouse_id: other, name: 'Second', root_location_code: 'ROOT-2', is_default: false });
      await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: other, location_code: 'ROOT-2', type: 'warehouse', active: true });
      await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: other, location_code: 'FAR-AISLE', type: 'lane', parent_location_code: 'ROOT-2', active: true, zone_type: 'pick' });
    });
    expect((await group(f, ['R-1'], 'grouped', 'FAR-AISLE')).status).toBe(409);
    expect((await groups(f))['R-1']).toBeNull();
  });
  it('needs the plan that can move several locations', async () => {
    expect((await group(await fixture('starter'), ['R-1'], 'independent')).status).toBe(403);
  });
});

describe('S3-3 deleting, renaming and copying', () => {
  it('a deleted aisle leaves its racks on their own; an aisle created later with the same code gets none of them', async () => {
    const f = await fixture();
    await group(f, ['R-1', 'R-IN'], 'grouped', 'AISLE-02');
    expect((await call(f, 'delete', '/AISLE-02')).status).toBe(200);
    // R-IN does not fall back to AISLE-01, its operational parent.
    expect(await groups(f)).toMatchObject({ 'R-1': 'R-1', 'R-IN': 'R-IN' });
    expect(await groups(f)).not.toHaveProperty('AISLE-02');
    const again = await call(f, 'post', '', { location_code: 'AISLE-02', type: 'lane', parent_location_code: 'ROOT', zone_type: 'pick' });
    expect({ status: again.status, body: again.body }).toMatchObject({ status: 201 });
    expect((await identities(f)).find((row: any) => row.location_code === 'AISLE-02')).toMatchObject({ type: 'lane', active: true });
    expect(await groups(f)).toMatchObject({ 'AISLE-02': null, 'R-1': 'R-1', 'R-IN': 'R-IN' });
  });
  it('an aisle and one of its racks can be deleted together', async () => {
    const f = await fixture();
    await group(f, ['R-1', 'R-2'], 'grouped', 'AISLE-02');
    expect((await call(f, 'delete', '', { location_codes: ['AISLE-02', 'R-2'] })).body).toEqual({ success: true, deleted: 2 });
    const after = await groups(f);
    expect(after['R-1']).toBe('R-1');
    expect(after).not.toHaveProperty('R-2');
  });
  it('the code of an aisle cannot be changed, so a group cannot lose it', async () => {
    const f = await fixture();
    await group(f, ['R-1'], 'grouped', 'AISLE-02');
    await expect(withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'AISLE-02' }).update({ location_code: 'AISLE-99' }))).rejects.toThrow(/LOCATION_IDENTITY_IMMUTABLE/);
    await expect(withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'AISLE-02' }).update({ type: 'bin' }))).rejects.toThrow(/LOCATION_LAYOUT_GROUP_IN_USE/);
  });
  it('a copied aisle has the copied racks; a rack copied alone stays with its aisle; one on its own stays so', async () => {
    const f = await fixture();
    await group(f, ['R-1'], 'grouped', 'AISLE-02'); await group(f, ['R-IN'], 'independent');
    const copy = async (codes: string[], offset: object) => {
      const response = await call(f, 'post', '/duplicate', { location_codes: codes, offset });
      expect(response.status).toBe(201);
      return Object.fromEntries(response.body.created.map((item: any) => [item.source_location_code, item.location_code]));
    };
    const both = await copy(['R-1', 'AISLE-02'], { x: 0, y: 12 }), alone = await copy(['R-1'], { x: 0, y: 5 }), own = await copy(['R-IN'], { x: 0, y: 22 });
    const after = await groups(f);
    expect(after[both['R-1']]).toBe(both['AISLE-02']);
    expect(after[alone['R-1']]).toBe('AISLE-02');
    expect(after[own['R-IN']]).toBe(own['R-IN']);
  });
  it('a rack that becomes a shelf position of another rack follows that rack', async () => {
    const f = await fixture();
    await group(f, ['R-2'], 'grouped', 'AISLE-02');
    await withTenant(f.shopId, trx => trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-2' }).update({ parent_location_code: 'R-1', rack_level: 2 }));
    expect((await groups(f))['R-2']).toBeNull();
    expect((await group(f, ['R-2'], 'grouped', 'AISLE-02')).status).toBe(409);
  });
});

describe('S3-4 migration 0298', () => {
  const load = () => require('../../../apps/backend/migrations/20270122120000_0298_layout_groups') as { up(k: Knex): Promise<void>; down(k: Knex): Promise<void> };
  const inside = async (body: (trx: Knex.Transaction) => Promise<void>) => {
    const undo = new Error('UNDO');
    await admin.transaction(async trx => { await trx.raw('SET LOCAL row_security = off'); await body(trx); throw undo; }).catch(error => { if (error !== undo) throw error; });
  };
  const columns = async (trx: Knex.Transaction) => (await trx.raw(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='warehouse_locations' ORDER BY 1`)).rows.map((row: any) => row.column_name);
  const leftovers = async (trx: Knex.Transaction) => (await trx.raw(`SELECT (SELECT count(*) FROM pg_trigger WHERE tgname LIKE '%0298%') + (SELECT count(*) FROM pg_proc WHERE proname LIKE '%0298%')
    + (SELECT count(*) FROM pg_class WHERE relname LIKE '%0298%') + (SELECT count(*) FROM pg_constraint WHERE conname LIKE '%0298%') AS n`)).rows[0].n;
  it('goes back and forward without changing a single existing row', async () => {
    const f = await fixture();
    await inside(async trx => {
      // Only in this rolled-back transaction: the groups of the tests above.
      await trx.raw('SET LOCAL session_replication_role = replica');
      await trx.raw('UPDATE public.warehouse_locations SET layout_group_code = NULL WHERE layout_group_code IS NOT NULL');
      await trx.raw('SET LOCAL session_replication_role = origin');
      const all = () => trx('warehouse_locations').where({ shop_id: f.shopId }).orderBy('location_code').select('*');
      const before = await all(), named = await columns(trx);
      await load().down(trx);
      expect(await columns(trx)).toEqual(named.filter((name: string) => name !== 'layout_group_code'));
      expect(Number(await leftovers(trx))).toBe(0);
      await load().up(trx);
      expect(await columns(trx)).toEqual(named);
      expect(await all()).toEqual(before);
    });
  });
  it('leaves no open checks, so a migration can write a location and then alter the table', async () => {
    const f = await fixture();
    await inside(async trx => {
      await setTenantContext(trx, f.shopId);
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-1' }).update({ layout_group_code: 'AISLE-02' });
      await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: 'NEW', type: 'bin', parent_location_code: 'ROOT', zone_type: 'pick', layout_group_code: 'AISLE-02' });
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'AISLE-02' }).delete();
      expect(await trx('warehouse_locations').where({ shop_id: f.shopId }).whereIn('location_code', ['NEW', 'R-1']).orderBy('location_code').pluck('layout_group_code')).toEqual(['NEW', 'R-1']);
      await trx.raw('ALTER TABLE public.warehouse_locations ADD COLUMN probe integer');
    });
  });
  /** Waits until PostgreSQL itself reports that this connection is held up by a lock on the table. */
  const heldUp = async (pid: number) => {
    for (const until = Date.now() + 5000; Date.now() < until;) {
      const { rows: [row] } = await systemTransaction(trx => trx.raw(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = ? AND NOT granted
        AND relation = 'public.warehouse_locations'::regclass) AS waiting`, [pid]));
      if (row.waiting) return true;
    }
    return false;
  };
  const pidOf = async (trx: Knex.Transaction) => Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const signal = <T,>() => { let done!: (value: T) => void; const promise = new Promise<T>(resolve => { done = resolve; }); return { promise, done }; };
  /** Only in this rolled-back transaction: the saved groups of the other tests. */
  const clear = async (trx: Knex.Transaction) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx.raw('UPDATE public.warehouse_locations SET layout_group_code = NULL WHERE layout_group_code IS NOT NULL');
    await trx.raw('SET LOCAL session_replication_role = origin');
  };
  it('going back waits for a group that is being saved, and then refuses', async () => {
    const f = await fixture(), written = signal<void>(), release = signal<void>(), started = signal<number>();
    const writer = withTenant(f.shopId, async trx => {
      await trx('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-1' }).update({ layout_group_code: 'AISLE-02' });
      written.done(); await release.promise;
    });
    await written.promise;
    const outcome = inside(async trx => {
      await clear(trx); started.done(await pidOf(trx));
      const result = await load().down(trx).then(() => 'dropped', error => String(error.message));
      expect(result).toMatch(/layout groups are in use/);
    }).then(() => null, error => error);
    const waited = await heldUp(await started.promise);
    release.done(); await writer;
    expect(await outcome).toBeNull();
    expect(waited).toBe(true);
    expect((await groups(f))['R-1']).toBe('AISLE-02');
  });
  it('a group saved while going back waits for its end', async () => {
    const f = await fixture(), started = signal<number>();
    let writer!: Promise<unknown>;
    await inside(async trx => {
      await clear(trx); await load().down(trx);
      writer = withTenant(f.shopId, async other => {
        started.done(await pidOf(other));
        await other('warehouse_locations').where({ shop_id: f.shopId, location_code: 'R-1' }).update({ layout_group_code: 'AISLE-02' });
      });
      expect(await heldUp(await started.promise)).toBe(true);
    });
    await writer; // going back was undone, so the write is kept
    expect((await groups(f))['R-1']).toBe('AISLE-02');
  });
  it('refuses to go back while a group is in use', async () => {
    const f = await fixture();
    await group(f, ['R-1'], 'grouped', 'AISLE-02');
    await inside(async trx => { await expect(load().down(trx)).rejects.toThrow(/layout groups are in use/); });
    expect((await groups(f))['R-1']).toBe('AISLE-02');
  });
});
