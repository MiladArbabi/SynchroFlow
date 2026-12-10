/**
 * SF-PACK-B2-1-LABEL-SAFETY-IMPLEMENT-003 — LB7/LB8 (Sendcloud v3 adapter, mocked fetch; never reaches Sendcloud).
 * Response shapes follow the official v3 documentation for POST /shipments/announce-with-shipping-rules and
 * GET /shipments?external_reference_id=. Live behaviour of these responses is an open provider-verification item.
 */
import { sendcloudV3CarrierService } from 'api-src/services/wms/carriers/sendcloudV3.carrier.service';
import type { GenerateLabelInput, CarrierCredentials } from 'api-src/services/wms/carriers/ICarrierProvider';

const CREDS: CarrierCredentials = { publicKey: 'pk-unit', privateKey: 'sk-unit', apiToken: null };
const INPUT = {
  shopId: 1, lasyncroOrderId: '22222222-2222-2222-2222-222222222222', pickBatchId: null, recipientName: 'R',
  recipientPhone: null, recipientState: null, address1: '1 St', address2: null, city: 'C', postalCode: '1000AA',
  countryCode: 'NL', weightGrams: 1200, orderNumber: 'LB7', purchaseReference: 'attempt-lb7',
  // S3: a purchase carries the parcel's reliable measurement and the selected service (no defaults).
  parcel: { weightGrams: 1200, lengthMm: 300, widthMm: 200, heightMm: 100 }, service: { kind: 'provider_rules' },
  senderAddress: { name: 'S', street1: '1 S', street2: null, city: 'S', state: null, postalCode: '1000BB', countryCode: 'NL', phone: '+31600000000', email: null },
} as unknown as GenerateLabelInput;
const shipment = (code: string, withLabel: boolean, errors: unknown[] = []) => ({
  id: 'shp-1', carrier: { name: 'PostNL' }, errors,
  parcels: [{ id: 383707309, status: { code }, tracking_number: withLabel ? '3SYZXG8498635' : null, tracking_url: withLabel ? 'https://t/x' : null,
    documents: withLabel ? [{ type: 'label', size: 'a6', link: 'https://panel.sendcloud.sc/api/v3/parcels/383707309/documents/label' }] : [] }],
});
const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

describe('LB7/LB8 — Sendcloud v3 purchase classification and lookup-only reconciliation', () => {
  let original: typeof global.fetch;
  let calls: Array<{ url: string; method: string; body: any }>;
  const mock = (impl: (url: string, method: string) => any) => {
    calls = [];
    global.fetch = jest.fn(async (url: string, init: any = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
      return impl(url, method);
    }) as unknown as typeof global.fetch;
  };
  beforeEach(() => { original = global.fetch; });
  afterEach(() => { global.fetch = original; });
  const outcome = async () => sendcloudV3CarrierService.generateLabel(INPUT, CREDS).then((r) => ({ ok: r.trackingNumber }), (e: any) => ({ outcome: e.outcome, manual: e.detail?.manual === true }));

  it('201 with an announced parcel and a label → purchased; one request to announce-with-shipping-rules with the reference', async () => {
    mock(() => respond(201, { data: shipment('READY_TO_SEND', true) }));
    expect(await outcome()).toEqual({ ok: '3SYZXG8498635' });
    expect({ n: calls.length, url: calls[0].url, ref: calls[0].body.external_reference_id, order: calls[0].body.order_number, from: calls[0].body.from_address.address_line_1 })
      .toEqual({ n: 1, url: 'https://panel.sendcloud.sc/api/v3/shipments/announce-with-shipping-rules', ref: 'attempt-lb7', order: 'LB7', from: '1 S' });
  });
  it('LB7 409 (reference already used) returns the existing shipment → treated as found, no new shipment', async () => {
    mock(() => respond(409, { data: shipment('READY_TO_SEND', true) }));
    expect(await outcome()).toEqual({ ok: '3SYZXG8498635' });
    expect(calls).toHaveLength(1);
  });
  it('LB8 201 with ANNOUNCEMENT_FAILED / errors → manual reconciliation (shipment exists, reference spent)', async () => {
    mock(() => respond(201, { data: shipment('ANNOUNCEMENT_FAILED', false, [{ status: '500', code: 'parcel_announcement_error' }]) }));
    expect(await outcome()).toEqual({ outcome: 'uncertain', manual: true });
  });
  it('400 validation, 500 and timeouts are uncertain (no documented guarantee that nothing was created)', async () => {
    for (const impl of [() => respond(400, { errors: [{ code: 'required' }] }), () => respond(500, {}), () => { throw new Error('aborted'); }]) {
      mock(impl);
      expect(await outcome()).toEqual({ outcome: 'uncertain', manual: false });
    }
  });
  it('missing sender address or credentials is refused before any request (definitive)', async () => {
    mock(() => respond(201, {}));
    const noSender = await sendcloudV3CarrierService.generateLabel({ ...INPUT, senderAddress: null } as any, CREDS).catch((e: any) => e.outcome);
    const noCreds = await sendcloudV3CarrierService.generateLabel(INPUT, { publicKey: null, privateKey: null, apiToken: null }).catch((e: any) => e.outcome);
    expect({ noSender, noCreds, requests: calls.length }).toEqual({ noSender: 'definitive', noCreds: 'definitive', requests: 0 });
  });
  it('reconcile: found / no shipment / shipment without label — never purchases', async () => {
    const ref = { purchaseReference: 'attempt-lb7', providerRateId: null, providerObjectId: null, attemptCreatedAt: new Date() };
    mock(() => respond(200, { data: [shipment('READY_TO_SEND', true)] }));
    const found = await sendcloudV3CarrierService.reconcileLabel(ref, CREDS);
    const foundUrl = calls[0].url;
    mock(() => respond(200, { data: [] }));
    const none = await sendcloudV3CarrierService.reconcileLabel(ref, CREDS);
    mock(() => respond(200, { data: [shipment('ANNOUNCEMENT_FAILED', false, [{ code: 'parcel_announcement_error' }])] }));
    const noLabel = await sendcloudV3CarrierService.reconcileLabel(ref, CREDS);
    expect({ found: found.status, foundUrl, none: none.status, noLabel: noLabel.status, methods: calls.map((c) => c.method) }).toEqual({
      found: 'found', foundUrl: 'https://panel.sendcloud.sc/api/v3/shipments?external_reference_id=attempt-lb7',
      none: 'not_found', noLabel: 'not_found', methods: ['GET'],
    });
  });
});

describe('CORRECTION-005 — Sendcloud v3 resolution evidence and preflight', () => {
  it('no evidence kind is verifiable yet (cancel/refund status semantics unverified, P1) → unsupported, no request', async () => {
    const original = global.fetch; const f = jest.fn(); global.fetch = f as any;
    try {
      for (const kind of ['provider_refund', 'provider_cancellation', 'provider_no_label']) {
        expect(await (sendcloudV3CarrierService as any).verifyResolutionEvidence({ kind, reference: 'r', attemptId: 'a', providerRateId: null, providerObjectId: 'shp-1', trackingNumber: null }, CREDS))
          .toEqual({ status: 'unsupported', detail: { kind } });
      }
      expect(f).not.toHaveBeenCalled();
    } finally { global.fetch = original; }
  });
  it('preflight: missing keys or sender → 422 codes; phone is optional for v3', () => {
    const pf = (i: any, c: any = CREDS) => (sendcloudV3CarrierService as any).preflight(i, c)?.code ?? null;
    expect([pf(INPUT, { ...CREDS, privateKey: null }), pf({ ...INPUT, senderAddress: null }), pf({ ...INPUT, recipientPhone: null })])
      .toEqual(['LABEL_CARRIER_CREDENTIALS_MISSING', 'LABEL_SENDER_ADDRESS_MISSING', null]);
  });
});
