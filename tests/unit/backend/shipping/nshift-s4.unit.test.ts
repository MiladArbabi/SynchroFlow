/**
 * SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — nShift Delivery (Unifaun) adapter, unit contract (mocked fetch; never
 * reaches nShift). Contract: REST API RAML 0.8 (api.unifaun.com/rs-extapi/v1/documentation, read 2026-12-09).
 *   N1  POST /shipments?returnFile=true: Bearer <key id>-<secret>, orderNo = attempt reference, mapped service.id,
 *       parcel weight in kg, sender + receiver, PDF print config → inline base64 label + parcelNo tracking.
 *   N2  test-shipment switch → shipment.test = true (documented: TEST label, EDI forwarding disabled).
 *   N3  pre-request refusals (credentials, sender, measurement, unmapped service / provider rules) → definitive, no request.
 *   N4  422 validation list (documented: no shipment created) / 400 / 401 / 403 → definitive.
 *   N5  network failure / 5xx / 201 without a label or tracking → uncertain (lookup-only reconciliation).
 *   N6  reconcile: GET /shipments-history?page=0&searchField=orderNo&searchValue=<ref> → one → reprint via
 *       POST /shipments/{id}/prints?returnFile=true → found with the shipment id. Never books.
 *   N7  reconcile: none → not_found; several, or only cancelled → not_found (never picks one).
 *   N8  registration: purchasing carrier, preference, decrypt context.
 */
import { nshiftCarrierService } from 'api-src/services/wms/carriers/nshift.carrier.service';
import { PURCHASING_CARRIERS, resolvePurchasingAuthority, shopifyShippingAvailability } from 'api-src/services/shipping/providerAuthority';
import type { GenerateLabelInput, CarrierCredentials } from 'api-src/services/wms/carriers/ICarrierProvider';

const BASE = 'https://api.unifaun.com/rs-extapi/v1';
const CREDS: CarrierCredentials = { publicKey: 'KEYID', privateKey: 'SECRET', apiToken: null };
const INPUT = {
  shopId: 1, lasyncroOrderId: '33333333-3333-3333-3333-333333333333', pickBatchId: null, recipientName: 'R Receiver',
  recipientPhone: '+46811111111', recipientState: null, address1: 'Tegnérgatan 34', address2: null, city: 'Stockholm', postalCode: '11359',
  countryCode: 'SE', orderNumber: '#1001', purchaseReference: 'attempt-nshift-1',
  parcel: { weightGrams: 2750, tareWeightGrams: 150, lengthMm: 300, widthMm: 200, heightMm: 100 }, service: { kind: 'service', code: 'P15' },
  senderAddress: { name: 'S Sender', street1: 'Skeppsbron 5', street2: null, city: 'Göteborg', state: null, postalCode: '41121', countryCode: 'SE', phone: '+46317253500', email: 's@example.com' },
} as unknown as GenerateLabelInput;
const PDF = Buffer.from('%PDF-1.4 nshift').toString('base64');
const info = (over: Record<string, unknown> = {}) => ({ id: '5666306', orderNo: 'attempt-nshift-1', status: 'PRINTED', shipmentNo: null,
  consolidated: false, parcels: [{ parcelNo: '69563053713SE' }], prints: [{ id: '1', type: 'pdf', description: 'Label', data: PDF }], ...over });
const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

let original: typeof global.fetch;
let calls: Array<{ url: string; method: string; body: any; auth: string }>;
const mock = (impl: (url: string, method: string) => any) => {
  calls = [];
  global.fetch = jest.fn(async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
    return impl(url, init.method ?? 'GET');
  }) as unknown as typeof global.fetch;
};
beforeEach(() => { original = global.fetch; delete process.env.NSHIFT_TEST_SHIPMENTS; });
afterEach(() => { global.fetch = original; delete process.env.NSHIFT_TEST_SHIPMENTS; });
const outcome = (input = INPUT, creds = CREDS) => nshiftCarrierService.generateLabel(input, creds)
  .then((r) => ({ ok: r.trackingNumber, pdf: r.labelPdf?.toString('latin1').slice(0, 5) }), (e: any) => ({ outcome: e.outcome, manual: e.detail?.manual === true }));

describe('N1–N5 nShift booking', () => {
  it('N1 one POST /shipments?returnFile=true with the documented shape → stored PDF label + parcelNo', async () => {
    mock(() => respond(201, [info()]));
    expect(await outcome()).toEqual({ ok: '69563053713SE', pdf: '%PDF-' });
    const c = calls[0];
    expect({ n: calls.length, url: c.url, method: c.method, auth: c.auth }).toEqual({ n: 1, url: `${BASE}/shipments?returnFile=true`, method: 'POST', auth: 'Bearer KEYID-SECRET' });
    expect(c.body.printConfig).toEqual({ target1Media: 'laser-a4', target1Type: 'pdf' });
    expect(c.body.shipment).toEqual({
      orderNo: 'attempt-nshift-1', senderReference: '#1001', service: { id: 'P15' },
      sender: { name: 'S Sender', address1: 'Skeppsbron 5', zipcode: '41121', city: 'Göteborg', country: 'SE', phone: '+46317253500', email: 's@example.com' },
      receiver: { name: 'R Receiver', address1: 'Tegnérgatan 34', zipcode: '11359', city: 'Stockholm', country: 'SE', phone: '+46811111111' },
      // Weight in kg (documented example "2.75"); dimension units are undocumented → not sent (never guessed).
      parcels: [{ copies: 1, weight: 2.75 }],
    });
  });
  it('N2 the attempt-recorded testBooking drives shipment.test — never the environment at request time', async () => {
    mock(() => respond(201, [info()]));
    process.env.NSHIFT_TEST_SHIPMENTS = 'true';
    await outcome({ ...INPUT, testBooking: false } as GenerateLabelInput); // env says test, attempt says commercial
    process.env.NSHIFT_TEST_SHIPMENTS = 'false';
    await outcome({ ...INPUT, testBooking: true } as GenerateLabelInput);
    expect(calls.map((c) => c.body.shipment.test)).toEqual([undefined, true]);
  });
  it('N9 testMode(): NSHIFT_TEST_SHIPMENTS exactly "true" only', () => {
    for (const [v, want] of [['true', true], ['1', false], ['TRUE', false], [undefined, false]] as const) {
      if (v === undefined) delete process.env.NSHIFT_TEST_SHIPMENTS; else process.env.NSHIFT_TEST_SHIPMENTS = v;
      expect(nshiftCarrierService.testMode()).toBe(want);
    }
  });
  it('N3 missing credentials / sender / weight / mapped service → definitive, no request', async () => {
    mock(() => respond(201, [info()]));
    const bad: Array<[Partial<GenerateLabelInput>, Partial<CarrierCredentials>]> = [
      [{}, { privateKey: null }], [{ senderAddress: null } as any, {}], [{ parcel: undefined }, {}],
      [{ service: { kind: 'provider_rules' } } as any, {}], [{ service: undefined }, {}], [{ purchaseReference: '' } as any, {}],
    ];
    for (const [i, c] of bad) expect(await outcome({ ...INPUT, ...i } as GenerateLabelInput, { ...CREDS, ...c } as CarrierCredentials)).toEqual({ outcome: 'definitive', manual: false });
    expect(calls).toHaveLength(0);
  });
  it('N4 422 validation (no shipment created) / 400 / 401 / 403 → definitive', async () => {
    for (const s of [422, 400, 401, 403]) {
      mock(() => respond(s, s === 422 ? [{ message: 'Not valid postal code', type: 'error' }] : { code: 'X' }));
      expect(await outcome()).toEqual({ outcome: 'definitive', manual: false });
    }
  });
  it('N5 network failure / 5xx / 201 without label or tracking / consolidated → uncertain', async () => {
    mock(() => { throw new Error('socket hang up'); });
    expect(await outcome()).toMatchObject({ outcome: 'uncertain' });
    mock(() => respond(500, { code: 'INTERNAL' }));
    expect(await outcome()).toMatchObject({ outcome: 'uncertain' });
    mock(() => respond(201, [info({ prints: [] })]));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true });
    mock(() => respond(201, [info({ parcels: [] })]));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true });
    mock(() => respond(201, [info({ consolidated: true })]));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true });
  });
});

describe('N6–N7 nShift lookup-only reconciliation', () => {
  const rec = () => nshiftCarrierService.reconcileLabel({ shopId: 1, lasyncroOrderId: INPUT.lasyncroOrderId, purchaseReference: 'attempt-nshift-1' } as any, CREDS);
  it('N6 one shipment for the orderNo → reprint documents → found with the shipment id; never POST /shipments', async () => {
    mock((url) => (url.includes('/shipments-history') ? respond(200, { page: 0, totalPages: 1, shipments: [info({ prints: undefined })] })
      : respond(201, [{ id: '9', type: 'pdf', data: PDF }])));
    const r: any = await rec();
    expect({ status: r.status, tn: r.result?.trackingNumber, id: r.providerObjectId, pdf: r.result?.labelPdf?.toString('latin1').slice(0, 5) })
      .toEqual({ status: 'found', tn: '69563053713SE', id: '5666306', pdf: '%PDF-' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/shipments-history?page=0&searchField=orderNo&searchValue=attempt-nshift-1`,
      `POST ${BASE}/shipments/5666306/prints?returnFile=true`,
    ]);
    expect(calls.some((c) => c.method === 'POST' && c.url.startsWith(`${BASE}/shipments?`))).toBe(false);
  });
  it('N7 none → not_found; several, other orderNo or only cancelled → not_found without choosing', async () => {
    for (const shipments of [[], [info(), info({ id: '2' })], [info({ orderNo: 'other' })], [info({ status: 'CANCELLED' })]]) {
      mock(() => respond(200, { page: 0, totalPages: 1, shipments }));
      const r: any = await rec();
      expect(r.status).toBe('not_found');
      expect(calls).toHaveLength(1);
    }
  });
});

describe('N10 provider activation guards (default OFF, independent)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const g = require('api-src/services/wms/carriers/labelPurchaseGuard');
  it('N10 nShift / Shipmondo / Shopify Shipping need their own exact "true"; Shippo and Sendcloud follow the global switch only', () => {
    expect(g.PROVIDER_PURCHASE_ENVS).toEqual({ shopify_shipping: 'SHOPIFY_SHIPPING_PURCHASE_ENABLED', nshift: 'NSHIFT_PURCHASE_ENABLED', shipmondo: 'SHIPMONDO_PURCHASE_ENABLED' });
    const env = { CARRIER_LABEL_PURCHASE_ENABLED: 'true' };
    for (const c of ['nshift', 'shipmondo', 'shopify_shipping']) {
      expect(g.isProviderPurchaseEnabled(c, env)).toBe(false);
      expect(g.isProviderPurchaseEnabled(c, { ...env, [g.PROVIDER_PURCHASE_ENVS[c]]: '1' })).toBe(false);
      expect(g.isProviderPurchaseEnabled(c, { [g.PROVIDER_PURCHASE_ENVS[c]]: 'true' })).toBe(true);
    }
    expect(g.isProviderPurchaseEnabled('nshift', { NSHIFT_PURCHASE_ENABLED: 'true', SHIPMONDO_PURCHASE_ENABLED: 'false' })).toBe(true);
    expect(g.isProviderPurchaseEnabled('shipmondo', { NSHIFT_PURCHASE_ENABLED: 'true' })).toBe(false);
    for (const c of ['shippo', 'sendcloud']) expect(g.isProviderPurchaseEnabled(c, {})).toBe(true);
  });
});

describe('N8 registration', () => {
  it('N8 nShift is a purchasing carrier: single configured → authority; explicit preference honoured', () => {
    expect(PURCHASING_CARRIERS).toContain('nshift');
    const ss = shopifyShippingAvailability('2026-04');
    expect(resolvePurchasingAuthority({ activeCarriers: ['nshift'], preference: null, shopifyShipping: ss }))
      .toEqual({ decision: 'authority', carrierCode: 'nshift', basis: 'single_configured' });
    expect(resolvePurchasingAuthority({ activeCarriers: ['shippo', 'nshift'], preference: 'nshift', shopifyShipping: ss }))
      .toEqual({ decision: 'authority', carrierCode: 'nshift', basis: 'preference' });
    expect({ api: nshiftCarrierService.providerApi, caps: nshiftCarrierService.capabilities })
      .toEqual({ api: 'nshift', caps: { providerRules: false, serviceSelection: true, multiPiece: false } });
  });
});
