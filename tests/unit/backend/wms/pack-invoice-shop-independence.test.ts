import knexFactory from 'knex';
import { PDFDocument } from 'pdf-lib';

const mockPg = knexFactory({ client: 'pg' });
const mockSql: string[] = [];
let mockShop: Record<string, unknown> | undefined;
let mockPdfFailure = false;
const mockEvents: string[] = [];
const mockJobUpdates: {
  sql: string;
  bindings: readonly unknown[];
}[] = [];

jest.mock('../../../../apps/backend/src/services/wms/invoicePdf.service', () => {
  const actual = jest.requireActual(
    '../../../../apps/backend/src/services/wms/invoicePdf.service'
  );

  return {
    ...actual,
    generateInvoicePdf: async (...args: any[]) => {
      if (mockPdfFailure) {
        mockEvents.push('pdf-failed');
        throw new Error('Synthetic PDF generation failure');
      }

      const result = await actual.generateInvoicePdf(...args);
      mockEvents.push('pdf-generated');
      return result;
    },
  };
});

const ID = '11111111-1111-4111-8111-111111111111';

jest.mock('@lasyncro/backend-core/db.js', () => {
  const transaction = async (cb: any) => {
    const trx: any = (table: string) => {
      const b: any = mockPg(table);

      b.then = (resolve: any, reject: any) =>
        Promise.resolve().then(() => {
          mockSql.push(b.toSQL().sql);

          if (table === 'orders as o') return {
            lasyncro_order_id: ID,
            external_order_id: '1001',
            wms_barcode: 'LSO-TEST0001',
            total_price: 100,
            currency: 'SEK',
            order_created_at: '2026-11-30',
            shipping_name: 'Test Customer',
          };

          if (table === 'order_line_items as oli') return [{
            product_title: 'Canvas Weekender Bag',
            variant_title: 'Default Title',
            sku: 'CWB-002',
            quantity: 1,
            unit_price: 100,
            image_url: null,
          }];

          if (table === 'shops as s') return mockShop;
          if (table === 'barcode_print_jobs') {
            const query = b.toSQL();
            mockEvents.push('job-updated');
            mockJobUpdates.push({
              sql: query.sql,
              bindings: query.bindings,
            });
            return 1;
          }

          throw new Error(`Unexpected table: ${table}`);
        }).then(resolve, reject);

      return b;
    };

    trx.raw = (sql: string, ...args: any[]) =>
      sql.startsWith('SET LOCAL')
        ? Promise.resolve()
        : (mockPg.raw as any)(sql, ...args);

    return cb(trx);
  };

  return {
    __esModule: true,
    default: { transaction },
    withTenant: jest.fn(),
    systemQuery: jest.fn(),
    systemTransaction: jest.fn(),
    setTenantContext: jest.fn(),
    runWithTenantContext: jest.fn(),
  };
});

let handler: (req: any, res: any) => Promise<unknown>;

beforeAll(() => {
  process.env.SHOPIFY_API_KEY ??= 'ci-shopify-key';
  process.env.SHOPIFY_API_SECRET ??= 'ci-shopify-secret';
  process.env.SHOPIFY_API_VERSION ??= '2025-04';

  handler = require(
    '../../../../apps/backend/src/api/wms/wms.controller'
  ).httpGetOrderInvoice;
});

beforeEach(() => {
  mockSql.length = 0;
  mockPdfFailure = false;
  mockEvents.length = 0;
  mockJobUpdates.length = 0;
});

async function requestInvoice() {
  let status = 200;
  let body: any;
  const headers: Record<string, string> = {};

  const res: any = {
    status(code: number) { status = code; return res; },
    json(value: unknown) { body = value; return res; },
    send(value: unknown) { body = value; return res; },
    setHeader(key: string, value: string) {
      headers[key] = value;
      return res;
    },
  };

  await handler({
    user: { shopId: 1, userId: 2 },
    params: { orderId: ID },
  }, res);

  return { status, body, headers };
}

it.each([
  ['with installation', 'test-shop.myshopify.com'],
  ['without installation', null],
])('generates a valid invoice %s', async (_name, domain) => {
  mockShop = {
    name: 'Test Merchant',
    base_currency: 'SEK',
    shop_domain: domain,
  };

  const result = await requestInvoice();

  expect(result.status).toBe(200);
  expect(result.headers['Content-Type']).toBe('application/pdf');
  expect(Buffer.isBuffer(result.body)).toBe(true);

  const pdf = await PDFDocument.load(result.body);
  expect(pdf.getPageCount()).toBeGreaterThan(0);

  const shopQuery = mockSql.find(
    sql => sql.includes('"shops" as "s"')
  );

  expect(shopQuery).toContain(
    'left join "shopify_app_installations"'
  );
});

it('does not fabricate a merchant when the shop is missing', async () => {
  mockShop = undefined;

  const result = await requestInvoice();

  expect(result.status).toBe(500);
  expect(result.body.error).toContain('SHOP_NOT_FOUND');
  expect(result.headers['Content-Type']).toBeUndefined();
});


describe('F-03B: truthful invoice preparation status', () => {
  beforeEach(() => {
    mockShop = {
      name: 'Test Merchant',
      base_currency: 'SEK',
      shop_domain: null,
    };
  });

  it('records preparation only after successful PDF generation', async () => {
    const result = await requestInvoice();

    expect(result.status).toBe(200);
    expect(mockEvents).toEqual([
      'pdf-generated',
      'job-updated',
    ]);

    expect(mockJobUpdates).toHaveLength(1);

    const update = mockJobUpdates[0];

    expect(update.sql).toContain('update "barcode_print_jobs"');
    expect(update.sql).toContain('"status" = ?');
    expect(update.sql).toContain('"shop_id" = ?');
    expect(update.sql).toContain('"lasyncro_order_id" = ?');
    expect(update.sql).toContain('"label_type" = ?');

    expect(update.bindings).toContain('printing');
    expect(update.bindings).toContain('pending');
    expect(update.bindings).toContain('invoice');
    expect(update.bindings).toContain(ID);

    expect(update.bindings).not.toContain('printed');
    expect(update.sql).not.toContain('"printed_at"');

    const where = update.sql.split(' where ')[1];
    expect(where).toContain('"status" = ?');
  });

  it('failed PDF generation never updates invoice status', async () => {
    mockPdfFailure = true;

    const result = await requestInvoice();

    expect(result.status).toBe(500);
    expect(mockEvents).toEqual(['pdf-failed']);
    expect(mockJobUpdates).toHaveLength(0);
    expect(result.headers['Content-Type']).toBeUndefined();
  });
});
