// 4b-2b GRILL-04 — WmsOperationsPage opening inventory cutover wiring.
//
// Proves only the page-level seam: HTTP lives here, WmsModuleFT2 receives
// state + callback, and the POST body carries nothing but the explicit
// acceptance boolean (never shop/user identity). Card behaviour is covered
// by OpeningInventoryCutoverCard.test.tsx.
//
// #1164: the canonical progress view is read through useWms on the shared
// ['wms','opening-inventory','progress'] query (so an Ops Console start
// refreshes this page too); the page re-reads it via refetchOpeningInventory.
//
// @lasyncro/wms is stubbed for the same structural reason documented in
// WmsOperationsPage.floorPlanningNav.test.tsx (the real WmsModuleFT2 pulls
// modules/shared `.js`-suffixed imports the frontend Jest project cannot
// resolve); the stub captures the props the page passes.
import fs from 'fs';
import path from 'path';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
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

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
  },
}));

let mockRole = 'owner';
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 3, role: mockRole } }),
}));

jest.mock('components/UpgradePrompt', () => ({
  UpgradePrompt: () => null,
}));

const mockRefetch = jest.fn();
const mockRefetchOpeningInventory = jest.fn();
jest.mock('pages/wms/useWms', () => ({
  useWms: () => ({
    data: { batches: [] },
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
    stowTasks: [],
    settings: null,
    openReceiveJobs: [],
    recountTasks: [],
    recountLocked: false,
    openingInventory: mockOpeningView,
    refetchOpeningInventory: mockRefetchOpeningInventory,
  }),
}));

jest.mock('pages/wms/useReadyToPack', () => ({
  useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGrid: () => ({ data: { locations: [] } }),
}));

const mockUseSpotlight = jest.fn();
const mockOpeningSpotlightDismiss = jest.fn();
jest.mock('hooks/useSpotlight', () => ({
  useSpotlight: (key: string) => {
    mockUseSpotlight(key);
    return {
      isDismissed: false,
      isLoading: false,
      dismiss: key === 'opening_inventory_count' ? mockOpeningSpotlightDismiss : jest.fn(),
    };
  },
}));

const mockModuleProps: { current: Record<string, any> | null } = { current: null };
jest.mock('@lasyncro/wms', () => ({
  WmsModuleFT2: (props: Record<string, any>) => {
    mockModuleProps.current = props;
    return null;
  },
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: jest.fn() }),
  useWebPush: jest.fn(),
  WmsConnectionBadge: () => null,
}));

const PROGRESS_URL = '/api/v1/wms/opening-inventory/progress';
const CUTOVER_URL = '/api/v1/wms/opening-inventory/cutover';

const mockOpeningView = {
  progress: { state: 'review_required', difference_count: 2 },
  cutover: null,
  shopify_synced_at: null,
};
const VIEW = mockOpeningView;

function progressGetCount() {
  return (axiosInstance.get as jest.Mock).mock.calls.filter(([url]) => url === PROGRESS_URL).length;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/wms']}>
      <WmsOperationsPage />
    </MemoryRouter>, { wrapper: alertsQueryWrapper() });
}

describe('WmsOperationsPage — opening inventory cutover wiring', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRole = 'owner';
    mockModuleProps.current = null;
    (axiosInstance.get as jest.Mock).mockImplementation((url: string) =>
      Promise.resolve({ data: url === PROGRESS_URL ? VIEW : {} })
    );
    (axiosInstance.post as jest.Mock).mockResolvedValue({ data: { status: 'complete' } });
  });

  test('canonical view (from the shared useWms query) + callback passed to WmsModuleFT2; no page-local GET', async () => {
    renderPage();

    await waitFor(() => expect(mockModuleProps.current?.openingInventory).toEqual(VIEW));
    // #1164: no second, page-local copy of the progress view.
    expect(progressGetCount()).toBe(0);
    expect(mockModuleProps.current?.canApproveOpeningInventoryCutover).toBe(true);
    expect(typeof mockModuleProps.current?.onApproveOpeningInventoryCutover).toBe('function');
  });

  test.each([true, false])(
    'POST body is exactly { accept_physical_truth: %s } — no shop/user identity — then refreshes',
    async (accept) => {
      renderPage();
      await waitFor(() => expect(mockModuleProps.current?.openingInventory).toEqual(VIEW));

      await act(async () => {
        await mockModuleProps.current?.onApproveOpeningInventoryCutover(accept);
      });

      expect(axiosInstance.post).toHaveBeenCalledTimes(1);
      expect(axiosInstance.post).toHaveBeenCalledWith(CUTOVER_URL, { accept_physical_truth: accept });
      expect(mockRefetchOpeningInventory).toHaveBeenCalledTimes(1);
      expect(mockRefetch).toHaveBeenCalled();
    }
  );

  test('count-finished callback refreshes opening inventory progress', async () => {
    renderPage();
    await waitFor(() => expect(mockModuleProps.current).not.toBeNull());
    expect(mockRefetchOpeningInventory).not.toHaveBeenCalled();

    await act(async () => {
      mockModuleProps.current?.onCountFinished('Bin A-01');
    });

    await waitFor(() => expect(mockRefetchOpeningInventory).toHaveBeenCalledTimes(1));
  });

  test('#1164: Opening Inventory count Spotlight uses the persisted useSpotlight convention', async () => {
    renderPage();
    await waitFor(() => expect(mockModuleProps.current).not.toBeNull());

    expect(mockUseSpotlight).toHaveBeenCalledWith('opening_inventory_count');
    const injected = mockModuleProps.current?.openingInventorySpotlight;
    expect(injected?.isDismissed).toBe(false);
    injected?.dismiss();
    expect(mockOpeningSpotlightDismiss).toHaveBeenCalledTimes(1);
  });

  test('#1164: the Spotlight key is registered in the server-side dismissal allow-list', () => {
    // An unregistered key 400s on dismiss and the mark rolls back into view
    // (see useSpotlight onError), so registration is part of persistence.
    const controller = fs.readFileSync(
      path.resolve(__dirname, '../../../../apps/backend/src/api/user-state/user-state.controller.ts'),
      'utf8'
    );
    const allowList = controller.match(/const VALID_SPOTLIGHT_KEYS = new Set\(\[([\s\S]*?)\]\);/)?.[1] ?? '';
    expect(allowList).toMatch(/'opening_inventory_count'/);
  });

  test('failed POST surfaces the server error message to the module', async () => {
    (axiosInstance.post as jest.Mock).mockRejectedValue({
      response: { status: 409, data: { code: 'OPENING_CUTOVER_LOCATION', error: 'Shopify location mapping missing' } },
    });
    renderPage();
    await waitFor(() => expect(mockModuleProps.current?.openingInventory).toEqual(VIEW));

    await act(async () => {
      await mockModuleProps.current?.onApproveOpeningInventoryCutover(false);
    });

    expect(mockModuleProps.current?.openingInventoryCutoverError).toBe('Shopify location mapping missing');
    expect(mockModuleProps.current?.openingInventoryCutoverSubmitting).toBe(false);
  });

  test('operator: canApproveOpeningInventoryCutover is false', async () => {
    mockRole = 'operator';
    renderPage();
    await waitFor(() => expect(mockModuleProps.current?.openingInventory).toEqual(VIEW));
    expect(mockModuleProps.current?.canApproveOpeningInventoryCutover).toBe(false);
  });
});


it('OC05 forwards the reviewed comparison token with explicit consent', async () => {
  renderPage();
  await waitFor(() => expect(mockModuleProps.current?.openingInventory).toEqual(VIEW));
  await act(async () => { await mockModuleProps.current?.onApproveOpeningInventoryCutover(true, 'reviewed-comparison'); });
  expect(axiosInstance.post).toHaveBeenCalledWith(CUTOVER_URL, { accept_physical_truth: true, comparison_token: 'reviewed-comparison' });
});


// L2.8: opening discovery moved from generic /api/v1/search to the opening
// task's catalogue. The invariant is unchanged: identity only, never a cost,
// expectation or other quantity reaches the session.
describe('OC01 blind product search wiring',()=>{
 const CATALOGUE_URL='/api/v1/wms/recount-tasks/task-open-1/opening-catalogue';
 beforeEach(()=>{jest.clearAllMocks();mockRole='owner';mockModuleProps.current=null;
  (axiosInstance.get as jest.Mock).mockImplementation((url:string)=>Promise.resolve({data:url===PROGRESS_URL?VIEW:url===CATALOGUE_URL?{
   items:[{lasyncro_variant_id:'canonical-id',product_title:'Blue mug',variant_title:null,sku:'MUG',barcode:'BARCODE',
     image_url:'https://cdn.example/mug.png',product_status:'archived',inventory_warning:'not_tracked',expected_quantity:999,unit_cost:42}],
   exceptions:[{lasyncro_variant_id:'gift-id',product_title:'Gift card',variant_title:'$10',sku:null,image_url:null,reason:'non_physical_has_stock',on_hand_quantity:3}],
   has_more:false}:{}}));
 });
 it('requests the opening catalogue and passes no costs or expected counts to the session',async()=>{
  renderPage();await waitFor(()=>expect(typeof mockModuleProps.current?.onSearchCountingProducts).toBe('function'));
  const results=await mockModuleProps.current?.onSearchCountingProducts('MUG','task-open-1');
  expect(axiosInstance.get).toHaveBeenCalledWith(CATALOGUE_URL,{params:{q:'MUG'}});
  expect(results).toEqual([{lasyncro_variant_id:'canonical-id',product_title:'Blue mug',variant_title:null,sku:'MUG',
   image_url:'https://cdn.example/mug.png',product_status:'archived',inventory_warning:'not_tracked'}]);
 });
 it('browses with no query and marks existing non-physical records as not countable, without quantities',async()=>{
  renderPage();await waitFor(()=>expect(typeof mockModuleProps.current?.onSearchCountingProducts).toBe('function'));
  const results=await mockModuleProps.current?.onSearchCountingProducts('','task-open-1');
  expect(axiosInstance.get).toHaveBeenCalledWith(CATALOGUE_URL,{params:{}});
  expect(results[1]).toEqual({lasyncro_variant_id:'gift-id',product_title:'Gift card',variant_title:'$10',sku:null,image_url:null,countable:false});
  expect(JSON.stringify(results)).not.toMatch(/quantity|unit_cost|999|on_hand/);
 });
});

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 MI-D07 — a committed count or opening
// cutover changes inventory truth, so every map's stock, location and
// readiness authority refreshes; a refused commit changes nothing.
describe('MI-D07 — committed inventory refreshes map authorities', () => {
  const MAP_KEYS = [['floor-planning', 'grid', 'occupancy'], ['floor-planning', 'variant-bins'], ['overview'], ['products', 'catalog'], ['onboarding', 'readiness']];
  function renderWithSpy() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
    const spy = jest.spyOn(client, 'invalidateQueries');
    render(<MemoryRouter initialEntries={['/wms']}><QueryClientProvider client={client}><WmsOperationsPage /></QueryClientProvider></MemoryRouter>);
    return spy;
  }
  const invalidated = (spy: jest.SpyInstance) => spy.mock.calls.map(([filters]) => (filters as { queryKey: unknown[] }).queryKey);
  beforeEach(() => {
    jest.clearAllMocks();
    mockRole = 'owner';
    (axiosInstance.get as jest.Mock).mockImplementation((url: string) => Promise.resolve({ data: url === PROGRESS_URL ? VIEW : {} }));
  });

  test('a committed count invalidates stock, location, Overview and readiness', async () => {
    (axiosInstance.post as jest.Mock).mockResolvedValue({ data: { status: 'committed' } });
    const spy = renderWithSpy();
    await waitFor(() => expect(mockModuleProps.current?.onCommitRecount).toBeDefined());
    await act(async () => { await mockModuleProps.current?.onCommitRecount('task-1'); });
    for (const key of MAP_KEYS) expect(invalidated(spy)).toContainEqual(key);
  });

  test('a refused commit invalidates no inventory authority', async () => {
    (axiosInstance.post as jest.Mock).mockRejectedValue(new Error('409'));
    const spy = renderWithSpy();
    await waitFor(() => expect(mockModuleProps.current?.onCommitRecount).toBeDefined());
    await act(async () => { await expect(mockModuleProps.current?.onCommitRecount('task-1')).rejects.toThrow('409'); });
    for (const key of MAP_KEYS) expect(invalidated(spy)).not.toContainEqual(key);
  });

  test('a completed opening cutover invalidates the same authorities', async () => {
    (axiosInstance.post as jest.Mock).mockResolvedValue({ data: { status: 'complete' } });
    const spy = renderWithSpy();
    await waitFor(() => expect(mockModuleProps.current?.onApproveOpeningInventoryCutover).toBeDefined());
    await act(async () => { await mockModuleProps.current?.onApproveOpeningInventoryCutover(true); });
    for (const key of MAP_KEYS) expect(invalidated(spy)).toContainEqual(key);
  });
});
