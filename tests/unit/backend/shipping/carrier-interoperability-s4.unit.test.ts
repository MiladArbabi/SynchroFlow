/**
 * SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — unit contract (no DB, mocked fetch; never reaches a provider).
 *   U1–U6  one purchasing authority (ratified strategy): preference preserved, never substituted; Shopify Shipping
 *          never fabricated; several carriers without a preference refused.
 *   U7     preferred_provider validation on the existing shipping-rules surface.
 *   U8–U15 Shipmondo adapter (U15: explicit booking agreement, never defaulted) (public API v3 OpenAPI): request shape, outcome classification, lookup-only reconciliation.
 */
import { resolvePurchasingAuthority, shopifyShippingAvailability } from 'api-src/services/shipping/providerAuthority';
import { parseShippingRules, selectLabelService } from 'api-src/services/shipping/labelServiceSelection';
import { shipmondoCarrierService } from 'api-src/services/wms/carriers/shipmondo.carrier.service';
import type { GenerateLabelInput, CarrierCredentials } from 'api-src/services/wms/carriers/ICarrierProvider';

const SS = shopifyShippingAvailability('2026-04');

describe('U1–U6 purchasing authority', () => {
  it('U1 Shopify Shipping on Admin API 2026-04 is unavailable (version), never eligible; a newer version is still not assumed', () => {
    expect(SS).toMatchObject({ status: 'unavailable', reason: 'ADMIN_API_VERSION' });
    expect(shopifyShippingAvailability('2026-10')).toMatchObject({ status: 'unavailable', reason: 'UNKNOWN' });
  });
  it('U2 one active carrier without preference → that carrier', () => {
    expect(resolvePurchasingAuthority({ activeCarriers: ['sendcloud'], preference: null, shopifyShipping: SS }))
      .toEqual({ decision: 'authority', carrierCode: 'sendcloud', basis: 'single_configured' });
  });
  it('U3 several active carriers without preference → refused (never the first row)', () => {
    expect(resolvePurchasingAuthority({ activeCarriers: ['shippo', 'sendcloud'], preference: null, shopifyShipping: SS }))
      .toMatchObject({ decision: 'refuse', code: 'LABEL_PROVIDER_AMBIGUOUS' });
  });
  it('U4 explicit preference among several → the preferred carrier', () => {
    expect(resolvePurchasingAuthority({ activeCarriers: ['shippo', 'sendcloud', 'shipmondo'], preference: 'shipmondo', shopifyShipping: SS }))
      .toEqual({ decision: 'authority', carrierCode: 'shipmondo', basis: 'preference' });
  });
  it('U5 a preferred provider that is not connected, or Shopify Shipping, is refused — never substituted', () => {
    expect(resolvePurchasingAuthority({ activeCarriers: ['shippo'], preference: 'sendcloud', shopifyShipping: SS }))
      .toMatchObject({ decision: 'refuse', code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
    expect(resolvePurchasingAuthority({ activeCarriers: ['shippo'], preference: 'shopify_shipping', shopifyShipping: SS }))
      .toMatchObject({ decision: 'refuse', code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
  });
  it('U6 nothing configured → not configured; unknown carrier rows are ignored', () => {
    expect(resolvePurchasingAuthority({ activeCarriers: ['postnord'], preference: null, shopifyShipping: SS }))
      .toMatchObject({ decision: 'refuse', code: 'LABEL_CARRIER_NOT_CONFIGURED' });
  });
});

describe('U7 shipping-rules preferred_provider', () => {
  it('accepts null and known providers, rejects anything else', () => {
    expect(parseShippingRules({ mappings: [] })).toMatchObject({ ok: true, rules: { preferred_provider: null } });
    expect(parseShippingRules({ mappings: [], preferred_provider: 'shipmondo' })).toMatchObject({ ok: true, rules: { preferred_provider: 'shipmondo' } });
    expect(parseShippingRules({ mappings: [], preferred_provider: 'nshift' })).toMatchObject({ ok: true, rules: { preferred_provider: 'nshift' } }); // attempt 10
    expect(parseShippingRules({ mappings: [], preferred_provider: 'postnord' })).toMatchObject({ ok: false });
  });
  it('a Shipmondo service rule selects its product code; provider rules are refused (Shipmondo has none)', () => {
    const rules = { allow_provider_rules: true, unmapped_action: 'provider_rules' as const, optimize: 'cheapest' as const,
      mappings: [{ match: { code: 'STD' }, action: 'service' as const, carrier_code: 'shipmondo', service_code: 'GLSDK_HD' }] };
    const prov = { carrierCode: 'shipmondo', ...shipmondoCarrierService.capabilities };
    const c = (code: string) => ({ commitment_kind: 'shipping' as const, method_type: 'SHIPPING', service_code: code, service_title: null, service_source: null });
    expect(selectLabelService({ commitment: c('STD'), rules, provider: prov })).toMatchObject({ decision: 'purchase', service: { kind: 'service', code: 'GLSDK_HD' } });
    expect(selectLabelService({ commitment: c('OTHER'), rules, provider: prov })).toMatchObject({ decision: 'refuse', code: 'PROVIDER_RULES_UNSUPPORTED' });
    expect(selectLabelService({ commitment: { ...c('STD'), method_type: 'PICKUP_POINT' }, rules, provider: prov }))
      .toMatchObject({ decision: 'refuse', code: 'DELIVERY_PICKUP_POINT_UNSUPPORTED' });
  });
});

const CREDS: CarrierCredentials = { publicKey: 'api-user', privateKey: 'api-key', apiToken: null, bookingAgreement: 'provider' };
const INPUT = {
  shopId: 1, lasyncroOrderId: '22222222-2222-2222-2222-222222222222', pickBatchId: null, recipientName: 'R',
  recipientPhone: '+4511111111', recipientState: null, address1: '1 Vej', address2: null, city: 'Aarhus', postalCode: '8000',
  countryCode: 'DK', orderNumber: '#1001', purchaseReference: 'attempt-s4',
  parcel: { weightGrams: 1234.5, lengthMm: 301, widthMm: 200, heightMm: 95 }, service: { kind: 'service', code: 'GLSDK_HD' },
  senderAddress: { name: 'S', street1: '2 Vej', street2: null, city: 'Odense', state: null, postalCode: '5000', countryCode: 'DK', phone: '+4522222222', email: null },
} as unknown as GenerateLabelInput;
const PDF = Buffer.from('%PDF-1.4 label').toString('base64');
const shipment = (over: Record<string, unknown> = {}) => ({ id: 77, pkg_no: '00057151270000000001', carrier_code: 'gls', price: '42.5',
  reference: 'attempt-s4', labels: [{ base64: PDF, file_format: 'pdf' }], ...over });
const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

describe('U8–U14 Shipmondo adapter', () => {
  let original: typeof global.fetch;
  let calls: Array<{ url: string; method: string; body: any; auth: string }>;
  const mock = (impl: (url: string, method: string) => any) => {
    calls = [];
    global.fetch = jest.fn(async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
      return impl(url, init.method ?? 'GET');
    }) as unknown as typeof global.fetch;
  };
  beforeEach(() => { original = global.fetch; });
  afterEach(() => { global.fetch = original; });
  const outcome = () => shipmondoCarrierService.generateLabel(INPUT, CREDS)
    .then((r) => ({ ok: r.trackingNumber, pdf: r.labelPdf?.toString('latin1').slice(0, 5) }), (e: any) => ({ outcome: e.outcome, manual: e.detail?.manual === true }));

  it('U8 one POST /shipments with reference, product code, grams, whole cm, both parties and Basic auth → stored PDF label', async () => {
    mock(() => respond(201, shipment()));
    expect(await outcome()).toEqual({ ok: '00057151270000000001', pdf: '%PDF-' });
    const c = calls[0];
    expect({ n: calls.length, url: c.url, auth: c.auth, ref: c.body.reference, product: c.body.product_code, fmt: c.body.label_format,
      parcel: c.body.parcels[0], parties: c.body.parties.map((p: any) => p.type) }).toEqual({
      n: 1, url: 'https://app.shipmondo.com/api/public/v3/shipments', auth: 'Basic ' + Buffer.from('api-user:api-key').toString('base64'),
      ref: 'attempt-s4', product: 'GLSDK_HD', fmt: 'a4_pdf', parcel: { quantity: 1, weight: 1235, length: 31, width: 20, height: 10 },
      parties: ['sender', 'receiver'] });
  });
  it('U9 missing measurement / provider rules / credentials / sender → definitive, no request', async () => {
    mock(() => respond(201, shipment()));
    for (const bad of [{ parcel: undefined }, { service: { kind: 'provider_rules' } }, { senderAddress: null }]) {
      await expect(shipmondoCarrierService.generateLabel({ ...INPUT, ...bad } as any, CREDS)).rejects.toMatchObject({ outcome: 'definitive' });
    }
    await expect(shipmondoCarrierService.generateLabel(INPUT, { ...CREDS, privateKey: null })).rejects.toMatchObject({ outcome: 'definitive' });
    expect(calls).toHaveLength(0);
  });
  it('U10 401 → definitive; 422 / 500 / network → uncertain (no repeat request)', async () => {
    mock(() => respond(401, {})); expect(await outcome()).toEqual({ outcome: 'definitive', manual: false });
    mock(() => respond(422, { error: 'x' })); expect(await outcome()).toEqual({ outcome: 'uncertain', manual: false }); expect(calls).toHaveLength(1);
    mock(() => respond(500, {})); expect(await outcome()).toEqual({ outcome: 'uncertain', manual: false });
    mock(() => { throw new Error('ECONNRESET'); }); expect(await outcome()).toEqual({ outcome: 'uncertain', manual: false });
  });
  it('U11 a created shipment without a label → uncertain + manual (reference spent)', async () => {
    mock(() => respond(201, shipment({ labels: [] })));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true });
  });
  it('U12 reconcile: one shipment for the reference + its label → found; only GET requests', async () => {
    mock((url) => respond(200, url.includes('/labels') ? [{ base64: PDF, file_format: 'pdf' }] : [shipment({ labels: undefined })]));
    const r = await shipmondoCarrierService.reconcileLabel!({ purchaseReference: 'attempt-s4', providerRateId: null, providerObjectId: null, attemptCreatedAt: new Date() }, CREDS);
    expect(r).toMatchObject({ status: 'found', providerObjectId: '77', result: { trackingNumber: '00057151270000000001' } });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
    expect(calls[0].url).toBe('https://app.shipmondo.com/api/public/v3/shipments?reference=attempt-s4');
  });
  it('U13 reconcile: nothing for the reference → not_found (never "not purchased"); duplicates are never auto-picked', async () => {
    mock(() => respond(200, [shipment({ reference: 'other' })]));
    expect(await shipmondoCarrierService.reconcileLabel!({ purchaseReference: 'attempt-s4', providerRateId: null, providerObjectId: null, attemptCreatedAt: new Date() }, CREDS))
      .toMatchObject({ status: 'not_found' });
    mock(() => respond(200, [shipment(), shipment({ id: 78 })]));
    expect(await shipmondoCarrierService.reconcileLabel!({ purchaseReference: 'attempt-s4', providerRateId: null, providerObjectId: null, attemptCreatedAt: new Date() }, CREDS))
      .toMatchObject({ status: 'not_found', detail: { duplicates: [77, 78] } });
  });
  it('U15 no explicit agreement choice → refused before any request (no unauthorized charge); own_agreement follows the choice', async () => {
    mock(() => respond(201, shipment()));
    expect(shipmondoCarrierService.preflight(INPUT, { ...CREDS, bookingAgreement: null })).toMatchObject({ code: 'LABEL_CARRIER_AGREEMENT_UNCONFIRMED' });
    await expect(shipmondoCarrierService.generateLabel(INPUT, { ...CREDS, bookingAgreement: undefined })).rejects.toMatchObject({ outcome: 'definitive' });
    expect(calls).toHaveLength(0);
    await shipmondoCarrierService.generateLabel(INPUT, CREDS);
    await shipmondoCarrierService.generateLabel(INPUT, { ...CREDS, bookingAgreement: 'own' });
    expect(calls.map((c) => c.body.own_agreement)).toEqual([false, true]);
  });
  it('U14 resolution evidence is unsupported (keeps re-purchase blocked)', async () => {
    expect(await shipmondoCarrierService.verifyResolutionEvidence({ kind: 'provider_refund', reference: 'x', attemptId: 'a', providerRateId: null, providerObjectId: null, trackingNumber: null }, CREDS))
      .toMatchObject({ status: 'unsupported' });
  });
});
