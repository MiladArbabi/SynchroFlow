// INV-02 — the shared item panel (T17 UI, T18, T19, T21). Real window, real sections; only the network is replaced.
import React, { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { OrderDetailModalBody } from 'pages/orders/OrderDetailModalBody';
import { useOrderItemPanel } from 'pages/orders/useOrderItemPanel';
import { VariantDetailModalHost } from 'pages/ft2-pages/VariantDetailModalHost';
import SuppliersPortalPage from 'pages/ft2-pages/SuppliersPortalPage';
import { alertDeepLink, itemPanelVariantId } from 'pages/alerts/alertDeepLink';
import { axiosInstance } from 'api/axiosConfig';

const mockUseOrderDetail = jest.fn();
const mockExecute = jest.fn();
const mockPortal = { purchase_orders: [{ id: 'po1', po_number: 1001, supplier_id: 1, supplier_name: 'S', supplier_contact_email: null, supplier_contact_name: null,
  supplier_moq: null, supplier_on_time_rate: null, supplier_fill_rate: null, status: 'ordered', expected_delivery_date: '2099-10-24', actual_delivery_date: null,
  line_items_count: 1, total_units_ordered: 5, total_units_received: 0, notes: null, document_url: null, created_at: '2026-10-01T10:00:00.000Z',
  receive_job_id: null, receive_status: null, receive_assigned_operator_id: null }], suppliers: [], never_ordered: [], never_ordered_count: 0 };
jest.mock('pages/orders/useOrderDecision', () => ({
  useOrderDecision: () => ({ data: { decision: null, constraints: [{ constraint_type: 'inventory', block_type: 'oversell', target_id: 'v1', target_status: null, started_at: '2026-09-02T12:00:00Z' }] }, isLoading: false, isError: false, error: null }),
  useExecuteOrderDecision: () => ({ mutate: mockExecute, isPending: false, isSuccess: false, isError: false, error: null }),
}));
jest.mock('pages/orders/useOrderDetail', () => ({ useOrderDetail: () => mockUseOrderDetail() }));
jest.mock('pages/orders/usePickExceptionsForOrder', () => ({ usePickExceptionsForOrder: () => ({ data: { exceptions: [] } }), useResolvePickException: () => ({}) }));
jest.mock('pages/problem-center/usePackDecisions', () => ({ useOrderPackDecisions: () => ({ data: { requests: [] }, isLoading: false }) }));
jest.mock('pages/orders/useShippingAddress', () => ({ useUpdateShippingAddress: () => ({ mutate: jest.fn(), isPending: false }) }));
jest.mock('hooks/useCurrency', () => ({ useCurrency: () => ({ format: (v: unknown) => String(v) }) }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true }) }) }));
jest.mock('pages/suppliers-portal/useSuppliersPortal', () => ({ useSuppliersPortal: () => ({ data: mockPortal, isLoading: false, isError: false, refetch: jest.fn() }) }));
jest.mock('contexts/AuthContext', () => ({ AuthContext: jest.requireActual('react').createContext(null), useAuth: () => ({ user: { id: 7, role: 'owner' } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));

const identity = { productTitle: 'Wool sweater', variantTitle: 'M', sku: 'SW-M-01', imageUrl: null };
const item = (over: { supply?: object; [key: string]: unknown } = {}) => ({
  variantId: 'v1', identity,
  stockRecord: { type: 'count', warning: false }, nextStep: { main: { type: 'order', quantity: 8 }, order: null, stillShort: 0, waiting: null },
  waitingOrders: [{ orderId: 'o1', reference: '#1042', needed: 6 }, { orderId: 'o2', reference: '#1047', needed: 1 }, { orderId: 'o3', reference: '#1050', needed: 1 }],
  ...over,
  supply: { available: 0, belowZero: [], needed: 8, short: 8, arrived: 0, onTheWay: 0, deliveries: [], toPutAway: 0,
    problemBin: { quantity: 0, unverified: false, taskId: null }, draft: 0, toOrder: 8, ...over.supply },
});
let stock: () => unknown;
let post: jest.Mock;
const originalAdapter = axiosInstance.defaults.adapter;
beforeEach(() => {
  stock = () => ({ item: item() });
  post = jest.fn();
  mockUseOrderDetail.mockReturnValue({ data: { externalOrderName: '#1042', lineItems: [], shipping: {}, paymentState: 'paid', timeline: [], fulfillment: { status: 'pending' },
    inventoryAssist: { generatedAt: 'x', items: [{ ...item(), blockerEvidence: { orderRemainingQty: 6, pickableAvailableQty: 0, shortageQty: 6 }, purchasingEvidence: null, treatments: [] }] } }, isLoading: false });
  axiosInstance.defaults.adapter = async (config) => {
    const reply = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    if (config.url?.endsWith('/stock')) return reply(stock());
    if (config.url?.endsWith('/items') || config.url?.endsWith('/catalog')) return reply({ variants: [] });
    if (config.url?.endsWith('/line-items')) return reply({ line_items: [{ id: 'l1', lasyncro_variant_id: 'v1', description: 'Wool sweater', quantity_ordered: 5, quantity_received: 0, unit_cost_cents: null, sku: 'SW-M-01', image_url: null, product_title: 'Wool sweater', variant_title: 'M' }] });
    if (config.method === 'post' && config.url === '/api/v1/wms/recount-tasks') return reply(post(JSON.parse(String(config.data))));
    return reply({});
  };
});
afterAll(() => { axiosInstance.defaults.adapter = originalAdapter; });

let at = '';
const Where = () => { const l = useLocation(); at = l.pathname + l.search; return null; };
const show = (node: ReactNode, path = '/orders/flow?page=3') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}><Where />{node}</MemoryRouter>
  </QueryClientProvider>);
const noop = () => {};
const stockRegion = async () => within(await screen.findByRole('region', { name: 'Stock' }).then(async (r) => { await waitFor(() => expect(within(r).queryByRole('status')).toBeNull()); return screen.getByRole('region', { name: 'Stock' }); }));
const refuse = (code: string) => { throw Object.assign(new Error('refused'), { response: { status: 409, data: { code, error: `[RECOUNT_CREATE] ${code}` } } }); };

describe('INV-02 — item panel content', () => {
  it('shows the figures, waiting orders and the same actions as the order', async () => {
    stock = () => ({ item: item({ supply: { belowZero: [{ locationCode: 'A-03', quantity: -2 }] }, stockRecord: { type: 'count', warning: true } }) });
    show(<VariantDetailModalHost variantId="v1" onClose={noop} />);
    const panel = await stockRegion();
    expect(panel.getByText('Out of stock: 8 short')).toBeInTheDocument();
    expect(panel.getByText('Waiting orders: #1042 needs 6, #1047 needs 1, +1')).toBeInTheDocument();
    const record = within(panel.getByRole('group', { name: 'Stock record' }));
    expect(record.getByText('Below zero: -2 in A-03')).toBeInTheDocument();
    expect(record.getByRole('button', { name: 'Count' })).toBeEnabled();
    fireEvent.click(panel.getByRole('button', { name: 'Order 8' }));
    expect(at).toBe('/suppliers-portal?action=create-po&variantId=v1&description=Wool+sweater%2C+M&sku=SW-M-01&qty=8');
  });

  it('a low item with no order waiting offers Order without a quantity', async () => {
    stock = () => ({ item: item({ supply: { available: 2, needed: 0, short: 0, toOrder: 0 }, waitingOrders: [], nextStep: { main: { type: 'order', quantity: null }, order: null, stillShort: 0, waiting: null } }) });
    show(<VariantDetailModalHost variantId="v1" onClose={noop} />);
    fireEvent.click((await stockRegion()).getByRole('button', { name: 'Order' }));
    expect(at).toBe('/suppliers-portal?action=create-po&variantId=v1&description=Wool+sweater%2C+M&sku=SW-M-01');
  });

  it('T18: shows an operator figures without actions or fields they may not have', async () => {
    const { draft: _d, toOrder: _t, problemBin: _p, ...supply } = item().supply;
    stock = () => ({ item: { ...item(), supply, stockRecord: null, nextStep: { main: null, order: null, stillShort: 8, waiting: 'waiting_for_stock' } } });
    show(<VariantDetailModalHost variantId="v1" onClose={noop} />);
    const panel = await stockRegion();
    expect(panel.getByText('Waiting for stock')).toBeInTheDocument();
    expect(panel.queryAllByRole('button')).toEqual([]);
    expect(panel.queryByText(/draft|Problem Bin|Stock record/)).toBeNull();
  });

  it('says when stock cannot be loaded, and Try again loads it', async () => {
    let fail = true;
    stock = () => { if (fail) throw new Error('down'); return { item: item() }; };
    show(<VariantDetailModalHost variantId="v1" onClose={noop} parentNavigation={{ label: 'Order #1042', onNavigate: noop }} />);
    expect(await screen.findByText('Stock could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('Available')).toBeNull(); // unknown is never 0
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Out of stock: 8 short')).toBeInTheDocument();
  });
});

describe('INV-02 T19 — no recorded stock', () => {
  const open = async () => {
    stock = () => ({ item: item({ stockRecord: { type: 'count_in_bin', warning: false }, countBins: ['A-1', 'B-2'] }) });
    show(<VariantDetailModalHost variantId="v1" onClose={noop} />);
    const panel = await stockRegion();
    // The count covers the whole bin, so neither the button nor the text may promise less.
    expect(panel.getByText('No stock is recorded for this item. If you found some, count the bin it is in.')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Count' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Count bin' }));
    expect(panel.getByText('This counts every item in the bin, not only this one. Stock changes only after the count is approved.')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Start bin count' })).toBeDisabled();
    fireEvent.change(panel.getByLabelText('Where did you find it?'), { target: { value: 'B' } });
    fireEvent.click(await screen.findByRole('option', { name: 'B-2' }));
    expect(panel.getByText('This counts every item in B-2, not only this one. Stock changes only after the count is approved.')).toBeInTheDocument();
    return panel;
  };

  it('asks for the bin and opens the count', async () => {
    post.mockReturnValue({ task: { recount_task_id: 'c9' } });
    const panel = await open();
    fireEvent.click(panel.getByRole('button', { name: 'Start bin count' }));
    await waitFor(() => expect(at).toBe('/warehouse/operations?countTaskId=c9'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ scope: 'location', location_code: 'B-2', discovered_variant_ids: ['v1'] });
  });

  it('each refusal has its own plain message, and the place that settles it', async () => {
    const codes = ['RECOUNT_LOCATION_PROTECTED', 'RECOUNT_LOCATION_INELIGIBLE', 'RECOUNT_DISCOVERED_VARIANT_UNKNOWN', 'RECOUNT_DISCOVERED_VARIANT_NOT_ZERO',
      'RECOUNT_DISCOVERED_VARIANT_CUSTODY', 'RECOUNT_DISCOVERED_VARIANT_LABELLED', 'RECOUNT_CUSTODY_ACTIVE_STOW', 'RECOUNT_CUSTODY_ACTIVE_PICK', 'RECOUNT_CUSTODY_ACTIVE_PROBLEM', 'SOMETHING_NEW'];
    const panel = await open();
    const said = new Set<string>();
    for (const code of codes) {
      post.mockImplementation(() => refuse(code));
      fireEvent.click(panel.getByRole('button', { name: 'Start bin count' }));
      const alert = await panel.findByRole('alert');
      await waitFor(() => expect(said.has(alert.textContent!)).toBe(false));
      expect(alert.textContent).not.toMatch(/RECOUNT|VARIANT|_/);
      said.add(alert.textContent!);
      await waitFor(() => expect(panel.getByRole('button', { name: 'Start bin count' })).toBeEnabled());
    }
    expect(said.size).toBe(codes.length);
    post.mockImplementation(() => refuse('RECOUNT_CUSTODY_ACTIVE_PROBLEM'));
    fireEvent.click(panel.getByRole('button', { name: 'Start bin count' }));
    fireEvent.click(await panel.findByRole('button', { name: 'Open Problem Center' }));
    expect(at).toBe('/warehouse/problem-center');
  });
});

describe('INV-02 T21 — one window, and back to the same place', () => {
  function Orders() {
    const [orderId, setOrderId] = useState<string | null>('order-1');
    const [title, setTitle] = useState('');
    const [footer, setFooter] = useState<ReactNode>(null);
    const close = useCallback(() => setOrderId(null), []);
    const panel = useOrderItemPanel(orderId, title, close);
    return <>
      <EntityDetailModal entityId={panel.itemOpen ? null : orderId} onClose={close} title={title} footerActions={footer}>
        {orderId && <OrderDetailModalBody orderId={orderId} onTitleReady={setTitle} onSubtitleReady={noop} onNavigateToOrder={noop} onFooterReady={setFooter}
          onClose={close} onOpenItem={panel.openItem} returnedFromItem={panel.returnedFrom} />}
      </EntityDetailModal>
      {panel.itemPanel}
    </>;
  }
  const oneWindow = (name: RegExp) => waitFor(() => { const all = screen.getAllByRole('dialog'); expect(all).toHaveLength(1); expect(all[0]).toHaveAccessibleName(name); });

  it('from an order: the item replaces it, Back returns to the same item, Close ends it', async () => {
    show(<Orders />);
    fireEvent.click(await screen.findByRole('button', { name: 'Wool sweater, M' }));
    await oneWindow(/Wool sweater/);
    fireEvent.click(screen.getByRole('button', { name: /Order #1042/ }));
    await oneWindow(/Order #1042/);
    expect(screen.getByRole('button', { name: 'Wool sweater, M' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Wool sweater, M' }));
    await oneWindow(/Wool sweater/);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(at).toBe('/orders/flow?page=3');
  });

  it('from a purchase order: closing returns to the line, and Order opens the filled form on the same page', async () => {
    show(<SuppliersPortalPage />, '/?po=po1');
    const line = await screen.findByRole('button', { name: /Wool sweater/ });
    line.focus();
    fireEvent.click(line);
    await oneWindow(/Wool sweater/);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(at).toBe('/?po=po1');
    expect(line).toHaveFocus();
  });

  it.each([1, 2])('a request to order opens the filled form while purchase orders are already open (%s times)', async (times) => {
    let go: (to: string) => void = noop;
    const Go = () => { go = jest.requireActual('react-router-dom').useNavigate(); return null; };
    show(<><Go /><SuppliersPortalPage /></>, '/?po=po1');
    await screen.findByRole('button', { name: /Wool sweater/ });
    for (let i = 0; i < times; i += 1) {
      React.act(() => go(`/?action=create-po&variantId=v1&description=Sweater+${i}&qty=8`));
      expect(await screen.findByText(`Sweater ${i}`)).toBeInTheDocument();
      expect(screen.getByDisplayValue('8')).toBeInTheDocument();
      await waitFor(() => expect(at).toBe('/'));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  });

  it('a low-stock alert below Growth opens the item; one without a destination stays hidden', () => {
    const alert = { alert_type: 'stock_protection', entity_type: 'variant', entity_id: 'v1', alert_key: 'k', action: null } as never as Parameters<typeof alertDeepLink>[0];
    expect(alertDeepLink(alert)).toBeNull();
    const link = alertDeepLink({ ...alert, itemAction: { route: '/inventory/items?variant=v1', label: 'Open item' } });
    expect(link).toEqual({ route: '/inventory/items?variant=v1', label: 'Open item' });
    expect(itemPanelVariantId(link!.route)).toBe('v1');
    for (const other of ['/inventory/items?filter=low-stock', '/inventory/items?variant=v1&filter=low-stock', '/orders/flow?variant=v1']) expect(itemPanelVariantId(other)).toBeNull();
  });
});

describe('Release D, D6 — not counted yet', () => {
  const record = { type: 'opening_count', warning: false };
  it('shows no zero and no shortage; Count opens the opening count', async () => {
    stock = () => ({ item: item({ supply: { uncounted: true }, stockRecord: record, nextStep: { main: record, order: { quantity: null }, stillShort: null, waiting: null } }) });
    show(<VariantDetailModalHost stockOnly variantId="v1" onClose={noop} />);
    const region = await stockRegion();
    expect(region.getByText('Available').nextElementSibling).toHaveTextContent('Not counted yet');
    expect(region.queryByText(/short/)).toBeNull();
    expect(region.queryByText(/Out of stock/)).toBeNull();
    expect(region.getByRole('button', { name: 'Order' })).toBeVisible();
    expect(region.getAllByRole('button', { name: 'Count' })).toHaveLength(1);
    fireEvent.click(region.getByRole('button', { name: 'Count' }));
    expect(at).toBe('/warehouse/operations');
  });
});
