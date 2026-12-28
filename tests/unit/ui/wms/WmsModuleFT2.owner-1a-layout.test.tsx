/** WMS-OPS-OWNER-1A-ALIGNMENT — Owner/Admin 1a "Pipeline board" composition. RED ONLY.
 * Real page + module + config reducer + React Query; only data/provider
 * boundaries are stubbed (same set as WmsModuleFT2.operations-lifecycle-ia).
 * Protects semantic/DOM structure, never pixels: jsdom cannot certify the
 * 1440×900 scroll-free intent, only the structure it depends on. Stage grain,
 * previews, Pick/Pack entry, Quick Scan authority and Console inert behaviour
 * stay owned by the lifecycle-IA suite.
 */
import React, { type ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';

jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: jest.fn().mockResolvedValue({ data: {} }),
  post: jest.fn().mockResolvedValue({ data: {} }),
  patch: jest.fn().mockResolvedValue({ data: {} }),
} }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 3, role: mockRole } }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({ useWms: () => mockWms }));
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
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(), WmsConnectionBadge: () => null,
}));

let mockRole = 'owner';
let mockWms: Record<string, unknown> = {};
let mockReadyToPack: { data: { orders: unknown[]; orderCount: number } } = { data: { orders: [], orderCount: 0 } };

// ── Fixture: counts chosen so lifecycle work cannot be confused with units,
// orders, Ship or inventory-check work ──
const id = (prefix: string) => `${prefix.padEnd(8, '0')}-0000-4000-8000-000000000000`;
function batch(prefix: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    pick_batch_id: id(prefix), status, total_line_items: 2, total_units: 5,
    units_picked: 0, units_packed: 0, picked_by: null, packed_by: null,
    released_at: '2026-10-05T10:00:00.000Z', ...extra,
  };
}
const READY = batch('ready1a', 'pick_complete', { units_picked: 5 });
const readyOrders = ['o1', 'o2', 'o3'].map((o, i) => ({
  pick_batch_id: READY.pick_batch_id, lasyncro_order_id: `order-${o}`, external_order_id: `R-${i}`,
  wms_barcode: `LSO-R${i}`, line_items: [],
}));
const receiveJob = (jobId: string, assignee: number) => ({
  receive_job_id: jobId, status: 'pending', assigned_operator_id: assignee, started_at: null,
  closed_at: null, supplier_name: `Supplier ${jobId}`, po_id: `po-${jobId}`, po_number: 7701,
  total_units: 4, total_variants: 1,
});
const countTask = (i: number) => ({
  recount_task_id: `oa-count-${i}`, label: `Owner count ${i}`, status: 'dispatched', purpose: 'cycle_count',
  scope: 'location', blind: true, assigned_to: 3, claimed_by: null, created_at: '2026-10-05T10:00:00Z',
  claimed_at: null, line_count: 1, counted_count: 0,
});

// Receive 2 jobs · Put away 0 · Pick 3 batches · Pack 2 contexts (one ready batch
// of 3 orders + one packing) · pack_complete has no home · Ship structural.
const EXPECTED_TOTAL = 7;
const EXPECTED_ACTIVE_STAGES = 3;
const OPEN_COUNT_TASKS = 4;
// Wrong grains that must NOT appear as the summary total:
//   +count tasks = 11 · ready orders instead of contexts = 9 · Put away/Ship counted as active = 4/5 stages.
function ownerWms(overrides: Record<string, unknown> = {}) {
  return {
    data: { batches: [
      batch('pend1a', 'pending'), batch('pend2a', 'pending'), batch('pick1a', 'picking', { picked_by: 3 }),
      READY, batch('pack1a', 'packing', { units_picked: 5, packed_by: 9, packer_name: 'Alex' }),
      batch('done1a', 'pack_complete'),
    ] },
    isLoading: false, isError: false, refetch: jest.fn(),
    stowTasks: [], settings: null,
    openReceiveJobs: [receiveJob('oa-rcv-own', 3), receiveJob('oa-rcv-other', 9)],
    recountTasks: Array.from({ length: OPEN_COUNT_TASKS }, (_, i) => countTask(i)),
    recountLocked: false, recountTasksSettled: true, openingInventory: null, refetchOpeningInventory: jest.fn(),
    ...overrides,
  };
}

function alertsQueryWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  return function AlertsQueryWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}
function renderAs(role: 'owner' | 'admin' | 'operator', wms: Record<string, unknown> = ownerWms(), probe?: ReactNode) {
  mockRole = role;
  mockWms = wms;
  mockReadyToPack = { data: { orders: readyOrders, orderCount: readyOrders.length } };
  return render(
    <MemoryRouter initialEntries={['/wms']}>
      <ConfigProvider><WmsOperationsPage /></ConfigProvider>
      {probe}
    </MemoryRouter>,
    { wrapper: alertsQueryWrapper() },
  );
}

const STAGES = ['Receive', 'Stow', 'Pick', 'Pack', 'Ship'] as const;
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
const scanner = () => screen.getByPlaceholderText(/scan an item or invoice barcode/i);
// Pack × Scan & Act integration: the management inventory-maintenance entry is
// Free Scan (its launcher holds Reconcile Inventory); due Count work is the
// separate "Count tasks (N)" control. Both live in the Warehouse header.
const freeScan = () => screen.getByRole('button', { name: /^free scan$/i });
// S8.1: owners/admins use the canonical global (topnav) Free Scan entry; the
// Warehouse header renders no second, local trigger for them.
const localFreeScans = () => screen.queryAllByRole('button', { name: /^free scan$/i });
const newCount = () => screen.queryByRole('button', { name: 'New count' });
const header = () => screen.getByRole('region', { name: 'Operations' });
beforeEach(() => { jest.clearAllMocks(); });

describe('A — compact Owner header composition', () => {
  it.each(['owner', 'admin'] as const)('%s: one Operations header holds the heading, Quick Scan, Ready to scan state and New count; Free Scan is the global entry', (role) => {
    renderAs(role);
    const composition = header();
    expect(within(composition).getByRole('heading', { name: 'Operations' })).toBeInTheDocument();
    expect(composition).toContainElement(scanner());
    expect(within(composition).getByText(/^ready to scan$/i)).toBeInTheDocument();
    expect(localFreeScans()).toHaveLength(0);
    expect(composition).toContainElement(newCount());
    expect(columns().contains(newCount())).toBe(false);
  });

  it('default Owner overview has no Warehouse control shell and no Inventory checks dropdown', () => {
    renderAs('owner');
    expect(screen.queryByRole('region', { name: /^warehouse control$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^inventory checks\b/i })).not.toBeInTheDocument();
  });
});

describe('C — creating a count is always offered to management and is never automatic', () => {
  it('with no counts: New count is offered, no local Free Scan (global entry), and render creates no count task', () => {
    renderAs('owner', ownerWms({ recountTasks: [] }));
    expect(newCount()).toBeEnabled();
    expect(localFreeScans()).toHaveLength(0);
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });
});

describe('F — operator non-regression control', () => {
  it('operator keeps Current work / Up next and gets no Owner header, Reconcile or Inventory admin', () => {
    renderAs('operator');
    expect(screen.getByRole('region', { name: /^current work$/i })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /^up next$/i })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Operations' })).not.toBeInTheDocument();
    expect(newCount()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^reconcile inventory$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^inventory checks\b/i })).not.toBeInTheDocument();
    // S8.1: operators keep their local Free Scan entry, at the 44px control height.
    expect(localFreeScans()).toHaveLength(1);
    expect(getComputedStyle(freeScan()).minHeight).toBe('44px');
  });
});

// ── WMS-OPS-OWNER-1A-VISUAL-PARITY-02 ─────────────────────────────────────────
// Explicit visual contracts expressed through stable semantic seams
// (data-surface / data-emphasis) plus the two ratified geometry/typography
// values (44px controls, 32px stage count). No raw colours.

function isVisuallyHidden(node: HTMLElement) {
  const style = getComputedStyle(node);
  return style.position === 'absolute' && (style.width === '1px' || /rect\(0/.test(style.clip));
}

describe('B — management Quick Scan is one compact 44px control', () => {
  it.each(['owner', 'admin'] as const)('%s: header holds one Quick Scan group with the textbox and Ready to scan, no visible label or helper', (role) => {
    renderAs(role);
    const composition = header();
    const group = within(composition).getByRole('group', { name: /^quick scan$/i });
    expect(group).toContainElement(scanner());
    expect(within(group).getByText(/^ready to scan$/i)).toBeInTheDocument();
    expect(scanner()).toHaveAccessibleName(/quick scan/i);
    expect(scanner()).toHaveAttribute('placeholder', 'Scan an item or invoice barcode');
    for (const label of within(composition).queryAllByText(/^quick scan$/i)) expect(isVisuallyHidden(label)).toBe(true);
    expect(within(composition).queryByText(/look up anything in the warehouse/i)).not.toBeInTheDocument();
    expect(getComputedStyle(group).height).toBe('44px');
    expect(localFreeScans()).toHaveLength(0);
  });

  it('operator control: existing operator scanner presentation is unchanged', () => {
    renderAs('operator');
    expect(scanner()).toBeInTheDocument();
    expect(screen.getByText(/^quick scan$/i)).toBeVisible();
    expect(screen.getByText(/look up anything in the warehouse/i)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /^quick scan$/i })).not.toBeInTheDocument();
  });
});

describe('C — workspace surface hierarchy', () => {
  it('the three columns are canvas surfaces; every rendered work card is a raised surface', () => {
    renderAs('owner');
    for (const name of ['Needs attention', 'In progress', 'Ready to start']) {
      expect(screen.getByRole('region', { name })).toHaveAttribute('data-surface', 'canvas');
    }
    const articles = within(columns()).getAllByRole('article');
    for (const article of articles) expect(article).toHaveAttribute('data-surface', 'raised');
  });

  it('operator control: no stage filters or columns in the operator shell', () => {
    renderAs('operator');
    expect(screen.queryByRole('group', { name: 'Filter by stage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Needs attention' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: /^current work$/i })).toBeInTheDocument();
  });
});

describe('E — current-user active work emphasis (canonical custody predicates only)', () => {
  const started = { status: 'in_progress', started_at: '2026-10-07T08:00:00Z' };
  function emphasisWms() {
    return ownerWms({
      data: { batches: [
        batch('pend3a', 'pending'),
        batch('mypick', 'picking', { picked_by: 3 }),
        batch('otpick', 'picking', { picked_by: 9 }),
        batch('ready3a', 'pick_complete', { units_picked: 5 }),
        batch('mypack', 'packing', { units_picked: 5, packed_by: 3, packer_name: 'Me' }),
        batch('otpack', 'packing', { units_picked: 5, packed_by: 9, packer_name: 'Alex' }),
      ] },
      openReceiveJobs: [
        { ...receiveJob('em-rcv-started', 3), ...started },
        receiveJob('em-rcv-assigned', 3),
        receiveJob('em-rcv-other', 9),
      ],
      stowTasks: [
        { stow_task_id: 'em-stow-mine', lasyncro_variant_id: 'v-em-1', quantity: 2, quantity_placed: 0, location_code: null,
          status: 'in_progress', trigger: 'receive', assigned_operator_id: 3, claimed_by: 3, sku: 'EM-1', product_title: 'Claimed stow widget' },
        { stow_task_id: 'em-stow-assigned', lasyncro_variant_id: 'v-em-2', quantity: 2, quantity_placed: 0, location_code: null,
          status: 'pending', trigger: 'receive', assigned_operator_id: 3, claimed_by: null, sku: 'EM-2', product_title: 'Assigned stow widget' },
      ],
    });
  }
  const card = (stage: string, text: string) => within(stageRegion(stage)).getByText(text).closest('[data-emphasis="current"]');
  const batchArticle = (stage: string, prefix: string) =>
    within(stageRegion(stage)).getByRole('article', { name: `Batch ${id(prefix).slice(0, 8).toUpperCase()}` });

  it('own started Receive, own claimed Stow and own picking work are current; Pack ownership is order-scoped', () => {
    renderAs('owner', emphasisWms());
    expect(card('Receive', 'Supplier em-rcv-started')).not.toBeNull();
    expect(card('Stow', 'Claimed stow widget')).not.toBeNull();
    expect(batchArticle('Pick', 'mypick')).toHaveAttribute('data-emphasis', 'current');
    expect(batchArticle('Pack', 'mypack')).not.toHaveAttribute('data-emphasis', 'current');
  });

  it('assigned-but-not-started, pending, ready and another user\'s active work are never "current"', () => {
    renderAs('owner', emphasisWms());
    // Fixture sanity: every "current" candidate is rendered in its lifecycle home.
    expect(within(stageRegion('Receive')).getByText('Supplier em-rcv-started')).toBeInTheDocument();
    expect(within(stageRegion('Stow')).getByText('Claimed stow widget')).toBeInTheDocument();
    expect(batchArticle('Pick', 'mypick')).toBeInTheDocument();
    expect(batchArticle('Pack', 'mypack')).toBeInTheDocument();
    expect(card('Receive', 'Supplier em-rcv-assigned')).toBeNull();
    expect(card('Receive', 'Supplier em-rcv-other')).toBeNull();
    expect(card('Stow', 'Assigned stow widget')).toBeNull();
    for (const [stage, prefix] of [['Pick', 'pend3a'], ['Pick', 'otpick'], ['Pack', 'ready3a'], ['Pack', 'otpack']] as const) {
      expect(batchArticle(stage, prefix)).not.toHaveAttribute('data-emphasis', 'current');
    }
    expect(document.querySelectorAll('[data-emphasis="current"]').length).toBeLessThanOrEqual(4);
  });
});

function followsInDocumentOrder(first: Element, second: Element) {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

// ── WMS-OPS-OWNER-1A-VISUAL-PARITY-02 (consolidated) ─────────────────────────
// F–K: compact work cards, safe card layout family, scan balance, Ship carrier
// orientation, scroll ownership and the finite board edge. Equal card height is
// a browser certification over the shared data-size family, not a fixed height.

const NORDIC = {
  ...receiveJob('em-nordic', 3), supplier_name: 'Nordic Textile Works', po_number: 1005,
  total_variants: 3, total_units: 180, status: 'in_progress', started_at: '2026-10-07T08:00:00Z',
};
const raisedCards = () => Array.from(columns().querySelectorAll<HTMLElement>('[data-surface="raised"]'));
const isActionButton = (button: HTMLElement) => !/options/i.test(button.getAttribute('aria-label') ?? '');
const pxValue = (value: string) => Number.parseFloat(value);
let lastPath = '';
function PathProbe() { const l = useLocation(); lastPath = `${l.pathname}${l.search}`; return null; }

describe('F — compact work-card content', () => {
  it('active own Receive card keeps identity, compact metadata, ownership/state and one action, without restating the CTA', () => {
    renderAs('owner', ownerWms({ openReceiveJobs: [NORDIC] }));
    const receive = stageRegion('Receive');
    const card = within(receive).getByText('Nordic Textile Works').closest('[data-surface="raised"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(within(card).getByText('PO-1005 · 3 products · 180 units')).toBeInTheDocument();
    expect(card).toHaveTextContent(/assigned to you/i);
    expect(card).toHaveTextContent(/in progress/i);
    expect(within(card).getByRole('button', { name: /^resume receive/i })).toBeInTheDocument();
    expect(within(card).queryByText(/continue receiving shipment/i)).not.toBeInTheDocument();
  });
});

describe('G — safe compact work-card layout family', () => {
  it('every management work card is a compact-work / overview-work flex row with content before an action region', () => {
    renderAs('owner', ownerWms({ openReceiveJobs: [NORDIC, receiveJob('oa-rcv-other', 9)] }));
    const cards = raisedCards();
    expect(cards.length).toBeGreaterThan(3);
    for (const card of cards) {
      expect(card).toHaveAttribute('data-layout', 'compact-work');
      expect(card).toHaveAttribute('data-size', 'overview-work');
      const style = getComputedStyle(card);
      expect(style.display).toBe('flex');
      expect(style.flexDirection).toBe('row');
      expect(style.flexWrap).toBe('wrap');
      expect(style.minWidth).toMatch(/^0(px)?$/);
      for (const action of within(card).queryAllByRole('button').filter(isActionButton)) {
        expect(card.children.length).toBeGreaterThan(1);
        expect((card.firstElementChild as HTMLElement).contains(action)).toBe(false);
        expect((card.lastElementChild as HTMLElement).contains(action)).toBe(true);
      }
    }
  });
});

describe('H — scan balance', () => {
  it('44px scanner is width-capped, Ready to scan never grows or shrinks, header controls match at 44px', () => {
    renderAs('owner');
    const group = within(header()).getByRole('group', { name: /^quick scan$/i });
    const style = getComputedStyle(group);
    expect(style.height).toBe('44px');
    expect(style.maxWidth).toMatch(/px$/);
    expect(pxValue(style.maxWidth)).toBeGreaterThanOrEqual(400);
    expect(pxValue(style.maxWidth)).toBeLessThanOrEqual(520);
    const pill = within(group).getByText(/^ready to scan$/i).parentElement as HTMLElement;
    expect(['', '0']).toContain(getComputedStyle(pill).flexGrow);
    expect(getComputedStyle(pill).flexShrink).toBe('0');
    expect(localFreeScans()).toHaveLength(0);
    expect(getComputedStyle(newCount() as HTMLElement).minHeight).toBe('44px');
  });
});

describe('I — Ship carrier-setup orientation (structural, status-neutral, no execution)', () => {
  it('the Ship filter offers one Configure carriers action to /settings/carriers, says Ship is not tracked, and shows no count, work or carrier-status claim', () => {
    lastPath = '';
    renderAs('owner', ownerWms(), <PathProbe />);
    const ship = stageRegion('Ship').parentElement as HTMLElement;
    expect(stageFilter('Ship')).toHaveTextContent('—');
    expect(stageFilter('Ship')).not.toHaveTextContent(/\d|nothing/i);
    // "Nothing in progress" would claim zero shipping work; Ship is not tracked here.
    expect(columns()).not.toHaveTextContent(/nothing/i);
    for (const name of ['Needs attention', 'In progress', 'Ready to start']) {
      expect(screen.getByRole('region', { name })).toHaveAccessibleDescription('Not tracked here yet');
    }
    expect(within(ship).queryByText(/no carrier connected|carrier connected/i)).not.toBeInTheDocument();
    expect(within(ship).queryAllByRole('article')).toHaveLength(0);
    fireEvent.click(within(ship).getByRole('button', { name: /^configure carriers/i }));
    expect(lastPath).toBe('/settings/carriers');
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });
});

// ── PARITY-02 addendum — ACTIVE PROGRESS VS FRESH WORK ──────────────────────
// Ongoing Put away / Pick / Pack show persisted completion as a progressbar
// seam (data-progress="active"); fresh, ready and Receive work show none.
// Receive has no canonical completed-unit value in the overview projection.

describe('L — active progress vs fresh work', () => {
  function progressWms() {
    return ownerWms({
      data: { batches: [
        batch('frpend', 'pending'),
        batch('acpick', 'picking', { picked_by: 3, units_picked: 2 }),
        batch('frready', 'pick_complete', { units_picked: 5, pick_completed_at: '2026-10-07T09:00:00Z' }),
        batch('acpack', 'packing', { units_picked: 5, units_packed: 1, packed_by: 9, packer_name: 'Alex' }),
      ] },
      openReceiveJobs: [NORDIC, receiveJob('pr-rcv-fresh', 3)],
      stowTasks: [
        { stow_task_id: 'pr-stow-active', lasyncro_variant_id: 'v-pr-1', quantity: 4, quantity_placed: 1, location_code: null,
          status: 'in_progress', trigger: 'receive', assigned_operator_id: 3, claimed_by: 3, sku: 'PR-1', product_title: 'Active stow widget' },
        { stow_task_id: 'pr-stow-fresh', lasyncro_variant_id: 'v-pr-2', quantity: 3, quantity_placed: 0, location_code: null,
          status: 'pending', trigger: 'receive', assigned_operator_id: null, claimed_by: null, sku: 'PR-2', product_title: 'Fresh stow widget' },
      ],
    });
  }
  const article = (stage: string, prefix: string) =>
    within(stageRegion(stage)).getByRole('article', { name: `Batch ${id(prefix).slice(0, 8).toUpperCase()}` });
  const cardOf = (stage: string, text: string) =>
    within(stageRegion(stage)).getByText(text).closest('[data-surface="raised"]') as HTMLElement;
  function expectActive(card: HTMLElement, completed: number, total: number, verb: string) {
    const bar = within(card).getByRole('progressbar');
    expect(bar).toHaveAttribute('data-progress', 'active');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', String(total));
    expect(bar).toHaveAttribute('aria-valuenow', String(completed));
    expect(within(card).getByText(`${completed} of ${total} ${verb}`)).toBeInTheDocument();
    // Progress belongs to the content region; the CTA region stays last.
    expect((card.firstElementChild as HTMLElement).contains(bar)).toBe(true);
  }
  function expectFresh(card: HTMLElement) {
    expect(within(card).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(card.querySelector('[data-progress]')).toBeNull();
  }

  it('ongoing Pick and Put away expose persisted completion as one active progress anatomy', () => {
    renderAs('owner', progressWms());
    expectActive(article('Pick', 'acpick'), 2, 5, 'picked');
    expectActive(cardOf('Stow', 'Active stow widget'), 1, 4, 'stowed');
  });

  it('fresh, ready and Receive work show no progress rail and no fabricated 0/N or percentage', () => {
    renderAs('owner', progressWms());
    expectFresh(article('Pick', 'frpend'));
    expectFresh(article('Pack', 'frready'));
    expectFresh(cardOf('Stow', 'Fresh stow widget'));
    const started = cardOf('Receive', 'Nordic Textile Works');
    expectFresh(started);
    expect(started).not.toHaveTextContent(/\b\d+ of \d+\b|%/);
    expect(started).toHaveTextContent(/assigned to you/i);
    expect(started).toHaveTextContent(/in progress/i);
    expect(within(started).getByRole('button', { name: /^resume receive/i })).toBeInTheDocument();
    expectFresh(cardOf('Receive', 'Supplier pr-rcv-fresh'));
  });
});

// ── PARITY-03 — STATE-AWARE CARD HEIGHT ─────────────────────────────────────
// Fresh work is the compact card state and reserves no progress slot; ongoing
// work (exactly the cards rendering data-progress="active") is the minimally
// taller state. Semantic seam only — the browser certifies the height delta.

describe('M — state-aware work-card height (fresh vs ongoing)', () => {
  function workStateWms() {
    return ownerWms({
      data: { batches: [
        batch('wspend', 'pending'),
        batch('wspick', 'picking', { picked_by: 3, units_picked: 2 }),
        batch('wsready', 'pick_complete', { units_picked: 5, pick_completed_at: '2026-10-07T09:00:00Z' }),
        batch('wspack', 'packing', { units_picked: 5, units_packed: 1, packed_by: 9, packer_name: 'Alex' }),
      ] },
      stowTasks: [
        { stow_task_id: 'ws-stow-fresh', lasyncro_variant_id: 'v-ws-1', quantity: 3, quantity_placed: 0, location_code: null,
          status: 'pending', trigger: 'receive', assigned_operator_id: null, claimed_by: null, sku: 'WS-1', product_title: 'Fresh state widget' },
        { stow_task_id: 'ws-stow-ongoing', lasyncro_variant_id: 'v-ws-2', quantity: 4, quantity_placed: 1, location_code: null,
          status: 'in_progress', trigger: 'receive', assigned_operator_id: 3, claimed_by: 3, sku: 'WS-2', product_title: 'Ongoing state widget' },
      ],
    });
  }
  const batchCard = (stage: string, prefix: string) =>
    within(stageRegion(stage)).getByRole('article', { name: `Batch ${id(prefix).slice(0, 8).toUpperCase()}` });
  const stowCard = (text: string) =>
    within(stageRegion('Stow')).getByText(text).closest('[data-surface="raised"]') as HTMLElement;

  function expectFresh(card: HTMLElement) {
    expect(card).toHaveAttribute('data-work-state', 'fresh');
    expect(card.querySelector('[data-progress="active"]')).toBeNull();
    // No dedicated empty progress spacer/container of any kind.
    expect(card.querySelector('[data-progress], [role="progressbar"], [data-progress-slot]')).toBeNull();
  }
  function expectOngoing(card: HTMLElement) {
    expect(card).toHaveAttribute('data-work-state', 'ongoing');
    expect(card.querySelectorAll('[data-progress="active"]')).toHaveLength(1);
  }

  it('Pick: pending is fresh; picking is ongoing', () => {
    renderAs('owner', workStateWms());
    expectFresh(batchCard('Pick', 'wspend'));
    expectOngoing(batchCard('Pick', 'wspick'));
  });

  it('Pack: ready (pick_complete) is fresh; packing is ongoing', () => {
    renderAs('owner', workStateWms());
    expectFresh(batchCard('Pack', 'wsready'));
    expectOngoing(batchCard('Pack', 'wspack'));
  });

  it('Put away: pending stow is fresh; in-progress stow is ongoing', () => {
    renderAs('owner', workStateWms());
    expectFresh(stowCard('Fresh state widget'));
    expectOngoing(stowCard('Ongoing state widget'));
  });

  it('ongoing state corresponds exactly to cards rendering active progress', () => {
    renderAs('owner', workStateWms());
    const cards = STAGES.flatMap((name) =>
      Array.from(stageRegion(name).querySelectorAll<HTMLElement>('[data-surface="raised"]')));
    const pipelineCards = cards.filter((card) => !card.matches('[data-testid^="receive-work-card-"]'));
    expect(pipelineCards.length).toBeGreaterThanOrEqual(6);
    for (const card of pipelineCards) {
      const hasActive = card.querySelector('[data-progress="active"]') !== null;
      expect(card).toHaveAttribute('data-work-state', hasActive ? 'ongoing' : 'fresh');
    }
  });
});

// ── PARITY-03 — RECEIVE CARD CONSISTENCY (RED ONLY) ─────────────────────────
// Shared card seams and separate compact status tokens; dimensions remain
// browser-certified. Receive never gains numeric progress in this contract.
describe('N — Receive overview card consistency', () => {
  it('started own Receive work uses the compact family with distinct ownership/lifecycle tokens and no extra prose or spacer before its CTA', () => {
    renderAs('owner', ownerWms({ openReceiveJobs: [NORDIC] }));
    const card = within(stageRegion('Receive')).getByTestId(`receive-work-card-${NORDIC.receive_job_id}`);
    expect(card).toHaveAttribute('data-layout', 'compact-work');
    expect(card).toHaveAttribute('data-size', 'overview-work');
    expect(card).toHaveAttribute('data-surface', 'raised');
    expect(card.querySelector('[data-progress="active"]')).toBeNull();
    expect(within(card).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(card).queryByText('Continue receiving shipment')).not.toBeInTheDocument();

    const metadata = within(card).getByText('PO-1005 · 3 products · 180 units');
    expect(metadata).toHaveTextContent(/^PO-1005 · 3 products · 180 units$/);
    const cta = within(card).getByRole('button', { name: 'Resume receive →' });
    expect(cta).toBeInTheDocument();

    // Combined prose cannot satisfy the two distinct visual-token contract.
    expect(within(card).queryByText('Assigned to you · In progress')).not.toBeInTheDocument();
    const ownership = within(card).getByText('Assigned to you', { exact: true });
    const lifecycle = within(card).getByText('In progress', { exact: true });
    expect(ownership).not.toBe(lifecycle);

    // A token has its own rounded visual container, rather than being plain
    // prose. Allow either a direct chip or text nested inside a chip.
    function tokenContainer(label: HTMLElement) {
      let node: HTMLElement | null = label;
      while (node && node !== card) {
        const style = getComputedStyle(node);
        if (Number.parseFloat(style.borderRadius) > 0 &&
          (style.borderStyle === 'solid' || (style.backgroundColor !== '' &&
            style.backgroundColor !== 'transparent' && style.backgroundColor !== 'rgba(0, 0, 0, 0)'))) {
          return node;
        }
        node = node.parentElement;
      }
      throw new Error(`Receive status lacks a compact visual token: ${label.textContent}`);
    }
    const ownershipToken = tokenContainer(ownership);
    const lifecycleToken = tokenContainer(lifecycle);
    expect(ownershipToken).not.toBe(lifecycleToken);
    const statusGroup = ownershipToken.parentElement as HTMLElement;
    expect(lifecycleToken.parentElement).toBe(statusGroup);
    expect(Array.from(statusGroup.children)).toEqual([ownershipToken, lifecycleToken]);

    // Status ends the content region and the CTA immediately follows it:
    // no dedicated spacer or additional prose block can sit between them.
    const content = card.firstElementChild as HTMLElement;
    expect(content.lastElementChild).toBe(statusGroup);
    expect(metadata.parentElement).toBe(content);
    const action = content.nextElementSibling as HTMLElement;
    expect(action).toBe(card.lastElementChild);
    expect(action).toContainElement(cta);
    expect(action.textContent?.trim()).toBe('Resume receive →');
    expect(card.querySelector('[data-progress-slot], [data-spacer]')).toBeNull();
  });
});

// ── PARITY-03 — OVERVIEW TASK CTA PARITY (RED ONLY) ─────────────────────────
// Shared minimum control size and wrapping contract across fresh/ongoing task
// cards. Ship's structural Configure carriers action is deliberately excluded.
describe('O — overview task CTA parity', () => {
  it('Receive, Put away, Pick and Pack task CTAs share a wrapping 36px-minimum family beneath card content and progress', () => {
    renderAs('owner', ownerWms({
      openReceiveJobs: [NORDIC], recountTasks: [],
      data: { batches: [
        batch('ctapend', 'pending'),
        batch('ctapick', 'picking', { picked_by: 3, units_picked: 2 }),
        batch('ctaready', 'pick_complete', { units_picked: 5 }),
        batch('ctapack', 'packing', { units_picked: 5, units_packed: 1, packed_by: 3 }),
      ] },
      stowTasks: [
        { stow_task_id: 'cta-stow-fresh', lasyncro_variant_id: 'v-cta-1', quantity: 3, quantity_placed: 0, location_code: null,
          status: 'pending', trigger: 'receive', assigned_operator_id: null, claimed_by: null, sku: 'CTA-1', product_title: 'Fresh CTA stow' },
        { stow_task_id: 'cta-stow-ongoing', lasyncro_variant_id: 'v-cta-2', quantity: 4, quantity_placed: 1, location_code: null,
          status: 'in_progress', trigger: 'receive', assigned_operator_id: 3, claimed_by: 3, sku: 'CTA-2', product_title: 'Ongoing CTA stow' },
      ],
    }));
    const receiveCta = within(columns()).getByRole('button', { name: 'Resume receive →' });
    const freshStow = within(columns()).getByRole('button', { name: 'Start stow →' });
    const ongoingStow = within(columns()).getByRole('button', { name: 'Resume stow →' });
    const freshPick = within(columns()).getByRole('button', { name: 'Start picking →' });
    const ongoingPick = within(columns()).getByRole('button', { name: 'Resume picking →' });
    const freshPack = within(columns()).getByRole('button', { name: 'Start packing →' });
    const ongoingPack = within(columns()).getByRole('button', { name: 'Choose Pack order →' });
    const taskCtas = [receiveCta, freshStow, ongoingStow, freshPick, ongoingPick, freshPack, ongoingPack];

    function dimensions(cta: HTMLElement) {
      const style = getComputedStyle(cta);
      return {
        minHeight: style.minHeight,
        paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft, paddingRight: style.paddingRight,
        fontSize: style.fontSize, lineHeight: style.lineHeight,
      };
    }
    for (const cta of taskCtas) {
      expect(cta).toHaveAttribute('data-size', 'overview-work-action');
      const style = getComputedStyle(cta);
      expect(Number.parseFloat(style.minHeight)).toBeGreaterThanOrEqual(36);
      // A minimum permits growth for wrapped labels; a fixed height does not.
      expect(['', 'auto']).toContain(style.height);
      expect(style.maxWidth).toBe('100%');
      expect(style.whiteSpace).toBe('normal');
      expect(['anywhere', 'break-word']).toContain(style.overflowWrap);
      expect(style.position).not.toBe('absolute');
      expect(dimensions(cta)).toEqual(dimensions(receiveCta));

      const card = cta.closest('[data-size="overview-work"]') as HTMLElement;
      expect(card).not.toBeNull();
      const content = card.firstElementChild as HTMLElement;
      const action = card.lastElementChild as HTMLElement;
      expect(action).not.toBe(content);
      expect(action).toContainElement(cta);
      expect(content).not.toContainElement(cta);
      expect(followsInDocumentOrder(content, cta)).toBe(true);
      expect(getComputedStyle(action).position).not.toBe('absolute');
      expect(getComputedStyle(action).flexWrap).toBe('wrap');
      for (const progress of Array.from(card.querySelectorAll('[data-progress="active"]'))) {
        expect(content).toContainElement(progress as HTMLElement);
        expect(followsInDocumentOrder(progress, cta)).toBe(true);
      }
    }
    // Progress affects the card content, never the task button dimensions.
    expect(dimensions(freshStow)).toEqual(dimensions(ongoingStow));
    expect(dimensions(freshPick)).toEqual(dimensions(ongoingPick));
    expect(dimensions(freshPack)).toEqual(dimensions(ongoingPack));
  });
});

// ── PARITY-04 — FINAL POLISH (RED ONLY) ─────────────────────────────────────
// P: task-CTA emphasis follows lifecycle state (ongoing = primary, fresh =
// secondary/ghost) via the data-emphasis seam, never colours. Q: structural
// desktop overflow/shrink seams only — the browser certifies 1440×900. R: Ship
// carrier setup is one centered empty-state group.

describe('P — task CTA hierarchy by lifecycle state', () => {
  it('ongoing/resume/continue CTAs are primary; fresh/start CTAs are secondary; all keep the shared action size', () => {
    renderAs('owner', ownerWms({
      openReceiveJobs: [NORDIC], recountTasks: [],
      data: { batches: [
        batch('hipend', 'pending'),
        batch('hipick', 'picking', { picked_by: 3, units_picked: 2 }),
        batch('hiready', 'pick_complete', { units_picked: 5 }),
        batch('hipack', 'packing', { units_picked: 5, units_packed: 1, packed_by: 3 }),
      ] },
      stowTasks: [
        { stow_task_id: 'hi-stow-fresh', lasyncro_variant_id: 'v-hi-1', quantity: 3, quantity_placed: 0, location_code: null,
          status: 'pending', trigger: 'receive', assigned_operator_id: null, claimed_by: null, sku: 'HI-1', product_title: 'Fresh hierarchy stow' },
        { stow_task_id: 'hi-stow-ongoing', lasyncro_variant_id: 'v-hi-2', quantity: 4, quantity_placed: 1, location_code: null,
          status: 'in_progress', trigger: 'receive', assigned_operator_id: 3, claimed_by: 3, sku: 'HI-2', product_title: 'Ongoing hierarchy stow' },
      ],
    }));
    const cta = (_stage: string, name: string) => within(columns()).getByRole('button', { name });
    const ongoing = [
      cta('Receive', 'Resume receive →'), cta('Pick', 'Resume picking →'),
      cta('Stow', 'Resume stow →'),
    ];
    const fresh = [
      cta('Pick', 'Start picking →'),
      cta('Pack', 'Start packing →'),
      cta('Pack', 'Choose Pack order →'),
      cta('Stow', 'Start stow →'),
    ];
    for (const button of ongoing) {
      expect(button).toHaveAttribute('data-size', 'overview-work-action');
      expect(button).toHaveAttribute('data-emphasis', 'primary');
    }
    for (const button of fresh) {
      expect(button).toHaveAttribute('data-size', 'overview-work-action');
      expect(button).toHaveAttribute('data-emphasis', 'secondary');
    }
    // Ship's structural setup action is outside the task-CTA hierarchy.
    const configure = within(stageRegion('Ship').parentElement as HTMLElement).getByRole('button', { name: /^configure carriers/i });
    expect(configure).not.toHaveAttribute('data-size', 'overview-work-action');
  });
});
