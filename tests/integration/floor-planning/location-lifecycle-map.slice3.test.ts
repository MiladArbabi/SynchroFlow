// Release D, canonical address, slice 3 (owner-ratified M1 to M8; CA-12).
//
// An inactive location keeps everything it is, stands on no map and takes no space. Coming back, it gets its own place, else the
// closest free one, else none. Runs on a disposable synchroflow_test_* database only.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { lockLocationHierarchy } from 'api-src/services/inventory/locationHierarchy.service';
import { assertStowDestinationEligible } from 'api-src/services/wms/stowDestinationEligibility.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60_000);
const app = createApp();
beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('DISPOSABLE_TEST_CONTEXT_REQUIRED');
  process.env.JWT_SECRET ||= 'test_jwt_secret';
});

type Row = Record<string, any>;
const at = (position_x: number, position_y: number, extra: Row = {}) => ({ position_x, position_y, width: 2, depth: 1, ...extra });

/** A 10 x 6 m floor with one aisle. Every other location is added by the test. */
async function fixture(tier: 'starter' | 'core' | 'growth' = 'growth') {
  const suffix = crypto.randomBytes(6).toString('hex'), warehouseId = crypto.randomUUID(), variantId = crypto.randomUUID(), productId = crypto.randomUUID();
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `lifecycle-map-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const users = await withTenant(shopId, async (trx) => {
    const ids: Record<string, number> = {};
    for (const role of ['owner', 'operator']) {
      const [user] = await trx('users').insert({ shop_id: shopId, email: `${role}-${suffix}@test.example`, password_hash: 'not_a_real_hash', first_name: role, role }).returning('id');
      ids[role] = Number(user.id);
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
    }
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: ids.owner, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier, allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'legacy_opening_balance_v1' });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: 'ROOT', is_default: true, active: true });
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId, title: 'Mug', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_product_id: productId, lasyncro_variant_id: variantId, title: 'Blue', sku: suffix, unit_cost: '1.00', status: 'active' });
    return ids;
  });
  const add = (code: string, extra: Row = {}) => withTenant(shopId, (trx) => trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
    location_code: code, parent_location_code: 'ROOT', type: 'bin', zone_type: 'pick', active: true, orientation: 0, ...extra }));
  await add('ROOT', { parent_location_code: null, type: 'warehouse', zone_type: null, position_x: 0, position_y: 0, width: 10, depth: 6 });
  await add('A1', { type: 'lane' });
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object, role = 'owner') => request(app)[method](`/api/v1/floor-planning${path}`)
    .set('Authorization', `Bearer ${issueTestToken({ shopId, userId: users[role], tier, roles: [role] })}`).send(body);
  const rows = () => withTenant(shopId, async (trx) => Object.fromEntries((await trx('warehouse_locations').where({ shop_id: shopId }).select('*'))
    .map((row: Row) => [row.location_code, row])) as Record<string, Row>);
  return {
    shopId, add, call, rows,
    one: (code: string, active: boolean) => call('patch', `/zones/${code}`, { active }),
    many: (location_codes: string[], active: boolean, role?: string) => call('patch', '/zones/active', { location_codes, active }, role),
    label: async (code: string) => { const zones = (await call('get', '/layout')).body.zones as Row[]; return zones.find((z) => z.location_code === code)!.label_state; },
    place: async (code: string) => { const row = (await rows())[code]; return row.position_x == null ? null : [Number(row.position_x), Number(row.position_y)]; },
    stock: (code: string, on_hand: number, reserved = 0) => withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: code, on_hand_quantity: on_hand, reserved_quantity: reserved,
        committed_quantity: 0, available_quantity: Math.max(0, on_hand - reserved), last_evaluated_at: new Date() });
    }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const brief = (res: request.Response) => ({ status: res.status, error: res.body.error, codes: res.body.location_codes });
const overlaps = (a: Row, b: Row) => Math.min(+a.position_x + +a.width, +b.position_x + +b.width) - Math.max(+a.position_x, +b.position_x) > 0.05
  && Math.min(+a.position_y + +a.depth, +b.position_y + +b.depth) - Math.max(+a.position_y, +b.position_y) > 0.05;

/** Both requests wait for the same lock, so they really overlap. */
async function together(f: Fixture, first: () => PromiseLike<request.Response>, second: () => PromiseLike<request.Response>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let held!: () => void;
  const locked = new Promise<void>((resolve) => { held = resolve; });
  const holder = withTenant(f.shopId, async (trx) => { await lockLocationHierarchy(trx, f.shopId); held(); await gate; });
  await locked;
  const both = Promise.all([Promise.resolve(first()), Promise.resolve(second())]);
  await new Promise((resolve) => setTimeout(resolve, 400));
  release();
  await holder;
  return both;
}

describe('M1, M2: deactivation keeps everything and frees the space', () => {
  it('keeps code, place, size, orientation, parent, group and label, and brings all of it back', async () => {
    const f = await fixture();
    await f.add('R1', at(2, 2, { parent_location_code: 'A1', orientation: 90, rack_levels: 4, layout_group_code: 'A1' }));
    expect((await f.call('post', '/zones/R1/print', {})).status).toBe(200);
    expect(await f.label('R1')).toBe('current');
    const before = (await f.rows()).R1;

    expect((await f.one('R1', false)).status).toBe(200);
    const { active, updated_at: _a, ...kept } = (await f.rows()).R1;
    const { active: _b, updated_at: _c, ...original } = before;
    expect(active).toBe(false);
    expect(kept).toEqual(original);
    expect(await f.label('R1')).toBe('current');

    const back = await f.one('R1', true);
    expect(back.body.placements).toEqual([{ location_code: 'R1', result: 'restored' }]);
    const { updated_at: _d, ...returned } = (await f.rows()).R1;
    expect(returned).toEqual({ ...original, active: true });
    expect(await f.label('R1')).toBe('current');
  });

  it('takes no space for a new, moved, copied or resized location, and accepts no new work or label', async () => {
    const f = await fixture();
    await f.add('OLD', at(2, 2, { active: false }));
    await f.add('MOVE', at(6, 4));
    await f.add('PICK-01', at(6, 0));
    expect((await f.call('post', '/zones', { location_code: 'NEW', type: 'bin', zone_type: 'pick', parent_location_code: 'ROOT', ...at(2, 2) })).status).toBe(201);
    expect((await f.call('delete', '/zones/NEW')).status).toBe(200);
    expect((await f.call('patch', '/zones/positions', { positions: [{ location_code: 'MOVE', position_x: 2.5, position_y: 2 }] })).status).toBe(200);
    expect((await f.call('patch', '/zones/MOVE', { position_x: 0, width: 3 })).status).toBe(200);
    expect((await f.call('patch', '/zones/MOVE', { position_y: 4 })).status).toBe(200);
    expect((await f.call('post', '/zones/duplicate', { location_codes: ['PICK-01'], offset: { x: -4, y: 2 } })).status).toBe(201);
    await expect(withTenant(f.shopId, (trx) => assertStowDestinationEligible(trx, f.shopId, 'OLD'))).rejects.toThrow('STOW_DESTINATION_INACTIVE');
    expect((await f.call('post', '/zones/OLD/print', {})).status).toBe(409);
  });

  it('active locations still take their space', async () => {
    const f = await fixture();
    await f.add('R1', at(2, 2));
    expect(brief(await f.call('post', '/zones', { location_code: 'NEW', type: 'bin', parent_location_code: 'ROOT', ...at(3, 2) }))).toEqual({ status: 422, error: 'LOCATION_OVERLAP', codes: ['R1'] });
  });
});

describe('M3: a returning location gets its place, the closest free one, or none', () => {
  it('goes to the closest free place, the same one every time, without changing size, address or label', async () => {
    const places: unknown[] = [];
    for (const order of [['TAKEN', 'NEAR'], ['NEAR', 'TAKEN']]) {
      const f = await fixture();
      await f.add('R1', at(2, 2, { parent_location_code: 'A1', orientation: 90 }));
      expect((await f.call('post', '/zones/R1/print', {})).status).toBe(200);
      const label = (await f.rows()).R1.label_address;
      expect((await f.one('R1', false)).status).toBe(200);
      const standing: Record<string, Row> = { TAKEN: at(2, 2), NEAR: at(2, 3) };
      for (const code of order) await f.add(code, standing[code]);

      const back = await f.one('R1', true);
      expect(back.status).toBe(200);
      places.push(back.body.placements);
      const row = (await f.rows()).R1;
      expect([Number(row.width), Number(row.depth), row.orientation, row.label_address]).toEqual([2, 1, 90, label]);
      expect(await f.label('R1')).toBe('current');
    }
    expect(places[0]).toEqual([{ location_code: 'R1', result: 'relocated', position_x: 2, position_y: 1.05 }]);
    expect(places[1]).toEqual(places[0]);
  });

  it('stays without a place on a full floor, and a location that never had one gets none', async () => {
    const f = await fixture();
    await f.add('R1', at(2, 2, { active: false }));
    await f.add('LOOSE', { active: false });
    await f.add('FULL', { position_x: 0, position_y: 0, width: 10, depth: 6 });
    expect((await f.many(['R1', 'LOOSE'], true)).body.placements).toEqual([{ location_code: 'LOOSE', result: 'unplaced' }, { location_code: 'R1', result: 'unplaced' }]);
    const { R1 } = await f.rows();
    expect([R1.active, R1.position_x, R1.position_y, Number(R1.width), Number(R1.depth)]).toEqual([true, null, null, 2, 1]);
  });

  it('gives saved places back first when several return at once', async () => {
    const f = await fixture();
    await f.add('FIRST', at(2, 2, { active: false }));
    await f.add('SECOND', at(2, 3, { active: false }));
    await f.add('TAKEN', at(2, 2));
    expect((await f.many(['FIRST', 'SECOND'], true)).body.placements).toEqual([
      { location_code: 'FIRST', result: 'relocated', position_x: 2, position_y: 1.05 }, { location_code: 'SECOND', result: 'restored' }]);
  });

  it('puts two that wait for the same place, and a new one, next to each other when they come at the same moment', async () => {
    const f = await fixture();
    await f.add('R1', at(2, 2, { active: false }));
    await f.add('R2', at(2, 2, { active: false }));
    const both = await together(f, () => f.one('R1', true), () => f.one('R2', true));
    expect(both.map((res) => res.body.placements?.[0].result).sort()).toEqual(['relocated', 'restored']);
    let rows = await f.rows();
    expect(overlaps(rows.R1, rows.R2)).toBe(false);

    await f.add('R3', at(6, 2, { active: false }));
    const [back, created] = await together(f, () => f.one('R3', true),
      () => f.call('post', '/zones', { location_code: 'NEW', type: 'bin', parent_location_code: 'ROOT', ...at(6, 2) }));
    expect(back.status).toBe(200);
    expect([back.body.placements[0].result, created.status]).toEqual(created.status === 201 ? ['relocated', 201] : ['restored', 422]);
    rows = await f.rows();
    if (rows.NEW) expect(overlaps(rows.R3, rows.NEW)).toBe(false);
  });
});

it('M4: tracked shelves follow their rack and never get a place of their own', async () => {
  const f = await fixture();
  await f.add('R1', at(2, 2, { rack_levels: 3 }));
  for (const level of [1, 2]) await f.add(`R1-L${level}`, { parent_location_code: 'R1', rack_level: level });
  expect((await f.many(['R1-L1', 'R1', 'R1-L2'], false)).status).toBe(200);
  await f.add('TAKEN', at(2, 2));
  const back = await f.many(['R1-L2', 'R1-L1', 'R1'], true);
  expect(back.body.placements).toEqual([{ location_code: 'R1', result: 'relocated', position_x: 2, position_y: 2.95 },
    { location_code: 'R1-L1', result: 'with_parent' }, { location_code: 'R1-L2', result: 'with_parent' }]);
  const rows = await f.rows();
  for (const level of [1, 2]) expect([rows[`R1-L${level}`].active, rows[`R1-L${level}`].position_x, rows[`R1-L${level}`].rack_level]).toEqual([true, null, level]);
});

it.each([['stock', 3, 0], ['a reservation', 0, 1]])('M5, M6: %s on one location stops the whole change', async (_name, onHand, reserved) => {
  const f = await fixture();
  await f.add('R1', at(2, 2)); await f.add('R2', at(5, 2));
  await f.stock('R2', onHand, reserved);
  const before = await f.rows();
  expect(brief(await f.many(['R1', 'R2'], false))).toMatchObject({ status: 409, error: 'LOCATION_LIFECYCLE_BLOCKED: inventory' });
  expect(await f.rows()).toEqual(before);
});

describe('M6: parents, whole sets and plans', () => {
  it('names the active locations inside, and changes parent and children together or not at all', async () => {
    const f = await fixture();
    await f.add('R1', at(2, 2, { parent_location_code: 'A1', rack_levels: 2 }));
    await f.add('R1-L1', { parent_location_code: 'R1', rack_level: 1 });
    await f.add('GONE', { parent_location_code: 'A1', active: false });
    const before = await f.rows();
    expect(brief(await f.one('A1', false))).toEqual({ status: 409, error: 'LOCATION_PARENT_IN_USE', codes: ['R1', 'R1-L1'] });
    expect(brief(await f.many(['A1', 'R1'], false))).toEqual({ status: 409, error: 'LOCATION_PARENT_IN_USE', codes: ['R1-L1'] });
    expect(brief(await f.many(['A1', 'NOPE'], false))).toMatchObject({ status: 404 });
    expect(brief(await f.many(['ROOT', 'R1'], false))).toMatchObject({ status: 400 });
    expect(await f.rows()).toEqual(before);

    expect((await f.many(['A1', 'R1', 'R1-L1'], false)).body).toMatchObject({ success: true, updated: 3 });
    expect(brief(await f.one('R1-L1', true))).toEqual({ status: 409, error: 'LOCATION_PARENT_INVALID', codes: ['A1', 'R1'] });
    expect(brief(await f.many(['R1', 'R1-L1'], true))).toEqual({ status: 409, error: 'LOCATION_PARENT_INVALID', codes: ['A1'] });
    expect((await f.many(['R1-L1', 'R1', 'A1'], true)).body).toMatchObject({ success: true, updated: 3 });
    expect((await f.rows()).GONE.active).toBe(false);
    expect((await f.many(['R1', 'A1'], true)).body).toMatchObject({ success: true, updated: 0, placements: [] });
  });

  it.each([[{}], [{ location_codes: [], active: false }], [{ location_codes: ['R1', 'R1'], active: false }], [{ location_codes: ['R1'], active: 'no' }]])('refuses %j', async (body) => {
    const f = await fixture();
    await f.add('R1', at(2, 2));
    expect((await f.call('patch', '/zones/active', body)).status).toBe(400);
    expect((await f.rows()).R1.active).toBe(true);
  });

  it('Basic changes one at a time, Core several; an operator none; another shop is never reached', async () => {
    const basic = await fixture('starter'), core = await fixture('core');
    for (const f of [basic, core]) { await f.add('R1', at(2, 2)); await f.add('R2', at(5, 2)); }
    await core.add('ONLY-CORE');
    const refused = await basic.many(['R1', 'R2'], false);
    expect({ status: refused.status, ...refused.body }).toMatchObject({ status: 403, capabilityId: 'warehouse.floor_advanced' });
    expect((await basic.one('R1', false)).status).toBe(200);
    expect((await basic.one('R1', true)).body.placements).toEqual([{ location_code: 'R1', result: 'restored' }]);
    expect((await core.many(['R1', 'R2'], false, 'operator')).status).toBe(403);
    expect((await core.many(['R1', 'R2'], false)).status).toBe(200);
    expect((await basic.one('ONLY-CORE', false)).status).toBe(404);
    expect((await core.rows())['ONLY-CORE'].active).toBe(true);
    expect((await basic.rows()).R2.active).toBe(true);
  });
});

describe('M7: removing a parent needs a choice for what is inside', () => {
  async function aisle() {
    const f = await fixture();
    await f.add('A2', { type: 'lane' });
    await f.add('R1', at(2, 2, { parent_location_code: 'A1', rack_levels: 2 }));
    await f.add('R1-L1', { parent_location_code: 'R1', rack_level: 1 });
    await f.add('OFF', { parent_location_code: 'A1', active: false });
    return f;
  }
  it('refuses without a choice, names everything inside and removes nothing', async () => {
    const f = await aisle();
    const before = await f.rows();
    expect(brief(await f.call('delete', '/zones/A1'))).toEqual({ status: 409, error: 'LOCATION_HAS_CHILDREN', codes: ['OFF', 'R1', 'R1-L1'] });
    expect(brief(await f.call('delete', '/zones', { location_codes: ['A1'] }))).toMatchObject({ status: 409, codes: ['OFF', 'R1', 'R1-L1'] });
    expect(await f.rows()).toEqual(before);
  });
  it('moves the children, keeps their places and marks their labels for reprint', async () => {
    const f = await aisle();
    expect((await f.call('post', '/zones/R1/print', {})).status).toBe(200);
    expect((await f.call('delete', '/zones', { location_codes: ['A1'], move_children_to: 'A2' })).body).toEqual({ success: true, deleted: 1 });
    const rows = await f.rows();
    expect(rows.A1).toBeUndefined();
    expect([rows.R1.parent_location_code, rows.OFF.parent_location_code, rows['R1-L1'].parent_location_code]).toEqual(['A2', 'A2', 'R1']);
    expect([await f.place('R1'), rows.OFF.active, await f.label('R1')]).toEqual([[2, 2], false, 'reprint']);
  });
  it('removes the children only when they are named too', async () => {
    const f = await aisle();
    expect((await f.call('delete', '/zones', { location_codes: ['A1', 'R1', 'R1-L1', 'OFF'] })).body).toEqual({ success: true, deleted: 4 });
  });
  it('refuses a move into itself or nowhere, and while a child holds stock', async () => {
    const f = await aisle();
    const before = await f.rows();
    for (const target of ['A1', 'R1', 'R1-L1', 'NOPE', 'OFF', 7]) {
      const res = await f.call('delete', '/zones', { location_codes: ['A1'], move_children_to: target });
      expect([400, 404, 409]).toContain(res.status);
    }
    await f.stock('R1-L1', 2);
    expect(brief(await f.call('delete', '/zones', { location_codes: ['A1'], move_children_to: 'A2' }))).toMatchObject({ status: 409, error: 'LOCATION_LIFECYCLE_BLOCKED: inventory' });
    expect(await f.rows()).toEqual(before);
  });
});

it('M8: resizing the floor ignores an inactive location; its return is checked against the new floor', async () => {
  const f = await fixture();
  await f.add('R1', at(7, 4, { active: false }));
  await f.add('R2', at(3, 0));
  expect(brief(await f.call('patch', '/zones/ROOT', { width: 4 }))).toMatchObject({ status: 422, codes: ['R2'] });
  expect((await f.call('patch', '/zones/ROOT', { width: 6 })).status).toBe(200);
  expect(await f.place('R1')).toEqual([7, 4]);
  expect((await f.one('R1', true)).body.placements).toEqual([{ location_code: 'R1', result: 'relocated', position_x: 4, position_y: 4 }]);
});
