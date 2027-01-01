/** MAP-05 P5-B C1 (B3, B6) — Inbound, Warehouse Operations and the Ops Console read one stow list.
 * Real Inbound page, real hooks and one shared react-query cache; transport, plan and session are replaced. */
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useWms } from 'pages/wms/useWms';
import { useWorkObligationRows } from 'components/OpsConsole/useWorkObligationRows';
import OrdersInboundPage from 'pages/ft2-pages/OrdersInboundPage';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => true, hasResolved: true }) }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true }) }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ shopId: 2, isLoading: false }) }));

const get = axiosInstance.get as jest.Mock;
const STOW = '/api/v1/wms/stow-tasks';
const task = (id: string, quantity: number, extra = {}) => ({ stow_task_id: id, quantity, quantity_placed: 0, quantity_excepted: 0, status: 'pending', ...extra });
// 5 + (6 placed 2, excepted 1) = 8 units still to place, of 11 the tasks were made for.
const tasks = [task('a', 5), task('b', 6, { status: 'in_progress', quantity_placed: 2, quantity_excepted: 1 })];
let stowAnswers: boolean;
let queries: QueryClient;

beforeEach(() => {
  stowAnswers = true;
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  get.mockReset().mockImplementation((url: string) => {
    if (url === STOW) return stowAnswers ? Promise.resolve({ data: { stow_tasks: tasks } }) : new Promise(() => {});
    if (url === '/api/v1/suppliers/purchase-orders') return Promise.resolve({ data: { purchase_orders: [] } });
    if (url === '/api/v1/suppliers/receive-jobs') return Promise.resolve({ data: { receive_jobs: [] } });
    if (url === '/api/v1/wms/recount-tasks') return Promise.resolve({ data: { tasks: [] } });
    if (url === '/api/v1/modules/returns/items') return Promise.resolve({ data: { data: [] } });
    return Promise.resolve({ data: { settings: null } });
  });
});
afterEach(() => queries.clear());

const wrapper = ({ children }: { children: ReactNode }) => (
  <AuthContext.Provider value={{ user: { id: 1, shop_id: 2, role: 'owner' } } as never}>
    <QueryClientProvider client={queries}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
  </AuthContext.Provider>
);
const inbound = () => render(<OrdersInboundPage />, { wrapper });
const awaitingStow = () => screen.getByText('Received, not in a pick bin').parentElement!;

it('Inbound, then Warehouse Operations: the task list is there from the first moment', async () => {
  const page = inbound();
  await waitFor(() => expect(queries.getQueryData(['wms', 'stow-tasks'])).toBeDefined());
  page.unmount();
  stowAnswers = false; // Only what Inbound left behind can be shown.
  const { result } = renderHook(() => useWms(), { wrapper });
  expect(result.current.stowTasks).toEqual(tasks);
});

it('Warehouse Operations, then Inbound: the figure is there from the first moment, never 0', async () => {
  const warehouse = renderHook(() => useWms(), { wrapper });
  await waitFor(() => expect(warehouse.result.current.stowTasks).toEqual(tasks));
  warehouse.unmount();
  stowAnswers = false;
  inbound();
  await waitFor(() => expect(awaitingStow()).toHaveTextContent(/^Received, not in a pick bin8$/));
});

it('Inbound and the Ops Console state the same units still to place', async () => {
  inbound();
  const console_ = renderHook(() => useWorkObligationRows(), { wrapper });
  await waitFor(() => expect(console_.result.current.rows.map((r) => r.label)).toEqual(['2 stow tasks · 8 units']));
  await waitFor(() => expect(awaitingStow()).toHaveTextContent(/^Received, not in a pick bin8$/));
});
