// PLAN-ACCESS-01 Packages A and A2 — what Floor Planning shows, and what it asks the server for, on each plan.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CAPABILITY_REQUIREMENTS, evaluateAccess, standardContextForTier, type CapabilityId, type Tier } from '@lasyncro/commercial-policy';
import FloorPlanningPage from 'pages/ft2-pages/FloorPlanningPage';

let mockTier: Tier = 'core';
let mockLocations: unknown[] = [];
const mockModule = jest.fn(), mockCanvas = jest.fn();
const mockLayout = jest.fn(), mockOccupancy = jest.fn(), mockStats = jest.fn(), mockProblems = jest.fn(), mockCounts = jest.fn();

jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({ isResolved: true, decide: (id: string) => mockDecide(id) }),
}));
const mockDecide = (id: string) => {
  const requirement = CAPABILITY_REQUIREMENTS[id as CapabilityId];
  return requirement ? evaluateAccess(requirement, standardContextForTier(mockTier)) : { allowed: false, reason: 'MODULE_NOT_INCLUDED' };
};
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: ({ decision }: any) => <div data-testid="upgrade">{decision.requiredTier}</div> }));
jest.mock('@lasyncro/floor-planning', () => ({ FloorPlanningModuleFT2: (p: any) => { mockModule(p); return <div data-testid="workspace" />; } }), { virtual: true });
jest.mock('@lasyncro/shared/ui', () => ({ IsometricCanvas: (p: any) => { mockCanvas(p); return <div data-testid="shared-map" />; } }));
jest.mock('hooks/useConfig', () => ({ __esModule: true, default: () => ({ state: { isOpsConsoleOpen: false } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('hooks/useActivationChecklist', () => ({ useActivationChecklist: () => ({ minimumMappingReady: true }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn() }));
jest.mock('components/OpsConsole/useMapProductInspection', () => ({ useMapProductInspection: () => ({ inspectVariant: jest.fn(), thumbnails: {}, modal: null }) }));
jest.mock('pages/floor-planning/useFloorPlanning', () => ({ useFloorPlanning: (...a: unknown[]) => { mockLayout(...a); return { data: { zones: [], product_barcodes: [] }, isLoading: false, isError: false, refetch: jest.fn() }; } }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGrid: () => ({ data: { locations: mockLocations }, isLoading: false, isError: false, refetch: jest.fn() }),
  useWarehouseGridOccupancy: (...a: unknown[]) => { mockOccupancy(...a); return { data: { occupancy: {}, inventoryInspection: {} }, isError: false, refetch: jest.fn() }; },
}));
jest.mock('pages/floor-planning/useBinLog', () => ({ useBinLog: () => ({ data: undefined, isLoading: false }) }));
jest.mock('pages/floor-planning/useBinStats', () => ({ useBinStats: (code?: string) => { mockStats(code); return { data: undefined }; } }));
jest.mock('pages/problem-center/useProblemCenter', () => ({ useProblemCenter: (enabled: boolean) => { mockProblems(enabled); return { data: undefined }; } }));
jest.mock('pages/wms/useLocationCountWork', () => ({ useLocationCountWork: (enabled: boolean) => { mockCounts(enabled); return {}; } }));
jest.mock('pages/overview/useNewWork', () => ({ useMapNewWork: () => new Set() }));
jest.mock('pages/floor-planning/useZoneManagement', () => {
  const mutation = () => ({ mutateAsync: jest.fn() });
  return { useCreateZone: mutation, useDeleteZone: mutation, useDeleteZones: mutation, useSetZonesActive: mutation, useDuplicateZones: mutation,
    useUpdateZone: mutation, useUpdateZonePositions: mutation, useUpdateLayoutGroup: mutation, usePrintBarcode: mutation, useBatchPrintBarcodes: mutation };
});

const root = { location_code: 'ROOT', type: 'warehouse', parent_location_code: null, active: true, position_x: 0, position_y: 0, width: 10, depth: 5, orientation: 0, zone_type: null };
const bin = { ...root, location_code: 'A-1', type: 'bin', parent_location_code: 'ROOT', position_x: 1, position_y: 1, width: 1, depth: 1, zone_type: 'pick' };
const open = (tier: Tier, locations: unknown[] = [root, bin], route = '/warehouse/floor-planning') => {
  mockTier = tier; mockLocations = locations;
  return render(<MemoryRouter initialEntries={[route]}><FloorPlanningPage /></MemoryRouter>);
};
const lastProps = () => mockModule.mock.calls[mockModule.mock.calls.length - 1][0];
beforeEach(() => jest.clearAllMocks());

it('Core gets the editable workspace with bin stock, without fetching or showing live work', () => {
  open('core');
  expect(screen.getByTestId('workspace')).toBeTruthy();
  expect(mockOccupancy).toHaveBeenCalledWith(true);
  expect(lastProps().onCreateZone).toEqual(expect.any(Function));
  expect(lastProps().inventoryInspection).toEqual({});
  expect(mockProblems).not.toHaveBeenCalledWith(true);
  expect(mockCounts).not.toHaveBeenCalledWith(true);
  for (const layer of ['workStateByLocation', 'workByLocation', 'newWorkCodes', 'binStats']) expect(lastProps()[layer]).toBeUndefined();
  expect(lastProps().mapLegend.map((item: { mark: string }) => item.mark)).not.toEqual(expect.arrayContaining(['action']));
});

it('Core never asks for pick and reorder indicators when a bin is selected', () => {
  open('core');
  React.act(() => lastProps().onBinSelect('A-1'));
  expect(mockStats).not.toHaveBeenCalledWith('A-1');
});

it.each<Tier>(['growth', 'scale'])('%s keeps the live work layers and indicators', (tier) => {
  open(tier);
  expect(mockProblems).toHaveBeenCalledWith(true);
  expect(mockCounts).toHaveBeenCalledWith(true);
  expect(lastProps().workStateByLocation).toEqual({});
  React.act(() => lastProps().onBinSelect('A-1'));
  expect(mockStats).toHaveBeenCalledWith('A-1');
});

const GROUP_TOOLS = ['onDuplicateZones', 'onDeleteZones', 'onUpdateZonePositions', 'onUpdateLayoutGroup', 'onBinLogOpen'];

it.each(['/warehouse/floor-planning', '/warehouse/floor-planning?tab=setup&view=canvas'])(
  'Basic gets the same editable workspace with bin stock, and no live request (%s)', (route) => {
    open('starter', [root, bin], route);
    expect(screen.getByTestId('workspace')).toBeTruthy();
    expect(screen.queryByTestId('upgrade')).toBeNull();
    for (const tool of ['onCreateZone', 'onUpdateZone', 'onDeleteZone', 'onPrintBarcode', 'onBatchPrintBarcodes']) expect(lastProps()[tool]).toEqual(expect.any(Function));
    expect(mockOccupancy).toHaveBeenCalledWith(true);
    for (const request of [mockProblems, mockCounts]) expect(request).not.toHaveBeenCalledWith(true);
  });

it('Basic without a map can start drawing one', () => {
  open('starter', [root]);
  expect(screen.getByTestId('workspace')).toBeTruthy();
  expect(screen.queryByTestId('upgrade')).toBeNull();
});

it('the group tools and bin history are absent on Basic and present from Core', () => {
  open('starter');
  expect(lastProps().advancedEditing).toBe(false);
  for (const tool of GROUP_TOOLS) expect(lastProps()[tool]).toBeUndefined();
  open('core');
  expect(lastProps().advancedEditing).toBe(true);
  for (const tool of GROUP_TOOLS) expect(lastProps()[tool]).toEqual(expect.any(Function));
});
