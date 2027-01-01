/** Release D slice 3, M3: the merchant is told where a returning location went. */
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const mockShow = jest.fn(), mockPatch = jest.fn(), mockRemove = jest.fn();
jest.mock('../../../../apps/frontend/src/contexts/ToastContext', () => ({ useToast: () => ({ show: mockShow }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { patch: (...a: unknown[]) => mockPatch(...a), delete: (...a: unknown[]) => mockRemove(...a) } }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn() }));
import { useDeleteZones, useSetZonesActive, useUpdateZone } from '../../../../apps/frontend/src/pages/floor-planning/useZoneManagement';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
beforeEach(() => jest.clearAllMocks());

it.each([
  [[{ location_code: 'R1', result: 'restored' }], 'R1 is active and back at its place.'],
  [[{ location_code: 'R1', result: 'relocated', position_x: 1, position_y: 2 }], 'R1 is active. Its old place is no longer free, so it now stands at the closest free place.'],
  [[{ location_code: 'R1', result: 'unplaced' }], 'R1 is active but not on the floor. Place it from the palette.'],
  [[{ location_code: 'R1-L1', result: 'with_parent' }], 'R1-L1 is active.'],
  [[{ location_code: 'A', result: 'restored' }, { location_code: 'B', result: 'relocated' }, { location_code: 'C', result: 'unplaced' }],
    '3 locations are active. Moved to the closest free place: B. Not on the floor: C.'],
])('reports %j', async (placements, message) => {
  mockPatch.mockResolvedValue({ data: { success: true, placements } });
  const { result } = renderHook(() => useUpdateZone(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ locationCode: 'R1', active: true }); });
  expect(mockShow).toHaveBeenCalledWith(message, 'success');
});

it('changes a set in one request, and names what stands in the way of a refusal', async () => {
  const { result } = renderHook(() => useSetZonesActive(), { wrapper });
  mockPatch.mockResolvedValue({ data: { success: true, updated: 2, placements: [] } });
  await act(async () => { await result.current.mutateAsync({ locationCodes: ['A', 'B'], active: false }); });
  expect(mockPatch).toHaveBeenCalledWith('/api/v1/floor-planning/zones/active', { location_codes: ['A', 'B'], active: false });
  expect(mockShow).toHaveBeenCalledWith('2 locations are inactive and off the map. Activate them again in Edit layout.', 'success');
  mockPatch.mockRejectedValue({ response: { status: 409, data: { error: 'LOCATION_PARENT_IN_USE', location_codes: ['C'] } } });
  await act(async () => { await result.current.mutateAsync({ locationCodes: ['A'], active: false }).catch(() => {}); });
  expect(mockShow).toHaveBeenLastCalledWith(expect.stringMatching(/active locations inside it.*Affected locations: C\./), 'error');
});

it('sends where the children go when a parent is removed', async () => {
  mockRemove.mockResolvedValue({ data: { success: true, deleted: 1 } });
  const { result } = renderHook(() => useDeleteZones(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ locationCodes: ['A1'], moveChildrenTo: 'A2' }); });
  expect(mockRemove).toHaveBeenCalledWith('/api/v1/floor-planning/zones', { data: { location_codes: ['A1'], move_children_to: 'A2' } });
});
