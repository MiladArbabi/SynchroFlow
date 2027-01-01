import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import OverviewPageFT2, { overviewLocationPulseTitle } from 'pages/ft2-pages/OverviewFT2Page';

// UNIFIED-MAP-01: the facts of a selected location stand in the inspector beside the map; the real one is rendered.
jest.mock('jsbarcode', () => jest.fn());
jest.mock('pages/floor-planning/useBinLog', () => ({ useBinLog: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useLabelPrinting', () => ({ useLabelPrinting: () => ({ printLocation: jest.fn(), printLocations: jest.fn(), checkFormats: jest.fn() }) }));

let mockRealCanvas = false;
const mockUseSearchParams = jest.fn();
const mockSetSearchParams = jest.fn();
const mockUseAddressResolutionOrders = jest.fn();
const mockIsometricCanvas = jest.fn((_props: Record<string, unknown>) => (
  <div data-testid="live-map" />
));
const mockNavigate = jest.fn();
const mockExportDrawer = jest.fn((_props: Record<string, unknown>) => null);
const mockUseMorningBriefSnapshot = jest.fn();
const mockOverviewModuleFT2 = jest.fn((props: Record<string, unknown>) => (
  <div>{props.mapContent as React.ReactNode}{props.contextPanel as React.ReactNode}</div>
));

let mockFloorZones: unknown[] = [];
let mockProblemTasks: unknown[] = [];
let mockOrderPoolData: unknown = {
  eligible_order_count: 3,
  summary: { blocked_count: 2 },
};
let mockLiveActivityData: unknown = {
  pickerPositions: [],
  activeBatches: [],
  stowPressure: { by_location: [] },
  receiveAtDock: [],
  awaitingPackUnits: 0,
  shippedToday: 1,
  packedNotShipped: 1,
  staleThresholdMinutes: 15,
};

// GH-1179: preserve this operational page fixture's mature onboarding state.
// UX-C15 harness: the map product-inspection seam is inert here.
jest.mock('pages/wms/useRecoverableShortages', () => ({ useRecoverableShortages: () => ({ data: undefined, failed: false }) }));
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
  ...jest.requireActual('../../../../modules/shared/src/ui/Pulse'),
  ...jest.requireActual('../../../../modules/shared/src/ui/MetricGrid'),
  MetricGrid: require('../../../../modules/shared/src/ui/MetricGrid').MetricGrid,
  ProductSearchField: require('../../../../modules/shared/src/ui/ProductSearchField').ProductSearchField,
  FilterChipGroup: require('../../../../modules/shared/src/ui/FilterChipGroup').FilterChipGroup,
  IsometricCanvas: (props: Record<string, unknown>) => {
    const stub = mockIsometricCanvas(props);
    return mockRealCanvas ? require('react').createElement(require('../../../../modules/shared/src/ui/IsometricCanvas').IsometricCanvas, props) : stub;
  },
}));

jest.mock('components/ExportDrawer', () => ({
  ExportDrawer: (props: Record<string, unknown>) => mockExportDrawer(props),
}));

jest.mock('analytics/useUiEvents', () => ({
  useUiEvents: () => ({ emit: jest.fn() }),
}), { virtual: true });

jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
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
  useEntitlements: () => ({ displayCurrency: 'USD' }),
}));

jest.mock('pages/overview/useOverviewFt2Adapter', () => ({
  mapOverviewFt2Props: () => ({}),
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

jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: () => ({
    data: { zones: mockFloorZones },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: () => ({
    data: { occupancy: { 'A-1': { on_hand_quantity: 4 }, 'B-1': { on_hand_quantity: 2 } } },
    isLoading: false,
    isError: false,
  }),
}));

// MAP-01 B3: the page reads its blocked orders here; the blocked_count of the order pool is another population.
jest.mock('pages/orders/useConstrainedOrders', () => ({
  ...jest.requireActual('pages/orders/useConstrainedOrders'),
  useConstrainedOrders: () => ({ data: { data: [1, 2].map(n => ({ order_id: `o-${n}`, external_order_id: String(n), constraint_type: 'inventory', block_type: null, other_blocker_types: [] })), pagination: { page: 1, limit: 100 } }, isLoading: false, isError: false }),
}));

jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => ({
    data: mockOrderPoolData,
    isPending: false,
    isError: false,
  }),
}));

jest.mock('pages/wms/useWmsLiveActivity', () => ({
  useWmsLiveActivity: () => ({
    data: mockLiveActivityData,
    isLoading: false,
    isError: false,
  }),
}));

jest.mock('../../../../apps/frontend/src/hooks/useIdleAlerts', () => ({
  useIdleAlerts: () => ({
    alerts: [],
    isLoading: false,
    isError: false,
  }),
}));

jest.mock('pages/problem-center/useProblemCenter', () => ({
  useProblemCenter: () => ({
    data: { tasks: mockProblemTasks },
    isLoading: false,
    isError: false,
  }),
}));

jest.mock('pages/orders/AddressResolutionSessionModal', () => ({
  AddressResolutionSessionModal: () => null,
}));

jest.mock('pages/orders/useAddressResolutionOrders', () => ({
  useAddressResolutionOrders: (...args: unknown[]) => mockUseAddressResolutionOrders(...args),
  useInvalidateAddressResolutionOrders: () => jest.fn(),
}));

function setSearchParams(search: string) {
  mockUseSearchParams.mockReturnValue([new URLSearchParams(search), mockSetSearchParams]);
}

function bin(location_code: string, zone_type: string | null = 'pick') {
  return {
    location_code,
    type: 'bin',
    active: true,
    position_x: 1,
    position_y: 1,
    width: 1,
    depth: 0.5,
    zone_type,
  };
}

const BRIEF = {
  signals: [],
  hasUrgentIssues: false,
  generatedAt: '2026-09-11T08:00:00.000Z',
  trustWarning: false,
  greeting: 'Good morning, Milad',
  summaryLine: 'All clear',
};

beforeEach(() => {
  mockRealCanvas = false;
  jest.clearAllMocks();
  setSearchParams('');
  mockFloorZones = [bin('A-1'), bin('B-1'), bin('PROBLEM', 'problem')];
  mockProblemTasks = [{ status: 'open', problem_bin_location: 'A-1' }, { status: 'investigating', problem_bin_location: 'PROBLEM' }];
  mockOrderPoolData = {
    eligible_order_count: 3,
    summary: { blocked_count: 2 },
  };
  mockLiveActivityData = {
    pickerPositions: [],
    activeBatches: [],
    stowPressure: { by_location: [] },
    receiveAtDock: [],
    awaitingPackUnits: 0,
    shippedToday: 1,
    packedNotShipped: 1,
    staleThresholdMinutes: 15,
  };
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

function renderMapContent() {
  return render(<OverviewPageFT2 />);
}

function latestCanvasProps(): Record<string, unknown> {
  expect(mockIsometricCanvas).toHaveBeenCalled();
  return mockIsometricCanvas.mock.calls[mockIsometricCanvas.mock.calls.length - 1][0];
}

describe('overviewLocationPulseTitle', () => {
  it('normalizes duplicate code and zone type case-insensitively', () => {
    expect(overviewLocationPulseTitle('PROBLEM', 'problem')).toBe('PROBLEM');
  });

  it('retains distinct code and zone type', () => {
    expect(overviewLocationPulseTitle('A-1', 'pick')).toBe('A-1 · PICK');
  });
});

const inspector = (code: string) => screen.findByRole('complementary', { name: `Location ${code}` });

describe('Overview map inspection', () => {
  it('wires physical selection state and the Problem Center action into the inspector beside the map', async () => {
    renderMapContent();
    const props = latestCanvasProps();
    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('A-1');
    });

    const nextProps = latestCanvasProps();
    expect(nextProps.selectedLocationCode).toBe('A-1');
    expect(nextProps.selectedStationId).toBeUndefined();
    expect(nextProps.pinnedAction).toBeUndefined();
    expect(within(await inspector('A-1')).getByRole('button', { name: 'Open Problem Center →' })).toBeInTheDocument();
  });

  it('deselection clears selected props and selecting another zone replaces them', () => {
    renderMapContent();
    const props = latestCanvasProps();
    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('A-1');
    });
    expect(latestCanvasProps().selectedLocationCode).toBe('A-1');

    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('B-1');
    });
    expect(latestCanvasProps().selectedLocationCode).toBe('B-1');

    act(() => {
      (props.onSelect as (locationCode: string | null) => void)(null);
    });
    expect(latestCanvasProps().selectedLocationCode).toBeNull();
    expect(latestCanvasProps().pinnedAction).toBeUndefined();
  });

  it('physical problem CTA navigates exactly to /problem-center and click selection itself does not navigate', async () => {
    renderMapContent();
    const props = latestCanvasProps();
    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('A-1');
    });

    const action = within(await inspector('A-1')).getByRole('button', { name: 'Open Problem Center →' });
    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(action);
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/problem-center');
  });

  it('physical location without problems has no fabricated workflow CTA', async () => {
    mockProblemTasks = [];
    renderMapContent();
    const props = latestCanvasProps();
    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('B-1');
    });

    expect(latestCanvasProps().selectedLocationCode).toBe('B-1');
    const panel = await inspector('B-1');
    expect(within(panel).queryByRole('group', { name: 'Work at this location' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /→/ })).toBeNull();
  });

  // MAP-05 P3: each station leads to the population it counts.
  it.each([
    ['blocked', 'Open order flow →', '/orders/flow?lane=blocked'],
    ['pool', 'Open order flow →', '/orders/flow?lane=pool'],
    ['staged', 'Open outbound →', '/orders/outbound?state=ready_to_dispatch&period=all'],
    ['shipped', 'Open outbound →', '/orders/outbound?state=all&period=today'],
  ])('%s chip opens its list and its destination CTA without immediate navigation', (stationId, label, route) => {
    renderMapContent();
    fireEvent.click(document.querySelector(`[data-live-map-footer] [data-map-notice="${stationId}"]`)!);

    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(mockNavigate).toHaveBeenCalledWith(route);
  });

  it('close clears inspection state', () => {
    renderMapContent();
    const props = latestCanvasProps();
    act(() => {
      (props.onSelect as (locationCode: string | null) => void)('A-1');
    });
    act(() => {
      (latestCanvasProps().onPinnedClose as () => void)();
    });
    expect(latestCanvasProps().selectedLocationCode).toBeNull();
  });
});

describe('CROSS-SCREEN-UX-01: Overview live state', () => {
  // RETIRED (L1.2 RP-D07/OD-3): "header Export opens the canonical ExportDrawer".
  // Superseded by the L1.2 RP-D07 case below and TopnavbarContent.global-reports-l12.

  it('the live map exposes exactly one Edit floor map → shortcut to the floor setup canvas', () => {
    renderMapContent();

    const shortcuts = screen.getAllByRole('button', { name: 'Edit floor map →' });
    expect(shortcuts).toHaveLength(1);
    fireEvent.click(shortcuts[0]);
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/floor-planning?tab=setup&view=canvas&from=overview');
    expect(screen.queryByText('Open floor →')).toBeNull();
  });
});

it('S1 renders nested positions through the actual Overview page while preserving stage chips, the problem outline and Problem Center action', async () => {
  mockRealCanvas = true;
  mockFloorZones = [...mockFloorZones,
    { ...bin('NESTED-NULL'), parent_location_code: 'A-1', position_x: null, position_y: null },
    { ...bin('NESTED-POSITIONED'), parent_location_code: 'A-1', position_x: 4 },
    { ...bin('INDEPENDENT'), parent_location_code: null, position_x: 6 },
    { ...bin('UNPLACED'), parent_location_code: null, position_x: null, position_y: null }];
  renderMapContent();
  expect(document.querySelector('[data-location-code="NESTED-POSITIONED"]')).not.toBeInTheDocument();
  expect(document.querySelector('[data-location-code="INDEPENDENT"]')!).toBeInTheDocument();
  expect(screen.getByText('1 location not placed on the floor')).toBeVisible();
  expect(latestCanvasProps().occupancyPresentation).toBe('neutral');
  expect(latestCanvasProps().stations).toBeUndefined();
  // VISUAL-SEMANTICS-01: the outline and the description of the location say it; no badge floats above it.
  expect(document.querySelector('[data-work="A-1"]')).toHaveAttribute('data-work-state', 'attention');
  expect(screen.getByRole('button', { name: 'Inspect location A-1' })).toHaveAttribute('aria-description', expect.stringMatching(/Needs attention$/));
  expect(screen.queryByRole('img', { name: /at A-1$/ })).toBeNull();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Inspect location A-1' }), { key: 'Enter' });
  expect(latestCanvasProps().selectedLocationCode).toBe('A-1');
  fireEvent.click(await screen.findByRole('button', { name: 'Open Problem Center →' }));
  expect(mockNavigate).toHaveBeenCalledWith('/warehouse/problem-center');
});


describe('S5 problem record reconciliation', () => {
  it('counts only unresolved task records and reconciles mapped, elsewhere and unknown locations', () => {
    mockProblemTasks = [
      { status: 'open', problem_bin_location: 'A-1', quantity: 9 },
      { status: 'investigating', problem_bin_location: 'OFF-MAP', quantity: 20 },
      { status: 'open', problem_bin_location: null, quantity: 2 },
      { status: 'resolved', problem_bin_location: 'PROBLEM', quantity: 10 },
    ];
    render(<OverviewPageFT2 />);
    const props = latestCanvasProps() as any;
    expect(props.problemByLocation).toEqual({ 'A-1': 1, 'OFF-MAP': 1 });
    expect(props.problemTaskTotal).toBe(3);
    expect(screen.getByText('3 open problems · 1 on map · 1 elsewhere · 1 location unknown')).toBeVisible();
    // VC20: one card per location. It says what is known of the stock, and names the problem beside it.
    expect(props.locationPulseByCode['A-1'].rows).toEqual([{ label: 'Stock', value: 'Unavailable' }, { label: 'Problem', value: '1 open issue', besideTable: true, tone: 'critical' }]);
    expect(props.pinnedAction).toBeUndefined();
  });
});


it('S5 correction: shelf-contained problem locations are elsewhere, not on map or unknown', () => {
  mockFloorZones = [
    bin('A-1'),
    { ...bin('SHELF-1'), type: 'shelf' },
    { ...bin('SHELF-ADDRESS'), parent_location_code: 'SHELF-1' },
  ];
  mockProblemTasks = [
    { status: 'open', problem_bin_location: 'A-1' },
    { status: 'investigating', problem_bin_location: 'SHELF-ADDRESS' },
    { status: 'open', problem_bin_location: null },
  ];
  render(<OverviewPageFT2 />);
  const props = latestCanvasProps() as any;
  expect(props.problemByLocation).toEqual({ 'A-1': 1, 'SHELF-ADDRESS': 1 });
  expect(props.problemTaskTotal).toBe(3);
  expect(props.unlocatedProblemTaskTotal).toBe(1);
  expect(screen.getByText('3 open problems · 1 on map · 1 elsewhere · 1 location unknown')).toBeVisible();
});

// SF-UX-GLOBAL-REPORTS-001 (L1.2) RP-D07 — RED. The global TopNav Reports
// launcher supersedes Overview's redundant header Export. Overview supplies no
// onExport and mounts no page-owned ExportDrawer.
describe('L1.2 RP-D07: Overview has no redundant global Export entry point', () => {
  it('passes no onExport to the module and mounts no page-owned ExportDrawer', () => {
    renderMapContent();
    const moduleProps = mockOverviewModuleFT2.mock.calls[mockOverviewModuleFT2.mock.calls.length - 1][0];
    expect(moduleProps.onExport).toBeUndefined();
    expect(mockExportDrawer).not.toHaveBeenCalled();
  });
});
