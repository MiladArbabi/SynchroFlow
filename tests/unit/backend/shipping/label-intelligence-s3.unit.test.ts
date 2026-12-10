/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 — pure contracts (no database, no network; fetch is mocked).
 *   M  measurement normalization and field presence (S3-3)
 *   C  delivery-commitment normalization (S3-1)
 *   S  service selection precedence and refusals (S3-2 / S3-4, ruling D2)
 *   A  adapters: no fabricated measurements, service-bound rate choice (S3-3 / S3-4)
 */
import {
  normalizeShopifyWeightToGrams, measurementFromGraphqlVariant, measurementFromInventoryItemWebhook,
} from 'api-src/services/shopify/shopifyMeasurement';
import { commitmentFromRestOrder, commitmentFromGraphqlSnapshot } from 'api-src/services/shipping/deliveryCommitment.service';
import { selectLabelService, parseShippingRules, type ShippingRules } from 'api-src/services/shipping/labelServiceSelection';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { sendcloudV3CarrierService } from 'api-src/services/wms/carriers/sendcloudV3.carrier.service';
import { sendcloudCarrierService } from 'api-src/services/wms/carriers/sendcloud.carrier.service';
import { CarrierPurchaseError } from 'api-src/services/wms/carriers/ICarrierProvider';

describe('M — Shopify measurement normalization', () => {
  it('M1 converts every Shopify WeightUnit to grams', () => {
    expect(normalizeShopifyWeightToGrams(1.2, 'KILOGRAMS')).toBe(1200);
    expect(normalizeShopifyWeightToGrams(250, 'GRAMS')).toBe(250);
    expect(normalizeShopifyWeightToGrams(8, 'OUNCES')).toBe(226.796);
    expect(normalizeShopifyWeightToGrams(2, 'POUNDS')).toBe(907.185);
    expect(normalizeShopifyWeightToGrams('0.5', 'lb')).toBe(226.796); // REST webhook spelling
  });
  it('M2 zero, negative, missing, non-numeric and unsupported units are unknown (null), never 0', () => {
    for (const [v, u] of [[0, 'GRAMS'], [-1, 'GRAMS'], [null, 'GRAMS'], ['abc', 'KILOGRAMS'], [5, 'STONE'], [5, undefined]] as const) {
      expect(normalizeShopifyWeightToGrams(v, u)).toBeNull();
    }
  });
  it('M3 a GraphQL variant without measurement keys (REST-normalized payload) carries nothing', () => {
    expect(measurementFromGraphqlVariant({ inventoryItem: { id: 'gid://shopify/InventoryItem/1' } })).toBeNull();
    expect(measurementFromGraphqlVariant({})).toBeNull();
  });
  it('M4 a GraphQL variant carries weight, requiresShipping and its source time', () => {
    expect(measurementFromGraphqlVariant({ inventoryItem: { id: 'x', updatedAt: '2026-12-01T10:00:00Z', requiresShipping: false,
      measurement: { weight: { value: 0, unit: 'GRAMS' } } } }))
      .toEqual({ weightG: null, requiresShipping: false, sourceUpdatedAt: '2026-12-01T10:00:00Z' });
  });
  it('M5 an inventory_items/update payload applies only the keys it carries', () => {
    expect(measurementFromInventoryItemWebhook({ id: 1, updated_at: '2026-12-01T10:00:00-05:00', requires_shipping: true }))
      .toEqual({ weightG: undefined, requiresShipping: true, sourceUpdatedAt: '2026-12-01T10:00:00-05:00' });
    expect(measurementFromInventoryItemWebhook({ id: 1, updated_at: '2026-12-01T10:00:00Z', weight_value: 1.5, weight_unit: 'kg' }))
      .toEqual({ weightG: 1500, requiresShipping: undefined, sourceUpdatedAt: '2026-12-01T10:00:00Z' });
    expect(measurementFromInventoryItemWebhook({ id: 1, updated_at: '2026-12-01T10:00:00Z', cost: '1.00' })).toBeNull();
  });
});

describe('C — delivery commitments', () => {
  it('C1 REST payload without shipping_lines is unknown (null), never "absent"', () => {
    expect(commitmentFromRestOrder({ id: 1 })).toBeNull();
  });
  it('C2 REST shipping line → shipping commitment; removed lines ignored; empty → absent', () => {
    const c = commitmentFromRestOrder({ shipping_lines: [
      { title: 'Old', code: 'OLD', is_removed: true },
      { title: 'PostNord Home', code: 'PN_HOME', source: 'shopify', carrier_identifier: null },
    ] })!;
    expect(c).toMatchObject({ commitment_kind: 'shipping', service_code: 'PN_HOME', service_title: 'PostNord Home', service_source: 'shopify' });
    expect(c.shipping_lines).toHaveLength(1);
    expect(commitmentFromRestOrder({ shipping_lines: [] })!.commitment_kind).toBe('absent');
  });
  const snap = (lines: any[], methods: any[], more = false) => ({
    shippingLines: { edges: lines.map((node) => ({ node })), pageInfo: { hasNextPage: false } },
    fulfillmentOrders: { edges: methods.map((deliveryMethod) => ({ node: { deliveryMethod } })), pageInfo: { hasNextPage: more } },
  });
  it('C3 snapshot: pickup / local delivery methods are non-shipping; conflicting methods are MIXED', () => {
    expect(commitmentFromGraphqlSnapshot(snap([{ title: 'Pickup', code: 'pickup' }], [{ methodType: 'PICK_UP' }]))!.commitment_kind).toBe('non_shipping');
    expect(commitmentFromGraphqlSnapshot(snap([], [{ methodType: 'LOCAL' }]))!.commitment_kind).toBe('non_shipping');
    const mixed = commitmentFromGraphqlSnapshot(snap([{ title: 'A', code: 'a' }], [{ methodType: 'SHIPPING' }, { methodType: 'PICK_UP' }]))!;
    expect(mixed.method_type).toBe('MIXED');
  });
  it('C4 a truncated snapshot connection proves nothing (unknown)', () => {
    expect(commitmentFromGraphqlSnapshot(snap([], [], true))).toBeNull();
    expect(commitmentFromGraphqlSnapshot({})).toBeNull();
  });
});

describe('S — service selection (D2)', () => {
  const shipping = { commitment_kind: 'shipping' as const, method_type: 'SHIPPING', service_code: 'PN_HOME', service_title: 'PostNord Home', service_source: 'shopify' };
  const shippo = { carrierCode: 'shippo', providerRules: false, serviceSelection: true };
  const sendcloud = { carrierCode: 'sendcloud', providerRules: true, serviceSelection: true };
  const rules = (over: Partial<ShippingRules> = {}): ShippingRules => ({ allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest', mappings: [], ...over });

  it('S1 unknown, absent and ambiguous commitments are refused; non-shipping needs no label', () => {
    expect(selectLabelService({ commitment: null, rules: rules(), provider: shippo })).toMatchObject({ decision: 'refuse', code: 'DELIVERY_COMMITMENT_UNKNOWN' });
    expect(selectLabelService({ commitment: { ...shipping, commitment_kind: 'absent' }, rules: rules(), provider: shippo })).toMatchObject({ code: 'DELIVERY_COMMITMENT_ABSENT' });
    expect(selectLabelService({ commitment: { ...shipping, method_type: 'MIXED' }, rules: rules(), provider: shippo })).toMatchObject({ code: 'DELIVERY_COMMITMENT_AMBIGUOUS' });
    expect(selectLabelService({ commitment: { ...shipping, commitment_kind: 'non_shipping' }, rules: null, provider: shippo })).toMatchObject({ decision: 'no_label' });
  });
  it('S2 a mapped service is bought exactly; optimization is passed through, never a different service', () => {
    const r = rules({ optimize: 'fastest', mappings: [{ match: { code: 'pn_home' }, action: 'service', carrier_code: 'shippo', service_code: 'postnord_home' }] });
    expect(selectLabelService({ commitment: shipping, rules: r, provider: shippo }))
      .toEqual({ decision: 'purchase', service: { kind: 'service', code: 'postnord_home' }, optimize: 'fastest', basis: 'mapping', mapping_index: 0 });
  });
  it('S3 unmapped → refused unless provider rules are explicitly authorized AND supported', () => {
    expect(selectLabelService({ commitment: shipping, rules: rules(), provider: sendcloud })).toMatchObject({ code: 'DELIVERY_SERVICE_UNMAPPED' });
    const auth = rules({ allow_provider_rules: true, unmapped_action: 'provider_rules' });
    expect(selectLabelService({ commitment: shipping, rules: auth, provider: sendcloud })).toMatchObject({ decision: 'purchase', service: { kind: 'provider_rules' } });
    expect(selectLabelService({ commitment: shipping, rules: auth, provider: shippo })).toMatchObject({ code: 'PROVIDER_RULES_UNSUPPORTED' });
  });
  it('S4 conflicting rules, another carrier\'s service and unauthorized provider rules are refused', () => {
    const conflict = rules({ mappings: [
      { match: { code: 'PN_HOME' }, action: 'no_label' },
      { match: { title: 'postnord home' }, action: 'service', carrier_code: 'shippo', service_code: 'x' },
    ] });
    expect(selectLabelService({ commitment: shipping, rules: conflict, provider: shippo })).toMatchObject({ code: 'SHIPPING_RULE_AMBIGUOUS' });
    const other = rules({ mappings: [{ match: { code: 'PN_HOME' }, action: 'service', carrier_code: 'sendcloud', service_code: 'x' }] });
    expect(selectLabelService({ commitment: shipping, rules: other, provider: shippo })).toMatchObject({ code: 'SHIPPING_RULE_CARRIER_MISMATCH' });
    const pr = rules({ mappings: [{ match: { code: 'PN_HOME' }, action: 'provider_rules' }] });
    expect(selectLabelService({ commitment: shipping, rules: pr, provider: sendcloud })).toMatchObject({ code: 'PROVIDER_RULES_NOT_AUTHORIZED' });
  });
  it('S5 merchant input validation refuses incomplete or unauthorized rules', () => {
    expect(parseShippingRules({ mappings: [{ match: {}, action: 'no_label' }] }).ok).toBe(false);
    expect(parseShippingRules({ mappings: [{ match: { code: 'a' }, action: 'service' }] }).ok).toBe(false);
    expect(parseShippingRules({ unmapped_action: 'provider_rules' }).ok).toBe(false);
    expect(parseShippingRules({ mappings: [{ match: { code: 'a' }, action: 'provider_rules' }] }).ok).toBe(false);
    expect(parseShippingRules({ allow_provider_rules: true, mappings: [{ match: { code: 'a' }, action: 'provider_rules' }] }).ok).toBe(true);
  });
});

describe('A — adapters never assume measurements', () => {
  const base = {
    shopId: 1, lasyncroOrderId: '11111111-1111-1111-1111-111111111111', pickBatchId: null, recipientName: 'R', recipientPhone: '+46700000000',
    recipientState: null, address1: '1 St', address2: null, city: 'C', postalCode: '11122', countryCode: 'SE', orderNumber: 'S3',
    purchaseReference: 'attempt-s3',
    senderAddress: { name: 'S', street1: '1 S', street2: null, city: 'S', state: null, postalCode: '11122', countryCode: 'SE', phone: '+46700000001', email: 's@example.com' },
  };
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch' as any); });
  afterEach(() => fetchSpy.mockRestore());

  it('A1 Shippo, Sendcloud v3 and v2 refuse definitively without a parcel measurement — no request is sent', async () => {
    for (const [svc, cred] of [
      [shippoCarrierService, { apiToken: 't', publicKey: null, privateKey: null }],
      [sendcloudV3CarrierService, { apiToken: null, publicKey: 'p', privateKey: 'k' }],
      [sendcloudCarrierService, { apiToken: null, publicKey: 'p', privateKey: 'k' }],
    ] as const) {
      const err = await (svc as any).generateLabel({ ...base, service: { kind: 'service', code: 'x' } }, cred).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(CarrierPurchaseError);
      expect((err as CarrierPurchaseError).outcome).toBe('definitive');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('A2 Shippo sends the real parcel and buys only a rate of the selected service (fastest within it)', async () => {
    const bodies: any[] = [];
    fetchSpy.mockImplementation(async (url: any, init: any) => {
      bodies.push({ url: String(url), body: JSON.parse(init.body) });
      if (String(url).endsWith('/shipments/')) {
        return new Response(JSON.stringify({ rates: [
          { object_id: 'cheap_other', amount: '1.00', servicelevel: { token: 'other_service' }, estimated_days: 1 },
          { object_id: 'slow', amount: '5.00', servicelevel: { token: 'pn_home' }, estimated_days: 4 },
          { object_id: 'fast', amount: '9.00', servicelevel: { token: 'pn_home' }, estimated_days: 1 },
        ] }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'SUCCESS', tracking_number: 'T1', label_url: 'https://l/1.pdf', object_id: 'tx' }), { status: 201 });
    });
    await shippoCarrierService.generateLabel({ ...base, parcel: { weightGrams: 1234, lengthMm: 305, widthMm: 200, heightMm: 99 },
      service: { kind: 'service', code: 'pn_home' }, optimize: 'fastest' } as any, { apiToken: 't', publicKey: null, privateKey: null });
    expect(bodies[0].body.parcels[0]).toEqual({ length: '30.5', width: '20.0', height: '9.9', distance_unit: 'cm', weight: '1.234', mass_unit: 'kg' });
    expect(bodies[1].body.rate).toBe('fast');
  });

  it('A3 Shippo refuses (definitive, nothing bought) when the selected service is not offered', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ rates: [{ object_id: 'r', amount: '1.00', servicelevel: { token: 'other' } }] }), { status: 200 }));
    const err: any = await shippoCarrierService.generateLabel({ ...base, parcel: { weightGrams: 10, lengthMm: 10, widthMm: 10, heightMm: 10 },
      service: { kind: 'service', code: 'pn_home' } } as any, { apiToken: 't', publicKey: null, privateKey: null }).then(() => null, (e) => e);
    expect(err.outcome).toBe('definitive');
    expect(fetchSpy).toHaveBeenCalledTimes(1); // shipment/rates only; no transaction
  });

  it('A4 Sendcloud v3 sends weight, dimensions and the explicit service; provider rules omit ship_with', async () => {
    const bodies: any[] = [];
    fetchSpy.mockImplementation(async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ data: { id: 's', parcels: [{ id: 1, status: { code: 'READY_TO_SEND' }, tracking_number: 'T',
        documents: [{ type: 'label', link: 'https://panel.sendcloud.sc/l' }] }] } }), { status: 201 });
    });
    const cred = { apiToken: null, publicKey: 'p', privateKey: 'k' };
    const parcel = { weightGrams: 800, lengthMm: 250, widthMm: 150, heightMm: 50 };
    await sendcloudV3CarrierService.generateLabel({ ...base, parcel, service: { kind: 'service', code: 'postnord:home' } } as any, cred);
    await sendcloudV3CarrierService.generateLabel({ ...base, parcel, service: { kind: 'provider_rules' } } as any, cred);
    expect(bodies[0].parcels[0]).toEqual({ weight: { value: '0.800', unit: 'kg' }, dimensions: { length: '25.0', width: '15.0', height: '5.0', unit: 'cm' } });
    expect(bodies[0].ship_with).toEqual({ type: 'shipping_option_code', properties: { shipping_option_code: 'postnord:home' } });
    expect(bodies[1].ship_with).toBeUndefined();
  });
});
