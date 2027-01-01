/** GH-1183 RED: real checklist, QueryClient and ConfigContext; only HTTP and
 * unrelated operational feeds are stubbed. No preconstructed checklist model. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const mockNavigate = jest.fn();
const mockLocation = { pathname: '/overview', search: '', hash: '', state: null, key: 'overview' };
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate, useLocation: () => mockLocation, useSearchParams: () => [new URLSearchParams('tab=setup&view=canvas'), jest.fn()] }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() } }));
jest.mock('@lasyncro/shared/ui', () => ({
  EntityDetailModal: ({ entityId, title, children, footerActions }: any) => entityId ? <section role="dialog" aria-label={title}>{children}{footerActions}</section> : null,
  ModuleErrorBoundary: ({ children }: any) => children,
  ModuleLoadingSkeleton: () => null,
  WarehouseGrid: () => null,
  DecisionConfirmationModal: () => null,
  SpotlightCoachMark: jest.requireActual('../../../../modules/shared/src/ui/SpotlightCoachMark').SpotlightCoachMark,
  structureKind: jest.requireActual('../../../../modules/shared/src/ui/warehouseStructures').structureKind,
  // Pure geometry helpers consumed by the real Floor Planning canvas.
  ...jest.requireActual('../../../../modules/shared/src/ui/warehouseGeometry'),
}));
jest.mock('components/OpsConsole/useGlobalSearch', () => ({ useGlobalSearch: () => ({ results: [], isFetching: false, isError: false }) }));
jest.mock('pages/operations/useHistory', () => ({ useHistory: () => ({ data: { items: [] }, isLoading: false, isError: false }) }));
jest.mock('pages/operations/useWaiting', () => ({ useWaiting: () => ({ data: { items: [] }, isLoading: false, isError: false }) }));
jest.mock('pages/orders/OrderDetailModalBody', () => ({ OrderDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({ BatchDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/VariantDetailModalHost', () => ({ VariantDetailModalHost: () => null }));
jest.mock('pages/wms/usePickBatches', () => ({ usePickBatches: () => ({ data: { batches: [] }, isLoading: false, isError: false }) }));
jest.mock('pages/wms/useOrderPool', () => ({ useBulkSetPriority: () => ({ mutateAsync: jest.fn() }) }));
// Resolve the worktree source rather than a sibling package's generated dist.
jest.mock('@lasyncro/floor-planning', () => ({ FloorPlanningModuleFT2: jest.requireActual('../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2').default }), { virtual: true });
jest.mock('components/CommercialGate', () => ({ CommercialGate: ({ children }: any) => children }));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));
jest.mock('contexts/ToastContext', () => ({ useToast: () => ({ show: jest.fn() }), useOptionalToast: () => ({ show: jest.fn() }) }));
import FloorPlanningPage from 'pages/ft2-pages/FloorPlanningPage';
import { axiosInstance } from 'api/axiosConfig';
import { AuthContext } from 'contexts/AuthContext';
import { ConfigProvider } from 'contexts/ConfigContext';
import useConfig from 'hooks/useConfig';
import { OpsConsoleButton, OPS_CONSOLE_AUTO_OPEN_DELAY_MS } from 'components/OpsConsole/OpsConsole';

// SF-CI-EFFICIENCY-002 F: full-shape entitlements (useCommercialAccess reads snapshot/hasResolved).
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));

const READY = ['onboarding', 'readiness'];
const FLAGS = ['user-state', 'onboarding-flags'];
const READINESS_URL = '/api/v1/onboarding/readiness';
const FLAGS_URL = '/api/v1/user-state/onboarding-flags';
const PROGRESS_URL = '/api/v1/wms/opening-inventory/progress';
const SEEN = 'ops-console:map-count-handoff-seen';
const INTRO = 'ops-console:intro-seen';
// Desired endpoint follows the existing intro-seen convention; no new system.
const SEEN_URL = '/api/v1/user-state/ops-console/map-count-handoff-seen';
const TITLE = 'Ready to count opening stock';
const clients: QueryClient[] = [];
let opens: boolean[];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function snapshot(
  ready: boolean | null,
  firstEntry = true,
  externalLocationMapped = true,
) {
  return { modules: [{ moduleId: 'wms', tasks: [
    ...(ready === null ? [] : [{ id: 'map-zones', complete: ready }]),
    { id: 'reconcile-inventory', complete: !firstEntry },
  ], signals: [
    ...(ready === null ? [] : [{ name: 'wms.zonesConfigured', value: ready }]),
    // GH-1179: this GH-1183 suite starts after Shopify Location mapping.
    // It isolates the later physical map → opening-count handoff.
    { name: 'wms.externalLocationMapped', value: externalLocationMapped },
    { name: 'wms.openingInventoryReconciliationRequired', value: firstEntry },
    { name: 'wms.openingInventoryReconciled', value: !firstEntry },
  ] }] };
}
const progress = { progress: { state: 'not_started', total_bins: 0, complete_bins: 0, bins: [] }, cutover: null, shopify_synced_at: null };
function ObserveOpen() {
  const { state } = useConfig();
  React.useEffect(() => { opens.push(state.isOpsConsoleOpen); }, [state.isOpsConsoleOpen]);
  return <output data-testid="open-state">{String(state.isOpsConsoleOpen)}</output>;
}
async function tick(ms = 50) { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); }
const isOpen = () => screen.getByTestId('open-state').textContent === 'true';
function noHandoff() { expect(screen.queryByText(TITLE)).not.toBeInTheDocument(); }
function noExecution() {
  expect((axiosInstance.post as jest.Mock).mock.calls.filter(([url]) => url === '/api/v1/wms/opening-inventory/start')).toHaveLength(0);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mockNavigate).not.toHaveBeenCalled();
}
// D4 — map readiness never raises a Count coach; the merchant moves on with the
// existing Start opening count action.
async function expectCountOfferedWithoutCoach() {
  await tick(800);
  if (!isOpen()) {
    fireEvent.click(screen.getByRole('button', { name: /Ops Console/ }));
    await tick();
  }
  expect(isOpen()).toBe(true);
  noHandoff();
  expect(within(screen.getByTestId('ops-row-setup:first-entry-count')).getByRole('button', { name: 'Start opening count' })).toBeEnabled();
  noExecution();
}
async function mount(opts: { initial?: boolean | null; firstEntry?: boolean; externalLocationMapped?: boolean; flags?: Record<string, boolean>; pendingReadiness?: boolean; pendingFlags?: boolean; pendingProgress?: boolean; persistFails?: boolean; floor?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  clients.push(client);
  const readinessGate = deferred<{ data: ReturnType<typeof snapshot> }>();
  const flagsGate = deferred<{ data: Record<string, boolean> }>();
  const progressGate = deferred<{ data: typeof progress }>();
  let locationMapped = opts.externalLocationMapped ?? true;
  let server = snapshot(opts.initial === undefined ? false : opts.initial, opts.firstEntry ?? true, locationMapped);
  const flags = opts.flags ?? { [INTRO]: true };
  let readyPending = opts.pendingReadiness ?? false;
  (axiosInstance.get as jest.Mock).mockImplementation((url: string) => {
    if (url === READINESS_URL) return readyPending ? readinessGate.promise : Promise.resolve({ data: server });
    if (url === FLAGS_URL) return opts.pendingFlags ? flagsGate.promise : Promise.resolve({ data: { ...flags } });
    if (url === PROGRESS_URL) return opts.pendingProgress ? progressGate.promise : Promise.resolve({ data: progress });
    if (url === '/api/v1/user-state/activation-events') return Promise.resolve({ data: { wave_released: false } });
    if (url === '/api/v1/floor-planning/layout') return Promise.resolve({ data: { zones: [{
      location_code: 'ROOT', type: 'warehouse', active: true, zone_type: null,
      parent_location_code: null, barcode: null, children_count: 0,
      position_x: 0, position_y: 0, width: 20, depth: 15, orientation: 0,
      rack_levels: null, last_printed_at: null, warehouse_name: 'Test warehouse',
    }], product_barcodes: [] } });
    if (url === '/api/v1/floor-planning/grid') return Promise.resolve({ data: { locations: [] } });
    if (url === '/api/v1/floor-planning/grid/occupancy') return Promise.resolve({ data: { occupancy: {} } });
    throw new Error(`Unexpected GH1183 GET: ${url}`);
  });
  (axiosInstance.post as jest.Mock).mockImplementation((url: string) => {
    if (url === SEEN_URL) {
      if (opts.persistFails) return Promise.reject(new Error('GH1183 persistence unavailable'));
      flags[SEEN] = true;
    }
    return Promise.resolve({ data: { seen: true } });
  });
  const auth = { user: { id: 7, shop_id: 1, role: 'owner' } } as unknown as React.ContextType<typeof AuthContext>;
  const view = render(<AuthContext.Provider value={auth}><QueryClientProvider client={client}><ConfigProvider><ObserveOpen /><OpsConsoleButton alerts={[]} />{opts.floor && <FloorPlanningPage />}</ConfigProvider></QueryClientProvider></AuthContext.Provider>);
  await tick();
  if (!opts.pendingReadiness) await waitFor(() => expect(client.getQueryState(READY)?.status).toBe('success'));
  return {
    ...view, client, flags,
    async transition(ready: boolean | null) {
      server = snapshot(ready, opts.firstEntry ?? true, locationMapped);
      await act(async () => { await client.refetchQueries({ queryKey: READY }); });
      await tick();
    },
    async transitionLocationMapped(mapped: boolean) {
      locationMapped = mapped;
      server = snapshot(
        opts.initial === undefined ? false : opts.initial,
        opts.firstEntry ?? true,
        locationMapped,
      );
      await act(async () => {
        await client.refetchQueries({ queryKey: READY });
      });
      await tick();
    },
    async resolveInitial(ready: boolean) {
      readyPending = false; server = snapshot(ready, opts.firstEntry ?? true, locationMapped);
      await act(async () => { readinessGate.resolve({ data: server }); }); await tick();
    },
    async resolveFlags() { await act(async () => { flagsGate.resolve({ data: { ...flags } }); }); await tick(); },
    async resolveProgress() { await act(async () => { progressGate.resolve({ data: progress }); }); await tick(); },
    async refetchThroughLoading(ready: boolean) {
      const gate = deferred<{ data: ReturnType<typeof snapshot> }>();
      (axiosInstance.get as jest.Mock).mockImplementationOnce(() => gate.promise);
      let request!: Promise<void>;
      act(() => { request = client.refetchQueries({ queryKey: READY }); });
      await tick();
      expect(client.getQueryState(READY)?.fetchStatus).toBe('fetching');
      await act(async () => { gate.resolve({ data: snapshot(ready, opts.firstEntry ?? true, locationMapped) }); await request; }); await tick();
    },
  };
}
beforeEach(() => { jest.resetAllMocks(); jest.useFakeTimers(); opens = []; Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' }); });
afterEach(() => { cleanup(); clients.splice(0).forEach(c => c.clear()); jest.useRealTimers(); });


// GH-1179 ratified location-first navigation, retaining the real readiness hook.
describe('GH-1179 guided Shopify Location journey', () => {
  const LOCATION_TITLE = 'Choose your Shopify location';
  it('GH-1341 UX-02: the intro is instructional only; the location action stays on its SETUP row', async () => {
    await mount({ initial: false, externalLocationMapped: false, flags: {} });
    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);
    const coach = screen.getByTestId('ops-first-contact-spotlight');
    expect(coach).toHaveTextContent('Your daily tasks');
    expect(coach).toHaveTextContent('See what needs your attention and take action — all in one place.');
    expect(within(coach).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Dismiss']);
    expect(within(screen.getByTestId('ops-row-setup:first-entry-shopify-location')).getByRole('button', { name: /Choose location/ })).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);
  });
  it('X dismisses only the intro and never raises a second location coach', async () => {
    await mount({ initial: false, externalLocationMapped: false, flags: {} });
    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);
    fireEvent.click(within(screen.getByTestId('ops-first-contact-spotlight')).getByRole('button', { name: 'Dismiss' }));
    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);
    expect(isOpen()).toBe(true);
    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);
    expect(within(screen.getByTestId('ops-row-setup:first-entry-map')).queryByRole('button', { name: /Map warehouse/ })).toBeNull();
    noExecution();
  });
  it('seen intro never auto-opens an Ops-local location coach', async () => {
    await mount({ initial: false, externalLocationMapped: false });
    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);
    expect(isOpen()).toBe(false);
    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);
    expect((axiosInstance.post as jest.Mock).mock.calls.some(([url]) => url.includes('shopify-location-seen'))).toBe(false);
  });

  it('already mapped state skips prerequisite guidance and shows the verified row when the merchant opens Ops Console', async () => {
    await mount({
      initial: false,
      externalLocationMapped: true,
      flags: { [INTRO]: true },
    });

    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);

    // Already mapped + intro already seen must not auto-open or fabricate
    // Shopify Location coaching.
    expect(isOpen()).toBe(false);
    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);

    // The rail is mountOnEnter/unmountOnExit, so inspect its setup rows only
    // after the merchant explicitly opens Ops Console.
    fireEvent.click(
      screen.getByRole('button', { name: /Ops Console —/ })
    );

    await waitFor(() => expect(isOpen()).toBe(true));

    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);

    expect(
      screen.getByTestId('ops-row-setup:first-entry-shopify-location')
    ).toHaveAttribute('data-status', 'verified');

    expect(
      within(
        screen.getByTestId('ops-row-setup:first-entry-map')
      ).getByRole('button', { name: /Map warehouse/ })
    ).toBeVisible();

    noExecution();
  });

  it('mapping completion retires location guidance and exposes Map warehouse as the next CTA', async () => {
    const h = await mount({
      initial: false,
      externalLocationMapped: false,
      flags: { [INTRO]: true },
    });

    await tick(OPS_CONSOLE_AUTO_OPEN_DELAY_MS);
    fireEvent.click(screen.getByRole('button', { name: /Ops Console —/ }));
    expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0);

    await h.transitionLocationMapped(true);

    await waitFor(() =>
      expect(screen.queryAllByText(LOCATION_TITLE)).toHaveLength(0)
    );

    expect(
      screen.getByTestId('ops-row-setup:first-entry-shopify-location')
    ).toHaveAttribute('data-status', 'verified');

    expect(
      within(
        screen.getByTestId('ops-row-setup:first-entry-map')
      ).getByRole('button', { name: /Map warehouse/ })
    ).toBeVisible();

    expect(
      within(
        screen.getByTestId('ops-row-setup:first-entry-count')
      ).queryByRole('button', { name: 'Start opening count' })
    ).not.toBeInTheDocument();

    noExecution();
  });

});

describe('D4 map readiness does not advance onboarding by itself', () => {
  it('the first mapped location neither opens the console nor raises a Count coach, and Count stays available', async () => {
    const h = await mount();
    await h.transition(true); await tick(800);
    expect(isOpen()).toBe(false);
    await expectCountOfferedWithoutCoach();
    expect((axiosInstance.post as jest.Mock).mock.calls.filter(([url]) => url === SEEN_URL)).toHaveLength(0);
  });
  it('Shopify Location becoming mapped last raises no Count coach either', async () => {
    const h = await mount({ initial: true, externalLocationMapped: false });
    await h.transitionLocationMapped(true);
    await expectCountOfferedWithoutCoach();
  });
  it('an already open console keeps its view when the first location appears', async () => {
    const h = await mount();
    fireEvent.click(screen.getByRole('button', { name: /Ops Console/ })); await tick();
    fireEvent.click(screen.getByRole('tab', { name: 'HISTORY' }));
    await h.transition(true); await tick(800);
    expect(screen.getByRole('tab', { name: 'HISTORY' })).toHaveAttribute('aria-selected', 'true');
    noHandoff(); noExecution();
  });
  it('later map edits after a completed opening count do not restart onboarding', async () => {
    const h = await mount({ firstEntry: false, initial: true });
    await h.transition(false); await h.transition(true); await tick(800);
    expect(isOpen()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Ops Console/ })); await tick();
    expect(screen.queryByTestId('ops-first-entry-setup-toggle')).not.toBeInTheDocument();
    noHandoff(); noExecution();
  });
});


// The real page owns network/query wiring; the real Canvas owns local coaching.
// A deliberately lagging layout read proves it cannot substitute for readiness.
describe('GH-1183 Floor coaching uses canonical readiness', () => {
  beforeEach(() => {
    jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}),
    } as DOMRect);
  });
  afterEach(() => jest.restoreAllMocks());
  it('canonical true ends stock coaching even while the floor layout still contains only a bounded root', async () => {
    await mount({ initial: true, floor: true }); await tick();
    expect(screen.getByRole('button', { name: 'Add Stock location' })).toBeInTheDocument();
    expect(screen.queryByText('Where do you keep your products?')).not.toBeInTheDocument();
    noHandoff(); noExecution();
  });
  it('successful canvas creation cannot end stock coaching while canonical readiness remains false', async () => {
    await mount({ floor: true }); await tick();
    expect(screen.getByText('Where do you keep your products?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Stock location' }));
    fireEvent.keyDown(screen.getByLabelText('Location code'), { key: 'Enter' }); await tick();
    expect(axiosInstance.post).toHaveBeenCalledWith('/api/v1/floor-planning/zones', expect.objectContaining({ type: 'bin', zone_type: 'pick' }));
    expect(screen.getByText('Where do you keep your products?')).toBeInTheDocument();
    expect(isOpen()).toBe(false); noHandoff(); noExecution();
  });
});
