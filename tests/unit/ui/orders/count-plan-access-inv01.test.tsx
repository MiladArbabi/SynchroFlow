// INV-01 / PLAN-ACCESS-01: every plan may count stock, so a count started from
// an order must be readable in Operations on every plan.
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { axiosInstance } from 'api/axiosConfig';
import { useWms } from 'pages/wms/useWms';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));

let mockTier = 'starter';
jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    shopId: 7,
    tier: mockTier,
    snapshot: { modules: new Set<string>(['wms', 'products']), flags: new Set<string>() },
    isLoading: false,
    hasResolved: true,
    error: null,
  }),
}));

const mockedGet = axiosInstance.get as jest.Mock;
const task = { recount_task_id: 't-1', status: 'dispatched', scope: 'variant_set' };

describe('INV-01: a count opens on every plan', () => {
  it.each(['starter', 'core', 'growth', 'scale'])('%s reads its counts', async (tier) => {
    mockTier = tier;
    mockedGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url === '/api/v1/wms/recount-tasks' ? { tasks: [task] } : {} }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, unmount } = renderHook(() => useWms(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.recountTasksSettled).toBe(true));
    expect(result.current.recountLocked).toBe(false);
    expect(result.current.recountTasks).toEqual([task]);
    unmount();
  });
});
