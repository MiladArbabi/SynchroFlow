// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 1 — MI-D27 / MI-D21.
// The single search authority: category is part of the backend request and
// the cache identity, and tenant / session changes can never serve stale
// results from another identity.
import React from 'react';
import { renderHook } from '@testing-library/react';

const mockUseQuery = jest.fn();
const mockGet = jest.fn();
let mockGeneration = 1;

let mockQueryResult: Record<string, unknown> = { data: undefined };
let mockDebounced: string | null = null;
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => { mockUseQuery(options); return mockQueryResult; },
}));
jest.mock('hooks/useDebounce', () => ({ useDebounce: (value: string) => mockDebounced ?? value }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...args: unknown[]) => mockGet(...args) } }));
jest.mock('utils/authStore', () => ({
  ...jest.requireActual('utils/authStore'),
  getSessionGeneration: () => mockGeneration,
}));

import { AuthContext } from 'contexts/AuthContext';
import { useGlobalSearch } from 'components/OpsConsole/useGlobalSearch';

type Options = { queryKey: unknown[]; queryFn: () => Promise<unknown>; enabled: boolean };
const lastOptions = () => mockUseQuery.mock.calls.at(-1)?.[0] as Options;

function wrapper(user: { id: number; shop_id: number }) {
  return ({ children }: { children: React.ReactNode }) => (
    <AuthContext.Provider value={{ user } as never}>{children}</AuthContext.Provider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGeneration = 1;
  mockQueryResult = { data: undefined };
  mockDebounced = null;
  mockGet.mockResolvedValue({ data: { results: [] } });
});

describe('useGlobalSearch — MI-D27 category + identity-scoped cache', () => {
  it('keys the cache by tenant, user, session generation, category and trimmed query', () => {
    renderHook(() => useGlobalSearch(' A-01 ', true, 'location'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    const key = lastOptions().queryKey;

    expect(key).toEqual(['global-search', 3, 7, 1, 'location', 'A-01']);
  });

  it('changes identity when the category, tenant or session changes', () => {
    const keyFor = (category: 'all' | 'variant', user: { id: number; shop_id: number }) => {
      renderHook(() => useGlobalSearch('A-01', true, category), { wrapper: wrapper(user) });
      return JSON.stringify(lastOptions().queryKey);
    };
    const base = keyFor('all', { id: 7, shop_id: 3 });
    expect(keyFor('variant', { id: 7, shop_id: 3 })).not.toBe(base);
    expect(keyFor('all', { id: 7, shop_id: 4 })).not.toBe(base);
    expect(keyFor('all', { id: 8, shop_id: 3 })).not.toBe(base);
    mockGeneration = 2;
    expect(keyFor('all', { id: 7, shop_id: 3 })).not.toBe(base);
  });

  it('sends a specific category as the existing `type` contract and All without it', async () => {
    renderHook(() => useGlobalSearch('A-01', true, 'location'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    await lastOptions().queryFn();
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/search', { params: { q: 'A-01', type: 'location' } });

    renderHook(() => useGlobalSearch('A-01', true, 'all'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    await lastOptions().queryFn();
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/search', { params: { q: 'A-01' } });
  });

  it('never requests when disabled, below two characters or without an identity', () => {
    renderHook(() => useGlobalSearch('A-01', false, 'all'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    expect(lastOptions().enabled).toBe(false);
    renderHook(() => useGlobalSearch('A', true, 'all'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    expect(lastOptions().enabled).toBe(false);
    renderHook(() => useGlobalSearch('A-01', true, 'all'));
    expect(lastOptions().enabled).toBe(false);
  });
});

// C01–C03 — results are only ever shown for the query actually in the input.
describe('useGlobalSearch — no stale results while the query settles', () => {
  it('withholds the previous query\'s results while the typed query is still debouncing', () => {
    mockDebounced = 'ab';
    mockQueryResult = { data: { results: [{ type: 'location', id: 'AB-1' }] }, isLoading: false, isError: false };
    const { result } = renderHook(() => useGlobalSearch('abc', true, 'all'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  it('returns results once the debounced query matches the input', () => {
    mockQueryResult = { data: { results: [{ type: 'location', id: 'ABC-1' }] }, isLoading: false, isError: false };
    const { result } = renderHook(() => useGlobalSearch('abc', true, 'all'), { wrapper: wrapper({ id: 7, shop_id: 3 }) });
    expect(result.current.data).toEqual({ results: [{ type: 'location', id: 'ABC-1' }] });
    expect(result.current.isLoading).toBe(false);
  });
});
