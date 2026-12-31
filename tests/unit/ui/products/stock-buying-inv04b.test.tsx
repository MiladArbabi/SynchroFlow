// INV-04B — buying from Stock, the item panel and Purchase orders (T27, T28, T31, T32, T33 UI).
// Real pages, routes and plan rules; only the network is replaced. Carries over the
// behaviour of the retired Intelligence, Replenishment and Sourcing screens.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ConfigProvider } from 'contexts/ConfigContext';
import ProductsFT2Page from 'pages/ft2-pages/ProductsFT2Page';
import SuppliersPortalPage from 'pages/ft2-pages/SuppliersPortalPage';
import { LegacyStockRedirect } from '../../../../apps/frontend/src/lifecycle/legacyStockAddress';
import { axiosInstance } from 'api/axiosConfig';

type Tier = 'starter' | 'core' | 'growth' | 'scale';
let mockTier: Tier = 'growth';
let mockRole = 'owner';
jest.mock('runtime/commercialContext', () => {
  const { CAPABILITY_REQUIREMENTS, evaluateAccess, modulesForTier, flagsForTier } = jest.requireActual('@lasyncro/commercial-policy');
  return { useCommercialAccess: () => ({ isResolved: true, decide: (id: string) => evaluateAccess(CAPABILITY_REQUIREMENTS[id],
    { tier: mockTier, modules: new Set(modulesForTier(mockTier)), flags: new Set(flagsForTier(mockTier)) }) }) };
});
jest.mock('contexts/AuthContext', () => {
  const user = { user: { id: 7, get role() { return mockRole; } } };
  return { AuthContext: jest.requireActual('react').createContext(user), useAuth: () => user };
});
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => <div data-testid="upgrade" /> }));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: ({ open, reportIds }: any) => open ? <div data-testid="export">{reportIds.join()}</div> : null }));
jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true, default: () => <div>Items page</div> }));

const paid = () => mockTier === 'growth' || mockTier === 'scale';
const supply = { available: 0, belowZero: [], needed: 8, short: 8, arrived: 0, onTheWay: 0, deliveries: [], toPutAway: 0,
  problemBin: { quantity: 0, unverified: false, taskId: null }, draft: 0, toOrder: 8 };
const item = (over: any = {}) => ({
  variantId: 'v1', identity: { productTitle: 'Wool sweater', variantTitle: 'M', sku: 'SW-M-01', imageUrl: null }, recorded: true,
  stockRecord: null, waitingOrders: [{ orderId: 'o1', reference: '#1042', needed: 8 }],
  nextStep: { main: { type: 'order', quantity: 8 }, order: null, stillShort: 0, waiting: null },
  ...(paid() ? { canChooseSupplier: true, hasSupplier: true } : {}), ...over, supply: { ...supply, ...over.supply },
});
const supplier = (id: number, name: string, over: object = {}) => ({
  id, name, contact_name: null, contact_email: null, on_time_rate: '96.00', fill_rate: '99.00', defect_rate: '0.5', avg_delivery_days: '4', moq: null,
  lead_time_days: 14, score: 91, pooled_qty: 0, units_to_moq: 0, is_preferred: false, preference_tier: null, preference_priority: null,
  preference_scope: null, preference_note: null, ...over,
});
const plan = (over: any = {}) => ({ supplier_id: 7, supplier_name: 'Nordic Knit', moq: 20, lead_time_days: 7, total_qty: 12,
  gates: { moq_met: false, lead_time_set: true, all_lines_have_sku: true },
  requests: [{ id: 'r1', lasyncro_variant_id: 'v1', supplier_id: 7, supplier_name: 'Nordic Knit', qty_requested: 12, title: 'M', product_title: 'Wool sweater', sku: 'SW-M-01', source: 'manual', status: 'pending', created_at: '2026-10-01T00:00:00Z' }], ...over });

let current: any; let row: any; let counts: any; let ranked: any; let origin: string | null; let plans: any[]; let prefs: any[]; let summary: any;
let calls: Array<{ method: string; url: string; params: any; body: any }>;
let fail: (method: string, url: string) => { status: number; error?: string } | null;
const sent = (method: string, part: string) => calls.filter((c) => c.method === method && c.url.includes(part));
const original = axiosInstance.defaults.adapter;
beforeEach(() => {
  mockTier = 'growth'; mockRole = 'owner'; calls = []; visited = []; fail = () => null;
  current = item; row = item; counts = { all: 9, needs: 4, incoming: 2, low: 3 }; origin = null; plans = []; prefs = []; summary = {};
  ranked = [supplier(7, 'Nordic Knit'), supplier(8, 'Backup Mill', { is_preferred: true, preference_priority: 2 })];
  axiosInstance.defaults.adapter = async (config) => {
    const url = config.url ?? ''; const method = config.method ?? 'get';
    calls.push({ method, url, params: config.params ?? {}, body: config.data ? JSON.parse(String(config.data)) : undefined });
    const refused = fail(method, url);
    if (refused) throw Object.assign(new Error('refused'), { isAxiosError: true, response: { status: refused.status, data: { error: refused.error } } });
    const reply = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    if (url.endsWith('/products/stock')) {
      const reorder = config.params.view === 'reorder';
      return reply({ rows: [row()], counts: { ...counts, ...(reorder && paid() ? { reorder: 5 } : {}) }, total: 9, page: 1, limit: 50 });
    }
    if (url.endsWith('/stock')) return reply({ item: current() });
    if (url.includes('operator-summary')) return reply(summary);
    if (url.includes('/sourcing-recommendations/')) return reply({ recommendations: ranked, originating_order_id: origin });
    if (url.endsWith('/reorder-requests')) return reply(method === 'get' ? { by_supplier: plans } : { ok: true });
    if (url.includes('/reorder-requests/convert')) return reply({ po_id: 'po-new' });
    if (url.endsWith('/preferences')) return reply(method === 'get' ? { preferences: prefs } : { preference: {} });
    // The Suppliers view reads return rates; the API always answers with both lists.
    if (url.endsWith('/returns/correlation')) return reply({ data: [], suppliers: [] });
    if (url.endsWith('/line-items')) return reply({ line_items: [] });
    if (url.endsWith('/purchase-orders')) return reply({ purchase_orders: [] });
    if (url.endsWith('/suppliers')) return reply({ suppliers: [{ id: 7, name: 'Nordic Knit', active: true, moq: 20, lead_time_days: 7, open_po_count: 0, total_pos: 0,
      contact_name: null, contact_email: null, contact_phone: null, on_time_rate: null, fill_rate: null, defect_rate: null }] });
    return reply({});
  };
});
afterAll(() => { axiosInstance.defaults.adapter = original; });

let at = ''; let visited: string[] = []; let back: () => void;
const Where = () => { const l = useLocation(); const n = useNavigate(); at = l.pathname + l.search + l.hash; visited.push(at); back = () => n(-1); return null; };
const show = (...path: string[]) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConfigProvider>
    <MemoryRouter initialEntries={path} initialIndex={path.length - 1}><Where /><Routes>
      <Route path="/inventory/replenishment" element={<LegacyStockRedirect screen="replenishment" />} />
      <Route path="/suppliers-portal/sourcing" element={<LegacyStockRedirect screen="sourcing" />} />
      <Route path="/demand/*" element={<LegacyStockRedirect screen="replenishment" />} />
      <Route path="/inventory/*" element={<ProductsFT2Page />} />
      <Route path="/suppliers-portal/*" element={<SuppliersPortalPage />} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter></ConfigProvider></QueryClientProvider>);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const suppliersPart = () => screen.findByRole('region', { name: 'Suppliers' });

describe('Release D, D6 — stock not counted yet', () => {
  it('Count comes first; buying stays possible, and the merchant decides how many', async () => {
    const record = { type: 'opening_count', warning: false };
    current = () => item({ supply: { uncounted: true, toOrder: undefined }, stockRecord: record, nextStep: { main: record, order: { quantity: null }, stillShort: null, waiting: null } });
    show('/inventory?variant=v1');
    const part = within(await suppliersPart());
    await part.findByText('Nordic Knit');
    expect(part.getByRole('textbox', { name: 'Quantity' })).toHaveValue('');
    expect(part.queryByText(/for waiting orders|suggested/)).toBeNull();
    expect(part.getByRole('button', { name: 'Add to plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Count' })).toBeVisible();
    fireEvent.click(part.getByRole('button', { name: 'Order' }));
    const order = new URL(visited.find((a) => a.includes('create-po'))!, 'http://x').searchParams;
    expect(order.get('variantId')).toBe('v1');
    expect(order.has('qty')).toBe(false);
  });
});

describe('T33 — Stock', () => {
  it('shows the shop totals in the inventory Pulse; an unknown figure is never 0', async () => {
    summary = { inventoryState: { onHandUnits: 120, availableUnits: 100, reservedUnits: null, noValidPickLocationCount: 2 }, sellability: { blockedReasons: { noInventory: 4, phantom: 0 } } };
    show('/inventory');
    await screen.findByText(/Needed 8/);
    const totals = within(screen.getByRole('region', { name: 'Inventory state' }));
    await totals.findByText('120');
    const figure = (label: string) => totals.getByText(label).parentElement!.textContent;
    expect(['On hand', 'Available', 'Reserved', 'Items not received', 'Items below zero', 'Items without a pick location'].map(figure)).toEqual([
      'On hand120', 'Available100', 'ReservedUnavailable', 'Items not received4', 'Items below zero0', 'Items without a pick location2']);
  });

  it('recovers when the totals cannot be read', async () => {
    fail = (_m, url) => url.includes('operator-summary') ? { status: 500 } : null;
    show('/inventory'); await screen.findByText(/Needed 8/);
    expect(await screen.findByText(/Totals could not be loaded/)).toBeVisible();
    fail = () => null; summary = { inventoryState: { onHandUnits: 1, availableUnits: 1, reservedUnits: 0, noValidPickLocationCount: 0 } };
    click('Try again');
    await waitFor(() => expect(screen.queryByText(/could not be loaded/)).toBeNull());
    expect(screen.getAllByText('Unavailable')).toHaveLength(2); // not received and below zero were not sent
  });

  it('opens Reorder soon with days left, and counts it for the other views without waiting for it', async () => {
    row = () => item({ forecast: { urgency: 'critical', daysLeft: 1, soldPerDay: 2, confidence: 'high', leadTimeDays: 7, suggested: 30, coverageDays: 14 }, hasSupplier: false });
    show('/inventory');
    expect(await screen.findByText('About 1 day left')).toBeVisible();
    expect(screen.getByText('No supplier yet')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Reorder soon 5' }));
    await waitFor(() => expect(at).toBe('/inventory?view=reorder'));
    await waitFor(() => expect(sent('get', '/products/stock').some((c) => c.params.view === 'reorder' && c.params.limit === undefined)).toBe(true));
  });

  it('has no Filter or Sort menus; a linked filter is named and can be removed', async () => {
    show('/inventory?view=all&filter=critical&page=3'); await screen.findByText(/Needed 8/);
    for (const name of [/^Filter/, /^Sort/]) expect(screen.queryByRole('button', { name })).toBeNull();
    await waitFor(() => expect(calls.at(-1)!.params).toMatchObject({ filter: 'critical' }));
    click('Critical ×');
    expect(at).toBe('/inventory?view=all');
  });

  it('sorts on the server from the column headings', async () => {
    show('/inventory?view=all&page=3'); await screen.findByText(/Needed 8/);
    click(/^Stock$/);
    expect(at).toBe('/inventory?view=all&sort=short');
    await waitFor(() => expect(sent('get', '/products/stock').some((c) => c.params.sort === 'short')).toBe(true));
  });
});

describe('T28 — what each plan sees and asks for', () => {
  it.each(['starter', 'core'] as Tier[])('%s: no buying plan, no locked button and no such request', async (tier) => {
    mockTier = tier;
    show('/inventory?view=reorder&filter=critical&sort=soonest&variant=v1');
    await screen.findByRole('region', { name: 'Stock' });
    await screen.findByText(/#1042 needs 8/);
    expect(screen.getByRole('button', { name: /^Low/, hidden: true })).toHaveAttribute('aria-pressed', 'true');
    for (const name of [/Reorder soon/, /^Filter/, /^Sort/, /Add to plan/, /Assign supplier/]) expect(screen.queryByRole('button', { name, hidden: true })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Suppliers' })).toBeNull();
    expect(screen.queryByTestId('upgrade')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Order 8' }).length).toBeGreaterThan(0);
    expect(sent('get', '/products/stock').every((c) => c.params.view === 'low' && !c.params.filter && !c.params.sort)).toBe(true);
    expect(calls.filter((c) => /sourcing|preferences|reorder-requests|demand/.test(c.url))).toEqual([]);
  });

  it.each(['starter', 'core'] as Tier[])('%s: Purchase orders neither asks for nor shows planned orders', async (tier) => {
    mockTier = tier; plans = [plan()];
    show('/suppliers-portal?planned=7');
    await screen.findByTestId('purchasing-workspace');
    await waitFor(() => expect(sent('get', '/purchase-orders').length + sent('get', '/suppliers').length).toBeGreaterThan(0));
    expect(screen.queryByText(/Planned/)).toBeNull();
    expect(calls.filter((c) => /sourcing|preferences|reorder-requests/.test(c.url))).toEqual([]);
  });

  it('an operator on Growth gets no filters and no supplier part', async () => {
    mockRole = 'operator'; current = () => item({ canChooseSupplier: undefined, nextStep: { main: null, order: null, stillShort: 8, waiting: 'waiting_for_stock' } });
    show('/inventory?variant=v1');
    await screen.findByText(/#1042 needs 8/);
    expect(screen.queryByRole('button', { name: /^Filter/, hidden: true })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Suppliers' })).toBeNull();
    expect(sent('get', 'sourcing')).toEqual([]);
  });

  it('Basic has no Export', async () => {
    mockTier = 'starter'; show('/inventory'); await screen.findByText(/Needed 8/);
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });
});

describe('T31 — suppliers in the item panel', () => {
  const buy = async (address = '/inventory?variant=v1') => { show(address); const part = await suppliersPart(); await within(part).findByRole('radiogroup'); return within(part); };

  it('keeps the server ranking and orders the edited quantity from the chosen supplier', async () => {
    const part = await buy();
    expect(part.getAllByRole('radio')).toHaveLength(2);
    expect(part.getByRole('radiogroup').textContent).toMatch(/^Nordic Knit.*Backup Mill.*Backup/);
    expect(part.getByRole('radio', { name: /Nordic Knit/ })).toBeChecked();
    expect(part.getByText('8 for waiting orders')).toBeVisible();
    fireEvent.click(part.getByRole('radio', { name: /Backup Mill/ }));
    fireEvent.change(part.getByLabelText('Quantity'), { target: { value: '15' } });
    fireEvent.click(part.getByRole('button', { name: 'Order 15' }));
    expect(Object.fromEntries(new URL(visited.find((a) => a.includes('create-po'))!, 'http://x').searchParams)).toMatchObject({ action: 'create-po', variantId: 'v1', sku: 'SW-M-01', qty: '15', supplierId: '8' });
    expect(calls.filter((c) => c.method !== 'get')).toEqual([]);
  });

  it('below a supplier minimum Order stays the main button, with Add to plan beside it', async () => {
    ranked = [supplier(7, 'Nordic Knit', { moq: 20, pooled_qty: 4 })];
    const part = await buy();
    expect(part.getByText('8 more to reach their minimum of 20')).toBeVisible();
    expect(part.getByRole('button', { name: 'Order 8' }).className).toContain('contained');
    expect(part.getByRole('button', { name: 'Add to plan' }).className).not.toContain('contained');
  });

  it('plans the edited quantity with the order the server confirmed and what was shown', async () => {
    origin = 'o1';
    const part = await buy('/inventory?variant=v1&orderId=o1&treatmentKey=source_remaining');
    expect(sent('get', 'sourcing-recommendations')[0].params).toEqual({ orderId: 'o1' });
    expect(calls.filter((c) => c.method !== 'get')).toEqual([]); // opening writes nothing
    fireEvent.change(part.getByLabelText('Quantity'), { target: { value: '9' } });
    fireEvent.click(part.getByRole('button', { name: 'Add to plan' }));
    await waitFor(() => expect(sent('post', 'reorder-requests')).toHaveLength(1));
    expect(sent('post', 'reorder-requests')[0].body).toMatchObject({ lasyncro_variant_id: 'v1', supplier_id: 7, qty_requested: 9, originating_order_id: 'o1', shown_treatment_key: 'source_remaining' });
  });

  it('claims no order the server did not confirm', async () => {
    const part = await buy('/inventory?variant=v1&orderId=other&treatmentKey=source_remaining');
    fireEvent.click(part.getByRole('button', { name: 'Add to plan' }));
    await waitFor(() => expect(sent('post', 'reorder-requests')).toHaveLength(1));
    expect(sent('post', 'reorder-requests')[0].body).not.toHaveProperty('originating_order_id');
    expect(sent('post', 'reorder-requests')[0].body).not.toHaveProperty('shown_treatment_key');
  });

  it('keeps Order working when suppliers cannot be read or a plan is refused', async () => {
    fail = (_m, url) => url.includes('sourcing-recommendations') ? { status: 500 } : null;
    show('/inventory?variant=v1');
    const part = within(await suppliersPart());
    expect(await part.findByText(/Suppliers could not be loaded. You can still order./)).toBeVisible();
    expect(part.getByRole('button', { name: 'Order 8' })).toBeEnabled();
    expect(part.queryByRole('button', { name: 'Add to plan' })).toBeNull();
    fail = (method) => method === 'post' ? { status: 409, error: 'Already planned.' } : null;
    fireEvent.click(part.getByRole('button', { name: 'Try again' }));
    fireEvent.click(await part.findByRole('button', { name: 'Add to plan' }));
    expect(await part.findByText('Already planned.')).toBeVisible();
    expect(part.getByRole('button', { name: 'Order 8' })).toBeEnabled();
  });

  it('refuses a quantity that is not a whole number of units', async () => {
    const part = await buy();
    for (const value of ['0', '-3', '2.5', 'many']) {
      fireEvent.change(part.getByLabelText('Quantity'), { target: { value } });
      expect(part.getByRole('button', { name: 'Order' })).toBeDisabled();
      expect(part.getByRole('button', { name: 'Add to plan' })).toBeDisabled();
    }
  });

  it('assigning a supplier refreshes the part in place', async () => {
    ranked = [];
    show('/inventory?variant=v1');
    const part = within(await suppliersPart());
    expect(await part.findByText('No supplier yet')).toBeVisible();
    fireEvent.click(part.getByRole('button', { name: 'Assign supplier' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Assign supplier/ }));
    fireEvent.mouseDown((await dialog.findAllByRole('combobox'))[0]);
    fireEvent.click(await screen.findByRole('option', { name: /Nordic Knit/ }));
    ranked = [supplier(7, 'Nordic Knit', { is_preferred: true, preference_priority: 1 })];
    fireEvent.click(dialog.getByRole('button', { name: /^(Assign|Save)/ }));
    expect(await screen.findByRole('radio', { name: /Nordic Knit/, hidden: true })).toBeChecked();
    expect(sent('post', '/preferences')[0].body).toMatchObject({ supplier_id: 7, scope_type: 'variant', scope_id: 'v1' });
    expect(at).toBe('/inventory?variant=v1');
  });

  it('has no suppliers part when stock already covers the need', async () => {
    current = () => item({ supply: { onTheWay: 8, toOrder: 0 }, nextStep: { main: null, order: null, stillShort: 0, waiting: 'on_the_way' } });
    show('/inventory?variant=v1');
    await screen.findByText(/#1042 needs 8/);
    expect(screen.queryByRole('region', { name: 'Suppliers' })).toBeNull();
    expect(sent('get', 'sourcing')).toEqual([]);
  });

  it('B1: suggests only what the server still wants bought, and opens the started draft or delivery', async () => {
    const forecast = { urgency: 'warning', daysLeft: 6, soldPerDay: 1, confidence: 'high', leadTimeDays: 7, suggested: 30, coverageDays: 14 };
    const idle = { needed: 0, short: 0, toOrder: 0, available: 5 };
    const view = (supply: object, main: object, order: object | null = null) => {
      current = () => item({ supply: { ...idle, ...supply }, waitingOrders: [], forecast, nextStep: { main, order, stillShort: 0, waiting: null } });
      return show('/inventory?variant=v1');
    };
    const stock = async () => within(await screen.findByRole('region', { name: 'Stock' }));

    let page = view({ arrived: 10 }, { type: 'receive', poId: 'po-1' }, { quantity: 20 });
    expect(await (await stock()).findByRole('button', { name: 'Receive' })).toBeVisible();
    const part = within(await suppliersPart());
    expect(await part.findByRole('button', { name: 'Order 20' })).toBeVisible();
    expect(await part.findByText('20 suggested for about 14 days')).toBeVisible();
    expect(screen.queryByText(/30 suggested/)).toBeNull();
    page.unmount();

    page = view({ arrived: 100 }, { type: 'receive', poId: 'po-1' });
    fireEvent.click(await (await stock()).findByRole('button', { name: 'Receive' }));
    expect(visited.at(-1)).toBe('/suppliers-portal?action=receive&poId=po-1');
    page.unmount();

    view({ draft: 30 }, { type: 'open_draft', poId: 'po-2' });
    const drafted = await stock();
    expect(await drafted.findByRole('button', { name: 'Open draft' })).toBeVisible();
    expect(screen.queryByText(/suggested/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Suppliers' })).toBeNull();
    fireEvent.click(drafted.getByRole('button', { name: 'Open draft' }));
    expect(visited.at(-1)).toBe('/suppliers-portal?po=po-2');
  });

  it('says what the forecast knows and leaves out what it does not', async () => {
    current = () => item({ supply: { needed: 0, short: 0, toOrder: 0, available: 5 }, waitingOrders: [], nextStep: { main: { type: 'order', quantity: 30 }, order: null, stillShort: 0, waiting: null },
      forecast: { urgency: 'warning', daysLeft: 12, soldPerDay: 0.0055, confidence: 'low', leadTimeDays: 7, suggested: 30, coverageDays: 14 } });
    const first = show('/inventory?variant=v1');
    expect(await screen.findByText('About 12 days left · sells less than 0.1 a day (low confidence)')).toBeVisible();
    expect(await screen.findByText('30 suggested for about 14 days')).toBeVisible();
    first.unmount();
    current = () => item({ forecast: { urgency: 'no_velocity', daysLeft: null, soldPerDay: 0, confidence: 'none', leadTimeDays: null, suggested: null, coverageDays: null } });
    show('/inventory?variant=v1');
    expect(await screen.findByText('No recent sales')).toBeVisible();
    expect(screen.queryByText(/days left|suggested/)).toBeNull();
  });
});

describe('T32 — planned orders and preferences', () => {
  const open = async (address = '/suppliers-portal?planned=7') => { show(address); return within(await screen.findByRole('region', { name: 'Planned: Nordic Knit' })); };

  it('opens a plan from the item it holds and shows progress toward the minimum', async () => {
    plans = [plan()];
    const detail = await open('/suppliers-portal?plan=v1');
    expect(detail.getByText('12 of 20 units (minimum)')).toBeVisible();
    expect(detail.getByText('8 more to reach the minimum')).toBeVisible();
    expect(detail.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '12');
    expect(detail.getByText('Not ordered yet')).toBeVisible();
  });

  it('asks before ordering below the minimum, then opens the one new draft', async () => {
    plans = [plan()];
    const detail = await open();
    fireEvent.click(detail.getByRole('button', { name: 'Create draft' }));
    expect(sent('post', 'convert')).toHaveLength(0);
    const dialog = within(await screen.findByRole('dialog', { name: 'Order below minimum?' }));
    plans = [];
    const sure = dialog.getByRole('button', { name: 'Order anyway' });
    fireEvent.click(sure); fireEvent.click(sure);
    await waitFor(() => expect(at).toBe('/suppliers-portal?po=po-new'));
    expect(sent('post', 'convert')).toHaveLength(1);
    expect(sent('post', 'convert')[0].body).toMatchObject({ override_moq: true });
  });

  it('a refused draft keeps the plan and says why', async () => {
    plans = [plan({ gates: { moq_met: true, lead_time_set: true, all_lines_have_sku: true } })];
    const detail = await open();
    fail = (method, url) => method === 'post' && url.includes('convert') ? { status: 422, error: 'A planned item has no SKU.' } : null;
    fireEvent.click(detail.getByRole('button', { name: 'Create draft' }));
    expect(await detail.findByText('A planned item has no SKU.')).toBeVisible();
    expect(detail.getByRole('button', { name: 'Create draft' })).toBeEnabled();
  });

  it('no minimum allows a draft without an override or progress target', async () => {
    plans = [plan({ moq: null, gates: { moq_met: true, lead_time_set: true, all_lines_have_sku: true } })];
    const detail = await open();
    expect(detail.queryByRole('progressbar')).toBeNull();
    fireEvent.click(detail.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(sent('post', 'convert')).toHaveLength(1));
    expect(sent('post', 'convert')[0].body).toEqual({ supplier_id: 7 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a met minimum needs no question', async () => {
    plans = [plan({ total_qty: 20, gates: { moq_met: true, lead_time_set: true, all_lines_have_sku: true } })];
    const detail = await open();
    fireEvent.click(detail.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(sent('post', 'convert')).toHaveLength(1));
    expect(sent('post', 'convert')[0].body.override_moq ?? false).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a missing delivery time or SKU blocks the draft and links to where it is set', async () => {
    const [request] = plan().requests;
    plans = [plan({ gates: { moq_met: true, lead_time_set: false, all_lines_have_sku: false }, requests: [{ ...request, sku: null }] })];
    const detail = await open();
    expect(detail.getByRole('button', { name: 'Create draft' })).toBeDisabled();
    expect(detail.getByRole('link', { name: /Set a delivery time for Nordic Knit/ })).toHaveAttribute('href', '/suppliers-portal/suppliers?supplier=7');
    expect(detail.getByRole('link', { name: /Add a SKU to order: Wool sweater, M/ })).toHaveAttribute('href', '/inventory/items?filter=missing-sku');
  });

  it('removes one planned item, and says so when it cannot', async () => {
    plans = [plan()];
    const detail = await open();
    fail = (method) => method === 'delete' ? { status: 409, error: 'Already in a draft.' } : null;
    fireEvent.click(detail.getByRole('button', { name: 'Remove Wool sweater, M' }));
    expect(await detail.findByText('Already in a draft.')).toBeVisible();
    fail = () => null; plans = [];
    fireEvent.click(detail.getByRole('button', { name: 'Remove Wool sweater, M' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Planned: Nordic Knit' })).toBeNull());
    expect(sent('delete', '/reorder-requests/r1')).toHaveLength(2);
  });

  it('a supplier shows what it is preferred for and one can be removed', async () => {
    prefs = [{ id: 'p1', supplier_id: 7, supplier_name: 'Nordic Knit', scope_type: 'variant', scope_id: 'v1', priority: 1, note: null, product_title: 'Wool sweater', variant_title: 'M', sku: 'SW-M-01' },
      { id: 'p2', supplier_id: 8, supplier_name: 'Other', scope_type: 'product_type', scope_id: 'Coats', priority: 2, note: null }];
    show('/suppliers-portal/suppliers?supplier=7');
    const part = within(await screen.findByRole('region', { name: 'Preferred for' }));
    expect(await part.findByText('Wool sweater, M')).toBeVisible();
    expect(part.getByText('First choice')).toBeVisible();
    expect(part.queryByText(/Coats/)).toBeNull();
    fireEvent.click(part.getByRole('button', { name: 'Remove Wool sweater, M' }));
    expect(await part.findByText(/No items/)).toBeVisible();
    expect(sent('delete', '/preferences/p1')).toHaveLength(1);
  });
});

describe('T27 — old addresses', () => {
  const buyers = ['growth', 'scale'] as Tier[]; const others = ['starter', 'core'] as Tier[];
  const each = [...buyers, ...others].flatMap((tier) => {
    const list = buyers.includes(tier) ? '/inventory?view=reorder' : '/inventory?view=low';
    const critical = buyers.includes(tier) ? '/inventory?filter=critical&view=reorder' : '/inventory?view=low';
    return [
      ['/inventory/intelligence?utm=a#x', '/inventory?utm=a#x'], ['/inventory/data-quality?search=merino', '/inventory?search=merino'],
      ['/inventory/replenishment', list], ['/inventory/replenishment?filter=critical', critical], ['/demand', list], ['/demand/forecast?filter=critical#plan', `${critical}#plan`],
      ['/suppliers-portal/sourcing', '/inventory?view=needs'],
      ['/suppliers-portal/sourcing?variantId=v1&orderId=o1&treatmentKey=k', '/inventory?orderId=o1&treatmentKey=k&variant=v1'],
    ].map(([from, to]) => [tier, from, to] as const);
  });
  it.each(each)('%s: %s opens %s, without an upgrade page, and Back leaves it', async (tier, from, to) => {
    mockTier = tier;
    show('/start', from);
    await waitFor(() => expect(at).toBe(to));
    expect(screen.queryByTestId('upgrade')).toBeNull();
    await screen.findAllByRole('region', { name: /Stock/, hidden: true });
    if (to.includes('variant=')) expect(await screen.findByRole('dialog')).toHaveTextContent('Wool sweater');
    React.act(() => back());
    await waitFor(() => expect(at).toBe('/start'));
  });
});
