/** MAP-05 P6-B C2, T6: one row in To do while the shop has no usable timezone. Real hook, real settings page; only HTTP and the session are stood in for. */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { AuthContext } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useAccountObligationRows } from 'components/OpsConsole/useAccountObligationRows';
import LocalizationSettings from 'pages/account-settings/LocalizationSettings';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), patch: jest.fn() } }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ displayCurrency: 'USD', locale: 'en-US', refresh: jest.fn(), tier: 'starter' }) }));
const get = axiosInstance.get as jest.Mock, patch = axiosInstance.patch as jest.Mock;
let server: { timezone: string | null; timezone_status: string };
let fail = false;
const zoneReads = () => get.mock.calls.filter(([url]) => String(url).includes('/shop/timezone')).length;

function setup(role = 'owner') {
  get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
    if (url.endsWith('/sync-status')) return { data: { connectionState: 'CONNECTED' } };
    if (url.endsWith('/privacy-requests')) return { data: { requests: [] } };
    if (fail) throw new Error('down');
    return { data: { ...server, timezone_source: 'shopify', ...(config?.params?.options ? { options: ['Asia/Kolkata', 'Europe/Stockholm', 'UTC'], device_timezone: 'Europe/Stockholm' } : {}) } };
  });
  patch.mockImplementation(async (_url: string, body: { timezone: string }) => { server = { timezone: body.timezone, timezone_status: 'configured' }; return { data: { ...server, timezone_source: 'manual' } }; });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client },
    createElement(AuthContext.Provider, { value: { user: { id: 1, shop_id: 2, role } } as never }, children));
  return { wrapper };
}
const rows = (wrapper: ReturnType<typeof setup>['wrapper']) => renderHook(() => [useAccountObligationRows(), useAccountObligationRows()], { wrapper });
beforeEach(() => { fail = false; server = { timezone: null, timezone_status: 'missing' }; });
afterEach(() => { get.mockReset(); patch.mockReset(); jest.useRealTimers(); });

it.each([['owner', 'missing'], ['admin', 'missing'], ['owner', 'invalid']])('%s, %s: one row that opens Localization, from one read', async (role, status) => {
  server.timezone_status = status;
  const view = rows(setup(role).wrapper);
  await waitFor(() => expect(view.result.current[0]).toHaveLength(1));
  expect(view.result.current[1]).toHaveLength(1);
  expect(view.result.current[0][0]).toMatchObject({ id: 'shop-timezone', label: 'Set your shop timezone', action: { kind: 'navigate', route: '/settings/localization' } });
  expect(zoneReads()).toBe(1);
});
it('an operator gets no row and nothing is read', async () => {
  const view = rows(setup('operator').wrapper);
  await act(async () => {});
  expect(view.result.current[0]).toEqual([]);
  expect(get).not.toHaveBeenCalled();
});
it('no row when it is set, or when the read fails', async () => {
  server = { timezone: 'UTC', timezone_status: 'configured' };
  const view = rows(setup().wrapper);
  await waitFor(() => expect(zoneReads()).toBe(1));
  expect(view.result.current[0]).toEqual([]);
  fail = true;
  const failed = rows(setup().wrapper);
  await waitFor(() => expect(zoneReads()).toBe(2));
  expect(failed.result.current[0]).toEqual([]);
});
it('does not poll', async () => {
  jest.useFakeTimers();
  rows(setup().wrapper);
  await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000); });
  expect(zoneReads()).toBe(1);
});
it('saving in Localization clears the row; the page suggests the device and offers UTC', async () => {
  const { wrapper } = setup();
  const view = rows(wrapper);
  await waitFor(() => expect(view.result.current[0]).toHaveLength(1));
  render(createElement(LocalizationSettings), { wrapper });
  expect(await screen.findByText(/Your timezone is not set/)).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Shop timezone' }));
  expect(await screen.findByRole('option', { name: 'UTC' })).toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Use this', hidden: true }));
  const saves = screen.getAllByRole('button', { name: /save/i, hidden: true });
  await act(async () => { fireEvent.click(saves[saves.length - 1]); });
  expect(patch).toHaveBeenCalledWith('/api/v1/settings/shop/timezone', { timezone: 'Europe/Stockholm' });
  await waitFor(() => expect(view.result.current[0]).toEqual([]));
  expect(screen.queryByText(/Your timezone is not set/)).toBeNull();
});
