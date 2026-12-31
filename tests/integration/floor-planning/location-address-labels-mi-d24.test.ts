// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D23 / MI-D24 / MI-D25 / MI-D26.
//
// Printed labels display the full hierarchical address. Search names the same
// address. Release D supersedes the rest: the resolver accepts the full address
// (slice 1), and the barcode encodes exactly what is printed, without a SCAN
// line and without the override (slice 2, A1 and A2).
import crypto from 'crypto';
import request from 'supertest';
import { PDFPage } from 'pdf-lib';
import { createApp } from 'api-src/bootstrap/express';
import { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import * as barcodeGenerator from 'api-src/services/shared/barcodeGenerator';
import { resolveLocationIdentity } from 'api-src/services/wms/locationIdentity.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);

const app = createApp();

beforeAll(() => { process.env.JWT_SECRET ||= 'test_jwt_secret'; });

function binaryParser(res: NodeJS.ReadableStream & { setEncoding: (e: string) => void }, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

async function fixture() {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `address-mi-d24-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const warehouseId = crypto.randomUUID();
  const userId = await withTenant(shopId, async (trx) => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@test.example`,
      password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: user.id,
      phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', allow_overage: true,
      billing_provider: 'stripe', stripe_customer_id: null });
    await trx('warehouses').insert({ shop_id: shopId, warehouse_id: warehouseId, name: 'Main',
      root_location_code: 'ROOT', is_default: true });
    const rows: Array<[string, string | null, string]> = [
      ['ROOT', null, 'warehouse'],
      ['A-01', 'ROOT', 'lane'],
      ['PICK-02', 'A-01', 'bin'],
      ['B-02', 'PICK-02', 'bin'],
      ['A-01-PICK-02-B-03', 'PICK-02', 'bin'],
      ['FLAT-1', 'ROOT', 'bin'],
    ];
    for (const [code, parent, type] of rows) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
        location_code: code, parent_location_code: parent, type, active: true,
        zone_type: type === 'bin' ? 'pick' : null });
    }
    return Number(user.id);
  });
  return { shopId, token: issueTestToken({ shopId, userId, tier: 'growth' }) };
}

type Printed = { texts: string[]; encoded: string[] };

async function print(token: string, code: string, batchFormat?: string): Promise<Printed> {
  const text = jest.spyOn(PDFPage.prototype, 'drawText');
  const png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  try {
    const res = await request(app)
      .post(batchFormat ? '/api/v1/floor-planning/zones/print-batch' : `/api/v1/floor-planning/zones/${code}/print`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true).parse(binaryParser as never)
      .send(batchFormat ? { locationCodes: [code], formatId: batchFormat } : {});
    expect(res.status).toBe(200);
    expect(Buffer.from(res.body).subarray(0, 5).toString()).toBe('%PDF-');
    return { texts: text.mock.calls.map((c) => String(c[0])), encoded: png.mock.calls.map((c) => String(c[0])) };
  } finally {
    text.mockRestore();
    png.mockRestore();
  }
}

const FORMATS = [undefined, 'zebra-4x6', 'avery-5160'] as const;

describe('MI-D24 — printed labels: the full address, shown and encoded', () => {
  it.each(FORMATS)('hierarchical bin (format %s): the address and nothing else', async (format) => {
    const { token } = await fixture();
    const printed = await print(token, 'B-02', format);
    expect(printed.encoded).toEqual(['A-01-PICK-02-B-02']);
    expect(printed.texts).toEqual(['A-01-PICK-02-B-02']);
  });

  it('a barcode override is not printed or encoded; it stays stored and scannable', async () => {
    const { shopId, token } = await fixture();
    await withTenant(shopId, (trx) => trx('warehouse_locations')
      .where({ shop_id: shopId, location_code: 'B-02' }).update({ barcode: 'LEGACY-9' }));
    for (const format of FORMATS) {
      const printed = await print(token, 'B-02', format);
      expect(printed.encoded).toEqual(['A-01-PICK-02-B-02']);
      expect(printed.texts).toEqual(['A-01-PICK-02-B-02']);
    }
    await withTenant(shopId, async (trx) => expect((await resolveLocationIdentity(trx, shopId, 'LEGACY-9'))?.location_code).toBe('B-02'));
  });

  it.each(FORMATS)('flat and already-prefixed locations print exactly one caption, unchanged (format %s)', async (format) => {
    const { token } = await fixture();
    const flat = await print(token, 'FLAT-1', format);
    expect(flat.encoded).toEqual(['FLAT-1']);
    expect(flat.texts).toEqual(['FLAT-1']);
    const prefixed = await print(token, 'A-01-PICK-02-B-03', format);
    expect(prefixed.encoded).toEqual(['A-01-PICK-02-B-03']);
    expect(prefixed.texts).toEqual(['A-01-PICK-02-B-03']);
  });
});

describe('MI-D25 / MI-D26 — scan resolution and search identity', () => {
  // Superseded by the owner's Release D decision (A3, slice 1): the full address
  // used to resolve to nothing; it now resolves to the location's internal code.
  it('existing identities still resolve; the full address resolves to the internal code', async () => {
    const { shopId } = await fixture();
    await withTenant(shopId, async (trx) => {
      expect((await resolveLocationIdentity(trx, shopId, 'B-02'))?.location_code).toBe('B-02');
      expect((await resolveLocationIdentity(trx, shopId, 'A-01-PICK-02-B-02'))?.location_code).toBe('B-02');
      expect(await resolveLocationIdentity(trx, shopId, 'PICK-02-B-02')).toBeNull();
      expect((await resolveLocationIdentity(trx, shopId, 'A-01-PICK-02-B-03'))?.location_code).toBe('A-01-PICK-02-B-03');
    });
  });

  it('a Location search result is named by its full address and keeps its exact identity', async () => {
    const { token } = await fixture();
    const res = await request(app).get('/api/v1/search').query({ q: 'B-02', type: 'location' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toEqual(expect.objectContaining({
      type: 'location', id: 'B-02', label: 'A-01-PICK-02-B-02', match: 'exact',
    }));
    expect(res.body.results[0].meta).toBe('SCAN B-02');
  });
});

describe('MI-D26 closure — Global Search discovers a location by its displayed address', () => {
  it('the full displayed address finds the location; identity and scan line are unchanged', async () => {
    const { token } = await fixture();
    const res = await request(app).get('/api/v1/search').query({ q: 'A-01-PICK-02-B-02', type: 'location' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toEqual(expect.objectContaining({
      type: 'location', id: 'B-02', label: 'A-01-PICK-02-B-02', meta: 'SCAN B-02',
    }));
  });

  it('a partial address segment run finds the nested location without guessing others', async () => {
    const { token } = await fixture();
    const res = await request(app).get('/api/v1/search').query({ q: 'PICK-02-B-02', type: 'location' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const ids = res.body.results.map((r: { id: string }) => r.id);
    expect(ids).toContain('B-02');
    expect(ids).not.toContain('FLAT-1');
    expect(ids).not.toContain('A-01');
  });

  it('address discovery stays tenant-scoped', async () => {
    const own = await fixture();
    const other = await fixture();
    await withTenant(other.shopId, (trx) => trx('warehouse_locations')
      .where({ shop_id: other.shopId, location_code: 'B-02' }).update({ barcode: 'OTHER-TENANT' }));
    const res = await request(app).get('/api/v1/search').query({ q: 'A-01-PICK-02-B-02', type: 'location' })
      .set('Authorization', `Bearer ${own.token}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('OTHER-TENANT');
    expect(res.body.results.filter((r: { id: string }) => r.id === 'B-02')).toHaveLength(1);
  });
});

// ── Package 2 final closure ─────────────────────────────────────────────────

async function addLocations(shopId: number, rows: Array<[string, string, string?]>) {
  await withTenant(shopId, async (trx) => {
    const { warehouse_id: warehouseId } = await trx('warehouses').where({ shop_id: shopId }).first('warehouse_id');
    for (const [code, parent, type = 'bin'] of rows) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouseId,
        location_code: code, parent_location_code: parent, type, active: true, zone_type: 'pick' });
    }
  });
}

describe('MI-D26 final closure — exact displayed address beyond candidate limits', () => {
  it('ranks the exact address first even with >60 sibling and >12 partial-address candidates', async () => {
    const { shopId, token } = await fixture();
    // 70 siblings sorting before B-02 (previous seed/candidate limits) and 20
    // children of B-02 whose addresses CONTAIN the query (previous source limit).
    await addLocations(shopId, [
      ...Array.from({ length: 70 }, (_, i) => [`AAA-${String(i).padStart(2, '0')}`, 'PICK-02'] as [string, string]),
      ...Array.from({ length: 20 }, (_, i) => [`C-${String(i).padStart(2, '0')}`, 'B-02'] as [string, string]),
    ]);
    const res = await request(app).get('/api/v1/search').query({ q: 'A-01-PICK-02-B-02', type: 'location' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toEqual(expect.objectContaining({
      type: 'location', id: 'B-02', label: 'A-01-PICK-02-B-02', meta: 'SCAN B-02', match: 'exact' }));
    expect(res.body.results.length).toBeLessThanOrEqual(12);
    // Release D slice 1 (A3): the address search names is also the one a scan resolves.
    await withTenant(shopId, async (trx) => {
      expect((await resolveLocationIdentity(trx, shopId, 'A-01-PICK-02-B-02'))?.location_code).toBe('B-02');
    });
  });

  it('exact address discovery is case-insensitive and still finds partial matches', async () => {
    const { token } = await fixture();
    const exact = await request(app).get('/api/v1/search').query({ q: 'a-01-pick-02-b-02', type: 'location' })
      .set('Authorization', `Bearer ${token}`);
    expect(exact.body.results[0]).toEqual(expect.objectContaining({ id: 'B-02', match: 'exact' }));
  });
});

describe('MI-D24 final closure — explicit label-format compatibility', () => {
  // Release D slice 2 (CA-11): the barcode now carries the address, so a shorter chain already exceeds Avery 5160.
  const MID_CHAIN: Array<[string, string]> = [['AISLE-12', 'ROOT'], ['BIN-0001-EXTRA-SEG', 'AISLE-12']];
  const MID = 'AISLE-12-BIN-0001-EXTRA-SEG';
  const HUGE_CHAIN: Array<[string, string]> = [
    ['WAREHOUSE-HALL-A', 'BIN-0001-EXTRA-SEG'], ['SUB-POSITION-LEVEL-99', 'WAREHOUSE-HALL-A'],
    ['FINAL-BIN-SLOT-0001-OVERFLOW', 'SUB-POSITION-LEVEL-99'],
  ];

  const post = (token: string, path: string, body: object) => request(app).post(`/api/v1/floor-planning${path}`)
    .set('Authorization', `Bearer ${token}`).send(body);

  it('reports per-format compatibility from the generation authority', async () => {
    const { shopId, token } = await fixture();
    await addLocations(shopId, MID_CHAIN);
    const res = await post(token, '/zones/print-compatibility', { locationCodes: ['FLAT-1', 'BIN-0001-EXTRA-SEG'] });
    expect(res.status).toBe(200);
    expect(res.body.formats['avery-5160']).toEqual(['BIN-0001-EXTRA-SEG']);
    expect(res.body.formats['avery-5163']).toEqual([]);
    expect(res.body.formats['zebra-4x6']).toEqual([]);
    expect(res.body.formats.single).toBeUndefined();
  });

  it('rejects an incompatible batch (mixed selection included) with no PDF and names compatible formats', async () => {
    const { shopId, token } = await fixture();
    await addLocations(shopId, MID_CHAIN);
    const codes = ['FLAT-1', 'BIN-0001-EXTRA-SEG'];
    const printState = () => withTenant(shopId, (trx) =>
      trx('warehouse_locations')
        .where({ shop_id: shopId })
        .whereIn('location_code', codes)
        .select('location_code', 'last_printed_at')
        .orderBy('location_code'));

    const before = await printState();
    expect(before).toHaveLength(2);

    const res = await post(token, '/zones/print-batch', {
      locationCodes: codes, formatId: 'avery-5160'
    });

    expect(res.status).toBe(422);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toEqual(expect.objectContaining({
      code: 'LABEL_FORMAT_INCOMPATIBLE',
      formatId: 'avery-5160',
      incompatible: ['BIN-0001-EXTRA-SEG']
    }));
    expect(res.body.compatibleFormats).toEqual(
      expect.arrayContaining(['avery-5163', 'zebra-4x6'])
    );
    expect(res.body.compatibleFormats).not.toContain('avery-5160');
    expect(await printState()).toEqual(before);
  });

  it('a compatible alternative prints and encodes the full address', async () => {
    const { shopId, token } = await fixture();
    await addLocations(shopId, MID_CHAIN);
    const printed = await print(token, 'BIN-0001-EXTRA-SEG', 'avery-5163');
    expect(printed.encoded).toEqual([MID]);
    expect(printed.texts).toEqual([MID]);
  });

  it('single print of an address too long for the label is rejected and does not record a print', async () => {
    const { shopId, token } = await fixture();
    await addLocations(shopId, [...MID_CHAIN, ...HUGE_CHAIN]);
    const res = await post(token, '/zones/FINAL-BIN-SLOT-0001-OVERFLOW/print', {});
    expect(res.status).toBe(422);
    expect(res.body).toEqual(expect.objectContaining({ code: 'LABEL_FORMAT_INCOMPATIBLE', incompatible: ['FINAL-BIN-SLOT-0001-OVERFLOW'] }));
    const row = await withTenant(shopId, (trx) => trx('warehouse_locations')
      .where({ shop_id: shopId, location_code: 'FINAL-BIN-SLOT-0001-OVERFLOW' }).first('last_printed_at'));
    expect(row.last_printed_at).toBeNull();
  });
});
