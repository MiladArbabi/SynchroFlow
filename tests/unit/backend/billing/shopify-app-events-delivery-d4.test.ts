// D4 R4 — the request LaSyncro sends to Shopify App Events. axios is the external boundary; no request leaves the test.
const mockPost = jest.fn();
jest.mock('axios', () => {
  const isAxiosError = (error: any) => error?.isAxiosError === true;
  return { __esModule: true, default: { post: (...args: unknown[]) => mockPost(...args), isAxiosError }, isAxiosError };
});
jest.mock('@lasyncro/backend-core/db.js', () => ({ withTenant: jest.fn() }));

const input = {
  shopId: 7, shopGid: 'gid://shopify/Shop/77', overageUnits: 1, idempotencyKey: 'ov_7_abc',
  occurredAt: '2027-01-10T08:00:00.000Z',
};
const token = { status: 200, data: { access_token: 't1', scope: 'write_global_api_app_events', expires_in: 3600 } };
const failure = (status?: number) => Object.assign(new Error(`HTTP ${status ?? 'timeout'}`), {
  isAxiosError: true, ...(status ? { response: { status } } : {}),
});
const isToken = (url: string) => url.endsWith('/auth/access_token');
const events = () => mockPost.mock.calls.filter(([url]) => !isToken(url));

describe('D4 R4 — Shopify App Events delivery', () => {
  const saved = { ...process.env };
  let deliver: (value: typeof input) => Promise<void>;
  beforeEach(async () => {
    jest.resetModules();
    mockPost.mockReset();
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    process.env.SHOPIFY_APP_EVENTS_CLIENT_ID = 'id';
    process.env.SHOPIFY_APP_EVENTS_CLIENT_SECRET = 'test-secret';
    process.env.SHOPIFY_APP_EVENTS_METER_HANDLE = 'shipped-order';
    deliver = (await import('api-src/api/billing/shopify.events.service')).deliverShopifyOverageEvent;
  });
  afterEach(() => { jest.restoreAllMocks(); });
  afterAll(() => { process.env = saved; });

  const respond = (...results: Array<{ status: number } | Error>) => mockPost.mockImplementation(async (url: string) => {
    if (isToken(url)) return token;
    const next = results.shift();
    if (!next || next instanceof Error) throw next ?? new Error('UNEXPECTED_EVENT_REQUEST');
    return next;
  });

  it('202: sends one event with the original order time, shop, meter and key', async () => {
    respond({ status: 202 });
    await deliver(input);
    expect(events()).toHaveLength(1);
    expect(events()[0][1]).toEqual({
      shop_id: input.shopGid, event_handle: 'shipped-order', timestamp: input.occurredAt,
      idempotency_key: input.idempotencyKey, attributes: { value: 1 },
    });
  });

  it('401: renews the token once and repeats the same key', async () => {
    respond(failure(401), { status: 202 });
    await deliver(input);
    expect(events().map(([, body]) => body.idempotency_key)).toEqual([input.idempotencyKey, input.idempotencyKey]);
    expect(mockPost.mock.calls.filter(([url]) => isToken(url))).toHaveLength(2);
  });

  it('a second 401 fails without a third request', async () => {
    respond(failure(401), failure(401));
    await expect(deliver(input)).rejects.toThrow();
    expect(events()).toHaveLength(2);
  });

  it.each([[429], [500], [503], [undefined]])('status %s: throws, so the outbox keeps the event', async (status) => {
    respond(failure(status));
    await expect(deliver(input)).rejects.toThrow();
    expect(events()).toHaveLength(1);
  });

  it('200 instead of 202 is not accepted as delivered', async () => {
    respond({ status: 200 });
    await expect(deliver(input)).rejects.toThrow('Shopify App Events returned HTTP 200');
  });
});
