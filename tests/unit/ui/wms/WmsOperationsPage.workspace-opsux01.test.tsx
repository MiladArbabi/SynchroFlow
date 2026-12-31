/** OPS-UX-01 — Owner/Admin Operations workspace (Concept B, owner ratified 2026-12-26).
 * Contract: docs/playbooks/wms_webapp_workflow_playbook.md, "OPS-UX-01".
 * Real page, module, alerts reader and config reducer; only transport, auth and
 * WMS data hooks are stubbed. No pixel assertions: AC8 (fit) is a browser check.
 * Tests marked GUARD protect behaviour that already works and must stay GREEN.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';

jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: jest.fn(), post: jest.fn().mockResolvedValue({ data: {} }), patch: jest.fn().mockResolvedValue({ data: {} }),
} }));
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 3, shop_id: 1, role: mockRole } }),
  AuthContext: jest.requireActual('react').createContext({ user: { id: 3, shop_id: 1, role: 'owner' } }),
}));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({ useWms: () => mockWms }));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGrid: () => ({ data: { locations: [] } }), useWarehouseGridOccupancy: () => ({ data: undefined }),
}));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('@lasyncro/wms', () => ({
  ...jest.requireActual('../../../../modules/wms/src/ui/pickPendingRecovery'),
  ...jest.requireActual('../../../../modules/wms/src/ui/problemBinPendingRecovery'),
  WmsModuleFT2: jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(), WmsConnectionBadge: () => null,
}));

let mockRole = 'owner';
let mockWms: Record<string, unknown> = {};

const STAGES = ['Receive', 'Stow', 'Count', 'Pick', 'Pack', 'Ship'] as const;
const COLUMNS = ['Needs attention', 'In progress', 'Ready to start'] as const;
type Column = typeof COLUMNS[number];

// ── Fixtures: one task per ratified placement, each with a unique visible name ──
const T0 = '2026-12-26T08:00:00.000Z';
const receive = (id: string, started: boolean) => ({
  receive_job_id: id, status: started ? 'in_progress' : 'pending', assigned_operator_id: 3,
  started_at: started ? T0 : null, closed_at: null, supplier_name: `Supplier ${id}`,
  po_id: `po-${id}`, po_number: 7701, total_units: 4, total_variants: 1,
});
const stow = (id: string, started: boolean, assigned: number | null = null) => ({
  stow_task_id: id, lasyncro_variant_id: `v-${id}`, quantity: 2, quantity_placed: 0, location_code: 'A-01-01',
  status: started ? 'in_progress' : 'pending', trigger: 'receive', assigned_operator_id: assigned,
  assigned_operator_name: assigned ? 'Alex' : null, claimed_by: started ? 3 : null, claimed_at: started ? T0 : null,
  created_at: T0, sku: `SKU-${id}`, variant_title: null, product_title: `Stow ${id}`, image_url: null, unit_ids: null,
});
const batch = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  pick_batch_id: id, status, total_line_items: 1, total_units: 1, units_picked: 0, units_packed: 0,
  picked_by: status === 'picking' ? 3 : null, packed_by: null, released_at: T0, ...extra,
});
const count = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  recount_task_id: id, label: `Count ${id}`, status, purpose: 'cycle_count', scope: 'location', blind: true,
  assigned_to: null, claimed_by: status === 'dispatched' ? null : 3, created_at: T0,
  claimed_at: status === 'dispatched' ? null : T0, claim_generation: 'g', line_count: 1, counted_count: 0, ...extra,
});
const batchLabel = (id: string) => `Batch ${id.slice(0, 8).toUpperCase()}`;

const ALL_WORK = {
  openReceiveJobs: [receive('rcv-new', false), receive('rcv-now', true)],
  stowTasks: [stow('st-new', false), stow('st-now', true)],
  recountTasks: [count('ct-new', 'dispatched'), count('ct-now', 'counting'), count('ct-review', 'manual_review')],
  data: { batches: [
    batch('pknew001', 'pending'), batch('pknow001', 'picking'),
    batch('pkidle01', 'picking', { picked_by: 9, picker_name: 'Alex', idle_minutes: 45, recovery_threshold_minutes: 30, recovery_eligible: true }),
    batch('paready1', 'pick_complete', { pick_completed_at: T0, units_picked: 1 }),
    batch('panow001', 'packing', { packed_by: 9, packer_name: 'Alex', units_picked: 1 }),
    batch('padone01', 'pack_complete'),
  ] },
};
// AC2: task -> stage, column. Needs attention wins when two would fit.
const PLACEMENT: ReadonlyArray<[name: string, stage: typeof STAGES[number], column: Column]> = [
  ['Supplier rcv-new', 'Receive', 'Ready to start'], ['Supplier rcv-now', 'Receive', 'In progress'],
  ['Stow st-new', 'Stow', 'Ready to start'], ['Stow st-now', 'Stow', 'In progress'],
  ['Count ct-new', 'Count', 'Ready to start'], ['Count ct-now', 'Count', 'In progress'],
  ['Count ct-review', 'Count', 'Needs attention'],
  [batchLabel('pknew001'), 'Pick', 'Ready to start'], [batchLabel('pknow001'), 'Pick', 'In progress'],
  [batchLabel('pkidle01'), 'Pick', 'Needs attention'],
  [batchLabel('paready1'), 'Pack', 'Ready to start'], [batchLabel('panow001'), 'Pack', 'In progress'],
];

function opening(state: string, extra: Record<string, unknown> = {}, progress: Record<string, unknown> = {}) {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: T0, state,
      total_bins: 4, complete_bins: 1, in_progress_bins: 1, needs_review_bins: 0, not_started_bins: 2,
      remaining_bins: 3, progress_pct: 25, all_bins_settled: false, difference_count: 0, differences: [], bins: [],
      ...progress,
    },
    cutover: null, shopify_synced_at: null,
    comparison: { status: 'ready', token: 'reviewed', resume: false, lines: [] }, ...extra,
  };
}
const failedCutover = (status: string) => ({
  status, physical_truth_accepted: true, error_code: null, error_message: status === 'failed' ? 'Try again' : null, completed_at: null,
});

let inbox: unknown[] = [];
function renderPage(role: 'owner' | 'admin' | 'operator', wms: Record<string, unknown> = {}) {
  mockRole = role;
  mockWms = {
    data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(), stowTasks: [], settings: null,
    openReceiveJobs: [], recountTasks: [], recountLocked: false, recountTasksSettled: true, openingInventory: null,
    refetchOpeningInventory: jest.fn(), ...wms,
  };
  (axiosInstance.get as jest.Mock).mockImplementation((url: string) => Promise.resolve({
    data: /\/api\/v1\/alerts\?/.test(url) ? { data: inbox, meta: { total: inbox.length, status: 'inbox' } } : {},
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}><MemoryRouter initialEntries={['/wms']}><ConfigProvider>
      <WmsOperationsPage />
    </ConfigProvider></MemoryRouter></QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, refresh: () => view.rerender(tree()) };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const filters = () => screen.getByRole('group', { name: 'Filter by stage' });
const filter = (stage: string) => within(filters()).getByRole('button', { name: new RegExp(`^${stage}\\b`) });
const column = (name: Column) => screen.getByRole('region', { name });
const showAll = () => screen.queryByRole('button', { name: 'Show all tasks' });
/** A task is found by its visible title, or for batches by its article name. */
const has = (root: HTMLElement, name: string) =>
  within(root).queryAllByRole('article', { name: new RegExp(name) }).length;
const next = (name: Column) => within(column(name)).queryByRole('button', { name: `Next page, ${name}` });
/** Every task name reachable in a column by paging, in order. */
function pageThrough(name: Column, names: string[]): string[] {
  const seen: string[] = [];
  const previous = () => within(column(name)).queryByRole('button', { name: `Previous page, ${name}` }) as HTMLButtonElement | null;
  for (let b = previous(), i = 0; b && !b.disabled && i < 100; b = previous(), i += 1) fireEvent.click(b);
  for (let guard = 0; guard < 100; guard += 1) {
    seen.push(...names.filter((n) => has(column(name), n) > 0));
    const button = next(name) as HTMLButtonElement | null;
    if (!button || button.disabled) return seen;
    fireEvent.click(button);
  }
  throw new Error(`${name} never reached its last page`);
}

beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); inbox = []; });
afterEach(cleanup);

describe('AC1/AC3 — six equal stage filters and three columns', () => {
  it.each(['owner', 'admin'] as const)('%s sees six filters in work order, none selected, above three columns', (role) => {
    renderPage(role, ALL_WORK);
    const buttons = within(filters()).getAllByRole('button');
    expect(buttons).toHaveLength(6);
    STAGES.forEach((stage, i) => {
      expect(buttons[i]).toHaveAccessibleName(new RegExp(`^${stage}\\b`));
      expect(buttons[i]).toHaveAttribute('aria-pressed', 'false');
    });
    const regions = COLUMNS.map(column);
    regions.slice(1).forEach((region, i) => {
      expect(regions[i].compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    expect(screen.queryByRole('region', { name: 'Warehouse pipeline' })).toBeNull();
  });

  it('empty workspace keeps all filters and columns, each column saying it is empty', () => {
    renderPage('owner');
    expect(within(filters()).getAllByRole('button')).toHaveLength(6);
    COLUMNS.forEach((name) => expect(column(name)).toHaveTextContent(/nothing|no work/i));
  });
});

describe('AC2 — placement: every task has exactly one home', () => {
  it.each(PLACEMENT)('%s (%s) is only in %s', (name, _stage, home) => {
    renderPage('owner', ALL_WORK);
    for (const c of COLUMNS) expect(pageThrough(c, [name])).toEqual(c === home ? [name] : []);
  });

  it('a packed batch is not Operations work', () => {
    renderPage('owner', ALL_WORK);
    for (const c of COLUMNS) expect(pageThrough(c, [batchLabel('padone01')])).toEqual([]);
  });
});

describe('AC4 — authoritative totals include counts', () => {
  it('stage numbers, column numbers and the summary agree; Ship never shows a number', () => {
    renderPage('owner', ALL_WORK);
    for (const [stage, n] of [['Receive', 2], ['Stow', 2], ['Count', 3], ['Pick', 3], ['Pack', 2]] as const) {
      expect(filter(stage)).toHaveAccessibleName(new RegExp(`^${stage}\\D+${n}\\b`));
    }
    expect(filter('Ship')).not.toHaveAccessibleName(/\d/);
    expect(filter('Ship')).not.toHaveTextContent(/\d/);
    expect(column('Needs attention')).toHaveAccessibleDescription(/^2 tasks\b/);
    expect(column('In progress')).toHaveAccessibleDescription(/^5 tasks\b/);
    expect(column('Ready to start')).toHaveAccessibleDescription(/^5 tasks\b/);
    expect(screen.getByRole('region', { name: 'Operations' })).toHaveAccessibleDescription(/^5 in progress · 5 ready to start$/i);
    // D4: the column header is the one attention count.
    expect(screen.queryByText(/\d+ needs? attention/i)).toBeNull();
  });
});

describe('AC5 — counts are part of the workspace', () => {
  it('there is no separate Count tasks control', () => {
    renderPage('owner', ALL_WORK);
    expect(column('Needs attention')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^count tasks/i })).toBeNull();
  });

  it('a count waiting for review opens the existing review', async () => {
    renderPage('owner', ALL_WORK);
    const card = within(column('Needs attention')).getByRole('article', { name: /Count ct-review/ });
    fireEvent.click(within(card).getByRole('button', { name: /^Review/ }));
    expect(await screen.findByRole('dialog', { name: /Review count/i })).toBeInTheDocument();
    expect(axiosInstance.post).not.toHaveBeenCalled();
  });

  it('count creation starts from Operations and creates nothing on open', async () => {
    renderPage('owner', ALL_WORK);
    fireEvent.click(screen.getByRole('button', { name: 'New count' }));
    await settle();
    expect(screen.getByRole('dialog', { name: 'New count' })).toBeInTheDocument();
    expect((axiosInstance.post as jest.Mock).mock.calls.filter(([url]) => /recount-tasks\/?$/.test(url))).toEqual([]);
  });

  it.each([
    ['not started', opening('not_started'), 'Ready to start'],
    ['being counted', opening('counting'), 'In progress'],
    ['bins to review', opening('needs_bin_review', {}, { needs_review_bins: 2 }), 'Needs attention'],
    ['a bin never counted', opening('counting', {}, { uncounted_locations: ['C-04-01'] }), 'Needs attention'],
    ['differences to approve', opening('review_required', {}, { difference_count: 1 }), 'Needs attention'],
    ['ready for approval', opening('ready_for_cutover'), 'Needs attention'],
    ['Shopify quantities unavailable', opening('comparison_unavailable', { comparison: { status: 'unavailable', token: null, resume: false, lines: [] } }), 'Needs attention'],
    ['Shopify update failed', opening('ready_for_cutover', { cutover: failedCutover('failed') }), 'Needs attention'],
    ['Shopify update unfinished', opening('ready_for_cutover', { cutover: failedCutover('executing') }), 'Needs attention'],
  ] as const)('opening count, %s: one card in the right column', (_label, openingInventory, home) => {
    renderPage('owner', { openingInventory });
    for (const c of COLUMNS) expect(pageThrough(c, ['Opening count'])).toEqual(c === home ? ['Opening count'] : []);
    expect(filter('Count')).toHaveAccessibleName(/^Count\D+1\b/);
  });

  it('opening count bins are represented once, by the opening card', () => {
    renderPage('owner', {
      openingInventory: opening('counting'),
      recountTasks: [count('ob-1', 'dispatched', { purpose: 'opening_inventory' }), count('ob-2', 'counting', { purpose: 'opening_inventory' })],
    });
    expect(filter('Count')).toHaveAccessibleName(/^Count\D+1\b/);
    for (const c of COLUMNS) expect(pageThrough(c, ['Count ob-1', 'Count ob-2'])).toEqual([]);
  });

  it('GUARD: Shopify is never updated without the review and the consent tick', async () => {
    renderPage('owner', { openingInventory: opening('ready_for_cutover') });
    await settle();
    const approve = screen.queryAllByRole('button', { name: /sync opening inventory to shopify/i });
    approve.forEach((button) => fireEvent.click(button));
    await settle();
    expect((axiosInstance.post as jest.Mock).mock.calls.filter(([url]) => /cutover/.test(url))).toEqual([]);
  });

  it('GUARD: a locked shop is offered no count work', () => {
    renderPage('owner', { recountTasks: [count('ct-new', 'dispatched'), count('ct-review', 'manual_review')], recountLocked: true });
    expect(screen.queryByText('Count ct-new')).toBeNull();
    expect(screen.queryByText('Count ct-review')).toBeNull();
  });
});

describe('AC6 — no duplicated alert strip', () => {
  it('alerts stay in Ops Console: the page shows none of them and writes nothing', async () => {
    inbox = [{
      id: 'a1', alert_key: 'k', source: 'wms', alert_type: 'wms_pick_exception', severity: 'critical',
      title: 'Pick short at bin', message: '', entity_id: null, entity_type: null, revenue_impact: null, category: null,
      audience: 'all', is_active: true, dismissed_at: null, resolved_at: null, acknowledged_at: null, acknowledged_by: null,
      snoozed_until: null, escalated_at: null, rule_id: null, created_at: T0, updated_at: T0, treatment: null, action: null,
    }];
    renderPage('owner', ALL_WORK);
    await settle(); await settle();
    expect(screen.queryByText('Pick short at bin')).toBeNull();
    expect((axiosInstance.post as jest.Mock).mock.calls.filter(([url]) => /\/api\/v1\/alerts\//.test(url))).toEqual([]);
  });
});

describe('AC7 — merchant wording', () => {
  it('own work in progress says Resume, never Continue', () => {
    renderPage('owner', ALL_WORK);
    for (const name of ['Supplier rcv-now', 'Stow st-now', 'Count ct-now', batchLabel('pknow001')]) {
      const card = within(column('In progress')).getByRole('article', { name: new RegExp(name) });
      expect(within(card).getByRole('button', { name: /^Resume/ })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /^Continue/ })).toBeNull();
  });

  it('unassigned work says Open to team, and so does the action that releases it', async () => {
    renderPage('owner', { stowTasks: [stow('st-open', false), stow('st-alex', false, 9)] });
    expect(within(column('Ready to start')).getByRole('article', { name: /Stow st-open/ })).toHaveTextContent('Open to team');
    fireEvent.click(screen.getByTestId('stow-task-menu-st-alex'));
    expect(await screen.findByRole('menuitem', { name: 'Open to team' })).toBeInTheDocument();
    expect(screen.queryByText(/first one to claim/i)).toBeNull();
  });

  it('the stage is called Stow everywhere on the page', () => {
    renderPage('owner', ALL_WORK);
    expect(filter('Stow')).toBeInTheDocument();
    expect(screen.queryByText(/put.?away/i)).toBeNull();
  });
});

describe('AC9 — filter selection and return', () => {
  it('a stage filter narrows all three columns, is announced, and one click returns to all tasks', () => {
    renderPage('owner', ALL_WORK);
    expect(showAll()).toBeNull();
    fireEvent.click(filter('Count'));
    expect(filter('Count')).toHaveAttribute('aria-pressed', 'true');
    expect(within(filters()).getAllByRole('button', { pressed: true })).toHaveLength(1);
    for (const [name, stage, home] of PLACEMENT) {
      expect(pageThrough(home, [name])).toEqual(stage === 'Count' ? [name] : []);
    }
    fireEvent.click(showAll() as HTMLElement);
    expect(within(filters()).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(showAll()).toBeNull();
    for (const c of COLUMNS) {
      const expected = PLACEMENT.filter(([, , home]) => home === c).map(([name]) => name);
      expect(pageThrough(c, expected).sort()).toEqual([...expected].sort());
    }
  });

  it('Ship is a working filter with no invented work, offering only carrier setup', () => {
    renderPage('owner', ALL_WORK);
    fireEvent.click(filter('Ship'));
    expect(filter('Ship')).toHaveAttribute('aria-pressed', 'true');
    for (const c of COLUMNS) expect(within(column(c)).queryAllByRole('article')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /carriers/i })).toBeInTheDocument();
  });
});

describe('AC10 — adaptive pagination', () => {
  const many = Array.from({ length: 35 }, (_, i) => stow(`p${String(i).padStart(2, '0')}`, false));
  const names = many.map((t) => `Stow ${t.stow_task_id}`);

  it('35 tasks are all reachable, each once, without a page-size choice', () => {
    renderPage('owner', { stowTasks: many });
    expect(next('Ready to start')).toBeEnabled();
    expect(pageThrough('Ready to start', names).sort()).toEqual([...names].sort());
    expect(screen.queryByRole('combobox', { name: /per page|rows/i })).toBeNull();
  });

  it('a background refresh keeps the page and the filter; shrinking work never strands an empty page', async () => {
    const view = renderPage('owner', { stowTasks: many });
    fireEvent.click(filter('Stow'));
    fireEvent.click(next('Ready to start') as HTMLElement);
    const before = names.filter((n) => has(column('Ready to start'), n));
    expect(before.length).toBeGreaterThan(0);
    expect(before).not.toContain(names[0]);
    mockWms = { ...mockWms, stowTasks: many.map((t) => ({ ...t })) };
    view.refresh();
    expect(names.filter((n) => has(column('Ready to start'), n))).toEqual(before);
    expect(filter('Stow')).toHaveAttribute('aria-pressed', 'true');
    mockWms = { ...mockWms, stowTasks: many.slice(0, 1) };
    view.refresh();
    await waitFor(() => expect(has(column('Ready to start'), names[0])).toBe(1));
  });
});

describe('AC11 — unchanged boundaries', () => {
  it('GUARD: the operator page has no management workspace', () => {
    renderPage('operator', ALL_WORK);
    expect(screen.queryByRole('group', { name: 'Filter by stage' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Current work' })).toBeInTheDocument();
    expect(screen.queryByText('Count ct-review')).toBeNull();
  });

  it('filtering and paging claim nothing and leave the scanner in place', () => {
    renderPage('owner', ALL_WORK);
    const scanner = screen.getByPlaceholderText(/scan an item or invoice barcode/i);
    STAGES.forEach((stage) => fireEvent.click(filter(stage)));
    expect(screen.getByPlaceholderText(/scan an item or invoice barcode/i)).toBe(scanner);
    expect(axiosInstance.post).not.toHaveBeenCalled();
    expect(axiosInstance.patch).not.toHaveBeenCalled();
  });
});

describe('C3 — final presentation', () => {
  it('the scan field says Ready to scan and Packed orders is an outlined button', () => {
    renderPage('owner');
    const header = screen.getByRole('region', { name: 'Operations' });
    expect(header).toHaveTextContent('Ready to scan');
    expect(header).not.toHaveTextContent('Listening');
    const packed = within(header).getByRole('button', { name: /^Packed orders/ });
    expect(packed).toHaveTextContent(/^Packed orders$/);
    expect(getComputedStyle(packed).minHeight).toBe('44px');
    expect(getComputedStyle(packed).borderStyle).toBe('solid');
  });

  it('an empty stage shows its zero without repeating it in words; unavailable stages still say why', () => {
    renderPage('owner');
    expect(filter('Pick')).toHaveTextContent(/^Pick\s*0\s*$/);
    expect(filter('Ship')).toHaveTextContent('Not tracked here yet');
    expect(screen.queryByText('Nothing waiting')).toBeNull();
  });
});

it('JC5: the page starts bins one by one, names a refused bin in the window, and a retry replays the ready one', async () => {
  const open = { recount_task_id: 'sup-1', location_code: 'C-04-01', status: 'dispatched', assigned_to: 3, claimed_by: null };
  const post = axiosInstance.post as jest.Mock;
  post.mockClear();
  post.mockImplementation((_url: string, body: { location_code: string }) => (body.location_code === 'C-04-01'
    ? Promise.resolve({ data: open })
    : Promise.reject({ response: { data: { error: 'This bin is not active.' } } })));
  renderPage('owner', { openingInventory: opening('counting', {}, { uncounted_locations: ['C-04-01', 'C-04-02'] }) });
  fireEvent.click(await screen.findByRole('button', { name: 'Count missing bins' }));
  const dialog = await screen.findByRole('dialog', { name: 'Choose bins to count' });
  const supplements = () => post.mock.calls.filter(([url]) => url === '/api/v1/wms/opening-inventory/supplements').map(([, body]) => body);
  expect(supplements()).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Count 2 bins' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('1 of 2 bins is ready. C-04-02: This bin is not active.');
  const both = [{ location_code: 'C-04-01', assigned_to: 3 }, { location_code: 'C-04-02', assigned_to: 3 }];
  expect(supplements()).toEqual(both);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Count 2 bins' }));
  await waitFor(() => expect(supplements()).toEqual([...both, ...both]));
  await settle();
  post.mockResolvedValue({ data: {} });
});
