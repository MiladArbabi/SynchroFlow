/**
 * Architecture B — RED contract only. Real page, module and MemoryRouter.
 * Data hooks and unrelated app chrome are stubbed; child canvas markers prove
 * which existing surface the module mounts, without retesting editor internals
 * or testing renderer internals. No proposed mode/Console props are invented.
 *
 * CanvasEditor root/readiness/selection/deletion contracts remain in their
 * existing suites. Visual dominance, compact controls and full app-level Ops
 * Console composition require manual certification after implementation.
 */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FloorPlanningPage from 'pages/ft2-pages/FloorPlanningPage';
import { ConfigProvider } from 'contexts/ConfigContext';
import useConfig from 'hooks/useConfig';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { IsometricCanvasProps } from '../../../../modules/shared/src/ui/IsometricCanvas';

// Same complete zone shape as CanvasEditor.warehouseRoot.test.tsx; no reusable
// helper exists there. One root and one placed stock location suffice here.
let mockRealCanvas = false;
let mockS4GridState: Record<string, unknown> | undefined;
const mockS4GridRetry = jest.fn();
let mockS4OccupancyState: Record<string, unknown> | undefined;
const mockS4OccupancyRetry = jest.fn();
const mockStock: WarehouseZone = {
  location_code: 'STOCK-RED-01', type: 'bin', parent_location_code: 'ROOT-RED-01',
  barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 2, orientation: 0,
  rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null,
};
const mockRoot: WarehouseZone = {
  ...mockStock, location_code: 'ROOT-RED-01', type: 'warehouse',
  parent_location_code: null, children_count: 1, zone_type: null,
  position_x: 0, position_y: 0, width: 10, depth: 5,
};

const mockNestedZones: WarehouseZone[] = [
  { ...mockStock, location_code: 'NESTED-NULL', parent_location_code: mockStock.location_code, position_x: null, position_y: null },
  { ...mockStock, location_code: 'NESTED-POSITIONED', parent_location_code: mockStock.location_code, position_x: 4 },
  { ...mockStock, location_code: 'INDEPENDENT', position_x: 6 },
  { ...mockStock, location_code: 'UNPLACED', position_x: null, position_y: null },
];
beforeEach(() => { mockRealCanvas = false; mockS4GridState = undefined; mockS4OccupancyState = undefined; mockS4OccupancyRetry.mockClear(); });

const mockFloorPlanningModule = jest.fn();
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => ({}) }));
jest.mock('pages/problem-center/useProblemCenter', () => ({ useProblemCenter: () => ({ data: undefined }) }));
jest.mock('@lasyncro/floor-planning', () => {
  // Resolve directly to current source, not a potentially stale package dist.
  const Actual = jest.requireActual('../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2').default;
  // Records props (UX-C15 wiring) and renders the real module unchanged.
  return { FloorPlanningModuleFT2: (p: any) => { mockFloorPlanningModule(p); return require('react').createElement(Actual, p); } };
}, { virtual: true });

jest.mock('@lasyncro/shared/ui', () => ({
  MetricGrid: jest.requireActual('../../../../modules/shared/src/ui/MetricGrid').MetricGrid,
  ModuleErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModuleLoadingSkeleton: () => <div>Loading floor planning</div>,
  WarehouseGrid: () => <div data-testid="warehouse-grid" />,
  ProductSearchField: require('../../../../modules/shared/src/ui/ProductSearchField').ProductSearchField,
  IsometricCanvas: (props: IsometricCanvasProps) => mockRealCanvas ? require('react').createElement(require('../../../../modules/shared/src/ui/IsometricCanvas').IsometricCanvas, props) : (
    <div data-testid="inspection-workspace">
      <button onClick={() => props.onSelect?.('STOCK-RED-01')}>Select stock location</button>
    </div>
  ),
}));
jest.mock('../../../../modules/floor-planning/src/ui/components/CanvasEditor', () => ({
  CanvasEditor: () => <div data-testid="layout-authoring" />,
  ZONE_COLORS: {}, ZONE_STROKE: {},
}));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));
// UX-C15 — the canonical product inspection, mocked at its single map seam.
const mockInspectProduct = jest.fn();
jest.mock('components/OpsConsole/useMapProductInspection', () => ({
  useMapProductInspection: () => ({ inspectVariant: (id: string) => mockInspectProduct({ type: 'variant', id }), thumbnails: { 'v-1': 'https://cdn.example/1.png' }, modal: null }),
}));
// Every capability allowed: plan differences are proven in commercial-access/floor-planning-plan-access.
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true, reason: 'ALLOWED' }) }) }));
jest.mock('components/CommercialGate', () => ({
  CommercialGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: false, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('hooks/useActivationChecklist', () => ({
  useActivationChecklist: () => ({ minimumMappingReady: true }),
}));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn() }));
jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: () => ({
    data: {
      zones: [mockRoot, mockStock, ...(mockRealCanvas ? mockNestedZones : [])],
      product_barcodes: [{
        lasyncro_variant_id: 'variant-red-01', sku: 'SKU-RED-01',
        product_title: 'Synthetic product', variant_title: null,
        barcode: 'SYNTHETIC-BARCODE', lasyncro_barcode: null,
      }],
    },
    isLoading: false, isError: false, refetch: jest.fn(),
  }),
}));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGrid: () => mockS4GridState ?? ({ data: { locations: [mockRoot, mockStock, ...(mockRealCanvas ? mockNestedZones : [])] }, isLoading: false }),
  useWarehouseGridOccupancy: () => mockS4OccupancyState ?? ({ data: { occupancy: {}, inventoryInspection: {
    'STOCK-RED-01': { on_hand_quantity: -2, available_quantity: 0, reserved_quantity: 0, variants: [] },
  } } }),
}));
jest.mock('pages/floor-planning/useBinLog', () => ({
  useBinLog: () => ({ data: { events: [] }, isLoading: false }),
}));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useZoneManagement', () => {
  const mutation = () => ({ mutateAsync: jest.fn() });
  return {
    useCreateZone: mutation, useDeleteZone: mutation, useDeleteZones: mutation, useSetZonesActive: mutation,
    useDuplicateZones: mutation, useUpdateZone: mutation, useUpdateZonePositions: mutation, useUpdateLayoutGroup: mutation,
    useUpdateProductBarcode: mutation, usePrintBarcode: mutation,
    useBatchPrintBarcodes: mutation, usePrintProductBarcode: mutation,
    useBatchPrintProductBarcodes: mutation,
  };
});

// Test driver uses the existing canonical action, as the app-level trigger does.
// It is outside FloorPlanningPage and supplies no new module public props.
function ConsoleDriver() {
  const { state, dispatch } = useConfig();
  return <>
    <output data-testid="ops-console-state">{String(state.isOpsConsoleOpen)}</output>
    <button onClick={() => dispatch({ type: 'SET_OPS_CONSOLE', payload: true })}>
      Open shared Ops Console
    </button>
  </>;
}

function renderPage(route = '/floor-planning') {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={[route]}>
        <ConsoleDriver />
        <FloorPlanningPage />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

// The selected code legitimately renders more than once (the always-mounted
// bin-log drawer header repeats it), and the rail has no test boundary.
// Identify the rail semantically: nearest container holding both the selected
// code and its contextual location-label action.
function selectedLocationSurface(code: string): HTMLElement {
  let node: HTMLElement | null = screen.getByText(/print (?:bin|location) label/i);
  while (node && within(node).queryAllByText(code).length === 0) node = node.parentElement;
  if (!node) throw new Error(`No surface holds both ${code} and a location-label action`);
  return node;
}

describe('Floor Planning — canonical spatial workspace (RED contract)', () => {
  it('defaults to inspection with an explicit Edit layout action, without authoring', () => {
    renderPage();
    expect(screen.getByTestId('inspection-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('layout-authoring')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Edit layout$/i })).toBeVisible();
  });

  it('enters the existing CanvasEditor through Edit layout and returns through Done editing', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^Edit layout$/i }));
    expect(screen.getByTestId('layout-authoring')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Done editing$/i }));
    expect(screen.getByTestId('inspection-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('layout-authoring')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Edit layout$/i })).toBeVisible();
  });

  it('preserves the legacy setup/canvas deep link as edit mode with an exit to inspection', () => {
    renderPage('/floor-planning?tab=setup&view=canvas');
    expect(screen.getByTestId('layout-authoring')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Done editing$/i }));
    expect(screen.getByTestId('inspection-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('layout-authoring')).not.toBeInTheDocument();
  });

  it('retires permanent Map, Setup and Barcodes tab navigation', () => {
    renderPage();
    // Counts may appear in tab names. Target actual accessible navigation,
    // rather than headings, prose or the unrelated warehouse-level tab bar.
    expect(screen.queryAllByRole('tab', { name: /^(Map|Setup|Barcodes)\b/i })).toHaveLength(0);
  });

  it('does not expose product barcode management even through the former products subtab', () => {
    renderPage('/floor-planning?tab=barcodes&subTab=products');
    // Contractual product-management controls/columns, not incidental prose.
    expect(screen.queryByRole('columnheader', { name: /^Supplier\s*Barcode$/i })).not.toBeInTheDocument();
    expect(screen.queryByText('SKU-RED-01')).not.toBeInTheDocument();
    // A vacuous blank route must not satisfy removal of the former surface.
    expect(screen.getByTestId('inspection-workspace')).toBeInTheDocument();
  });

  it('keeps a contextual location-label action represented when a location is selected', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Select stock location' }));
    expect(screen.getAllByText('STOCK-RED-01').length).toBeGreaterThan(0);
    // Presence only: PDF delivery and editor label behavior belong to existing
    // barcode suites. Do not prescribe a new callback or print implementation.
    expect(screen.getByText(/print (?:bin|location) label/i)).toBeVisible();
  });

  it('withdraws the selected-location rail for shared Ops Console while retaining inspection', () => {
    renderPage();
    expect(screen.getByTestId('ops-console-state')).toHaveTextContent('false');
    fireEvent.click(screen.getByRole('button', { name: 'Select stock location' }));
    const rail = selectedLocationSurface('STOCK-RED-01');
    expect(rail).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open shared Ops Console' }));
    expect(screen.getByTestId('ops-console-state')).toHaveTextContent('true');
    expect(screen.getByTestId('inspection-workspace')).toBeInTheDocument();
    // Rail withdrawn: captured surface unmounted, and no remounted equivalent.
    expect(rail).not.toBeInTheDocument();
    expect(screen.queryByText(/print (?:bin|location) label/i)).not.toBeInTheDocument();
  });
});

it('passes canonical signed occupancy from the page query into the location Inspector', () => {
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'Select stock location' }));
  expect(screen.getAllByText('-2 units')[0]).toBeVisible();
  expect(screen.getByText('Stock discrepancy', { selector: '[role="status"]' })).toBeVisible();
});

it('S1 renders nested positions through the actual Floor Planning page and preserves location labels and inspection', () => {
  mockRealCanvas = true;
  renderPage();
  expect(document.querySelector('[data-location-code="NESTED-POSITIONED"]')).not.toBeInTheDocument();
  expect(document.querySelector('[data-location-code="INDEPENDENT"]')!).toBeInTheDocument();
  expect(screen.getByText('1 location not placed on the floor')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Locations & labels' })).toBeVisible();
  fireEvent.click(document.querySelector('[data-location-code="STOCK-RED-01"]')!);
  expect(screen.getAllByText('-2 units recorded')[0]).toBeVisible();
  expect(screen.getByRole('button', { name: /^Edit layout$/i })).toBeVisible();
});


it('S4 exposes a cached occupancy refresh failure while preserving selection and retries stock', () => {
  mockS4OccupancyState = { data: { occupancy: {}, inventoryInspection: {
    'STOCK-RED-01': { on_hand_quantity: -2, available_quantity: -3, reserved_quantity: 1, variants: [] },
  } }, isError: true, refetch: mockS4OccupancyRetry };
  renderPage();
  // UX-C09 (ratified): one plain-language notice with one Refresh action.
  expect(screen.getByText('Stock levels may be out of date.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Select stock location' }));
  expect(screen.getAllByText('-2 units')[0]).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(mockS4OccupancyRetry).toHaveBeenCalledTimes(1);
  expect(mockS4GridRetry).not.toHaveBeenCalled();
});
it('S4 stock loading never claims empty inventory', () => {
  mockS4OccupancyState = { data: undefined, isLoading: true, isError: false };
  renderPage();
  expect(screen.getByText('Updating stock levels…')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  expect(screen.queryByText(/0 out of stock/)).not.toBeInTheDocument();
});


it('S4 reports a failed location-list request without hiding known layout geometry', () => {
  mockRealCanvas = true;
  mockS4GridState = { data: undefined, isLoading: false, isError: true, refetch: mockS4GridRetry };
  renderPage();
  expect(screen.getByRole('status', { name: 'Map data' })).toHaveTextContent("Couldn't load the location list.");
  expect(document.querySelector('[data-location-code="STOCK-RED-01"]')!).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(mockS4GridRetry).toHaveBeenCalledTimes(1);
});


it('UX-C15 Floor Planning opens the same canonical product inspection and supplies thumbnails', () => {
  renderPage();
  const props = mockFloorPlanningModule.mock.calls.at(-1)![0] as any;
  expect(props.productThumbnails).toEqual({ 'v-1': 'https://cdn.example/1.png' });
  props.onInspectProduct('v-1');
  expect(mockInspectProduct).toHaveBeenCalledWith({ type: 'variant', id: 'v-1' });
});
