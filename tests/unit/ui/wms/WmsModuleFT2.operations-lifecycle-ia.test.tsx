/** WMS-OPS-LIFECYCLE-IA-02 — ratified Operations IA. RED ONLY. Real Operations UI, no layout/pixel assertions.
 * The lifecycle stage is the queue: no separate Warehouse Flow navigation, no
 * separate Work Queue, no scroll-derived active stage, no accordion families.
 * Role-differentiated shells are driven through the real page; AuthContext
 * user.role is the only role input. HANDOFF-QUEUE-01 card-scoped Pick/Pack
 * mutation contracts remain in their owning Pick suite.
 */
import React, { useContext } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { ConfigContext, ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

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

// Only data/provider boundaries are stubbed; page, module, scanner and config
// reducer are real. Opening Console is the canonical SET_OPS_CONSOLE action.
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: jest.fn().mockResolvedValue({ data: {} }),
  post: jest.fn().mockResolvedValue({ data: {} }),
  patch: jest.fn().mockResolvedValue({ data: {} }),
} }));
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 3, shop_id: 1, role: mockRole } }),
  // Canonical entity bodies read role through the context (fail closed).
  AuthContext: jest.requireActual('react').createContext({ get user() { return { id: 3, shop_id: 1, role: mockRole }; } }),
}));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({ useWms: () => mockWms }));
// Canonical entity data boundaries (scan presentation): catalog read and the
// canonical Order body are stubbed; the Product body itself is real.
let mockCatalogVariants: unknown[] = [];
jest.mock('pages/products/useProductsCatalog', () => ({
  useProductsCatalog: () => ({ data: { variants: mockCatalogVariants }, isLoading: false, isError: false, isSuccess: true }),
}));
jest.mock('pages/orders/OrderDetailModalBody', () => ({
  OrderDetailModalBody: (props: { orderId: string; readOnly?: boolean }) =>
    jest.requireActual('react').createElement('div', { 'data-testid': 'canonical-order', 'data-order-id': props.orderId, 'data-read-only': String(props.readOnly) }),
}));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: false }) }) }));
jest.mock('pages/floor-planning/useVariantWarehouseBins', () => ({ useVariantWarehouseBins: () => ({ data: [], isLoading: false }) }));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => mockReadyToPack }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('@lasyncro/wms', () => ({
  // Pick / problem-bin pending recovery are real page dependencies of
  // WmsOperationsPage (shop/user-scoped stores); keep them actual.
  ...jest.requireActual('../../../../modules/wms/src/ui/pickPendingRecovery'),
  ...jest.requireActual('../../../../modules/wms/src/ui/problemBinPendingRecovery'),
  isUncertainPickOutcome: jest.requireActual('../../../../modules/wms/src/ui/pages/PickSessionPage').isUncertainPickOutcome,
  WmsModuleFT2: jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
  // GH-1392: PhoneTaskGate wraps a running Pick or Count with these.
  ExecutionDeviceAction: jest.requireActual('../../../../modules/wms/src/ui/components/ExecutionSessionShell').ExecutionDeviceAction,
  ReceiveFooterButton: jest.requireActual('../../../../modules/wms/src/ui/components/receive/ReceiveSessionShell').ReceiveFooterButton,
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: mockSubmitScan }),
  useWebPush: jest.fn(), WmsConnectionBadge: () => null,
}));

// Pick scan (/wms/pick/scan) is submitted through the offline scan queue.
const mockSubmitScan = jest.fn();
let mockRole = 'owner';
let mockWms: Record<string, unknown> = wmsState();
let mockReadyToPack: { data: { orders: unknown[]; orderCount: number } } = { data: { orders: [], orderCount: 0 } };

function wmsState(overrides: Record<string, unknown> = {}) {
  return {
    data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(),
    stowTasks: [], settings: null, openReceiveJobs: [], recountTasks: [],
    recountLocked: false, recountTasksSettled: true, openingInventory: null,
    refetchOpeningInventory: jest.fn(),
    ...overrides,
  };
}

const PENDING_ID = 'pendbat1-0000-4000-8000-00000a1b2c3';
const PICKING_ID = 'pickbat1-0000-4000-8000-00000d4e5f6';

function wmsBatch(pick_batch_id: string, status: 'pending' | 'picking') {
  return {
    pick_batch_id,
    status,
    total_line_items: 1,
    total_units: 1,
    units_picked: 0,
    units_packed: 0,
    picked_by: status === 'picking' ? 3 : null,
    packed_by: null,
    released_at: '2026-09-14T10:00:00.000Z',
  };
}

const lineItems = [
  {
    lasyncro_line_item_id: 'line-pbc-1',
    lasyncro_variant_id: 'variant-pbc-1',
    lasyncro_order_id: 'order-pbc-1',
    reservation_allocation_id: 'alloc-pbc-1',
    sku: 'PBC-SKU-1',
    product_title: 'Pick Brief widget',
    variant_title: 'Default Title',
    quantity: 1,
    location_code: 'A-1-1-1',
    image_url: null,
    unit_ids: null,
  },
];

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      batches: [wmsBatch(PENDING_ID, 'pending'), wmsBatch(PICKING_ID, 'picking')],
    },
    isLoading: false,
    isError: false,
    currentUserId: 3,
    openReceiveJobs: [],
    receiveAssignedWorkSpotlight: { isDismissed: true, dismiss: jest.fn() },
    onReceiveSessionEnter: jest.fn(),
    onCreateReceiveJob: jest.fn(),
    onFetchReceiveJob: jest.fn(),
    onClaimReceiveJob: jest.fn(),
    onInspectReceiveLine: jest.fn(),
    onPersistReceiveLineProgress: jest.fn(),
    onReportReceiveException: jest.fn(),
    onCloseReceiveJob: jest.fn(),
    onPrintUnitLabels: jest.fn(),
    onConfirmUnitLabelsPrinted: jest.fn(),
    onClaimBatch: jest.fn().mockResolvedValue(undefined),
    onFetchLineItems: jest.fn().mockResolvedValue(lineItems),
    onResolveBarcode: jest.fn(),
    onConfirmScan: jest.fn(),
    onReportException: jest.fn(),
    onCreateProblemTask: jest.fn(),
    onPickComplete: jest.fn(),
    onPickSessionEnter: jest.fn(),
    onClaimPack: jest.fn(),
    onFetchPackOrders: jest.fn(),
    onPackFreeScan: jest.fn(),
    onConfirmPackScan: jest.fn(),
    onReportPackException: jest.fn(),
    onPrintLabel: jest.fn(),
    onPrintInvoice: jest.fn(),
    onPackComplete: jest.fn(),
    onConfirmShipment: jest.fn(),
    onRaisePackDecision: jest.fn(),
    onPollPackDecision: jest.fn(),
    onRefresh: jest.fn(),
    stowTasks: [],
    recountLocked: false,
    recountTasks: [],
    onFetchCountingPreview: jest.fn(),
    onFetchCountingAssignees: jest.fn(),
    onCreateCountingTask: jest.fn(),
    onFetchCountingLines: jest.fn(),
    onFetchCountingFindings: jest.fn(),
    onCreateCountingFinding: jest.fn(),
    onClaimCountingTask: jest.fn(),
    onReassignCountingTask: jest.fn(),
    onRecordCountingLine: jest.fn(),
    onSkipCountingLine: jest.fn(),
    onCloseCountingTask: jest.fn(),
    ...overrides,
  } as any;
}


function scanner() { return screen.getByPlaceholderText(/scan an item or invoice barcode/i) as HTMLInputElement; }
function ConsoleControl() {
  const { state, dispatch } = useContext(ConfigContext);
  return <button onClick={() => dispatch({ type: 'SET_OPS_CONSOLE', payload: !state.isOpsConsoleOpen })}>Toggle Console</button>;
}
function renderOperations() {
  return render(<MemoryRouter initialEntries={['/wms']}><ConfigProvider><ConsoleControl /><WmsOperationsPage /></ConfigProvider></MemoryRouter>, { wrapper: alertsQueryWrapper() });
}
function toggleConsole() { fireEvent.click(screen.getByRole('button', { name: 'Toggle Console' })); }
function countTasks() {
  return Array.from({ length: 6 }, (_, i) => ({
    recount_task_id: `ia-count-${i}`, label: `IA count ${i}`, status: 'dispatched',
    purpose: 'cycle_count', scope: 'location', blind: true, assigned_to: 3,
    claimed_by: null, created_at: '2026-10-05T10:00:00Z', claimed_at: null,
    line_count: 1, counted_count: 0,
  }));
}
function openReconcileFromFreeScan() {
  fireEvent.click(screen.getByRole('button', { name: /^free scan$/i }));
  const launcher = screen.getByRole('dialog', { name: 'Free Scan' });
  fireEvent.click(within(launcher).getByRole('button', { name: 'Reconcile Inventory' }));
}

// ── Ratified-IA harness: real page, role from AuthContext, URL observed ──
const READY_ID = 'readybat-0000-4000-8000-000000000001';
const OWN_PACK_ID = 'ownpack1-0000-4000-8000-000000000002';
const OTHER_PACK_ID = 'otherpak-0000-4000-8000-000000000003';
const DONE_ID = 'donepack-0000-4000-8000-000000000004';
const STAGES = ['Receive', 'Put away', 'Pick', 'Pack', 'Ship'] as const;

const readyOrders = ['order-ready-1', 'order-ready-2', 'order-ready-3'].map((id, index) => ({
  pick_batch_id: READY_ID,
  lasyncro_order_id: id,
  external_order_id: `READY-${index + 1}`, external_order_name: `#READY-${index + 1}`,
  wms_barcode: `LSO-READY${index + 1}`,
  line_items: [{
    lasyncro_line_item_id: `line-ready-${index + 1}`,
    product_title: 'Ready inspection widget',
    variant_title: null,
    sku: 'READY-SKU',
    quantity: 1,
    unit_barcode: `LSU-READY${index + 1}`,
  }],
}));

function readyBatch() {
  return { ...wmsBatch(READY_ID, 'picking'), status: 'pick_complete', units_picked: 1, pick_completed_at: '2026-10-05T10:07:00Z' };
}

function lifecycleBatches() {
  return [
    wmsBatch(PENDING_ID, 'pending'),
    wmsBatch(PICKING_ID, 'picking'),
    readyBatch(),
    { ...wmsBatch(OWN_PACK_ID, 'picking'), status: 'packing', units_picked: 1, packed_by: 3, packer_name: 'Mabu' },
    { ...wmsBatch(OTHER_PACK_ID, 'picking'), status: 'packing', units_picked: 1, packed_by: 9, packer_name: 'Alex' },
    { ...wmsBatch(DONE_ID, 'picking'), status: 'pack_complete' },
  ];
}

function lifecycleWms(overrides: Record<string, unknown> = {}) {
  return {
    data: { batches: lifecycleBatches() },
    openReceiveJobs: [{
      receive_job_id: 'ia-receive-1', status: 'pending', assigned_operator_id: 3,
      started_at: null, closed_at: null, supplier_name: 'IA Supplier', po_id: 'ia-po-1',
      po_number: 7701, total_units: 4, total_variants: 1,
    }],
    stowTasks: [{
      stow_task_id: 'ia-stow-1', lasyncro_variant_id: 'ia-variant-1', quantity: 2,
      quantity_placed: 0, location_code: null, status: 'pending', trigger: 'receive',
      assigned_operator_id: 3, claimed_by: null, sku: 'IA-STOW', product_title: 'IA stow widget',
    }],
    ...overrides,
  };
}

let lastSearch = '';
function LocationProbe() { lastSearch = useLocation().search; return null; }
function param(name: string) { return new URLSearchParams(lastSearch).get(name); }

function renderOperationsAs(
  role: 'owner' | 'admin' | 'operator',
  wms: Record<string, unknown> = {},
  orders: unknown[] = [],
) {
  mockRole = role;
  mockWms = wmsState(wms);
  mockReadyToPack = { data: { orders, orderCount: orders.length } };
  return render(
    <MemoryRouter initialEntries={['/wms']}>
      <ConfigProvider>
        <ConsoleControl />
        <LocationProbe />
        <WmsOperationsPage />
      </ConfigProvider>
    </MemoryRouter>, { wrapper: alertsQueryWrapper() });
}

/**
 * OPS-UX-01: the stage board became stage filters over three columns. A stage's
 * work is what the columns show once that filter is pressed.
 */
const columns = () => screen.getByRole('region', { name: 'Needs attention' }).parentElement as HTMLElement;
const stageFilter = (name: string) => within(screen.getByRole('group', { name: 'Filter by stage' }))
  .getByRole('button', { name: new RegExp(`^${name}\\b`) });
function stageRegion(name: string) {
  if (stageFilter(name).getAttribute('aria-pressed') !== 'true') fireEvent.click(stageFilter(name));
  return columns();
}
function queryStageRegion(name: string) { return screen.queryByRole('region', { name: new RegExp(`^${name}$`, 'i') }); }
function batchName(batchId: string) { return `Batch ${batchId.slice(0, 8).toUpperCase()}`; }
function articleNames(root: HTMLElement) {
  return within(root).queryAllByRole('article').map((node) => node.getAttribute('aria-label'));
}
function isScrollContainer(node: Element) {
  const style = getComputedStyle(node);
  return /auto|scroll/.test(`${style.overflowY} ${style.overflow}`);
}
function followsInDocument(first: Element, second: Element) {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}
function serveLineItems() {
  (axiosInstance.get as jest.Mock).mockImplementation((url: string) =>
    Promise.resolve({ data: url.includes('/line-items') ? { line_items: lineItems } : {} }));
}
async function flush() { await act(async () => { await Promise.resolve(); }); }

beforeEach(() => {
  mockRole = 'owner';
  mockCatalogVariants = [];
  mockWms = wmsState();
  mockReadyToPack = { data: { orders: [], orderCount: 0 } };
  lastSearch = '';
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); jest.clearAllMocks(); });

describe('WMS-OPS-LIFECYCLE-IA-02 — inherited orientation guard', () => {
  it('C — orientation has no second independent WorkTally/count strip', () => {
    render(<WmsModuleFT2 {...baseProps()} />);
    expect(screen.queryByRole('region', { name: 'Work counts' })).not.toBeInTheDocument();
  });
});

// OPS-UX-01 — placement, filters, paging and Ship are owned by
// WmsOperationsPage.workspace-opsux01.test.tsx; only the count grain stays here.
describe('OWNER-PIPELINE-01 — stage count grain', () => {
  it('stage counts use the ratified work grain: jobs, stow tasks, pick batches, Pack batch contexts; Ship is structural', () => {
    // Every count differs from the alternative grains (units, orders) so the
    // grain itself is under test. Overview Pack count is batch/group grain;
    // Pack execution itself remains order/parcel authority.
    const receiveJob = (id: string) => ({
      receive_job_id: id, status: 'pending', assigned_operator_id: 3, started_at: null, closed_at: null,
      supplier_name: `Supplier ${id}`, po_id: `po-${id}`, po_number: 7700, total_units: 4, total_variants: 1,
    });
    const stowTask = (id: string) => ({
      stow_task_id: id, lasyncro_variant_id: `variant-${id}`, quantity: 2, quantity_placed: 0,
      location_code: null, status: 'pending', trigger: 'receive', assigned_operator_id: 3,
      claimed_by: null, sku: `SKU-${id}`, product_title: `Stow ${id}`,
    });
    renderOperationsAs('owner', {
      data: { batches: [
        { ...wmsBatch(PENDING_ID, 'pending'), total_units: 5 },
        { ...wmsBatch(PICKING_ID, 'picking'), total_units: 5 },
        readyBatch(),
        { ...wmsBatch(DONE_ID, 'picking'), status: 'pack_complete' },
      ] },
      openReceiveJobs: [receiveJob('grain-rcv-1'), receiveJob('grain-rcv-2')],
      stowTasks: [stowTask('grain-stow-1'), stowTask('grain-stow-2'), stowTask('grain-stow-3')],
    }, readyOrders);

    expect(readyOrders).toHaveLength(3);
    expect(stageFilter('Receive')).toHaveAccessibleName(/^Receive\D+2\b/);
    expect(stageFilter('Stow')).toHaveAccessibleName(/^Stow\D+3\b/);
    expect(stageFilter('Pick')).toHaveAccessibleName(/^Pick\D+2\b/);
    // Critical: one Ready-to-Pack batch of 3 orders is ONE Pack work/group, not 3.
    expect(stageFilter('Pack')).toHaveAccessibleName(/^Pack\D+1\b/);
    expect(stageFilter('Pack')).not.toHaveAccessibleName(/\b3\b/);
    // Ship is not tracked here: no number, and never shown as zero.
    expect(stageFilter('Ship')).not.toHaveAccessibleName(/\d/);
    expect(stageFilter('Ship')).toHaveTextContent('—');
  });
});

describe('OWNER-PIPELINE-02 — Pick and Pack entry from the pipeline keep existing claim/custody semantics', () => {
  it('Pack stage: ready and packing batches offer order selection without Pack mutation', async () => {
    renderOperationsAs('owner', lifecycleWms(), readyOrders);
    const pack = stageRegion('Pack');
    const ready = within(pack).getByRole('article', { name: batchName(READY_ID) });
    const own = within(pack).getByRole('article', { name: batchName(OWN_PACK_ID) });
    const other = within(pack).getByRole('article', { name: batchName(OTHER_PACK_ID) });

    const start = within(ready).getByRole('button', { name: /^start packing\s*→?$/i });
    expect(start).toBeEnabled();
    expect(within(own).getByRole('button', { name: /^choose pack order/i })).toBeEnabled();
    expect(within(other).getByRole('button', { name: /^choose pack order/i })).toBeEnabled();

    await act(async () => { fireEvent.click(start); });
    // Navigation-only handoff of the exact batch; no claim, scan, completion or shipment write.
    expect(param('packBatchId')).toBe(READY_ID);
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });

  it('Pick stage: pending → Pick Brief with explicit Start Picking, never an entry claim', async () => {
    serveLineItems();
    renderOperationsAs('owner', lifecycleWms(), readyOrders);
    const pending = within(stageRegion('Pick')).getByRole('article', { name: batchName(PENDING_ID) });
    fireEvent.click(within(pending).getByRole('button', { name: /^start picking/i }));
    expect(await screen.findByRole('button', { name: /^leave (pick|task)$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^start picking/i })).toBeEnabled();
    expect(param('batchId')).toBe(PENDING_ID);
    expect(axiosInstance.post).not.toHaveBeenCalled();
  });

  it('Pick stage: picking → Resume picking resumes execution directly without a duplicate claim', async () => {
    serveLineItems();
    renderOperationsAs('owner', lifecycleWms(), readyOrders);
    const picking = within(stageRegion('Pick')).getByRole('article', { name: batchName(PICKING_ID) });
    (axiosInstance.post as jest.Mock).mockResolvedValueOnce({
      data: {
        pick_batch_id: PICKING_ID,
        status: 'picking',
        pick_claim_generation: 'existing-generation',
        custody_ack_required: false,
        units_picked: 0,
        takeover: null,
      },
    });
    fireEvent.click(within(picking).getByRole('button', { name: /^resume picking/i }));
    expect(await screen.findByPlaceholderText(/^scan location$/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^start picking/i })).not.toBeInTheDocument();
    expect(param('batchId')).toBe(PICKING_ID);
    expect((axiosInstance.post as jest.Mock).mock.calls).toEqual([
      [`/api/v1/wms/batch/${PICKING_ID}/claim`, { resume_only: true }],
    ]);
  });
});

describe('OPERATOR-SHELL-01 — Operator task-focused shell', () => {
  const UP_A = 'upnexta1-0000-4000-8000-00000000000a';
  const UP_B = 'upnextb1-0000-4000-8000-00000000000b';
  function operatorBatches(order: 'ab' | 'ba' = 'ab') {
    const a = { ...wmsBatch(UP_A, 'pending'), released_at: '2026-09-14T09:00:00.000Z' };
    const b = { ...wmsBatch(UP_B, 'pending'), released_at: '2026-09-14T10:00:00.000Z' };
    const current = wmsBatch(PICKING_ID, 'picking');
    return order === 'ab' ? [current, a, b] : [b, current, a];
  }

  it('shows current in-progress work plus Up Next; lifecycle labels orient but no stage presents a management preview', () => {
    renderOperationsAs('operator', { data: { batches: operatorBatches() } });
    const current = screen.getByRole('region', { name: /^current work$/i });
    const currentCard = within(current).getByRole('article', { name: batchName(PICKING_ID) });
    expect(within(currentCard).getByRole('button', { name: /^resume picking/i })).toBeEnabled();

    const upNext = screen.getByRole('region', { name: /^up next$/i });
    expect(articleNames(upNext).length).toBeGreaterThan(0);
    expect(articleNames(upNext)).not.toContain(batchName(PICKING_ID));

    const labels = STAGES.map((name) => screen.getAllByText(new RegExp(`^${name}$`, 'i'))[0]);
    for (let i = 1; i < labels.length; i += 1) expect(followsInDocument(labels[i - 1], labels[i])).toBe(true);
    for (const name of STAGES) {
      const region = queryStageRegion(name);
      if (region) expect(articleNames(region)).toEqual([]);
    }
    expect(screen.queryByRole('button', { name: /^view all\b/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: /warehouse flow/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^work queue$/i })).not.toBeInTheDocument();
  });

  it('Up Next is deterministic for the same work regardless of input order', () => {
    const first = renderOperationsAs('operator', { data: { batches: operatorBatches('ab') } });
    const upNextFirst = articleNames(screen.getByRole('region', { name: /^up next$/i }));
    first.unmount();
    renderOperationsAs('operator', { data: { batches: operatorBatches('ba') } });
    expect(upNextFirst.length).toBeGreaterThan(0);
    expect(articleNames(screen.getByRole('region', { name: /^up next$/i }))).toEqual(upNextFirst);
  });

  it('carries no reconciliation, admin, commercial or settings clutter', () => {
    renderOperationsAs('operator', {
      data: { batches: operatorBatches() },
      recountLocked: true,
      settings: { problem_bin_location: null },
      stowTasks: [{
        stow_task_id: 'op-stow-1', lasyncro_variant_id: 'op-variant-1', quantity: 1,
        quantity_placed: 0, location_code: null, status: 'pending', trigger: 'receive',
        assigned_operator_id: null, claimed_by: null, sku: 'OP-STOW', product_title: 'Operator stow widget',
      }],
    });
    expect(screen.queryByRole('button', { name: /^reconcile inventory$/i })).not.toBeInTheDocument();
    expect(screen.queryAllByText(/problem bin not configured/i)).toHaveLength(0);
    expect(screen.queryAllByText(/upgrade/i)).toHaveLength(0);
    expect(screen.queryAllByText(/^core$/i)).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /task options|job options|reassign|assign/i })).toHaveLength(0);
    // Not vacuous: the operator shell itself rendered.
    expect(screen.getByRole('region', { name: /^current work$/i })).toBeInTheDocument();
  });

  it('Up Next opens the Pick Brief without claiming; current work verifies existing custody', async () => {
    serveLineItems();
    const first = renderOperationsAs('operator', { data: { batches: operatorBatches() } });
    const next = within(screen.getByRole('region', { name: /^up next$/i })).getAllByRole('article')[0];
    fireEvent.click(within(next).getByRole('button', { name: /^start picking/i }));
    expect(await screen.findByRole('button', { name: /^leave (pick|task)$/i })).toBeInTheDocument();
    expect(axiosInstance.post).not.toHaveBeenCalled();
    first.unmount();

    renderOperationsAs('operator', { data: { batches: operatorBatches() } });
    const current = within(screen.getByRole('region', { name: /^current work$/i })).getByRole('article', { name: batchName(PICKING_ID) });
    (axiosInstance.post as jest.Mock).mockResolvedValueOnce({
      data: {
        pick_batch_id: PICKING_ID,
        status: 'picking',
        pick_claim_generation: 'existing-generation',
        custody_ack_required: false,
        units_picked: 0,
        takeover: null,
      },
    });
    fireEvent.click(within(current).getByRole('button', { name: /^resume picking/i }));
    expect(await screen.findByPlaceholderText(/^scan location$/i)).toBeInTheDocument();
    expect(param('batchId')).toBe(PICKING_ID);
    expect((axiosInstance.post as jest.Mock).mock.calls).toEqual([
      [`/api/v1/wms/batch/${PICKING_ID}/claim`, { resume_only: true }],
    ]);
  });
});

describe('G — canonical Ops Console state preserves the real Quick Scan', () => {
  it('input node and current value survive open/close without Pack or shipment calls', () => {
    renderOperations();
    const input = scanner();
    fireEvent.change(input, { target: { value: 'IA-UNSUBMITTED' } });
    toggleConsole();
    expect(scanner()).toBe(input);
    expect(scanner()).toHaveValue('IA-UNSUBMITTED');
    toggleConsole();
    expect(scanner()).toBe(input);
    expect(scanner()).toHaveValue('IA-UNSUBMITTED');
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });

  // WMS-OPS-OWNER-1A-VISUAL-PARITY-02 — superseded "suppresses visibility":
  // Operations stays visibly present underneath the Console overlay (same
  // nodes, same geometry); only interaction is withdrawn via a shared inert root.
  // S8.1: the local Free Scan trigger is the operator shell's entry (owners
  // and admins use the global topnav entry), so this runs as an operator.
  it('open Console keeps Quick Scan and Free Scan mounted and visible underneath, under one inert Operations ancestor', () => {
    mockRole = 'operator';
    renderOperations();
    const input = scanner();
    const reconcile = screen.getByRole('button', { name: /^free scan$/i });
    toggleConsole();
    expect(input).toBeInTheDocument();
    expect(reconcile).toBeInTheDocument();
    expect(input).toBeVisible();
    expect(reconcile).toBeVisible();
    const inertRoot = input.closest('[inert]');
    expect(inertRoot).not.toBeNull();
    expect(inertRoot!.contains(reconcile)).toBe(true);
    toggleConsole();
    expect(scanner()).toBe(input);
    expect(screen.getByRole('button', { name: /^free scan$/i })).toBe(reconcile);
    expect(input.closest('[inert]')).toBeNull();
    expect(input).toBeVisible();
    expect(input).toBeEnabled();
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });

  it('open Console keeps the lifecycle pipeline mounted as the same nodes and inert, without remount', () => {
    renderOperationsAs('owner', lifecycleWms(), readyOrders);
    const pick = stageRegion('Pick');
    const card = within(pick).getByRole('article', { name: batchName(PENDING_ID) });
    toggleConsole();
    expect(pick).toBeInTheDocument();
    expect(card).toBeInTheDocument();
    expect(pick.closest('[inert]')).not.toBeNull();
    toggleConsole();
    expect(stageRegion('Pick')).toBe(pick);
    expect(within(pick).getByRole('article', { name: batchName(PENDING_ID) })).toBe(card);
    expect(pick.closest('[inert]')).toBeNull();
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });

  it('opening Console before the pending scanner autofocus fires prevents focus theft', () => {
    jest.useFakeTimers();
    renderOperations();
    const input = scanner();
    const focus = jest.spyOn(input, 'focus');
    toggleConsole();
    act(() => { jest.advanceTimersByTime(150); });
    expect(focus).not.toHaveBeenCalled();
    expect(input).not.toHaveFocus();
  });

  // Integration review (scanner focus ownership): the pending initial autofocus
  // must not pull focus out of a surface that already owns it — here the Free
  // Scan launcher the user opened before the timer fired.
  it('pending scanner autofocus never steals focus from an open Free Scan launcher', () => {
    jest.useFakeTimers();
    mockRole = 'operator'; // S8.1: local launcher is the operator shell's entry.
    renderOperations();
    const input = scanner();
    fireEvent.click(screen.getByRole('button', { name: /^free scan$/i }));
    const launcher = screen.getByRole('dialog', { name: 'Free Scan' });
    const tile = within(launcher).getByRole('button', { name: 'Scan Info' });
    tile.focus();
    expect(tile).toHaveFocus();
    act(() => { jest.advanceTimersByTime(150); });
    expect(tile).toHaveFocus();
    expect(input).not.toHaveFocus();
  });

  it('closing Console refocuses the scanner if it owned focus before opening', () => {
    jest.useFakeTimers();
    renderOperations();
    act(() => { jest.advanceTimersByTime(150); });
    const input = scanner();
    input.focus();
    expect(input).toHaveFocus();
    toggleConsole();
    expect(input).not.toHaveFocus();
    toggleConsole();
    act(() => { jest.advanceTimersByTime(150); });
    expect(scanner()).toBe(input);
    expect(input).toHaveFocus();
  });

  it('closing Console does not take focus when scanner did not own it', () => {
    jest.useFakeTimers();
    renderOperations();
    act(() => { jest.advanceTimersByTime(150); });
    const other = screen.getByRole('button', { name: 'Toggle Console' });
    act(() => {
      other.focus();
    });
    const focus = jest.spyOn(scanner(), 'focus');
    toggleConsole();
    act(() => { jest.advanceTimersByTime(150); });
    toggleConsole();
    act(() => { jest.advanceTimersByTime(150); });
    expect(focus).not.toHaveBeenCalled();
    expect(other).toHaveFocus();
  });
});

describe('QUICK-SCAN-AUTHORITY-01 — overview Quick Scan identifies read-only via /wms/scan/resolve', () => {
  // POST /api/v1/wms/scan/resolve is the ratified non-consequential resolver:
  // the web Quick Scan uses its explicit identify:true opt-in (shared
  // identification, every match). Consequential POSTs are never made here.
  const READ_ONLY_RESOLVE = '/api/v1/wms/scan/resolve';
  const CONSEQUENTIAL = [
    /\/wms\/pack\/free-scan/,
    /\/wms\/pick\/scan/,
    /\/wms\/batch\/[^/]+\/pack\/claim/,
    /\/wms\/pack\/scan/,
    /\/wms\/batch\/[^/]+\/pack-complete/,
    /\/wms\/batch\/[^/]+\/ship/,
  ];

  it.each([
    { action: { type: 'stow', task_id: 'ia-stow-1' }, button: 'Open Stow task', route: 'stowTaskId', id: 'ia-stow-1', status: 'received', label: 'Received' },
    { action: { type: 'pack', batch_id: READY_ID, order_id: 'order-ready-1' }, button: 'Open order in Pack', route: 'packOrderId', id: 'order-ready-1', status: 'picked', label: 'Picked' },
  ])('renders an exact LSU in the canonical Product detail and waits for explicit navigation to $route', async ({ action, button, route, id, status, label }) => {
    const post = jest.mocked(axiosInstance.post);
    post.mockResolvedValueOnce({ data: { status: 'found', matches: [lsuMatch({
      status, location_code: 'A-1', order: action.type === 'pack' ? { lasyncro_order_id: 'order-ready-1', external_order_id: '801', external_order_name: '#801', pick_batch_id: READY_ID } : null,
    }, action)] } });
    renderOperationsAs('operator', lifecycleWms(), readyOrders);
    await act(async () => {
      fireEvent.change(scanner(), { target: { value: 'LSU-READY1' } });
      fireEvent.keyDown(scanner(), { key: 'Enter' });
    });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('LSU-READY1 · Floor lamp · Blue')).toBeInTheDocument();
    const unit = within(dialog).getByRole('region', { name: 'Physical unit' });
    expect(within(unit).getByText('LSU-READY1')).toBeInTheDocument();
    expect(within(unit).getByText(label)).toBeInTheDocument();
    expect(within(unit).getByText('A-1')).toBeInTheDocument();
    if (action.type === 'pack') expect(within(unit).getByText('Order #801')).toBeInTheDocument();
    expect(lastSearch).toBe('');
    expect(post.mock.calls).toEqual([[READ_ONLY_RESOLVE, { scanned_value: 'LSU-READY1', identify: true }]]);
    expect(mockSubmitScan).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(param(route)).toBe(id));
    if (action.type === 'pack') expect(param('packBatchId')).toBe(READY_ID);
    expect(post.mock.calls.some(([url]) => url.endsWith('/pack/free-scan'))).toBe(false);
  });

  it('renders a unit with sparse catalog data and no authorized workflow', async () => {
    jest.mocked(axiosInstance.post).mockResolvedValueOnce({ data: { status: 'found', matches: [{
      kind: 'lsu', variant_id: 'v-sparse', product_name: null, variant: null, sku: null, image_url: null, barcode: null,
      lsu: { identity: 'LSU-READY1', status: 'held', location_code: null, receive: null, order: null }, action: null,
    }] } });
    renderOperationsAs('operator', lifecycleWms(), readyOrders);
    await act(async () => {
      fireEvent.change(scanner(), { target: { value: 'LSU-READY1' } });
      fireEvent.keyDown(scanner(), { key: 'Enter' });
    });
    const unit = screen.getByRole('region', { name: 'Physical unit' });
    expect(within(unit).getByText('On hold')).toBeInTheDocument();
    expect(within(unit).getByText('No location recorded')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /open stow task|open order in pack/i })).toBeNull();
    expect(lastSearch).toBe('');
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  });

  it('scanning on the overview calls the resolver and no consequential Pick/Pack/Ship endpoint', async () => {
    renderOperationsAs('owner', lifecycleWms(), readyOrders);
    const input = scanner();
    await act(async () => {
      fireEvent.change(input, { target: { value: 'LSU-READY1' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await flush();

    const posts = (axiosInstance.post as jest.Mock).mock.calls;
    expect(posts).toContainEqual([READ_ONLY_RESOLVE, expect.objectContaining({ scanned_value: 'LSU-READY1' })]);
    const urls = posts.map(([url]) => String(url));
    for (const pattern of CONSEQUENTIAL) expect(urls.filter((url) => pattern.test(url))).toEqual([]);
    // No other physical warehouse evidence: the resolver is the only POST.
    expect(urls.filter((url) => url !== READ_ONLY_RESOLVE)).toEqual([]);
    expect(mockSubmitScan).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });
});

const catalogVariant = {
  lasyncro_variant_id: 'v-1', lasyncro_product_id: 'p-1', product_title: 'Floor lamp', variant_title: 'Blue', sku: 'LAMP-1',
  barcode: 'EAN-1', lasyncro_barcode: null, image_url: null, has_inventory_record: true,
  on_hand_quantity: 4, available_quantity: 3, reserved_quantity: 1, sellable_quantity: 3,
  unit_cost: 12.5, cost_state: 'present', scan_identity_issue: false,
};
function serveCatalog(variant: Record<string, unknown> = catalogVariant) {
  mockCatalogVariants = [variant];
}
function productMatch(overrides: Record<string, unknown> = {}) {
  return { kind: 'product', variant_id: 'v-1', product_name: 'Floor lamp', variant: 'Blue', sku: 'LAMP-1', image_url: null, barcode: 'EAN-1',
    stock: { state: 'positive', quantity: 4, locations: [{ location_code: 'A-1', quantity: 4, state: 'positive' }] }, ...overrides };
}
function lsuMatch(lsu: Record<string, unknown> = {}, action: unknown = null) {
  return { kind: 'lsu', variant_id: 'v-1', product_name: 'Floor lamp', variant: 'Blue', sku: 'LAMP-1', image_url: null, barcode: 'EAN-1',
    lsu: { identity: 'LSU-READY1', status: 'stowed', location_code: 'A-1', receive: null, order: null, ...lsu }, action };
}

describe('SF-QUICK-SCAN-ENTITY-MODAL-001 — Quick Scan results open the canonical entity detail in the shared modal', () => {
  async function scan(value: string, data: unknown, role: 'operator' | 'owner' = 'operator') {
    jest.mocked(axiosInstance.post).mockResolvedValueOnce({ data });
    renderOperationsAs(role, lifecycleWms(), readyOrders);
    await act(async () => {
      fireEvent.change(scanner(), { target: { value } });
      fireEvent.keyDown(scanner(), { key: 'Enter' });
    });
    return screen.getByRole('dialog');
  }

  it('product opens the canonical Product detail (aggregate inventory), never an inline result', async () => {
    serveCatalog();
    const dialog = await scan('EAN-1', { status: 'found', matches: [productMatch()] });
    expect(within(dialog).getByText('Floor lamp · Blue')).toBeInTheDocument();
    expect(await within(dialog).findByText('Inventory')).toBeInTheDocument();
    expect(within(dialog).getByText('On hand')).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Physical unit' })).toBeNull();
    expect(within(dialog).queryByText(/default title/i)).toBeNull();
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
    expect(axiosInstance.patch).not.toHaveBeenCalled();
    expect(mockSubmitScan).not.toHaveBeenCalled();
  });

  it('LSU detail separates the exact unit from aggregate variant inventory', async () => {
    serveCatalog();
    const dialog = await scan('LSU-READY1', { status: 'found', matches: [lsuMatch()] });
    expect(within(dialog).getByRole('region', { name: 'Physical unit' })).toBeInTheDocument();
    expect(await within(dialog).findByText('Variant inventory (all units)')).toBeInTheDocument();
  });

  it('operators never see cost; owners keep authorized cost visibility; nobody gets Edit cost or Print', async () => {
    serveCatalog();
    let dialog = await scan('EAN-1', { status: 'found', matches: [productMatch()] }, 'operator');
    await within(dialog).findByText('Inventory');
    expect(within(dialog).queryByText('Unit cost')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Edit cost' })).toBeNull();
    cleanup();
    serveCatalog();
    dialog = await scan('EAN-1', { status: 'found', matches: [productMatch()] }, 'owner');
    await within(dialog).findByText('Inventory');
    expect(within(dialog).getByText('Unit cost')).toBeInTheDocument();
    // Scan entry points never offer Edit cost or Print, even to owners.
    expect(within(dialog).queryByRole('button', { name: /edit cost|print/i })).toBeNull();
  });

  it('location opens the canonical Scan Info location detail', async () => {
    const dialog = await scan('A-1', { status: 'found', matches: [{ kind: 'location', location_code: 'A-1', contents: [{ ...productMatch(), kind: undefined }] }] });
    expect(within(dialog).getByText('Recorded location: A-1')).toBeInTheDocument();
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  });

  it('order opens the canonical Order detail title without internal ids', async () => {
    const dialog = await scan('801', { status: 'found', matches: [{ kind: 'order', lasyncro_order_id: '7f3c1a2b-0000-4000-8000-000000000001', external_order_id: '801', external_order_name: '#801', via: 'external_order', wms_barcode: null, fulfillment_status: 'unfulfilled' }] });
    expect(within(dialog).getByText('Order #801')).toBeInTheDocument();
    const order = within(dialog).getByTestId('canonical-order');
    expect(order).toHaveAttribute('data-order-id', '7f3c1a2b-0000-4000-8000-000000000001');
    expect(order).toHaveAttribute('data-read-only', 'true');
    expect(within(dialog).queryByText(/7F3C1A2B|7f3c1a2b/)).toBeNull();
  });

  it('product with only Default Title never shows it as identity', async () => {
    serveCatalog({ ...catalogVariant, variant_title: 'Default Title' });
    const dialog = await scan('SKU-1', { status: 'found', matches: [productMatch({ variant: 'Default Title' })] });
    expect(within(dialog).getAllByText('Floor lamp').length).toBeGreaterThan(0);
    expect(within(dialog).queryByText(/default title/i)).toBeNull();
  });

  it('not found shows a non-modal message and keeps the scanner available', async () => {
    jest.mocked(axiosInstance.post).mockResolvedValueOnce({ data: { status: 'not_found', matches: [] } });
    renderOperationsAs('operator', lifecycleWms(), readyOrders);
    await act(async () => {
      fireEvent.change(scanner(), { target: { value: 'NOPE' } });
      fireEvent.keyDown(scanner(), { key: 'Enter' });
    });
    expect(screen.getByText('Nothing in the warehouse matches NOPE.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(scanner()).not.toBeDisabled();
  });

  it('ambiguous matches require explicit selection; the action appears only for the selected authorized LSU', async () => {
    serveCatalog();
    const dialog = await scan('DUP-1', { status: 'ambiguous', matches: [productMatch(), lsuMatch({ status: 'received' }, { type: 'stow', task_id: 'ia-stow-1' })] });
    expect(within(dialog).getByText('2 matches')).toBeInTheDocument();
    expect(within(dialog).getByRole('list', { name: 'Scan matches' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Stow task' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /Product \/ variant: Floor lamp/ }));
    expect(screen.queryByRole('button', { name: 'Open Stow task' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to 2 matches' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Exact LSU: LSU-READY1/ }));
    expect(screen.getByRole('button', { name: 'Open Stow task' })).toBeInTheDocument();
    expect(lastSearch).toBe('');
  });

  it('suspends Quick Scan while open and restores scanner focus on dismissal', async () => {
    await scan('A-1', { status: 'found', matches: [{ kind: 'location', location_code: 'A-1', contents: [] }] }, 'owner');
    expect(scanner()).toBeDisabled();
    fireEvent.keyDown(scanner(), { key: 'Enter' });
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      act(() => { jest.runOnlyPendingTimers(); });
    } finally {
      jest.useRealTimers();
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(scanner()).not.toBeDisabled();
    expect(document.activeElement).toBe(scanner());
    expect(lastSearch).toBe('');
  });

  it('workflow entry requires the explicit action and closes the modal first', async () => {
    await scan('LSU-M1', { status: 'found', matches: [lsuMatch({ identity: 'LSU-M1', status: 'received', location_code: null }, { type: 'stow', task_id: 'ia-stow-1' })] });
    expect(lastSearch).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Open Stow task' }));
    await waitFor(() => expect(param('stowTaskId')).toBe('ia-stow-1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  });
});

describe('H — inventory maintenance preserves Count and reconciliation authority outside the lifecycle', () => {
  it('Free Scan has no second local entry, and every open count is a task in the Count stage', () => {
    renderOperationsAs('owner', lifecycleWms({ recountTasks: countTasks() }), readyOrders);
    expect(screen.queryByRole('button', { name: /^inventory checks\b/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^reconcile inventory$/i })).not.toBeInTheDocument();
    // S8.1: the single management Free Scan entry is the canonical global
    // (topnav) one — Operations renders no second, local trigger for owners.
    expect(screen.queryAllByRole('button', { name: /^free scan$/i })).toHaveLength(0);
    expect(stageFilter('Count')).toHaveAccessibleName(/^Count\D+6\b/);
    expect(within(stageRegion('Count')).getAllByRole('article').length).toBeGreaterThan(0);
  });

  it('S8.1 entry ownership: admins have no local Free Scan; operators keep exactly one, outside every lifecycle stage', () => {
    const adminView = renderOperationsAs('admin', lifecycleWms(), readyOrders);
    expect(screen.queryAllByRole('button', { name: /^free scan$/i })).toHaveLength(0);
    adminView.unmount();
    renderOperationsAs('operator', lifecycleWms(), readyOrders);
    expect(screen.getAllByRole('button', { name: /^free scan$/i })).toHaveLength(1);
    const freeScan = screen.getByRole('button', { name: /^free scan$/i });
    for (const name of STAGES) {
      const region = queryStageRegion(name);
      if (region) expect(region.contains(freeScan)).toBe(false);
    }
  });

  it('Count due: every open count is reachable by paging its column', () => {
    render(<WmsModuleFT2 {...baseProps({ canManageRecount: true, recountTasks: countTasks() })} />);
    expect(screen.getAllByRole('button', { name: /^start count/i })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Next page, Ready to start' }));
    expect(screen.getAllByRole('button', { name: /^start count/i })).toHaveLength(1);
  });

  it('Count due: Start count enters the exact task without a reconciliation write', async () => {
    const props = baseProps({ canManageRecount: true, recountTasks: countTasks(), onCountSessionEnter: jest.fn(),
      onFetchCountingLines: jest.fn().mockResolvedValue([]), onFetchCountingFindings: jest.fn().mockResolvedValue([]),
    });
    render(<WmsModuleFT2 {...props} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^start count/i })[0]); });
    expect(props.onCountSessionEnter).toHaveBeenCalledWith('ia-count-0');
    expect(props.onCreateCountingTask).not.toHaveBeenCalled();
  });

  it('locked: Reconcile Inventory in Free Scan keeps upgrade gating and makes no Count or reconciliation requests', () => {
    const props = baseProps({ canManageRecount: true, recountLocked: true, recountTasks: countTasks(), onRecountUpgrade: jest.fn() });
    render(<WmsModuleFT2 {...props} />);
    openReconcileFromFreeScan();
    expect(props.onRecountUpgrade).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /^start count/i })).not.toBeInTheDocument();
    expect(props.onFetchCountingPreview).not.toHaveBeenCalled();
    expect(props.onFetchCountingAssignees).not.toHaveBeenCalled();
    expect(props.onCreateCountingTask).not.toHaveBeenCalled();
  });

  it('0 due: unlocked Reconcile Inventory retains its preview action without creating a task merely on open', async () => {
    const props = baseProps({ canManageRecount: true, recountTasks: [], onFetchCountingPreview: jest.fn().mockResolvedValue([]), onFetchCountingAssignees: jest.fn().mockResolvedValue([]) });
    render(<WmsModuleFT2 {...props} />);
    expect(screen.queryByRole('button', { name: /^count tasks/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^free scan$/i }));
    const launcher = screen.getByRole('dialog', { name: 'Free Scan' });
    await act(async () => { fireEvent.click(within(launcher).getByRole('button', { name: 'Reconcile Inventory' })); });
    expect(props.onFetchCountingPreview).toHaveBeenCalledTimes(1);
    expect(props.onFetchCountingAssignees).toHaveBeenCalledTimes(1);
    expect(props.onCreateCountingTask).not.toHaveBeenCalled();
  });
});

describe('J and color — reserved Ship boundary and semantic styling', () => {
  it('J — existing batch states never fabricate Ship counts, actions or Outbound execution', () => {
    const props = baseProps({ data: { batches: [
      { ...wmsBatch('ia-ready', 'picking'), status: 'pick_complete' },
      { ...wmsBatch('ia-packing', 'picking'), status: 'packing', packed_by: 3 },
      { ...wmsBatch('ia-complete', 'picking'), status: 'pack_complete' },
    ] } });
    const { rerender } = render(<WmsModuleFT2 {...props} />);
    function assertShipBoundary() {
      expect(screen.queryByRole('button', { name: /confirm ship|ship order|ship batch|start shipping/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /ship|outbound/i })).not.toBeInTheDocument();
      // Ship is permitted to be absent or structural; no derived zero/count.
      for (const ship of screen.queryAllByText(/^Ship\b/i)) expect(ship).not.toHaveTextContent(/\d/);
      expect(screen.queryByRole('button', { name: /^Ship.*\d/i })).not.toBeInTheDocument();
      expect(props.onConfirmShipment).not.toHaveBeenCalled();
      expect(props.onPackComplete).not.toHaveBeenCalled();
    }
    assertShipBoundary();
    rerender(<WmsModuleFT2 {...props} data={{ batches: [] }} />);
    assertShipBoundary();
  });

  it('color — Quick Scan typography inherits the operator sans contract', () => {
    render(<WmsModuleFT2 {...baseProps()} />);
    expect(getComputedStyle(scanner()).fontFamily).not.toMatch(/DM Mono/i);
  });

  it('color — Quick Scan status uses semantic tokens instead of raw status colors', () => {
    render(<WmsModuleFT2 {...baseProps()} />);
    let row: HTMLElement | null = screen.getByText('Quick scan');
    while (row && !row.contains(scanner())) row = row.parentElement;
    expect(row).not.toBeNull();
    const colors = [row!, ...Array.from(row!.querySelectorAll<HTMLElement>('*'))].flatMap((node) => {
      const style = getComputedStyle(node);
      return [style.color, style.backgroundColor, style.borderColor, node.getAttribute('stroke') ?? ''];
    });
    expect(colors.join(' ')).not.toMatch(/#E5484D|#4CAF7A|rgba?\(\s*(229,\s*72,\s*77|76,\s*175,\s*122)/i);
  });

  it('color — fresh Start actions use secondary treatment; ongoing actions reserve primary treatment', () => {
    render(<WmsModuleFT2 {...baseProps()} />);
    const start = screen.getByRole('button', { name: /^start picking/i });
    expect(start).toHaveAttribute('data-emphasis', 'secondary');
    expect(start).toHaveAttribute('data-size', 'overview-work-action');
  });
});
