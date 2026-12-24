/**
 * SF-PACK-GENERIC-ENTRY-01 — Pack batch entry by order selection (UI).
 * Real page + module; only the HTTP/provider boundaries are stubbed (same set
 * as WmsModuleFT2.owner-1a-layout). A generic-only order must be openable
 * without an LSU: the operator selects an eligible order, the SERVER opens it,
 * and the established Pack session (scanner-first) takes over.
 */
import React, { type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import { ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';

jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: jest.fn().mockResolvedValue({ data: {} }),
  post: jest.fn().mockResolvedValue({ data: {} }),
  patch: jest.fn().mockResolvedValue({ data: {} }),
} }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 3, role: 'operator' } }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({ useWms: () => mockWms }));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('@lasyncro/wms', () => ({
  WmsModuleFT2: jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(), WmsConnectionBadge: () => null,
}));

const BATCH = 'b47c0000-0000-4000-8000-000000000000';
const GENERIC = 'a1a10000-0000-4000-8000-000000000001';
const HELD = 'a1a10000-0000-4000-8000-000000000002';
const PACKED = 'a1a10000-0000-4000-8000-000000000003';

let mockWms: Record<string, unknown> = {};
const wms = () => ({
  data: { batches: [{
    pick_batch_id: BATCH, status: 'pick_complete', total_line_items: 3, total_units: 4,
    units_picked: 4, units_packed: 0, picked_by: 3, packed_by: null, released_at: '2026-11-20T10:00:00.000Z',
  }] },
  isLoading: false, isError: false, refetch: jest.fn(), stowTasks: [], settings: null,
  openReceiveJobs: [], recountTasks: [], recountLocked: false, recountTasksSettled: true,
  openingInventory: null, refetchOpeningInventory: jest.fn(),
});

const packLine = (order: string, qty: number, over: Record<string, unknown> = {}) => ({
  lasyncro_line_item_id: `line-${order.slice(-1)}`, lasyncro_order_id: order, lasyncro_variant_id: 'variant-g',
  sku: 'GEN-1', product_title: 'Generic mug', variant_title: null, quantity: qty,
  packed_quantity: 0, packable_quantity: qty, pack_scanned: false, has_tracked_unit: false,
  lsu_required_quantity: 0, lsu_outstanding_quantity: 0, generic_remaining_quantity: qty, ...over,
});
const batchOrders = [
  { lasyncro_order_id: GENERIC, external_order_id: '1001', external_order_name: '1001', wms_barcode: 'LSO-1001', total_price: 10, currency: 'USD',
    warehouse_status: 'picked', packable: true, pack_eligibility_status: 'full_pack', pack_evidence_complete: false,
    line_items: [packLine(GENERIC, 2)] },
  { lasyncro_order_id: HELD, external_order_id: '1002', external_order_name: '1002', wms_barcode: 'LSO-1002', total_price: 10, currency: 'USD',
    warehouse_status: 'picked', packable: false, pack_eligibility_status: 'authorization_required', pack_evidence_complete: false,
    line_items: [packLine(HELD, 1, { packable_quantity: 0, generic_remaining_quantity: 0 })] },
  { lasyncro_order_id: PACKED, external_order_id: '1003', external_order_name: '1003', wms_barcode: 'LSO-1003', total_price: 10, currency: 'USD',
    warehouse_status: 'packed', packable: true, pack_eligibility_status: 'full_pack', pack_evidence_complete: true,
    line_items: [packLine(PACKED, 1, { packed_quantity: 1, pack_scanned: true, generic_remaining_quantity: 0 })] },
];

const opened = (over: Partial<PackFreeScanResult> = {}): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: BATCH, lasyncro_unit_id: null, lasyncro_order_id: GENERIC,
  order_complete: false, order_packed: false, batch_complete: false, auto_claimed: true, has_carrier_label: false,
  invoice_printed: false, variant: null,
  order: { lasyncro_order_id: GENERIC, external_order_id: '1001', external_order_name: '1001', wms_barcode: 'LSO-1001', total_price: 10, currency: 'USD',
    shipping_name: 'Ada', shipping_address1: null, shipping_city: 'Oslo', shipping_zip: null, shipping_country_code: 'NO' },
  line_items: [packLine(GENERIC, 2) as unknown as PackFreeScanResult['line_items'][number]],
  ...over,
});

const get = axiosInstance.get as jest.Mock;
const post = axiosInstance.post as jest.Mock;

let lastSearch = '';
function LocationProbe() { lastSearch = useLocation().search; return null; }

function renderEntry(url: string) {
  mockWms = wms();
  get.mockImplementation((u: string) => Promise.resolve(
    u.endsWith('/pack/queue') ? { data: { orders: batchOrders.filter((o) => o.warehouse_status !== 'packed').map((o) => ({ ...o, pick_batch_id: BATCH, pack_state: o.packable ? 'ready' : 'decision_required', session_state: 'available', session: null })) } } : u.includes(`/batch/${BATCH}/orders`) ? { data: { orders: batchOrders } } : { data: {} }));
  post.mockImplementation((u: string) => Promise.resolve(
    u.endsWith(`/batch/${BATCH}/pack/orders/${GENERIC}/open`) ? { data: opened() } : { data: {} }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(
    <MemoryRouter initialEntries={[url]}>
      <ConfigProvider><WmsOperationsPage /></ConfigProvider>
      <LocationProbe />
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

const openCalls = () => post.mock.calls.filter(([u]) => String(u).includes('/pack/orders/'));

beforeEach(() => { jest.clearAllMocks(); lastSearch = ''; });

describe('SF-PACK-GENERIC-ENTRY-01 — batch entry lists orders and opens the selected one', () => {
  it('lists the batch orders; only an eligible, unpacked order is selectable; the LSU scanner stays', async () => {
    renderEntry(`/wms?packBatchId=${BATCH}`);
    const list = await screen.findByRole('list', { name: /orders in this batch/i });
    const generic = within(list).getByRole('listitem', { name: /1001/ });
    const held = within(list).getByRole('listitem', { name: /1002/ });
    const packed = within(list).queryByRole('listitem', { name: /1003/ });
    expect(within(generic).getByRole('button', { name: /pack order 1001/i })).toBeEnabled();
    expect(within(held).queryByRole('button', { name: /pack order/i })).toBeNull();
    expect(within(held).getByRole('button', { name: /review order/i })).toBeEnabled();
    expect(held).toHaveTextContent(/needs an owner decision/i);
    expect(packed).toBeNull();
    expect(screen.getByPlaceholderText(/scan an item or invoice barcode/i)).toBeInTheDocument();
  });

  it('selecting a generic-only order opens it through the server and enters the Pack session (no LSU, no Pack scan sent)', async () => {
    renderEntry(`/wms?packBatchId=${BATCH}`);
    const button = await screen.findByRole('button', { name: /pack order 1001/i });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(openCalls()).toHaveLength(1));
    expect(openCalls()[0][0]).toBe(`/api/v1/wms/batch/${BATCH}/pack/orders/${GENERIC}/open`);
    expect(post.mock.calls.filter(([u]) => /\/pack\/(scan|free-scan)$/.test(String(u)))).toEqual([]);
    expect(await screen.findByPlaceholderText(/scan product barcode/i)).toBeInTheDocument();
    expect(screen.queryByText(/null ✓/)).toBeNull();
    // Refresh-safe: the URL now names the persisted order context.
    expect(new URLSearchParams(lastSearch).get('packOrderId')).toBe(GENERIC);
    expect(new URLSearchParams(lastSearch).get('packBatchId')).toBe(BATCH);
  });

  it('a refresh with packBatchId + packOrderId resumes the same order through the server', async () => {
    renderEntry(`/wms?packBatchId=${BATCH}&packOrderId=${GENERIC}`);
    await waitFor(() => expect(openCalls()).toHaveLength(1));
    expect(openCalls()[0][0]).toBe(`/api/v1/wms/batch/${BATCH}/pack/orders/${GENERIC}/open`);
    expect(await screen.findByPlaceholderText(/scan product barcode/i)).toBeInTheDocument();
  });

  it('a server refusal keeps the operator on the entry page with the reason', async () => {
    renderEntry(`/wms?packBatchId=${BATCH}`);
    post.mockImplementation(() => Promise.reject({ response: { status: 409, data: {
      error: 'BATCH_ALREADY_CLAIMED', message: 'This batch is being packed by another operator.' } } }));
    const button = await screen.findByRole('button', { name: /pack order 1001/i });
    await act(async () => { fireEvent.click(button); });
    expect(await screen.findByText(/being packed by another operator/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/scan product barcode/i)).toBeNull();
  });
});

describe('SF-PACK-GENERIC-ENTRY-01 — Pack session opened by order selection', () => {
  const renderSession = (initial: PackFreeScanResult) => {
    const props = {
      onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
      onPrintInvoice: jest.fn().mockResolvedValue(undefined), onPrintLabel: jest.fn().mockResolvedValue(undefined),
      onComplete: jest.fn(),
    };
    render(<PackSessionPage labelPurchasingEnabled initialFreeScanResult={initial} onPackFreeScan={props.onPackFreeScan}
      onPackCountConfirm={props.onPackCountConfirm} onPrintInvoice={props.onPrintInvoice}
      onPrintLabel={props.onPrintLabel} onCreateProblemTask={jest.fn()} onComplete={props.onComplete} />);
    return props;
  };

  it('a resumed session whose invoice already printed does not print it again', async () => {
    const p = renderSession(opened({ invoice_printed: true }));
    await screen.findByPlaceholderText(/scan product barcode/i);
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    // INVOICE-RECOVERY-004: invoice_printed means "PDF requested", never "sent to printer".
    expect(screen.getByText(/invoice was requested earlier/i)).toBeInTheDocument();
  });

  it('a first-opened generic session waits for an accepted scan before printing and shows no unit identity', async () => {
    const p = renderSession(opened());
    await act(async () => {});
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    expect(screen.queryByText(/✓$/)).toBeNull();
  });
});
