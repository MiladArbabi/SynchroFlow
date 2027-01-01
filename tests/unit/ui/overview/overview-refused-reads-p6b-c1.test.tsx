// MAP-05 P6-B C1 (PB-6): a refusal hides the figures until a read succeeds again. The real hooks and cache; only the network is stood in for.
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGet = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...a: unknown[]) => mockGet(...a) } }));
import { useWmsLiveActivity } from 'pages/wms/useWmsLiveActivity';
import { useOrderPool } from 'pages/wms/useOrderPool';
import { useOverviewModulesFt2Snapshot } from 'pages/overview/useOverviewModulesFt2Snapshot';

const fail = (status: number) => Object.assign(new Error(String(status)), { response: { status } });
const mount = (hook: () => any) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper, ...renderHook(hook, { wrapper }) };
};
describe.each([['live activity', () => useWmsLiveActivity()], ['order pool', () => useOrderPool()], ['order summary', () => useOverviewModulesFt2Snapshot()]] as [string, () => any][])('%s', (_name, hook) => {
  beforeEach(() => mockGet.mockReset());
  it('200, 403, 500, 200', async () => {
    mockGet.mockResolvedValueOnce({ data: { figure: 1 } });
    const { result } = mount(hook);
    await waitFor(() => expect(result.current.data).toEqual({ figure: 1 }));
    mockGet.mockRejectedValueOnce(fail(403)); await act(async () => { await result.current.refetch(); });
    await waitFor(() => expect(result.current.refused).toBe(true));
    expect(result.current.data).toBeUndefined();
    mockGet.mockRejectedValueOnce(fail(500)); await act(async () => { await result.current.refetch(); });
    expect(result.current).toMatchObject({ data: undefined, refused: true, isError: true });
    mockGet.mockResolvedValueOnce({ data: { figure: 2 } }); await act(async () => { await result.current.refetch(); });
    await waitFor(() => expect(result.current).toMatchObject({ data: { figure: 2 }, refused: false, isError: false }));
  });
  it('a failure without a refusal keeps the last figures, marked as failed', async () => {
    mockGet.mockResolvedValueOnce({ data: { figure: 1 } });
    const { result } = mount(hook);
    await waitFor(() => expect(result.current.data).toEqual({ figure: 1 }));
    mockGet.mockRejectedValueOnce(fail(500)); await act(async () => { await result.current.refetch(); });
    await waitFor(() => expect(result.current).toMatchObject({ data: { figure: 1 }, refused: false, isError: true }));
  });
  it.each([[500, false], [403, true]])('a first load that ends in %s has no figures', async (status, refused) => {
    mockGet.mockRejectedValue(fail(status));
    const { result } = mount(hook);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current).toMatchObject({ data: undefined, refused });
  });
});
