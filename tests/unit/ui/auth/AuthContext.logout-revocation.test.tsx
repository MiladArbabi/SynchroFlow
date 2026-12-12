// AuthContext.logout() owns server-side session revocation (GH-1222 A3/A3b,
// relocated from the AppLayout shell suite by SF-CI-EFFICIENCY-002): it POSTs
// /api/v1/auth/logout, a failed revocation is non-fatal, and the local session
// is always cleared.
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { AuthProvider, useAuth } from 'contexts/AuthContext';
import { getToken, setToken } from 'utils/authStore';

const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    post: (...args: unknown[]) => mockPost(...args),
    get: jest.fn(() => Promise.resolve({ data: {} })),
    defaults: { headers: { common: {} as Record<string, string> } },
  },
}));
jest.mock('analytics/adapter', () => ({
  identifyUser: jest.fn(),
  groupByShop: jest.fn(),
  resetAnalyticsIdentity: jest.fn(),
}));

const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

describe('AuthContext.logout — server revocation', () => {
  beforeEach(() => {
    mockPost.mockReset();
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 1 }));
    setToken('held-token');
  });
  afterEach(() => localStorage.clear());

  it('A3: posts /api/v1/auth/logout and clears the local session', async () => {
    mockPost.mockResolvedValue({ status: 204 });
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => { await result.current.logout(); });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/logout', {}, { withCredentials: true });
    expect(getToken()).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(result.current.isLoggedIn).toBe(false);
  });

  it('A3b: a failed revocation is non-fatal and still clears the local session', async () => {
    mockPost.mockRejectedValue(new Error('Network Error'));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useAuth(), { wrapper });

    // Resolves (does not reject) despite the failed revocation.
    await act(async () => { await result.current.logout(); });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/logout', {}, { withCredentials: true });
    expect(getToken()).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(result.current.isLoggedIn).toBe(false);
  });
});
