/**
 * SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 (attempt 5) — native Shopify Shipping, unit contract.
 * Mocked Admin GraphQL only (test seam); nothing reaches Shopify.
 *   SS1–SS8  adapter: request shape (2026-10, notifyCustomer=false, explicit rate, kg/cm), durable result id,
 *            PURCHASED / PENDING / PURCHASE_FAILED / userErrors / lost response, no request without prerequisites.
 *   SS9–SS11 lookup-only reconciliation by result id; no id → manual.
 *   SS12     read-only probe: granted write_orders scope and the single open fulfillment order.
 *   SS13–SS18 decision: Shopify Shipping only when confirmed + scope + single parcel + mapped service + one FO;
 *            otherwise fallback (default) or refusal (explicit preference); unknown never treated as eligible.
 *   SS19–SS20 rules: rate mapping format; one delivery option mapped for Shopify Shipping AND a fallback carrier.
 */
import {
  shopifyShippingCarrierService, setShopifyShippingGraphqlForTests, setShopifyShippingPollForTests,
  SHOPIFY_SHIPPING_API_VERSION, parseRateSelection,
} from 'api-src/services/wms/carriers/shopifyShipping.carrier.service';
import { decideShopifyShipping } from 'api-src/services/shipping/providerAuthority';
import { parseShippingRules, selectLabelService } from 'api-src/services/shipping/labelServiceSelection';
import type { GenerateLabelInput, CarrierCredentials } from 'api-src/services/wms/carriers/ICarrierProvider';

const CREDS: CarrierCredentials = { publicKey: null, privateKey: null, apiToken: null };
const FO = 'gid://shopify/FulfillmentOrder/111';
const RESULT = 'gid://shopify/ShippingLabelPurchaseResult/999';
const base = {
  shopId: 7, lasyncroOrderId: '22222222-2222-2222-2222-222222222222', pickBatchId: null, recipientName: 'R', recipientPhone: null,
  recipientState: null, address1: '1 St', address2: null, city: 'C', postalCode: '10001', countryCode: 'US', orderNumber: '1001',
  senderAddress: null, purchaseReference: 'attempt-ss', shopifyFulfillmentOrderId: FO,
  parcel: { weightGrams: 1250, tareWeightGrams: 180, lengthMm: 300, widthMm: 200, heightMm: 105 }, service: { kind: 'service', code: 'usps:usps_priority' },
};
const input = (over: Record<string, unknown> = {}) => ({ ...base, ...over }) as unknown as GenerateLabelInput;
const label = { id: 'gid://shopify/ShippingLabel/5', trackingInfo: { number: '9400TRK', company: 'USPS', url: 'https://t/9400TRK' },
  shippingDocuments: [{ documentType: 'LABEL', format: 'PDF', url: 'https://cdn.shopify.test/label.pdf' }] };
const node = (status: string, extra: Record<string, unknown> = {}) => ({ data: { node: { id: RESULT, status, done: status !== 'PENDING_PURCHASE',
  errors: [], shippingLabels: status === 'PURCHASED' ? [label] : [], ...extra } } });
const purchased = { data: { shippingLabelPurchase: { shippingLabelPurchaseResult: { id: RESULT, status: 'PENDING_PURCHASE' }, userErrors: [] } } };

let calls: Array<{ shopId: number; query: string; variables: any; apiVersion?: string }>;
const mock = (impl: (query: string, variables: any, n: number) => any) => {
  calls = [];
  setShopifyShippingGraphqlForTests(async (shopId, query, variables, apiVersion) => {
    calls.push({ shopId, query, variables, apiVersion });
    return impl(query, variables, calls.length);
  });
};
beforeAll(() => setShopifyShippingPollForTests({ intervalMs: 1, deadlineMs: 30 }));
afterAll(() => { setShopifyShippingGraphqlForTests(null); setShopifyShippingPollForTests(null); });
const isMutation = (q: string) => /shippingLabelPurchase\s*\(/.test(q);
const outcome = (i = input(), hooks: Record<string, any> = {}) => shopifyShippingCarrierService.generateLabel({ ...i, ...hooks } as any, CREDS)
  .then((r) => ({ ok: r.trackingNumber, labelUrl: r.labelUrl }), (e: any) => ({ outcome: e.outcome, manual: e.detail?.manual === true, id: e.detail?.providerObjectId ?? null }));

describe('SS1–SS8 Shopify Shipping purchase', () => {
  it('SS1 request: one mutation on Admin API 2026-10, explicit rate, kg/cm package, notifyCustomer=false; result id persisted before polling', async () => {
    const seen: string[] = [];
    mock((q) => (isMutation(q) ? purchased : node('PURCHASED')));
    const r = await outcome(input(), { onProviderObject: async ({ providerObjectId }: any) => { seen.push(`id:${providerObjectId}:${calls.length}`); } });
    expect(r).toEqual({ ok: '9400TRK', labelUrl: 'https://cdn.shopify.test/label.pdf' });
    expect(SHOPIFY_SHIPPING_API_VERSION).toBe('2026-10');
    expect(calls.every((c) => c.apiVersion === '2026-10' && c.shopId === 7)).toBe(true);
    const m = calls.filter((c) => isMutation(c.query));
    expect(m).toHaveLength(1);
    // Live 2026-10 introspection (attempt 7): the argument is `shippingLabelPurchase: ShippingLabelPurchaseInput!`, not `input`.
    expect(m[0].query).toMatch(/shippingLabelPurchase\(\s*shippingLabelPurchase:\s*\$input\s*\)/);
    expect(m[0].query).toMatch(/\$input:\s*ShippingLabelPurchaseInput!/);
    expect(m[0].query).not.toMatch(/shippingLabelPurchase\(\s*input:/);
    expect(m[0].variables.input).toEqual({
      fulfillmentOrderId: FO, shippingDatetime: expect.any(String), notifyCustomer: false,
      preferredRateSelection: { carrierCode: 'usps', serviceCode: 'usps_priority' },
      // Live 2026-10 schema: customPackage.weight = the EMPTY package; totalWeight = items + package (S3 parcel weight).
      totalWeight: { value: 1.25, unit: 'KILOGRAMS' },
      packageInfo: { customPackage: { type: 'BOX', weight: { value: 0.18, unit: 'KILOGRAMS' },
        dimensions: { length: 30, width: 20, height: 10.5, unit: 'CENTIMETERS' } } },
    });
    expect(Date.parse(m[0].variables.input.shippingDatetime)).toBeGreaterThan(Date.now());
    expect(seen).toEqual([`id:${RESULT}:1`]); // persisted right after the mutation, before the first poll
  });
  it('SS2 still PENDING_PURCHASE at the deadline → uncertain (not manual) carrying the result id', async () => {
    mock((q) => (isMutation(q) ? purchased : node('PENDING_PURCHASE')));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: false, id: RESULT });
  });
  it('SS3 PURCHASE_FAILED → definitive', async () => {
    mock((q) => (isMutation(q) ? purchased : node('PURCHASE_FAILED', { errors: [{ code: 'CARRIER_NOT_AVAILABLE', message: 'x' }] })));
    expect(await outcome()).toEqual({ outcome: 'definitive', manual: false, id: RESULT });
  });
  it('SS4 documented userErrors without a result → definitive, no polling', async () => {
    mock(() => ({ data: { shippingLabelPurchase: { shippingLabelPurchaseResult: null,
      userErrors: [{ field: ['input', 'preferredRateSelection'], code: 'RATES_NOT_FOUND', message: 'no rate' }] } } }));
    expect(await outcome()).toEqual({ outcome: 'definitive', manual: false, id: null });
    expect(calls).toHaveLength(1);
  });
  it('SS5 lost response (transport error / no result id / top-level errors) → uncertain + manual; never retried', async () => {
    mock(() => { throw new Error('socket hang up'); });
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true, id: null });
    expect(calls).toHaveLength(1);
    mock(() => ({ data: null, errors: [{ message: 'Internal error' }] }));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true, id: null });
    expect(calls).toHaveLength(1);
  });
  it('SS6 PURCHASED without a label document → uncertain + manual (never re-bought)', async () => {
    mock((q) => (isMutation(q) ? purchased : node('PURCHASED', { shippingLabels: [] })));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true, id: RESULT });
  });
  it('SS7 missing fulfillment order / measurement / mapped rate → definitive with no request', async () => {
    mock(() => purchased);
    for (const bad of [{ shopifyFulfillmentOrderId: null }, { parcel: undefined },
      { parcel: { weightGrams: 1250, lengthMm: 300, widthMm: 200, heightMm: 105 } }, // empty-package weight unknown
      { parcel: { weightGrams: 1250, tareWeightGrams: 1250, lengthMm: 300, widthMm: 200, heightMm: 105 } }, // tare ≥ total
      { service: { kind: 'provider_rules' } }, { service: { kind: 'service', code: 'priority' } }]) {
      expect(await outcome(input(bad))).toMatchObject({ outcome: 'definitive' });
    }
    expect(calls).toHaveLength(0);
  });
  it('SS8 a failure to persist the result id → uncertain + manual (purchase may exist)', async () => {
    mock((q) => (isMutation(q) ? purchased : node('PURCHASED')));
    expect(await outcome(input(), { onProviderObject: async () => { throw new Error('db down'); } }))
      .toEqual({ outcome: 'uncertain', manual: true, id: RESULT });
  });
});

describe('SS9–SS11 lookup-only reconciliation', () => {
  const rec = (providerObjectId: string | null) => shopifyShippingCarrierService.reconcileLabel!({ shopId: 7, purchaseReference: 'a',
    providerRateId: null, providerObjectId, attemptCreatedAt: new Date() } as any, CREDS);
  it('SS9 no result id → not_found (manual); no request', async () => {
    mock(() => node('PURCHASED'));
    expect(await rec(null)).toMatchObject({ status: 'not_found', detail: { reason: 'NO_RESULT_ID' } });
    expect(calls).toHaveLength(0);
  });
  it('SS10 PURCHASED → found; PENDING → pending; only read queries', async () => {
    mock(() => node('PURCHASED'));
    expect(await rec(RESULT)).toMatchObject({ status: 'found', providerObjectId: RESULT, result: { trackingNumber: '9400TRK' } });
    mock(() => node('PENDING_PURCHASE'));
    expect(await rec(RESULT)).toMatchObject({ status: 'pending' });
    expect(calls.some((c) => isMutation(c.query))).toBe(false);
  });
  it('SS11 PURCHASE_FAILED on lookup → not_found (a human resolves; never auto re-opened)', async () => {
    mock(() => node('PURCHASE_FAILED'));
    expect(await rec(RESULT)).toMatchObject({ status: 'not_found', detail: { status: 'PURCHASE_FAILED' } });
  });
});

describe('SS12 read-only probe', () => {
  const probeResp = (scopes: string[], fos: Array<{ id: string; status: string; methodType?: string }>) => ({ data: {
    currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) },
    order: { fulfillmentOrders: { nodes: fos.map((f) => ({ id: f.id, status: f.status, deliveryMethod: { methodType: f.methodType ?? 'SHIPPING' } })) } } } });
  it('reports the write_orders grant and the single OPEN shipping fulfillment order; never mutates', async () => {
    mock(() => probeResp(['read_orders', 'write_orders'], [{ id: FO, status: 'OPEN' }, { id: 'gid://shopify/FulfillmentOrder/2', status: 'CLOSED' }]));
    expect(await shopifyShippingCarrierService.probe(7, 'gid://shopify/Order/1')).toEqual({ scopeGranted: true, fulfillmentOrderId: FO, openFulfillmentOrders: 1 });
    mock(() => probeResp(['read_orders'], [{ id: FO, status: 'OPEN' }, { id: 'gid://shopify/FulfillmentOrder/2', status: 'OPEN' }]));
    expect(await shopifyShippingCarrierService.probe(7, 'gid://shopify/Order/1')).toEqual({ scopeGranted: false, fulfillmentOrderId: null, openFulfillmentOrders: 2 });
    expect(calls.some((c) => isMutation(c.query))).toBe(false);
  });
});

describe('SS13–SS18 Shopify Shipping decision', () => {
  const sel = { decision: 'purchase' as const, service: { kind: 'service' as const, code: 'usps:usps_priority' }, optimize: 'cheapest' as const, basis: 'mapping' as const, mapping_index: 0 };
  const probe = { scopeGranted: true, fulfillmentOrderId: FO, openFulfillmentOrders: 1 };
  const d = (over: Record<string, unknown> = {}) => decideShopifyShipping({ enabled: true, preference: null, confirmed: true, probe, parcelCount: 1, selection: sel, ...over } as any);
  it('SS13 confirmed + scope + one parcel + mapped service + one FO → use (default preference)', () => {
    expect(d()).toEqual({ kind: 'use', fulfillmentOrderId: FO, service: sel.service });
  });
  it('SS21 provider switch off → fallback before anything else; an explicit Shopify Shipping preference is refused', () => {
    expect(d({ enabled: false })).toEqual({ kind: 'fallback', reason: 'PROVIDER_DISABLED' });
    expect(d({ enabled: false, preference: 'shopify_shipping' })).toMatchObject({ kind: 'refuse', code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE', reason: 'PROVIDER_DISABLED' });
    expect(d({ enabled: undefined })).toEqual({ kind: 'fallback', reason: 'PROVIDER_DISABLED' }); // absent = off
  });
  it('SS22 SHOPIFY_SHIPPING_PURCHASE_ENABLED is strict: only "true" enables; independent of the global switch', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const g = require('api-src/services/wms/carriers/labelPurchaseGuard');
    expect(g.SHOPIFY_SHIPPING_PURCHASE_ENV).toBe('SHOPIFY_SHIPPING_PURCHASE_ENABLED');
    for (const v of [undefined, '', 'false', '1', 'TRUE', 'yes']) expect(g.isShopifyShippingPurchaseEnabled({ SHOPIFY_SHIPPING_PURCHASE_ENABLED: v, CARRIER_LABEL_PURCHASE_ENABLED: 'true' })).toBe(false);
    expect(g.isShopifyShippingPurchaseEnabled({ SHOPIFY_SHIPPING_PURCHASE_ENABLED: 'true' })).toBe(true);
  });
  it('SS14 not confirmed by the merchant → fallback (unknown eligibility never treated as confirmed)', () => {
    expect(d({ confirmed: false })).toMatchObject({ kind: 'fallback', reason: 'NOT_CONFIRMED' });
  });
  it('SS15 probe unavailable / scope missing / FO ambiguous → fallback', () => {
    expect(d({ probe: null })).toMatchObject({ kind: 'fallback', reason: 'ELIGIBILITY_UNKNOWN' });
    expect(d({ probe: { ...probe, scopeGranted: false } })).toMatchObject({ kind: 'fallback', reason: 'SCOPE_NOT_GRANTED' });
    expect(d({ probe: { scopeGranted: true, fulfillmentOrderId: null, openFulfillmentOrders: 2 } })).toMatchObject({ kind: 'fallback', reason: 'FULFILLMENT_ORDER_AMBIGUOUS' });
  });
  it('SS16 multi-parcel or unmapped service → fallback before purchase', () => {
    expect(d({ parcelCount: 2 })).toMatchObject({ kind: 'fallback', reason: 'MULTI_PARCEL_UNSUPPORTED' });
    expect(d({ selection: { decision: 'refuse', code: 'DELIVERY_SERVICE_UNMAPPED', message: 'x' } })).toMatchObject({ kind: 'fallback', reason: 'SERVICE_NOT_MAPPED' });
  });
  it('SS17 explicit Shopify Shipping preference that cannot be used → refused, never substituted', () => {
    expect(d({ preference: 'shopify_shipping', parcelCount: 2 })).toMatchObject({ kind: 'refuse', code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
    expect(d({ preference: 'shopify_shipping' })).toMatchObject({ kind: 'use' });
  });
  it('SS18 an explicit carrier preference never uses Shopify Shipping', () => {
    expect(d({ preference: 'shippo' })).toMatchObject({ kind: 'fallback', reason: 'OTHER_PROVIDER_PREFERRED' });
  });
});

describe('SS19–SS20 rate mapping', () => {
  it('SS19 a Shopify Shipping service code is "carrierCode:serviceCode"', () => {
    expect(parseRateSelection('usps:usps_priority')).toEqual({ carrierCode: 'usps', serviceCode: 'usps_priority' });
    expect(parseRateSelection('usps_priority')).toBeNull();
    expect(parseShippingRules({ mappings: [{ match: { code: 'STD' }, action: 'service', carrier_code: 'shopify_shipping', service_code: 'usps' }] }))
      .toMatchObject({ ok: false });
    expect(parseShippingRules({ preferred_provider: 'shopify_shipping', mappings: [{ match: { code: 'STD' }, action: 'service', carrier_code: 'shopify_shipping', service_code: 'usps:usps_priority' }] }))
      .toMatchObject({ ok: true });
  });
  it('SS20 one delivery option mapped for Shopify Shipping and for the fallback carrier: each provider gets its own service', () => {
    const rules = { allow_provider_rules: false, unmapped_action: 'refuse' as const, optimize: 'cheapest' as const, mappings: [
      { match: { code: 'STD' }, action: 'service' as const, carrier_code: 'shopify_shipping', service_code: 'usps:usps_priority' },
      { match: { code: 'STD' }, action: 'service' as const, carrier_code: 'shippo', service_code: 'usps_priority' }] };
    const c = { commitment_kind: 'shipping' as const, method_type: 'SHIPPING', service_code: 'STD', service_title: null, service_source: null };
    expect(selectLabelService({ commitment: c, rules, provider: { carrierCode: 'shopify_shipping', providerRules: false, serviceSelection: true } }))
      .toMatchObject({ decision: 'purchase', service: { code: 'usps:usps_priority' } });
    expect(selectLabelService({ commitment: c, rules, provider: { carrierCode: 'shippo', providerRules: false, serviceSelection: true } }))
      .toMatchObject({ decision: 'purchase', service: { code: 'usps_priority' } });
    // A mapping for ONLY another carrier is still a mismatch for the active one (S3 contract unchanged).
    expect(selectLabelService({ commitment: c, rules: { ...rules, mappings: [rules.mappings[1]] }, provider: { carrierCode: 'shopify_shipping', providerRules: false, serviceSelection: true } }))
      .toMatchObject({ decision: 'refuse', code: 'SHIPPING_RULE_CARRIER_MISMATCH' });
  });
});
