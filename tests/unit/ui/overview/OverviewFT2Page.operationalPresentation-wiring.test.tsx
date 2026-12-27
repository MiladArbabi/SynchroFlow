// tests/unit/ui/overview/OverviewFT2Page.operationalPresentation-wiring.test.tsx
//
// OVERVIEW-LIVE-MAP-01 Slice D — ORCHESTRATION WIRING.
//
// Protects only that OverviewFT2Page passes its already-derived
// overviewOperationalPresentationByLocation / overviewOperationalPresentationByStation
// records into IsometricCanvas's operationalPresentationByLocation /
// operationalPresentationByStation props unchanged. Does not retest the pure
// badge/reason derivation (overviewOperationalPresentation.test.ts) or the
// renderer's badge painting (IsometricCanvas.operationalPresentation.render.test.tsx).
//
// SEAM + mock harness copied verbatim from
// OverviewFT2Page.operationalState-wiring.test.tsx (Slice C), which itself
// copied OverviewFT2Page.address-resolution-wiring.test.tsx's set, so the
// full Overview UI and the shared-ui barrel are never imported.

import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';

import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

const mockUseSearchParams = jest.fn();
const mockSetSearchParams = jest.fn();
const mockUseAddressResolutionOrders = jest.fn();
const mockIsometricCanvas = jest.fn((_props: Record<string, unknown>) => (
  <div data-testid="live-map" />
));
const mockNavigate = jest.fn();
const mockUseMorningBriefSnapshot = jest.fn();
const mockFloorPlanningRefetch = jest.fn();
const mockFloorPlanningError = jest.fn(() => false);
const mockOverviewModuleFT2 = jest.fn((_props: Record<string, unknown>) => <div />);

// GH-1179: preserve this operational page fixture's mature onboarding state.
// UX-C15 harness: the map product-inspection seam is inert here.
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => ({}) }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({
  useMapProductInspection: () => ({ inspectVariant: jest.fn(), thumbnails: {}, modal: null }),
}));
jest.mock('hooks/useActivationChecklist', () => ({
  useActivationChecklist: () => ({ firstEntry: false, externalLocationMapped: true }),
}));

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useSearchParams: () => mockUseSearchParams(),
}));

jest.mock('@lasyncro/overview', () => ({
  OverviewModuleFT2: (props: Record<string, unknown>) => mockOverviewModuleFT2(props),
}), { virtual: true });

jest.mock('@lasyncro/shared/ui', () => ({
  ProductSearchField: require('../../../../modules/shared/src/ui/ProductSearchField').ProductSearchField,
  FilterChipGroup: require('../../../../modules/shared/src/ui/FilterChipGroup').FilterChipGroup,
  IsometricCanvas: (props: Record<string, unknown>) => mockIsometricCanvas(props),
}));

jest.mock('analytics/adapter', () => ({
  sendEvent: jest.fn(),
}), { virtual: true });

jest.mock('analytics/useUiEvents', () => ({
  useUiEvents: () => ({ emit: jest.fn() }),
}), { virtual: true });

jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
    context: { tier: 'scale', modules: new Set<string>(), flags: new Set<string>() },
    isResolved: true,
    decide: () => ({ allowed: true }),
  }),
}));

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { role: 'owner', first_name: 'Milad' },
    isLoading: false,
  }),
}));

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    displayCurrency: 'USD',
    tier: 'scale',
    hasResolved: true,
  }),
}));

jest.mock('pages/overview/useOverviewFt2Adapter', () => ({
  mapOverviewFt2Props: () => ({
    trust: {
      dataFreshness: 'fresh',
      syncCoverage: 'complete',
      lastSyncAt: '2026-08-31T20:21:25.104Z',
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

// One physical bin (open problem -> critical, badge "1 issue") and the
// default synthetic stations, so both presentation records are observable.
jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: () => ({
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
    isError: mockFloorPlanningError(),
    refetch: mockFloorPlanningRefetch,
  }),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: () => mockS4Stock(),
}));

// MAP-01 B3: the page reads its blocked orders here; the blocked_count of the order pool is another population.
jest.mock('pages/orders/useConstrainedOrders', () => ({
  ...jest.requireActual('pages/orders/useConstrainedOrders'),
  useConstrainedOrders: () => ({ data: { data: [1, 2].map(n => ({ order_id: `o-${n}`, external_order_id: String(n), constraint_type: 'inventory', block_type: null, other_blocker_types: [] })), pagination: { page: 1, limit: 100 } }, isLoading: false, isError: false }),
}));

jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => mockS4Pool(),
}));

jest.mock('pages/wms/useWmsLiveActivity', () => ({
  useWmsLiveActivity: () => mockS4Activity(),
}));

const mockS4Idle = jest.fn();
jest.mock('../../../../apps/frontend/src/hooks/useIdleAlerts', () => ({
  useIdleAlerts: () => mockS4Idle(),
}));

jest.mock('pages/problem-center/useProblemCenter', () => ({
  useProblemCenter: () => mockS4Problems(),
}));

jest.mock('pages/orders/AddressResolutionSessionModal', () => ({
  AddressResolutionSessionModal: () => null,
}));

jest.mock('pages/orders/useAddressResolutionOrders', () => ({
  useAddressResolutionOrders: (...args: unknown[]) => mockUseAddressResolutionOrders(...args),
  useInvalidateAddressResolutionOrders: () => jest.fn(),
}));

const mockS4Stock = jest.fn();

const mockS4Pool = jest.fn();

const mockS4Activity = jest.fn();

const mockS4Problems = jest.fn();

const BRIEF = {
  signals: [],
  hasUrgentIssues: false,
  generatedAt: '2026-09-11T08:00:00.000Z',
  trustWarning: false,
  greeting: 'Good morning, Milad',
  summaryLine: 'All clear',
};

function setSearchParams(search: string) {
  const params = new URLSearchParams(search);
  mockUseSearchParams.mockReturnValue([params, mockSetSearchParams]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFloorPlanningError.mockReturnValue(false);
  mockS4Idle.mockReturnValue({ alerts: [], hasData: true, isLoading: false, isError: false });
  mockS4Problems.mockReturnValue({
    // One open problem at A-1 -> primaryBadge "1 issue", state critical.
    data: { tasks: [{ status: 'open', problem_bin_location: 'A-1' }] },
    isLoading: false,
    isError: false,
  });
  mockS4Activity.mockReturnValue({
    data: {
      pickerPositions: [],
      activeBatches: [],
      stowPressure: { by_location: [] },
      receiveAtDock: [],
      awaitingPackUnits: 0,
      shippedToday: 5,
      packedNotShipped: 0,
      staleThresholdMinutes: 15,
    },
    isLoading: false,
    isError: false,
  });
  mockS4Pool.mockReturnValue({
    data: {
      eligible_order_count: 3,
      summary: { blocked_count: 2 },
    },
    isPending: false,
    isError: false,
  });
  mockS4Stock.mockReturnValue({
    data: { occupancy: {} },
    isLoading: false,
    isError: false,
  });
  setSearchParams('');
  mockUseMorningBriefSnapshot.mockReturnValue({
    data: BRIEF,
    isPending: false,
    isError: false,
    refreshMorningBrief: jest.fn(),
    isRefreshingBrief: false,
  });
  mockUseAddressResolutionOrders.mockReturnValue({
    candidates: [],
    isLoading: false,
    isError: false,
  });
});

/**
 * OverviewFT2Page passes the live-map JSX tree as OverviewModuleFT2's
 * `mapContent` prop rather than rendering IsometricCanvas as a direct JSX
 * sibling. The mocked OverviewModuleFT2 never mounts that subtree, so this
 * renders the captured `mapContent` element on its own to reach the mocked
 * IsometricCanvas underneath it.
 */
function renderMapContentAndGetIsometricCanvasProps(): Record<string, unknown> {
  render(<OverviewPageFT2 />);
  expect(mockOverviewModuleFT2).toHaveBeenCalled();
  const mapContent = mockOverviewModuleFT2.mock.calls[0][0].mapContent as React.ReactNode;
  render(<>{mapContent}</>);
  expect(mockIsometricCanvas).toHaveBeenCalled();
  return mockIsometricCanvas.mock.calls[0][0];
}

describe('OverviewFT2Page wires Slice D presentation into IsometricCanvas', () => {
  it('an open problem is outlined and counted in the card, without a floating badge', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const byLocation = props.operationalPresentationByLocation as Record<
      string,
      { state: string; primaryBadge: { label: string; count?: number } | null }
    >;
    expect(byLocation).toBeDefined();
    // VISUAL-SEMANTICS-01 VS06: the count moved from a badge on the map to the card of the location.
    expect(byLocation['A-1']).toBeUndefined();
    expect((props.workStateByLocation as Record<string, string>)['A-1']).toBe('attention');
    expect((props.locationPulseByCode as Record<string, { rows: unknown[] }>)['A-1'].rows).toContainEqual({ label: 'Problem', value: '1 open issue', besideTable: true, tone: 'critical' });
  });

  it('passes operationalPresentationByStation with a badge per rendered synthetic station', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const byStation = props.operationalPresentationByStation as Record<
      string,
      { state: string; primaryBadge: { label: string; count?: number } | null }
    >;
    expect(byStation).toBeDefined();
    // pool: eligible_order_count 3 -> active, "3 ready".
    expect(byStation.pool).toMatchObject({ state: 'active', primaryBadge: { label: '3 ready', count: 3 } });
    // shipped: shippedToday 5 -> healthy, "5 shipped".
    expect(byStation.shipped).toMatchObject({ state: 'healthy', primaryBadge: { label: '5 shipped', count: 5 } });
  });

  it('the presentation state for each object matches the same-object operationalStateByLocation/ByStation value (single source, no drift)', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const stateByLocation = props.operationalStateByLocation as Record<string, string>;
    const presentationByLocation = props.operationalPresentationByLocation as Record<
      string,
      { state: string }
    >;
    for (const code of Object.keys(presentationByLocation)) {
      expect(presentationByLocation[code].state).toBe(stateByLocation[code]);
    }

    const stateByStation = props.operationalStateByStation as Record<string, string>;
    const presentationByStation = props.operationalPresentationByStation as Record<
      string,
      { state: string }
    >;
    for (const id of Object.keys(presentationByStation)) {
      expect(presentationByStation[id].state).toBe(stateByStation[id]);
    }
  });

  it('never produces more than one badge object per rendered location or station', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const byLocation = props.operationalPresentationByLocation as Record<
      string,
      { primaryBadge: unknown }
    >;
    const byStation = props.operationalPresentationByStation as Record<
      string,
      { primaryBadge: unknown }
    >;
    for (const v of Object.values(byLocation)) {
      expect(Array.isArray(v.primaryBadge)).toBe(false);
    }
    for (const v of Object.values(byStation)) {
      expect(Array.isArray(v.primaryBadge)).toBe(false);
    }
  });
});

describe('OVERVIEW-LIVE-MAP-01 Slice D.1: occupancy suppression + station identity wiring', () => {
  it('passes occupancyPresentation="neutral" to IsometricCanvas', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    expect(props.occupancyPresentation).toBe('neutral');
  });

  it('wires showIdentityLabel per the approved mapping: pool keeps identity, blocked/shipped suppress it', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const byStation = props.operationalPresentationByStation as Record<
      string,
      { showIdentityLabel?: boolean }
    >;
    expect(byStation.pool.showIdentityLabel).toBe(true);
    expect(byStation.shipped.showIdentityLabel).toBe(false);
    // Two blocked orders in this fixture -> non-neutral -> identity suppressed.
    expect(byStation.blocked.showIdentityLabel).toBe(false);
  });

  it('blocked badge wording uses the explicit noun, plural for count 2', () => {
    const props = renderMapContentAndGetIsometricCanvasProps();
    const byStation = props.operationalPresentationByStation as Record<
      string,
      { primaryBadge: { label: string } | null }
    >;
    expect(byStation.blocked.primaryBadge).toEqual({ label: '2 blocked orders', count: 2 });
  });
});


describe('S4 map trust', () => {
  it('uses signed canonical stock, preserves explicit zero and never infers zero from an absent record', () => {
    mockS4Stock.mockReturnValue({ data: { occupancy: {} }, isError: false });
    let props = renderMapContentAndGetIsometricCanvasProps() as any;
    expect(props.locationPulseByCode['A-1'].rows).toContainEqual({ label: 'Stock', value: 'Unknown' });
    mockS4Stock.mockReturnValue({ data: { occupancy: {}, inventoryInspection: {
      'A-1': { on_hand_quantity: -2, available_quantity: -3, reserved_quantity: 1, variants: [] },
    } }, isError: false });
    render(<OverviewPageFT2 />);
    const content = mockOverviewModuleFT2.mock.calls.at(-1)![0].mapContent as React.ReactNode;
    render(<>{content}</>);
    props = mockIsometricCanvas.mock.calls.at(-1)![0];
    expect(props.locationPulseByCode['A-1'].rows).toContainEqual({ label: 'On hand', value: '-2 units' });
  });
  it('exposes cached activity refresh failure, retains evidenced exceptions and retries the failed source', () => {
    const retry = jest.fn();
    mockS4Activity.mockReturnValue({ ...mockS4Activity(), isError: true, refetch: retry });
    const props = renderMapContentAndGetIsometricCanvasProps() as any;
    // UX-C09 (ratified): one plain-language notice, one Refresh action.
    expect(screen.getByText('Warehouse activity may be out of date.')).toBeVisible();
    expect(screen.queryByText('Floor is clear · No active batches')).not.toBeInTheDocument();
    expect(props.workStateByLocation['A-1']).toBe('attention');
    expect(props.locationPulseByCode['A-1'].rows).toContainEqual({ label: 'Problem', value: '1 open issue', besideTable: true, tone: 'critical' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it('keeps loading/failed sources distinct from no work and confirms no batches only after success', () => {
    mockS4Activity.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    mockS4Problems.mockReturnValue({ data: undefined, isError: true, refetch: jest.fn() });
    renderMapContentAndGetIsometricCanvasProps();
    const notice = screen.getByRole('status', { name: 'Map data' });
    expect(notice).toHaveTextContent("Couldn't load open problems.");
    expect(notice).toHaveTextContent('Updating warehouse activity…');
    expect(screen.queryByText('Floor is clear · No active batches')).not.toBeInTheDocument();
  });
  it('retains the evidenced Problem Center inspection action', () => {
    const props = renderMapContentAndGetIsometricCanvasProps() as any;
    act(() => props.onSelect('A-1'));
    render(<>{mockOverviewModuleFT2.mock.calls.at(-1)![0].mapContent as React.ReactNode}</>);
    const selected = mockIsometricCanvas.mock.calls.at(-1)![0] as any;
    expect(selected.pinnedAction.label).toBe('Open Problem Center →');
    selected.pinnedAction.onClick();
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/problem-center');
  });
});


it('S4 displays a canonical zero as zero, and does not call a problem-bearing floor clear', () => {
  mockS4Stock.mockReturnValue({ data: { occupancy: {}, inventoryInspection: {
    'A-1': { on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0, variants: [] },
  } }, isError: false });
  const props = renderMapContentAndGetIsometricCanvasProps() as any;
  expect(props.locationPulseByCode['A-1'].rows).toContainEqual({ label: 'On hand', value: '0 units' });
  expect(screen.queryByText('Floor is clear · No active batches')).not.toBeInTheDocument();
});


it('W2.5 does not reacquire retired picker idle alerts', () => {
  renderMapContentAndGetIsometricCanvasProps();
  expect(mockS4Idle).not.toHaveBeenCalled();
  expect(screen.queryByText('Idle alerts unavailable.')).not.toBeInTheDocument();
});


it('W3.3/W3.9 picking progress uses confirmed lines over total lines', () => {
  const current = mockS4Activity();
  mockS4Activity.mockReturnValue({ ...current, data: { ...current.data, activeBatches: [
    { batch_id: 'batch-1', status: 'picking', picked_lines: 4, total_lines: 5, total_units: 20, units_packed: 0 },
  ] } });
  renderMapContentAndGetIsometricCanvasProps();
  expect(screen.getByText('— 80% lines picked')).toBeVisible();
  // VC06: the summary names only work that is there, and nothing the footer already says.
  const summary = screen.getByRole('group', { name: 'Map summary' });
  expect(summary).not.toHaveTextContent(/\b0 |picking|shipped/);
});


it('W6.7 retains cached floor geometry and retries its failed refresh', () => {
  mockFloorPlanningError.mockReturnValue(true);
  const props = renderMapContentAndGetIsometricCanvasProps() as any;
  expect(props.zones).toEqual(expect.arrayContaining([expect.objectContaining({location_code: 'A-1'})]));
  expect(screen.getByText('Floor map may be out of date.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', {name: 'Refresh'}));
  expect(mockFloorPlanningRefetch).toHaveBeenCalledTimes(1);
});

it('W3.3/W6.7 missing activity is unavailable rather than a confirmed zero batch count', () => {
  mockS4Activity.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: jest.fn() });
  renderMapContentAndGetIsometricCanvasProps();
  expect(screen.getByRole('status', { name: 'Map data' })).toHaveTextContent("Couldn't load warehouse activity.");
  expect(screen.queryByText(/0 picking batches/)).not.toBeInTheDocument();
  expect(screen.queryByText('No active batches')).not.toBeInTheDocument();
});

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C09 — one Refresh retries only failed sources.
it('UX-C09 one notice with one Refresh that retries only the failed sources', () => {
  const activityRetry = jest.fn();
  const problemsRetry = jest.fn();
  mockS4Activity.mockReturnValue({ ...mockS4Activity(), isError: true, refetch: activityRetry });
  mockS4Problems.mockReturnValue({ ...mockS4Problems(), isError: false, refetch: problemsRetry });
  renderMapContentAndGetIsometricCanvasProps();
  expect(screen.getAllByRole('button', { name: /refresh|retry/i })).toHaveLength(1);
  expect(screen.getByRole('status', { name: 'Map data' })).not.toHaveTextContent(/refresh failed|last loaded|retry/i);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(activityRetry).toHaveBeenCalledTimes(1);
  expect(problemsRetry).not.toHaveBeenCalled();
});
