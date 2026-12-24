import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { axiosInstance } from 'api/axiosConfig';
import { ConfigProvider } from 'contexts/ConfigContext';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { printViaQz } from 'utils/qzPrint';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 3, shop_id: 7, role: 'operator' } }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({ useWms: () => mockWms }));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn() }));
jest.mock('@lasyncro/wms', () => ({
  WmsModuleFT2: jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(),
  WmsConnectionBadge: () => null,
}));

const BATCH_A = 'batch-aaa';
const BATCH_B = 'batch-bbb';
const ORDER_A = 'order-c02-a';
const ORDER_B = 'order-c02-b';
const FREE_SCAN = '/api/v1/wms/pack/free-scan';
const SCAN_A = 'LSU-C020000A';
const SCAN_B = 'LSU-C020000B';
const INVALID = 'LSU-C0200BAD';
const mockWms = {
  data: { batches: [BATCH_A, BATCH_B].map((pick_batch_id) => ({
    pick_batch_id, status: 'pick_complete', total_line_items: 1, total_units: 1, units_picked: 1,
  })) },
  isLoading: false, isError: false, refetch: jest.fn(),
  stowTasks: [], settings: null, openReceiveJobs: [], recountTasks: [], recountLocked: false,
  recountTasksSettled: true, openingInventory: null, refetchOpeningInventory: jest.fn(),
};

function packed(batchId: string, orderId: string, orderRef: string, unit: string): PackFreeScanResult {
  return {
    type: 'unit_resolved', pick_batch_id: batchId, lasyncro_order_id: orderId, lasyncro_unit_id: unit,
    order_complete: true, order_packed: true, auto_claimed: false, has_carrier_label: false,
    invoice_printed: false, variant: null,
    order: { lasyncro_order_id: orderId, external_order_id: orderRef, external_order_name: `#${orderRef}`, wms_barcode: null, total_price: 1,
      currency: 'EUR', shipping_name: null, shipping_address1: null, shipping_city: null,
      shipping_zip: null, shipping_country_code: null },
    line_items: [{ lasyncro_line_item_id: `line-${orderId}`, lasyncro_variant_id: 'variant-c02',
      product_title: `Item ${orderRef}`, image_url: null, sku: 'C02', quantity: 1, packed_quantity: 1,
      packable_quantity: 1, pack_scanned: true, has_tracked_unit: true, lsu_outstanding_quantity: 0 }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function RouteProbe() {
  const { search } = useLocation();
  return <output data-testid="pack-route">{search}</output>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wms?packBatchId=${BATCH_A}`]}>
        <ConfigProvider><RouteProbe /><WmsOperationsPage /></ConfigProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const entry = () => screen.getByPlaceholderText('Scan an item or invoice barcode to begin packing');
const route = () => screen.getByTestId('pack-route').textContent;
const post = jest.mocked(axiosInstance.post);
const get = jest.mocked(axiosInstance.get);
const labelUrl = (orderId: string) => `/api/v1/wms/orders/${orderId}/generate-label`;
const invoiceUrl = (orderId: string) => `/api/v1/wms/orders/${orderId}/invoice`;

function scan(value: string) {
  expect(entry()).toHaveFocus();
  fireEvent.change(entry(), { target: { value } });
  fireEvent.keyDown(entry(), { key: 'Enter' });
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
  sessionStorage.clear();
});

it('keeps the real Pack route and scanner through completion, refusal and an order from another batch', async () => {
  const labelA = deferred<{ data: { labelUrl: string } }>();
  const labelB = deferred<{ data: { labelUrl: string } }>();
  const invalidScan = deferred<{ data: { error: string; message: string } }>();
  jest.spyOn(window, 'open').mockImplementation(() => null);
  jest.mocked(printViaQz).mockResolvedValue({ status: 'dispatched', printerName: 'Test printer' });
  get.mockImplementation(async (url) => {
    if (url === '/api/v1/wms/carrier-settings') return { data: { label_purchasing_enabled: true } };
    if (url.endsWith('/invoice')) return { data: new Blob() };
    return { data: { orders: [] } };
  });
  post.mockImplementation(async (url, body) => {
    if (url === labelUrl(ORDER_A)) return labelA.promise;
    if (url === labelUrl(ORDER_B)) return labelB.promise;
    if (url === FREE_SCAN) {
      switch (body.scanned_value) {
        case SCAN_A: return { data: packed(BATCH_A, ORDER_A, '8001', SCAN_A) };
        case INVALID: return invalidScan.promise;
        case SCAN_B: return { data: packed(BATCH_B, ORDER_B, '8002', SCAN_B) };
      }
    }
    throw new Error(`Unexpected POST ${url}`);
  });

  await act(async () => { renderPage(); });
  scan(SCAN_A);
  await waitFor(() => expect(post).toHaveBeenCalledWith(labelUrl(ORDER_A), {}));
  await waitFor(() => expect(route()).toBe(`?packBatchId=${BATCH_A}&packOrderId=${ORDER_A}`));
  expect(screen.getByTestId('pack-session-shell')).toBeInTheDocument();

  await act(async () => labelA.resolve({ data: { labelUrl: 'https://label.test/a' } }));
  await waitFor(() => expect(route()).toBe(`?packBatchId=${BATCH_A}`));
  expect(screen.queryByTestId('pack-session-shell')).toBeNull();
  expect(screen.queryByText('Item 8001')).toBeNull();
  expect(screen.getByTestId('pack-completed-notice')).toHaveTextContent('Order #8001 packed.');
  expect(entry()).toHaveFocus();

  scan(INVALID);
  (entry() as HTMLInputElement).blur(); // A browser may drop focus while the scanner is disabled.
  await act(async () => invalidScan.resolve({ data: { error: 'unknown_barcode', message: 'Barcode not recognised.' } }));
  expect(screen.getByText('Barcode not recognised.')).toBeInTheDocument();
  expect(route()).toBe(`?packBatchId=${BATCH_A}`);
  expect(entry()).toBeEnabled();

  scan(SCAN_B);
  await waitFor(() => expect(post).toHaveBeenCalledWith(labelUrl(ORDER_B), {}));
  await waitFor(() => expect(route()).toBe(`?packBatchId=${BATCH_B}&packOrderId=${ORDER_B}`));
  expect(screen.getByTestId('pack-session-shell')).toHaveTextContent('#8002');
  await act(async () => labelB.resolve({ data: { labelUrl: 'https://label.test/b' } }));
  await waitFor(() => expect(route()).toBe(`?packBatchId=${BATCH_B}`));
  expect(screen.queryByTestId('pack-session-shell')).toBeNull();
  expect(screen.getByTestId('pack-completed-notice')).toHaveTextContent('Order #8002 packed.');
  expect(entry()).toHaveFocus();

  expect(post.mock.calls).toEqual([
    [FREE_SCAN, { scanned_value: SCAN_A }],
    [labelUrl(ORDER_A), {}],
    [FREE_SCAN, { scanned_value: INVALID }],
    [FREE_SCAN, { scanned_value: SCAN_B }],
    [labelUrl(ORDER_B), {}],
  ]);
  expect(get.mock.calls.filter(([url]) => url.endsWith('/invoice')).map(([url]) => url))
    .toEqual([invoiceUrl(ORDER_A), invoiceUrl(ORDER_B)]);

  fireEvent.click(screen.getByRole('button', { name: 'Return to Operations' }));
  await waitFor(() => expect(route()).toBe(''));
  expect(screen.queryByRole('heading', { name: /^Pack batch/ })).toBeNull();
  expect(screen.queryByTestId('pack-completed-notice')).toBeNull();
  expect(post).toHaveBeenCalledTimes(5);
});
