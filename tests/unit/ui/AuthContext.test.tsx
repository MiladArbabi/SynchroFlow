// tests/unit/ui/AuthContext.test.tsx
import { renderHook, act, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from 'contexts/AuthContext'; // Use alias
import React from 'react';
import { clearToken, notifyTokenRefreshed } from 'utils/authStore';
import { axiosInstance } from 'api/axiosConfig';

jest.mock('api/axiosConfig', () => {
  const actual = jest.requireActual('api/axiosConfig');
  return {
    ...actual,
    axiosInstance: { post: jest.fn(), get: jest.fn(), defaults: { headers: { common: {} } } },
  };
});
const post = axiosInstance.post as jest.Mock;
const HANDOFF = '/api/v1/auth/shopify/handoff';
const HID = '0123456789abcdef0123456789abcdef';
const HID_B = 'fedcba9876543210fedcba9876543210';
const handoffCalls = () => post.mock.calls.filter(([url]) => String(url).includes('/auth/shopify/handoff'));
beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ data: {} });
});

function fakeJwt(payload: Record<string, unknown>) {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`;
}

describe('AuthContext', () => {
  // Helper to wrap the hook call with the provider
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

  it('should provide default initial state', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });

    // --- RED TEST ---
    // Will fail initially if isLoading doesn't default correctly or useEffect runs sync
    expect(result.current.isLoading).toBe(false); // Expect loading to be false after initial effect
    expect(result.current.isLoggedIn).toBe(false);
    expect(result.current.user).toBeNull();
    expect(result.current.accessToken).toBeNull();
  });

  it('should update state on login', () => {
     const { result } = renderHook(() => useAuth(), { wrapper });
     const mockUser = { id: 1, email: 'test@example.com' }; // Use PublicUser shape
     const mockToken = 'test-token';

     act(() => {
       result.current.login(mockUser as any, mockToken); // Cast user for simplicity
     });

     expect(result.current.isLoggedIn).toBe(true);
     expect(result.current.user).toEqual(mockUser);
     expect(result.current.accessToken).toBe(mockToken);
     expect(result.current.isLoading).toBe(false);
  });

   it('should update state on logout', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    const mockUser = { id: 1, email: 'test@example.com' };
    const mockToken = 'test-token';

    // First, log in
    act(() => {
      result.current.login(mockUser as any, mockToken);
    });

    // Then, log out
    act(() => {
      result.current.logout();
    });

    expect(result.current.isLoggedIn).toBe(false);
    expect(result.current.user).toBeNull();
    expect(result.current.accessToken).toBeNull();
  });

   it('should update accessToken state via setAccessToken', () => {
     const { result } = renderHook(() => useAuth(), { wrapper });
     const newToken = 'new-access-token';

     act(() => {
       result.current.setAccessToken(newToken);
     });

     expect(result.current.accessToken).toBe(newToken);
   });

   it('SH-02/SH-05: Shopify handoff exchanges the HttpOnly handoff and preserves billing destination params', async () => {
     const token = fakeJwt({
       user_id: 42,
       shop_id: 77,
       tier: 'starter',
       shop_roles: ['owner'],
       email: 'owner@example.test',
     });
     post.mockImplementation(async (url: string) =>
       String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: token } } : { data: {} });
     window.history.replaceState(
       {},
       '',
       `/settings/billing?connect=app_store&handoff=${HID}&billing_entry=required&safe=1#handoff`,
     );

     const { result } = renderHook(() => useAuth(), { wrapper });

     await waitFor(() => {
       expect(result.current.isLoggedIn).toBe(true);
     });
     expect(handoffCalls()).toHaveLength(1);
     expect(handoffCalls()[0][0]).toBe(HANDOFF);
     expect(handoffCalls()[0][1]).toEqual({ handoff: HID });
     expect(handoffCalls()[0][2]).toMatchObject({ withCredentials: true });
     expect(result.current.accessToken).toBe(token);
     expect(localStorage.getItem('accessToken')).toBe(token);
     expect(window.location.pathname).toBe('/settings/billing');
     expect(window.location.search).toContain('billing_entry=required');
     expect(window.location.search).toContain('safe=1');
     expect(window.location.search).not.toContain('token=');
     expect(window.location.search).not.toContain('connect=');
     expect(window.location.hash).toBe('#handoff');
   });
});

/**
 * #1164 — canonical authenticated identity is the access token's user_id.
 * AuthContext.user.id must follow the JWT, and the persisted `user` must not
 * keep serving a stale identity from an earlier session.
 */
describe('AuthContext — JWT-authoritative identity (#1164)', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;
  const persistedUser = () => JSON.parse(localStorage.getItem('user') ?? 'null');

  beforeEach(() => {
    clearToken();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('Shopify handoff exposes and persists canonical user.id from the exchanged JWT user_id', async () => {
    const token = fakeJwt({ user_id: 25, shop_id: 77, shop_roles: ['owner'] });
    post.mockImplementation(async (url: string) =>
      String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: token } } : { data: {} });
    window.history.replaceState({}, '', `/overview?connect=app_store&handoff=${HID}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoggedIn).toBe(true);
    });
    expect(result.current.user?.id).toBe(25);
    expect(persistedUser()?.id).toBe(25);
  });

  it('GH-1133: Shopify handoff projects canonical JWT tier into PublicUser.plan', async () => {
    const token = fakeJwt({
      user_id: 25,
      shop_id: 77,
      tier: 'core',
      shop_roles: ['owner'],
    });
    post.mockImplementation(async (url: string) =>
      String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: token } } : { data: {} });
    window.history.replaceState({}, '', `/overview?connect=app_store&handoff=${HID}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoggedIn).toBe(true);
    });

    expect(result.current.user?.plan).toBe('core');
    expect(persistedUser()?.plan).toBe('core');
  });

  it('hard reload repairs a stale persisted user.id to the access token user_id', async () => {
    const token = fakeJwt({ user_id: 25, shop_id: 77 });
    localStorage.setItem('accessToken', token);
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 77, email: 'stale@example.test' }));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoggedIn).toBe(true);
    });
    expect(result.current.user?.id).toBe(25);
    expect(persistedUser()?.id).toBe(25);
  });

  it('normal login persists user.id and rehydrates it after reload', async () => {
    const token = fakeJwt({ user_id: 9, shop_id: 77 });
    const first = renderHook(() => useAuth(), { wrapper });

    act(() => {
      first.result.current.login({ id: 9, shop_id: 77, email: 'op@example.test' } as any, token);
    });

    expect(first.result.current.user?.id).toBe(9);
    expect(persistedUser()?.id).toBe(9);
    first.unmount();

    const reloaded = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => {
      expect(reloaded.result.current.isLoggedIn).toBe(true);
    });
    expect(reloaded.result.current.user?.id).toBe(9);
  });

  it('silent token refresh moves canonical identity to the refreshed JWT user_id', async () => {
    localStorage.setItem('accessToken', fakeJwt({ user_id: 1, shop_id: 77 }));
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 77 }));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => {
      expect(result.current.isLoggedIn).toBe(true);
    });

    const refreshed = fakeJwt({ user_id: 25, shop_id: 77 });
    act(() => {
      notifyTokenRefreshed(refreshed);
    });

    expect(result.current.accessToken).toBe(refreshed);
    expect(result.current.user?.id).toBe(25);
    expect(persistedUser()?.id).toBe(25);
  });
});

describe('AuthContext — Shopify session handoff (SF-L2-SHOPIFY-SESSION-HANDOFF-001)', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

  beforeEach(() => {
    clearToken();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('SH-01/SH-08: a token in the URL is never consumed as a session and is scrubbed from the address bar', async () => {
    const urlToken = fakeJwt({ user_id: 666, shop_id: 66, shop_roles: ['owner'] });
    const exchanged = fakeJwt({ user_id: 25, shop_id: 77, shop_roles: ['owner'] });
    post.mockImplementation(async (url: string) =>
      String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: exchanged } } : { data: {} });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}&token=${urlToken}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(result.current.accessToken).toBe(exchanged);
    expect(result.current.user?.id).toBe(25);
    expect(localStorage.getItem('accessToken')).not.toBe(urlToken);
    expect(window.location.search).not.toContain('token=');
  });

  it('SH-08: a URL token without the Shopify handoff signal never authenticates', async () => {
    const urlToken = fakeJwt({ user_id: 666, shop_id: 66 });
    window.history.replaceState({}, '', `/overview?connect=success&token=${urlToken}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isLoggedIn).toBe(false);
    expect(result.current.accessToken).not.toBe(urlToken);
    expect(window.location.search).not.toContain('token=');
  });

  it('SH-04: a stale persisted identity is never exposed while the handoff resolves, and is replaced by the founder', async () => {
    localStorage.setItem('accessToken', fakeJwt({ user_id: 1, shop_id: 11 }));
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 11, email: 'stale@example.test' }));
    let resolve!: (v: unknown) => void;
    post.mockImplementation((url: string) => String(url).includes('/auth/shopify/handoff')
      ? new Promise(r => { resolve = r; }) : Promise.resolve({ data: {} }));
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(handoffCalls()).toHaveLength(1));
    expect(result.current.isLoggedIn).toBe(false);
    expect(result.current.user?.id).not.toBe(1);
    const founder = fakeJwt({ user_id: 25, shop_id: 77, shop_roles: ['owner'] });
    await act(async () => { resolve({ data: { accessToken: founder } }); });
    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(result.current.user?.id).toBe(25);
    expect(JSON.parse(localStorage.getItem('user') ?? 'null')?.id).toBe(25);
  });

  it('SH-07: a failed handoff clears any stale identity and routes to actionable relaunch guidance', async () => {
    localStorage.setItem('accessToken', fakeJwt({ user_id: 1, shop_id: 11 }));
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 11 }));
    post.mockImplementation(async (url: string) => {
      if (String(url).includes('/auth/shopify/handoff')) {
        throw Object.assign(new Error('401'), { response: { status: 401,
          data: { error: 'SHOPIFY_HANDOFF_INVALID', action: 'RELAUNCH_FROM_SHOPIFY' } } });
      }
      return { data: {} };
    });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(new URLSearchParams(window.location.search).get('connect')).toBe('access_denied');
    expect(new URLSearchParams(window.location.search).get('reason')).toBe('relaunch');
    expect(result.current.isLoggedIn).toBe(false);
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('SH-06 guard: a reconnect return (connect=success) keeps the established session and makes no handoff call', async () => {
    const token = fakeJwt({ user_id: 9, shop_id: 77 });
    localStorage.setItem('accessToken', token);
    localStorage.setItem('user', JSON.stringify({ id: 9, shop_id: 77 }));
    window.history.replaceState({}, '', '/?connect=success');

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(result.current.user?.id).toBe(9);
    expect(handoffCalls()).toHaveLength(0);
  });
});

describe('AuthContext — handoff correction (SF-L2-SHOPIFY-SESSION-HANDOFF-001)', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;
  const strictWrapper = ({ children }: { children: React.ReactNode }) =>
    <React.StrictMode><AuthProvider>{children}</AuthProvider></React.StrictMode>;

  beforeEach(() => {
    clearToken();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it.each([
    ['/reset-password?token=reset-abc', 'reset-abc'],
    ['/verify-email?token=verify-abc', 'verify-abc'],
    ['/warehouse/analytics/display?token=display-abc', 'display-abc'],
  ])('legacy scrubbing is OAuth-only: %s keeps its token for its own consumer', async (path, token) => {
    window.history.replaceState({}, '', path);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(new URLSearchParams(window.location.search).get('token')).toBe(token);
    expect(handoffCalls()).toHaveLength(0);
    expect(result.current.isLoggedIn).toBe(false);
  });

  it('the correlation id is sent with the exchange and removed from the address bar', async () => {
    post.mockImplementation(async (url: string) => String(url).includes('/auth/shopify/handoff')
      ? { data: { accessToken: fakeJwt({ user_id: 25, shop_id: 77 }) } } : { data: {} });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID_B}`);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(handoffCalls().map(c => c[1])).toEqual([{ handoff: HID_B }]);
    expect(window.location.search).not.toContain('handoff=');
  });

  it('a missing or malformed correlation id never reaches the exchange and routes to relaunch guidance', async () => {
    window.history.replaceState({}, '', '/?connect=app_store&handoff=not-a-handoff-id');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(new URLSearchParams(window.location.search).get('reason')).toBe('relaunch');
    expect(handoffCalls()).toHaveLength(0);
    expect(result.current.isLoggedIn).toBe(false);
  });

  it('StrictMode exchanges the single-use handoff exactly once and lands on the founder session', async () => {
    const founder = fakeJwt({ user_id: 25, shop_id: 77, shop_roles: ['owner'] });
    post.mockImplementation(async (url: string) => String(url).includes('/auth/shopify/handoff')
      ? { data: { accessToken: founder } } : { data: {} });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);
    const { result } = renderHook(() => useAuth(), { wrapper: strictWrapper });
    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(handoffCalls()).toHaveLength(1);
    expect(result.current.accessToken).toBe(founder);
  });

  it('a delayed handoff result never restores a session superseded by a later sign-in', async () => {
    let resolve!: (v: unknown) => void;
    post.mockImplementation((url: string) => String(url).includes('/auth/shopify/handoff')
      ? new Promise(r => { resolve = r; }) : Promise.resolve({ data: {} }));
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(handoffCalls()).toHaveLength(1));
    const password = fakeJwt({ user_id: 9, shop_id: 88 });
    act(() => { result.current.login({ id: 9, shop_id: 88, email: 'op@example.test' } as any, password); });
    await act(async () => { resolve({ data: { accessToken: fakeJwt({ user_id: 25, shop_id: 77 }) } }); });
    expect(result.current.accessToken).toBe(password);
    expect(result.current.user?.id).toBe(9);
    expect(JSON.parse(localStorage.getItem('user') ?? 'null')?.id).toBe(9);
  });

  it('a delayed handoff failure never tears down a session superseded by a later sign-in', async () => {
    let reject!: (e: unknown) => void;
    post.mockImplementation((url: string) => String(url).includes('/auth/shopify/handoff')
      ? new Promise((_r, j) => { reject = j; }) : Promise.resolve({ data: {} }));
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(handoffCalls()).toHaveLength(1));
    const password = fakeJwt({ user_id: 9, shop_id: 88 });
    act(() => { result.current.login({ id: 9, shop_id: 88 } as any, password); });
    await act(async () => { reject(new Error('401')); });
    expect(result.current.isLoggedIn).toBe(true);
    expect(result.current.user?.id).toBe(9);
    expect(window.location.pathname).not.toBe('/login');
  });
});

describe('GH-1381 founder presentation projection', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;
  beforeEach(() => {
    clearToken();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('projects verified display identity on handoff and refresh without exposing the internal email', async () => {
    const internal = 'shopify-install+sample@lasyncro.internal';
    const claims = { user_id: 42, shop_id: 77, shop_roles: ['owner'], email: internal,
      display_first_name: 'Sample', display_last_name: 'Founder', display_email: 'founder@example.test' };
    const token = fakeJwt(claims);
    post.mockImplementation(async (url: string) =>
      String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: token } } : { data: {} });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(result.current.user).toMatchObject({ first_name: 'Sample', last_name: 'Founder', email: 'founder@example.test' });
    expect(JSON.stringify(result.current.user)).not.toContain(internal);
    act(() => notifyTokenRefreshed(fakeJwt({ ...claims, display_first_name: 'Updated', display_email: 'updated@example.test' })));
    await waitFor(() => expect(result.current.user).toMatchObject({ first_name: 'Updated', email: 'updated@example.test' }));
    expect(JSON.stringify(result.current.user)).not.toContain(internal);
  });

  it('keeps the display email empty rather than falling back to internal identity', async () => {
    const token = fakeJwt({ user_id: 42, shop_id: 77, shop_roles: ['owner'], email: 'shopify-install+sample@lasyncro.internal',
      display_first_name: null, display_last_name: null, display_email: '' });
    post.mockImplementation(async (url: string) =>
      String(url).includes('/auth/shopify/handoff') ? { data: { accessToken: token } } : { data: {} });
    window.history.replaceState({}, '', `/?connect=app_store&handoff=${HID}`);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoggedIn).toBe(true));
    expect(result.current.user?.email).toBe('');
  });
});
