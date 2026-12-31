// MAP-05 P5-B S1, S2 — figures, their actions and the cancelled orders awaiting pickup on Overview (B1, B2, B4, B7, B8).
// Same stand-ins as unified-map-01: real page, real Overview module, real inspector.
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
let mockStockFailed = false;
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
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => ({ data: { occupancy: {}, inventoryInspection: mockStock }, isLoading: false, isError: mockStockFailed }) }));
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
  zone('PACK-1', { zone_type: 'pack' }), zone('SHIP-1', { zone_type: 'ship' }), zone('OLD-1', { active: false }),
];
const variant = (quantity: number) => ({ lasyncro_variant_id: 'v1', product_title: 'Mug', variant_title: 'Blue', sku: 'SKU-1', on_hand_quantity: quantity, available_quantity: quantity, reserved_quantity: 0, committed_quantity: 0 });
const held = (quantity: number) => ({ on_hand_quantity: quantity, available_quantity: quantity, reserved_quantity: 0, committed_quantity: 0, variants: quantity ? [variant(quantity)] : [] });
const mockStock: Record<string, unknown> = { 'A-1': held(2), 'B-1': held(0), 'A-1-L1': held(9) };
const live = (extra: Record<string, unknown> = {}) => ({ data: { pickerPositions: [], activeBatches: [], stowPressure: { by_location: [] }, receiveAtDock: [], awaitingPackUnits: 0, shippedToday: 0, packedNotShipped: 0, staleThresholdMinutes: 15 }, isLoading: false, isError: false, ...extra });
const LIVE_CAPABILITIES = ['overview.live_map', 'warehouse.live_map'];

beforeEach(() => {
  jest.clearAllMocks();
  mockSearch = ''; mockRole = 'owner'; mockDenied = []; mockResolved = true; mockConsoleOpen = false; mockCompact = false; mockProblems = []; mockModulesQuery = undefined; mockStockFailed = false;
  mockPulse = { blockedOrderCount: 0, blockedRevenue: 0, inventoryWaitingCount: 0, inventoryBlockedRevenue: 0, pastSlaCount: 0, pastSlaRevenue: 0 };
  mockLive = live();
  mockPool = { data: { eligible_order_count: 0, orders: [], summary: { ready_for_release_count: 0 } }, isPending: false, isError: false };
});
const show = () => render(<OverviewPageFT2 />);
const select = (code: string | null) => act(async () => { mockCanvas.onSelect(code); });
const inspector = (code: string) => screen.findByRole('complementary', { name: `Location ${code}` });
const pulse = () => screen.queryByRole('region', { name: 'Operations pulse' });
const group = (name: string) => within(pulse()!).getByRole('group', { name });

const figures = (extra: Record<string, unknown>) => live({ data: { ...live().data, ...extra } });
const stow = (by_location: unknown[], unlocated = { tasks: 0, units: 0, stow_task_id: null as string | null }) => ({ pending_count: 0, total_units: 0, by_location, unlocated });
const strip = () => screen.getByRole('group', { name: 'Map summary' });
const chip = (id: string) => document.querySelector<HTMLElement>(`[data-live-map-footer] [data-map-notice="${id}"]`);
const station = (id: string) => act(async () => { fireEvent.click(chip(id)!); });
const cancelled = (id: string, parcels: number[] = [], batch: string | null = 'abcdef12-0000') => ({ lasyncro_order_id: id, external_order_id: null, external_order_name: `#${id}`, pick_batch_id: batch, parcels: parcels.map(sequence => ({ parcel_id: `${id}-${sequence}`, sequence })) });

describe('stow figures', () => {
  it('B1 shows unlocated stow for the whole warehouse, at no location, and in the total', () => {
    mockLive = figures({ stowPressure: stow([], { tasks: 1, units: 5, stow_task_id: 't 1' }) });
    show();
    expect(strip()).toHaveTextContent('5 units to stow, no location');
    expect(JSON.stringify(mockCanvas.locationPulseByCode)).not.toContain('Awaiting stow');
    expect(group('Inbound')).toHaveTextContent('Units awaiting stow5');
    fireEvent.click(within(strip()).getByRole('button', { name: 'Open stow' }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations?warehouseFocus=stow&stowTaskId=t%201');
  });

  it('B2 shows received goods and their stow work beside each other, never as one total', async () => {
    mockLive = figures({ receiveAtDock: [{ location_code: 'A-1', units: 5 }], stowPressure: stow([{ location_code: 'A-1', pending_units: 5, pending_tasks: 2, stow_task_id: null }]) });
    show(); await select('A-1');
    const waiting = within(await inspector('A-1')).getByRole('list', { name: 'Waiting here' });
    expect(waiting).toHaveTextContent('Awaiting stow5 units');
    expect(waiting).toHaveTextContent('Received here5 units');
    expect(document.body).not.toHaveTextContent('10 units');
    fireEvent.click(within(waiting).getByRole('button', { name: 'Open stow' }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations');
  });

  it('B4 an unread floor is unknown, and offers no action', async () => {
    mockLive = live({ data: undefined, isError: true });
    show(); await select('A-1');
    const panel = await inspector('A-1');
    expect(panel).toHaveTextContent('Work waiting hereUnavailable');
    expect(within(panel).queryByRole('button', { name: 'Open stow' })).not.toBeInTheDocument();
    expect(strip()).not.toHaveTextContent(/stow|pack/);
  });
});

describe('a failed stock refresh', () => {
  it('the inspector says its quantities are the last loaded ones, and not after a good read', async () => {
    mockStockFailed = true; show(); await select('A-1');
    expect(await inspector('A-1')).toHaveTextContent('Stock · last loaded');
  });

  it('a good read claims nothing of the kind', async () => {
    show(); await select('A-1');
    expect(await inspector('A-1')).not.toHaveTextContent('last loaded');
  });
});

describe('contextual actions', () => {
  it('a packing station opens packing', async () => {
    mockLive = figures({ awaitingPackUnits: 8, packingUnits: 3 });
    show();
    expect(strip()).toHaveTextContent('8 units to pack · 3 units in packing');
    await select('PACK-1');
    const panel = await inspector('PACK-1');
    expect(panel).toHaveTextContent('In packing, whole warehouse3 units');
    fireEvent.click(within(panel).getByRole('button', { name: 'Open packing' }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations');
  });

  it('a shipping station opens the orders it counts', async () => {
    mockLive = figures({ packedNotShipped: 2 });
    show(); await select('SHIP-1');
    fireEvent.click(within(await inspector('SHIP-1')).getByRole('button', { name: 'Open outbound' }));
    expect(mockNavigate).toHaveBeenCalledWith('/orders/outbound?state=ready_to_dispatch&period=all');
  });

  it('B8d there is no way to a page this person may not open', async () => {
    mockDenied = ['warehouse.operations'];
    mockLive = figures({ awaitingPackUnits: 8, stowPressure: stow([{ location_code: 'A-1', pending_units: 5, pending_tasks: 1, stow_task_id: 't1' }], { tasks: 1, units: 2, stow_task_id: 't2' }) });
    show(); await select('A-1');
    expect(await inspector('A-1')).toHaveTextContent('Awaiting stow5 units');
    expect(screen.queryByRole('button', { name: /Open (stow|packing)/ })).not.toBeInTheDocument();
  });
});

describe('B7 cancelled orders awaiting pickup', () => {
  const waiting = { packedNotShipped: 3, cancelledPartlyDeparted: 0, cancelledAwaitingPickup: { total: 1, orders: [cancelled('1001', [1, 2])] } };

  it('names only the affected order, its batch and its parcels, and changes nothing on the map', async () => {
    mockLive = figures({ packedNotShipped: 3 });
    const view = show();
    const plain = mockCanvas;
    mockLive = figures(waiting); view.rerender(<OverviewPageFT2 />);
    for (const key of ['workStateByLocation', 'operationalStateByLocation', 'problemByLocation']) expect(mockCanvas[key]).toEqual(plain[key]);
    expect(screen.getByRole('button', { name: '3 awaiting pickup · 1 of them cancelled' })).toBeVisible();
    await station('staged');
    const list = screen.getByRole('region', { name: 'Cancelled orders awaiting pickup' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('#1001Batch ABCDEF12 · Parcels 1, 2');
    fireEvent.click(within(list).getByRole('button', { name: /Open outbound/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/orders/outbound?state=ready_to_dispatch&period=all');
  });

  it('B7e makes up no parcel or batch, and says when more are affected than are listed', async () => {
    mockLive = figures({ packedNotShipped: 9, cancelledAwaitingPickup: { total: 7, orders: [cancelled('1', [], null), cancelled('2'), ...['3', '4', '5', '6', '7'].map(id => cancelled(id))] } });
    show(); await station('staged');
    const items = within(screen.getByRole('region', { name: 'Cancelled orders awaiting pickup' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('#1Order');
    expect(items[1]).toHaveTextContent('#2Batch ABCDEF12');
    expect(document.body).not.toHaveTextContent('Parcel');
    expect(document.body).toHaveTextContent('2 more in Outbound');
  });

  it('B7f, CV-3 the entries pulse and reduced motion stops them', async () => {
    mockLive = figures(waiting); show(); await station('staged');
    expect(document.querySelectorAll('[data-cancelled-pulse]')).toHaveLength(1);
    const css = Array.from(document.querySelectorAll('style')).map(style => style.textContent).join('') + Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules).map(rule => rule.cssText)).join('');
    expect(css).toMatch(/prefers-reduced-motion: ?reduce\)[^}]*animation: ?none/);
  });

  it('without a cancelled order the chip counts what awaits pickup and leads to it', async () => {
    mockLive = figures({ packedNotShipped: 3, cancelledAwaitingPickup: { total: 0, orders: [] } });
    show(); await station('staged');
    expect(chip('staged')).toHaveTextContent('3 awaiting pickup');
    expect(screen.queryByRole('region', { name: 'Cancelled orders awaiting pickup' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open outbound →' }));
    expect(mockNavigate).toHaveBeenCalledWith('/orders/outbound?state=ready_to_dispatch&period=all');
  });

  // The server's `packedNotShipped` includes cancelled whole orders; its cancelled total adds the partly departed ones.
  const counted = (awaiting: number, total: number, partlyDeparted: number | undefined) => ({ packedNotShipped: awaiting,
    cancelledPartlyDeparted: partlyDeparted, cancelledAwaitingPickup: { total, orders: Array.from({ length: total }, (_, i) => cancelled(String(i + 1))) } });

  it.each([
    ['ordinary packed orders', counted(3, 0, 0), '3 awaiting pickup'],
    ['fully packed cancellations are among them', counted(3, 2, 0), '3 awaiting pickup · 2 of them cancelled'],
    ['every waiting order cancelled', counted(1, 1, 0), '1 awaiting pickup · 1 of them cancelled'],
    ['only partly dispatched cancellations', counted(0, 2, 2), '2 cancelled, partly dispatched'],
    ['ordinary and partly dispatched', counted(3, 1, 1), '3 awaiting pickup · 1 more cancelled, partly dispatched'],
    ['mixed', counted(4, 3, 1), '4 awaiting pickup · 2 of them cancelled · 1 more cancelled, partly dispatched'],
    ['an answer that does not say what left', counted(3, 1, undefined), '3 awaiting pickup · check cancelled orders'],
    ['two answers that cannot both be true', counted(1, 3, 0), '1 awaiting pickup · check cancelled orders'],
    ['a cancellation before the count caught up', counted(0, 1, 0), 'Cancelled orders awaiting pickup'],
  ])('one pickup chip, never counting an order twice: %s', (_name, figuresOf, words) => {
    mockLive = figures(figuresOf); show();
    expect(chip('staged')!.textContent).toBe(words);
    expect(document.querySelectorAll('[data-map-notice="staged"]')).toHaveLength(1);
  });

  it('a zero that could not be refreshed stays, and says it is the last loaded one', () => {
    mockLive = live({ data: { ...live().data, packedNotShipped: 0 }, isError: true }); show();
    expect(chip('staged')!.textContent).toBe('0 awaiting pickup · last loaded');
  });

  it('an unread floor says awaiting pickup is unavailable, never that there is none', () => {
    mockLive = live({ data: undefined, isError: true }); show();
    expect(chip('staged')).toHaveTextContent('Awaiting pickup · Unavailable');
  });

  it('a chip list follows its chip in tab order, and Escape gives focus back to the chip', async () => {
    mockLive = figures(waiting); show();
    const opener = chip('staged')!;
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    opener.focus(); await station('staged');
    expect(opener).toHaveAttribute('aria-expanded', 'true');
    const panel = opener.nextElementSibling as HTMLElement;
    expect(panel).toContainElement(screen.getByRole('region', { name: 'Cancelled orders awaiting pickup' }));
    const action = within(panel).getByRole('button', { name: /Open outbound/ });
    action.focus();
    await act(async () => { fireEvent.keyDown(action, { key: 'Escape' }); });
    expect(screen.queryByRole('region', { name: 'Cancelled orders awaiting pickup' })).toBeNull();
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(opener);
  });

  // C1: what has partly left is not in the station's count of whole orders, and is still here.
  const partly = { packedNotShipped: 0, cancelledPartlyDeparted: 1, cancelledAwaitingPickup: { total: 1, orders: [cancelled('1001', [2])] } };
  const open = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('B7d keeps the signal when no whole order awaits pickup, and opens the list that holds the remaining parcel', async () => {
    mockLive = figures(partly); show();
    expect(mockCanvas.stations).toBeUndefined();
    expect(screen.getByRole('button', { name: '1 cancelled, partly dispatched' })).toBeVisible();
    expect(mockCanvas.reservedStations).toEqual([]);
    await station('staged');
    expect(screen.getByRole('region', { name: 'Cancelled orders awaiting pickup' })).toHaveTextContent('#1001Batch ABCDEF12 · Parcel 2');
    open('Open outbound →');
    expect(mockNavigate).toHaveBeenCalledWith('/orders/outbound?state=partially_dispatched&period=all');
  });

  it('B7d with whole and partly departed orders, each has a way to the list that holds it', async () => {
    mockLive = figures({ packedNotShipped: 1, cancelledPartlyDeparted: 1, cancelledAwaitingPickup: { total: 2, orders: [cancelled('1001', [2]), cancelled('1002', [1])] } });
    show();
    expect(chip('staged')).toHaveTextContent(/^1 awaiting pickup · 1 of them cancelled · 1 more cancelled, partly dispatched$/);
    await station('staged');
    open('Awaiting handover →');
    expect(mockNavigate).toHaveBeenLastCalledWith('/orders/outbound?state=ready_to_dispatch&period=all');
    open('Partially dispatched →');
    expect(mockNavigate).toHaveBeenLastCalledWith('/orders/outbound?state=partially_dispatched&period=all');
  });

  it('B7g without the live map nothing of a partly departed order is shown', () => {
    mockDenied = ['overview.live_map'];
    mockLive = figures(partly); show();
    expect(chip('staged')).toBeNull();
  });

  it('B7g, B8c an answer left from a higher plan is not shown', async () => {
    mockDenied = ['overview.live_map'];
    mockLive = figures({ ...waiting, stowPressure: stow([], { tasks: 1, units: 5, stow_task_id: 't1' }) });
    show();
    expect(chip('staged')).toBeNull();
    expect(document.body).not.toHaveTextContent(/to stow|cancelled/);
  });
});
