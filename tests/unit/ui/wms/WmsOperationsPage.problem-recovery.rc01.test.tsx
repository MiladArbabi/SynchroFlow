/**
 * SF-PICK-ASSIGN-01 Correction 003 (REVIEW-001 M2) — web Pick write callbacks
 * on the real WmsOperationsPage. Consequential writes (scan, exception,
 * completion, custody ack) must never POST /claim: a missing generation is
 * restored through the read-only GET pick-session, the cache survives
 * unrelated 409s and is dropped only on ownership/generation refusals.
 */
import React from 'react';
import type { ReactNode } from 'react';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
import { readPendingProblemBin } from '../../../../modules/wms/src/ui/problemBinPendingRecovery';
import { axiosInstance } from 'api/axiosConfig';

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['alerts', { status: 'inbox' }], { data: [], meta: { total: 0, status: 'inbox' } });
  return function W({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));
let mockUser = { id: 3, shop_id: 1, role: 'operator' };
let mockEnabled = true;
let mockRegistrationEnabled = false;
let mockAggregateEnabled = false;
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('pages/wms/useWms', () => ({
  useWms: () => ({
    problemBinAggregateEnabled:mockAggregateEnabled, problemBinRegistrationEnabled: mockRegistrationEnabled, problemBinEnabled: mockEnabled, data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(), stowTasks: [], settings: null,
    openReceiveJobs: [], recountTasks: [], recountLocked: false, recountTasksSettled: true,
    openingInventory: null, refetchOpeningInventory: jest.fn(),
  }),
}));
jest.mock('pages/wms/useReadyToPack', () => ({ useReadyToPack: () => ({ data: { orders: [], orderCount: 0 } }) }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGrid: () => ({ data: { locations: [] } }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));

const mockProps: { current: Record<string, any> } = { current: {} };
const mockSubmitScan = jest.fn();
jest.mock('@lasyncro/wms', () => ({
  ...jest.requireActual('../../../../modules/wms/src/ui/pickPendingRecovery'),
  ...jest.requireActual('../../../../modules/wms/src/ui/problemBinPendingRecovery'),
  isUncertainPickOutcome: jest.requireActual('../../../../modules/wms/src/ui/pages/PickSessionPage').isUncertainPickOutcome,
  WmsModuleFT2: (props: Record<string, any>) => { mockProps.current = props; return null; },
  useOfflineScanQueue: () => ({ isOnline: true, queuedCount: 0, submitScan: mockSubmitScan, rejectedScans: [], dismissRejectedScan: jest.fn() }),
  useWebPush: jest.fn(),
  WmsConnectionBadge: () => null,
}));


const post = axiosInstance.post as jest.Mock;
const get = axiosInstance.get as jest.Mock;
const scope = { shopId: 1, userId: 3 };
const receipt = (body: any) => ({ status: 'recorded', operation_identity: body.device_event_id, operator_id: 3,
  result: { context: 'free_scan', lasyncro_unit_id: body.lasyncro_unit_id, problem_bin_location: body.problem_bin_location,
    quarantine_reason: body.quarantine_reason, problem_task_id: '22345678-1234-4234-8234-123456789abc', source_location: 'BIN-1', source_status: 'stowed' } });
beforeEach(() => {
  localStorage.clear(); jest.clearAllMocks(); mockUser = { id: 3, shop_id: 1, role: 'operator' }; mockEnabled = true; mockRegistrationEnabled = false; mockAggregateEnabled=false;
  get.mockResolvedValue({ data: {} }); post.mockResolvedValue({ data: {} });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: string, _opts: any, run: any) => run({}) } });
});
function mount() { return render(<MemoryRouter><WmsOperationsPage /></MemoryRouter>, { wrapper: wrapper() }); }
test('real page saves before HTTP and clears only matching certified receipt', async () => {
  mount(); let submitted: any;
  post.mockImplementation(async (url, body) => { expect(url).toBe('/api/v1/wms/problem-bin/quarantine'); expect(readPendingProblemBin(scope)?.body).toEqual(body); submitted = body; return { data: {} }; });
  get.mockImplementation(async url => ({ data: String(url).endsWith('/outcome') ? receipt(submitted) : {} }));
  await mockProps.current.problemBinRecovery.submit('LSU-a', 'PROBLEM', 'defective');
  expect(submitted.quarantine_reason).toBe('defective'); expect(readPendingProblemBin(scope)).toBeNull();
});
test('navigation/remount and flag OFF retain pending and permit GET only', async () => {
  const view = mount(); post.mockRejectedValue(new Error('lost'));
  await expect(mockProps.current.problemBinRecovery.submit('LSU-a', 'PROBLEM', 'routine')).rejects.toThrow();
  const saved = readPendingProblemBin(scope)!; view.unmount(); mockEnabled = false; mount();
  expect(mockProps.current.problemBinRecovery.writesEnabled).toBe(false);
  expect(mockProps.current.problemBinRecovery.read()).toEqual(saved);
  get.mockResolvedValue({ data: { status: 'unresolved', operation_identity: saved.body.device_event_id } });
  await expect(mockProps.current.problemBinRecovery.check()).rejects.toThrow();
  await expect(mockProps.current.problemBinRecovery.submit('LSU-b', 'PROBLEM', 'routine')).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
  get.mockResolvedValue({ data: receipt(saved.body) }); await mockProps.current.problemBinRecovery.check();
  expect(readPendingProblemBin(scope)).toBeNull();
});
test('account switch during outcome read fences the stale result, including switch back', async () => {
  const view = mount(); let release!: (r: any) => void; let submitted: any;
  post.mockImplementation(async (_url, body) => { submitted = body; return { data: {} }; });
  get.mockImplementation((url) => String(url).endsWith('/outcome') ? new Promise(r => { release = r; }) : Promise.resolve({ data: {} }));
  const oldRecovery = mockProps.current.problemBinRecovery;
  const first = oldRecovery.submit('LSU-a', 'PROBLEM', 'damaged');
  await waitFor(() => expect(release).toBeDefined());
  mockUser = { id: 4, shop_id: 2, role: 'operator' }; view.rerender(<MemoryRouter><WmsOperationsPage /></MemoryRouter>);
  expect(mockProps.current.problemBinRecovery.read()).toBeNull();
  expect(() => oldRecovery.read()).toThrow();
  mockUser = { id: 3, shop_id: 1, role: 'operator' }; view.rerender(<MemoryRouter><WmsOperationsPage /></MemoryRouter>);
  release({ data: receipt(submitted) }); await expect(first).rejects.toThrow();
  expect(readPendingProblemBin(scope)?.body).toEqual(submitted);
});

test('I1 actual host saves v2 exact body before POST and dispatches only its GET receipt',async()=>{
 mockRegistrationEnabled=true;mount();let submitted:any;
 post.mockImplementation(async(url,body)=>{expect(url).toBe('/api/v1/wms/problem-bin/registrations');expect(readPendingProblemBin(scope)?.body).toEqual(body);submitted=body;return {data:{}};});
 get.mockImplementation(async url=>({data:{status:'recorded',operation_identity:submitted?.operation_id,operator_id:3,request:submitted,result:{context:'problem_bin_registration',operation_id:submitted?.operation_id,registration_id:submitted?.operation_id,quantity:1,lasyncro_unit_id:'LSU-a',problem_bin_location:'PROBLEM',source_location:'A',source_status:'stowed'}}}));
 await mockProps.current.problemBinRecovery.registration.submit({operation_id:'12345678-1234-4234-8234-123456789abc',mode:'exact',lasyncro_unit_id:'LSU-a',problem_bin_location:'PROBLEM',custody_version:'v1'});
 expect(readPendingProblemBin(scope)).toBeNull();expect(get).toHaveBeenCalledWith(expect.stringContaining('/problem-bin/registrations/'),expect.anything());
});

test('I2C real host persists aggregate intent before POST and flag-off recovery reads without replay',async()=>{
 mockRegistrationEnabled=true;mockAggregateEnabled=true;const view=mount();
 const body={operation_id:'12345678-1234-4234-8234-123456789abc',mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',product_scan:'SKU',source_location:'A',problem_bin_location:'PROBLEM',quantity:3,custody_version:'a'.repeat(64)};
 post.mockImplementation(async(url,request)=>{expect(url).toBe('/api/v1/wms/problem-bin/registrations');expect(readPendingProblemBin(scope)?.body).toEqual(body);expect(request).toEqual(body);throw new Error('lost response');});
 await expect(mockProps.current.problemBinRecovery.registration.submit(body)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);
 mockAggregateEnabled=false;mockRegistrationEnabled=false;view.rerender(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);
 expect(mockProps.current.problemBinRecovery.registration.aggregate).toBeUndefined();await expect(mockProps.current.problemBinRecovery.registration.submit(body)).rejects.toThrow();
 get.mockResolvedValue({data:{status:'recorded',operation_identity:body.operation_id,operator_id:3,request:body,result:{context:'problem_bin_registration',operation_id:body.operation_id,registration_id:body.operation_id,mode:'quantity',representation:'aggregate_counted',variant_id:body.variant_id,source_location:'A',problem_bin_location:'PROBLEM',quantity:3,custody_version:body.custody_version,count_anchor:'32345678-1234-4234-8234-123456789abc',movement_ids:['42345678-1234-4234-8234-123456789abc','52345678-1234-4234-8234-123456789abc']}}});
 await mockProps.current.problemBinRecovery.check();expect(readPendingProblemBin(scope)).toBeNull();expect(post).toHaveBeenCalledTimes(1);
});
