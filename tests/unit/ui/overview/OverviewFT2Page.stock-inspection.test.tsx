import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

// UNIFIED-MAP-01: the facts of a selected location stand in the inspector beside the map; the real one is rendered.
// The layer switches live inside the Filter menu. They are also rendered here, so each combination can be driven directly.
jest.mock('@lasyncro/floor-planning/map-filter', () => {
  const actual = jest.requireActual('@lasyncro/floor-planning/map-filter');
  return { ...actual, MapFilterMenu: (props: { mapLayers?: { label: string; shown: boolean; onToggle: () => void }[] }) => <>
    <actual.MapFilterMenu {...props} />
    {props.mapLayers?.map(layer => <button key={layer.label} type="button" aria-pressed={layer.shown} onClick={layer.onToggle}>{layer.label}</button>)}
  </> };
});
jest.mock('jsbarcode', () => jest.fn());
jest.mock('pages/floor-planning/useBinLog', () => ({ useBinLog: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useLabelPrinting', () => ({ useLabelPrinting: () => ({ printLocation: jest.fn(), printLocations: jest.fn(), checkFormats: jest.fn() }) }));

let mockRealCanvas = false;
/** MAP-01: a pointer has to rest before the hover card and dimming appear; negative assertions need the same wait. */
function hoverAndRest(element: Element) {
  jest.useFakeTimers();
  fireEvent.mouseEnter(element);
  act(() => { jest.advanceTimersByTime(200); });
  jest.useRealTimers();
}

const mockUseSearchParams = jest.fn();
const mockSetSearchParams = jest.fn();
const mockUseAddressResolutionOrders = jest.fn();
// The stand-in offers the layer controls of the legend it is given; the real canvas draws them itself.
const mockIsometricCanvas = jest.fn((props: Record<string, unknown>) => (
  <div data-testid="live-map">
    {((props.legend ?? []) as Array<{ label: string; shown?: boolean; onToggle?: () => void }>).filter(item => item.onToggle).map(item => (
      <button key={item.label} type="button" aria-pressed={item.shown} onClick={item.onToggle}>{item.label}</button>
    ))}
  </div>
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
// UX-C15 — the canonical inspection, mocked at its single map seam.
const mockInspect = jest.fn();
let mockCountWork: Record<string, unknown> = {};
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => mockCountWork }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({
  useMapProductInspection: () => ({ inspectVariant: (id: string) => mockInspect({ type: 'variant', id }), thumbnails: { 'v-a': 'https://cdn.example/a.png' }, modal: null }),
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
  FilterChipGroup: require('../../../../modules/shared/src/ui/FilterChipGroup').FilterChipGroup,
  ProductSearchField: require('../../../../modules/shared/src/ui/ProductSearchField').ProductSearchField,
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
    data: mockStockResponse,
    isLoading: false,
    isError: false,
  }),
}));

const mockBlocked = (n: number, type: string, block: string | null) => ({ order_id: `o-${n}`, external_order_id: String(n), external_order_name: `#${n}`, constraint_type: type, block_type: block, other_blocker_types: [] });
const mockConstrained = jest.fn((..._args: unknown[]) => ({ isLoading: false, isError: false, data: { data: [mockBlocked(1001, 'inventory', null), mockBlocked(1002, 'customer', 'incomplete_address'),
  mockBlocked(1003, 'operational', 'returned_undelivered'), ...[1004, 1005, 1006, 1007].map(n => mockBlocked(n, 'inventory', null))], pagination: { page: 1, limit: 50 } } }));
jest.mock('pages/orders/useConstrainedOrders', () => ({ ...jest.requireActual('pages/orders/useConstrainedOrders'), useConstrainedOrders: (...args: unknown[]) => mockConstrained(...args) }));
jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => ({
    data: mockOrderPoolData,
    isPending: false,
    isError: false,
  }),
}));

jest.mock('pages/wms/useRecoverableShortages', () => ({ useRecoverableShortages: () => ({ data: undefined, failed: false }) }));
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
  mockCountWork = {};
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

const MOCK_ROOT = 'WH-1-ROOT';

function mockZone(location_code: string, type: string, zone_type: string | null, x: number) {
  return {
    location_code,
    type,
    parent_location_code: type === 'warehouse' ? null : MOCK_ROOT,
    barcode: null,
    active: true,
    children_count: 0,
    position_x: x,
    position_y: 1,
    width: type === 'warehouse' ? 20 : 1,
    depth: type === 'warehouse' ? 10 : 0.5,
    orientation: 0,
    rack_levels: 1,
    zone_type,
    last_printed_at: null,
    warehouse_name: type === 'warehouse' ? 'Main' : null,
  };
}

function variantRow(
  id: string, sku: string, onHand: number, available: number, reserved: number
) {
  return {
    lasyncro_variant_id: id,
    sku,
    product_title: `Product ${sku}`,
    variant_title: `Variant ${sku}`,
    on_hand_quantity: onHand,
    available_quantity: available,
    reserved_quantity: reserved,
  };
}

// Legacy positive-only occupancy (unchanged contract) + additive inspection.
const mockOccupancyResponse = {
  occupancy: {
    'A-01': {
      on_hand_quantity: 12,
      variants: [
        { lasyncro_variant_id: 'v-a', sku: 'SKU-A', product_title: 'Product SKU-A', on_hand_quantity: 8 },
        { lasyncro_variant_id: 'v-b', sku: 'SKU-B', product_title: 'Product SKU-B', on_hand_quantity: 4 },
      ],
    },
    'B-01': {
      on_hand_quantity: 6,
      variants: [{ lasyncro_variant_id: 'v-c', sku: 'SKU-C', product_title: 'Product SKU-C', on_hand_quantity: 6 }],
    },
    'P-01': {
      on_hand_quantity: 2,
      variants: [{ lasyncro_variant_id: 'v-f', sku: 'SKU-F', product_title: 'Product SKU-F', on_hand_quantity: 2 }],
    },
    [MOCK_ROOT]: {
      on_hand_quantity: 5,
      variants: [{ lasyncro_variant_id: 'v-g', sku: 'SKU-G', product_title: 'Product SKU-G', on_hand_quantity: 5 }],
    },
  },
  inventoryInspection: {
    // Normal: 12 on hand / 9 available / 3 reserved, two SKUs → Confirmed.
    'A-01': {
      on_hand_quantity: 12, available_quantity: 9, reserved_quantity: 3,
      variants: [variantRow('v-a', 'SKU-A', 8, 5, 3), variantRow('v-b', 'SKU-B', 4, 4, 0)],
    },
    // Fully reserved: on hand 6, available 0, reserved 6.
    'B-01': {
      on_hand_quantity: 6, available_quantity: 0, reserved_quantity: 6,
      variants: [variantRow('v-c', 'SKU-C', 6, 0, 6)],
    },
    // Physically empty: explicit canonical zero row.
    'Z-01': {
      on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0,
      variants: [variantRow('v-d', 'SKU-D', 0, 0, 0)],
    },
    // Phantom AND aggregate zero → Phantom wins by precedence.
    'P-01': {
      on_hand_quantity: 0, available_quantity: 2, reserved_quantity: 0,
      variants: [variantRow('v-e', 'SKU-E', -2, 0, 0), variantRow('v-f', 'SKU-F', 2, 2, 0)],
    },
    // ROOT has canonical truth but is a frame — never an inspection target.
    [MOCK_ROOT]: {
      on_hand_quantity: 5, available_quantity: 5, reserved_quantity: 0,
      variants: [variantRow('v-g', 'SKU-G', 5, 5, 0)],
    },
    // U-01 deliberately absent: no canonical truth record.
  },
};


let mockStockResponse: typeof mockOccupancyResponse;

beforeEach(() => {
  mockStockResponse = JSON.parse(JSON.stringify(mockOccupancyResponse));
  mockFloorZones = [
    mockZone(MOCK_ROOT, 'warehouse', null, 0),
    mockZone('A-01', 'bin', 'pick', 1),
    mockZone('B-01', 'bin', 'storage', 3),
    mockZone('Z-01', 'bin', 'pick', 5),
    mockZone('P-01', 'bin', 'storage', 7),
    mockZone('U-01', 'bin', 'pick', 9),
  ];
  mockProblemTasks = [];
});

const canvas = () => latestCanvasProps() as any;
/** The chips in the map footer, by station. */
const chips = () => [...document.querySelectorAll('[data-live-map-footer] [data-map-notice]')].map(chip => chip.getAttribute('data-map-notice'));
const pulse = (code: string) => canvas().locationPulseByCode[code];
const select = (code: string | null) => act(() => canvas().onSelect(code));
const inspector = (code: string) => screen.findByRole('complementary', { name: `Location ${code}` });
const inspect = async (code: string) => { select(code); return inspector(code); };
/** One figure of the inspector, as shown. */
const fact = (panel: HTMLElement, label: string) => within(panel).getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;

function renderStock() {
  // VC20: one map. Stock is on from the start.
  renderMapContent();
}
// The Filter menu and the legend entry both switch a layer, from the same state.
const layer = (name: string) => screen.getAllByRole('button', { name, exact: true })[0];

function addShelf() {
  mockFloorZones.push(
    mockZone('SHELF-1', 'shelf', 'storage', 10),
    {
      ...mockZone('SHELF-ADDRESS', 'bin', 'storage', 10),
      parent_location_code: 'SHELF-1',
    },
  );
}

describe('Consolidated Overview Stock — transferred Inventory guarantees', () => {
  it('uses signed inspection truth, not legacy occupancy', () => {
    renderStock();
    expect(canvas().occupancy).toBeUndefined();
    expect(canvas().occupancyPresentation).toBe('neutral');
    expect([...canvas().inspectableLocationCodes].sort())
      .toEqual(['A-01', 'B-01', 'P-01', 'U-01', 'Z-01']);
    expect(pulse('U-01').rows).toEqual([{ label: 'Stock', value: 'No stock record' }]);
    expect(pulse(MOCK_ROOT)).toBeUndefined();
  });

  it('keeps hover compact and selection read-only with complete inspected facts', async () => {
    renderStock();

    expect(canvas().selectedLocationCode).toBeNull();
    expect(pulse('A-01').title).toContain('PICK');
    expect(pulse('A-01').rows.map((r: any) => r.label))
      .toEqual(['On hand', 'Available', 'Items']); // MI-D09: variant records are items, not SKUs

    const panel = await inspect('A-01');

    expect(['On hand', 'Available', 'Reserved'].map(label => fact(panel, label))).toEqual(['12 units', '9 units', '3 units']);
    const items = within(within(panel).getByRole('list', { name: 'Contents' })).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual([expect.stringMatching(/SKU SKU-A8.*3 reserved/), expect.stringMatching(/SKU SKU-B4$/)]);

    // UNIFIED-MAP-01: everything recorded stands beside the map, so no card repeats it and nothing leads away.
    expect(pulse('A-01')).toBeUndefined();
    expect(canvas().pinnedAction).toBeUndefined();
    expect(canvas().onZoneClick).toBeUndefined();
    expect(mockNavigate).not.toHaveBeenCalled();

    select('B-01');
    expect(canvas().selectedLocationCode).toBe('B-01');
    expect(pulse('A-01').rows).toHaveLength(3);

    select(null);
    expect(canvas().selectedLocationCode).toBeNull();

    select('A-01');
    act(() => canvas().onPinnedClose());
    expect(canvas().selectedLocationCode).toBeNull();
  });

  it('distinguishes confirmed empty, reserved and signed discrepancies', async () => {
    renderStock();

    expect(await inspect('A-01')).not.toHaveTextContent('Confirmed');

    const reserved = await inspect('B-01');
    expect(canvas().workStateByLocation['B-01']).toBeUndefined();
    expect(canvas().stockByLocation['B-01']).toBe('stocked');
    expect(fact(reserved, 'Available')).toBe('0 units');
    expect(parseInt(fact(reserved, 'Reserved'), 10)).toBeGreaterThan(0);

    expect(fact(await inspect('Z-01'), 'On hand')).toBe('0 units');

    const negative = await inspect('P-01');
    expect(canvas().workStateByLocation['P-01']).toBe('attention');
    expect(within(negative).getByText('SKU SKU-E').closest('li')).toHaveTextContent('-2');
  });

  it('renders every long SKU in the inspector beside the real canvas', async () => {
    mockRealCanvas = true;

    const variants = Array.from({ length: 22 }, (_, n) =>
      variantRow(
        'stress-' + n,
        'LONG-SKU-' + n + '-' + 'X'.repeat(80),
        n === 21 ? -1 : 1,
        n === 21 ? -1 : 1,
        0,
      ),
    );

    mockStockResponse.inventoryInspection['A-01'] = {
      on_hand_quantity: 20,
      available_quantity: 20,
      reserved_quantity: 0,
      variants,
    };

    renderStock();

    expect(pulse('A-01').preview).toHaveLength(3);
    // MI-D10: the compact hover names the product; the SKU is in the pinned detail.
    expect(pulse('A-01').preview[0].label).toBe(`Product ${variants[21].sku} · Variant ${variants[21].sku}`);
    expect(pulse('A-01').previewRemainder).toBe(19);

    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Inspect location A-01' }),
      { key: 'Enter' },
    );

    const panel = await inspector('A-01');
    expect(screen.queryByTestId('isometric-pulse-card')).toBeNull();
    for (const variant of variants) expect(within(panel).getAllByText(`SKU ${variant.sku}`)).toHaveLength(1);
  });

  it('keeps an unknown shelf inspectable without fabricating a total', async () => {
    addShelf();
    mockRealCanvas = true;
    renderStock();

    expect(canvas().inspectableLocationCodes.has('SHELF-1')).toBe(true);
    expect(pulse('SHELF-ADDRESS').rows).toEqual([{ label: 'Stock', value: 'No stock record' }]);

    const target = screen.getByRole('button', {
      name: 'Inspect location SHELF-1',
    });

    hoverAndRest(target);
    expect(screen.getByTestId('isometric-pulse-card'))
      .toHaveAttribute('data-pinned', 'false');

    fireEvent.keyDown(target, { key: 'Enter' });

    const panel = await inspector('SHELF-1');
    expect(fact(panel, 'On hand')).toBe('No stock record');
    expect(fact(panel, 'Locations')).toMatch(/without a stock record/);

    fireEvent.keyDown(target, { key: 'Escape' });
    expect(canvas().selectedLocationCode).toBeNull();
  });

  it('preserves direct and descendant signed stock without double counting', async () => {
    addShelf();

    const inspection = mockStockResponse.inventoryInspection as
      Record<string, typeof mockOccupancyResponse.inventoryInspection['A-01']>;

    inspection['SHELF-1'] = {
      on_hand_quantity: 5, available_quantity: 3, reserved_quantity: 2,
      variants: [variantRow('same', 'SHARED', 5, 3, 2)],
    };

    inspection['SHELF-ADDRESS'] = {
      on_hand_quantity: -2, available_quantity: -3, reserved_quantity: 1,
      variants: [variantRow('same', 'SHARED', -2, -3, 1)],
    };

    renderStock();
    const recorded = JSON.stringify(pulse('SHELF-1').rows);
    expect(recorded).toContain('3');
    const panel = await inspect('SHELF-1');

    expect(canvas().workStateByLocation['SHELF-1']).toBe('attention');

    expect(['On hand', 'Available', 'Reserved'].map(label => fact(panel, label))).toEqual(['3 units', '0 units', '3 units']);
    expect(within(panel).getByRole('button', { name: 'Inspect SHELF-ADDRESS' }).closest('li')).toHaveTextContent('-2');
    expect(within(panel).getAllByText('SKU SHARED')).toHaveLength(1);
  });

  it('does not claim complete parent totals when descendants are unpositioned', async () => {
    mockRealCanvas = true;
    mockFloorZones.push(
      {
        ...mockZone('NESTED-NULL', 'bin', 'pick', 2),
        parent_location_code: 'A-01',
        position_x: null,
        position_y: null,
      },
      {
        ...mockZone('NESTED-POSITIONED', 'bin', 'pick', 4),
        parent_location_code: 'A-01',
      },
      mockZone('INDEPENDENT', 'bin', 'pick', 11),
    );

    renderStock();

    expect(document.querySelector('[data-location-code="NESTED-POSITIONED"]'))
      .not.toBeInTheDocument();
    expect(document.querySelector('[data-location-code="INDEPENDENT"]')!)
      .toBeInTheDocument();

    const panel = await inspect('A-01');
    expect(['On hand', 'Available', 'Reserved'].map(label => fact(panel, label))).toEqual(['12 units recorded', '9 units recorded', '3 units recorded']);
    expect(fact(panel, 'Locations')).toBe('2 · 2 without a stock record');
  });
});


it('counts unknown standalone stock locations without double counting nested addresses', () => {
  addShelf();
  renderStock();

  expect(screen.getByText('1 location without a stock record')).toBeVisible();
  expect(screen.queryByText('2 locations without a stock record')).toBeNull();

  expect(pulse('U-01').rows).toEqual([{ label: 'Stock', value: 'No stock record' }]);
  expect(pulse('SHELF-ADDRESS').rows).toEqual([{ label: 'Stock', value: 'No stock record' }]);

  expect(pulse('Z-01').rows).toContainEqual({
    label: 'On hand',
    value: '0 units',
  });

  fireEvent.click(layer('Stock recorded'));

  // An operational count does not follow the symbol layer.
  expect(screen.getByText('1 location without a stock record')).toBeInTheDocument();
});

// ── SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 closure — MI-D08 in Overview Stock ──
describe('MI-D08 — contextual product search in the Overview Stock perspective', () => {
  const find = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Find product' }), { target: { value } });
  const result = () => screen.getByRole('status', { name: 'Product search result' });

  // UX-C05 (ratified): search is permanently in the toolbar; a meaningful
  // query activates Stock (was: offered in Stock only).
  it('marks stock and discrepancies — never a zero record', () => {
    renderMapContent();
    find('product sku');
    // A-01 in stock, B-01 fully reserved, P-01 negative SKU-E (discrepancy), Z-01 zero record.
    expect([...canvas().searchMatchCodes].sort()).toEqual(['A-01', 'B-01', 'P-01']);
    expect(result()).toHaveTextContent('1 location with stock · 1 fully reserved · 1 negative (discrepancy) · 1 recorded at zero, not marked · 1 location unknown');
  });

  // UX-C14 (ratified): matching items appear once, as the pinned match list.
  it('filters the inspected location contents through the same input', async () => {
    renderStock();
    const panel = await inspect('A-01');
    find('SKU-A');
    expect(within(panel).getAllByText('SKU SKU-A')).toHaveLength(1);
    expect(within(panel).queryByText('SKU SKU-B')).toBeNull();
    expect(panel).toHaveTextContent('1 of 2 items match');
    // Location totals stay the location's truth, not the filtered subset.
    expect(fact(panel, 'On hand')).toBe('12 units');
  });

  it('keeps search, selection and status independent on the canvas', () => {
    renderStock();
    select('P-01');
    find('SKU-F');
    expect([...canvas().searchMatchCodes]).toEqual(['P-01']);
    expect(canvas().selectedLocationCode).toBe('P-01');
    expect(canvas().workStateByLocation['P-01']).toBe('attention');
    expect(canvas().enableHoverFocus).toBe(true);
  });

  // VC20 (ratified): search belongs to the whole map; a layer neither starts nor ends it.
  it('hiding stock keeps the search, its marks and its result', () => {
    renderStock();
    find('SKU-A');
    fireEvent.click(layer('Stock recorded'));
    expect([...canvas().searchMatchCodes]).toEqual(['A-01']);
    expect(screen.getByRole('combobox', { name: 'Find product' })).toHaveValue('SKU-A');
    expect(result()).toBeVisible();
  });
});

// ── SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C05–C06 — one map toolbar ─────────
describe('UX-C05–C06 — product search in the Overview map toolbar', () => {
  const box = () => screen.getByRole('combobox', { name: 'Find product' });
  const find = (value: string) => fireEvent.change(box(), { target: { value } });
  it('VC20: there are no views to choose from; search is always in the toolbar', () => {
    renderMapContent();
    expect(screen.queryByRole('group', { name: 'Map perspective' })).toBeNull();
    for (const p of ['Needs attention', 'Stock', 'Operations', 'Layout']) expect(screen.queryByRole('button', { name: p, exact: true })).toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Map tools' })).toContainElement(box());
  });

  it('a meaningful query marks its locations and changes no layer; a single character does nothing', () => {
    renderMapContent();
    fireEvent.click(layer('In progress'));
    find('S');
    expect(canvas().searchMatchCodes).toBeUndefined();
    find('SKU-A');
    expect([...canvas().searchMatchCodes]).toEqual(['A-01']);
    expect(['Stock recorded', 'Action required', 'In progress'].map(n => layer(n).getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false']);
    find('');
    expect(canvas().searchMatchCodes).toBeUndefined();
  });

  it('VC18: the map needs no sentence to explain it; the legend does, in plain language', () => {
    renderMapContent();
    expect(screen.queryByRole('note')).toBeNull();
    expect(canvas().legend.map((i: { label: string }) => i.label).join(' ')).not.toMatch(/signed|phantom|evidence|sources|operational status/i);
    expect(canvas().legend.map((i: { label: string }) => i.label)).toEqual(expect.arrayContaining(['Stock recorded', '0 units', 'Stock discrepancy']));
  });

  it('keeps a stable toolbar height across perspectives', () => {
    renderMapContent();
    const toolbar = screen.getByRole('toolbar', { name: 'Map tools' });
    expect(toolbar).toHaveAttribute('data-toolbar-height', '44');
  });
});

// ── SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 / C14 / C15 / C17 ───────────────
describe('UX-C12–C17 — map product search, matches and canonical inspection', () => {
  const box = () => screen.getByRole('combobox', { name: 'Find product' });
  const type = (value: string) => { fireEvent.focus(box()); fireEvent.change(box(), { target: { value } }); };
  beforeEach(() => mockInspect.mockClear());

  it('C12: 2+ characters offer compact exact-variant suggestions in map scope', () => {
    renderMapContent();
    type('S');
    expect(screen.queryByRole('listbox', { name: 'Product suggestions' })).toBeNull();
    type('SKU-A');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Product SKU-A');
    expect(options[0]).toHaveTextContent('1 location · 8 on hand');
  });

  it('C14: the selected match location carries local matches; thumbnails and inspection are wired', async () => {
    renderStock();
    const panel = await inspect('A-01');
    type('SKU-A');
    const match = within(panel).getByRole('button', { name: /SKU SKU-A/ });
    expect(match).toHaveTextContent('8');
    expect(match.querySelector('img')).toHaveAttribute('src', 'https://cdn.example/a.png');
    fireEvent.click(match);
    expect(mockInspect).toHaveBeenCalledWith({ type: 'variant', id: 'v-a' });
    mockInspect.mockClear();
    // MAP-01 F03: imagery belongs to the search field and the product inspection, not to the card on the map.
    expect(canvas().productThumbnails).toBeUndefined();
    act(() => canvas().onInspectProduct('v-a'));
    expect(mockInspect).toHaveBeenCalledWith({ type: 'variant', id: 'v-a' });
  });

  it('C15/C17: choosing a suggestion opens the canonical inspection and keeps search, highlight and selection', () => {
    renderStock();
    select('A-01');
    type('SKU-A');
    fireEvent.mouseDown(screen.getAllByRole('option')[0]);
    expect(mockInspect).toHaveBeenCalledWith({ type: 'variant', id: 'v-a' });
    expect(box()).toHaveValue('SKU-A');
    expect([...canvas().searchMatchCodes]).toEqual(['A-01']);
    expect(canvas().selectedLocationCode).toBe('A-01');
  });
});

// MAP-01 V12: the map keeps its place and size when a search or another perspective says more.
it('V12, VC19: search results and perspective notes share one place of fixed height in the toolbar, without a row of their own', () => {
  renderMapContent();
  expect(screen.getByRole('toolbar', { name: 'Map tools' })).toContainElement(screen.getByRole('group', { name: 'Map summary' }));
  const strip = () => screen.getByRole('group', { name: 'Map summary' });
  const rows = () => strip().parentElement!.children.length, height = () => getComputedStyle(strip()).height;
  const before = [rows(), height()];
  expect(before[1]).toMatch(/^\d+px$/);
  fireEvent.change(screen.getByRole('combobox', { name: 'Find product' }), { target: { value: 'product sku' } });
  expect(strip().contains(screen.getByRole('status', { name: 'Product search result' }))).toBe(true);
  expect([rows(), height()]).toEqual(before);
  for (const name of ['Stock recorded', 'Action required', 'In progress']) {
    fireEvent.click(layer(name));
    expect([rows(), height()]).toEqual(before);
  }
});


describe('C5: equivalent locations are inspected alike in every map mode', () => {
  const lay = () => {
    for (const n of [1, 2, 3, 4]) mockFloorZones.push(mockZone(`AISLE-0${n}`, 'lane', 'pick', 20 + n));
    mockFloorZones.push({ ...mockZone('PICK-01', 'bin', 'pick', 21), parent_location_code: 'AISLE-01' },
      { ...mockZone('PICK-02', 'bin', 'pick', 22), parent_location_code: 'AISLE-02' }, mockZone('PACK-01', 'bin', 'pack', 30));
    (mockStockResponse as any).inventoryInspection['PICK-01'] = { on_hand_quantity: 5, available_quantity: 4, reserved_quantity: 1, variants: [] };
  };
  it('Stock: every aisle has a summary; one with only unknown stock says unknown, never zero', () => {
    lay(); renderStock();
    for (const n of [1, 2, 3, 4]) expect(canvas().inspectableLocationCodes.has(`AISLE-0${n}`)).toBe(true);
    expect(pulse('AISLE-01').rows).toEqual(expect.arrayContaining([
      { label: 'Total', value: '5 on hand · 4 available · 1 reserved' }]));
    expect(pulse('AISLE-02').rows).toEqual(expect.arrayContaining([{ label: 'Recorded sum (partial)', value: 'No stock record' }]));
    expect(pulse('AISLE-03').rows).toEqual([{ label: 'Locations', value: 'None assigned' }]);
  });
  it('every placed location can be inspected, and a quiet one carries no status', () => {
    lay(); renderMapContent();
    for (const zone of mockFloorZones.filter(z => z.type !== 'warehouse')) {
      expect(canvas().inspectableLocationCodes.has(zone.location_code)).toBe(true);
      expect(pulse(zone.location_code).rows.length).toBeGreaterThan(0);
    }
    expect(canvas().operationalStateByLocation['AISLE-03']).toBeUndefined();
    expect(canvas().operationalPresentationByLocation['AISLE-03']).toBeUndefined();
  });
  it('a Receive location without a recorded dock quantity never claims that nothing was received', async () => {
    // Received units have no location until they are put away, so an empty answer is not a zero.
    mockFloorZones = [bin('RECEIVE-1', 'receive')]; mockOrderPoolData = { eligible_order_count: 0, summary: { blocked_count: 0 } };
    renderMapContent();
    const said = () => pulse('RECEIVE-1').rows.map((r: any) => `${r.label}: ${r.value}`);
    expect(said().filter((row: string) => /received/i.test(row))).toEqual([]);
    expect(await inspect('RECEIVE-1')).not.toHaveTextContent(/received|waiting here|0 units|none/i);
    cleanup();
    mockLiveActivityData = { ...(mockLiveActivityData as object), receiveAtDock: [{ location_code: 'RECEIVE-1', units: 7 }] };
    renderMapContent();
    expect(said()).toContain('Received here: 7 units');
    expect(within(await inspect('RECEIVE-1')).getByRole('list', { name: 'Waiting here' })).toHaveTextContent('Received here7 units');
  });
  it('labels the work of a stage as the whole warehouse, never as the selected station', async () => {
    lay(); renderMapContent();
    expect(pulse('PACK-01').rows.some((r: any) => /whole warehouse/.test(r.label))).toBe(false);
    const stage = within(within(await inspect('PACK-01')).getByRole('list', { name: 'Waiting here' })).getAllByRole('listitem');
    expect(stage.map(row => row.textContent)).toEqual([expect.stringMatching(/^Awaiting pack, whole warehouse/)]);
  });
});

describe('MAP-01 F02–F04: what a location needs, and where its card leads', () => {
  const due = { state: 'action', label: 'Count due', action: { label: 'Open count →', to: '/warehouse/operations?countTaskId=t1' } };
  beforeEach(() => { mockCountWork = { 'B-01': due }; });

  it('keeps what is recorded apart from what is needed, and leaves an unknown location out of both', () => {
    renderMapContent(); fireEvent.click(layer('Action required'));
    const { stockByLocation: stock, workStateByLocation: work } = canvas();
    expect(stock).toMatchObject({ 'A-01': 'stocked', 'Z-01': 'empty', 'B-01': 'stocked' });
    // VC04, VC20: Stock marks only what is wrong with the record itself.
    expect(work).toEqual({ 'P-01': 'attention' });
    expect(stock['U-01']).toBeUndefined();
    expect(canvas().legend).toContainEqual({ mark: 'attention', label: 'Stock discrepancy' });
  });
  it('a selected location with a due count says so and opens that count', async () => {
    renderMapContent();
    expect(canvas().locationPulseByCode['B-01'].rows).toContainEqual({ label: 'Work here', value: 'Count due', besideTable: true });
    const work = within(await inspect('B-01')).getByRole('group', { name: 'Work at this location' });
    expect(work).toHaveTextContent('Count due');
    fireEvent.click(within(work).getByRole('button', { name: 'Open count →' }));
    expect(mockNavigate).toHaveBeenLastCalledWith('/warehouse/operations?countTaskId=t1');
  });
});

describe('VC20: one map with three layers', () => {
  const names = ['Stock recorded', 'Action required', 'In progress'] as const;
  const combinations = Array.from({ length: 8 }, (_, n) => [Boolean(n & 1), Boolean(n & 2), Boolean(n & 4)] as const);
  const set = (on: readonly boolean[]) => names.forEach((name, i) => { if ((layer(name).getAttribute('aria-pressed') === 'true') !== on[i]) fireEvent.click(layer(name)); });
  const count = (state: string) => ({ state, label: `Count ${state}` });
  beforeEach(() => {
    mockCountWork = { 'B-01': count('action'), 'Z-01': count('progress') };
    mockProblemTasks = [{ status: 'open', problem_bin_location: 'U-01' }];
    mockLiveActivityData = { ...(mockLiveActivityData as object), stowPressure: { by_location: [{ location_code: 'A-01', pending_units: 4 }] } };
  });

  it('starts with every layer on: stock, obligations and work under way are on the map together', () => {
    renderMapContent();
    expect(names.map(n => layer(n).getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true']);
    expect(canvas().stockByLocation).toMatchObject({ 'A-01': 'stocked', 'B-01': 'stocked', 'Z-01': 'empty' });
    // Unknown stock stays unknown, also beside a problem.
    expect(canvas().stockByLocation['U-01']).toBeUndefined();
    expect(canvas().workStateByLocation).toEqual({ 'B-01': 'action', 'Z-01': 'progress', 'P-01': 'attention', 'U-01': 'attention' });
    expect(canvas().operationalPresentationByLocation['A-01'].primaryBadge.label).toBe('4 to stow');
    expect(canvas().stations).toBeUndefined();
    expect(chips()).toEqual(expect.arrayContaining(['blocked', 'pool']));
  });

  it.each(combinations)('stock %s, action %s, progress %s: draws exactly those layers', (stock, action, progress) => {
    renderMapContent(); set([stock, action, progress]);
    expect(names.map(n => layer(n).getAttribute('aria-pressed'))).toEqual([stock, action, progress].map(String));
    const { stockByLocation, hideStock, workStateByLocation, operationalPresentationByLocation, legend } = canvas();
    expect(!hideStock).toBe(stock);
    // Stock truth and discrepancies do not follow the layer: only the cardboard symbols do.
    expect(stockByLocation).toMatchObject({ 'A-01': 'stocked', 'Z-01': 'empty' });
    expect(workStateByLocation).toEqual({ ...(action ? { 'B-01': 'action', 'U-01': 'attention' } : {}), ...(progress ? { 'Z-01': 'progress' } : {}), 'P-01': 'attention' });
    expect(chips().includes('shipped')).toBe(progress);
    expect(chips().includes('pool')).toBe(progress);
    expect(canvas().reservedStations).toEqual([]);
    expect(chips().includes('blocked')).toBe(action);
    expect(Object.keys(operationalPresentationByLocation)).toEqual(progress ? ['A-01'] : []);
    // A layer's entry stays while its layer is off, so that it can be switched back on; the discrepancy never leaves.
    expect(legend.map((i: any) => i.label)).toEqual(['0 units', 'Stock discrepancy', ...(action ? ['Needs attention'] : []),
      'Stock recorded', 'Action required', 'In progress']);
  });

  it('shows the next mark of a location when the layer of the more urgent one is off', () => {
    mockCountWork = { 'P-01': count('action'), 'U-01': count('progress') };
    renderMapContent();
    expect(canvas().workStateByLocation).toMatchObject({ 'P-01': 'attention', 'U-01': 'attention' });
    fireEvent.click(layer('Stock recorded'));
    expect(canvas().workStateByLocation).toEqual({ 'P-01': 'attention', 'U-01': 'attention' });
    fireEvent.click(layer('Action required'));
    expect(canvas().workStateByLocation).toEqual({ 'P-01': 'attention', 'U-01': 'progress' });
  });

  it('a layer changes neither the selection, nor what is said of a location, nor where it leads', async () => {
    renderMapContent(); const panel = await inspect('U-01');
    const said = () => [canvas().selectedLocationCode, JSON.stringify(canvas().locationPulseByCode), panel.textContent, [...canvas().inspectableLocationCodes].join()];
    const before = said();
    expect(before[2]).toContain('Open Problem Center →');
    for (const on of combinations) { set(on); expect(said()).toEqual(before); }
    const pool = () => document.querySelector('[data-live-map-footer] [data-map-notice="pool"]');
    set([true, true, true]); fireEvent.click(pool()!);
    fireEvent.click(layer('In progress')); fireEvent.click(layer('In progress'));
    expect(pool()).toHaveAttribute('aria-pressed', 'true');
  });

  it('the camera, the floor and the controls stay where they are in all eight combinations, and the controls work by keyboard', () => {
    mockRealCanvas = true; renderMapContent();
    const floor = () => [document.querySelector('svg g[transform]')!.getAttribute('transform'),
      ...[...document.querySelectorAll('[data-structure]')].map(e => e.getAttribute('data-location-code'))].join();
    const before = floor();
    for (const on of combinations) {
      set(on);
      expect(floor()).toBe(before);
      expect(names.every(n => layer(n).tagName === 'BUTTON' && !layer(n).hasAttribute('disabled'))).toBe(true);
    }
    set([false, false, false]);
    expect(document.querySelector('[data-work]:not([data-work="P-01"]), [data-station], [data-stock-bin]:not([data-stock-bin="legend"])')).toBeNull();
    // The discrepancy stays on the map with every layer off.
    expect(document.querySelector('[data-work="P-01"][data-work-state="attention"]')).not.toBeNull();
    expect(screen.queryByRole('list', { name: 'Map legend' })?.textContent ?? '').not.toMatch(/needs attention/i);
    expect(screen.getByRole('button', { name: 'Inspect location A-01' })).toBeInTheDocument();
  });
});

describe('Owner refinement: a quieter legend, and one place for details outside the floor', () => {
  it('the legend has neither the word Legend nor an entry for unconfirmed stock, which stays unknown on the map', () => {
    mockRealCanvas = true; renderMapContent();
    const legend = document.querySelector('[data-map-legend]')!;
    expect(legend.textContent).not.toMatch(/legend|unconfirmed/i);
    expect(screen.queryByRole('button', { name: 'Explanations' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Inspect location U-01' })).toHaveAttribute('aria-description', expect.stringMatching(/no stock record/i));
  });
  it('blocked orders are a chip in the map footer, and a selection is inspected beside the map, not on it', async () => {
    mockRealCanvas = true; renderMapContent();
    const zone = document.querySelector('[data-map-zone]')!, notice = screen.getByRole('button', { name: '6 blocked orders' });
    expect(document.querySelector('[data-live-map-footer]')).toContainElement(notice);
    expect(screen.queryByText(/Select a location on the map/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Map details' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inspect location A-01' }), { key: 'Enter' });
    const panel = await inspector('A-01');
    expect(panel).toHaveTextContent('Product SKU-A');
    expect(screen.queryByTestId('isometric-pulse-card')).toBeNull();
    expect(zone).not.toHaveTextContent('Product SKU-A');
    fireEvent.click(within(panel).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('complementary')).toBeNull();
  });
  it('blocked orders open a short list that leads to order flow', () => {
    mockRealCanvas = true; renderMapContent();
    const notice = screen.getByRole('button', { name: '6 blocked orders' });
    fireEvent.click(notice);
    const list = screen.getByRole('region', { name: 'Blocked orders' });
    expect(document.querySelector('[data-map-zone]')).not.toContainElement(list);
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(['#1001Not enough stock to fulfill', '#1002Shipping address incomplete', '#1004Not enough stock to fulfill', '#1005Not enough stock to fulfill', '#1006Not enough stock to fulfill']);
    expect(list).not.toHaveTextContent('#1003');
    expect(screen.queryByTestId('isometric-pulse-card')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: 'Open order flow →' }));
    expect(mockNavigate).toHaveBeenCalledWith('/orders/flow?lane=blocked');
    fireEvent.click(notice);
    expect(screen.queryByRole('region', { name: 'Blocked orders' })).toBeNull();
  });
  it('a blocked order goes by its Shopify number, else its Shopify id, never by a laSyncro id', () => {
    mockRealCanvas = true;
    const rows = [{ ...mockBlocked(1001, 'inventory', null) }, { ...mockBlocked(5550002, 'inventory', null), external_order_name: null }, { ...mockBlocked(3, 'inventory', null), external_order_name: null, external_order_id: null }];
    const usual = mockConstrained.getMockImplementation()!;
    mockConstrained.mockImplementation(() => ({ isLoading: false, isError: false, data: { data: rows as any, pagination: { page: 1, limit: 50 } } }));
    try {
      renderMapContent(); fireEvent.click(screen.getByRole('button', { name: '3 blocked orders' }));
      const list = screen.getByRole('region', { name: 'Blocked orders' });
      expect(within(list).getAllByRole('listitem').map(li => li.firstElementChild!.textContent)).toEqual(['#1001', '5550002', 'No Shopify number']);
      expect(list.innerHTML).not.toContain('o-');
    } finally { mockConstrained.mockImplementation(usual); }
  });
  it('the Order Pool stands beside the blocked orders, in the colour of its stage, and lists what can be released', () => {
    mockRealCanvas = true;
    mockOrderPoolData = { eligible_order_count: 6, summary: { blocked_count: 2 }, orders: [1, 2, 3, 4, 5, 6].map(n => ({ lasyncro_order_id: `ls-${n}`, external_order_id: String(9000 + n), external_order_name: n === 2 ? null : `#200${n}`, unit_count: n })) };
    renderMapContent();
    const zone = document.querySelector('[data-map-zone]')!, pool = screen.getByRole('button', { name: 'Order Pool · 6 ready' }), blocked = screen.getByRole('button', { name: '6 blocked orders' });
    expect(document.querySelector('[data-live-map-footer]')).toContainElement(pool);
    expect(zone).not.toContainElement(pool);
    expect(document.querySelector('[data-station="pool"]')).toBeNull();
    expect(pool.parentElement).toBe(blocked.parentElement);
    expect(pool).toHaveAttribute('data-notice-tone', 'progress');
    expect(blocked).toHaveAttribute('data-notice-tone', 'critical');
    fireEvent.click(pool);
    const list = screen.getByRole('region', { name: 'Order Pool' });
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(['#20011 unit', '90022 units', '#20033 units', '#20044 units', '#20055 units']);
    expect(list.innerHTML).not.toContain('ls-');
    fireEvent.click(blocked);
    expect(screen.queryByRole('region', { name: 'Order Pool' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Blocked orders' })).toBeInTheDocument();
    fireEvent.click(pool);
    fireEvent.click(within(screen.getByRole('region', { name: 'Order Pool' })).getByRole('button', { name: 'Open order flow →' }));
    expect(mockNavigate).toHaveBeenCalledWith('/orders/flow?lane=pool');
    fireEvent.click(layer('In progress'));
    expect(screen.queryByRole('button', { name: 'Order Pool · 6 ready' })).toBeNull();
    expect(screen.queryByTestId('isometric-pulse-card')).toBeNull();
    expect(blocked).toBeInTheDocument();
  });
  it('an empty Order Pool keeps its chip at zero, without a station', () => {
    mockRealCanvas = true; mockOrderPoolData = { eligible_order_count: 0, summary: { blocked_count: 2 }, orders: [] }; renderMapContent();
    expect(screen.getByRole('button', { name: 'Order Pool · 0 ready' })).toBeInTheDocument();
    expect(document.querySelector('[data-station="pool"]')).toBeNull();
    expect(screen.getByRole('button', { name: '6 blocked orders' })).toBeInTheDocument();
  });
  describe('the number of blocked orders and the list are the same orders', () => {
    const returned = (n: number) => mockBlocked(n, 'operational', 'returned_undelivered');
    const held = (count: number) => Array.from({ length: count }, (_, i) => mockBlocked(2001 + i, 'inventory', null));
    const usual = mockConstrained.getMockImplementation()!;
    // blocked_count of the order pool is left at a different number on purpose: it leaves out batched orders and counts returned parcels.
    const show = (rows: unknown[], blockedCount: number) => {
      mockRealCanvas = true;
      mockOrderPoolData = { eligible_order_count: 0, summary: { blocked_count: blockedCount }, orders: [] };
      mockConstrained.mockImplementation(() => ({ isLoading: false, isError: false, data: { data: rows as any, pagination: { page: 1, limit: 100 } } }));
      renderMapContent();
    };
    const notice = () => screen.queryByRole('button', { name: /blocked order/i });
    const listed = () => { fireEvent.click(notice()!); return within(screen.getByRole('region', { name: 'Blocked orders' })).getAllByRole('listitem').map(li => li.firstElementChild!.textContent); };
    afterEach(() => { mockConstrained.mockImplementation(usual); });

    it('counts batched and unbatched orders alike, and lists the orders it counts', () => {
      show(held(3), 1);
      expect(notice()).toHaveTextContent('3 blocked orders');
      expect(listed()).toEqual(['#2001', '#2002', '#2003']);
    });
    it('shows blocked orders that are all in a batch already', () => {
      show(held(2), 0);
      expect(notice()).toHaveTextContent('2 blocked orders');
      expect(listed()).toEqual(['#2001', '#2002']);
      expect(mockOverviewModuleFT2.mock.calls.at(-1)![0].operationalWarningState).toBe('warning');
    });
    it('an order that only a returned parcel holds is in neither', () => {
      show([returned(1)], 1);
      expect(notice()).toHaveTextContent('0 blocked orders');
    });
    it('an order that a returned parcel and something else hold is in both', () => {
      show([{ ...returned(1), other_blocker_types: ['inventory'] }, returned(2)], 2);
      expect(notice()).toHaveTextContent('1 blocked order');
      expect(listed()).toEqual(['#1']);
    });
    it('says zero when no order is blocked', () => {
      show([], 0);
      expect(notice()).toHaveTextContent('0 blocked orders');
    });
    it('counts every order it knows of, not the five it lists', () => {
      show(held(7), 0);
      expect(notice()).toHaveTextContent('7 blocked orders');
      expect(listed()).toHaveLength(5);
    });
    // The endpoint returns one row per open decision, so one order can come back several times.
    const repeated = (unique: number, rowCount: number) => Array.from({ length: rowCount }, (_, i) => mockBlocked(2001 + (i % unique), 'inventory', null));
    it('counts and lists each order once, in the order received, however many rows it has', () => {
      show(repeated(4, 7), 0);
      expect(notice()).toHaveTextContent('4 blocked orders');
      expect(listed()).toEqual(['#2001', '#2002', '#2003', '#2004']);
    });
    it('repeated rows never use up a place in the list', () => {
      show([mockBlocked(2001, 'inventory', null), ...held(7)], 0);
      expect(notice()).toHaveTextContent('7 blocked orders');
      expect(listed()).toEqual(['#2001', '#2002', '#2003', '#2004', '#2005']);
    });
    it('a repeated order with a returned parcel and another blocker counts once', () => {
      const mixed = { ...returned(1), other_blocker_types: ['inventory'] };
      show([mixed, mixed, returned(2)], 0);
      expect(notice()).toHaveTextContent('1 blocked order');
      expect(listed()).toEqual(['#1']);
    });
    // Whether orders may be missing depends on the rows received, never on how many orders are left of them.
    it.each([
      ['100 orders', () => held(100), '100+ blocked orders'],
      ['63 orders', () => repeated(63, 100), '63+ blocked orders'],
      ['99 orders and a returned parcel', () => [...held(99), returned(1)], '99+ blocked orders'],
    ])('a full answer with %s gives a minimum, never a total', (_name, rows, text) => {
      show(rows(), 0);
      expect(notice()!.textContent).toBe(text);
      expect(listed()).toHaveLength(5);
    });
    it('99 rows are not a full answer', () => {
      show(held(99), 0);
      expect(notice()!.textContent).toBe('99 blocked orders');
    });
    it('a full answer without a single order to count says that the total is unavailable, never zero', () => {
      show(Array.from({ length: 100 }, (_, i) => returned(i + 1)), 0);
      expect(notice()!.textContent).toBe('Blocked orders · Unavailable');
      expect(mockOverviewModuleFT2.mock.calls.at(-1)![0].operationalWarningState).toBe('unknown');
      fireEvent.click(notice()!);
      const list = screen.getByRole('region', { name: 'Blocked orders' });
      expect(list).toHaveTextContent('Blocked orders · Unavailable');
      expect(within(list).getByRole('button', { name: 'Open order flow →' })).toBeInTheDocument();
      fireEvent.click(layer('Action required'));
      expect(notice()).toBeNull();
    });
    it('asks for blocked orders only when this viewer may read the order pool', () => {
      show(held(3), 3);
      expect(mockConstrained).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
      cleanup(); mockOrderPoolData = undefined; renderMapContent();
      expect(mockConstrained).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
      expect(notice()).toBeNull();
    });
  });
  it('with their layer off, only the blocked chip leaves the corner', () => {
    mockRealCanvas = true; mockOrderPoolData = { eligible_order_count: 0, summary: { blocked_count: 2 }, orders: [] }; renderMapContent();
    fireEvent.click(screen.getByRole('button', { name: '6 blocked orders' }));
    fireEvent.click(layer('Action required'));
    expect(screen.queryByRole('button', { name: /blocked order/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Order Pool · 0 ready' })).toBeInTheDocument();
  });
});

describe('MAP-02 10.6: names on the Overview map appear when they help', () => {
  const names = () => [...document.querySelectorAll('[data-map-labels] text')].map(t => t.textContent!).filter(t => /^(A-01|B-01|PACK-01|AISLE-01)$/.test(t)).sort();
  const place = (code: string) => document.querySelector(`[data-location-code="${code}"]`)!;
  beforeEach(() => {
    mockRealCanvas = true;
    mockFloorZones.push(mockZone('AISLE-01', 'lane', 'pick', 20), mockZone('PACK-01', 'bin', 'pack', 30));
  });
  it('shows no name of a location by default', () => { renderStock(); expect(names()).toEqual([]); });
  it.each(['B-01', 'PACK-01'])('names only %s while it is pointed at', code => {
    renderStock();
    fireEvent.mouseEnter(place(code));
    expect(names()).toEqual([code]);
    fireEvent.mouseLeave(place(code));
    expect(names()).toEqual([]);
  });
  it('keeps the names of the stages beside the floor, which are not locations', () => {
    renderStock();
    expect(document.body).toHaveTextContent('Order Pool');
  });
  it('"Show labels" is off at first, shows every name, and is remembered', () => {
    localStorage.clear();
    renderStock();
    fireEvent.click(screen.getByRole('button', { name: 'Show labels', pressed: false }));
    expect(names()).toEqual(['A-01', 'AISLE-01', 'B-01', 'PACK-01']);
    cleanup();
    renderStock();
    expect(screen.getByRole('button', { name: 'Show labels', pressed: true })).toBeInTheDocument();
    expect(names()).toHaveLength(4);
    localStorage.clear();
  });
});

describe('MAP-05: the camera fits the physical warehouse, whatever the order work counts', () => {
  const view = (ready: number, packed: number, shipped: number) => {
    mockRealCanvas = true;
    mockOrderPoolData = { eligible_order_count: ready, summary: { blocked_count: 0 } };
    mockLiveActivityData = { ...(mockLiveActivityData as object), packedNotShipped: packed, shippedToday: shipped };
    renderMapContent();
    const seen = {
      camera: document.querySelector('svg g[transform]')!.getAttribute('transform'),
      structures: [...document.querySelectorAll('[data-structure]')].map(e => e.getAttribute('data-location-code')),
      stations: document.querySelectorAll('[data-station]').length,
      chips: chips(),
    };
    cleanup();
    return seen;
  };

  it('keeps one view and draws no stage at zero and at positive counts', () => {
    const zero = view(0, 0, 0), busy = view(6, 3, 5);
    expect(busy.camera).toBe(zero.camera);
    expect(busy.structures).toEqual(zero.structures);
    expect([zero.stations, busy.stations]).toEqual([0, 0]);
    // What a station used to show stands in the footer: a count of packed orders only when there are some.
    expect(zero.chips).not.toContain('staged');
    expect(busy.chips).toEqual(expect.arrayContaining(['pool', 'staged', 'shipped']));
  });
});
