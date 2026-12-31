/** MAP-05 P5-B S3 — one Ops Console row for stow and one for return decisions (B4, B6, B8, B9).
 * Real hook and react-query; the transport, the plan and the session are replaced. */
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { AuthContext } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useWorkObligationRows } from 'components/OpsConsole/useWorkObligationRows';

let mockDenied: string[] = [];
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: (id: string) => ({ allowed: !mockDenied.includes(id) }) }) }));
const get = axiosInstance.get as jest.Mock;
const STOW = '/api/v1/wms/stow-tasks', RETURNS = '/api/v1/modules/returns/items';
const task = (id: string, quantity = 5, extra = {}) => ({ stow_task_id: id, quantity, quantity_placed: 0, quantity_excepted: 0, status: 'pending', ...extra });
const group = (id: string, lines = 1) => ({ return_job_id: id, lines: Array.from({ length: lines }, (_, i) => ({ id: `${id}-${i}` })) });

let answers: Record<string, unknown>;
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function show(queries = client()) {
  get.mockImplementation(async (url: string) => { const a = answers[url]; if (a instanceof Error) throw a; return { data: a }; });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queries },
    createElement(AuthContext.Provider, { value: { user: { id: 1, shop_id: 2, role: 'owner' } } as never }, children));
  return renderHook(() => useWorkObligationRows(), { wrapper });
}
const refused = Object.assign(new Error('forbidden'), { response: { status: 403 } });
beforeEach(() => { mockDenied = []; get.mockReset(); answers = { [STOW]: { stow_tasks: [] }, [RETURNS]: { data: [] } }; });

it('B6a, B3c shows one row for all stow tasks and one for the returns, counted as their pages count them', async () => {
  answers = { [STOW]: { stow_tasks: [task('a'), task('b', 5, { status: 'in_progress', quantity_placed: 2 })] }, [RETURNS]: { data: [group('r1', 2), group('r2'), group('r3')] } };
  const view = show();
  await waitFor(() => expect(view.result.current.rows).toHaveLength(2));
  expect(view.result.current.rows.map((r) => [r.label, r.action])).toEqual([
    ['2 stow tasks · 8 units', { kind: 'navigate', label: 'Open stow', route: '/warehouse/operations' }],
    ['3 returns need a decision', { kind: 'navigate', label: 'Review returns', route: '/returns/items' }],
  ]);
  expect(view.result.current.unavailable).toEqual([]);
});

it('opens the task itself when there is exactly one', async () => {
  answers[STOW] = { stow_tasks: [task('only one', 1)] };
  const view = show();
  await waitFor(() => expect(view.result.current.rows).toHaveLength(1));
  expect(view.result.current.rows[0]).toMatchObject({ label: '1 stow task · 1 unit', action: { route: '/warehouse/operations?warehouseFocus=stow&stowTaskId=only%20one' } });
});

it('B6b, B9a clears a row once its list is empty', async () => {
  answers = { [STOW]: { stow_tasks: [task('a')] }, [RETURNS]: { data: [group('r1')] } };
  const queries = client(), view = show(queries);
  await waitFor(() => expect(view.result.current.rows).toHaveLength(2));
  answers = { [STOW]: { stow_tasks: [] }, [RETURNS]: { data: [] } };
  await queries.invalidateQueries();
  await waitFor(() => expect(view.result.current.rows).toEqual([]));
  expect(view.result.current.unavailable).toEqual([]);
});

it('B4 names a source that failed and still shows the other', async () => {
  answers = { [STOW]: new Error('down'), [RETURNS]: { data: [group('r1')] } };
  const view = show();
  await waitFor(() => expect(view.result.current.unavailable).toEqual(['Stow tasks']));
  await waitFor(() => expect(view.result.current.rows.map((r) => r.label)).toEqual(['1 return needs a decision']));
});

it('B8d a refused read is no row and no failure', async () => {
  answers = { [STOW]: refused, [RETURNS]: refused };
  const view = show();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.result.current).toEqual({ rows: [], unavailable: [], pending: false }));
});

it('B8a Basic and Core request nothing', () => {
  mockDenied = ['overview.live_map'];
  expect(show().result.current).toEqual({ rows: [], unavailable: [], pending: false });
  expect(get).not.toHaveBeenCalled();
});

it('B8c a plan that loses live work does not show the answer it left behind', async () => {
  answers = { [STOW]: { stow_tasks: [task('a')] }, [RETURNS]: { data: [group('r1')] } };
  const view = show();
  await waitFor(() => expect(view.result.current.rows).toHaveLength(2));
  mockDenied = ['overview.live_map'];
  view.rerender();
  expect(view.result.current.rows).toEqual([]);
});

it.each([['warehouse.operations', '1 return needs a decision'], ['returns.intake', '1 stow task · 5 units']])('without %s only the other row is there', async (capability, label) => {
  mockDenied = [capability];
  answers = { [STOW]: { stow_tasks: [task('a')] }, [RETURNS]: { data: [group('r1')] } };
  const view = show();
  await waitFor(() => expect(view.result.current.rows.map((r) => r.label)).toEqual([label]));
  expect(get).toHaveBeenCalledTimes(1);
});
