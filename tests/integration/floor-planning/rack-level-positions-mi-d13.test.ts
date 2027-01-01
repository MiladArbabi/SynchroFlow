/**
 * SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — MI-D13 … MI-D19 (A1–A3).
 *
 * Optional addressable rack levels on a disposable synchroflow_test_* DB.
 * A rack level becomes a storage position only when an ordinary child bin
 * location claims it through the nullable warehouse_locations.rack_level
 * column (migration 0268). Decorative rack_levels geometry never creates,
 * renames or moves locations or inventory.
 */
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { resolveLocationIdentity } from 'api-src/services/wms/locationIdentity.service';
import { getDisplayZones } from 'api-src/services/wms/wmsAnalytics.service';
import { issueTestToken } from '../../unit/helpers/auth';
import * as migration0268 from '../../../apps/backend/migrations/20261224120000_0268_addressable_rack_levels';

jest.setTimeout(60000);

const app = createApp();
let admin: Knex;
beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('DISPOSABLE_TEST_CONTEXT_REQUIRED');
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  admin = knexLib({ client: 'pg', connection: { host: process.env.PGHOST,
    port: Number(process.env.PGPORT), user: process.env.PGMIGRATION_USER,
    password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE }, pool: { min: 0, max: 2 } });
});
afterAll(async () => { if (admin) await admin.destroy(); });

async function fixture(tier: 'growth' | 'starter' = 'growth') {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `rack-level-mi-d13-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const warehouseId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const userId = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@test.example`,
      password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id,
      phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier, allow_overage: true,
      billing_provider: 'stripe', stripe_customer_id: null });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main',
      root_location_code: 'ROOT', is_default: true });
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
      location_code: 'ROOT', type: 'warehouse', active: true });
    // RACK: a 4-level rack. FLAT: decorative-free bin. LANE: a non-rack parent.
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'RACK', type: 'bin',
        parent_location_code: 'ROOT', active: true, zone_type: 'storage', rack_levels: 4 },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'DECOR', type: 'bin',
        parent_location_code: 'ROOT', active: true, zone_type: 'storage', rack_levels: 3 },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'FLAT', type: 'bin',
        parent_location_code: 'ROOT', active: true, zone_type: 'storage', rack_levels: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'LANE', type: 'lane',
        parent_location_code: 'ROOT', active: true, zone_type: 'storage' },
    ]);
    await trx('products').insert({ shop_id: shopId, lasyncro_product_id: productId,
      title: 'Rack stock', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ shop_id: shopId, lasyncro_product_id: productId,
      lasyncro_variant_id: variantId, title: 'Rack variant', sku: `RK-${suffix}`, unit_cost: '1.00', status: 'active' });
    return Number(user.id);
  });
  return { shopId, warehouseId, variantId, userId, token: issueTestToken({ shopId, userId, tier }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const post = (f: Fixture, body: object) => request(app).post('/api/v1/floor-planning/zones')
  .set('Authorization', `Bearer ${f.token}`).send(body);
const patch = (f: Fixture, code: string, body: object) => request(app)
  .patch('/api/v1/floor-planning/zones/' + code).set('Authorization', `Bearer ${f.token}`).send(body);
const level = (f: Fixture, code: string, rack_level: number | null, parent = 'RACK') =>
  post(f, { location_code: code, type: 'bin', parent_location_code: parent, rack_level });

async function truth(f: Fixture, code: string, quantity: number) {
  await withTenant(f.shopId, async trx => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: f.shopId, lasyncro_variant_id: f.variantId,
      location_code: code, on_hand_quantity: quantity, reserved_quantity: 0,
      committed_quantity: 0, available_quantity: Math.max(0, quantity), last_evaluated_at: new Date() });
  });
}
const rows = (f: Fixture, table: string) => withTenant(f.shopId, trx =>
  trx(table).where({ shop_id: f.shopId }).select('*').orderByRaw('to_jsonb(??)::text', [table]));

describe('MI-D13/A1 — additive nullable vertical position', () => {
  it('rack_level is a nullable smallint; existing locations keep NULL (decorative racks and flat bins unchanged)', async () => {
    const column = (await admin.raw(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema='public' AND table_name='warehouse_locations' AND column_name='rack_level'`)).rows;
    expect(column).toEqual([{ data_type: 'smallint', is_nullable: 'YES', column_default: null }]);
    const f = await fixture();
    const locations = await rows(f, 'warehouse_locations');
    expect(locations.map((l: any) => [l.location_code, l.rack_level])).toEqual(
      expect.arrayContaining([['RACK', null], ['DECOR', null], ['FLAT', null], ['LANE', null], ['ROOT', null]]));
    expect(locations.find((l: any) => l.location_code === 'DECOR').rack_levels).toBe(3);
  });
});

describe('MI-D14/D15 — addressable levels reuse the location hierarchy', () => {
  it('creates an addressable level as an ordinary child bin; no stock or other location is created or moved', async () => {
    const f = await fixture();
    await truth(f, 'RACK', 7);
    const before = await rows(f, 'inventory_truth');
    const r = await level(f, 'RACK-L2', 2);
    expect(r.status).toBe(201);
    const child = (await rows(f, 'warehouse_locations')).find((l: any) => l.location_code === 'RACK-L2');
    expect(child).toMatchObject({ type: 'bin', parent_location_code: 'RACK', rack_level: 2, active: true });
    expect(await rows(f, 'inventory_truth')).toEqual(before);
    expect((await rows(f, 'warehouse_locations')).map((l: any) => l.location_code).sort())
      .toEqual(['DECOR', 'FLAT', 'LANE', 'RACK', 'RACK-L2', 'ROOT']);
  });

  it('the grid read model exposes rack_level for each location', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    const r = await request(app).get('/api/v1/floor-planning/layout').set('Authorization', `Bearer ${f.token}`);
    expect(r.status).toBe(200);
    const zones = r.body.zones as any[];
    const grid = await request(app).get('/api/v1/floor-planning/grid').set('Authorization', `Bearer ${f.token}`);
    expect(grid.body.locations.find((z: any) => z.location_code === 'RACK-L1').rack_level).toBe(1);
    expect(zones.find((z) => z.location_code === 'RACK-L1').rack_level).toBe(1);
    expect(zones.find((z) => z.location_code === 'RACK').rack_level).toBeNull();
  });

  it('the grid read model returns the saved dock opening, like the layout (MAP-05 G5)', async () => {
    const f = await fixture();
    const faces = { 'SHIP-E': 'east', 'SHIP-NONE': 'none', 'SHIP-AUTO': null } as const;
    for (const [location_code, dock_face] of Object.entries(faces)) {
      expect((await post(f, { location_code, type: 'bin', parent_location_code: 'ROOT', zone_type: 'ship', dock_face })).status).toBe(201);
    }
    // A new dock starts without an opening; Auto is set by an edit.
    expect((await patch(f, 'SHIP-AUTO', { dock_face: null })).status).toBe(200);
    const read = async (path: string, key: string) => {
      const r = await request(app).get('/api/v1/floor-planning/' + path).set('Authorization', `Bearer ${f.token}`);
      return Object.fromEntries(r.body[key].filter((z: any) => z.location_code in faces).map((z: any) => [z.location_code, z.dock_face]));
    };
    expect(await read('layout', 'zones')).toEqual(faces);
    expect(await read('grid', 'locations')).toEqual(faces);
    const display = await withTenant(f.shopId, trx => getDisplayZones(f.shopId, trx));
    expect(Object.fromEntries(display.filter((z: any) => z.location_code in faces).map((z: any) => [z.location_code, z.dock_face]))).toEqual(faces);
  });

  it('a nested child without rack_level stays a non-level position (individual levels remain optional)', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-B-01', null)).status).toBe(201);
    expect((await level(f, 'RACK-B-02', null)).status).toBe(201);
  });
});

describe('MI-D13 — validation: parent, bounds, conflicts, tenant', () => {
  it.each([
    ['above the parent level count', 'RACK', 5],
    ['zero', 'RACK', 0],
    ['negative', 'RACK', -1],
    ['on a parent without rack levels', 'FLAT', 1],
    ['on a non-rack parent', 'LANE', 1],
  ])('rejects a level %s', async (_label, parent, value) => {
    const f = await fixture();
    const r = await level(f, 'BAD-L', value, parent);
    expect([400, 409]).toContain(r.status);
    expect(String(r.body.error)).toMatch(/rack_level|LOCATION_RACK_LEVEL_INVALID/);
    expect((await rows(f, 'warehouse_locations')).some((l: any) => l.location_code === 'BAD-L')).toBe(false);
  });

  it('rejects a non-integer level', async () => {
    const f = await fixture();
    const r = await level(f, 'BAD-L', 1.5 as unknown as number);
    expect(r.status).toBe(400);
  });

  it('rejects a second location at an occupied level of the same parent', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L3', 3)).status).toBe(201);
    const r = await level(f, 'RACK-L3B', 3);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('LOCATION_RACK_LEVEL_CONFLICT');
  });

  it('rejects a non-bin level location', async () => {
    const f = await fixture();
    const r = await post(f, { location_code: 'RACK-S1', type: 'shelf', parent_location_code: 'RACK', rack_level: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('LOCATION_RACK_LEVEL_INVALID');
  });

  it('the database enforces the same rules for direct SQL writers', async () => {
    const f = await fixture();
    const insert = (code: string, parent: string, rack_level: number) => withTenant(f.shopId, trx =>
      trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: code,
        type: 'bin', parent_location_code: parent, active: true, zone_type: 'storage', rack_level }));
    await expect(insert('SQL-L9', 'RACK', 9)).rejects.toThrow(/LOCATION_RACK_LEVEL_INVALID/);
    await expect(insert('SQL-F1', 'FLAT', 1)).rejects.toThrow(/LOCATION_RACK_LEVEL_INVALID/);
    await insert('SQL-L1', 'RACK', 1);
    await expect(insert('SQL-L1B', 'RACK', 1)).rejects.toThrow(/warehouse_locations_rack_level_unique_0268|duplicate key/);
  });

  it('a level parent from another tenant is invisible', async () => {
    const a = await fixture();
    const b = await fixture();
    // b has its own RACK; a's request names a code that exists only in b.
    await withTenant(b.shopId, trx => trx('warehouse_locations').insert({ shop_id: b.shopId, warehouse_id: b.warehouseId,
      location_code: 'FOREIGN-RACK', type: 'bin', parent_location_code: 'ROOT', active: true, zone_type: 'storage', rack_levels: 4 }));
    const r = await level(a, 'A-L1', 1, 'FOREIGN-RACK');
    expect(r.status).toBe(400);
    expect((await rows(a, 'warehouse_locations')).some((l: any) => l.location_code === 'A-L1')).toBe(false);
    expect((await rows(b, 'warehouse_locations')).some((l: any) => l.location_code === 'A-L1')).toBe(false);
  });

  // PLAN-ACCESS-01 A2 (owner, 2026-12-26): Basic edits its own floor, under the same geometry rules.
  it('a Basic shop writes rack_level under the same parent rules as every plan', async () => {
    const f = await fixture('starter');
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    const orphan = await level(f, 'RACK-L99', 99);
    expect(orphan.status).toBeGreaterThanOrEqual(400);
    expect(orphan.status).toBeLessThan(500);
    expect((await rows(f, 'warehouse_locations')).some((l: any) => l.location_code === 'RACK-L99')).toBe(false);
  });
});

describe('MI-D13/D19 — geometry may not orphan addressable or stocked levels', () => {
  it('reducing rack_levels below an addressable level is rejected; parent and child unchanged', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L3', 3)).status).toBe(201);
    const before = await rows(f, 'warehouse_locations');
    for (const rack_levels of [2, null]) {
      const r = await patch(f, 'RACK', { rack_levels });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('LOCATION_RACK_LEVEL_IN_USE');
    }
    expect(await rows(f, 'warehouse_locations')).toEqual(before);
  });

  it('reducing rack_levels while staying above every addressable level is allowed', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L2', 2)).status).toBe(201);
    expect((await patch(f, 'RACK', { rack_levels: 3 })).status).toBe(200);
    expect((await patch(f, 'RACK', { rack_levels: 2 })).status).toBe(200);
  });

  it('decorative racks with no addressable levels remain freely editable', async () => {
    const f = await fixture();
    expect((await patch(f, 'DECOR', { rack_levels: 1 })).status).toBe(200);
    expect((await patch(f, 'DECOR', { rack_levels: null })).status).toBe(200);
    expect((await patch(f, 'FLAT', { rack_levels: 6 })).status).toBe(200);
  });

  it('a stocked level cannot be repositioned to another level; its stock never moves', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    await truth(f, 'RACK-L1', 5);
    const before = await rows(f, 'inventory_truth');
    const r = await withTenant(f.shopId, trx => trx('warehouse_locations')
      .where({ shop_id: f.shopId, location_code: 'RACK-L1' }).update({ rack_level: 2 })).catch((e: Error) => e);
    expect(r).toBeInstanceOf(Error);
    expect(String((r as Error).message)).toMatch(/LOCATION_RACK_LEVEL_STOCKED/);
    expect(await rows(f, 'inventory_truth')).toEqual(before);
  });

  it('re-parenting a level child under a parent that cannot hold it is rejected', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L4', 4)).status).toBe(201);
    const r = await patch(f, 'RACK-L4', { parent_location_code: 'DECOR' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('LOCATION_RACK_LEVEL_INVALID');
  });
});

describe('MI-D17 — operational workflows use exact level identities', () => {
  it('scanning a level resolves that exact level, never its parent rack', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L2', 2)).status).toBe(201);
    await withTenant(f.shopId, async trx => {
      expect((await resolveLocationIdentity(trx, f.shopId, 'RACK-L2')).location_code).toBe('RACK-L2');
      expect((await resolveLocationIdentity(trx, f.shopId, 'RACK')).location_code).toBe('RACK');
    });
    const r = await request(app).post('/api/v1/wms/location/resolve')
      .set('Authorization', `Bearer ${f.token}`).send({ scanned_value: 'RACK-L2' });
    expect(r.status).toBe(200);
    expect(r.body.location_code).toBe('RACK-L2');
  });

  it('exact-location inventory inspection keeps parent and level records separate (no double counting)', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    await truth(f, 'RACK', 3);
    await truth(f, 'RACK-L1', 5);
    const r = await request(app).get('/api/v1/floor-planning/grid/occupancy').set('Authorization', `Bearer ${f.token}`);
    expect(r.status).toBe(200);
    expect(r.body.inventoryInspection.RACK.on_hand_quantity).toBe(3);
    expect(r.body.inventoryInspection['RACK-L1'].on_hand_quantity).toBe(5);
  });
});

describe('A1 — migration 0268 is additive and refuses destructive rollback', () => {
  it('installs exactly the column, check, partial unique index and guard trigger', async () => {
    const objects = (await admin.raw(`SELECT
      (SELECT count(*) FROM pg_constraint WHERE conname = 'warehouse_locations_rack_level_positive_0268')::int AS checks,
      (SELECT pg_get_indexdef('public.warehouse_locations_rack_level_unique_0268'::regclass)) AS idx,
      (SELECT count(*) FROM pg_trigger WHERE tgname = 'warehouse_locations_rack_level_0268' AND NOT tgisinternal)::int AS trig`)).rows[0];
    expect(objects.checks).toBe(1);
    expect(objects.idx).toMatch(/UNIQUE INDEX .* \(shop_id, parent_location_code, rack_level\) WHERE \(rack_level IS NOT NULL\)/);
    expect(objects.trig).toBe(1);
  });

  it('down refuses while any addressable level exists (no silent data loss)', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    await expect(admin.transaction(async trx => { await migration0268.down(trx); }))
      .rejects.toThrow(/0268 down refused/);
    const column = (await admin.raw(`SELECT 1 FROM information_schema.columns
      WHERE table_name='warehouse_locations' AND column_name='rack_level'`)).rows;
    expect(column).toHaveLength(1);
  });
});

// ── Package 4 closure ─────────────────────────────────────────────────────────
const SENTINEL = new Error('__rollback__');
const rolledBack = (body: (trx: Knex.Transaction) => Promise<void>) =>
  admin.transaction(async (trx) => { await body(trx); throw SENTINEL; }).catch((e) => { if (e !== SENTINEL) throw e; });

describe('Closure — repositioning protection reuses the lifecycle authority', () => {
  it('a level with reserved stock cannot change level through the API; truth unchanged', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    await withTenant(f.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').insert({ shop_id: f.shopId, lasyncro_variant_id: f.variantId, location_code: 'RACK-L1',
        on_hand_quantity: 2, reserved_quantity: 2, committed_quantity: 0, available_quantity: 0, last_evaluated_at: new Date() });
    });
    const before = await rows(f, 'inventory_truth');
    const r = await patch(f, 'RACK-L1', { rack_level: 2 });
    expect(r.status).toBe(409);
    expect(await rows(f, 'inventory_truth')).toEqual(before);
    expect((await rows(f, 'warehouse_locations')).find((l: any) => l.location_code === 'RACK-L1').rack_level).toBe(1);
  });

  it('a level with open count work (no stock) cannot change level; the move is refused, not partially applied', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    await withTenant(f.shopId, trx => trx('inventory_recount_tasks').insert({ shop_id: f.shopId, warehouse_id: f.warehouseId,
      label: `CNT-LVL-${crypto.randomBytes(3).toString('hex')}`, scope: 'location', scope_location_code: 'RACK-L1',
      purpose: 'cycle_count', status: 'draft', blind: true, created_by: f.userId }));
    const r = await patch(f, 'RACK-L1', { rack_level: 3 });
    expect(r.status).toBe(409);
    expect(String(r.body.error)).toMatch(/LOCATION_LIFECYCLE_BLOCKED/);
    expect((await rows(f, 'warehouse_locations')).find((l: any) => l.location_code === 'RACK-L1').rack_level).toBe(1);
  });

  it('an empty level with no open work can still be repositioned (optional, not frozen)', async () => {
    const f = await fixture();
    expect((await level(f, 'RACK-L1', 1)).status).toBe(201);
    expect((await patch(f, 'RACK-L1', { rack_level: 4 })).status).toBe(200);
  });
});

describe('Closure — concurrent configuration cannot invalidate addressable positions', () => {
  it('parallel rack shrink and level creation never leave a level above the rack', async () => {
    for (let i = 0; i < 4; i += 1) {
      const f = await fixture();
      const [shrink, create] = await Promise.all([patch(f, 'RACK', { rack_levels: 1 }), level(f, 'RACK-L3', 3)]);
      const locations = await rows(f, 'warehouse_locations');
      const rack = locations.find((l: any) => l.location_code === 'RACK');
      const child = locations.find((l: any) => l.location_code === 'RACK-L3');
      // Exactly one wins; whichever is serialised second is refused by the authority.
      expect([[200, 409], [409, 201]]).toContainEqual([shrink.status, create.status]);
      if (child) expect(Number(rack.rack_levels)).toBeGreaterThanOrEqual(child.rack_level);
      else expect(Number(rack.rack_levels)).toBe(1);
    }
  });
});

describe('Closure — migration ordering and empty-state rollback', () => {
  it('0268 is applied after 0267', async () => {
    const names = (await admin.raw(`SELECT name FROM knex_migrations ORDER BY id`)).rows.map((r: any) => r.name as string);
    const at = (fragment: string) => names.findIndex((n) => n.includes(fragment));
    expect(at('0268_addressable_rack_levels')).toBeGreaterThan(at('0267_shopify_privacy_completion'));
    expect(at('0268_addressable_rack_levels')).toBeGreaterThanOrEqual(0);
  });

  it('with no levels in use, down removes exactly what up added and up restores it (rolled back)', async () => {
    const objects = (trx: Knex.Transaction) => trx.raw(`SELECT
      (SELECT count(*) FROM information_schema.columns WHERE table_name='warehouse_locations' AND column_name='rack_level')::int AS col,
      (SELECT count(*) FROM pg_constraint WHERE conname='warehouse_locations_rack_level_positive_0268')::int AS chk,
      (to_regclass('public.warehouse_locations_rack_level_unique_0268') IS NOT NULL) AS idx,
      (to_regprocedure('public.guard_rack_level_0268()') IS NOT NULL) AS fn,
      (SELECT count(*) FROM pg_trigger WHERE tgname='warehouse_locations_rack_level_0268')::int AS trg`).then((r) => r.rows[0]);
    await rolledBack(async (trx) => {
      // Empty state inside this rolled-back transaction only: other suites' levels are cleared
      // with row triggers bypassed, then restored by the rollback.
      await trx.raw(`SET LOCAL session_replication_role = replica`);
      await trx.raw(`UPDATE public.warehouse_locations SET rack_level = NULL WHERE rack_level IS NOT NULL`);
      await trx.raw(`SET LOCAL session_replication_role = origin`);
      expect(await objects(trx)).toEqual({ col: 1, chk: 1, idx: true, fn: true, trg: 1 });
      await migration0268.down(trx);
      expect(await objects(trx)).toEqual({ col: 0, chk: 0, idx: false, fn: false, trg: 0 });
      await migration0268.up(trx);
      expect(await objects(trx)).toEqual({ col: 1, chk: 1, idx: true, fn: true, trg: 1 });
    });
  });
});
