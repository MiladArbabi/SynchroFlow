/** MAP-05 P6-C C2: no coach before the saved preferences are known. */
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSpotlight } from 'hooks/useSpotlight';

const mockGet = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...args: unknown[]) => mockGet(...args), post: jest.fn() } }));

function read() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useSpotlight('order_flow_wave'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

it('P6C-C2-1: no coach while the preferences load', () => {
  mockGet.mockReturnValue(new Promise(() => {}));
  expect(read().result.current.isDismissed).toBe(true);
});

it('P6C-C2-1: no coach when the preferences cannot be read', async () => {
  mockGet.mockRejectedValue(new Error('down'));
  const { result } = read();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.isDismissed).toBe(true);
});

it.each([[{}, false], [{ 'spotlight:dismissed:order_flow_wave': true }, true]])('P6C-C2-2: saved flags %j give dismissed=%s', async (flags, dismissed) => {
  mockGet.mockResolvedValue({ data: flags });
  const { result } = read();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.isDismissed).toBe(dismissed);
});
