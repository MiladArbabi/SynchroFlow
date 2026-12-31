// UNIFIED-MAP-01: Overview is the one warehouse map. Real page, real Overview module, real inspector, filter and print
// panel; only the canvas drawing, the network hooks and the plan are stood in for.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockCanvas: Record<string, any> = {};
let mockSearch = '';
let mockRole = 'owner';
let mockDenied: string[] = [];
let mockResolved = true;
let mockConsoleOpen = false;
let mockCompact = false;
let mockPulse: any;
let mockLive: any;
let mockPool: any;
let mockProblems: any[] = [];
let mockModulesQuery: any;
const mockNavigate = jest.fn();
const mockSetSearch = jest.fn();
const mockLayout = jest.fn();
const mockLog = jest.fn();
const mockStats = jest.fn();
const mockPrintOne = jest.fn(async (_code: string) => new Blob());
const mockUpdate = jest.fn(async (_input: unknown) => ({}));
const mockSetActive = jest.fn(async (_input: unknown) => ({}));
const mockPrintBatch = jest.fn(async (_input: unknown) => new Blob());

jest.mock('jsbarcode', () => jest.fn());
jest.mock('@mui/material/useMediaQuery', () => ({ __esModule: true, default: () => mockCompact }));
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useSearchParams: () => [new URLSearchParams(mockSearch), mockSetSearch],
}));
jest.mock('@lasyncro/overview', () => ({ OverviewModuleFT2: jest.requireActual('../../../../modules/overview/src/ui/pages/OverviewModuleFT2').default }), { virtual: true });
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'),
  IsometricCanvas: (props: Record<string, any>) => { mockCanvas = props; return <div data-testid="map" />; },
}));
jest.mock('analytics/useUiEvents', () => ({ useUiEvents: () => ({ emit: jest.fn() }) }), { virtual: true });
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: mockResolved, decide: (id: string) => ({ allowed: !mockDenied.includes(id), requiredTier: 'growth' }) }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole, first_name: 'Sam' }, isLoading: false }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ displayCurrency: 'USD' }) }));
jest.mock('hooks/useConfig', () => ({ __esModule: true,
   default: () => ({ state: { isOpsConsoleOpen: mockConsoleOpen } }) }));
jest.mock('hooks/useActivationChecklist', () => ({ FIRST_ENTRY_COUNT_KEY: 'count', useActivationChecklist: () => ({ firstEntry: false, externalLocationMapped: true }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({ useMapProductInspection: () => ({ inspectVariant: jest.fn(), thumbnails: {}, modal: null }) }));
jest.mock('pages/overview/useOverviewModulesFt2Snapshot', () => ({ useOverviewModulesFt2Snapshot: () => mockModulesQuery ?? { isPending: false, isError: false, data: { orders: null, products: null, customers: null, pulse: mockPulse } } }));
jest.mock('pages/trust/useTrustFt2Snapshot', () => ({ useTrustFt2Snapshot: () => ({ data: null }) }));
jest.mock('pages/overview/useMorningBriefSnapshot', () => ({ useMorningBriefSnapshot: () => ({ data: null, isPending: false, isError: false, refreshMorningBrief: jest.fn() }) }));
jest.mock('pages/floor-planning/useFloorPlanning', () => ({ useFloorPlanning: (enabled: boolean) => { mockLayout(enabled); return { data: enabled ? { zones: mockZones } : undefined, isLoading: false, isError: false, refetch: jest.fn() }; } }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => ({ data: { occupancy: {}, inventoryInspection: mockStock }, isLoading: false, isError: false }) }));
jest.mock('pages/floor-planning/useBinLog', () => ({ useBinLog: (code?: string) => { mockLog(code); return { data: code ? { events: [{ id: 'e', movement_type: 'pick_scan', quantity_delta: -2, event_at: new Date().toISOString(), operator_name: 'Ida', sku: 'SKU-1' }] } : undefined, isLoading: false, isError: false }; } }));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: (code?: string) => { mockStats(code); return { data: code ? { location_code: code, picks_7d: 12, last_pick_at: null, reorder_in_days: 4 } : undefined }; } }));
jest.mock('pages/floor-planning/useZoneManagement', () => ({
  usePrintBarcode: () => ({ mutateAsync: mockPrintOne }), useBatchPrintBarcodes: () => ({ mutateAsync: mockPrintBatch }),
  useUpdateZone: () => ({ mutateAsync: mockUpdate }), useSetZonesActive: () => ({ mutateAsync: mockSetActive }), useDeleteZone: () => ({ mutateAsync: jest.fn() }), useDeleteZones: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('utils/qzPrint', () => ({ printViaQz: async () => ({ status: 'dispatched', printerName: 'Zebra' }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { post: async () => ({ data: { formats: {} } }) } }));
jest.mock('pages/orders/useConstrainedOrders', () => ({ ...jest.requireActual('pages/orders/useConstrainedOrders'), useConstrainedOrders: () => ({ data: { data: [], pagination: { page: 1, limit: 100 } }, isLoading: false, isError: false }) }));
jest.mock('pages/wms/useOrderPool', () => ({ useOrderPool: () => mockPool }));
jest.mock('pages/wms/useWmsLiveActivity', () => ({ useWmsLiveActivity: () => mockLive }));
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => ({}) }));
jest.mock('pages/problem-center/useProblemCenter', () => ({ useProblemCenter: () => ({ data: { tasks: mockProblems }, isLoading: false, isError: false }) }));
jest.mock('pages/orders/AddressResolutionSessionModal', () => ({ AddressResolutionSessionModal: () => null }));
jest.mock('pages/orders/useAddressResolutionOrders', () => ({ useAddressResolutionOrders: () => ({ candidates: [], isLoading: false, isError: false }), useInvalidateAddressResolutionOrders: () => jest.fn() }));

import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

const zone = (location_code: string, extra: Record<string, unknown> = {}) => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', active: true, barcode: null, last_printed_at: null, position_x: 1, position_y: 1, width: 1, depth: 1, zone_type: 'pick', rack_level: null, ...extra,
});
const mockZones = [
  zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null }),
  zone('A-1', { last_printed_at: '2026-12-01T10:00:00Z' }), zone('B-1'), zone('C-1'),
  zone('A-1-L1', { parent_location_code: 'C-1', position_x: null, position_y: null, rack_level: 1 }),
  zone('PACK-1', { zone_type: 'pack' }), zone('OLD-1', { active: false }),
];
const variant = (quantity: number) => ({ lasyncro_variant_id: 'v1', product_title: 'Mug', variant_title: 'Blue', sku: 'SKU-1', on_hand_quantity: quantity, available_quantity: quantity, reserved_quantity: 0, committed_quantity: 0 });
const held = (quantity: number) => ({ on_hand_quantity: quantity, available_quantity: quantity, reserved_quantity: 0, committed_quantity: 0, variants: quantity ? [variant(quantity)] : [] });
const mockStock: Record<string, unknown> = { 'A-1': held(2), 'B-1': held(0), 'A-1-L1': held(9) };
const live = (extra: Record<string, unknown> = {}) => ({ data: { pickerPositions: [], activeBatches: [], stowPressure: { by_location: [] }, receiveAtDock: [], awaitingPackUnits: 0, shippedToday: 0, packedNotShipped: 0, staleThresholdMinutes: 15 }, isLoading: false, isError: false, ...extra });
const LIVE_CAPABILITIES = ['overview.live_map', 'warehouse.live_map'];

beforeEach(() => {
  jest.clearAllMocks();
  mockSearch = ''; mockRole = 'owner'; mockDenied = []; mockResolved = true; mockConsoleOpen = false; mockCompact = false; mockProblems = []; mockModulesQuery = undefined;
  mockPulse = { blockedOrderCount: 0, blockedRevenue: 0, inventoryWaitingCount: 0, inventoryBlockedRevenue: 0, pastSlaCount: 0, pastSlaRevenue: 0 };
  mockLive = live();
  mockPool = { data: { eligible_order_count: 0, orders: [], summary: { ready_for_release_count: 0 } }, isPending: false, isError: false };
});
const show = () => render(<OverviewPageFT2 />);
const select = (code: string | null) => act(async () => { mockCanvas.onSelect(code); });
const inspector = (code: string) => screen.findByRole('complementary', { name: `Location ${code}` });
const pulse = () => screen.queryByRole('region', { name: 'Operations pulse' });
const group = (name: string) => within(pulse()!).getByRole('group', { name });

describe('one active context beside the map', () => {
  it('shows the Pulse, then the selected location instead of it, then the Pulse again', async () => {
    show();
    expect(pulse()).toBeInTheDocument();
    await select('A-1');
    expect(await inspector('A-1')).toHaveTextContent('Blue');
    expect(pulse()).not.toBeInTheDocument();
    // The card on the map is gone, the highlight and the hover cards of other locations stay.
    expect(mockCanvas.selectedLocationCode).toBe('A-1');
    expect(mockCanvas.locationPulseByCode['A-1']).toBeUndefined();
    expect(mockCanvas.locationPulseByCode['B-1']).toBeDefined();
    expect(mockCanvas.inspectableLocationCodes.has('A-1')).toBe(true);
    expect(mockCanvas.pinnedAction).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(pulse()).toBeInTheDocument();
    expect(mockCanvas.selectedLocationCode).toBeNull();
  });

  it('printing has a window of its own, and closing it leaves the location where it was', async () => {
    show();
    await select('A-1'); await inspector('A-1');
    fireEvent.click(screen.getByRole('button', { name: 'Locations & labels' }));
    expect(await screen.findByRole('dialog', { name: 'Locations & labels' })).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    // The page behind is out of reach.
    expect(screen.queryByRole('complementary', { name: 'Location A-1' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close locations and labels' }));
    expect(await inspector('A-1')).toBeInTheDocument();
  });

  it('the Ops Console is alone, and the location is back when it closes', async () => {
    const view = show();
    await select('A-1'); await inspector('A-1');
    mockConsoleOpen = true; view.rerender(<OverviewPageFT2 />);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(pulse()).not.toBeInTheDocument();
    mockConsoleOpen = false; view.rerender(<OverviewPageFT2 />);
    expect(await inspector('A-1')).toBeInTheDocument();
  });

  it('on a phone the location opens in one dialog that Escape closes', async () => {
    mockCompact = true; show();
    await select('A-1');
    const dialog = await screen.findByRole('dialog', { name: 'Location A-1' });
    expect(await within(dialog).findByText('Mug · Blue')).toBeInTheDocument();
    expect(screen.getAllByRole('complementary', { hidden: true })).toHaveLength(1);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('location inspection', () => {
  it('has stock, picks, work, last print and history on a plan with everything', async () => {
    mockProblems = [{ status: 'open', problem_bin_location: 'A-1' }];
    show(); await select('A-1');
    const panel = await inspector('A-1');
    expect(within(panel).getByText('On hand')).toBeInTheDocument();
    expect(within(panel).getByText('Picks · 7d').parentElement).toHaveTextContent('12');
    // Release D slice 2 (L6): the date is when a label was generated; nobody confirms the printing.
    expect(within(panel).getByText('Label: Reprint · last generated 1 Dec 2026')).toBeInTheDocument();
    expect(panel).not.toHaveTextContent(/last printed/i);
    fireEvent.click(within(panel).getByRole('button', { name: /Open Problem Center/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/problem-center');
    expect(mockLog).not.toHaveBeenCalledWith('A-1');
    fireEvent.click(within(panel).getByRole('button', { name: 'See logs' }));
    expect(await screen.findByText('Ida')).toBeInTheDocument();
    expect(mockLog).toHaveBeenLastCalledWith('A-1');
    fireEvent.click(screen.getByRole('button', { name: 'Back to location' }));
    expect(screen.getByText('On hand')).toBeInTheDocument();
  });

  it('opens the exact level from the rack that holds it', async () => {
    show(); await select('C-1');
    fireEvent.click(within(await inspector('C-1')).getByRole('button', { name: /A-1-L1/ }));
    expect(await inspector('A-1-L1')).toHaveTextContent('9');
    expect(mockCanvas.selectedLocationCode).toBe('A-1-L1');
  });

  it('shows and requests no picks below Growth and no history on Basic', async () => {
    mockDenied = [...LIVE_CAPABILITIES, 'warehouse.floor_advanced'];
    show(); await select('A-1');
    const panel = await inspector('A-1');
    expect(within(panel).queryByText('Picks · 7d')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'See logs' })).not.toBeInTheDocument();
    expect(mockStats.mock.calls.every(([code]) => code === undefined)).toBe(true);
    expect(mockLog.mock.calls.every(([code]) => code === undefined)).toBe(true);
  });

  it('says unknown stock is unavailable instead of zero', async () => {
    show(); await select('PACK-1');
    expect(within(await inspector('PACK-1')).getByText('On hand').parentElement).toHaveTextContent('No stock record');
  });
});

describe('filters', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
  it('low stock and empty bins mark exact recorded quantities, unknown is neither', () => {
    show(); open();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Low stock/ }));
    expect(mockCanvas.focusedBins).toEqual(['A-1']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Empty bins/ }));
    expect(mockCanvas.focusedBins).toEqual(['B-1']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Clear filters/ }));
    expect(mockCanvas.focusedBins).toBeUndefined();
  });
  it('a zone type leaves the map and unclassified locations stay', () => {
    show(); open();
    fireEvent.click(screen.getByRole('menuitem', { name: /Pack zone/ }));
    expect(mockCanvas.filteredCodes.has('PACK-1')).toBe(false);
    expect(mockCanvas.filteredCodes.has('A-1')).toBe(true);
    expect(mockCanvas.filteredCodes.has('ROOT')).toBe(true);
  });
});

describe('Locations & labels', () => {
  const openWindow = async () => { fireEvent.click(screen.getByRole('button', { name: 'Locations & labels' })); return screen.findByRole('dialog', { name: 'Locations & labels' }); };
  const pick = (panel: HTMLElement, address: string) => fireEvent.click(within(panel).getByRole('checkbox', { name: `Select ${address}` }));
  it('prints one location from the inspector: the window opens with that location ready', async () => {
    show(); await select('A-1');
    fireEvent.click(within(await inspector('A-1')).getByRole('button', { name: 'Print location label' }));
    const panel = await screen.findByRole('dialog', { name: 'Locations & labels' });
    const print = await within(panel).findByRole('button', { name: 'Print 1 label' });
    await waitFor(() => expect(print).toBeEnabled());
    fireEvent.click(print);
    // This path, and not the sheet, records when the location was last printed.
    await waitFor(() => expect(mockPrintOne).toHaveBeenCalledWith('A-1'));
    expect(mockPrintBatch).not.toHaveBeenCalled();
    // Closing returns to the same location.
    fireEvent.click(within(panel).getByRole('button', { name: 'Close locations and labels' }));
    expect(await inspector('A-1')).toBeInTheDocument();
  });
  it('opened from the map it has no location chosen, also while one is inspected', async () => {
    show(); await select('B-1'); await inspector('B-1');
    const panel = await openWindow();
    expect(within(panel).queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    expect(within(panel).getByRole('button', { name: 'Preview labels' })).toBeDisabled();
    expect(within(panel).queryByRole('checkbox', { name: 'Select ROOT' })).not.toBeInTheDocument();
  });
  it('shows one sheet at a time, and starts again at the first when the format changes', async () => {
    show(); const panel = await openWindow();
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Select all shown locations' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Preview 5 labels' }));
    const shown = () => within(panel).getAllByTestId(/^print-label-/).map((label) => label.getAttribute('data-testid'));
    expect(shown()).toHaveLength(5);
    fireEvent.click(within(panel).getByRole('radio', { name: /Zebra/ }));
    expect(shown()).toEqual(['print-label-A-1']);
    expect(panel).toHaveTextContent('Sheet 1 of 5');
    expect(within(panel).getByRole('button', { name: 'Previous sheet' })).toBeDisabled();
    fireEvent.click(within(panel).getByRole('button', { name: 'Next sheet' }));
    expect(shown()).toEqual(['print-label-A-1-L1']);
    expect(within(panel).getByRole('status', { name: 'Labels to print' })).toHaveTextContent('5 labels · 5 sheets · Zebra 4×6 thermal');
    fireEvent.click(within(panel).getByRole('radio', { name: /Avery 5160/ }));
    expect(shown()).toHaveLength(5);
  });
  it('all locations: every active one is printed, never the root or an inactive one', async () => {
    show(); const panel = await openWindow();
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Select all shown locations' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Preview 5 labels' }));
    const print = await within(panel).findByRole('button', { name: 'Print 5 labels' });
    await waitFor(() => expect(print).toBeEnabled());
    fireEvent.click(print);
    await waitFor(() => expect(mockPrintBatch).toHaveBeenCalledWith({ locationCodes: ['A-1', 'A-1-L1', 'B-1', 'C-1', 'PACK-1'], formatId: 'avery-5160' }));
  });
  it('chooses a zone or single locations', async () => {
    show(); const panel = await openWindow(), count = () => within(panel).getByRole('status', { name: 'Selection' });
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Zone' }), { target: { value: 'pack' } });
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Select all shown locations' }));
    expect(count()).toHaveTextContent('1 selected');
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Zone' }), { target: { value: 'all' } });
    pick(panel, 'B-1');
    expect(count()).toHaveTextContent('2 selected');
  });
  it.each([[[], true], [['warehouse.floor_advanced'], false]])('changing several at once follows the plan (denied: %j)', async (denied, bulk) => {
    mockDenied = denied as string[]; show(); const panel = await openWindow();
    pick(panel, 'A-1'); pick(panel, 'B-1');
    expect(within(panel).queryByRole('button', { name: 'Deactivate' }) != null).toBe(bulk);
  });
  it('shows a location on the map, and places or adds one in the 2D editor', async () => {
    show(); let panel = await openWindow();
    fireEvent.click(within(panel).getByRole('button', { name: 'Actions for B-1' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show on map' }));
    expect(await inspector('B-1')).toBeInTheDocument();
    panel = await openWindow();
    fireEvent.click(within(panel).getByRole('button', { name: 'Add location' }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/floor-planning?tab=setup&view=canvas&from=overview');
  });
});

describe('editing, links and roles', () => {
  it('opens the editor directly with the selected location and a way back', async () => {
    show(); await select('A-1'); await inspector('A-1');
    fireEvent.click(screen.getByRole('button', { name: /Edit floor map/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/floor-planning?tab=setup&view=canvas&from=overview&location=A-1');
  });
  it('a location link selects that location once', async () => {
    mockSearch = 'location=A-1-L1'; show();
    expect(await inspector('A-1-L1')).toBeInTheDocument();
    expect(mockSetSearch).toHaveBeenCalled();
  });
  it('P6-A: a link to another location replaces the one that is inspected', async () => {
    const view = show(); await select('A-1'); await inspector('A-1');
    mockSearch = 'location=B-1'; view.rerender(<OverviewPageFT2 />);
    expect(await inspector('B-1')).toBeInTheDocument();
    expect(mockCanvas.selectedLocationCode).toBe('B-1');
  });
  it('P6-A: a link selects nothing for an unknown location, a plan without the map, or an operator', () => {
    mockSearch = 'location=NOT-HERE'; const first = show();
    expect(mockCanvas.selectedLocationCode).toBeNull(); first.unmount();
    mockSearch = 'location=A-1'; mockDenied = ['warehouse.floor_planning']; const second = show();
    expect(screen.queryByRole('complementary', { name: /^Location / })).not.toBeInTheDocument(); second.unmount();
    mockDenied = []; mockRole = 'operator'; show();
    expect(screen.queryByRole('complementary', { name: /^Location / })).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
  // C1 replaces the redirect to Floor Planning: the details open here, with the placement stated.
  it('C1: without a drawn floor a link shows the details and says that the location is not on the map', async () => {
    const placed = mockZones.map(z => ({ x: z.position_x, y: z.position_y }));
    mockZones.forEach(z => Object.assign(z, { position_x: null, position_y: null }));
    try {
      mockSearch = 'location=A-1'; show();
      expect(await inspector('A-1')).toHaveTextContent('Not placed on the map');
      expect(screen.getByRole('complementary', { name: 'Location A-1' })).toHaveTextContent('Blue');
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(screen.queryByTestId('map')).not.toBeInTheDocument();
    } finally { mockZones.forEach((z, i) => Object.assign(z, { position_x: placed[i].x, position_y: placed[i].y })); }
  });
  it('C1: says for a linked location whether it is placed and active, also for a level through its rack', async () => {
    mockZones.push(zone('LOOSE', { position_x: null, position_y: null }), zone('LOOSE-L1', { parent_location_code: 'LOOSE', position_x: null, position_y: null, rack_level: 1 }), zone('OFF', { active: false, position_x: null, position_y: null }), zone('B-1-L2', { active: false, parent_location_code: 'B-1', position_x: null, position_y: null, rack_level: 2 }));
    try {
      for (const [code, says] of [['LOOSE', 'Not placed on the map'], ['LOOSE-L1', 'Not placed on the map'], ['OFF', 'Inactive, not placed on the map'], ['OLD-1', 'Inactive, not shown on the map'], ['B-1-L2', 'Inactive, not shown on the map']]) {
        mockSearch = `location=${code}`; const view = show();
        expect(within(await inspector(code)).getByRole('status', { name: 'Placement' })).toHaveTextContent(says);
        view.unmount();
      }
      mockSearch = 'location=A-1-L1'; show();
      expect(within(await inspector('A-1-L1')).queryByRole('status', { name: 'Placement' })).not.toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    } finally { mockZones.splice(-4); }
  });
  it('C1: a link brings back the rack of the level where a filter hides it, and nothing else', async () => {
    const view = show(); fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Pick zone/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bins' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(mockCanvas.filteredCodes.has('C-1')).toBe(false);
    expect(mockCanvas.showBins).toBe(false);
    mockSearch = 'location=A-1-L1'; view.rerender(<OverviewPageFT2 />);
    await inspector('A-1-L1');
    expect(mockCanvas.filteredCodes.has('A-1-L1')).toBe(true);
    expect(mockCanvas.filteredCodes.has('C-1')).toBe(true);
    expect(mockCanvas.filteredCodes.has('B-1')).toBe(false);
    expect(mockCanvas.showBins).toBe(true);
  });
  // C2, M2 of CA-12: a link to a location that is on no map opens its details and changes nothing on the map.
  it.each([['an inactive rack with a saved place', 'OLD-1'], ['an inactive level', 'C-1-L2'], ['a location without a place', 'LOOSE']])('C2: a link to %s leaves layers and filters as they were set', async (_name, code) => {
    mockZones.push(zone('C-1-L2', { active: false, parent_location_code: 'C-1', position_x: null, position_y: null, rack_level: 2 }), zone('LOOSE', { position_x: null, position_y: null }));
    try {
      const view = show(); fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Pick zone/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Bins' }));
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      mockSearch = `location=${code}`; view.rerender(<OverviewPageFT2 />);
      await inspector(code);
      expect(mockCanvas.showBins).toBe(false);
      for (const drawn of ['A-1', 'B-1', 'C-1']) expect(mockCanvas.filteredCodes.has(drawn)).toBe(false);
    } finally { mockZones.splice(-2); }
  });
  it.each([['shelf', 'S-1', 'showFloor', 'showBins'], ['bin', 'C-1', 'showBins', 'showFloor']])('C3: a link to a level on a %s shows the layer and parent that draw it, and no other', async (type, host, needed, other) => {
    if (type === 'shelf') mockZones.push(zone('S-1', { type: 'shelf', rack_levels: 3 }));
    mockZones.push(zone(`${host}-L2`, { parent_location_code: host, position_x: null, position_y: null, rack_level: 2 }));
    try {
      const view = show(); fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Pick zone/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Bins' })); fireEvent.click(screen.getByRole('menuitem', { name: /^Floor/ }));
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      expect([mockCanvas.showBins, mockCanvas.showFloor]).toEqual([false, false]);
      mockSearch = `location=${host}-L2`; view.rerender(<OverviewPageFT2 />);
      await inspector(`${host}-L2`);
      expect(mockCanvas[needed]).toBe(true); expect(mockCanvas[other]).toBe(false);
      expect(mockCanvas.filteredCodes.has(host)).toBe(true); expect(mockCanvas.filteredCodes.has('B-1')).toBe(false);
    } finally { mockZones.splice(type === 'shelf' ? -2 : -1); }
  });
  it('a product link marks the locations with available stock of it', () => {
    mockSearch = 'variantId=v1'; show();
    expect([...mockCanvas.searchMatchCodes].sort()).toEqual(['A-1', 'A-1-L1']);
  });
  it('an operator asks for no layout and gets no management action', () => {
    mockRole = 'operator'; show();
    expect(mockLayout.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
    expect(screen.queryByRole('button', { name: /Edit floor map|Locations & labels/ })).not.toBeInTheDocument();
  });
});

describe('the Pulse says only what is known', () => {
  it('a verified zero is clear', () => {
    show();
    for (const name of ['Needs action', 'Inbound', 'Inventory integrity']) expect(group(name)).toHaveTextContent('Clear');
    expect(group('Fulfillment')).toHaveTextContent('Orders ready to release0');
  });
  it('below Growth live figures are named as not included, without a zero or Clear', () => {
    mockDenied = LIVE_CAPABILITIES; mockLive = { data: undefined, isError: false }; mockPool = { data: undefined, isPending: true, isError: false };
    show();
    for (const name of ['Fulfillment', 'Inbound']) { expect(group(name)).toHaveTextContent('Included from Growth'); expect(group(name)).not.toHaveTextContent(/Clear|\d/); }
    expect(group('Needs action')).toHaveTextContent('Clear');
  });
  it('a failed or missing source is not available, also with no order snapshot', () => {
    mockLive = { data: undefined, isError: true }; mockPool = { data: undefined, isPending: false, isError: true };
    mockPulse = { blockedOrderCount: 0, blockedRevenue: null, inventoryWaitingCount: 0, inventoryBlockedRevenue: null, pastSlaCount: 0, pastSlaRevenue: 0, topBlockingType: null, atRiskRevenue: null };
    show();
    for (const name of ['Needs action', 'Fulfillment', 'Inbound', 'Inventory integrity']) { expect(group(name)).toHaveTextContent('Not available'); expect(group(name)).not.toHaveTextContent('Clear'); }
  });
  it('figures from before a failed refresh are marked, and a zero among them is not clear', () => {
    mockLive = live({ isError: true }); mockPool = { ...mockPool, isError: true };
    show();
    expect(group('Inbound')).toHaveTextContent('Last loaded'); expect(group('Inbound')).not.toHaveTextContent('Clear');
    expect(group('Fulfillment')).toHaveTextContent('Last loaded');
  });
  it('names the scope of the blocked orders', () => {
    show();
    expect(pulse()).toHaveTextContent('Blocked orders and inventory: latest order snapshot');
  });
  it('a failed summary leaves the map standing and claims nothing', () => {
    mockModulesQuery = { isPending: false, isError: true, data: undefined }; show();
    expect(screen.getByTestId('map')).toBeInTheDocument();
    expect(group('Needs action')).toHaveTextContent('Not available');
  });
  // P6-B C1
  it('a refused read shows no figure, and says that it is access', () => {
    mockLive = { data: undefined, isError: true, refused: true }; mockPool = { data: undefined, isPending: false, isError: true, refused: true };
    mockModulesQuery = { isPending: false, isError: true, refused: true, data: undefined };
    show();
    for (const name of ['Needs action', 'Fulfillment', 'Inbound', 'Inventory integrity']) { expect(group(name)).toHaveTextContent('You don’t have access'); expect(group(name)).not.toHaveTextContent(/Clear|\d|Not available/); }
  });
  it('a figure that an answer leaves out is not available, never zero or Clear', () => {
    mockPulse = { ...mockPulse, blockedOrderCount: null, inventoryWaitingCount: null, blockedRevenue: 200, pastSlaCount: 0, pastSlaRevenue: 0 };
    mockPool = { data: { orders: [] }, isPending: false, isError: false };
    mockLive = live(); delete mockLive.data.packedNotShipped; delete mockLive.data.receiveAtDock;
    show();
    expect(group('Needs action')).toHaveTextContent('Blocked orders: Not available');
    expect(group('Inventory integrity')).toHaveTextContent('Not available');
    expect(group('Fulfillment')).toHaveTextContent('Not available');
    expect(group('Fulfillment')).not.toHaveTextContent(/ready to release|awaiting carrier/);
    expect(group('Inbound')).toHaveTextContent('Not available');
    for (const name of ['Needs action', 'Fulfillment', 'Inbound', 'Inventory integrity']) expect(group(name)).not.toHaveTextContent('Clear');
  });
});
