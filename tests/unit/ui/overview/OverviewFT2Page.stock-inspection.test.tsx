import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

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
  <div>{props.mapContent as React.ReactNode}</div>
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
const pulse = (code: string) => canvas().locationPulseByCode[code];
const select = (code: string | null) => act(() => canvas().onSelect(code));

function renderStock() {
  renderMapContent();
  fireEvent.click(screen.getByRole('button', { name: 'Stock', exact: true }));
}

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
      .toEqual(['A-01', 'B-01', 'P-01', 'Z-01']);
    expect(pulse('U-01')).toBeUndefined();
    expect(pulse(MOCK_ROOT)).toBeUndefined();
  });

  it('keeps hover compact and selection read-only with complete pinned facts', () => {
    renderStock();

    expect(canvas().selectedLocationCode).toBeNull();
    expect(pulse('A-01').title).toContain('PICK');
    expect(pulse('A-01').rows.map((r: any) => r.label))
      .toEqual(['On hand', 'Available', 'Items']); // MI-D09: variant records are items, not SKUs

    select('A-01');

    expect(pulse('A-01').rows).toEqual(expect.arrayContaining([
      { label: 'On hand', value: '12 units' },
      { label: 'Available', value: '9 units' },
      { label: 'Reserved', value: '3 units' },
      expect.objectContaining({ label: 'Product SKU-A · Variant SKU-A · SKU SKU-A', value: '8 · 5 · 3' }),
      expect.objectContaining({ label: 'Product SKU-B · Variant SKU-B · SKU SKU-B', value: '4 · 4 · 0' }),
    ]));

    expect(canvas().pinnedAction).toBeNull();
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

  it('distinguishes confirmed empty, reserved and signed discrepancies', () => {
    renderStock();

    select('A-01');
    expect(JSON.stringify(pulse('A-01').rows)).not.toContain('Confirmed');

    select('B-01');
    expect(canvas().operationalPresentationByLocation['B-01'].state)
      .toBe('neutral');
    expect(pulse('B-01').rows).toContainEqual(
      expect.objectContaining({ value: 'Fully reserved' }),
    );

    select('Z-01');
    expect(pulse('Z-01').rows).toContainEqual(
      { label: 'On hand', value: '0 units' },
    );

    select('P-01');
    expect(canvas().operationalPresentationByLocation['P-01'].state)
      .toBe('critical');
    expect(pulse('P-01').rows).toContainEqual(
      expect.objectContaining({ label: 'Product SKU-E · Variant SKU-E · SKU SKU-E', value: '-2 · 0 · 0' }), // MI-D09
    );
  });

  it('renders every long SKU through the real pinned canvas', () => {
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

    const card = screen.getByTestId('isometric-pulse-card');
    expect(card).toHaveAttribute('data-pinned', 'true');

    for (const variant of variants) {
      expect(card.textContent).toContain(variant.sku);
      expect(pulse('A-01').rows.filter(
        (row: any) => row.label === `Product ${variant.sku} · Variant ${variant.sku} · SKU ${variant.sku}`,
      )).toHaveLength(1);
    }
  });

  it('keeps an unknown shelf inspectable without fabricating a total', () => {
    addShelf();
    mockRealCanvas = true;
    renderStock();

    expect(canvas().inspectableLocationCodes.has('SHELF-1')).toBe(true);
    expect(pulse('SHELF-ADDRESS')).toBeUndefined();

    const target = screen.getByRole('button', {
      name: 'Inspect location SHELF-1',
    });

    fireEvent.mouseEnter(target);
    expect(screen.getByTestId('isometric-pulse-card'))
      .toHaveAttribute('data-pinned', 'false');

    fireEvent.keyDown(target, { key: 'Enter' });

    expect(screen.getByTestId('isometric-pulse-card'))
      .toHaveAttribute('data-pinned', 'true');
    expect(pulse('SHELF-1').rows).toEqual(expect.arrayContaining([
      { label: 'Recorded sum (partial)', value: 'Unknown' },
      { label: 'Coverage', value: '2 locations unknown' },
    ]));

    expect(canvas().pinnedAction).toBeNull();

    fireEvent.keyDown(target, { key: 'Escape' });
    expect(canvas().selectedLocationCode).toBeNull();
  });

  it('preserves direct and descendant signed stock without double counting', () => {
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
    select('SHELF-1');

    expect(canvas().operationalPresentationByLocation['SHELF-1'].state)
      .toBe('critical');

    const rows = pulse('SHELF-1').rows;

    expect(rows).toEqual(expect.arrayContaining([
      { label: 'Total', value: '3 on hand · 0 available · 3 reserved' },
      expect.objectContaining({ label: 'SHELF-ADDRESS', tone: 'critical' }),
      expect.objectContaining({
        label: expect.stringContaining('SHARED'),
        value: expect.stringContaining('-2'),
        tone: 'critical',
      }),
    ]));

    expect(rows.filter((row: any) => row.label === 'Product SHARED · Variant SHARED · SKU SHARED'))
      .toHaveLength(1);
  });

  it('does not claim complete parent totals when descendants are unpositioned', () => {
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

    expect(screen.queryByText('NESTED-POSITIONED', { selector: 'text' }))
      .not.toBeInTheDocument();
    expect(screen.getByText('INDEPENDENT', { selector: 'text' }))
      .toBeInTheDocument();

    select('A-01');

    expect(pulse('A-01').rows).toEqual(expect.arrayContaining([
      {
        label: 'Recorded sum (partial)',
        value: '12 on hand · 9 available · 3 reserved',
      },
      { label: 'Coverage', value: '2 locations unknown' },
    ]));
  });
});


it('counts unknown standalone stock locations without double counting nested addresses', () => {
  addShelf();
  renderStock();

  expect(screen.getByText('1 location · stock unknown')).toBeVisible();
  expect(screen.queryByText('2 locations · stock unknown')).toBeNull();

  expect(pulse('U-01')).toBeUndefined();
  expect(pulse('SHELF-ADDRESS')).toBeUndefined();

  expect(pulse('Z-01').rows).toContainEqual({
    label: 'On hand',
    value: '0 units',
  });

  fireEvent.click(screen.getByRole('button', { name: 'Layout', exact: true }));

  expect(screen.queryByText('1 location · stock unknown')).toBeNull();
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
  it('filters the pinned location contents through the same input', () => {
    renderStock();
    select('A-01');
    find('SKU-A');
    expect(pulse('A-01').matches.map((m: any) => m.variantId)).toEqual(['v-a']);
    const labels = pulse('A-01').rows.map((r: any) => r.label);
    expect(labels).not.toContain('Product SKU-A · Variant SKU-A · SKU SKU-A');
    expect(labels).not.toContain('Product SKU-B · Variant SKU-B · SKU SKU-B');
    expect(pulse('A-01').rows).toContainEqual({ label: 'Search', value: '1 of 2 items match', tone: 'muted' });
    // Location totals stay the location's truth, not the filtered subset.
    expect(pulse('A-01').rows).toEqual(expect.arrayContaining([{ label: 'On hand', value: '12 units' }]));
  });

  it('keeps search, selection and status independent on the canvas', () => {
    renderStock();
    select('P-01');
    find('SKU-F');
    expect([...canvas().searchMatchCodes]).toEqual(['P-01']);
    expect(canvas().selectedLocationCode).toBe('P-01');
    expect(canvas().operationalPresentationByLocation['P-01'].state).toBe('critical');
    expect(canvas().enableHoverFocus).toBe(true);
  });

  // UX-C05 (ratified): manually leaving Stock CLEARS the search; the input
  // itself stays available (was: the input disappeared).
  it('leaving Stock drops the search from the map', () => {
    renderStock();
    find('SKU-A');
    fireEvent.click(screen.getByRole('button', { name: 'Operations', exact: true }));
    expect(canvas().searchMatchCodes).toBeUndefined();
    expect(screen.getByRole('combobox', { name: 'Find product' })).toHaveValue('');
  });
});

// ── SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C05–C06 — one map toolbar ─────────
describe('UX-C05–C06 — product search in the Overview map toolbar', () => {
  const box = () => screen.getByRole('combobox', { name: 'Find product' });
  const find = (value: string) => fireEvent.change(box(), { target: { value } });
  const pressed = (name: string) => screen.getByRole('button', { name, exact: true }).getAttribute('aria-pressed');

  it('is available in all four perspectives inside one toolbar; Needs attention stays the default', () => {
    renderMapContent();
    expect(pressed('Needs attention')).toBe('true');
    const toolbar = screen.getByRole('toolbar', { name: 'Map tools' });
    for (const p of ['Needs attention', 'Stock', 'Operations', 'Layout']) {
      fireEvent.click(screen.getByRole('button', { name: p, exact: true }));
      expect(toolbar).toContainElement(box());
      expect(toolbar).toContainElement(screen.getByRole('button', { name: p, exact: true }));
    }
  });

  it('a meaningful query activates Stock; a single character does not', () => {
    renderMapContent();
    find('S');
    expect(pressed('Needs attention')).toBe('true');
    find('SKU-A');
    expect(pressed('Stock')).toBe('true');
    expect([...canvas().searchMatchCodes]).toEqual(['A-01']);
  });

  it('clearing the search stays in Stock', () => {
    renderMapContent();
    fireEvent.click(screen.getByRole('button', { name: 'Layout', exact: true }));
    find('SKU-A');
    expect(pressed('Stock')).toBe('true');
    find('');
    expect(pressed('Stock')).toBe('true');
    expect(canvas().searchMatchCodes).toBeUndefined();
  });

  it('manually switching perspective clears the active search', () => {
    renderMapContent();
    find('SKU-A');
    fireEvent.click(screen.getByRole('button', { name: 'Needs attention', exact: true }));
    expect(box()).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Stock', exact: true }));
    expect(canvas().searchMatchCodes).toBeUndefined();
  });

  it('UX-C10: perspective notes are plain language, without technical jargon', () => {
    renderMapContent();
    for (const p of ['Needs attention', 'Stock', 'Operations']) {
      fireEvent.click(screen.getByRole('button', { name: p, exact: true }));
      expect(screen.getByRole('note')).not.toHaveTextContent(/signed|phantom|evidence|sources|discrepancy|operational status/i);
      // UX-C11: one short line.
      expect((screen.getByRole('note').textContent ?? '').length).toBeLessThanOrEqual(70);
    }
    // UX-C11: Layout needs no explanation.
    fireEvent.click(screen.getByRole('button', { name: 'Layout', exact: true }));
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stock', exact: true }));
    expect(screen.getByRole('note')).toHaveTextContent(/below zero/);
    expect(screen.getByRole('note')).toHaveTextContent(/unknown/i);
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

  it('C14: the selected match location carries local matches; thumbnails and inspection are wired', () => {
    renderStock();
    select('A-01');
    type('SKU-A');
    expect(pulse('A-01').matches).toEqual([expect.objectContaining({ variantId: 'v-a', quantity: '8 on hand · 5 available' })]);
    expect(canvas().productThumbnails).toEqual({ 'v-a': 'https://cdn.example/a.png' });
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
