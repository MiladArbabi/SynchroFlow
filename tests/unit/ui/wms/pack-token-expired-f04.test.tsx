/**
 * SF-PACK-INTEGRATION-F04 G2 — authentication expiry on the two idempotent Pack writes that opt out of the
 * shared refresh (packMutationConfig): outbound Problem Bin registration and the Pack exception report.
 * Through the REAL shared axios instance + interceptor (transport stubbed with axios-mock-adapter; refresh
 * stubbed on global axios.post, as the shared interceptor calls it).
 *
 * - 401 TOKEN_EXPIRED (pre-handler, nothing processed) → one refresh → identical replay (same body, same ids).
 * - Any other refusal, and an unknown outcome (no response), is NOT replayed.
 */
import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';
import { axiosInstance } from 'api/axiosConfig';
import { clearToken, setToken, getToken } from 'utils/authStore';
import { createPackSessionApi, postWithAuthReplay } from 'pages/wms/packSessionApi';

const REGISTER = '/api/v1/wms/problem-bin/pack-outbound/register';
const REFRESH = '/api/v1/auth/refresh_token';
const fakeJwt = (payload: Record<string, unknown>) => {
  const enc = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(payload)}.sig`;
};
const OLD = fakeJwt({ user_id: 1, shop_id: 77, n: 'old' });
const NEW = fakeJwt({ user_id: 1, shop_id: 77, n: 'new' });
const EXPIRED = [401, { error: 'TOKEN_EXPIRED', refreshable: true }] as const;

let mock: MockAdapter;
let postSpy: jest.SpyInstance;
const refreshCalls = () => postSpy.mock.calls.filter(([url]) => url === REFRESH).length;
const bearer = (cfg: { headers?: Record<string, unknown> }) => String(cfg.headers?.Authorization ?? '');
/** Server stand-in: refuses the stale token pre-handler, accepts the refreshed one. Records each call AT CALL TIME
 * (axios-mock-adapter history keeps live config objects that the interceptor mutates on replay). */
let seen: { auth: string; body: unknown; processed: boolean }[] = [];
const authGate = (ok: unknown) => (cfg: { headers?: Record<string, unknown>; data?: string }) => {
  const processed = bearer(cfg) === `Bearer ${NEW}`;
  seen.push({ auth: bearer(cfg), body: JSON.parse(cfg.data ?? 'null'), processed });
  return processed ? [200, ok] : [...EXPIRED];
};

beforeEach(() => {
  seen = [];
  clearToken();
  setToken(OLD);
  delete axiosInstance.defaults.headers.common.Authorization;
  mock = new MockAdapter(axiosInstance);
  postSpy = jest.spyOn(axios, 'post').mockImplementation(async (url: string) => {
    if (url === REFRESH) return { status: 200, data: { accessToken: NEW } } as never;
    throw new Error(`unexpected global axios.post ${url}`);
  });
});
afterEach(() => { mock.restore(); postSpy.mockRestore(); delete axiosInstance.defaults.headers.common.Authorization; });

const registration = { confirm: true, batch_id: 'b1', order_id: 'o1', cycle_id: 'c1', pack_session_id: 's1', lasyncro_unit_id: 'LSU-aaaa',
  problem_bin_location: 'PB-1', custody_version: 'v7', operation_id: '6ad86165-cb19-46e8-a95d-f505c69b39d9' };

describe('Problem Bin registration (pack-outbound/register)', () => {
  it('expired token: one refresh, identical replay (same operation_id/body), success without operator action', async () => {
    mock.onPost(REGISTER).reply(authGate({ preview: false, lasyncro_unit_id: 'LSU-aaaa', problem_bin_location: 'PB-1' }));
    const res = await postWithAuthReplay(axiosInstance, REGISTER, registration);
    expect(res.data).toMatchObject({ preview: false, problem_bin_location: 'PB-1' });
    // opted-out attempt (stale) → re-issue (stale, interceptor refreshes) → one identical replay (fresh)
    expect(seen.map((c) => c.auth)).toEqual([`Bearer ${OLD}`, `Bearer ${OLD}`, `Bearer ${NEW}`]);
    for (const c of seen) expect(c.body).toEqual(registration); // identical payload and operation identity
    expect(seen.filter((c) => c.processed)).toHaveLength(1);   // processed exactly once
    expect(refreshCalls()).toBe(1);
    expect(getToken()).toBe(NEW);
  });

  it.each([
    ['401 that is not TOKEN_EXPIRED', 401, { error: 'INVALID_TOKEN_TENANT', action: 'LOGOUT_REQUIRED' }],
    ['403 commercial/tier refusal', 403, { error: 'TIER_INSUFFICIENT' }],
    ['403 permission refusal', 403, { error: 'Forbidden' }],
    ['409 business refusal', 409, { error: 'PROBLEM_BIN_REPLAY_CONFLICT' }],
  ])('%s → returned unchanged, never replayed, no refresh', async (_n, status, body) => {
    mock.onPost(REGISTER).reply(status, body);
    await expect(postWithAuthReplay(axiosInstance, REGISTER, registration)).rejects.toMatchObject({ response: { status } });
    expect(mock.history.post.filter((h) => h.url === REGISTER)).toHaveLength(1);
    expect(refreshCalls()).toBe(0);
  });

  it('unknown outcome (no response) is never replayed — existing uncertain recovery keeps the frozen request', async () => {
    mock.onPost(REGISTER).networkErrorOnce();
    const err = await postWithAuthReplay(axiosInstance, REGISTER, registration).catch((e) => e);
    expect(err.response).toBeUndefined();
    expect(mock.history.post.filter((h) => h.url === REGISTER)).toHaveLength(1);
    expect(refreshCalls()).toBe(0);
  });
});

describe('Pack exception report (batch/:id/exception via createPackSessionApi)', () => {
  const BATCH = 'b1'; const ORDER = 'o1';
  const EXC = `/api/v1/wms/batch/${BATCH}/exception`;
  async function apiWithSession() {
    mock.onPost(`/api/v1/wms/batch/${BATCH}/pack/orders/${ORDER}/open`).reply(200, {
      pack_session: { id: 's1', generation: 3, lasyncro_order_id: ORDER }, line_items: [] });
    // Open uses the default shared behaviour; give it a valid token for this step.
    setToken(NEW);
    const api = createPackSessionApi(axiosInstance);
    await api.open(BATCH, ORDER);
    setToken(OLD); // token expires afterwards
    return api;
  }
  const params = { lasyncro_line_item_id: 'l1', lasyncro_variant_id: 'v1', exception_type: 'short_pick', notes: '',
    quantity_required: 3, quantity_found: 1, device_event_id: '0b1f7d2e-5a4c-4e8f-9a6b-1c2d3e4f5a6b', source_exception_id: '278a7c74-0000-4000-8000-000000000001' };

  it('expired token: one refresh, identical replay with the same device_event_id and session', async () => {
    const api = await apiWithSession();
    mock.onPost(EXC).reply(authGate({ pick_exception_id: 'pe1', exception_cycle_id: 'cyc1' }));
    const out = await api.exception(BATCH, ORDER, params);
    expect(out).toMatchObject({ exception_cycle_id: 'cyc1' });
    const expected = { ...params, stage: 'pack', pack_session_id: 's1' };
    expect(seen.map((c) => c.auth)).toEqual([`Bearer ${OLD}`, `Bearer ${OLD}`, `Bearer ${NEW}`]);
    for (const c of seen) expect(c.body).toEqual(expected); // same device_event_id, session and payload
    expect(seen.filter((c) => c.processed)).toHaveLength(1);
    expect(refreshCalls()).toBe(1);
  });

  it('business refusal and unknown outcome are not replayed', async () => {
    const api = await apiWithSession();
    mock.onPost(EXC).replyOnce(409, { code: 'PACK_EXCEPTION_REPLAY_CONFLICT' });
    await expect(api.exception(BATCH, ORDER, params)).rejects.toMatchObject({ response: { status: 409 } });
    mock.onPost(EXC).networkErrorOnce();
    const err = await api.exception(BATCH, ORDER, params).catch((e) => e);
    expect(err.response).toBeUndefined();
    expect(mock.history.post.filter((h) => h.url === EXC)).toHaveLength(2);
    expect(refreshCalls()).toBe(0);
  });
});
