// Release D, canonical address, slice 1 (owner-ratified A3 to A8).
//
// A scanned or typed full address resolves to the location's internal code in
// every warehouse flow. Two locations behind one value are refused, never
// guessed. Stock, custody and retries keep the internal code.
import crypto from 'crypto';
import request from 'supertest';
import type { Knex } from 'knex';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { resolveLocationIdentity } from 'api-src/services/wms/locationIdentity.service';
import { resolveProblemBin } from 'api-src/services/wms/receiveHeldCustody.service';
import { inspectRegistration, registerExactUnit } from 'api-src/services/inventory/problemBinRegistration.service';
import { issueTestToken } from '../../unit/helpers/auth';
import { app as pickApp, fixture as pickFixture, release as releasePick } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const app = createApp();
const originalFlag = process.env.FREE_STOW_ENABLED;
beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.FREE_STOW_ENABLED = 'true';
});
afterAll(() => { if (originalFlag === undefined) delete process.env.FREE_STOW_ENABLED; else process.env.FREE_STOW_ENABLED = originalFlag; });

// Internal code -> full address.
const SOURCE = 'B-02', SOURCE_ADDRESS = 'A-01-PICK-02-B-02';
const DEST = 'B-04', DEST_ADDRESS = 'A-01-PICK-02-B-04';
const PB = 'PB-1', PB_ADDRESS = 'Z-09-PB-1', PB_BARCODE = 'pb label';

async function fixture() {
  const unique = crypto.randomBytes(5).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `address-s1-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const warehouseId = crypto.randomUUID(), variantId = crypto.randomUUID();
  const lsus = [0, 1].map(() => `LSU-${crypto.randomUUID().slice(0, 12)}`);
  const ownerId = await withTenant(shopId, async (trx) => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${unique}@test.example`,
      password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id, phase: 'FT2', since: new Date(),
      last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'reconcile_opening_expectation_v2' }).onConflict('shop_id').ignore();
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main', root_location_code: 'ROOT', is_default: true, active: true });
    const rows: Array<[string, string | null, string, string | null, string?]> = [
      ['ROOT', null, 'warehouse', null], ['A-01', 'ROOT', 'lane', null], ['Z-09', 'ROOT', 'lane', null],
      ['PICK-02', 'A-01', 'bin', 'pick'], [SOURCE, 'PICK-02', 'bin', 'pick'], [DEST, 'PICK-02', 'bin', 'pick'],
      [PB, 'Z-09', 'bin', 'problem', PB_BARCODE], ['FLAT-1', 'ROOT', 'bin', 'pick'],
    ];
    for (const [code, parent, type, zone, barcode] of rows) await trx('warehouse_locations').insert({ shop_id: shopId,
      warehouse_id: warehouseId, location_code: code, parent_location_code: parent, type, zone_type: zone, active: true, barcode: barcode ?? null });
    const productId = crypto.randomUUID();
    await trx('products').insert({ lasyncro_product_id: productId, shop_id: shopId, title: 'Mug', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
      sku: `S1-${unique}`, title: 'Blue', unit_cost: '5.00', status: 'active' });
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `Supplier ${unique}`, active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id, status: 'received' }).returning('id');
    const [poLine] = await trx('purchase_order_line_items').insert({ po_id: po.id, shop_id: shopId, lasyncro_variant_id: variantId,
      description: 'Mug', quantity_ordered: 2, quantity_received: 2 }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id, status: 'closed', total_variants: 1, total_units: 2 }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id, po_line_item_id: poLine.id,
      lasyncro_variant_id: variantId, quantity_expected: 2, quantity_accepted: 2, inspection_complete: true }).returning('receive_job_line_id');
    for (const [i, id] of lsus.entries()) await trx('inventory_units').insert({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed',
      receive_sequence: i + 1, receive_job_line_id: line.receive_job_line_id, current_location_code: SOURCE, lasyncro_unit_id: id, label_printed_at: new Date() });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: SOURCE,
      on_hand_quantity: 2, reserved_quantity: 0, committed_quantity: 0, available_quantity: 2, last_evaluated_at: new Date() });
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'inbound_purchase', quantity_delta: 2, location_code: SOURCE,
      reference_type: 'test_seed', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_seed', occurred_at: new Date() });
    return Number(user.id);
  });
  const token = issueTestToken({ shopId, userId: ownerId, tier: 'growth', roles: ['owner'] });
  return { shopId, warehouseId, variantId, lsus, ownerId, token };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const auth = (f: { token: string }) => ({ Authorization: `Bearer ${f.token}` });
const post = (f: { token: string }, path: string, body: object) => request(app).post(`/api/v1/wms${path}`).set(auth(f)).send(body);
const get = (f: { token: string }, path: string, query: object) => request(app).get(`/api/v1/wms${path}`).set(auth(f)).query(query);
const projected = <T>(f: Fixture, work: (trx: Knex.Transaction) => Promise<T>) =>
  withTenant(f.shopId, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); return work(trx); });

const state = (f: Fixture) => withTenant(f.shopId, async (trx) => ({
  truth: (await trx('inventory_truth').where({ shop_id: f.shopId }).orderBy('location_code'))
    .map((r) => [r.location_code, Number(r.on_hand_quantity), Number(r.reserved_quantity), Number(r.available_quantity)]),
  units: await trx('inventory_units').where({ shop_id: f.shopId }).orderBy('receive_sequence').select('lasyncro_unit_id', 'status', 'current_location_code'),
  movements: await trx('inventory_movements').where({ shop_id: f.shopId }).orderBy(['location_code', 'quantity_delta']).select('location_code', 'quantity_delta', 'movement_type'),
  settlements: await trx('problem_bin_registration_resolutions').where({ shop_id: f.shopId }).select('operation_id', 'request', 'result'),
}));

/** A location whose own code is the source's full address: one value, two locations. */
const addCollision = (f: Fixture, code = SOURCE_ADDRESS, zone = 'pick') => withTenant(f.shopId, (trx) => trx('warehouse_locations').insert({
  shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: code, parent_location_code: 'ROOT', type: 'bin', zone_type: zone, active: false }));

describe('A3: every lookup accepts the full address and answers with the internal code', () => {
  it('Stow, Count, Free Scan, Quick Scan and Scan Info', async () => {
    const f = await fixture();
    for (const value of [SOURCE_ADDRESS, SOURCE]) {
      const location = await post(f, '/location/resolve', { scanned_value: value });
      expect({ status: location.status, code: location.body.location_code }).toEqual({ status: 200, code: SOURCE });
      const scan = await post(f, '/scan/resolve', { scanned_value: value });
      expect({ status: scan.status, code: scan.body.location_code }).toEqual({ status: 200, code: SOURCE });
      const identified = await post(f, '/scan/resolve', { scanned_value: value, identify: true });
      expect(identified.body.status).toBe('found');
      expect(identified.body.matches).toEqual([expect.objectContaining({ kind: 'location', location_code: SOURCE })]);
    }
  });

  it('Problem Bin lookups for Pack, Stow, Free Scan and Receive', async () => {
    const f = await fixture();
    const bin = await get(f, '/problem-bin/resolve', { scan: PB_ADDRESS });
    expect({ status: bin.status, code: bin.body.location_code }).toEqual({ status: 200, code: PB });
    const presence = await get(f, '/problem-bin/physical-presence', { bin: PB_ADDRESS });
    expect({ status: presence.status, code: presence.body.location_code }).toEqual({ status: 200, code: PB });
    await withTenant(f.shopId, async (trx) => {
      const { receive_job_id: receiveJobId } = await trx('receive_jobs').where({ shop_id: f.shopId }).first('receive_job_id');
      expect((await resolveProblemBin(trx, { shopId: f.shopId, receiveJobId, scannedValue: PB_ADDRESS })).location_code).toBe(PB);
      // The address of an ordinary bin is still no Problem Bin.
      await expect(resolveProblemBin(trx, { shopId: f.shopId, receiveJobId, scannedValue: SOURCE_ADDRESS }))
        .rejects.toMatchObject({ errorCode: 'RECEIVE_PROBLEM_BIN_INVALID' });
    });
  });

  it('Count keeps accepting LOC- before a code, on the same server check', async () => {
    const f = await fixture();
    const res = await post(f, '/location/resolve', { scanned_value: `LOC-${SOURCE}` });
    expect({ status: res.status, code: res.body.location_code }).toEqual({ status: 200, code: SOURCE });
  });

  it('small letters are part of the identity: each spelling names its own location (correction B1)', async () => {
    const f = await fixture();
    await withTenant(f.shopId, async (trx) => {
      for (const [location_code, parent_location_code, type, barcode] of [['aisle-a', 'ROOT', 'lane', null], ['bin-b', 'aisle-a', 'bin', 'small label'],
        ['b-02', 'ROOT', 'bin', null], ['OTHER', 'ROOT', 'bin', `LOC-${SOURCE}`]] as const) {
        await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: f.warehouseId, location_code, parent_location_code, type,
          zone_type: type === 'bin' ? 'pick' : null, barcode, active: true });
      }
    });
    const named = async (value: string) => (await post(f, '/location/resolve', { scanned_value: value })).body.location_code ?? null;
    expect(await named('aisle-a-bin-b')).toBe('bin-b');
    expect(await named('small label')).toBe('bin-b');
    expect(await named('AISLE-A-BIN-B')).toBeNull();
    expect(await named('SMALL LABEL')).toBeNull();
    expect(await named('b-02')).toBe('b-02');
    expect(await named(SOURCE)).toBe(SOURCE);
    expect(await named(`LOC-${SOURCE}`)).toBe('OTHER');
  });

  it('only the complete address counts: a part of it, another spelling or other tenants find nothing', async () => {
    const f = await fixture(), other = await fixture();
    await withTenant(other.shopId, (trx) => trx('warehouse_locations').insert({ shop_id: other.shopId, warehouse_id: other.warehouseId,
      location_code: 'B-77', parent_location_code: 'PICK-02', type: 'bin', zone_type: 'pick', active: true }));
    for (const value of ['PICK-02-B-02', 'A-01-B-02', 'Z-09-B-02', `${SOURCE_ADDRESS}-`, 'ROOT-FLAT-1', 'A-01-PICK-02-B-77']) {
      expect({ value, status: (await post(f, '/location/resolve', { scanned_value: value })).status }).toEqual({ value, status: 404 });
    }
  });
});

describe('A4: two locations behind one value are refused everywhere', () => {
  it('a code that equals another location’s address is ambiguous, also when that location is inactive', async () => {
    const f = await fixture();
    await addCollision(f);
    await addCollision(f, PB_ADDRESS, 'problem');
    for (const path of ['/location/resolve', '/scan/resolve']) {
      const res = await post(f, path, { scanned_value: SOURCE_ADDRESS });
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 409, error: 'LOCATION_IDENTITY_AMBIGUOUS' });
    }
    const identified = await post(f, '/scan/resolve', { scanned_value: SOURCE_ADDRESS, identify: true });
    expect(identified.body.status).toBe('ambiguous');
    expect(identified.body.matches.map((m: { location_code: string }) => m.location_code).sort()).toEqual([SOURCE_ADDRESS, SOURCE].sort());
    expect((await get(f, '/problem-bin/resolve', { scan: PB_ADDRESS })).status).toBe(409);
    // The unambiguous code still works.
    expect((await post(f, '/location/resolve', { scanned_value: SOURCE })).body.location_code).toBe(SOURCE);
  });

  it('two different paths that spell the same address are ambiguous', async () => {
    const f = await fixture();
    await withTenant(f.shopId, async (trx) => {
      const at = (location_code: string, parent_location_code: string, type = 'bin') => trx('warehouse_locations').insert({ shop_id: f.shopId,
        warehouse_id: f.warehouseId, location_code, parent_location_code, type, zone_type: type === 'bin' ? 'pick' : null, active: true });
      await at('M', 'ROOT', 'lane'); await at('N-O', 'M');
      await at('M-N', 'ROOT', 'lane'); await at('O', 'M-N');
      await expect(resolveLocationIdentity(trx, f.shopId, 'M-N-O')).rejects.toMatchObject({ errorCode: 'LOCATION_IDENTITY_AMBIGUOUS', statusCode: 409 });
    });
  });
});

describe('A7: moving stock by address', () => {
  it('Free Stow moves one unit between addresses, stores codes only, and a retry moves nothing', async () => {
    const f = await fixture();
    const wrong = await get(f, '/free-stow/preview', { source_scan: 'Z-09-B-02' });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    const preview = await get(f, '/free-stow/preview', { source_scan: SOURCE_ADDRESS, destination_scan: DEST_ADDRESS, lasyncro_unit_id: f.lsus[0] });
    expect({ status: preview.status, body: preview.body }).toMatchObject({ status: 200, body: { source_location: SOURCE, destination_location: DEST } });
    const body = { operation_id: crypto.randomUUID(), source_scan: preview.body.source_location, destination_scan: preview.body.destination_location,
      lasyncro_unit_id: f.lsus[0], custody_version: preview.body.custody_version };
    const moved = await post(f, '/free-stow/placements', body);
    expect({ status: moved.status, body: moved.body }).toMatchObject({ status: 200 });
    const after = await state(f);
    expect(after.truth).toEqual([[SOURCE, 1, 0, 1], [DEST, 1, 0, 1]]);
    expect(after.units.map((u) => u.current_location_code)).toEqual([DEST, SOURCE]);
    expect(after.movements.filter((m) => m.movement_type === 'location_transfer').map((m) => [m.location_code, Number(m.quantity_delta)]))
      .toEqual([[SOURCE, -1], [DEST, 1]]);
    expect((await post(f, '/free-stow/placements', body)).status).toBe(200);
    expect(await state(f)).toEqual(after);
  });

  it('a Problem Bin settlement keeps its database safeguard: an unresolved address is refused cleanly, its code settles once', async () => {
    const f = await fixture();
    const registrationId = crypto.randomUUID();
    await projected(f, async (trx) => {
      const proof = await inspectRegistration(trx, f.shopId, f.lsus[0], PB_ADDRESS);
      expect(proof.problem_bin_location).toBe(PB);
      await registerExactUnit(trx, f.shopId, f.ownerId, { operation_id: registrationId, mode: 'exact', lasyncro_unit_id: f.lsus[0],
        problem_bin_location: proof.problem_bin_location, custody_version: proof.custody_version! });
    });
    const before = await state(f);
    const release = (problem_bin_scan: string, destination_scan: string, operation_id = crypto.randomUUID()) =>
      post(f, `/problem-bin/registrations/${registrationId}/release`, { operation_id, lasyncro_unit_id: f.lsus[0], problem_bin_scan, destination_scan });

    const rawBin = await release(PB_ADDRESS, DEST);
    expect({ status: rawBin.status, code: rawBin.body.code }).toEqual({ status: 409, code: 'PROBLEM_BIN_SCAN_MISMATCH' });
    const rawDestination = await release(PB_BARCODE, DEST_ADDRESS);
    expect({ status: rawDestination.status, code: rawDestination.body.code }).toEqual({ status: 409, code: 'PROBLEM_BIN_DESTINATION_INELIGIBLE' });
    expect(await state(f)).toEqual(before);

    const resolved = (await post(f, '/location/resolve', { scanned_value: DEST_ADDRESS })).body.location_code;
    const operationId = crypto.randomUUID();
    expect((await release(PB_BARCODE, resolved, operationId)).status).toBe(200);
    const after = await state(f);
    expect(after.truth).toEqual([[SOURCE, 1, 0, 1], [DEST, 1, 0, 1], [PB, 0, 0, 0]]);
    expect(after.settlements).toHaveLength(1);
    expect(after.settlements[0].request).toMatchObject({ problem_bin_scan: PB_BARCODE, destination_scan: DEST });
    expect((await release(PB_BARCODE, resolved, operationId)).status).toBe(200);
    expect(await state(f)).toEqual(after);
  });
});

describe('Pick', () => {
  it('confirms the expected bin by its address, refuses another address and an ambiguous one, and reserves nothing new', async () => {
    const fx = await pickFixture();
    const shopId = fx.shop.shopId;
    const { batchId, allocations } = await releasePick(fx, fx.A.userId);
    const allocation = allocations[0];
    const add = (rows: Array<[string, string, string]>) => withTenant(shopId, async (trx) => {
      const root = await trx('warehouse_locations').where({ shop_id: shopId, location_code: `WH-${shopId}-ROOT` }).first('warehouse_id');
      for (const [code, parent, type] of rows) await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: root.warehouse_id,
        location_code: code, parent_location_code: parent, type, zone_type: type === 'bin' ? 'pick' : null, active: true });
    });
    await add([['Q-01', `WH-${shopId}-ROOT`, 'lane'], ['QA', 'Q-01', 'bin'], ['QB', 'Q-01', 'bin']]);
    await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ allocation_id: allocation.allocation_id }).update({ location_code: 'QA' }));
    const reserved = () => withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId }).orderBy('allocation_id').select('*'));
    const before = await reserved();
    const verify = (scanned_value: string) => request(pickApp).post('/api/v1/wms/pick/location/verify').set('Authorization', `Bearer ${fx.A.token}`)
      .send({ pick_batch_id: batchId, lasyncro_line_item_id: allocation.lasyncro_line_item_id, reservation_allocation_id: allocation.allocation_id, scanned_value });

    const ok = await verify('Q-01-QA');
    expect({ status: ok.status, body: ok.body }).toEqual({ status: 200, body: { verified: true, location_code: 'QA' } });
    expect((await verify('LOC-QA')).status).toBe(200);
    const wrong = await verify('Q-01-QB');
    expect({ status: wrong.status, code: wrong.body.code }).toEqual({ status: 422, code: 'PICK_LOCATION_MISMATCH' });
    await add([['Q-01-QA', `WH-${shopId}-ROOT`, 'bin']]);
    const ambiguous = await verify('Q-01-QA');
    expect({ status: ambiguous.status, error: ambiguous.body.error }).toEqual({ status: 409, error: 'LOCATION_IDENTITY_AMBIGUOUS' });
    expect(await reserved()).toEqual(before);
  });
});
