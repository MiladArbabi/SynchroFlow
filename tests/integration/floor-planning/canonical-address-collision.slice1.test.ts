// Release D, canonical address, slice 1 (owner-ratified A5 and A6).
//
// No change may leave one address, code or override meaning two locations,
// also for the locations beneath the changed one and for simultaneous writers.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { loadLocationAddresses } from 'api-src/services/inventory/locationAddress.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60_000);
const app = createApp();
beforeAll(() => { process.env.JWT_SECRET ||= 'test_jwt_secret'; });

async function fixture(extra: Array<[string, string, string, string?]> = []) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `address-collision-${suffix}`);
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
      ['ROOT', null, 'warehouse'], ['AISLE-02', 'ROOT', 'lane'], ['AISLE-03', 'ROOT', 'lane'], ['B-01', 'AISLE-02', 'bin'], ...extra,
    ];
    for (const [code, parent, type, barcode] of rows) await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
      location_code: code, parent_location_code: parent, type, zone_type: type === 'bin' ? 'pick' : null, active: true, barcode: barcode ?? null });
    return Number(user.id);
  });
  const token = issueTestToken({ shopId, userId, tier: 'growth' });
  const call = (method: 'post' | 'patch', path: string, body: object) =>
    request(app)[method](`/api/v1/floor-planning${path}`).set('Authorization', `Bearer ${token}`).send(body);
  return {
    create: (body: object) => call('post', '/zones', { type: 'bin', zone_type: 'pick', ...body }),
    patch: (code: string, body: object) => call('patch', `/zones/${code}`, body),
    duplicate: (body: object) => call('post', '/zones/duplicate', body),
    group: (body: object) => call('patch', '/zones/layout-group', body),
    rows: () => withTenant(shopId, (trx) => trx('warehouse_locations').where({ shop_id: shopId }).orderBy('location_code').select('*')),
    addresses: (codes: string[]) => withTenant(shopId, async (trx) => Object.fromEntries(await loadLocationAddresses(trx, shopId, codes))),
  };
}
const refused = (res: request.Response) => ({ status: res.status, error: res.body.error });
const COLLISION = { status: 409, error: 'LOCATION_ADDRESS_COLLISION' };

describe('A5: address collisions are refused and nothing is written', () => {
  it('create: a code, an override or a resulting address that another location already answers to', async () => {
    const f = await fixture([['B-07', 'AISLE-02', 'bin'], ['AISLE-03-X-01', 'ROOT', 'bin'], ['Y-09', 'ROOT', 'bin', 'AISLE-03-Y-01']]);
    const before = await f.rows();
    expect(refused(await f.create({ location_code: 'AISLE-02-B-01', parent_location_code: 'AISLE-02' }))).toEqual(COLLISION);
    expect(refused(await f.create({ location_code: 'NEW-1', barcode: 'AISLE-02-B-07' }))).toEqual(COLLISION);
    expect(refused(await f.create({ location_code: 'X-01', parent_location_code: 'AISLE-03' }))).toEqual(COLLISION);
    expect(refused(await f.create({ location_code: 'Y-01', parent_location_code: 'AISLE-03' }))).toEqual(COLLISION);
    expect(await f.rows()).toEqual(before);
    expect((await f.create({ location_code: 'B-02', parent_location_code: 'AISLE-02' })).status).toBe(201);
  });

  it('copy: a copy whose address is taken is refused with the whole copy', async () => {
    const f = await fixture([['PICK-01', 'AISLE-02', 'bin'], ['AISLE-02-PICK-02', 'ROOT', 'bin']]);
    const before = await f.rows();
    expect(refused(await f.duplicate({ location_codes: ['PICK-01'], offset: { x: 1, y: 1 }, location_code: 'PICK-02' }))).toEqual(COLLISION);
    expect(await f.rows()).toEqual(before);
    expect((await f.duplicate({ location_codes: ['PICK-01'], offset: { x: 1, y: 1 }, location_code: 'PICK-05' })).status).toBe(201);
  });

  it('new parent: the address of a location further down decides too', async () => {
    const f = await fixture([['RACK', 'AISLE-02', 'bin'], ['S-1', 'RACK', 'bin'], ['AISLE-03-RACK-S-1', 'ROOT', 'bin']]);
    const before = await f.rows();
    expect(refused(await f.patch('RACK', { parent_location_code: 'AISLE-03' }))).toEqual(COLLISION);
    expect(await f.rows()).toEqual(before);
  });

  it('override: another location’s address is refused, the location’s own address is fine', async () => {
    const f = await fixture([['Z-1', 'ROOT', 'bin']]);
    const before = await f.rows();
    expect(refused(await f.patch('Z-1', { barcode: 'AISLE-02-B-01' }))).toEqual(COLLISION);
    expect(await f.rows()).toEqual(before);
    expect((await f.patch('B-01', { barcode: 'AISLE-02-B-01' })).status).toBe(200);
  });

  it('simultaneous writers: exactly one of two colliding locations is created', async () => {
    const f = await fixture();
    const results = await Promise.all([
      f.create({ location_code: 'Q-01', parent_location_code: 'AISLE-03' }),
      f.create({ location_code: 'AISLE-03-Q-01', parent_location_code: 'ROOT' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(refused(results.find((r) => r.status === 409)!)).toEqual(COLLISION);
    expect((await f.rows()).filter((r) => r.location_code.endsWith('Q-01'))).toHaveLength(1);
  });

  it('an unrelated edit still works beside a collision from before this rule', async () => {
    const f = await fixture([['AISLE-02-B-01', 'ROOT', 'bin']]);
    expect((await f.patch('B-01', { width: 1.2, depth: 0.8 })).status).toBe(200);
  });
});

describe('A6: only the operational parent changes an address', () => {
  it('a new parent changes it for everything beneath; grouping, moving and turning do not; codes never change', async () => {
    const f = await fixture([['RACK', 'AISLE-02', 'bin'], ['S-1', 'RACK', 'bin']]);
    const codes = ['RACK', 'S-1'];
    const start = await f.addresses(codes);
    expect(start).toEqual({ RACK: 'AISLE-02-RACK', 'S-1': 'AISLE-02-RACK-S-1' });
    expect((await f.patch('RACK', { position_x: 3, position_y: 4, width: 2, depth: 1, orientation: 90 })).status).toBe(200);
    expect((await f.group({ location_codes: ['RACK'], state: 'grouped', aisle_code: 'AISLE-03' })).status).toBe(200);
    expect(await f.addresses(codes)).toEqual(start);
    expect((await f.patch('RACK', { parent_location_code: 'AISLE-03' })).status).toBe(200);
    expect(await f.addresses(codes)).toEqual({ RACK: 'AISLE-03-RACK', 'S-1': 'AISLE-03-RACK-S-1' });
    expect((await f.rows()).map((r) => r.location_code)).toEqual(expect.arrayContaining(codes));
  });
});
