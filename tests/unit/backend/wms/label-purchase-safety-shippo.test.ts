/**
 * SF-PACK-B2-1-LABEL-SAFETY-IMPLEMENT-003 — LB4 (Shippo adapter, mocked fetch; never reaches Shippo).
 * RED on the pre-0236 adapter: a failed-looking or non-SUCCESS transaction response made it purchase the NEXT
 * rate in the same call (two paid requests). The corrected adapter purchases exactly one rate per attempt and
 * classifies every unconfirmed outcome as uncertain.
 */
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import type { GenerateLabelInput, CarrierCredentials } from 'api-src/services/wms/carriers/ICarrierProvider';

const CREDENTIALS: CarrierCredentials = { apiToken: 'shippo-unit-lb4', publicKey: null, privateKey: null };
const INPUT = {
  shopId: 1, lasyncroOrderId: '11111111-1111-1111-1111-111111111111', pickBatchId: null,
  recipientName: 'R', recipientPhone: '+15555550100', recipientState: 'CA', address1: '1 St', address2: null,
  city: 'C', postalCode: '90210', countryCode: 'US', weightGrams: 500, orderNumber: 'LB4',
  // S3: a purchase carries the parcel's reliable measurement and the selected service (no defaults).
  parcel: { weightGrams: 500, lengthMm: 200, widthMm: 150, heightMm: 100 }, service: { kind: 'service', code: 'usps_priority' },
  senderAddress: { name: 'S', street1: '1 S', street2: null, city: 'S', state: 'NY', postalCode: '10001', countryCode: 'US', phone: '+15555550101', email: 's@example.com' },
} as GenerateLabelInput;
const RATES = { rates: [
  { object_id: 'rate_cheap', amount: '5.00', currency: 'USD', provider: 'USPS', carrier_account: 'ca_1', servicelevel: { token: 'usps_priority' } },
  { object_id: 'rate_next', amount: '7.00', currency: 'USD', provider: 'UPS', carrier_account: 'ca_2', servicelevel: { token: 'usps_priority' } },
] };

function fakeFetch(firstTransaction: () => any) {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  let txCount = 0;
  const fn = jest.fn(async (url: string, init: any = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/shipments/') && method === 'POST') return { ok: true, status: 201, json: async () => RATES };
    if (url.endsWith('/transactions/') && method === 'POST') {
      txCount += 1;
      if (txCount === 1) return firstTransaction();
      return { ok: true, status: 201, json: async () => ({ status: 'SUCCESS', object_id: 'tx_second', tracking_number: 'TRK-SECOND', label_url: 'https://l/2.pdf' }) };
    }
    if (url.includes('/transactions/?rate=') && method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ results: [{ object_id: 'tx_1', status: 'SUCCESS', metadata: 'attempt-lb4', tracking_number: 'TRK-FOUND', label_url: 'https://l/f.pdf' }] }) };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  return { fn, calls, purchases: () => calls.filter((c) => c.url.endsWith('/transactions/') && c.method === 'POST') };
}

describe('LB4 — Shippo: one paid purchase per attempt; unconfirmed outcomes are uncertain', () => {
  let original: typeof global.fetch;
  beforeEach(() => { original = global.fetch; });
  afterEach(() => { global.fetch = original; });

  const cases: Array<[string, () => any]> = [
    ['HTTP 500 after the charge', () => ({ ok: false, status: 500, text: async () => 'upstream error' })],
    ['status QUEUED', () => ({ ok: true, status: 201, json: async () => ({ status: 'QUEUED', object_id: 'tx_q' }) })],
    ['status ERROR', () => ({ ok: true, status: 201, json: async () => ({ status: 'ERROR', object_id: 'tx_e', messages: [{ text: 'x' }] }) })],
    ['network timeout', () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); }],
  ];
  it.each(cases)('%s → no second rate is purchased; the outcome is uncertain', async (_name, first) => {
    const f = fakeFetch(first);
    global.fetch = f.fn as unknown as typeof global.fetch;
    const err: any = await shippoCarrierService.generateLabel({ ...INPUT, purchaseReference: 'attempt-lb4' } as any, CREDENTIALS).then(() => null, (e) => e);
    expect({ purchases: f.purchases().length, rates: f.purchases().map((c) => c.body.rate), failed: err !== null, outcome: err?.outcome })
      .toEqual({ purchases: 1, rates: ['rate_cheap'], failed: true, outcome: 'uncertain' });
  });

  it('sends the attempt id as metadata, records the rate before the paid request, and reconciles by lookup only', async () => {
    const f = fakeFetch(() => ({ ok: true, status: 201, json: async () => ({ status: 'SUCCESS', object_id: 'tx_1', tracking_number: 'TRK-1', label_url: 'https://l/1.pdf' }) }));
    global.fetch = f.fn as unknown as typeof global.fetch;
    const order: string[] = [];
    const onBeforePurchase = jest.fn(async ({ providerRateId }: { providerRateId: string }) => { order.push(`record:${providerRateId}:${f.purchases().length}`); });
    const result = await shippoCarrierService.generateLabel({ ...INPUT, purchaseReference: 'attempt-lb4', onBeforePurchase } as any, CREDENTIALS);
    expect({ tracking: result.trackingNumber, metadata: f.purchases()[0].body.metadata, recorded: order }).toEqual({
      tracking: 'TRK-1', metadata: 'attempt-lb4', recorded: ['record:rate_cheap:0'],
    });
    const lookup = await (shippoCarrierService as any).reconcileLabel(
      { purchaseReference: 'attempt-lb4', providerRateId: 'rate_cheap', providerObjectId: null, attemptCreatedAt: new Date() }, CREDENTIALS);
    expect({ status: lookup.status, tracking: lookup.result?.trackingNumber, purchasesAfterLookup: f.purchases().length })
      .toEqual({ status: 'found', tracking: 'TRK-FOUND', purchasesAfterLookup: 1 });
  });

  it('a failure while recording the rate stops before any paid request (definitive)', async () => {
    const f = fakeFetch(() => ({ ok: true, status: 201, json: async () => ({ status: 'SUCCESS' }) }));
    global.fetch = f.fn as unknown as typeof global.fetch;
    const err: any = await shippoCarrierService.generateLabel(
      { ...INPUT, purchaseReference: 'a', onBeforePurchase: async () => { throw new Error('db down'); } } as any, CREDENTIALS).then(() => null, (e) => e);
    expect({ purchases: f.purchases().length, outcome: err?.outcome }).toEqual({ purchases: 0, outcome: 'definitive' });
  });
});

/**
 * SF-PACK-B2-1-LABEL-SAFETY-CORRECTION-005 (D3/D7) — evidence verification and preflight (mocked fetch).
 * A void is accepted only when Shippo's own refund object says SUCCESS for a transaction that belongs to the
 * attempt (recorded object id, recorded rate, or the recorded tracking number). Anything else is not confirmed.
 * "No label was bought" has no authoritative Shippo signal (contract §3, U3) → unsupported, no request.
 */
describe('CORRECTION-005 — Shippo resolution evidence and preflight', () => {
  let original: typeof global.fetch;
  beforeEach(() => { original = global.fetch; });
  afterEach(() => { global.fetch = original; });
  const ATTEMPT = { attemptId: 'attempt-005', providerRateId: 'rate_005', providerObjectId: null as string | null, trackingNumber: null as string | null };
  const routes = (refund: any, tx: any) => {
    const urls: string[] = [];
    global.fetch = jest.fn(async (url: string, init: any = {}) => {
      urls.push(`${init.method ?? 'GET'} ${url}`);
      if (url.includes('/refunds/')) return refund === null ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => refund };
      if (url.includes('/transactions/tx_')) return { ok: true, status: 200, json: async () => tx };
      throw new Error(`unexpected ${url}`);
    }) as any;
    return urls;
  };
  const verify = (kind: string, reference: string, attempt = ATTEMPT) =>
    (shippoCarrierService as any).verifyResolutionEvidence({ kind, reference, ...attempt }, CREDENTIALS);

  it('refund SUCCESS for the attempt\'s own transaction (by rate) → confirmed; only GET requests', async () => {
    const urls = routes({ object_id: 'rf_1', status: 'SUCCESS', transaction: 'tx_1' }, { object_id: 'tx_1', rate: 'rate_005', metadata: 'attempt-005' });
    expect(await verify('provider_refund', 'rf_1')).toEqual({ status: 'confirmed', detail: { refundId: 'rf_1', refundStatus: 'SUCCESS', transaction: 'tx_1', matchedBy: 'rate' } });
    expect(urls.every((u) => u.startsWith('GET '))).toBe(true);
  });
  it('refund SUCCESS matched by recorded object id or tracking number → confirmed', async () => {
    routes({ object_id: 'rf_2', status: 'SUCCESS', transaction: 'tx_2' }, { object_id: 'tx_2', rate: 'rate_x', tracking_number: 'TRK-2', metadata: '' });
    expect((await verify('provider_refund', 'rf_2', { ...ATTEMPT, providerObjectId: 'tx_2' })).status).toBe('confirmed');
    expect((await verify('provider_refund', 'rf_2', { ...ATTEMPT, providerRateId: null, trackingNumber: 'TRK-2' })).status).toBe('confirmed');
  });
  it.each([
    ['refund still QUEUED', { object_id: 'rf', status: 'QUEUED', transaction: 'tx_3' }, { object_id: 'tx_3', rate: 'rate_005' }],
    ['refund ERROR', { object_id: 'rf', status: 'ERROR', transaction: 'tx_3' }, { object_id: 'tx_3', rate: 'rate_005' }],
    ['refund of another transaction', { object_id: 'rf', status: 'SUCCESS', transaction: 'tx_3' }, { object_id: 'tx_3', rate: 'rate_other', metadata: '' }],
    ['transaction tagged for another attempt', { object_id: 'rf', status: 'SUCCESS', transaction: 'tx_3' }, { object_id: 'tx_3', rate: 'rate_005', metadata: 'attempt-other' }],
    ['unknown refund id', null, null],
  ])('%s → not_confirmed', async (_n, refund, tx) => {
    routes(refund, tx);
    expect((await verify('provider_refund', 'rf_x')).status).toBe('not_confirmed');
  });
  it('provider_no_label / cancellation → unsupported without any request; lookup failure throws (stays blocked)', async () => {
    const urls = routes(null, null);
    expect(await verify('provider_no_label', 'x')).toEqual({ status: 'unsupported', detail: { kind: 'provider_no_label' } });
    expect((await verify('provider_cancellation', 'x')).status).toBe('unsupported');
    expect(urls).toEqual([]);
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })) as any;
    await expect(verify('provider_refund', 'rf_503')).rejects.toThrow(/503/);
  });
  it('preflight: missing token, sender or recipient phone → specific 422 codes, before any request', () => {
    const pf = (i: any, c: any = CREDENTIALS) => (shippoCarrierService as any).preflight(i, c)?.code ?? null;
    expect([pf(INPUT, { ...CREDENTIALS, apiToken: null }), pf({ ...INPUT, senderAddress: null }), pf({ ...INPUT, recipientPhone: null }), pf(INPUT)])
      .toEqual(['LABEL_CARRIER_CREDENTIALS_MISSING', 'LABEL_SENDER_ADDRESS_MISSING', 'LABEL_RECIPIENT_PHONE_MISSING', null]);
  });
});
