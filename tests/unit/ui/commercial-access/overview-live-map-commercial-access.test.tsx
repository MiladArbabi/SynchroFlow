// tests/unit/ui/commercial-access/overview-live-map-commercial-access.test.tsx
//
// COMMERCIAL-ACCESS-ARCH-01 — Slice P0-A3-2 — TEST STRATEGY / RED
// =================================================================
// B (behavioral, jsdom) counterpart to
// tests/contract/overview-live-map-commercial-access.contract.test.ts.
//
// Proves AUTHORITY, not a claim about the current canonical policy: every
// scenario below constructs a deliberate disagreement between the legacy
// tier and a mocked canonical overview.live_map AccessDecision, then asserts
// the canonical decision must win. This is never a claim that any given tier
// should actually be granted/denied overview.live_map — it is a parity/
// authority proof only, mirroring
// tests/unit/ui/commercial-access/export-commercial-access.test.tsx.
//
// Mock harness adapted from
// tests/unit/ui/overview/OverviewFT2Page.refresh-boundary.test.tsx rather
// than rebuilt from scratch. Decision source mocked at its public boundary
// (runtime/commercialContext's useCommercialAccess) rather than
// hand-reimplementing commercial policy.

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

const mockNavigate = jest.fn();
const mockUseMorningBriefSnapshot = jest.fn();
const mockRefreshMorningBrief = jest.fn();
const mockFloorPlanningRefetch = jest.fn();
const mockUseFloorPlanning = jest.fn();
const mockUseWmsLiveActivity = jest.fn();
const mockUseOccupancy = jest.fn();
const mockUseIdleAlerts = jest.fn();
const mockUseProblemCenter = jest.fn();
const mockUseOrderPool = jest.fn();
const mockUseConstrainedOrders = jest.fn();
const mockEmit = jest.fn();
const mockCanvas = jest.fn();
let mockRole = 'owner';

// Exposes the props the production page cannot be observed through
// otherwise: pulse/morningBrief continuity and the supplied mapContent.
const mockOverviewModuleFT2 = jest.fn((props: Record<string, unknown>) => (
  <div>
    <div data-testid="pulse-prop">{props.pulse ? 'present' : 'missing'}</div>
    <div data-testid="morning-brief-prop">{props.morningBrief ? 'present' : 'missing'}</div>
    <div data-testid="map-content">{(props.mapContent as React.ReactNode) ?? null}</div>
  </div>
));

// UX-C15 harness: the map product-inspection seam is inert here.
// Layer switches and the plan offer live inside the Filter menu. They are also rendered here, to be driven directly.
jest.mock('@lasyncro/floor-planning/map-filter', () => {
  const actual = jest.requireActual('@lasyncro/floor-planning/map-filter');
  return { ...actual, MapFilterMenu: (props: { mapLayers?: { label: string; shown: boolean; onToggle: () => void }[]; offer?: { label: string; plan: string; onOpen?: () => void } }) => <>
    <actual.MapFilterMenu {...props} />
    {props.offer && <button type="button" data-testid="offer" disabled={!props.offer.onOpen} onClick={props.offer.onOpen}>{props.offer.label} {props.offer.plan}</button>}
    {props.mapLayers?.map(layer => <button key={layer.label} type="button" aria-pressed={layer.shown} onClick={layer.onToggle}>{layer.label}</button>)}
  </> };
});
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => ({}) }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({
  useMapProductInspection: () => ({ inspectVariant: jest.fn(), thumbnails: {}, modal: null }),
}));
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  // OPS-RESOLVE-01 Slice C: OverviewFT2Page now reads the address-session
  // intent from the URL. Mock completeness only — no assertion in this file
  // depends on search params, and the live_map contracts below are unchanged.
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
}));

jest.mock('@lasyncro/overview', () => ({
  OverviewModuleFT2: (props: Record<string, unknown>) => mockOverviewModuleFT2(props),
}), { virtual: true });

jest.mock('@lasyncro/shared/ui', () => ({
  ProductSearchField: require('../../../../modules/shared/src/ui/ProductSearchField').ProductSearchField,
  FilterChipGroup: require('../../../../modules/shared/src/ui/FilterChipGroup').FilterChipGroup,
  // The stand-in offers the layer controls of the legend it is given; the real canvas draws them itself.
  IsometricCanvas: ({ zones, legend = [], legendOffer, ...rest }: { zones: Array<{ location_code: string }>; legend?: Array<{ label: string; shown?: boolean; onToggle?: () => void }>; legendOffer?: { label: string; plan: string; onOpen?: () => void } }) => { mockCanvas({ zones, legend, legendOffer, ...rest }); return (
    <div data-testid={zones[0]?.location_code === 'PREVIEW' ? 'synthetic-map' : 'live-map'}>
      {legend.filter(item => item.onToggle).map(item => (
        <button key={item.label} type="button" aria-pressed={item.shown} onClick={item.onToggle}>{item.label}</button>
      ))}
    </div>
  ); },
}));

jest.mock('analytics/useUiEvents', () => ({
  useUiEvents: () => ({ emit: (...args: unknown[]) => mockEmit(...args) }),
}), { virtual: true });

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { role: mockRole, first_name: 'Milad' },
    isLoading: false,
  }),
}));

// Legacy tier source — set per test, deliberately disagreeing with the
// mocked canonical decision below.
let mockTier: 'starter' | 'core' | 'growth' | 'scale' = 'growth';
jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    displayCurrency: 'USD',
    tier: mockTier,
    hasResolved: true,
  }),
}));

// Controlled canonical decision — set per test. Mocked at the shared
// adapter's public boundary (useCommercialAccess), never re-deriving tier/
// module/feature policy locally.
let mockResolved = true;
let mockDecide: (capabilityId: string) => { allowed: boolean; reason: string; requiredTier?: string };
jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
    context: { tier: mockTier, modules: new Set<string>(), flags: new Set<string>() },
    isResolved: mockResolved,
    decide: (capabilityId: string) => mockDecide(capabilityId),
  }),
}));

jest.mock('pages/overview/useOverviewFt2Adapter', () => ({
  mapOverviewFt2Props: () => ({
    trust: {
      dataFreshness: 'fresh',
      syncCoverage: 'complete',
      lastSyncAt: '2026-09-05T00:00:00.000Z',
    },
    pulse: {
      revenueToday: 1000,
      revenueDeltaVsYesterday: 0,
      collectedRevenue: 900,
      atRiskRevenue: 0,
      blockedRevenue: 0,
      topBlockingType: null,
    },
  }),
}));

jest.mock('pages/overview/useOverviewModulesFt2Snapshot', () => ({
  useOverviewModulesFt2Snapshot: () => ({
    isPending: false,
    isError: false,
    data: {},
  }),
}));

jest.mock('pages/trust/useTrustFt2Snapshot', () => ({
  useTrustFt2Snapshot: () => ({ data: null }),
}));

jest.mock('pages/overview/useMorningBriefSnapshot', () => ({
  useMorningBriefSnapshot: (...args: unknown[]) => mockUseMorningBriefSnapshot(...args),
}));

// hasPlacedFloor === true (positioned zone) in every scenario below, so the
// map-slot branch under test is purely the canonical-decision gate, never the
// "no floor configured" empty state.
//
// P0-A3-2 CORRECTION: the enabled argument is captured at this boundary so the
// test can prove floor-geometry ACQUISITION is gated by the same canonical
// decision — not merely that the rendered map slot is hidden.
jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: (enabled?: boolean) => mockUseFloorPlanning(enabled),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: (enabled: boolean) => { mockUseOccupancy(enabled); return ({
    data: { occupancy: {} },
    isLoading: false,
    isError: false,
  }); },
}));

// MAP-01 B3: the enabled option is captured, so gated tenants provably never ask for blocked orders.
jest.mock('pages/orders/useConstrainedOrders', () => ({
  ...jest.requireActual('pages/orders/useConstrainedOrders'),
  useConstrainedOrders: (options?: { enabled?: boolean }) => {
    mockUseConstrainedOrders(options?.enabled);
    return { data: { data: [], pagination: { page: 1, limit: 100 } }, isLoading: false, isError: false };
  },
}));

jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: (enabled?: boolean) => {
    mockUseOrderPool(enabled);
    return {
      data: {
        eligible_order_count: 0,
        summary: { blocked_count: 0, ready_for_release_count: 6 },
      },
      isPending: false,
      isError: false,
    };
  },
}));

jest.mock('pages/wms/useWmsLiveActivity', () => ({
  useWmsLiveActivity: (enabled: boolean) => mockUseWmsLiveActivity(enabled),
}));

jest.mock('../../../../apps/frontend/src/hooks/useIdleAlerts', () => ({
  useIdleAlerts: (enabled: boolean) => { mockUseIdleAlerts(enabled); return ({
    alerts: [],
    isLoading: false,
    isError: false,
  }); },
}));

jest.mock('pages/problem-center/useProblemCenter', () => ({
  useProblemCenter: (enabled: boolean) => { mockUseProblemCenter(enabled); return ({
    data: { tasks: [] },
    isLoading: false,
    isError: false,
  }); },
}));

// OPS-RESOLVE-01 Slice C: the page now reads address-session candidates. Mocked
// like every other data hook in this file, so no QueryClientProvider is needed
// and the live_map authority contracts stay the only thing under test.
jest.mock('pages/orders/useAddressResolutionOrders', () => ({
  useAddressResolutionOrders: () => ({ candidates: [], isLoading: false, isError: false }),
  useInvalidateAddressResolutionOrders: () => jest.fn(),
}));

import { CAPABILITY_REQUIREMENTS, evaluateAccess, standardContextForTier, type CapabilityId, type Tier } from '@lasyncro/commercial-policy';
import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

// SF-CI-EFFICIENCY-002 F: shared shell-child stubs (see __fixtures__/shellStubs).
jest.mock('hooks/useActivationChecklist', () => require('../__fixtures__/shellStubs').activationChecklist);

const ALLOW = { allowed: true, reason: 'ALLOWED' as const };
const DENY_TIER_TOO_LOW = (requiredTier: string) => ({
  allowed: false, reason: 'TIER_TOO_LOW' as const, requiredTier,
});

const initialBrief = {
  signals: [
    {
      id: 'revenue:shop-1:at_risk',
      priority: 2,
      title: '10 orders blocked',
      detail: 'Resolve each blocker.',
      module: 'orders',
      deepLink: '/orders/flow',
      revenueImpact: 13198.9,
    },
  ],
  hasUrgentIssues: true,
  generatedAt: '2026-09-05T00:00:00.000Z',
  trustWarning: false,
  fromCache: false,
  greeting: 'Good evening.',
  summaryLine: '1 decision pending. Review the issue below.',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockResolved = true;
  mockRole = 'owner';
  mockUseFloorPlanning.mockReturnValue({
    data: {
      zones: [
        {
          location_code: 'A-1',
          type: 'bin',
          active: true,
          position_x: 1,
          position_y: 1,
          zone_type: 'pick',
        },
      ],
    },
    isLoading: false,
    isError: false,
    refetch: mockFloorPlanningRefetch,
  });
  mockUseMorningBriefSnapshot.mockReturnValue({
    isPending: false,
    isError: false,
    isRefreshingBrief: false,
    data: initialBrief,
    refreshMorningBrief: mockRefreshMorningBrief,
  });
  mockUseWmsLiveActivity.mockReturnValue({
    data: {
      pickerPositions: [],
      activeBatches: [],
      stowPressure: { by_location: [] },
      receiveAtDock: [],
      awaitingPackUnits: 0,
      shippedToday: 0,
      packedNotShipped: 0,
      staleThresholdMinutes: 15,
    },
    isLoading: false,
    isError: false,
  });
});

// ===========================================================================
// OVLM-A — MAP-05 P4: live work denied, floor allowed. The real map stays and nothing live is asked for.
// A legacy tier that would allow it must not win over the canonical decision.
// ===========================================================================
const lastCanvas = () => mockCanvas.mock.calls.at(-1)![0];
const LIVE_REQUESTS = [mockUseWmsLiveActivity, mockUseProblemCenter, mockUseOrderPool, mockUseConstrainedOrders];
const denyLive = (tier: string) => (id: string) => (id === 'overview.live_map' ? DENY_TIER_TOO_LOW(tier) : ALLOW);

describe('OVLM-A — a canonical overview.live_map DENY keeps the map and stops everything live', () => {
  it.each(['growth', 'scale'] as const)('legacy tier %s: real map with stock, no live request at any time, no blurred preview', (tier) => {
    mockTier = tier;
    mockDecide = denyLive('growth');
    render(<OverviewPageFT2 />);

    expect(screen.getByTestId('live-map')).toBeInTheDocument();
    expect(screen.queryByTestId('synthetic-map')).toBeNull();
    expect(mockUseFloorPlanning).toHaveBeenLastCalledWith(true);
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(true);
    for (const hook of LIVE_REQUESTS) expect(hook).not.toHaveBeenCalledWith(true);
    expect(screen.getByTestId('pulse-prop')).toHaveTextContent('present');
    expect(screen.getByTestId('morning-brief-prop')).toHaveTextContent('present');
  });

  it('without the floor capability nothing of the floor is acquired either', () => {
    mockTier = 'growth';
    mockDecide = () => DENY_TIER_TOO_LOW('growth');
    render(<OverviewPageFT2 />);
    expect(mockCanvas).not.toHaveBeenCalled();
    expect(mockUseFloorPlanning).not.toHaveBeenCalledWith(true);
    for (const hook of LIVE_REQUESTS) expect(hook).not.toHaveBeenCalledWith(true);
  });
});

describe('MAP-05 P4 — the shared map on each plan (canonical policy)', () => {
  const plan = (tier: Tier) => {
    mockTier = tier;
    mockDecide = (id) => evaluateAccess(CAPABILITY_REQUIREMENTS[id as CapabilityId], standardContextForTier(tier)) as never;
  };
  // Answers left in the cache by a Growth trial: they must not reach a lower plan.
  const leftovers = () => {
    mockUseProblemCenter.mockReset();
    mockUseWmsLiveActivity.mockReturnValue({ data: {
      pickerPositions: [], activeBatches: [{ batch_id: 'b', status: 'picking', picked_lines: 1, total_lines: 2, total_units: 2, units_packed: 0 }],
      stowPressure: { by_location: [{ location_code: 'A-1', pending_units: 9, pending_tasks: 1 }] }, receiveAtDock: [{ location_code: 'A-1', units: 7 }],
      awaitingPackUnits: 5, shippedToday: 4, packedNotShipped: 3, staleThresholdMinutes: 15,
    }, isLoading: false, isError: false });
  };

  it.each<Tier>(['starter', 'core'])('%s: map, stock layer and search; no work layer, station, notice or footer status', (tier) => {
    plan(tier); leftovers();
    render(<OverviewPageFT2 />);
    const canvas = lastCanvas();
    expect(screen.getByTestId('live-map')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stock recorded' })).toHaveAttribute('aria-pressed', 'true');
    for (const layer of ['Action required', 'In progress']) expect(screen.queryByRole('button', { name: layer })).toBeNull();
    expect(canvas.stations).toBeUndefined();
    expect(canvas.reservedStations).toEqual([]);
    for (const live of ['workStateByLocation', 'newWorkCodes', 'problemByLocation', 'problemTaskTotal', 'unlocatedProblemTaskTotal']) expect(canvas[live]).toBeUndefined();
    expect(canvas.operationalPresentationByLocation).toEqual({});
    const card = JSON.stringify(canvas.locationPulseByCode['A-1']);
    expect(card).toMatch(/Loading…|Unavailable|No stock record/);
    expect(card).not.toMatch(/Awaiting stow|Received here|Work waiting|Open issues/);
    const slot = screen.getByTestId('map-content').textContent;
    expect(slot).not.toMatch(/picking|packing|units to pack|awaiting pickup|No active batches|warehouse activity|open problems/i);
    expect(screen.getByRole('button', { name: /Edit floor map/ })).toBeInTheDocument();
    const { operationsPulse } = mockOverviewModuleFT2.mock.calls.at(-1)![0] as any;
    expect(operationsPulse.fulfillment.activeBatchCount).toBe(0);
    expect(operationsPulse.inbound).toEqual({ receiveAtDockUnits: 0, awaitingStowUnits: 0 });
    for (const hook of LIVE_REQUESTS) expect(hook).not.toHaveBeenCalledWith(true);
  });

  it.each<Tier>(['growth', 'scale'])('%s: every live layer and station, and no offer', (tier) => {
    plan(tier);
    render(<OverviewPageFT2 />);
    for (const layer of ['Stock recorded', 'Action required', 'In progress']) expect(screen.getByRole('button', { name: layer })).toBeInTheDocument();
    expect(lastCanvas().reservedStations).toEqual([]);
    expect(document.querySelector('[data-map-notice]')).not.toBeNull();
    for (const hook of LIVE_REQUESTS) expect(hook).toHaveBeenLastCalledWith(true);
    expect(screen.queryByTestId('offer')).toBeNull();
  });

  it('Growth trial to Basic to Core to Growth: the same floor all the way, live work only on Growth', () => {
    plan('growth'); leftovers();
    const { rerender } = render(<OverviewPageFT2 />);
    const floor = lastCanvas().zones;
    expect(lastCanvas().operationalPresentationByLocation['A-1']).toBeDefined();
    for (const tier of ['starter', 'core'] as const) {
      plan(tier); rerender(<OverviewPageFT2 />);
      expect(lastCanvas().zones).toEqual(floor);
      expect(document.querySelector('[data-map-notice]')).toBeNull();
      expect(lastCanvas().operationalPresentationByLocation).toEqual({});
      for (const hook of LIVE_REQUESTS) expect(hook).toHaveBeenLastCalledWith(false);
    }
    plan('growth'); rerender(<OverviewPageFT2 />);
    expect(lastCanvas().reservedStations).toEqual([]);
    expect(document.querySelector('[data-map-notice]')).not.toBeNull();
    expect(screen.queryByTestId('offer')).toBeNull();
  });

  it('an order pool still cached from a higher plan is not shown after the plan ends', () => {
    const ready = () => (mockOverviewModuleFT2.mock.calls.at(-1)![0] as { operationsPulse: { orders: { readyCount: number } } }).operationsPulse.orders.readyCount;
    plan('growth');
    const { rerender } = render(<OverviewPageFT2 />);
    expect(ready()).toBe(6);
    plan('starter'); rerender(<OverviewPageFT2 />);
    expect(ready()).toBe(0);
  });

  it('one offer: the owner can open the plans, an administrator only reads it, an operator does not see it', () => {
    plan('core');
    const { unmount } = render(<OverviewPageFT2 />);
    expect(screen.getAllByTestId('offer')).toHaveLength(1);
    expect(screen.getByTestId('offer')).toBeEnabled();
    unmount();
    mockRole = 'admin';
    const admin = render(<OverviewPageFT2 />);
    expect(screen.getByTestId('offer')).toBeDisabled();
    admin.unmount();
    mockRole = 'operator';
    render(<OverviewPageFT2 />);
    expect(screen.queryByTestId('offer')).toBeNull();
  });

  it('while the plan is unknown the slot is loading: no map, no offer, no plan name', () => {
    plan('starter'); mockResolved = false;
    render(<OverviewPageFT2 />);
    expect(screen.getByTestId('map-content')).toHaveTextContent('Checking your floor…');
    expect(screen.getByTestId('map-content')).not.toHaveTextContent(/Growth|Upgrade|Available on/);
    expect(mockCanvas).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// OVLM-B — legacy tier Starter/Core + canonical ALLOW: allowed path must win
// ===========================================================================
describe('OVLM-B — canonical overview.live_map ALLOW wins over a restrictive legacy tier', () => {
  it('legacy tier starter (would fail the legacy hasMapTier check), canonical ALLOW — live map wins, teaser absent, polling enabled', () => {
    mockTier = 'starter';
    mockDecide = () => ALLOW;
    render(<OverviewPageFT2 />);

    expect(screen.getByTestId('live-map')).not.toBeNull();
    expect(screen.queryByText('Overview live map')).toBeNull();
    expect(screen.queryByTestId('synthetic-map')).toBeNull();
    expect(mockUseWmsLiveActivity).toHaveBeenLastCalledWith(true);
    // P0-A3-2 CORRECTION: an allowance must actually acquire floor geometry.
    expect(mockUseFloorPlanning).toHaveBeenLastCalledWith(true);
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(true);
    expect(mockUseIdleAlerts).not.toHaveBeenCalled();
    expect(mockUseProblemCenter).toHaveBeenLastCalledWith(true);
    expect(mockUseOrderPool).toHaveBeenLastCalledWith(true);
    expect(mockUseConstrainedOrders).toHaveBeenLastCalledWith(true);
  });

  it('legacy tier core, canonical ALLOW — same authority requirement', () => {
    mockTier = 'core';
    mockDecide = () => ALLOW;
    render(<OverviewPageFT2 />);

    expect(screen.getByTestId('live-map')).not.toBeNull();
    expect(screen.queryByText('Overview live map')).toBeNull();
    expect(screen.queryByTestId('synthetic-map')).toBeNull();
    expect(mockUseWmsLiveActivity).toHaveBeenLastCalledWith(true);
    expect(mockUseFloorPlanning).toHaveBeenLastCalledWith(true);
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(true);
    expect(mockUseIdleAlerts).not.toHaveBeenCalled();
    expect(mockUseProblemCenter).toHaveBeenLastCalledWith(true);
    expect(mockUseOrderPool).toHaveBeenLastCalledWith(true);
    expect(mockUseConstrainedOrders).toHaveBeenLastCalledWith(true);
  });
});

// ===========================================================================
// GH1176 — a positioned warehouse root alone is not an operational floor
// ===========================================================================
describe('GH1176 — warehouse root at (0,0) with no positioned operational location', () => {
  it('GH1176: keeps the teaching state and does not enable floor-dependent polling', () => {
    mockTier = 'growth';
    mockDecide = () => ALLOW;
    mockUseFloorPlanning.mockReturnValue({
      // Root boundary persisted at the origin; no non-root location is placed.
      data: {
        zones: [
          { location_code: 'WH-1-ROOT', type: 'warehouse', active: true, position_x: 0, position_y: 0, width: 20, depth: 15 },
          { location_code: 'A-1', type: 'bin', active: true, position_x: null, position_y: null, zone_type: 'pick' },
        ],
      },
      isLoading: false,
      isError: false,
      refetch: mockFloorPlanningRefetch,
    });
    render(<OverviewPageFT2 />);

    expect(screen.getByTestId('map-content').querySelector('[data-testid="live-map"]')).toBeNull();
    expect(screen.getByText('Map your warehouse')).toBeInTheDocument();
    expect(mockUseFloorPlanning).toHaveBeenLastCalledWith(true);
    // Occupancy and problem locations require a usable floor; idle alerts are retired.
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(false);
    expect(mockUseIdleAlerts).not.toHaveBeenCalled();
    expect(mockUseProblemCenter).toHaveBeenLastCalledWith(false);
  });
});

// ===========================================================================
// OVLM-C — denial metadata: teaser must consume AccessDecision.requiredTier,
// never a hardcoded Growth assumption
// ===========================================================================
describe('OVLM-C — teaser required-tier metadata derives from AccessDecision, not a hardcoded value', () => {
  it('a deliberate non-growth requiredTier from the decision reaches the teaser and its CTA opens billing', () => {
    mockTier = 'starter';
    // Deliberately NOT 'growth' — proves the teaser must read this value
    // from the decision rather than assuming Growth unconditionally.
    mockDecide = denyLive('scale');
    const { rerender } = render(<OverviewPageFT2 />);

    expect(mockEmit).toHaveBeenCalledWith('upgrade_prompt.shown', {
      featureName: 'Overview live operations map',
      mode: 'teaser',
      surface: 'overview',
      requiredTier: 'scale',
    });
    rerender(<OverviewPageFT2 />);
    expect(mockEmit.mock.calls.filter(([event]) => event === 'upgrade_prompt.shown')).toHaveLength(1);

    expect(screen.getByTestId('offer')).toHaveTextContent('Live activity Scale');
    fireEvent.click(screen.getByTestId('offer'));
    expect(mockEmit).toHaveBeenCalledWith('upgrade_prompt.clicked', {
      featureName: 'Overview live operations map',
      surface: 'overview',
      requiredTier: 'scale',
    });
    expect(mockNavigate).toHaveBeenCalledWith('/settings/billing');
  });
});


describe('W6 availability — consolidated Overview', () => {
  beforeEach(() => {
    mockTier = 'growth';
    mockDecide = () => ALLOW;
  });

  it('fails closed while commercial resolution is pending', () => {
    mockResolved = false;
    render(<OverviewPageFT2 />);

    expect(screen.queryByTestId('live-map')).toBeNull();

    for (const hook of [
      mockUseFloorPlanning,
      mockUseOccupancy,
      mockUseWmsLiveActivity,
      mockUseProblemCenter,
      mockUseOrderPool,
      mockUseConstrainedOrders,
    ]) {
      expect(hook).toHaveBeenLastCalledWith(false);
      expect(hook).not.toHaveBeenCalledWith(true);
    }

    expect(mockUseIdleAlerts).not.toHaveBeenCalled();
    expect(mockEmit.mock.calls.some(
      ([event]) => event === 'upgrade_prompt.shown',
    )).toBe(false);
  });

  it('preserves available non-spatial intelligence without a floor', () => {
    mockUseFloorPlanning.mockReturnValue({
      data: { zones: [] },
      isLoading: false,
      isError: false,
      refetch: mockFloorPlanningRefetch,
    });

    const activity = mockUseWmsLiveActivity();

    mockUseWmsLiveActivity.mockReturnValue({
      ...activity,
      data: {
        ...activity.data,
        receiveAtDock: [{ location_code: 'RECEIVE-1', units: 7 }],
      },
    });

    render(<OverviewPageFT2 />);

    expect(screen.queryByTestId('live-map')).toBeNull();
    expect(screen.getByText('Map your warehouse')).toBeVisible();
    expect(screen.getByTestId('pulse-prop')).toHaveTextContent('present');
    expect(screen.getByTestId('morning-brief-prop')).toHaveTextContent('present');

    const props = mockOverviewModuleFT2.mock.calls.at(-1)![0];

    expect(props.operationsPulse).toMatchObject({
      inbound: { receiveAtDockUnits: 7 },
    });

    expect(mockUseWmsLiveActivity).toHaveBeenLastCalledWith(true);
    expect(mockUseOrderPool).toHaveBeenLastCalledWith(true);
    expect(mockUseConstrainedOrders).toHaveBeenLastCalledWith(true);
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(false);
  });

  it('allows partial floor setup without requiring all locations to be positioned', () => {
    mockUseFloorPlanning.mockReturnValue({
      data: {
        zones: [
          {
            location_code: 'PLACED',
            type: 'bin',
            active: true,
            position_x: 1,
            position_y: 1,
          },
          {
            location_code: 'UNPLACED',
            type: 'bin',
            active: true,
            position_x: null,
            position_y: null,
          },
        ],
      },
      isLoading: false,
      isError: false,
      refetch: mockFloorPlanningRefetch,
    });

    render(<OverviewPageFT2 />);

    expect(screen.getByTestId('live-map')).toBeVisible();
    expect(screen.queryByText('Map your warehouse')).toBeNull();
    expect(mockUseOccupancy).toHaveBeenLastCalledWith(true);

    // One map: every layer is available and on, and hiding one never takes the map away.
    for (const name of ['Stock recorded', 'Action required', 'In progress']) {
      const button = screen.getByRole('button', { name, exact: true });
      expect(button).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(button);
      expect(button).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('live-map')).toBeVisible();
    }
  });

  it('distinguishes initial floor failure from an unconfigured warehouse', () => {
    mockUseFloorPlanning.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: mockFloorPlanningRefetch,
    });

    render(<OverviewPageFT2 />);

    expect(screen.getByText("We couldn't load your floor.")).toBeVisible();
    expect(screen.queryByText('Map your warehouse')).toBeNull();
    expect(screen.queryByTestId('live-map')).toBeNull();

    fireEvent.click(screen.getByText('Retry', { exact: true }));
    expect(mockFloorPlanningRefetch).toHaveBeenCalledTimes(1);

    expect(mockUseOccupancy).toHaveBeenLastCalledWith(false);
    expect(screen.getByTestId('pulse-prop')).toHaveTextContent('present');
  });
});
