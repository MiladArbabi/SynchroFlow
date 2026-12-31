// Release D, canonical address, slice 2 (L4): the browser sends the addresses it shows, for one label and for a sheet, and tells
// "the map changed" apart from other refusals. Label state is loaded again after every attempt.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import type { ReactNode } from 'react';

const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { post: (...args: unknown[]) => mockPost(...args) } }));
jest.mock('utils/qzPrint', () => ({ printViaQz: async () => ({ status: 'dispatched', printerName: 'Zebra' }) }));
jest.mock('../../../../apps/frontend/src/contexts/ToastContext', () => ({ useToast: () => ({ show: jest.fn() }) }));
import { useLabelPrinting } from '../../../../apps/frontend/src/pages/floor-planning/useLabelPrinting';

const zone = (location_code: string, parent_location_code: string | null, type = 'bin') => ({ location_code, parent_location_code, type, barcode: null });
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(['floor-planning', 'layout'], { zones: [zone('ROOT', null, 'warehouse'), zone('A2', 'ROOT', 'lane'), zone('R1', 'A2'), zone('F1', 'ROOT')] });
  const refresh = jest.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useLabelPrinting(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { hook: result.current, refresh };
}
const refusal = (status: number) => new AxiosError('refused', undefined, undefined, undefined, { status } as never);
beforeEach(() => mockPost.mockReset());

it('sends the shown address of one label and of every label on a sheet', async () => {
  mockPost.mockResolvedValue({ data: new Blob() });
  const { hook, refresh } = setup();
  expect(await hook.printSingle('R1')).toEqual({ outcome: 'dispatched', printerName: 'Zebra' });
  expect(mockPost).toHaveBeenLastCalledWith('/api/v1/floor-planning/zones/R1/print', { address: 'A2-R1' }, { responseType: 'blob' });
  await hook.printLocations(['R1', 'F1'], 'zebra-4x6');
  expect(mockPost).toHaveBeenLastCalledWith('/api/v1/floor-planning/zones/print-batch',
    { locationCodes: ['R1', 'F1'], formatId: 'zebra-4x6', addresses: { R1: 'A2-R1', F1: 'F1' } }, { responseType: 'blob' });
  expect(refresh.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'floor-planning')).toHaveLength(2);
});

it('a changed map is its own outcome and loads the map again; a format that does not fit stays an error', async () => {
  const { hook, refresh } = setup();
  mockPost.mockRejectedValueOnce(refusal(409));
  expect(await hook.printLocations(['R1'], 'zebra-4x6')).toEqual({ outcome: 'stale' });
  expect(refresh).toHaveBeenCalledWith({ queryKey: ['floor-planning'] });
  mockPost.mockRejectedValueOnce(refusal(422));
  expect(await hook.printSingle('R1')).toMatchObject({ outcome: 'error' });
});
