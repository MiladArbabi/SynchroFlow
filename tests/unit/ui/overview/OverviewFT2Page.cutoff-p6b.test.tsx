// MAP-05 P6-B: the carrier cutoff, what is still to pack and what waits for the carrier on Overview; pick progress in one unit.
// Real page, real Overview module, real inspector; only the canvas drawing, the network hooks and the plan are stood in for.
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

let mockCanvas: Record<string, any> = {};
let mockRole = 'owner';
let mockDenied: string[] = [];
let mockConsoleOpen = false;
let mockLive: any;
const mockNavigate = jest.fn();

jest.mock('jsbarcode', () => jest.fn());
jest.mock('@mui/material/useMediaQuery', () => ({ __esModule: true, default: () => false }));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate, useSearchParams: () => [new URLSearchParams(''), jest.fn()] }));
jest.mock('@lasyncro/overview', () => ({ OverviewModuleFT2: jest.requireActual('../../../../modules/overview/src/ui/pages/OverviewModuleFT2').default }), { virtual: true });
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'),
  IsometricCanvas: (props: Record<string, any>) => { mockCanvas = props; return <div data-testid="map" />; },
}));
jest.mock('analytics/useUiEvents', () => ({ useUiEvents: () => ({ emit: jest.fn() }) }), { virtual: true });
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: (id: string) => ({ allowed: !mockDenied.includes(id), requiredTier: 'growth' }) }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole, first_name: 'Sam' }, isLoading: false }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ displayCurrency: 'USD' }) }));
jest.mock('hooks/useConfig', () => ({ __esModule: true,
   default: () => ({ state: { isOpsConsoleOpen: mockConsoleOpen } }) }));
jest.mock('hooks/useActivationChecklist', () => ({ FIRST_ENTRY_COUNT_KEY: 'count', useActivationChecklist: () => ({ firstEntry: false, externalLocationMapped: true }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({ useMapProductInspection: () => ({ inspectVariant: jest.fn(), thumbnails: {}, modal: null }) }));
jest.mock('pages/overview/useOverviewModulesFt2Snapshot', () => ({ useOverviewModulesFt2Snapshot: () => ({ isPending: false, isError: false, data: { orders: null, products: null, customers: null,
  pulse: { blockedOrderCount: 4, blockedRevenue: 200, inventoryWaitingCount: 0, inventoryBlockedRevenue: 0, pastSlaCount: 0, pastSlaRevenue: 0 } } }) }));
jest.mock('pages/trust/useTrustFt2Snapshot', () => ({ useTrustFt2Snapshot: () => ({ data: null }) }));
jest.mock('pages/overview/useMorningBriefSnapshot', () => ({ useMorningBriefSnapshot: () => ({ data: null, isPending: false, isError: false, refreshMorningBrief: jest.fn() }) }));
jest.mock('pages/floor-planning/useFloorPlanning', () => ({ useFloorPlanning: () => ({ data: { zones: mockZones }, isLoading: false, isError: false, refetch: jest.fn() }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => ({ data: { occupancy: {}, inventoryInspection: {} }, isLoading: false, isError: false }) }));
jest.mock('pages/floor-planning/useBinLog', () => ({ useBinLog: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: () => ({ data: undefined }) }));
jest.mock('pages/floor-planning/useZoneManagement', () => ({
  usePrintBarcode: () => ({ mutateAsync: jest.fn() }), useBatchPrintBarcodes: () => ({ mutateAsync: jest.fn() }), useUpdateZone: () => ({ mutateAsync: jest.fn() }),
  useSetZonesActive: () => ({ mutateAsync: jest.fn() }), useDeleteZone: () => ({ mutateAsync: jest.fn() }), useDeleteZones: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('pages/orders/useConstrainedOrders', () => ({ ...jest.requireActual('pages/orders/useConstrainedOrders'), useConstrainedOrders: () => ({ data: { data: [], pagination: { page: 1, limit: 100 } }, isLoading: false, isError: false }) }));
jest.mock('pages/wms/useOrderPool', () => ({ useOrderPool: () => ({ data: { eligible_order_count: 6, orders: [], summary: { ready_for_release_count: 6 } }, isPending: false, isError: false }) }));
jest.mock('pages/wms/useWmsLiveActivity', () => ({ useWmsLiveActivity: () => mockLive }));
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: () => ({}) }));
jest.mock('pages/problem-center/useProblemCenter', () => ({ useProblemCenter: () => ({ data: { tasks: [] }, isLoading: false, isError: false }) }));
jest.mock('pages/orders/AddressResolutionSessionModal', () => ({ AddressResolutionSessionModal: () => null }));
jest.mock('pages/orders/useAddressResolutionOrders', () => ({ useAddressResolutionOrders: () => ({ candidates: [], isLoading: false, isError: false }), useInvalidateAddressResolutionOrders: () => jest.fn() }));

import OverviewPageFT2 from 'pages/ft2-pages/OverviewFT2Page';

const zone = (location_code: string, extra: Record<string, unknown> = {}) => ({ location_code, type: 'bin', parent_location_code: 'ROOT', active: true, barcode: null, last_printed_at: null,
  position_x: 1, position_y: 1, width: 1, depth: 1, zone_type: 'pick', rack_level: null, ...extra });
const mockZones = [zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null }), zone('A-1'), zone('SHIP-1', { zone_type: 'ship' })];
const live = (extra: Record<string, unknown> = {}, query: Record<string, unknown> = {}) => ({ isLoading: false, isError: false, data: { pickerPositions: [], activeBatches: [], stowPressure: { by_location: [] }, receiveAtDock: [],
  awaitingPackUnits: 8, packingUnits: 5, shippedToday: 0, packedNotShipped: 3, staleThresholdMinutes: 15, carrierCutoff: { state: 'upcoming', local_time: '16:00', minutes_left: 107 }, ...extra }, ...query });
const batch = (status: string, units_picked: number, total_units: number) => ({ batch_id: `${status}-${total_units}`, status, picked_lines: units_picked, units_picked, total_lines: 2, total_units, units_packed: 0 });
beforeEach(() => { jest.clearAllMocks(); mockRole = 'owner'; mockDenied = []; mockConsoleOpen = false; mockLive = live(); });

const show = async (code?: string) => { render(<OverviewPageFT2 />); if (code) await act(async () => { mockCanvas.onSelect(code); }); };
const ship = () => screen.findByRole('complementary', { name: 'Location SHIP-1' });
const row = async (label: string) => (within(await ship()).getByText(label).closest('li') as HTMLElement);
const pulse = () => screen.getByRole('region', { name: 'Operations pulse' });

describe('the Ship zone', () => {
  it('shows the countdown, what is still to pack and what waits for the carrier as three separate facts', async () => {
    await show('SHIP-1');
    expect(await row('Carrier cutoff')).toHaveTextContent('16:00 shop time · 1h 47m left');
    expect(await row('Still to pack, whole warehouse')).toHaveTextContent('13 units');
    expect(await row('Packed, awaiting carrier, whole warehouse')).toHaveTextContent('3 orders');
    // Nothing records which pickup an order leaves with.
    expect(await ship()).not.toHaveTextContent(/for (this|the|today's) (pickup|cutoff)|on track|behind|at risk/i);
  });
  it.each([
    [{ state: 'passed', local_time: '16:00', minutes_left: null }, "Today's 16:00 has passed"],
    [{ state: 'unset', local_time: null, minutes_left: null }, 'Not set'],
    [{ state: 'unknown', local_time: '16:00', minutes_left: null }, 'Time left not available'],
    [undefined, 'Time left not available'],
  ])('says %j as "%s"', async (carrierCutoff, text) => {
    mockLive = live({ carrierCutoff }); await show('SHIP-1');
    expect(await row('Carrier cutoff')).toHaveTextContent(text);
    expect(await row('Carrier cutoff')).not.toHaveTextContent(/\dm left/);
  });
  it('does not go on counting down from an answer that is out of date', async () => {
    mockLive = live({}, { isError: true }); await show('SHIP-1');
    expect(await row('Carrier cutoff')).toHaveTextContent('16:00 shop time · time left not available');
  });
  it('without an answer the cutoff is unknown, not unset', async () => {
    mockLive = { data: undefined, isLoading: false, isError: true }; await show('SHIP-1');
    expect(await row('Carrier cutoff')).toHaveTextContent('Time left not available');
    expect(await ship()).not.toHaveTextContent('Still to pack');
  });
  it('opens Carrier Settings over the map, so the location is still there afterwards', async () => {
    await show('SHIP-1');
    fireEvent.click(within(await ship()).getByRole('button', { name: 'Carrier settings' }));
    expect(mockNavigate).toHaveBeenCalledWith('/settings/carriers', { state: { backgroundLocation: expect.objectContaining({ pathname: '/overview' }) } });
  });
  it('on Core the setting is reachable, the countdown says which plan includes it', async () => {
    mockDenied = ['overview.live_map', 'warehouse.live_map']; await show('SHIP-1');
    expect(await row('Carrier cutoff')).toHaveTextContent('Countdown included from Growth');
    expect(within(await ship()).getByRole('button', { name: 'Carrier settings' })).toBeInTheDocument();
    expect(await ship()).not.toHaveTextContent('1h 47m');
  });
  it('on Basic there is neither', async () => {
    mockDenied = ['overview.live_map', 'warehouse.live_map', 'warehouse.analytics']; await show('SHIP-1');
    expect(await ship()).not.toHaveTextContent('Carrier cutoff');
    expect(within(await ship()).queryByRole('button', { name: 'Carrier settings' })).not.toBeInTheDocument();
  });
  it('another location says nothing about the carrier', async () => {
    await show('A-1');
    expect(await screen.findByRole('complementary', { name: 'Location A-1' })).not.toHaveTextContent(/carrier/i);
  });
});

describe('Operations pulse', () => {
  it('has the cutoff and each quantity in its own unit', async () => {
    await show();
    expect(pulse()).toHaveTextContent('Carrier cutoff 16:00 shop time · 1h 47m left');
    const tile = (label: string) => within(pulse()).getByText(label).parentElement;
    expect(tile('Units to pack')).toHaveTextContent('13');
    expect(tile('Orders awaiting carrier')).toHaveTextContent('3');
    expect(tile('Orders ready to release')).toHaveTextContent('6');
  });
  it('shows a real zero, and no figure at all without an answer', async () => {
    mockLive = live({ awaitingPackUnits: 0, packingUnits: 0, packedNotShipped: 0 }); const view = render(<OverviewPageFT2 />);
    expect(within(pulse()).getByText('Units to pack').parentElement).toHaveTextContent('0');
    mockLive = { data: undefined, isLoading: false, isError: true }; view.rerender(<OverviewPageFT2 />);
    expect(within(pulse()).queryByText('Units to pack')).not.toBeInTheDocument();
    expect(within(pulse()).getByRole('group', { name: 'Fulfillment' })).toHaveTextContent('Not available');
    expect(within(pulse()).getByRole('group', { name: 'Inbound' })).not.toHaveTextContent('Clear');
    expect(pulse()).not.toHaveTextContent('Carrier cutoff');
  });
  it('is not there beside the Ops Console', async () => {
    mockConsoleOpen = true; await show();
    expect(screen.queryByRole('region', { name: 'Operations pulse' })).not.toBeInTheDocument();
  });
});

describe('pick progress', () => {
  it('compares units with units, for the batches being picked only', async () => {
    mockLive = live({ activeBatches: [batch('picking', 4, 20), batch('packing', 9, 10)] }); await show();
    expect(screen.getByText('— 4 of 20 units picked')).toBeInTheDocument();
    expect(screen.queryByText(/lines picked/)).not.toBeInTheDocument();
  });
  it('a batch in packing has no pick progress', async () => {
    mockLive = live({ activeBatches: [batch('packing', 10, 10)] }); await show();
    expect(screen.getByText('1 packing')).toBeInTheDocument();
    expect(screen.queryByText(/picked/)).not.toBeInTheDocument();
  });
});

describe('Operations pulse missing configuration', () => {
  const rows = () => within(pulse()).queryAllByRole('button', { name: /setup:/i });
  const unset = { carrierCutoff: { state: 'unset', local_time: null, minutes_left: null } };

  it('an unset cutoff is one optional row that opens carrier settings, not a sentence', async () => {
    mockLive = live(unset); await show();
    const row = within(pulse()).getByRole('button', { name: /optional setup: set carrier cutoff/i });
    expect(pulse()).not.toHaveTextContent('Carrier cutoff not set');
    fireEvent.click(row);
    expect(mockNavigate).toHaveBeenCalledWith('/settings/carriers', { state: { backgroundLocation: expect.objectContaining({ pathname: '/overview' }) } });
  });
  it('a missing timezone is a required row that opens localisation', async () => {
    mockLive = live({ shippedToday: null }); await show();
    fireEvent.click(within(pulse()).getByRole('button', { name: /required setup: set shop timezone/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/settings/localization', { state: { backgroundLocation: expect.objectContaining({ pathname: '/overview' }) } });
  });
  it('someone who may not change settings reads the state without a control', async () => {
    mockRole = 'operator'; mockLive = live({ ...unset, shippedToday: null }); await show();
    expect(rows()).toHaveLength(0);
    expect(pulse()).toHaveTextContent('Shop timezone not set');
    expect(pulse()).toHaveTextContent('Carrier cutoff not set');
  });
  it('finished setup leaves no row', async () => {
    await show();
    expect(rows()).toHaveLength(0);
    expect(pulse()).not.toHaveTextContent(/timezone/i);
  });
});
