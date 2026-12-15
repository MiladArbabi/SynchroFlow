/**
 * SF-UX-FREE-SCAN-CONSOLIDATION-001 (L1.3) Attempt 2B — persistent, tenant-
 * scoped Free Scan execution owner (FS-D35–D49, OD-1–OD-4).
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
jest.mock('../../../../modules/wms/src/ui/pages/ReturnSessionPage', () => ({ __esModule: true,
  default: (p: any) => <div data-testid="return-intake" data-job={p.returnJobId}><button onClick={p.onComplete}>Finish intake</button></div> }));
jest.mock('../../../../modules/wms/src/ui/components/CountSetupDialog', () => ({ __esModule: true,
  default: (p: any) => <div role="dialog" aria-label="Reconcile inventory">
    <button onClick={() => void p.onCreate({ scope: 'locations', location_codes: ['A-1'], assigned_to: null })}>Create count</button>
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
  mockStow.props = []; originMounts = 0; ctx = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  jest.spyOn(client, 'invalidateQueries');
  get.mockImplementation(async (url: string) => ({ data: url.includes('free-stow/preview') ? { enabled: true } : {} }));
  post.mockResolvedValue({ data: {} });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: any, _o: any, fn: any) => fn({}) } });
  setWarehouseScannerBusy(false);
});

describe('FS-D03/D04/D18/D28 — execution opens over the mounted originating screen', () => {
  it('global Free Stow overlays the origin without navigation; exit restores it with state intact', async () => {
    render(<Shell />);
    fireEvent.click(screen.getByRole('button', { name: 'origin state 0' }));
    fireEvent.click(await readyStowTile());
    expect(screen.getByRole('dialog', { name: 'Free Stow' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Free Scan' })).toBeNull();
    expect(loc()).toBe(ORIGIN);
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    expect(screen.queryByRole('dialog', { name: 'Free Stow' })).toBeNull();
    expect(screen.getByRole('button', { name: 'origin state 1' })).toBeInTheDocument();
    expect(originMounts).toBe(1);
    expect(loc()).toBe(ORIGIN);
  });
});

describe('FS-D36/D41 — global and Warehouse-local entry share one authority', () => {
  it('local start renders the same execution with the same adapter instance', async () => {
    render(<Shell />);
    const shared = ctx!.authorities.freeStowRecovery;
    act(() => ctx!.start('free_stow'));
    expect(screen.getByRole('dialog', { name: 'Free Stow' })).toBeInTheDocument();
    // 2C FS-D45: the execution receives an instance-bound view of the SAME
    // shared authority (same scope, same pending record), never a second one.
    const bound = mockStow.props.at(-1).recovery;
    expect(bound.scopeKey).toBe(shared.scopeKey);
    expect(ctx!.authorities.freeStowRecovery).toBe(shared);
    expect(bound.read()).toEqual(shared.read());
    // A second request while one execution owns the scanner is refused.
    act(() => ctx!.start('problem_bin'));
    expect(screen.queryByRole('dialog', { name: 'Register into Problem Bin' })).toBeNull();
  });
});

describe('FS-D37/D45 — workflow-instance identity', () => {
  it('an exit callback from a superseded instance cannot end the current one', async () => {
    render(<Shell />);
    act(() => ctx!.start('free_stow'));
    const staleExit = mockStow.props.at(-1).onExit;
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    act(() => ctx!.start('free_stow'));
    act(() => staleExit());
    expect(screen.getByRole('dialog', { name: 'Free Stow' })).toBeInTheDocument();
  });
});

describe('FS-D38/D39 — close and unmount are not cancellation', () => {
  it('logout during an in-flight write keeps the write-ahead record; re-login recovers it without replay', async () => {
    const first = render(<Shell />);
    act(() => { ctx!.registerConsumer(); }); // a Warehouse consumer demands readiness
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    let release!: (v: unknown) => void;
    post.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const inFlight = ctx!.authorities.freeStowRecovery.submit(body);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    first.unmount(); // logout / tenant switch unmounts the shell owner
    release({ data: {} });
    await expect(inFlight).rejects.toThrow();
    const pending = readPendingFreeStow({ shopId: 7, userId: 9 });
    expect(pending?.body).toEqual(expect.objectContaining(body));
    render(<Shell />);
    expect(ctx!.authorities.freeStowRecovery.read()).toEqual(pending);
    get.mockRejectedValueOnce(new Error('offline'));
    await expect(ctx!.authorities.freeStowRecovery.check()).rejects.toThrow();
    expect(readPendingFreeStow({ shopId: 7, userId: 9 })).toEqual(pending);
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('FS-D37/D38/D46 — tenant, generation and revocation fencing is irreversible', () => {
  it('a same-shop session generation change retires the old adapter before dispatch', async () => {
    const view = render(<Shell />);
    act(() => { ctx!.registerConsumer(); }); // a Warehouse consumer demands readiness
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    const old = ctx!.authorities.freeStowRecovery;
    act(() => { advanceSessionGeneration(); });
    view.rerender(<Shell />);
    await expect(old.submit(body)).rejects.toThrow(/unavailable|Account changed/);
    expect(post).not.toHaveBeenCalled();
    expect(() => old.read()).toThrow();
  });

  it('a tenant change retires the old adapter', async () => {
    const view = render(<Shell />);
    act(() => { ctx!.registerConsumer(); }); // a Warehouse consumer demands readiness
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    const old = ctx!.authorities.problemBinRecovery;
    mockUser = { id: 9, shop_id: 8, role: 'owner' };
    view.rerender(<Shell />);
    expect(() => old.read()).toThrow(/Account changed/);
    expect(ctx!.authorities.problemBinRecovery).not.toBe(old);
  });

  it('revocation ends execution, retains pending, and restoration never revives the old adapter', async () => {
    const view = render(<Shell />);
    act(() => { ctx!.registerConsumer(); }); // a Warehouse consumer demands readiness
    await waitFor(() => expect(ctx!.authorities.freeStowRecovery.writesEnabled).toBe(true));
    const old = ctx!.authorities.freeStowRecovery;
    act(() => ctx!.start('free_stow'));
    mockOperations = false;
    view.rerender(<Shell />);
    expect(screen.queryByRole('dialog', { name: 'Free Stow' })).toBeNull();
    expect(() => old.read()).toThrow(); // OD-3: no recovery access while revoked
    expect(() => ctx!.authorities.freeStowRecovery.read()).toThrow();
    mockOperations = true;
    view.rerender(<Shell />);
    expect(() => old.read()).toThrow();
    await expect(old.submit(body)).rejects.toThrow();
    expect(ctx!.authorities.freeStowRecovery).not.toBe(old);
    expect(ctx!.authorities.freeStowRecovery.read()).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('FS-D47 — bidirectional scanner arbitration', () => {
  it('Warehouse scanner ownership suspends global entry; an execution does too and launchers never stack', async () => {
    render(<Shell />);
    const trigger = screen.getByRole('button', { name: 'Free Scan' });
    act(() => setWarehouseScannerBusy(true));
    expect(trigger).toBeDisabled();
    act(() => setWarehouseScannerBusy(false));
    expect(trigger).not.toBeDisabled();
    act(() => ctx!.start('free_stow'));
    expect(trigger).toBeDisabled();
    expect(ctx!.active && ctx!.executionActive).toBe(true);
    act(() => ctx!.openLauncher());
    expect(screen.queryByRole('dialog', { name: 'Free Scan' })).toBeNull();
  });
});

describe('FS-D40/D49/OD-4 — exact, operation-specific refresh', () => {
  // 2C correction: an exit is not a confirmed operation (confirmed refresh
  // coverage lives in FreeScanExecutionProvider.l13-2c).
  it('Free Stow exit without an operation invalidates nothing', async () => {
    render(<Shell />);
    act(() => ctx!.start('free_stow'));
    fireEvent.click(screen.getByRole('button', { name: 'Exit Free Stow' }));
    expect(invalidated()).toEqual([]);
  });
});

describe('OD-2 — Return intake in the overlay; decision handoff restores origin (FS-D48)', () => {
  it('intake runs in place; leaving without an operation refreshes nothing', async () => {
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Scan a Return' }));
    fireEvent.click(screen.getByRole('button', { name: 'Identify intake' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to intake' }));
    expect(screen.getByTestId('return-intake')).toHaveAttribute('data-job', 'job 7');
    expect(loc()).toBe(ORIGIN);
    fireEvent.click(screen.getByRole('button', { name: 'Finish intake' }));
    expect(screen.queryByTestId('return-intake')).toBeNull();
    expect(loc()).toBe(ORIGIN);
    expect(invalidated()).toEqual([]);
  });

  it('decision navigates explicitly and Back restores path, query, hash and navigation state', async () => {
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Scan a Return' }));
    fireEvent.click(screen.getByRole('button', { name: 'Identify decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open return decision' }));
    expect(loc()).toBe('/returns/items?returnJobId=job%208|null');
    fireEvent.click(screen.getByRole('button', { name: 'Back to where you were' }));
    expect(loc()).toBe(ORIGIN);
  });

  it('an origin stashed under an older session generation is never restored', async () => {
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Find Replacement' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enter context' }));
    expect(loc()).toBe('/warehouse/problem-center?findReplacement=cycle%201|null');
    expect(screen.getByRole('button', { name: 'Back to where you were' })).toBeInTheDocument();
    act(() => { advanceSessionGeneration(); });
    // The screen rendered before the change still shows Back; using it must not restore.
    fireEvent.click(screen.getByRole('button', { name: 'Back to where you were' }));
    expect(loc()).toBe('/warehouse/problem-center?findReplacement=cycle%201|null');
  });
});

describe('OD-1 — Reconcile opens locally; Count handoff keeps the origin', () => {
  it('creating a count refreshes count tasks and hands off to the existing Count route', async () => {
    post.mockResolvedValueOnce({ data: { task: { recount_task_id: 'task 1' } } });
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Reconcile Inventory' }));
    expect(screen.getByRole('dialog', { name: 'Reconcile inventory' })).toBeInTheDocument();
    expect(loc()).toBe(ORIGIN);
    fireEvent.click(screen.getByRole('button', { name: 'Create count' }));
    await waitFor(() => expect(loc()).toBe('/warehouse/operations?countTaskId=task%201|null'));
    expect(post).toHaveBeenCalledWith('/api/v1/wms/recount-tasks', { scope: 'locations', location_codes: ['A-1'], assigned_to: null });
    expect(invalidated()).toEqual(['["wms","recount-tasks"]']);
  });

  it('without the Count entitlement the existing upgrade prompt opens instead', async () => {
    mockRecount = false;
    render(<Shell />);
    fireEvent.click(within(await launcher()).getByRole('button', { name: 'Reconcile Inventory' }));
    expect(screen.getByRole('dialog', { name: 'Upgrade' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Reconcile inventory' })).toBeNull();
  });
});
