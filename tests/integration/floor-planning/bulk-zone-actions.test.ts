/**
 * FLOOR-PLANNING-CANVAS-01 — C2b
 *
 * Atomic persistence contract for multi-selection movement.
 *
 * PATCH /api/v1/floor-planning/zones/positions
 *
 * The operation must be tenant-scoped and all-or-nothing:
 * either every requested location receives its new coordinates, or none do.
 */

import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, {
  systemQuery,
  withTenant,
  runWithTenantContext,
} from '@lasyncro/backend-core/db.js';
import { seedFreshInstall } from 'api-src/scripts/seed_fresh_install';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();

beforeAll(() => {
  process.env.SHOPIFY_API_SECRET =
    process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY =
    process.env.SHOPIFY_API_KEY || 'test_shopify_key';
  process.env.API_URL = process.env.API_URL || 'https://api.test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});

async function pumpEvents(shopId: number, afterId = 0): Promise<number> {
  const rows = await withTenant(shopId, (trx) =>
    trx('domain_events')
      .where({ shop_id: shopId })
      .andWhere('id', '>', afterId)
      .orderBy('id', 'asc')
      .select('id'),
  );

  for (const row of rows) {
    await runWithTenantContext(shopId, () => processDomainEvent(row.id));
  }

  return rows.length > 0 ? Number(rows[rows.length - 1].id) : afterId;
}

async function hmacInstall(
  shopDomain: string,
): Promise<{ shopId: number; userId: number }> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { shop: shopDomain, timestamp };
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key as keyof typeof params]}`)
    .join('&');

  const hmac = crypto
    .createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
    .update(message)
    .digest('hex');

  const install = await request(app)
    .get('/api/v1/integrations/shopify/install')
    .query({ ...params, hmac })
    .redirects(0);

  expect(install.status).toBe(302);

  const lookup = await systemQuery(
    db.raw(
      'SELECT public.resolve_auth_user_by_email(?) AS value',
      [`shopify-install+${shopDomain}@lasyncro.internal`],
    ),
  );

  const ghost = lookup.rows?.[0]?.value;
  expect(ghost).toBeTruthy();

  return {
    shopId: ghost.shop_id as number,
    userId: ghost.id as number,
  };
}

async function provisionFt2Shop(label: string) {
  const shopDomain =
    `fp-bulk-${label}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.myshopify.com`;

  const { shopId, userId } = await hmacInstall(shopDomain);

  await seedFreshInstall(shopId);

  await withTenant(shopId, (trx) =>
    trx('integrations').insert({
      shop_id: shopId,
      platform: 'shopify',
      platform_shop_name: shopDomain,
      sync_status: 'COMPLETED',
      updated_at: new Date(),
    }),
  );

  let cursor = 0;
  cursor = await pumpEvents(shopId, cursor);
  cursor = await pumpEvents(shopId, cursor);
  cursor = await pumpEvents(shopId, cursor);

  const token = issueTestToken({ userId, shopId });

  const confirm = await request(app)
    .post('/api/v1/lifecycle/ft2/confirm')
    .set('Authorization', `Bearer ${token}`)
    .send({});

  expect(confirm.status).toBe(200);

  await pumpEvents(shopId);

  return {
    shopId,
    userId,
    token,
    rootLocationCode: `WH-${shopId}-ROOT`,
  };
}

const authed = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

async function seedZone(
  shopId: number,
  {
    locationCode,
    type = 'bin',
    zoneType = 'pick',
    parentLocationCode,
    x = 1,
    y = 1,
    width = 1,
    depth = 1,
    orientation = 0,
    rackLevels = 1,
    dockFace = null,
    barcode = null,
  }: {
    locationCode: string;
    type?: 'lane' | 'shelf' | 'bin';
    zoneType?: string;
    parentLocationCode?: string;
    x?: number;
    y?: number;
    width?: number;
    depth?: number;
    orientation?: number;
    rackLevels?: number | null;
    dockFace?: 'north' | 'south' | 'east' | 'west' | 'none' | null;
    barcode?: string | null;
  },
) {
  await withTenant(shopId, async (trx) => {
    const root = await trx('warehouse_locations')
      .where({ shop_id: shopId, type: 'warehouse' })
      .first('location_code', 'warehouse_id');

    expect(root?.location_code).toBeTruthy();
    expect(root?.warehouse_id).toBeTruthy();

    await trx('warehouse_locations').insert({
      shop_id: shopId,
      warehouse_id: root.warehouse_id,
      location_code: locationCode,
      type,
      zone_type: zoneType,
      parent_location_code: parentLocationCode ?? root.location_code,
      barcode,
      active: true,
      position_x: x,
      position_y: y,
      width,
      depth,
      orientation,
      rack_levels: rackLevels,
      dock_face: dockFace,
      created_at: new Date(),
      updated_at: new Date(),
    });
  });
}

async function readZone(shopId: number, locationCode: string) {
  return withTenant(shopId, (trx) =>
    trx('warehouse_locations')
      .where({
        shop_id: shopId,
        location_code: locationCode,
      })
      .first(),
  );
}

async function readZones(shopId: number, locationCodes: string[]) {
  return withTenant(shopId, (trx) =>
    trx('warehouse_locations')
      .where({ shop_id: shopId })
      .whereIn('location_code', locationCodes)
      .orderBy('location_code', 'asc'),
  );
}

async function seedStock(
  shopId: number,
  locationCode: string,
  quantity: number,
) {
  await withTenant(shopId, async (trx) => {
    const variant = await trx('variants')
      .where({ shop_id: shopId })
      .first('lasyncro_variant_id');

    expect(variant?.lasyncro_variant_id).toBeTruthy();

    const now = new Date();

    await trx('inventory_truth').insert({
      shop_id: shopId,
      lasyncro_variant_id: variant.lasyncro_variant_id,
      location_code: locationCode,
      on_hand_quantity: quantity,
      available_quantity: quantity,
      reserved_quantity: 0,
      last_evaluated_at: now,
      updated_at: now,
    });
  });
}

describe('FLOOR-PLANNING-CANVAS-01 C3B — atomic bulk zone actions', () => {
  it('validates create geometry before inserting', async () => {
    const shop = await provisionFt2Shop('geometry-create');
    for (const geometry of [
      { position_x: 1 }, { position_x: '1', position_y: 1 },
      { width: 1000 }, { depth: 1.0001 }, { orientation: 45 }, { rack_levels: 1.5 },
    ]) {
      const response = await request(app).post('/api/v1/floor-planning/zones')
        .set(authed(shop.token)).send({ location_code: 'INVALID', type: 'bin', ...geometry });
      expect(response.status).toBe(400);
      expect(await readZone(shop.shopId, 'INVALID')).toBeUndefined();
    }
  });

  it('validates partial PATCH while preserving omitted legacy geometry', async () => {
    const shop = await provisionFt2Shop('geometry-patch');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', orientation: 45 });
    const path = '/api/v1/floor-planning/zones/PICK-01';
    const partial = await request(app).patch(path).set(authed(shop.token)).send({ position_x: 2.001 });
    expect(partial.status).toBe(200);
    let row = await readZone(shop.shopId, 'PICK-01');
    expect(Number(row.position_x)).toBe(2.001);
    expect(Number(row.position_y)).toBe(1);
    expect(Number(row.orientation)).toBe(45);
    const invalid = await request(app).patch(path).set(authed(shop.token)).send({ position_x: null });
    expect(invalid.status).toBe(400);
    await withTenant(shop.shopId, trx => trx('warehouse_locations')
      .where({ shop_id: shop.shopId, location_code: 'PICK-01' })
      .update({ position_x: -1, position_y: null, width: null, depth: null }));
    const unrelated = await request(app).patch(path).set(authed(shop.token)).send({ active: false });
    expect(unrelated.status).toBe(200);
    row = await readZone(shop.shopId, 'PICK-01');
    expect(Number(row.position_x)).toBe(-1);
    expect(row.position_y).toBeNull();
    expect(row.width).toBeNull();
    expect(row.depth).toBeNull();
    expect(Number(row.orientation)).toBe(45);
    const unplace = await request(app).patch(path).set(authed(shop.token))
      .send({ position_x: null, position_y: null, rack_levels: null });
    expect(unplace.status).toBe(200);
    row = await readZone(shop.shopId, 'PICK-01');
    expect(row.position_x).toBeNull();
    expect(row.position_y).toBeNull();
    expect(row.rack_levels).toBeNull();
  });

  it('rejects an entire bulk move with invalid range or precision', async () => {
    const shop = await provisionFt2Shop('geometry-bulk');
    await seedZone(shop.shopId, { locationCode: 'PICK-01' });
    await seedZone(shop.shopId, { locationCode: 'PICK-02' });
    for (const x of [100000, 1.0001]) {
      const response = await request(app).patch('/api/v1/floor-planning/zones/positions')
        .set(authed(shop.token)).send({ positions: [
          { location_code: 'PICK-01', position_x: 2, position_y: 2 },
          { location_code: 'PICK-02', position_x: x, position_y: 2 },
        ] });
      expect(response.status).toBe(400);
      expect(Number((await readZone(shop.shopId, 'PICK-01')).position_x)).toBe(1);
      expect(Number((await readZone(shop.shopId, 'PICK-02')).position_x)).toBe(1);
    }
  });

  it('preserves null dimensions and legacy orientation when duplicating', async () => {
    const shop = await provisionFt2Shop('geometry-null');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', orientation: 45 });
    await withTenant(shop.shopId, trx => trx('warehouse_locations')
      .where({ shop_id: shop.shopId, location_code: 'PICK-01' }).update({ width: null, depth: null }));
    const response = await request(app).post('/api/v1/floor-planning/zones/duplicate')
      .set('Authorization', `Bearer ${shop.token}`)
      .send({ location_codes: ['PICK-01'], offset: { x: 2.001, y: 0.001 } });
    expect(response.status).toBe(201);
    const copy = await readZone(shop.shopId, response.body.created[0].location_code);
    expect(copy.width).toBeNull();
    expect(copy.depth).toBeNull();
    expect(Number(copy.orientation)).toBe(45);
  });

  it('rolls back earlier duplicates when a later translated coordinate is invalid', async () => {
    const shop = await provisionFt2Shop('geometry-rollback');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', x: 1 });
    await seedZone(shop.shopId, { locationCode: 'PICK-02', x: 99999.999 });
    const response = await request(app).post('/api/v1/floor-planning/zones/duplicate')
      .set('Authorization', `Bearer ${shop.token}`)
      .send({ location_codes: ['PICK-01', 'PICK-02'], offset: { x: 1, y: 0 } });
    expect(response.status).toBe(400);
    expect(await readZone(shop.shopId, 'PICK-03')).toBeUndefined();
    expect(await readZone(shop.shopId, 'PICK-04')).toBeUndefined();
  });

  describe('POST /api/v1/floor-planning/zones/duplicate', () => {
    it('duplicates the complete selected group atomically with deterministic role codes and one common offset', async () => {
      const shop = await provisionFt2Shop('duplicate-success');

      await seedZone(shop.shopId, {
        locationCode: 'CUSTOM-PICK-A',
        zoneType: 'pick',
        x: 2,
        y: 3,
        width: 1.5,
        depth: 0.75,
        orientation: 90,
        rackLevels: 4,
        barcode: 'DO-NOT-COPY',
      });

      await seedZone(shop.shopId, {
        locationCode: 'CUSTOM-PACK-A',
        zoneType: 'pack',
        x: 6,
        y: 3,
        width: 2,
        depth: 1.5,
        orientation: 0,
        rackLevels: 2,
      });

      // Codes continue above the highest existing number: PICK-01 exists, so PICK-02 is next.
      await seedZone(shop.shopId, {
        locationCode: 'PICK-01',
        zoneType: 'pick',
        x: 12,
        y: 10,
      });

      const res = await request(app)
        .post('/api/v1/floor-planning/zones/duplicate')
        .set(authed(shop.token))
        .send({
          location_codes: ['CUSTOM-PICK-A', 'CUSTOM-PACK-A'],
          offset: { x: 2, y: 1 },
        });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        success: true,
        created: [
          {
            source_location_code: 'CUSTOM-PICK-A',
            location_code: 'PICK-02',
          },
          {
            source_location_code: 'CUSTOM-PACK-A',
            location_code: 'PACK-01',
          },
        ],
      });

      const pick = await readZone(shop.shopId, 'PICK-02');
      const pack = await readZone(shop.shopId, 'PACK-01');

      expect(pick).toEqual(expect.objectContaining({
        type: 'bin',
        zone_type: 'pick',
        position_x: expect.anything(),
        position_y: expect.anything(),
        width: expect.anything(),
        depth: expect.anything(),
        orientation: 90,
        rack_levels: 4,
        barcode: null,
      }));

      expect(Number(pick.position_x)).toBe(4);
      expect(Number(pick.position_y)).toBe(4);
      expect(Number(pick.width)).toBe(1.5);
      expect(Number(pick.depth)).toBe(0.75);

      expect(Number(pack.position_x)).toBe(8);
      expect(Number(pack.position_y)).toBe(4);

      // Relative spacing is unchanged: both receive the same translation.
      expect(
        Number(pack.position_x) - Number(pick.position_x),
      ).toBe(4);
    });

    it.each([
      ['empty selection', { location_codes: [], offset: { x: 1, y: 0 } }],
      ['duplicate source code', {
        location_codes: ['A', 'A'],
        offset: { x: 1, y: 0 },
      }],
      ['missing offset', { location_codes: ['A'] }],
      ['invalid offset', {
        location_codes: ['A'],
        offset: { x: Number.NaN, y: 0 },
      }],
    ])('rejects invalid duplicate request: %s', async (_label, payload) => {
      const shop = await provisionFt2Shop(
        `duplicate-invalid-${crypto.randomUUID().slice(0, 6)}`,
      );

      const res = await request(app)
        .post('/api/v1/floor-planning/zones/duplicate')
        .set(authed(shop.token))
        .send(payload);

      expect(res.status).toBe(400);
    });

    it('rejects warehouse/root duplication', async () => {
      const shop = await provisionFt2Shop('duplicate-root');

      const res = await request(app)
        .post('/api/v1/floor-planning/zones/duplicate')
        .set(authed(shop.token))
        .send({
          location_codes: [shop.rootLocationCode],
          offset: { x: 1, y: 0 },
        });

      expect(res.status).toBe(400);
    });

    it('rolls back the entire duplicate when one source is missing', async () => {
      const shop = await provisionFt2Shop('duplicate-missing');

      await seedZone(shop.shopId, {
        locationCode: 'SOURCE-01',
        zoneType: 'pick',
      });

      const res = await request(app)
        .post('/api/v1/floor-planning/zones/duplicate')
        .set(authed(shop.token))
        .send({
          location_codes: ['SOURCE-01', 'DOES-NOT-EXIST'],
          offset: { x: 2, y: 0 },
        });

      expect(res.status).toBe(404);

      expect(await readZone(shop.shopId, 'PICK-01')).toBeUndefined();
    });

    it('treats a foreign-tenant source as missing and creates zero local duplicates', async () => {
      const owner = await provisionFt2Shop('duplicate-owner');
      const foreign = await provisionFt2Shop('duplicate-foreign');

      await seedZone(owner.shopId, {
        locationCode: 'OWNER-SOURCE',
        zoneType: 'pick',
      });

      await seedZone(foreign.shopId, {
        locationCode: 'FOREIGN-SOURCE',
        zoneType: 'pack',
      });

      const res = await request(app)
        .post('/api/v1/floor-planning/zones/duplicate')
        .set(authed(owner.token))
        .send({
          location_codes: ['OWNER-SOURCE', 'FOREIGN-SOURCE'],
          offset: { x: 2, y: 0 },
        });

      expect(res.status).toBe(404);
      expect(await readZone(owner.shopId, 'PICK-01')).toBeUndefined();
      expect(await readZone(owner.shopId, 'PACK-01')).toBeUndefined();
    });
  });

  describe('DELETE /api/v1/floor-planning/zones', () => {
    it('deletes the complete requested group in one operation', async () => {
      const shop = await provisionFt2Shop('delete-success');

      await seedZone(shop.shopId, {
        locationCode: 'DELETE-01',
        zoneType: 'pick',
      });
      await seedZone(shop.shopId, {
        locationCode: 'DELETE-02',
        zoneType: 'pack',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: ['DELETE-01', 'DELETE-02'],
        });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        deleted: 2,
      });

      expect(
        await readZones(shop.shopId, ['DELETE-01', 'DELETE-02']),
      ).toHaveLength(0);
    });

    it('allows a selected parent and all selected children to be deleted together', async () => {
      const shop = await provisionFt2Shop('delete-tree');

      await seedZone(shop.shopId, {
        locationCode: 'PARENT-01',
        type: 'lane',
        zoneType: 'pick',
      });

      await seedZone(shop.shopId, {
        locationCode: 'CHILD-01',
        type: 'bin',
        zoneType: 'pick',
        parentLocationCode: 'PARENT-01',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: ['PARENT-01', 'CHILD-01'],
        });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        deleted: 2,
      });

      expect(
        await readZones(shop.shopId, ['PARENT-01', 'CHILD-01']),
      ).toHaveLength(0);
    });

    it('rejects the whole delete when a selected parent has an unselected child', async () => {
      const shop = await provisionFt2Shop('delete-dependent-child');

      await seedZone(shop.shopId, {
        locationCode: 'PARENT-01',
        type: 'lane',
      });

      await seedZone(shop.shopId, {
        locationCode: 'CHILD-01',
        parentLocationCode: 'PARENT-01',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: ['PARENT-01'],
        });

      expect(res.status).toBe(409);
      expect(await readZone(shop.shopId, 'PARENT-01')).toBeTruthy();
      expect(await readZone(shop.shopId, 'CHILD-01')).toBeTruthy();
    });

    it('rejects the whole delete when any selected location contains stock', async () => {
      const shop = await provisionFt2Shop('delete-stock');

      await seedZone(shop.shopId, {
        locationCode: 'SAFE-01',
        zoneType: 'pick',
      });
      await seedZone(shop.shopId, {
        locationCode: 'STOCKED-01',
        zoneType: 'pick',
      });

      await seedStock(shop.shopId, 'STOCKED-01', 2);

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: ['SAFE-01', 'STOCKED-01'],
        });

      expect(res.status).toBe(409);
      expect(await readZone(shop.shopId, 'SAFE-01')).toBeTruthy();
      expect(await readZone(shop.shopId, 'STOCKED-01')).toBeTruthy();
    });

    it('rejects warehouse/root deletion without changing other selected locations', async () => {
      const shop = await provisionFt2Shop('delete-root');

      await seedZone(shop.shopId, {
        locationCode: 'SAFE-01',
        zoneType: 'pick',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: [shop.rootLocationCode, 'SAFE-01'],
        });

      expect(res.status).toBe(409);
      expect(await readZone(shop.shopId, 'SAFE-01')).toBeTruthy();
      expect(await readZone(shop.shopId, shop.rootLocationCode)).toBeTruthy();
    });

    it('rolls back the entire delete when one requested location is missing', async () => {
      const shop = await provisionFt2Shop('delete-missing');

      await seedZone(shop.shopId, {
        locationCode: 'SAFE-01',
        zoneType: 'pick',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(shop.token))
        .send({
          location_codes: ['SAFE-01', 'DOES-NOT-EXIST'],
        });

      expect(res.status).toBe(404);
      expect(await readZone(shop.shopId, 'SAFE-01')).toBeTruthy();
    });

    it('treats a foreign-tenant location as missing and deletes zero local rows', async () => {
      const owner = await provisionFt2Shop('delete-owner');
      const foreign = await provisionFt2Shop('delete-foreign');

      await seedZone(owner.shopId, {
        locationCode: 'OWNER-01',
        zoneType: 'pick',
      });

      await seedZone(foreign.shopId, {
        locationCode: 'FOREIGN-01',
        zoneType: 'pick',
      });

      const res = await request(app)
        .delete('/api/v1/floor-planning/zones')
        .set(authed(owner.token))
        .send({
          location_codes: ['OWNER-01', 'FOREIGN-01'],
        });

      expect(res.status).toBe(404);
      expect(await readZone(owner.shopId, 'OWNER-01')).toBeTruthy();
      expect(await readZone(foreign.shopId, 'FOREIGN-01')).toBeTruthy();
    });
  });
});

/**
 * MAP-02 Package 2 (M02) — Multiply. The duplicate route takes `offsets`, one
 * per copy of the whole selection, and creates all copies in one transaction.
 * `created` lists them in request order: offset by offset, then source by source.
 */
describe('MAP-02 M02 — Multiply creates many copies in one request', () => {
  type Offset = { x: number; y: number };
  type Shop = Awaited<ReturnType<typeof provisionFt2Shop>>;
  const multiply = (shop: Shop, locationCodes: string[], offsets: unknown) => request(app)
    .post('/api/v1/floor-planning/zones/duplicate').set(authed(shop.token)).send({ location_codes: locationCodes, offsets });
  const column = (count: number, step = 2, x = 0): Offset[] => Array.from({ length: count }, (_, index) => ({ x, y: (index + 1) * step }));
  const createdCodes = (res: request.Response): string[] => (res.body.created ?? []).map((entry: { location_code: string }) => entry.location_code);
  const allCodes = async (shop: Shop): Promise<string[]> => (await withTenant(shop.shopId, trx => trx('warehouse_locations')
    .where({ shop_id: shop.shopId }).orderBy('location_code').select('location_code'))).map((row: { location_code: string }) => row.location_code);
  const update = (shop: Shop, code: string, values: Record<string, unknown>) => withTenant(shop.shopId, trx =>
    trx('warehouse_locations').where({ shop_id: shop.shopId, location_code: code }).update(values));

  it('02.1 creates 3 x 4 copies at exactly the requested positions and sizes, to 0.001 m', async () => {
    const shop = await provisionFt2Shop('multiply-grid');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', x: 1.005, y: 2.001, width: 1.2, depth: 0.55 });
    const offsets = [0, 1, 2].flatMap(row => [1, 2, 3, 4].map(col => ({ x: Number((col * 1.333).toFixed(3)), y: Number((row * 2.055).toFixed(3)) })));
    const res = await multiply(shop, ['PICK-01'], offsets);
    expect(res.status).toBe(201);
    expect(res.body.created).toHaveLength(12);
    expect(res.body.created.every((entry: { source_location_code: string }) => entry.source_location_code === 'PICK-01')).toBe(true);
    for (const [index, code] of createdCodes(res).entries()) {
      const row = await readZone(shop.shopId, code);
      expect([code, Number(row.position_x), Number(row.position_y), Number(row.width), Number(row.depth)]).toEqual([
        code, Math.round((1.005 + offsets[index].x) * 1000) / 1000, Math.round((2.001 + offsets[index].y) * 1000) / 1000, 1.2, 0.55]);
    }
  });

  it('02.4 numbers copies in request order, above the highest existing number, without filling gaps', async () => {
    const shop = await provisionFt2Shop('multiply-codes');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', x: 1 });
    await seedZone(shop.shopId, { locationCode: 'PICK-07', x: 20 });
    await seedZone(shop.shopId, { locationCode: 'PACK-03', zoneType: 'pack', x: 5 });
    await update(shop, 'PICK-07', { active: false }); // a retired location keeps its number
    const res = await multiply(shop, ['PICK-01', 'PACK-03'], column(3));
    expect(res.status).toBe(201);
    expect(createdCodes(res)).toEqual(['PICK-08', 'PACK-04', 'PICK-09', 'PACK-05', 'PICK-10', 'PACK-06']);
  });

  it('02.4 one copy also continues above the highest number', async () => {
    const shop = await provisionFt2Shop('multiply-code-one');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', x: 1 });
    await seedZone(shop.shopId, { locationCode: 'PICK-07', x: 20 });
    const res = await request(app).post('/api/v1/floor-planning/zones/duplicate').set(authed(shop.token))
      .send({ location_codes: ['PICK-01'], offset: { x: 0, y: 2 } });
    expect(res.status).toBe(201);
    expect(createdCodes(res)).toEqual(['PICK-08']);
  });

  it('02.3 every copy of a rack keeps its size, levels, role, parent, direction and active state', async () => {
    const shop = await provisionFt2Shop('multiply-inherit');
    await seedZone(shop.shopId, { locationCode: 'AREA-01', type: 'shelf', x: 0, y: 0, width: 30, depth: 30, rackLevels: null });
    await seedZone(shop.shopId, { locationCode: 'PICK-01', parentLocationCode: 'AREA-01', x: 2, y: 2, width: 2.4, depth: 0.9,
      orientation: 90, rackLevels: 5, barcode: 'PHYSICAL-LABEL-1' });
    await update(shop, 'PICK-01', { active: false });
    const res = await multiply(shop, ['PICK-01'], column(3));
    expect(res.status).toBe(201);
    expect(createdCodes(res)).toHaveLength(3);
    for (const code of createdCodes(res)) {
      const copy = await readZone(shop.shopId, code);
      expect({ ...copy, width: Number(copy.width), depth: Number(copy.depth), orientation: Number(copy.orientation) }).toMatchObject({
        type: 'bin', zone_type: 'pick', parent_location_code: 'AREA-01', width: 2.4, depth: 0.9,
        orientation: 90, rack_levels: 5, active: false, barcode: null });
    }
    expect((await readZone(shop.shopId, 'PICK-01')).barcode).toBe('PHYSICAL-LABEL-1');
  });

  it('02.3 every copy of a dock keeps its dock direction', async () => {
    const shop = await provisionFt2Shop('multiply-dock');
    await seedZone(shop.shopId, { locationCode: 'RECEIVE-01', zoneType: 'receive', rackLevels: null, dockFace: 'east' });
    const res = await multiply(shop, ['RECEIVE-01'], column(2));
    expect(res.status).toBe(201);
    expect((await readZones(shop.shopId, createdCodes(res))).map(row => row.dock_face)).toEqual(['east', 'east']);
  });

  it.each(['pack', 'receive', 'ship', 'problem', 'returns'])('11.9 a copy of a %s station never copies levels', async zoneType => {
    const shop = await provisionFt2Shop(`multiply-station-${zoneType}`);
    await seedZone(shop.shopId, { locationCode: 'STATION-A', zoneType, rackLevels: 3 });
    const res = await request(app).post('/api/v1/floor-planning/zones/duplicate').set(authed(shop.token))
      .send({ location_codes: ['STATION-A'], offset: { x: 0, y: 2 } });
    expect(res.status).toBe(201);
    expect((await readZone(shop.shopId, createdCodes(res)[0])).rack_levels).toBeNull();
    expect((await readZone(shop.shopId, 'STATION-A')).rack_levels).toBe(3);
  });

  it('02.7 the only copy of one location can be named, and inherits like every other copy', async () => {
    const shop = await provisionFt2Shop('multiply-named');
    await seedZone(shop.shopId, { locationCode: 'AISLE-01', type: 'lane', x: 0, y: 0, width: 30, depth: 30, rackLevels: null });
    await seedZone(shop.shopId, { locationCode: 'PICK-01', parentLocationCode: 'AISLE-01', orientation: 90, rackLevels: 4 });
    await update(shop, 'PICK-01', { active: false });
    const send = (body: Record<string, unknown>) => request(app).post('/api/v1/floor-planning/zones/duplicate').set(authed(shop.token))
      .send({ location_codes: ['PICK-01'], offset: { x: 0, y: 2 }, ...body });
    const before = await allCodes(shop);
    expect((await send({ location_code: 'pick-01' })).status).toBe(409);
    for (const bad of [{ location_code: ' ' }, { location_code: 7 }, { location_code: 'X', location_codes: ['PICK-01', 'AISLE-01'] },
      { location_code: 'X', offset: undefined, offsets: column(2) }, { offsets: column(1) }]) {
      expect((await send(bad)).status).toBe(400);
    }
    expect(await allCodes(shop)).toEqual(before);
    const res = await send({ location_code: ' my-rack ' });
    expect(res.status).toBe(201);
    expect(createdCodes(res)).toEqual(['MY-RACK']);
    expect(await readZone(shop.shopId, 'MY-RACK')).toMatchObject({ parent_location_code: 'AISLE-01', rack_levels: 4, active: false, barcode: null });
  });

  describe('02.3 a copied parent and its copied children stay together', () => {
    const aisle = (shop: Shop, code: string, x: number, parent?: string) => seedZone(shop.shopId, {
      locationCode: code, type: 'lane', parentLocationCode: parent, x, y: 0, width: 4, depth: 1, rackLevels: null });
    const rack = (shop: Shop, code: string, x: number, parent?: string) => seedZone(shop.shopId, {
      locationCode: code, parentLocationCode: parent, x, y: 0, width: 1, depth: 1, rackLevels: 3 });
    /** New code and stored parent of every copy, copy by copy. */
    const parents = async (shop: Shop, res: request.Response, perCopy: number) => {
      const rows = await Promise.all(createdCodes(res).map(code => readZone(shop.shopId, code)));
      return Array.from({ length: rows.length / perCopy }, (_, copy) => rows.slice(copy * perCopy, (copy + 1) * perCopy)
        .map(row => [row.location_code, row.parent_location_code]));
    };

    it('one copy: the new racks belong to the new aisle, whatever the order of the selection', async () => {
      const shop = await provisionFt2Shop('multiply-parent-one');
      await aisle(shop, 'AISLE-01', 0);
      await rack(shop, 'PICK-01', 0, 'AISLE-01');
      await rack(shop, 'PICK-02', 2, 'AISLE-01');
      const res = await multiply(shop, ['PICK-01', 'AISLE-01', 'PICK-02'], column(1));
      expect(res.status).toBe(201);
      expect(await parents(shop, res, 3)).toEqual([
        [['PICK-03', 'AISLE-02'], ['AISLE-02', shop.rootLocationCode], ['PICK-04', 'AISLE-02']]]);
      expect((await readZones(shop.shopId, ['PICK-01', 'PICK-02'])).map((row: any) => row.parent_location_code)).toEqual(['AISLE-01', 'AISLE-01']);
    });

    it('several copies: each rack belongs to the aisle of its own copy', async () => {
      const shop = await provisionFt2Shop('multiply-parent-many');
      await aisle(shop, 'AISLE-01', 0);
      await rack(shop, 'PICK-01', 0, 'AISLE-01');
      const res = await multiply(shop, ['AISLE-01', 'PICK-01'], column(3));
      expect(res.status).toBe(201);
      expect(await parents(shop, res, 2)).toEqual([2, 3, 4].map(number => [
        [`AISLE-0${number}`, shop.rootLocationCode], [`PICK-0${number}`, `AISLE-0${number}`]]));
    });

    it('a mixed group: only a parent that is copied too is replaced', async () => {
      const shop = await provisionFt2Shop('multiply-parent-mixed');
      await aisle(shop, 'AISLE-01', 0);
      await aisle(shop, 'AISLE-02', 5);
      await rack(shop, 'PICK-01', 0, 'AISLE-01');
      await rack(shop, 'PICK-02', 5, 'AISLE-02');
      await rack(shop, 'PICK-03', 10);
      const res = await multiply(shop, ['AISLE-01', 'PICK-01', 'PICK-02', 'PICK-03'], column(2));
      expect(res.status).toBe(201);
      expect(await parents(shop, res, 4)).toEqual([
        [['AISLE-03', shop.rootLocationCode], ['PICK-04', 'AISLE-03'], ['PICK-05', 'AISLE-02'], ['PICK-06', shop.rootLocationCode]],
        [['AISLE-04', shop.rootLocationCode], ['PICK-07', 'AISLE-04'], ['PICK-08', 'AISLE-02'], ['PICK-09', shop.rootLocationCode]]]);
    });

    it('racks copied without their aisle stay under the original aisle', async () => {
      const shop = await provisionFt2Shop('multiply-parent-alone');
      await aisle(shop, 'AISLE-01', 0);
      await rack(shop, 'PICK-01', 0, 'AISLE-01');
      const res = await multiply(shop, ['PICK-01'], column(2));
      expect(res.status).toBe(201);
      expect(await parents(shop, res, 1)).toEqual([[['PICK-02', 'AISLE-01']], [['PICK-03', 'AISLE-01']]]);
    });

    it('a rack that is refused after its new aisle leaves neither behind', async () => {
      const shop = await provisionFt2Shop('multiply-parent-rollback');
      await aisle(shop, 'AISLE-01', 0);
      await rack(shop, 'PICK-01', 0, 'AISLE-01');
      await seedZone(shop.shopId, { locationCode: 'PACK-01', zoneType: 'pack', x: 20, barcode: 'PICK-03' }); // the second new rack's code
      const before = await allCodes(shop);
      const res = await multiply(shop, ['AISLE-01', 'PICK-01'], column(2));
      expect([res.status, res.body.error]).toEqual([409, 'LOCATION_IDENTITY_COLLISION']);
      expect(await allCodes(shop)).toEqual(before);
    });
  });

  describe('two Multiply requests at the same time', () => {
    /** Holds the shop's lock until both requests wait for it, so they really overlap. */
    const together = (shop: Shop, start: Array<() => PromiseLike<request.Response>>) => withTenant(shop.shopId, async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)', [shop.shopId]);
      const running = start.map(send => Promise.resolve(send()));
      const deadline = Date.now() + 10000;
      let waiting = 0;
      while (waiting < start.length && Date.now() < deadline) {
        waiting = Number((await trx.raw(`SELECT count(*) AS waiting FROM pg_locks WHERE locktype = 'advisory' AND classid = 1305
          AND objid = ? AND objsubid = 2 AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [shop.shopId])).rows[0].waiting);
      }
      return { waiting, running };
    }).then(async ({ waiting, running }) => {
      const responses = await Promise.all(running);
      expect(waiting).toBe(start.length);
      return responses;
    });

    it('both succeed with unique, unbroken numbers, and every rack is in the aisle of its own copy', async () => {
      const shop = await provisionFt2Shop('multiply-race');
      await seedZone(shop.shopId, { locationCode: 'AISLE-01', type: 'lane', width: 4, rackLevels: null });
      await seedZone(shop.shopId, { locationCode: 'PICK-01', parentLocationCode: 'AISLE-01' });
      const responses = await together(shop, [0, 10].map(x => () => multiply(shop, ['AISLE-01', 'PICK-01'], column(5, 2, x))));
      expect(responses.map(res => res.status)).toEqual([201, 201]);
      const numbers = Array.from({ length: 10 }, (_, index) => String(index + 2).padStart(2, '0'));
      expect(responses.flatMap(createdCodes).sort()).toEqual([...numbers.map(n => `AISLE-${n}`), ...numbers.map(n => `PICK-${n}`)]);
      for (const res of responses) {
        const codes = createdCodes(res);
        for (let index = 0; index < codes.length; index += 2) {
          expect((await readZone(shop.shopId, codes[index + 1])).parent_location_code).toBe(codes[index]);
        }
      }
    }, 30000);

    it('for the same place, one succeeds and the other creates nothing', async () => {
      const shop = await provisionFt2Shop('multiply-race-place');
      await seedZone(shop.shopId, { locationCode: 'PICK-01' });
      const before = await allCodes(shop);
      const send = () => multiply(shop, ['PICK-01'], column(3));
      const responses = await together(shop, [send, send]);
      expect(responses.map(res => res.status).sort()).toEqual([201, 422]);
      expect(responses.find(res => res.status === 422)!.body.error).toBe('LOCATION_OVERLAP');
      expect(await allCodes(shop)).toEqual([...before, 'PICK-02', 'PICK-03', 'PICK-04'].sort());
    }, 30000);
  });

  it('02.8 coded levels inside a rack are not copied', async () => {
    const shop = await provisionFt2Shop('multiply-levels');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', rackLevels: 2 });
    for (const code of ['PICK-01-L1', 'PICK-01-L2']) await seedZone(shop.shopId, { locationCode: code, parentLocationCode: 'PICK-01' });
    const before = await allCodes(shop);
    const res = await multiply(shop, ['PICK-01'], column(2));
    expect(res.status).toBe(201);
    expect((await allCodes(shop)).filter(code => !before.includes(code))).toEqual(createdCodes(res).sort());
    expect(await readZones(shop.shopId, ['PICK-01-L1', 'PICK-01-L2'])).toEqual([
      expect.objectContaining({ parent_location_code: 'PICK-01' }), expect.objectContaining({ parent_location_code: 'PICK-01' })]);
  });

  it('02.6 accepts 100 new locations and refuses 101, counting every selected location', async () => {
    const shop = await provisionFt2Shop('multiply-limit');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', x: 1 });
    await seedZone(shop.shopId, { locationCode: 'PICK-02', x: 5 });
    const before = await allCodes(shop);
    for (const [codes, count] of [[['PICK-01'], 101], [['PICK-01', 'PICK-02'], 51]] as const) {
      const refused = await multiply(shop, [...codes], column(count));
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatch(/100/);
      expect(await allCodes(shop)).toEqual(before);
    }
    const accepted = await multiply(shop, ['PICK-01', 'PICK-02'], column(50));
    expect(accepted.status).toBe(201);
    expect(new Set(createdCodes(accepted)).size).toBe(100);
    expect(await allCodes(shop)).toHaveLength(before.length + 100);
  }, 30000);

  it('02.2 one invalid copy creates none, and malformed copies are refused', async () => {
    const shop = await provisionFt2Shop('multiply-invalid');
    await seedZone(shop.shopId, { locationCode: 'PICK-01' });
    const before = await allCodes(shop);
    for (const bad of [{ x: 0, y: 4.0001 }, { x: 0, y: 99999.999 }, { x: 0, y: null }, { x: 0 }, 'below']) {
      const res = await multiply(shop, ['PICK-01'], [{ x: 0, y: 2 }, bad]);
      expect(res.status).toBe(400);
      expect(await allCodes(shop)).toEqual(before);
    }
    for (const offsets of [[], {}, null]) expect((await multiply(shop, ['PICK-01'], offsets)).status).toBe(400);
    expect(await allCodes(shop)).toEqual(before);
    // The same request without the invalid copy is fine, so the refusals above are about that copy.
    expect((await multiply(shop, ['PICK-01'], [{ x: 0, y: 2 }])).status).toBe(201);
  });

  it('a location of another shop is treated as missing and nothing is created in either shop', async () => {
    const owner = await provisionFt2Shop('multiply-owner');
    const foreign = await provisionFt2Shop('multiply-foreign');
    await seedZone(owner.shopId, { locationCode: 'PICK-01' });
    await seedZone(foreign.shopId, { locationCode: 'FOREIGN-01' });
    const before = [await allCodes(owner), await allCodes(foreign)];
    expect((await multiply(owner, ['PICK-01', 'FOREIGN-01'], column(3))).status).toBe(404);
    expect([await allCodes(owner), await allCodes(foreign)]).toEqual(before);
  });

  it('copies carry no stock, barcode, history or task, and the original keeps its own', async () => {
    const shop = await provisionFt2Shop('multiply-stock');
    await seedZone(shop.shopId, { locationCode: 'PICK-01', barcode: 'PHYSICAL-LABEL-2' });
    await seedStock(shop.shopId, 'PICK-01', 7);
    await withTenant(shop.shopId, async trx => {
      const variant = await trx('variants').where({ shop_id: shop.shopId }).first('lasyncro_variant_id');
      const source = await trx('warehouse_locations').where({ shop_id: shop.shopId, location_code: 'PICK-01' }).first('warehouse_id');
      await trx('inventory_movements').insert({ shop_id: shop.shopId, lasyncro_variant_id: variant.lasyncro_variant_id,
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), location_code: 'PICK-01',
        movement_type: 'opening_balance', quantity_delta: 7, reference_type: 'test_seed', reference_id: crypto.randomUUID(),
        platform: 'wms', triggered_by: 'test_seed', occurred_at: new Date() });
      await trx('inventory_recount_tasks').insert({ shop_id: shop.shopId, warehouse_id: source.warehouse_id, label: 'CNT-MULTIPLY',
        scope: 'location', scope_location_code: 'PICK-01', purpose: 'cycle_count', status: 'draft', blind: true, created_by: shop.userId });
    });
    // Every shop table that can point at a location, whatever its column is called.
    const references = () => withTenant(shop.shopId, async trx => {
      const { rows: columns } = await trx.raw(`SELECT c.table_name, c.column_name FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name LIKE '%location_code%'
          AND c.table_name <> 'warehouse_locations'
          AND EXISTS (SELECT 1 FROM information_schema.columns s WHERE s.table_schema = 'public'
            AND s.table_name = c.table_name AND s.column_name = 'shop_id')
        ORDER BY 1, 2`);
      const found: Record<string, string[]> = {};
      for (const { table_name: table, column_name: name } of columns) {
        const rows = await trx(table).where({ shop_id: shop.shopId }).whereNotNull(name).select(trx.raw('??::text AS code', [name]));
        if (rows.length > 0) found[`${table}.${name}`] = rows.map((row: any) => String(row.code)).sort();
      }
      return found;
    });
    const before = await references();
    for (const place of ['inventory_truth.location_code', 'inventory_movements.location_code', 'inventory_recount_tasks.scope_location_code']) {
      expect([place, before[place]?.includes('PICK-01')]).toEqual([place, true]); // the original really has stock, history and a task
    }
    const source = await readZone(shop.shopId, 'PICK-01');
    const res = await multiply(shop, ['PICK-01'], column(5));
    expect(res.status).toBe(201);
    expect(createdCodes(res)).toHaveLength(5);
    expect(await references()).toEqual(before);
    expect(await readZone(shop.shopId, 'PICK-01')).toEqual(source);
    for (const code of createdCodes(res)) expect((await readZone(shop.shopId, code)).barcode).toBeNull();
  });
});
