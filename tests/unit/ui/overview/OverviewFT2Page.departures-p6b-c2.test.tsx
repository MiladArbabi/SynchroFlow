import { cleanup } from '@testing-library/react';
// MAP-05 P6-B C2: departures that are not known are not shown as none. Same page and stand-ins as OverviewFT2Page.cutoff-p6b.
import React from 'react';
import { act, render, screen } from '@testing-library/react';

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
beforeEach(() => { jest.clearAllMocks(); mockLive = live(); });

/** The departures chip in the map footer. */
const show = async () => {
  await act(async () => { render(<OverviewPageFT2 />); });
  const chip = document.querySelector('[data-live-map-footer] [data-map-notice="shipped"]');
  return chip ? { notice: chip.textContent!, quiet: chip.getAttribute('data-notice-tone') === 'default' } : {};
};

it.each([
  ['the timezone is not set', () => live({ shippedToday: null }), 'Shipped today · Unavailable'],
  ['the read failed', () => ({ isLoading: false, isError: true, data: undefined }), 'Shipped today · Unavailable'],
  ['a later read failed', () => ({ ...live({ shippedToday: 4 }), isError: true }), 'Shipped today · 4 orders · last loaded'],
])('%s: the chip says so', async (_name, state, notice) => {
  mockLive = state();
  expect(await show()).toMatchObject({ notice });
});
it('the missing-timezone chip only reports it: the one way to the setting is the Pulse row', async () => {
  mockLive = live({ shippedToday: null }); await show();
  const chip = document.querySelector('[data-map-notice="shipped"]')!;
  expect(chip).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getAllByText('Set shop timezone')).toHaveLength(1);
  expect(screen.queryByText(/Set timezone/)).toBeNull();
});
it('claims nothing before the first answer, and nothing to a viewer the read refuses', async () => {
  mockLive = { isLoading: true, isError: false, data: undefined };
  expect((await show()).notice).toBeUndefined();
  cleanup();
  mockLive = { isLoading: false, isError: true, data: undefined, refused: true };
  expect((await show()).notice).toBeUndefined();
});
it('a confirmed zero stays as a quiet chip, and a known figure as a chip that is not quiet', async () => {
  expect(await show()).toMatchObject({ notice: 'Shipped today · 0 orders', quiet: true });
  cleanup();
  mockLive = live({ shippedToday: 4 });
  expect(await show()).toMatchObject({ notice: 'Shipped today · 4 orders', quiet: false });
});
