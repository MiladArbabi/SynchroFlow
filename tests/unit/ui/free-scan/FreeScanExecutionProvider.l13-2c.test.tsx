/**
 * SF-UX-FREE-SCAN-CONSOLIDATION-001 (L1.3) Attempt 2C — corrections:
 * FS-D45 workflow-instance fencing of asynchronous actions, FS-D47 scanner
 * ownership during entry modals, FS-D49 confirmed-only, exact refresh.
 *
 * The real provider, trigger, adapters, fence and origin store run here. Only
 * the canonical operational screens (covered by their own suites) and the
 * transport are stubbed, so ownership, fencing and handoff are what is proved.
 */
import React, { useEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GlobalFreeScanButton from 'components/OpsConsole/GlobalFreeScanButton';
import { FreeScanExecutionProvider, useFreeScanExecution, type FreeScanExecutionContextValue } from 'runtime/freeScan/FreeScanExecutionProvider';
import { useFreeScanOriginReturn } from 'runtime/freeScan/useFreeScanOriginReturn';
import { setWarehouseScannerBusy } from 'utils/warehouseScannerOwnership';
import { advanceSessionGeneration } from 'utils/authStore';
import { axiosInstance } from 'api/axiosConfig';
import { readPendingFreeStow } from '../../../../modules/wms/src/ui/freeStowPendingRecovery';

let mockUser: { id: number; shop_id: number; role: string } = { id: 9, shop_id: 7, role: 'owner' };
let mockOperations = true;
let mockRecount = true;
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({
  isResolved: true,
  decide: (id: string) => ({ allowed: id === 'warehouse.operations' ? mockOperations : true }),
}) }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => mockRecount, hasResolved: true }) }));
jest.mock('pages/problem-center/useProblemCenterAccess', () => ({ useProblemCenterAccess: () => ({ canAccess: true, canResolve: true }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock('pages/ft2-pages/VariantDetailModalHost', () => ({ renderCanonicalScanEntity: () => null }));
// MI-D04: Count setup reads readiness; these suites are not first entry.
jest.mock('hooks/useActivationChecklist', () => ({ FIRST_ENTRY_COUNT_KEY: 'first-entry-count', useActivationChecklist: () => ({ firstEntry: false, firstEntryItems: [] }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }), useWarehouseGridOccupancy: () => ({ data: undefined }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: (p: any) => p.open ? <div role="dialog" aria-label="Upgrade" /> : null }));
jest.mock('pages/ft2-pages/UnitLabelingWorkflow', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/problem-center/GlobalReplacementFinderDialog', () => ({ __esModule: true,
  default: (p: any) => <div role="dialog" aria-label="Find Replacement"><button onClick={() => p.onEnterContext({ cycle_id: 'cycle 1' })}>Enter context</button></div> }));
jest.mock('pages/returns/ReturnScanDialog', () => ({ __esModule: true, default: (p: any) => <div role="dialog" aria-label="Scan a return">
  <button onClick={() => p.onResolved({ returnJobId: 'job 7', status: 'in_progress' })}>Identify intake</button>
  <button onClick={() => p.onResolved({ returnJobId: 'job 8', status: 'awaiting_decision' })}>Identify decision</button>
</div> }));
const mockStow: { props: any[] } = { props: [] };
jest.mock('../../../../modules/wms/src/ui/pages/FreeStowSessionPage', () => ({ __esModule: true, default: (p: any) => {
  mockStow.props.push(p);
  return <div><button onClick={p.onExit}>Exit Free Stow</button></div>;
} }));
const mockReturn: { props: any[] } = { props: [] };
jest.mock('../../../../modules/wms/src/ui/pages/ReturnSessionPage', () => ({ __esModule: true, default: (p: any) => {
  mockReturn.props.push(p);
  return <div data-testid="return-intake" data-job={p.returnJobId}><button onClick={p.onComplete}>Finish intake</button></div>;
} }));
const mockPresence: { props: any[] } = { props: [] };
jest.mock('../../../../modules/wms/src/ui/components/ProblemBinPresenceFlow', () => ({ __esModule: true, default: (p: any) => {
  mockPresence.props.push(p);
  return <button onClick={p.onExit}>Exit Problem Bin</button>;
} }));
jest.mock('../../../../modules/wms/src/ui/components/CountSetupDialog', () => ({ __esModule: true,
  default: (p: any) => <div role="dialog" aria-label="Reconcile inventory">
    <button onClick={() => void p.onCreate({ scope: 'locations', location_codes: ['A-1'], assigned_to: null }).catch(() => undefined)}>Create count</button>
    <button onClick={p.onClose}>Cancel count</button>
  </div> }));

const get = axiosInstance.get as jest.Mock;
const post = axiosInstance.post as jest.Mock;
const body = { source_scan: 'A', destination_scan: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' };

let ctx: FreeScanExecutionContextValue | null = null;
let originMounts = 0;
function Probe() { ctx = useFreeScanExecution(); return null; }
function Loc() {
  const location = useLocation();
  return <span data-testid="loc">{`${location.pathname}${location.search}${location.hash}|${JSON.stringify(location.state ?? null)}`}</span>;
}
function Origin() {
  const [count, setCount] = useState(0);
  useEffect(() => { originMounts += 1; }, []);
  return <div><Loc /><button onClick={() => setCount(c => c + 1)}>{`origin state ${count}`}</button></div>;
}
function Destination({ target }: { target: string }) {
  const back = useFreeScanOriginReturn(target);
  return <div><Loc />{back.available && <button onClick={() => back.back()}>Back to where you were</button>}</div>;
}

let client: QueryClient;
function Shell() {
  return <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[{ pathname: '/reports', search: '?range=30', hash: '#top', state: { tab: 'sales' } }]}>
      <FreeScanExecutionProvider>
        <GlobalFreeScanButton />
        <Probe />
        <Routes>
          <Route path="/reports" element={<Origin />} />
          <Route path="/returns/items" element={<Destination target="return-decision:job 8" />} />
          <Route path="/warehouse/operations" element={<Loc />} />
          <Route path="/warehouse/problem-center" element={<Destination target="replacement:cycle 1" />} />
        </Routes>
      </FreeScanExecutionProvider>
    </MemoryRouter>
  </QueryClientProvider>;
}

const ORIGIN = '/reports?range=30#top|{"tab":"sales"}';
const loc = () => screen.getByTestId('loc').textContent;
const invalidated = () => (client.invalidateQueries as jest.Mock).mock.calls.map(([f]) => JSON.stringify(f.queryKey));
async function launcher() {
  fireEvent.click(screen.getByRole('button', { name: 'Free Scan' }));
  return screen.getByRole('dialog', { name: 'Free Scan' });
}
async function readyStowTile() {
  const dialog = await launcher();
  const tile = within(dialog).getByRole('button', { name: 'Free Stow' });
  await waitFor(() => expect(tile).not.toBeDisabled());
  return tile;
}

beforeEach(() => {
  localStorage.clear(); jest.clearAllMocks();
  mockUser = { id: 9, shop_id: 7, role: 'owner' }; mockOperations = true; mockRecount = true;
  mockStow.props = []; mockReturn.props = []; mockPresence.props = []; originMounts = 0; ctx = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  jest.spyOn(client, 'invalidateQueries');
  get.mockImplementation(async (url: string) => ({ data: url.includes('free-stow/preview') ? { enabled: true } : {} }));
  post.mockResolvedValue({ data: {} });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: any, _o: any, fn: any) => fn({}) } });
  setWarehouseScannerBusy(false);
});


function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const WAREHOUSE = ['["wms","batches"]', '["wms","stow-tasks"]', '["wms","settings"]', '["wms","receive-jobs","open"]', '["wms","recount-tasks"]'];
const LOCATION = ['["floor-planning","grid","occupancy"]', '["floor-planning","variant-bins"]', '["floor-planning","bin-stats"]', '["floor-planning","bin-log"]', '["wms","live-activity"]'];

it('FS-D50 admits Free Stow without a no-query readiness request', async () => {
  render(<Shell />);
  await readyStowTile();
  expect(get.mock.calls.filter(([url]) => url.includes('free-stow/preview'))).toEqual([]);
});

describe('FS-D45 — asynchronous actions are fenced by workflow instance', () => {
  it('a Free Stow read that completes after close and reopen is rejected; the new instance has its own adapter', async () => {
    render(<Shell />);
    act(() => { ctx!.registerConsumer(); });
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    act(() => ctx!.start('free_stow'));
    const first = mockStow.props.at(-1).recovery;
    const late = deferred<{ data: unknown }>();
    get.mockImplementationOnce(() => late.promise);
    const stale = first.preview({ source_scan: 'A' });
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    act(() => ctx!.start('free_stow'));
    const second = mockStow.props.at(-1).recovery;
    expect(second).not.toBe(first);
    late.resolve({ data: { enabled: true } });
    await expect(stale).rejects.toThrow(/Workflow closed/);
    await expect(first.preview({ source_scan: 'A' })).rejects.toThrow(/Workflow closed/);
  });

  it('a superseded Free Stow instance cannot dispatch a write', async () => {
    render(<Shell />);
    act(() => { ctx!.registerConsumer(); });
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    act(() => ctx!.start('free_stow'));
    const first = mockStow.props.at(-1).recovery;
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    act(() => ctx!.start('free_stow'));
    await expect(first.submit({ source_scan: 'A', destination_scan: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' })).rejects.toThrow(/Workflow closed/);
    expect(post).not.toHaveBeenCalled();
  });

  it('a Return intake read from a closed instance cannot reach the reopened intake', async () => {
    render(<Shell />);
    const openIntake = async () => {
      fireEvent.click(within(await launcher()).getByRole('button', { name: 'Scan a Return' }));
      fireEvent.click(screen.getByRole('button', { name: 'Identify intake' }));
      fireEvent.click(screen.getByRole('button', { name: 'Continue to intake' }));
      return mockReturn.props.at(-1);
    };
    const first = await openIntake();
    const late = deferred<{ data: unknown }>();
    get.mockImplementationOnce(() => late.promise);
    const stale = first.onFetchReturnJob('job 7');
    fireEvent.click(screen.getByRole('button', { name: 'Finish intake' }));
    const second = await openIntake();
    expect(second.onFetchReturnJob).not.toBe(first.onFetchReturnJob);
    late.resolve({ data: { data: { id: 'job 7' } } });
    await expect(stale).rejects.toThrow(/Workflow closed/);
    await expect(first.onAddReturnLine('job 7', { scannedValue: 'X', quantityReceived: 1, itemCondition: 'resellable' })).rejects.toThrow(/Workflow closed/);
    expect(post).not.toHaveBeenCalled();
  });

  it('a Count created after its setup was closed and reopened refreshes but never hands off', async () => {
    const created = deferred<{ data: unknown }>();
    post.mockImplementationOnce(() => created.promise);
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Reconcile Inventory' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create count' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel count' }));
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Reconcile Inventory' }));
    await act(async () => { created.resolve({ data: { task: { recount_task_id: 'task 1' } } }); });
    expect(loc()).toBe(ORIGIN);
    expect(screen.getByRole('dialog', { name: 'Reconcile inventory' })).toBeInTheDocument();
    expect(invalidated()).toEqual(['["wms","recount-tasks"]']);
  });
});

describe('FS-D49 — refresh follows confirmed operations only, with exact authorities', () => {
  it('opening and exiting without an operation refreshes nothing', async () => {
    render(<Shell />);
    act(() => ctx!.start('free_stow'));
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    act(() => ctx!.start('problem_bin'));
    fireEvent.click(screen.getByRole('button', { name: 'Exit Problem Bin' }));
    expect(invalidated()).toEqual([]);
  });

  it('a confirmed Free Stow movement refreshes Warehouse, location, Inventory and Overview consumers', async () => {
    render(<Shell />);
    act(() => { ctx!.registerConsumer(); });
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    act(() => ctx!.start('free_stow'));
    const recovery = mockStow.props.at(-1).recovery;
    const moved = { mode: 'quantity', representation: 'aggregate_counted', source_scan: 'A', destination_scan: 'B', product_scan: 'EAN',
      variant_id: '11111111-1111-4111-8111-111111111111', quantity: 3, custody_version: 'a'.repeat(64) };
    get.mockImplementation(async (url: string) => {
      if (url.includes('free-stow/preview')) return { data: { enabled: true } };
      const p = readPendingFreeStow({ shopId: 7, userId: 9 })!;
      return { data: { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.body.operation_id, request: p.body,
        result: { context: 'free_stow', operation_id: p.body.operation_id, ...moved, source_location: 'A', destination_location: 'B',
          verification: 'aggregate_count', scanned_unit_ids: [] } } };
    });
    await expect(recovery.submit(moved)).resolves.toEqual({ quantity: 3 });
    const keys = invalidated();
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set([...WAREHOUSE, ...LOCATION, '["products","catalog"]', '["overview"]']));
  });

  it('a confirmed Problem Bin registration refreshes Warehouse, location, Problem Center, Inventory and Overview', async () => {
    render(<Shell />);
    act(() => ctx!.start('problem_bin'));
    const adapter = mockPresence.props.at(-1).adapter;
    post.mockImplementation(async (_url: string, op: any) => ({ data: { operation_id: op.operation_id, action: op.action, location: 'PROBLEM' } }));
    await adapter.submit({ action: 'register', operation_id: '12345678-1234-4234-8234-123456789abc', unit: 'LSU-a', bin: 'PROBLEM', previous: null });
    expect(new Set(invalidated())).toEqual(new Set([...WAREHOUSE, ...LOCATION, '["problem-center"]', '["products","catalog"]', '["overview"]']));
  });

  it('a refused Problem Bin registration refreshes nothing', async () => {
    render(<Shell />);
    act(() => ctx!.start('problem_bin'));
    const adapter = mockPresence.props.at(-1).adapter;
    post.mockRejectedValueOnce(Object.assign(new Error('refused'), { response: { status: 409 } }));
    await expect(adapter.submit({ action: 'register', operation_id: '12345678-1234-4234-8234-123456789abc', unit: 'LSU-a', bin: 'PROBLEM', previous: null })).rejects.toThrow();
    expect(invalidated()).toEqual([]);
  });

  it('Return lines refresh the job; completion refreshes Returns, Inventory, Overview and Warehouse', async () => {
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Scan a Return' }));
    fireEvent.click(screen.getByRole('button', { name: 'Identify intake' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to intake' }));
    const intake = mockReturn.props.at(-1);
    await intake.onAddReturnLine('job 7', { scannedValue: 'X', quantityReceived: 1, itemCondition: 'resellable' });
    expect(invalidated()).toEqual(['["return-job","job 7"]']);
    (client.invalidateQueries as jest.Mock).mockClear();
    await intake.onCompleteReturnJob('job 7', {});
    expect(new Set(invalidated())).toEqual(new Set(['["return-job","job 7"]', '["returns"]', '["products","catalog"]', '["overview"]', ...WAREHOUSE]));
    (client.invalidateQueries as jest.Mock).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Finish intake' }));
    expect(invalidated()).toEqual([]);
  });
});

describe('FS-D47 — scanner ownership covers entry modals as well as execution', () => {
  it('any open Free Scan surface owns the scanner; closing returns it', async () => {
    render(<Shell />);
    expect(ctx!.scannerOwned).toBe(false);
    const dialog = await launcher();
    expect(ctx!.scannerOwned).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Scan Info' }));
    expect(ctx!.scannerOwned).toBe(true);
    act(() => ctx!.start('free_stow'));
    expect(ctx!.scannerOwned).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    expect(ctx!.scannerOwned).toBe(false);
  });

  it('the global entry never suspends itself while its own surface is open', async () => {
    render(<Shell />);
    await launcher();
    expect(screen.getByRole('button', { name: 'Free Scan', hidden: true })).not.toBeDisabled();
  });
});
