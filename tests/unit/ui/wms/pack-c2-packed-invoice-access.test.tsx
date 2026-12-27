/**
 * SF-PACK-B2-1-IMPL-C2-PACKED-INVOICE-ACCESS-005 — authoritative Packed orders / invoice reprint.
 *
 * Discovery: GET /api/v1/wms/outbound/handoff-queue (wms:read, tenant from auth; read-only).
 * Reprint:   GET /api/v1/wms/orders/:id/invoice (wms:read; reuses the one existing invoice job).
 * Browsing never prints; nothing opens Pack, scans, writes sessions or meters.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PackedOrdersAccess from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';
import { printViaQz } from 'utils/qzPrint';

jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: jest.fn().mockResolvedValue({ data: {} }),
  post: jest.fn().mockResolvedValue({ data: {} }),
  patch: jest.fn().mockResolvedValue({ data: {} }),
} }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn() }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 3, role: 'owner', shop_id: 41 } }) }));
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

let mockWms: Record<string, unknown> = {};
type Helper = typeof import('../../../../apps/frontend/src/pages/wms/packSessionApi')['printPackInvoiceOnce'];
/** A fresh module instance models a separate tab, page load or device: no shared in-memory state. */
const freshTab = (): Helper => {
  let helper!: Helper;
  jest.isolateModules(() => { helper = require('../../../../apps/frontend/src/pages/wms/packSessionApi').printPackInvoiceOnce; });
  return helper;
};
const PACKED = [
  { lasyncro_order_id: 'order-pk1', external_order_id: '#1001', external_order_name: '#1001', packed_at: '2026-11-24T10:00:00Z' },
  { lasyncro_order_id: 'order-pk2', external_order_id: null, packed_at: '2026-11-24T11:00:00Z' },
];
const openList = () => fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
const reprintBtn = (name: RegExp) => screen.getByRole('button', { name });

beforeEach(() => { localStorage.clear(); jest.clearAllMocks(); });

describe('Packed orders access (component, real invoice helper)', () => {
  function setup(fetch = jest.fn().mockResolvedValue(PACKED), helper = freshTab(), job = jest.fn().mockResolvedValue({ status: 'dispatched' })) {
    const reprint = jest.fn((id: string) => helper('41', id, () => job(id), { explicit: true }));
    const utils = render(<PackedOrdersAccess onFetchPackedOrders={fetch} onReprintInvoice={reprint} />);
    return { fetch, reprint, job, ...utils };
  }

  it('1. discovers a packed order after leaving Pack, without fetching or printing before the operator asks', async () => {
    const { fetch, job } = setup();
    expect(fetch).not.toHaveBeenCalled();
    openList();
    expect(await screen.findByText('Order #1001')).toBeInTheDocument();
    expect(screen.getByText('Order ORDER-PK')).toBeInTheDocument(); // falls back to the authoritative id
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(job).not.toHaveBeenCalled();
  });

  it('2. after a reload (fresh mount, cleared browser storage) the same order is rediscovered from the server', async () => {
    const first = setup(); openList(); await screen.findByText('Order #1001'); first.unmount();
    localStorage.clear();
    const second = setup(); openList();
    expect(await screen.findByText('Order #1001')).toBeInTheDocument();
    expect(second.fetch).toHaveBeenCalledTimes(1);
  });

  it('3. another authenticated device (no local markers) can explicitly reprint the existing invoice', async () => {
    const deviceA = freshTab(); const jobA = jest.fn().mockResolvedValue({ status: 'dispatched' });
    await deviceA('41', 'order-pk1', jobA); // automatic print on device A during Pack
    localStorage.clear(); // device B shares no browser storage
    const { job } = setup(undefined, freshTab()); openList();
    await screen.findByText('Order #1001');
    fireEvent.click(reprintBtn(/Reprint invoice for Order #1001/));
    await waitFor(() => expect(job).toHaveBeenCalledWith('order-pk1'));
    expect(job).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/sent to the printer\. Paper printing is not confirmed/)).toBeInTheDocument();
  });

  it('5. reprint after a previous successful dispatch in this browser is not suppressed by the marker', async () => {
    const helper = freshTab(); const prior = jest.fn().mockResolvedValue({ status: 'dispatched' });
    await helper('41', 'order-pk1', prior); // marker = printed
    const { job } = setup(undefined, helper); openList(); await screen.findByText('Order #1001');
    fireEvent.click(reprintBtn(/Reprint invoice for Order #1001/));
    await waitFor(() => expect(job).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Paper printing is not confirmed/)).toBeInTheDocument();
  });

  it('6. a PDF failure, then a printer rejection, each offer Retry; the retry re-requests the same order', async () => {
    const job = jest.fn()
      .mockRejectedValueOnce(new Error('PDF 500'))
      .mockRejectedValueOnce(new Error('printer rejected'))
      .mockResolvedValueOnce({ status: 'opened' });
    setup(undefined, freshTab(), job); openList(); await screen.findByText('Order #1001');
    fireEvent.click(reprintBtn(/Reprint invoice for Order #1001/));
    expect(await screen.findByText(/may not have reached the printer/)).toBeInTheDocument();
    fireEvent.click(reprintBtn(/Retry invoice for Order #1001/));
    await waitFor(() => expect(job).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: /Retry invoice for Order #1001/ })).toBeInTheDocument();
    fireEvent.click(reprintBtn(/Retry invoice for Order #1001/));
    expect(await screen.findByText(/Invoice opened\. Delivery to a printer is not confirmed/)).toBeInTheDocument();
    expect(job.mock.calls.map((c) => c[0])).toEqual(['order-pk1', 'order-pk1', 'order-pk1']);
  });

  it('7. browsing, reopening and re-rendering the list never prints', async () => {
    const { job, reprint, rerender, fetch } = setup(); openList(); await screen.findByText('Order #1001');
    rerender(<PackedOrdersAccess onFetchPackedOrders={fetch} onReprintInvoice={reprint} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); // MUI exit transition
    openList(); await screen.findByText('Order #1001');
    expect(reprint).not.toHaveBeenCalled(); expect(job).not.toHaveBeenCalled();
  });

  it('9. a failed discovery read shows its error and no rows; Retry re-reads', async () => {
    const fetch = jest.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { response: { data: { error: 'Failed to fetch carrier handoff queue' } } }))
      .mockResolvedValueOnce(PACKED);
    setup(fetch); openList();
    expect(await screen.findByText(/could not be loaded: Failed to fetch carrier handoff queue/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Packed orders' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Order #1001')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a double click on Reprint sends one request; duplicate server rows render once', async () => {
    let release!: () => void;
    const job = jest.fn(() => new Promise((r) => { release = () => r({ status: 'dispatched' }); }));
    setup(jest.fn().mockResolvedValue([...PACKED, PACKED[0]]), freshTab(), job); openList();
    await screen.findByText('Order #1001');
    expect(screen.getAllByText('Order #1001')).toHaveLength(1);
    const btn = reprintBtn(/Reprint invoice for Order #1001/);
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(job).toHaveBeenCalledTimes(1));
    await act(async () => { release(); });
    expect(job).toHaveBeenCalledTimes(1);
  });
});

describe('Packed orders access wired into the warehouse page', () => {
  const get = axiosInstance.get as jest.Mock; const post = axiosInstance.post as jest.Mock; const patch = axiosInstance.patch as jest.Mock;
  function renderPage() {
    mockWms = {
      data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(),
      stowTasks: [], settings: null, openReceiveJobs: [],
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}><ConfigProvider><MemoryRouter initialEntries={['/warehouse']}>
        <WmsOperationsPage />
      </MemoryRouter></ConfigProvider></QueryClientProvider>,
    );
  }
  beforeEach(() => {
    get.mockImplementation((url: string) => {
      if (url === '/api/v1/wms/outbound/handoff-queue') return Promise.resolve({ data: { orders: PACKED, total: 2 } });
      if (url.startsWith('/api/v1/wms/orders/')) return Promise.resolve({ data: new Blob(['%PDF']) });
      return Promise.resolve({ data: {} });
    });
    (printViaQz as jest.Mock).mockResolvedValue({ status: 'dispatched' });
  });

  it('4/8. the Operations header entry reads only the tenant-scoped handoff queue and reprints via the existing invoice GET; no writes', async () => {
    renderPage();
    const pack = await screen.findByRole('region', { name: 'Operations' });
    const before = { posts: post.mock.calls.length, patches: patch.mock.calls.length };
    get.mockClear();
    fireEvent.click(within(pack).getByRole('button', { name: 'Packed orders · Reprint invoice' }));
    await screen.findByText('Order #1001');
    // Tenant comes from the authenticated session; the client never names a shop or another tenant.
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/v1/wms/outbound/handoff-queue']);
    expect(get.mock.calls[0][1]).toBeUndefined();
    expect(printViaQz).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Reprint invoice for Order #1001/ }));
    expect(await screen.findByText(/Paper printing is not confirmed/)).toBeInTheDocument();
    expect(get.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/wms/outbound/handoff-queue', '/api/v1/wms/orders/order-pk1/invoice',
    ]);
    expect(printViaQz).toHaveBeenCalledTimes(1);
    // No new invoice job, Pack session, scan, label or metering write: zero POST/PATCH.
    expect(post.mock.calls.length).toBe(before.posts);
    expect(patch.mock.calls.length).toBe(before.patches);
    expect(post.mock.calls.flat().join(' ')).not.toMatch(/pack|invoice|label|meter/i);
  });

  it('4. a permission refusal (403) shows the server error, exposes no rows and offers no reprint', async () => {
    get.mockImplementation((url: string) => url === '/api/v1/wms/outbound/handoff-queue'
      ? Promise.reject(Object.assign(new Error('403'), { response: { status: 403, data: { error: 'Forbidden' } } }))
      : Promise.resolve({ data: {} }));
    renderPage();
    const pack = await screen.findByRole('region', { name: 'Operations' });
    fireEvent.click(within(pack).getByRole('button', { name: 'Packed orders · Reprint invoice' }));
    expect(await screen.findByText(/could not be loaded: Forbidden/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reprint invoice for/ })).toBeNull();
    expect(printViaQz).not.toHaveBeenCalled();
  });


  it('F-03C: blocked popup reports failure and explicit retry opens the PDF', async () => {
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

    jest.useFakeTimers();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: jest.fn(() => 'blob:invoice-test'),
    });

    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: jest.fn(),
    });

    const focus = jest.fn();
    const popup = jest.spyOn(window, 'open')
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({ focus } as unknown as Window);

    (printViaQz as jest.Mock).mockResolvedValue({
      status: 'fallback',
      reason: 'no_default_printer',
    });

    try {
      renderPage();

      const pack = await screen.findByRole('region', { name: 'Operations' });

      fireEvent.click(within(pack).getByRole('button', {
        name: 'Packed orders · Reprint invoice',
      }));

      await screen.findByText('Order #1001');

      const beforePosts = post.mock.calls.length;
      const beforePatches = patch.mock.calls.length;
      get.mockClear();

      fireEvent.click(screen.getByRole('button', {
        name: /Reprint invoice for Order #1001/,
      }));

      expect(await screen.findByText(
        /may not have reached the printer/
      )).toBeInTheDocument();

      expect(screen.queryByText(
        /Invoice opened\. Delivery to a printer is not confirmed/
      )).toBeNull();

      expect(popup).toHaveBeenCalledTimes(1);

      expect(get.mock.calls.filter(
        c => c[0] === '/api/v1/wms/orders/order-pk1/invoice'
      )).toHaveLength(1);

      // Explicit retry only.
      const retry = await screen.findByLabelText(
        /Retry invoice for Order #1001/
      );

      fireEvent.click(retry);

      expect(await screen.findByText(
        /Invoice opened\. Delivery to a printer is not confirmed/
      )).toBeInTheDocument();

      expect(popup).toHaveBeenCalledTimes(2);
      expect(focus).toHaveBeenCalledTimes(1);

      expect(get.mock.calls.filter(
        c => c[0] === '/api/v1/wms/orders/order-pk1/invoice'
      )).toHaveLength(2);

      expect(post.mock.calls.length).toBe(beforePosts);
      expect(patch.mock.calls.length).toBe(beforePatches);
    } finally {
      popup.mockRestore();
      jest.clearAllTimers();
      jest.useRealTimers();

      if (createDescriptor) {
        Object.defineProperty(URL, 'createObjectURL', createDescriptor);
      } else {
        Reflect.deleteProperty(URL, 'createObjectURL');
      }

      if (revokeDescriptor) {
        Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
      } else {
        Reflect.deleteProperty(URL, 'revokeObjectURL');
      }
    }
  });

});
