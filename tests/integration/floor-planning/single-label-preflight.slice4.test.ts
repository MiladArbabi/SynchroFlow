// Release D, canonical address, slice 4: the format check also answers for the single label, before anything is generated.
// Runs on a disposable synchroflow_test_* database only.
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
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
  };
}

it('one location: the check covers the single label and agrees with generation; nothing is recorded', async () => {
  const f = await fixture();
  const before = await f.labels();
  const fits = await f.check(['B1']);
  expect(fits.status).toBe(200);
  expect(fits.body.formats.single).toEqual([]);
  const refused = await f.check([LONG]);
  const single = await f.single(LONG);
  expect(refused.body.formats.single).toEqual(single.status === 422 ? [LONG] : []);
  const aisle = await f.check(['A2']);
  expect(aisle.body.formats.single).toEqual([]);
  expect((await f.labels()).B1).toEqual(before.B1);
  expect((await f.labels()).A2).toEqual(before.A2);
});

it('an address too long for the single label is refused by the check and by generation alike', async () => {
  const f = await fixture();
  const code = `${LONG}-${LONG}`.slice(0, 60);
  const made = await f.create({ location_code: code, parent_location_code: LONG });
  expect(made.status).toBe(201);
  expect((await f.check([code])).body.formats.single).toEqual([code]);
  expect((await f.single(code)).status).toBe(422);
  expect((await f.labels())[code]).toEqual({ address: null, at: null });
});

it('several locations: the single label is no choice, so it is not reported', async () => {
  const f = await fixture();
  const check = await f.check(['B1', 'S1']);
  expect(check.body.formats.single).toBeUndefined();
  expect(Object.keys(check.body.formats)).toContain('dymo-1x2');
});
