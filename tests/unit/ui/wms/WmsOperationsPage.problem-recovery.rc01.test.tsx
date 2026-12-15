/**
 * SF-PICK-ASSIGN-01 Correction 003 (REVIEW-001 M2) — web Pick write callbacks
 * on the real WmsOperationsPage. Consequential writes (scan, exception,
 * completion, custody ack) must never POST /claim: a missing generation is
 * restored through the read-only GET pick-session, the cache survives
 * unrelated 409s and is dropped only on ownership/generation refusals.
 */
import React from 'react';
import type { ReactNode } from 'react';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { FreeScanExecutionProvider } from 'runtime/freeScan/FreeScanExecutionProvider';

// L1.3 FS-D35/D36 — the Free Stow, Problem Bin and physical-presence
// authorities moved from the page to the persistent shell owner. The page
// still hands the SAME shared instances to WmsModuleFT2, so every guarantee
// below is asserted through the real page under the real owner.
function ShellHostedOperationsPage() {
  return <FreeScanExecutionProvider><WmsOperationsPage/></FreeScanExecutionProvider>;
}
import { readPendingProblemBin, savePendingProblemBin } from '../../../../modules/wms/src/ui/problemBinPendingRecovery';
import { axiosInstance } from 'api/axiosConfig';

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  return function W({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));
let mockUser = { id: 3, shop_id: 1, role: 'operator' };
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true }) }) }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => true, hasResolved: true }) }));
jest.mock('pages/wms/useWms', () => ({
  useWms: () => ({
    data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(), stowTasks: [], settings: null,
    openReceiveJobs: [], recountTasks: [], recountLocked: false, recountTasksSettled: true,
    openingInventory: null, refetchOpeningInventory: jest.fn(),
  }),
}));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));

const mockProps: { current: Record<string, any> } = { current: {} };
const mockSubmitScan = jest.fn();
jest.mock('@lasyncro/wms', () => ({
  ...jest.requireActual('../../../../modules/wms/src/ui/pickPendingRecovery'),
  ...jest.requireActual('../../../../modules/wms/src/ui/problemBinPendingRecovery'),
  isUncertainPickOutcome: jest.requireActual('../../../../modules/wms/src/ui/pages/PickSessionPage').isUncertainPickOutcome,
  WmsModuleFT2: (props: Record<string, any>) => { mockProps.current = props; return null; },
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: mockSubmitScan, rejectedScans: [], dismissRejectedScan: jest.fn() }),
  useWebPush: jest.fn(),
  WmsConnectionBadge: () => null,
}));


const post = axiosInstance.post as jest.Mock;
const get = axiosInstance.get as jest.Mock;
const scope = { shopId: 1, userId: 3 };
const receipt = (body: any) => ({ status: 'recorded', operation_identity: body.device_event_id, operator_id: 3,
  result: { context: 'free_scan', lasyncro_unit_id: body.lasyncro_unit_id, problem_bin_location: body.problem_bin_location,
    quarantine_reason: body.quarantine_reason, problem_task_id: '22345678-1234-4234-8234-123456789abc', source_location: 'BIN-1', source_status: 'stowed' } });
beforeEach(() => {
  localStorage.clear(); jest.clearAllMocks(); mockUser = { id: 3, shop_id: 1, role: 'operator' };
  get.mockResolvedValue({ data: {} }); post.mockResolvedValue({ data: {} });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: string, _opts: any, run: any) => run({}) } });
});
function mount() { return render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>, { wrapper: wrapper() }); }
const historicalBody = { device_event_id: '12345678-1234-4234-8234-123456789abc',
  lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', quarantine_reason: 'routine' as const };
const historical = { ...scope, version: 1 as const, context: 'free_scan' as const, body: historicalBody };

test('navigation and remount retain historical pending and permit receipt reads', async () => {
  savePendingProblemBin(historical);
  const view = mount();
  view.unmount();
  mount();
  const recovery = mockProps.current.problemBinRecovery;
  expect(recovery.writesEnabled).toBe(false);
  expect(recovery.read()).toEqual(historical);
  get.mockResolvedValue({ data: { status: 'unresolved', operation_identity: historicalBody.device_event_id } });
  await expect(recovery.check()).rejects.toThrow();
  await expect(recovery.submit('LSU-b', 'PROBLEM', 'routine')).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
  get.mockResolvedValue({ data: receipt(historicalBody) });
  await recovery.check();
  expect(readPendingProblemBin(scope)).toBeNull();
});

test('account switch during historical outcome read fences stale results including switch back', async () => {
  savePendingProblemBin(historical);
  const view = mount();
  let release!: (result: unknown) => void;
  get.mockImplementation(url => String(url).endsWith('/outcome')
    ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ data: {} }));
  const oldRecovery = mockProps.current.problemBinRecovery;
  const first = oldRecovery.check();
  await waitFor(() => expect(release).toBeDefined());
  mockUser = { id: 4, shop_id: 2, role: 'operator' };
  view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);
  expect(mockProps.current.problemBinRecovery.read()).toBeNull();
  expect(() => oldRecovery.read()).toThrow();
  mockUser = { id: 3, shop_id: 1, role: 'operator' };
  view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);
  release({ data: receipt(historicalBody) });
  await expect(first).rejects.toThrow();
  expect(readPendingProblemBin(scope)).toEqual(historical);
});

test('the host sends register and collect to the physical presence endpoint with session fencing', async () => {
  const view = mount();
  const adapter = mockProps.current.physicalPresence;
  const operation_id = historicalBody.device_event_id;
  const register = { action: 'register', operation_id, unit: 'LSU-a', bin: 'PROBLEM', previous: null };
  const collect = { action: 'collect', operation_id: '22345678-1234-4234-8234-123456789abc', unit: 'LSU-a', registration: operation_id };
  post.mockImplementation(async (_url, op) => ({ data: { operation_id: op.operation_id, action: op.action, location: 'PROBLEM' } }));
  await expect(adapter.submit(register)).resolves.toEqual({ operation_id, action: 'register', location: 'PROBLEM' });
  await expect(adapter.submit(collect)).resolves.toEqual({ operation_id: collect.operation_id, action: 'collect', location: 'PROBLEM' });
  expect(post.mock.calls.map(([url, request]) => [url, request])).toEqual([
    ['/api/v1/wms/problem-bin/physical-presence', register],
    ['/api/v1/wms/problem-bin/physical-presence', collect],
  ]);
  mockUser = { id: 4, shop_id: 2, role: 'operator' };
  view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);
  await expect(adapter.submit(register)).rejects.toThrow('Account changed');
  expect(post).toHaveBeenCalledTimes(2);
});
