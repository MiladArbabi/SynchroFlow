/** D4-C — privacy requests and a lost Shopify connection reach To do. Real hook
 * and react-query; only the HTTP transport and the session are replaced. */
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { AuthContext } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useAccountObligationRows } from 'components/OpsConsole/useAccountObligationRows';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
const get = axiosInstance.get as jest.Mock;

const request = (id: string, status: string) => ({
  id, status, topic: 'customers/data_request', review_downloaded_at: null,
  review_available_until: new Date(Date.now() + 3_600_000).toISOString(),
});

function rows(role: string, connectionState: string, requests: unknown[] = []) {
  get.mockImplementation(async (url: string) => (url.endsWith('/sync-status')
    ? { data: { connectionState, status: 'COMPLETED', recoveryRequestOutstanding: false } }
    : { data: { requests } }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(
    QueryClientProvider, { client },
    createElement(AuthContext.Provider, { value: { user: { id: 1, shop_id: 2, role } } as never }, children),
  );
  return renderHook(() => useAccountObligationRows(), { wrapper });
}

afterEach(() => get.mockReset());

it('gives the owner one row for a lost connection and one for the outstanding requests', async () => {
  const view = rows('owner', 'REAUTH_REQUIRED',
    [request('a', 'REVIEW_REQUIRED'), request('b', 'REVIEW_REQUIRED'), request('e', 'ESCALATED'), request('c', 'COMPLETED'), request('d', 'FAILED')]);
  await waitFor(() => expect(view.result.current.map((r) => r.label))
    .toEqual(['Shopify connection needs attention', '2 privacy requests to review']));
  expect(view.result.current[1].action).toMatchObject({ route: '/settings/connections?connection=shopify&tab=privacy' });
});

it('selects the request when there is only one', async () => {
  const view = rows('owner', 'CONNECTED', [request('a', 'REVIEW_REQUIRED')]);
  await waitFor(() => expect(view.result.current).toHaveLength(1));
  expect(view.result.current[0].action)
    .toMatchObject({ route: '/settings/connections?connection=shopify&tab=privacy&request=a' });
});

it('does not read privacy requests for an admin, and reads nothing for an operator', async () => {
  const admin = rows('admin', 'CONNECTED');
  // The connection and, since P6-B C2, the shop timezone; never the privacy requests.
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(get.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('privacy'))).toEqual([]);
  expect(admin.result.current).toEqual([]);
  get.mockClear();
  expect(rows('operator', 'REAUTH_REQUIRED').result.current).toEqual([]);
  expect(get).not.toHaveBeenCalled();
});
