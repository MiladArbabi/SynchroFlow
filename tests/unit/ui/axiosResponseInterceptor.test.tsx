// tests/unit/ui/axiosResponseInterceptor.test.ts
import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';
import { axiosInstance } from 'api/axiosConfig'; // Import our real instance
import { getToken, setToken, clearToken } from 'utils/authStore'; // Import our real store

// Mock the in-memory store module
jest.mock('utils/authStore', () => ({
  // Session-generation fencing and refresh notification stay real; only token
  // storage is observed.
  ...jest.requireActual('utils/authStore'),
  getToken: jest.fn(),
  setToken: jest.fn(),
  clearToken: jest.fn()
}));

const mockedGetToken = getToken as jest.Mock;
const mockedSetToken = setToken as jest.Mock;
const mockedClearToken = clearToken as jest.Mock;


// The interceptor accepts a refreshed token only when it carries the same
// user/shop identity as the held token (refresh_identity_invalid otherwise),
// so fixtures are identity-bearing JWT-shaped strings for one session.
const sessionToken = (label: string) =>
  `h.${Buffer.from(JSON.stringify({ user_id: 1, shop_id: 1, jti: label })).toString('base64url')}.s`;

// Simulate token storage behavior for tests
let currentToken: string | null = null;
mockedGetToken.mockImplementation(() => currentToken);
mockedSetToken.mockImplementation((token) => { currentToken = token; });
mockedClearToken.mockImplementation(() => { currentToken = null; });

describe('Axios Response Interceptor (Token Refresh)', () => {
  let mock: MockAdapter;
  // POST /auth/refresh_token is sent by the bare axios client so it never
  // re-enters the instance interceptors (AUTH-02 hardening).
  let refreshMock: MockAdapter;

  beforeEach(() => {
    // Set up the mock adapter on our instance *before* each test
    mock = new MockAdapter(axiosInstance);
    refreshMock = new MockAdapter(axios);
    mockedGetToken.mockClear();
    mockedSetToken.mockClear();
    mockedClearToken.mockClear();
  });

  afterEach(() => {
    // Restore the original adapter
    mock.restore();
    refreshMock.restore();
  });

  it('deduplicates concurrent 401s into a single refresh call', async () => {
    const protectedUrl = '/api/v1/protected';
    const newAccessToken = sessionToken('new-access-token');

    currentToken = sessionToken('expired-token');

    // Each initial request fails once
    mock.onGet(protectedUrl).replyOnce(401);
    mock.onGet(protectedUrl).replyOnce(401);
    mock.onGet(protectedUrl).replyOnce(401);

    // Refresh succeeds once
    refreshMock
      .onPost('/api/v1/auth/refresh_token')
      .replyOnce(200, { accessToken: newAccessToken });

    // Retries succeed
    mock.onGet(protectedUrl).reply(200, { ok: true });

    const results = await Promise.all([
      axiosInstance.get(protectedUrl),
      axiosInstance.get(protectedUrl),
      axiosInstance.get(protectedUrl),
    ]);

    expect(refreshMock.history.post.length).toBe(1);

    results.forEach(r => {
      expect(r.data).toEqual({ ok: true });
    });
  });

  it('queues requests arriving during an in-flight refresh', async () => {
    const protectedUrl = '/api/v1/queued';
    const newAccessToken = sessionToken('queued-access-token');

    currentToken = sessionToken('expired-token');

    // First wave: 401
    mock.onGet(protectedUrl).replyOnce(401);

    // Refresh resolves
    refreshMock
      .onPost('/api/v1/auth/refresh_token')
      .replyOnce(200, { accessToken: newAccessToken });

    // Retry succeeds
    mock.onGet(protectedUrl).reply(200, { ok: true });

    const first = axiosInstance.get(protectedUrl);

    // Second request while refresh is still pending
    const second = axiosInstance.get(protectedUrl);

    const results = await Promise.all([first, second]);

    // Still only ONE refresh
    expect(refreshMock.history.post.length).toBe(1);

    results.forEach(r => {
      expect(r.data).toEqual({ ok: true });
    });
  });

  it('hard-stops and clears token if refresh fails once under concurrency', async () => {
    const protectedUrl = '/api/v1/fail-refresh';

    currentToken = sessionToken('expired-token');

    mock.onGet(protectedUrl).reply(401);

    // Refresh fails
    refreshMock
      .onPost('/api/v1/auth/refresh_token')
      .replyOnce(401, { error: 'invalid refresh' });

    const requests = Promise.allSettled([
      axiosInstance.get(protectedUrl),
      axiosInstance.get(protectedUrl),
      axiosInstance.get(protectedUrl),
    ]);

    const results = await requests;

    // Refresh attempted only once
    expect(refreshMock.history.post.length).toBe(1);

    // Token cleared exactly once
    expect(mockedClearToken).toHaveBeenCalledTimes(1);

    // All requests rejected
    results.forEach(r => {
      expect(r.status).toBe('rejected');
    });
  });

  it('should refresh token and retry original request on 401', async () => {
    const protectedUrl = '/api/v1/some-protected-data';
    const newAccessToken = sessionToken('new-fresh-access-token');

    // 1. Set up the store to return an "expired" token
    currentToken = sessionToken('expired-access-token');

    // 2. Mock the API call sequence
    // - First call to /protected-data fails with 401
    mock.onGet(protectedUrl).replyOnce(401, { error: 'Token expired' });
    // - The interceptor then calls /refresh_token, which succeeds
    refreshMock.onPost('/api/v1/auth/refresh_token').reply(200, { accessToken: newAccessToken });
    // - The interceptor retries /protected-data, which now succeeds
    mock.onGet(protectedUrl).reply(200, { data: 'it worked!' });

    // 3. Make the initial (failing) request
    const response = await axiosInstance.get(protectedUrl);
    
    // 4. Assert the refresh endpoint was called
    expect(refreshMock.history.post.length).toBe(1);
    expect(refreshMock.history.post[0].url).toBe('/api/v1/auth/refresh_token');

    // 5. Assert the new token was saved to the store
    expect(mockedSetToken).toHaveBeenCalledWith(newAccessToken);

    // 6. Assert the original request was retried (total 2 GETs)
    expect(mock.history.get.length).toBe(2);
    // Assert the *second* request had the *new* token
    expect(mock.history.get[1].headers?.Authorization).toBe(`Bearer ${newAccessToken}`);

    // 7. Assert the final response is the successful one
    expect(response.data).toEqual({ data: 'it worked!' });
  });

  it('should logout user if refresh fails (e.g., 403)', async () => {
    const protectedUrl = '/api/v1/some-protected-data';

    // 1. Set up store
    currentToken = sessionToken('expired-access-token');

    // 2. Mock the API call sequence
    // - First call fails with 401
    mock.onGet(protectedUrl).replyOnce(401, { error: 'Token expired' });
    // - The /refresh_token call *also* fails
    refreshMock.onPost('/api/v1/auth/refresh_token').reply(403, { error: 'Invalid refresh token' });

    // 3. Make the initial request (it should ultimately fail)
    try {
      await axiosInstance.get(protectedUrl);
    } catch (error: any) {
      // Terminal refresh failure rejects the original operation (AUTH-02).
      expect(error.response.status).toBe(401);
    }

    // 4. Assert refresh was attempted
    expect(refreshMock.history.post.length).toBe(1);

    // 5. Assert the store was CLEARED (logout)
    expect(mockedClearToken).toHaveBeenCalled();
  });

  it('does NOT attach Authorization header to auth routes', async () => {
    currentToken = sessionToken('expired-token');

    mock
      .onPost('/api/v1/auth/login')
      .reply(401, { error: 'Invalid credentials' });

    try {
      await axiosInstance.post('/api/v1/auth/login', {
        email: 'test@test.com',
        password: 'password',
      });
    } catch {
      // expected
    }

    // The login POST goes through the instance; it must carry no bearer token
    // and must never trigger a refresh.
    expect(mock.history.post.length).toBe(1);
    expect(mock.history.post[0].headers?.Authorization).toBeUndefined();
    expect(refreshMock.history.post.length).toBe(0);
  });

  // AUTH-02 (a9a14bcd5) deliberately publishes the refreshed token as the
  // instance default header; hardLogout deletes it. The guarantee is that the
  // default header only ever carries the stored, identity-validated token of
  // the current session — never a stale or cross-identity token.
  it('AUTH-02: default Authorization header equals the stored token after a validated refresh', async () => {
    const protectedUrl = '/api/v1/protected';
    const newAccessToken = sessionToken('new-access-token');
    let currentToken: string | null = sessionToken('expired-token');
    (getToken as jest.Mock).mockImplementation(() => currentToken);
    (setToken as jest.Mock).mockImplementation((t) => { currentToken = t; });

    mock.onGet(protectedUrl).replyOnce(401);
    refreshMock.onPost('/api/v1/auth/refresh_token').replyOnce(200, { accessToken: newAccessToken });
    mock.onGet(protectedUrl).replyOnce(200, { ok: true });

    await axiosInstance.get(protectedUrl);

    expect(currentToken).toBe(newAccessToken);
    expect(axiosInstance.defaults.headers.common.Authorization).toBe(`Bearer ${newAccessToken}`);
    expect(mock.history.get[1].headers?.Authorization).toBe(`Bearer ${newAccessToken}`);
  });

  it('AUTH-02: a cross-identity refresh is rejected and never becomes the default header', async () => {
    const protectedUrl = '/api/v1/protected';
    const foreign = `h.${Buffer.from(JSON.stringify({ user_id: 2, shop_id: 2, jti: 'foreign' })).toString('base64url')}.s`;
    let currentToken: string | null = sessionToken('expired-token-2');
    (getToken as jest.Mock).mockImplementation(() => currentToken);
    (setToken as jest.Mock).mockImplementation((t) => { currentToken = t; });
    (clearToken as jest.Mock).mockImplementation(() => { currentToken = null; });

    mock.onGet(protectedUrl).replyOnce(401);
    refreshMock.onPost('/api/v1/auth/refresh_token').replyOnce(200, { accessToken: foreign });

    await expect(axiosInstance.get(protectedUrl)).rejects.toBeTruthy();

    expect(setToken).not.toHaveBeenCalledWith(foreign);
    expect(clearToken).toHaveBeenCalled();
    expect(axiosInstance.defaults.headers.common.Authorization).toBeUndefined();
  });

});