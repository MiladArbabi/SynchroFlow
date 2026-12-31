// GH-1191 — completing an Opening Inventory bin must leave the count session.
//
// Production journey: a focused Opening Inventory count
// (/wms?countTaskId=…&warehouseFocus=count) completes its bin, the success
// banner shows, the URL becomes /wms — yet the count execution UI stays
// rendered until a hard reload.
//
// This suite renders the REAL WmsOperationsPage around the REAL WmsModuleFT2
// so the page's own exit wiring (onSessionExit -> setSearchParams({}),
// onRefresh -> useWms.refetch, onCountFinished banner) is exercised end to end.
// @lasyncro/wms is mocked only to hand the page the real module by path (the
// package entry cannot resolve in the frontend Jest project — see
// WmsOperationsPage.openingInventoryCutover.test.tsx) plus inert offline/push
// hooks.
//
// Scheduling modelled, matching production:
//   - react-router v7 routers apply URL changes inside startTransition, so the
//     cleared URL commits AFTER exitSession's setActiveSession(null);
//   - useWms.refetch starts the recount-tasks read, so recountTasksSettled
//     drops to false (useWms: settled = !isFetching) while the URL transition
//     is still pending and recountTasks still holds the pre-completion task.
// useWms is a store read through useSyncExternalStore (as react-query is), and
// refetch flips recountTasksSettled synchronously to open that stale window
// deterministically.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { screen as ux11Screen, within as ux11Within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import { axiosInstance } from 'api/axiosConfig';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

// The ordinary-body Reconcile entry is Free Scan → Reconcile Inventory (96fca5f21).
// S8.1: for owners/admins that entry is the canonical global (topnav) Free
// Scan, which hands off as /wms?freeScanMode=reconcile. This harness performs
// exactly that navigation inside the same router (the page has no local trigger).
function GlobalReconcileEntry() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate('/wms?freeScanMode=reconcile')}>Global Free Scan: Reconcile Inventory</button>;
}
const openReconcileEntry = async () => {
  expect(screen.queryByRole('button', { name: 'Free Scan' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Global Free Scan: Reconcile Inventory' }));
  const dialog = await screen.findByRole('dialog');
  // Usable: the page opened Reconcile itself, not the fallback launcher.
  expect(screen.queryByRole('dialog', { name: 'Free Scan' })).toBeNull();
  return dialog;
};


// WMS-OPS-NEEDS-ATTENTION-01 — WmsOperationsPage passively reads the canonical
// alerts inbox (useAlerts); runtime owns QueryClientProvider. Each render gets a
// fresh, isolated client with the inbox seeded fresh, so no alerts request fires.
function alertsQueryWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  return function AlertsQueryWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const TASK_ID = 'd898681e-3f4f-48e1-b30c-f1452d5071c1';
const LABEL = 'CNT-47-0001';
const OPENING_BIN = 'PICK-01';
const VARIANT = 'bd5cad3a-da2e-4ed3-b553-8a288553a137';
const ME = 7;

jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 7, shop_id: 47, role: 'owner' } }),
}));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useReadyToPack', () => ({
  useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }),
}));
// MI-D04: Count setup reads readiness and stock; this suite is not first entry.
jest.mock('hooks/useActivationChecklist', () => ({ FIRST_ENTRY_COUNT_KEY: 'first-entry-count', useActivationChecklist: () => ({ firstEntry: false, firstEntryItems: [] }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: () => ({ data: undefined }),
  useWarehouseGrid: () => ({ data: { locations: [] } }),
}));
jest.mock('hooks/useSpotlight', () => ({
  useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }),
}));
jest.mock('@lasyncro/wms', () => ({
  WmsModuleFT2: jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(),
  WmsConnectionBadge: () => null,
}));

let mockWms: Record<string, any> = {};
const mockWmsListeners = new Set<() => void>();
function mockSetWms(patch: Record<string, unknown>) {
  mockWms = { ...mockWms, ...patch };
  mockWmsListeners.forEach((listener) => listener());
}
jest.mock('pages/wms/useWms', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const subscribe = (listener: () => void) => {
    mockWmsListeners.add(listener);
    return () => { mockWmsListeners.delete(listener); };
  };
  return { useWms: () => useSyncExternalStore(subscribe, () => mockWms) };
});

const openingTask = (over: Record<string, unknown> = {}) => ({
  recount_task_id: TASK_ID,
  label: LABEL,
  status: 'claimed',
  scope: 'location',
  blind: true,
  assigned_to: ME,
  claimed_by: ME,
  created_at: '2026-09-30T00:00:00.000Z',
  claimed_at: '2026-09-30T00:00:00.000Z',
  claim_generation: 'gen-1191',
  line_count: 1,
  counted_count: 1,
  purpose: 'opening_inventory',
  scope_location_code: OPENING_BIN,
  ...over,
});

// Save Bin Count already persisted: counted_quantity=1, count_method=unit_scan.
const savedLine = {
  recount_line_id: 'line-1191',
  lasyncro_variant_id: VARIANT,
  location_code: OPENING_BIN,
  counted_quantity: 1,
  count_method: 'unit_scan',
  scan_count: 1,
  counted_at: '2026-09-30T00:05:00.000Z',
  skip_reason: null,
  skipped_at: null,
  product_title: 'Reviewer product',
  variant_title: null,
  sku: 'SKU-1191',
  image_url: null,
};

const get = axiosInstance.get as jest.Mock;
const post = axiosInstance.post as jest.Mock;
const linesFetches = () =>
  get.mock.calls.filter(([url]) => url === `/api/v1/wms/recount-tasks/${TASK_ID}/lines`).length;

let search = '';
function LocationProbe() {
  search = useLocation().search;
  return null;
}

const countSessionVisible = () =>
  screen.queryByPlaceholderText('Scan bin barcode') !== null ||
  screen.queryByPlaceholderText('Scan barcode or search products') !== null ||
  screen.queryByRole('button', { name: 'Review & Complete Bin' }) !== null;

const settle = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
};

// The server's answer to a bin scan: these exact codes exist, anything else does not.
const resolveBin = (url: string, body: unknown) => {
  if (url !== '/api/v1/wms/location/resolve') return null;
  const value = (body as { scanned_value: string }).scanned_value;
  return [OPENING_BIN, 'PICK-02'].includes(value) ? { data: { location_code: value } } : null;
};

beforeEach(() => {
  sessionStorage.clear();
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (url: string) =>
    url.endsWith('/lines') ? { data: { lines: [savedLine] } } : { data: {} }
  );
  post.mockImplementation(async (url: string, body: unknown) => resolveBin(url, body) ?? { data: {} });
  mockWms = {
    data: { batches: [] },
    isLoading: false,
    isError: false,
    stowTasks: [],
    settings: null,
    openReceiveJobs: [],
    recountTasks: [openingTask()],
    recountLocked: false,
    recountTasksSettled: true,
    openingInventory: null,
    refetchOpeningInventory: jest.fn().mockResolvedValue(undefined),
    // useWms.refetch starts the recount-tasks read: isFetching -> not settled.
    refetch: () => mockSetWms({ recountTasksSettled: false }),
  };
});

describe('GH-1191 — completed Opening Inventory bin exits to the ordinary WMS body', () => {
  it('the completed count session does not stay or become active again after exit', async () => {
    render(
      <MemoryRouter initialEntries={[`/wms?countTaskId=${TASK_ID}&warehouseFocus=count`]}>
        <WmsOperationsPage />
        <LocationProbe />
        <GlobalReconcileEntry />
      </MemoryRouter>, { wrapper: alertsQueryWrapper() });

    // A. Valid active Opening Inventory count restored from the focused URL.
    const binInput = await screen.findByPlaceholderText('Scan bin barcode');
    expect(new URLSearchParams(search).get('countTaskId')).toBe(TASK_ID);
    expect(new URLSearchParams(search).get('warehouseFocus')).toBe('count');

    fireEvent.change(binInput, { target: { value: OPENING_BIN } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
    // SF-L2.8 UX-11: Review & Complete Bin -> Confirm & Complete (final bin).
    const completeBin = await screen.findByRole('button', { name: 'Review & Complete Bin' });
    await settle();
    const fetchesBeforeExit = linesFetches();

    // B. Final successful completion -> exitSession(label).
    fireEvent.click(completeBin);
    // #1341: completion settles the count, so it is confirmed first.
    expect(post.mock.calls.filter(([url]) => String(url).endsWith(`/recount-tasks/${TASK_ID}/opening-complete`))).toHaveLength(0);
    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/can't change them after completing/)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm & Complete' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/api/v1/wms/recount-tasks/${TASK_ID}/opening-complete`, { claim_generation: "gen-1191" })
    );
    expect(await screen.findByText(`${LABEL} counted and submitted for review.`)).toBeInTheDocument();

    // C. The parent URL is ordinary /wms; the refresh is still in flight and
    // recountTasks still holds the formerly usable task.
    await waitFor(() => expect(search).toBe(''));
    await settle();
    expect(mockWms.recountTasksSettled).toBe(false);
    expect(mockWms.recountTasks).toEqual([openingTask()]);

    // D. The completed session must not remain or be re-established.
    expect({
      countSessionVisible: countSessionVisible(),
      sessionRemounted: linesFetches() > fetchesBeforeExit,
    }).toEqual({ countSessionVisible: false, sessionRemounted: false });

    // E. Refresh settles (task committed): the ordinary body renders in place.
    act(() => {
      mockSetWms({ recountTasks: [openingTask({ status: 'committed' })], recountTasksSettled: true });
    });
    await settle();
    expect(countSessionVisible()).toBe(false);
    expect(await openReconcileEntry()).toBeInTheDocument();
    // The handoff is consumed and the completed count session is not re-established.
    await waitFor(() => expect(search).toBe(''));
    expect(countSessionVisible()).toBe(false);
  });
});

// GH-1191 — the exit fence tracks URL ownership, not entitlement. A URL that
// leaves the exited task while recount is locked must still release the fence,
// so the same still-valid task can be reopened legitimately later.
describe('GH-1191 — exit fence clears on URL departure even while recount is locked', () => {
  // Module-level, URL props driven explicitly (same precedent as
  // WmsOperationsPage.countFocus.test.tsx CONTRACT-1164-UI-11).
  function moduleProps(over: Record<string, unknown> = {}) {
    return {
      data: { batches: [] },
      isLoading: false,
      isError: false,
      currentUserId: ME,
      openReceiveJobs: [],
      stowTasks: [],
      onRefresh: jest.fn(),
      recountLocked: false,
      recountTasks: [openingTask({ status: 'dispatched', claimed_by: null, claimed_at: null, claim_generation: null })],
      recountTasksSettled: true,
      pendingCountTaskId: TASK_ID,
      countFocusRequested: true,
      onCountSessionEnter: jest.fn(),
      onCountSessionFocusChange: jest.fn(),
      onSessionExit: jest.fn(),
      onFetchCountingPreview: jest.fn().mockResolvedValue([]),
      onFetchCountingAssignees: jest.fn().mockResolvedValue([]),
      onCreateCountingTask: jest.fn(),
      onFetchCountingLines: jest.fn().mockResolvedValue([]),
      onFetchCountingFindings: jest.fn().mockResolvedValue([]),
      onCreateCountingFinding: jest.fn(),
      onClaimCountingTask: jest.fn().mockResolvedValue(undefined),
      onReassignCountingTask: jest.fn(),
      onRecordCountingLine: jest.fn(),
      onSkipCountingLine: jest.fn(),
      onCloseCountingTask: jest.fn(),
      onCreateOpeningLine: jest.fn(),
      onCompleteOpening: jest.fn(),
      onResolveBarcode: jest.fn(),
      onSetupBinsClick: jest.fn(),
      ...over,
    } as any;
  }

  const leaveCount = () => screen.queryByRole('button', { name: 'Leave count' });

  it('the same task A reopens after the URL left it while recount was locked', async () => {
    const p = moduleProps();
    const { rerender } = render(<WmsModuleFT2 {...p} />);

    // A. Valid count task A is active.
    expect(await screen.findByRole('button', { name: 'Leave count' })).toBeInTheDocument();

    // B. Leave count -> exitSession: the exit fence now holds A.
    fireEvent.click(leaveCount()!);
    await settle();
    expect(p.onSessionExit).toHaveBeenCalledTimes(1);
    expect(leaveCount()).not.toBeInTheDocument();

    // C. Recount locks, and URL ownership leaves A while it is locked.
    rerender(<WmsModuleFT2 {...p} recountLocked />);
    await settle();
    rerender(<WmsModuleFT2 {...p} recountLocked pendingCountTaskId={null} countFocusRequested={false} />);
    await settle();

    // E. The URL legitimately names the same, still-usable task A again.
    rerender(<WmsModuleFT2 {...p} recountLocked />);
    await settle();
    expect(leaveCount()).not.toBeInTheDocument();
    p.onCountSessionFocusChange.mockClear();

    // F/G. Recount unlocks: A restores normally — no stale fence suppresses it.
    rerender(<WmsModuleFT2 {...p} />);
    expect(await screen.findByRole('button', { name: 'Leave count' })).toBeInTheDocument();
    await waitFor(() => expect(p.onCountSessionFocusChange).toHaveBeenCalledWith(TASK_ID, true));
  });
});


describe('OC04 real page opening save recovery wiring', () => {
  it('passes opening count saves through exact receipts and refreshes the opening task', async () => {
    localStorage.clear();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: unknown, _options: unknown, run: (held: object) => unknown) => run({}) } });
    const generation = '32345678-1234-4234-8234-123456789abc';
    const lineId = '22345678-1234-4234-8234-123456789abc';
    const currentTask = openingTask({ claim_generation: generation, counted_count: 0 });
    let committed = false;
    mockWms = { ...mockWms, recountTasks: [currentTask], refreshRecountTasks: jest.fn().mockResolvedValue([currentTask]) };
    get.mockImplementation(async (url: string) => {
      if (url.includes('/operations/')) {
        const pending = JSON.parse(localStorage.getItem('sf:recount-pending:v1:47:7')!);
        return { data: { status: 'recorded', shop_id: 47, operator_id: 7, operation_identity: pending.request.operation_id, request: pending.request, result: { recount_line_id: lineId, recorded: true } } };
      }
      if (url.endsWith('/lines')) return { data: { lines: [{ ...savedLine, recount_line_id: lineId, counted_quantity: committed ? 0 : null, counted_at: committed ? savedLine.counted_at : null }] } };
      return { data: {} };
    });
    post.mockImplementation(async (url: string, body: unknown) => {
      if (url.endsWith('/count')) { committed = true; throw new Error('Lost response'); }
      return resolveBin(url, body) ?? { data: {} };
    });
    render(<MemoryRouter initialEntries={[`/wms?countTaskId=${TASK_ID}&warehouseFocus=count`]}><WmsOperationsPage /></MemoryRouter>, { wrapper: alertsQueryWrapper() });
    const bin = await screen.findByPlaceholderText('Scan bin barcode');
    fireEvent.change(bin, { target: { value: OPENING_BIN } }); fireEvent.keyDown(bin, { key: 'Enter' });
    await screen.findByPlaceholderText('Scan barcode or search products');
    // Zero is also an exact count operation and exercises the real adapter without product lookup.
    // SF-L2.8 QTY-01: opening "None here" is superseded by an explicit inline 0 + Save Bin Count.
    fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted for Reviewer product' }), { target: { value: '0' } });
    await saveBinCount();
    expect(await screen.findByText('Count confirmed.')).toBeInTheDocument();
    const writes = post.mock.calls.filter(([url]) => url.endsWith('/count'));
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toMatchObject({ counted_quantity: 0, count_method: 'bin_quantity', claim_generation: generation });
    expect(localStorage.getItem('sf:recount-pending:v1:47:7')).toBeNull();
    expect(mockWms.refreshRecountTasks).toHaveBeenCalled();
  });
});

// L2.8 OC-05 — with another location waiting for this operator, completing a
// location continues into it through the page's own orchestration instead of
// exiting. The next session is a fresh mount on the next frozen task, starts
// at its Brief (claim stays the server's authority) and the URL follows it.
describe('L28-OC-05 real page continues to the next opening location', () => {
  // SF-L2.8 UX-11 supersedes the "Continue to" click and the next Brief:
  // Confirm & Continue completes, re-reads progress, then claims the next task
  // through the normal claim endpoint. The completed task is not re-entered.
  it('Confirm & Continue completes, then claims and opens PICK-02 without re-establishing the completed one', async () => {
    const NEXT_TASK = '5a8e1c2d-7b3f-4c6a-9d10-2f4e6a8b0c12';
    const nextTask = openingTask({
      recount_task_id: NEXT_TASK, label: 'CNT-47-0002', status: 'dispatched', claimed_by: null,
      claimed_at: null, claim_generation: null, line_count: 0, counted_count: 0, scope_location_code: 'PICK-02',
    });
    const bin = (id: string, code: string, status: string, claimedBy: number | null) => ({
      recount_task_id: id, warehouse_id: 'wh-47', location_code: code, status,
      progress_state: status === 'committed' ? 'complete' : claimedBy ? 'in_progress' : 'not_started',
      assigned_to: ME, claimed_by: claimedBy,
    });
    mockWms = {
      ...mockWms,
      recountTasks: [openingTask(), nextTask],
      openingInventory: { progress: {
        bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: null,
        state: 'counting', total_bins: 2, complete_bins: 0, in_progress_bins: 1, needs_review_bins: 0,
        not_started_bins: 1, remaining_bins: 2, progress_pct: 0, all_bins_settled: false,
        difference_count: 0, differences: [],
        bins: [bin(TASK_ID, OPENING_BIN, 'claimed', ME), bin(NEXT_TASK, 'PICK-02', 'dispatched', null)],
      }, cutover: null, shopify_synced_at: null },
    };

    render(
      <MemoryRouter initialEntries={[`/wms?countTaskId=${TASK_ID}&warehouseFocus=count`]}>
        <WmsOperationsPage />
        <LocationProbe />
      </MemoryRouter>, { wrapper: alertsQueryWrapper() });

    const binInput = await screen.findByPlaceholderText('Scan bin barcode');
    fireEvent.change(binInput, { target: { value: OPENING_BIN } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
    expect(await screen.findByText(/Location 1 of 2/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Review & Complete Bin' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm & Continue' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/api/v1/wms/recount-tasks/${TASK_ID}/opening-complete`, { claim_generation: "gen-1191" }));

    // Progress is re-read after completion; the completed task is not re-entered.
    expect(mockWms.refetchOpeningInventory).toHaveBeenCalled();
    await waitFor(() => expect(new URLSearchParams(search).get('countTaskId')).toBe(NEXT_TASK));
    // Continuous counting claims through the server's claim authority, once,
    // without showing the Brief CTA.
    await waitFor(() => expect(post.mock.calls.filter(([url]) => String(url).includes(`/recount-tasks/${NEXT_TASK}/claim`))).toHaveLength(1));
    // This fixture has no claimed-task readback, so ownership verification fails
    // and the Brief is offered as the safe retry: no second automatic claim, and
    // the completed bin is never completed twice.
    expect(await screen.findByRole('button', { name: /Claim & Start Count/i })).toBeInTheDocument();
    await settle();
    expect(post.mock.calls.filter(([url]) => String(url).includes(`/recount-tasks/${NEXT_TASK}/claim`))).toHaveLength(1);
    expect(post.mock.calls.filter(([url]) => String(url).endsWith(`/recount-tasks/${TASK_ID}/opening-complete`))).toHaveLength(1);
  });
});

// SF-L2.8 UX-11: Save Bin Count is superseded by Review & Complete Bin ->
// Confirm & Continue/Complete (same exact-operation save path). Opens the review
// and confirms when quantities are valid; otherwise the review shows the refusal.
async function saveBinCount() {
  fireEvent.click(await ux11Screen.findByRole('button', { name: 'Review & Complete Bin' }));
  const dialog = ux11Screen.queryByRole('dialog');
  if (dialog) fireEvent.click(ux11Within(dialog).getByRole('button', { name: /^Confirm & / }));
}
