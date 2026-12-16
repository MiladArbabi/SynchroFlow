import { readPendingProblemBin, savePendingProblemBin } from '../../../../modules/wms/src/ui/problemBinPendingRecovery';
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
import { FreeScanExecutionProvider } from 'runtime/freeScan/FreeScanExecutionProvider';

// L1.3 FS-D35/D36 — the Free Stow, Problem Bin and physical-presence
// authorities moved from the page to the persistent shell owner. The page
// still hands the SAME shared instances to WmsModuleFT2, so every guarantee
// below is asserted through the real page under the real owner.
function ShellHostedOperationsPage() {
  return <FreeScanExecutionProvider><WmsOperationsPage/></FreeScanExecutionProvider>;
}
import { readPendingFreeStow } from '../../../../modules/wms/src/ui/freeStowPendingRecovery';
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
let mockRecountTasks:any[]=[];
let mockRecountLocked=false;
let mockRecountReadable=true;
const mockRefreshRecountTasks=jest.fn();
let mockUser = { id: 3, shop_id: 1, role: 'operator' };
let mockEnabled = true;
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true }) }) }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => true, hasResolved: true }) }));
jest.mock('pages/wms/useWms', () => ({
  useWms: () => ({
    problemBinEnabled: mockEnabled,
    problemBinRegistrationEnabled: mockEnabled,
    problemBinAggregateEnabled: mockEnabled, data: { batches: [] }, isLoading: false, isError: false, refetch: jest.fn(), stowTasks: [], settings: null,
    openReceiveJobs: [], recountTasks: mockRecountTasks, recountLocked: mockRecountLocked,
    recountRecoveryReadable:mockRecountReadable,
    refreshRecountTasks:mockRefreshRecountTasks, recountTasksSettled: true,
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

beforeEach(() => {
 mockRecountTasks=[];mockRecountLocked=false;
 mockRecountReadable=true;
 mockRefreshRecountTasks.mockReset();
 localStorage.clear(); jest.clearAllMocks(); mockUser = { id: 3, shop_id: 1, role: 'operator' };
 get.mockResolvedValue({data:{enabled:true}});post.mockResolvedValue({data:{}});
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
});
test('real host scopes the pending request, uses dedicated routes and waits for GET receipt',async()=>{
 const view=render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,{wrapper:wrapper()});
 await waitFor(()=>expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true));
 const body={source_scan:'A',destination_scan:'B',lasyncro_unit_id:'LSU-a',custody_version:'v1'};
 get.mockImplementation(async(url:string)=>{
  const p=readPendingFreeStow(scope)!;
  expect(url).toBe(`/api/v1/wms/free-stow/operations/${p.body.operation_id}/outcome`);
  return {data:{status:'recorded',shop_id:1,operator_id:3,operation_identity:p.body.operation_id,request:p.body,
   result:{operation_id:p.body.operation_id,context:'free_stow',quantity:1,source_location:'A',destination_location:'B',lasyncro_unit_id:'LSU-a',custody_version:'v1'}}};
 });
 await mockProps.current.freeStowRecovery.submit(body);
 expect(post).toHaveBeenCalledTimes(1);expect(post).toHaveBeenCalledWith('/api/v1/wms/free-stow/placements',expect.objectContaining(body),expect.objectContaining({_retry:true}));
 expect(readPendingFreeStow(scope)).toBeNull();view.unmount();
});
test('old scoped adapter cannot dispatch after account change',async()=>{
 const view=render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,{wrapper:wrapper()});
 await waitFor(()=>expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true));const old=mockProps.current.freeStowRecovery;
 mockUser={id:4,shop_id:2,role:'operator'};view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);
 await expect(old.submit({source_scan:'A',destination_scan:'B',lasyncro_unit_id:'LSU-a',custody_version:'v1'})).rejects.toThrow(/Account changed|unavailable/);
 expect(post).not.toHaveBeenCalled();view.unmount();
});

test('RC02B host persists v2 and counts only the matching quantity receipt',async()=>{
 const view=render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,{wrapper:wrapper()});await waitFor(()=>expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true));
 const body={mode:'quantity',representation:'aggregate_counted',source_scan:'A',destination_scan:'B',product_scan:'EAN',variant_id:'11111111-1111-4111-8111-111111111111',quantity:3,custody_version:'a'.repeat(64)};
 post.mockImplementation(async(_url,b)=>{const p=readPendingFreeStow(scope)!;expect(p.version).toBe(2);expect(p.body).toEqual(b);return{data:{}};});
 get.mockImplementation(async(url)=>{const p=readPendingFreeStow(scope)!;expect(url).toContain('/outcome');return{data:{status:'recorded',shop_id:1,operator_id:3,operation_identity:p.body.operation_id,request:p.body,result:{context:'free_stow',operation_id:p.body.operation_id,...body,source_location:'A',destination_location:'B',verification:'aggregate_count',scanned_unit_ids:[]}}};});
 await expect(mockProps.current.freeStowRecovery.submit(body)).resolves.toEqual({quantity:3});expect(post).toHaveBeenCalledTimes(1);expect(readPendingFreeStow(scope)).toBeNull();view.unmount();
});


test('RC1330 real host resolves the durable movement without replaying placement',async()=>{
  const view=render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,{wrapper:wrapper()});
  await waitFor(()=>expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true));
  const recovery=mockProps.current.freeStowRecovery;

  post.mockRejectedValueOnce(new Error('lost response'));

  await expect(recovery.submit({
    source_scan:'A',destination_scan:'B',
    lasyncro_unit_id:'LSU-a',custody_version:'v1'
  })).rejects.toThrow();

  const pending=readPendingFreeStow(scope)!;
  post.mockResolvedValueOnce({data:{
    status:'not_committed',shop_id:1,operator_id:3,
    operation_identity:pending.body.operation_id,request:pending.body
  }});

  await expect(recovery.resolve()).resolves.toEqual({
    status:'not_committed',pending
  });

  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith(
    `/api/v1/wms/free-stow/operations/${pending.body.operation_id}/resolve-outcome`,
    pending.body,expect.objectContaining({_retry:true})
  );

  expect(readPendingFreeStow(scope)).toEqual(pending);

  const closure={
    status:'not_committed',shop_id:1,operator_id:3,
    operation_identity:pending.body.operation_id,request:pending.body
  };

  post.mockResolvedValueOnce({data:closure});
  post.mockResolvedValueOnce({data:{}});

  get.mockImplementation(async()=>{
    const next=readPendingFreeStow(scope)!;
    expect(next.body.operation_id).not.toBe(pending.body.operation_id);
    return {data:{
      status:'recorded',shop_id:1,operator_id:3,
      operation_identity:next.body.operation_id,request:next.body,
      result:{
        context:'free_stow',operation_id:next.body.operation_id,
        quantity:1,source_location:'A',destination_location:'B',
        lasyncro_unit_id:'LSU-a',custody_version:'v1'
      }
    }};
  });

  await expect(recovery.submit({
    source_scan:'A',destination_scan:'B',
    lasyncro_unit_id:'LSU-a',custody_version:'v1'
  },pending)).resolves.toEqual({quantity:1});

  expect(post).toHaveBeenCalledTimes(4);
  expect(post.mock.calls[3][0]).toBe('/api/v1/wms/free-stow/placements');
  expect(post.mock.calls[3][1].operation_id).not.toBe(pending.body.operation_id);
  expect(readPendingFreeStow(scope)).toBeNull();
  view.unmount();
});


test('RC1330 host publishes operation identity only after durable persistence',async()=>{
  const view=render(
    <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
    {wrapper:wrapper()}
  );

  await waitFor(()=>expect(
    mockProps.current.freeStowRecovery.writesEnabled
  ).toBe(true));

  const recovery=mockProps.current.freeStowRecovery;
  const body={
    source_scan:'A',destination_scan:'B',
    lasyncro_unit_id:'LSU-a',custody_version:'v1'
  };

  const observe=jest.fn(p=>{
    expect(readPendingFreeStow(scope)).toEqual(p);
  });

  const storage=jest.spyOn(Storage.prototype,'setItem')
    .mockImplementation(()=>{throw new Error('quota');});

  try{
    await expect(recovery.submit(body,undefined,observe))
      .rejects.toThrow();
  }finally{
    storage.mockRestore();
  }

  expect(observe).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  expect(readPendingFreeStow(scope)).toBeNull();

  post.mockRejectedValueOnce(new Error('lost response'));

  await expect(recovery.submit(body,undefined,observe))
    .rejects.toThrow();

  expect(observe).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledWith(readPendingFreeStow(scope));
  expect(post).toHaveBeenCalledTimes(1);

  view.unmount();
});


test('FS-D50 connectivity failure does not revoke commercial Free Stow admission',async()=>{
  get.mockImplementation(async(url:string)=>{
    if(url.includes('/free-stow/operations/')) throw new Error('Connection unavailable');
    return {data:{}};
  });
  const view=render(
    <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
    {wrapper:wrapper()}
  );

  try{
    await waitFor(()=>expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true));
    await expect(mockProps.current.freeStowRecovery.probeConnection()).rejects.toThrow('Connection unavailable');
    expect(mockProps.current.freeStowRecovery.writesEnabled).toBe(true);
    expect(get.mock.calls.some(([url])=>url==='/api/v1/wms/free-stow/preview')).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(readPendingFreeStow(scope)).toBeNull();
  }finally{view.unmount();}
});


test('the host closes an interrupted historical registration without creating a new accounting write', async () => {
  const body = {
    operation_id: '12345678-1234-4234-8234-123456789abc',
    mode: 'exact' as const, lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PB', custody_version: 'v1',
  };
  const pending = { ...scope, version: 2 as const, context: 'free_scan' as const, body };
  savePendingProblemBin(pending);
  render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>, { wrapper: wrapper() });
  const recovery = mockProps.current.problemBinRecovery;
  expect(recovery.writesEnabled).toBe(false);
  expect(recovery.read()).toEqual(pending);
  post.mockResolvedValueOnce({ data: {
    status: 'not_committed', operation_identity: body.operation_id, operator_id: 3, request: body,
  } });
  await expect(recovery.resolve()).resolves.toEqual({ status: 'not_committed', pending });
  await expect(recovery.registration.submit(body)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    `/api/v1/wms/problem-bin/registrations/${body.operation_id}/resolve-outcome`,
    body, expect.objectContaining({ _retry: true }),
  );
  expect(readPendingProblemBin(scope)).toBeNull();
});

test('the host recovers historical quarantine without replaying the write', async () => {
  const body = { device_event_id: '12345678-1234-4234-8234-123456789abc',
    lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PB', quarantine_reason: 'damaged' as const };
  const pending = { ...scope, version: 1 as const, context: 'free_scan' as const, body };
  savePendingProblemBin(pending);
  render(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>, { wrapper: wrapper() });
  const recovery = mockProps.current.problemBinRecovery;
  expect(recovery.read()).toEqual(pending);
  await expect(recovery.submit('LSU-b', 'PB', 'routine')).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce({ data: {
    status: 'not_committed', operation_identity: body.device_event_id, operator_id: 3, request: body,
  } });
  await expect(recovery.resolve()).resolves.toEqual({ status: 'not_committed', pending });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    `/api/v1/wms/problem-bin/operations/${body.device_event_id}/resolve-outcome`,
    body, expect.objectContaining({ _retry: true }),
  );
  expect(readPendingProblemBin(scope)).toBeNull();
});

test('RC1330 Problem Bin connection probe is read-only and validates the response identity',async()=>{
 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 try{
  const recovery=mockProps.current.problemBinRecovery;

  get.mockImplementation(async(url:string)=>{
   const match=url.match(/\/registrations\/([^/]+)\/outcome$/);

   if(match)return {data:{
    status:'unresolved',operation_identity:match[1]
   }};

   return {data:{enabled:true}};
  });

  await expect(recovery.probeConnection()).resolves.toBeUndefined();

  expect(post).not.toHaveBeenCalled();
  expect(readPendingProblemBin(scope)).toBeNull();

  get.mockResolvedValueOnce({data:{
   status:'unresolved',operation_identity:'wrong'
  }});

  await expect(recovery.probeConnection()).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();
 }finally{view.unmount();}
});


const recountTaskId='12345678-1234-4234-8234-123456789abc';
const recountLineId='22345678-1234-4234-8234-123456789abc';
const recountGeneration='32345678-1234-4234-8234-123456789abc';
const recountPendingKey='sf:recount-pending:v1:1:3';

const ordinaryTask={
 recount_task_id:recountTaskId,
 purpose:'cycle_count',
 status:'counting',
 claimed_by:3,
 claim_generation:recountGeneration
};

test('RC1330 real host exposes scoped ordinary recount transport',async()=>{
 mockRecountTasks=[ordinaryTask];

 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 await waitFor(()=>expect(mockProps.current.recountRecovery).toBeDefined());

 const recovery=mockProps.current.recountRecovery;

 expect(recovery.scopeKey).toMatch(/^1:3:/);

 get.mockImplementation(async(url:string)=>{
  if(!url.includes('/recount-tasks/'))
   return {data:{enabled:true}};

  const p=JSON.parse(localStorage.getItem(recountPendingKey)!);

  expect(url).toBe(
   `/api/v1/wms/recount-tasks/${recountTaskId}/operations/${p.request.operation_id}`
  );

  return {data:{
   status:'recorded',
   operation_identity:p.request.operation_id,
   shop_id:1,operator_id:3,
   request:p.request,
   result:{recount_line_id:recountLineId,recorded:true}
  }};
 });

 await expect(recovery.submit(
  recountTaskId,'count',recountGeneration,{
   line_id:recountLineId,
   counted_quantity:0,
   count_method:'bin_quantity'
  }
 )).resolves.toEqual({
  action:'count',
  result:{recount_line_id:recountLineId,recorded:true}
 });

 expect(post).toHaveBeenCalledWith(
  `/api/v1/wms/recount-tasks/${recountTaskId}/lines/${recountLineId}/count`,
  expect.objectContaining({
   counted_quantity:0,
   claim_generation:recountGeneration,
   operation_id:expect.any(String)
  }),
  expect.objectContaining({_retry:true})
 );

 expect(recovery.read()).toBeNull();

 view.unmount();
});

test('RC1330 host rejects Opening Inventory and unknown tasks',async()=>{
 mockRecountTasks=[{
  ...ordinaryTask,purpose:'opening_inventory'
 }];

 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 const recovery=mockProps.current.recountRecovery;

 for(const taskId of [
  recountTaskId,
  recountLineId
 ]){
  await expect(recovery.submit(
   taskId,'finish',recountGeneration,{}
  )).rejects.toThrow();
 }

 expect(post).not.toHaveBeenCalled();
 expect(localStorage.getItem(recountPendingKey)).toBeNull();

 view.unmount();
});

test('RC1330 host blocks locked recount and obsolete account adapter',async()=>{
 mockRecountTasks=[ordinaryTask];

 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 const previous=mockProps.current.recountRecovery;

 mockRecountLocked=true;

 view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);

 await expect(previous.submit(
  recountTaskId,'finish',recountGeneration,{}
 )).rejects.toThrow();

 mockRecountLocked=false;
 mockUser={id:4,shop_id:2,role:'operator'};

 view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);

 await expect(previous.submit(
  recountTaskId,'finish',recountGeneration,{}
 )).rejects.toThrow();

 expect(post).not.toHaveBeenCalled();
 expect(localStorage.getItem(recountPendingKey)).toBeNull();

 view.unmount();
});


test('RC1330 authoritative refresh works during transient query lock',async()=>{
 mockRecountTasks=[ordinaryTask];
 mockRecountLocked=true;

 mockRefreshRecountTasks.mockResolvedValue([{
  ...ordinaryTask,assigned_to:3
 }]);

 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 const recovery=mockProps.current.recountRecovery;

 await expect(recovery.refreshTask(recountTaskId)).resolves.toEqual({
  recount_task_id:recountTaskId,
  status:'counting',
  claim_generation:recountGeneration,
  claimed_by:3,
  assigned_to:3
 });

 expect(mockRefreshRecountTasks).toHaveBeenCalledTimes(1);

 // Recovery read access does not independently unlock mutations.
 await expect(recovery.submit(
  recountTaskId,'finish',recountGeneration,{}
 )).rejects.toThrow();

 expect(post).not.toHaveBeenCalled();

 view.unmount();
});

test('RC1330 task refresh refuses stale account and revoked entitlement',async()=>{
 mockRecountTasks=[ordinaryTask];

 mockRefreshRecountTasks.mockResolvedValue([{
  ...ordinaryTask,assigned_to:3
 }]);

 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 const previous=mockProps.current.recountRecovery;

 mockRecountReadable=false;
 mockRecountLocked=true;

 view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);

 await expect(previous.refreshTask(recountTaskId)).rejects.toThrow();

 expect(mockRefreshRecountTasks).not.toHaveBeenCalled();

 mockRecountReadable=true;
 mockRecountLocked=false;
 mockUser={id:4,shop_id:2,role:'operator'};

 view.rerender(<MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>);

 await expect(previous.refreshTask(recountTaskId)).rejects.toThrow();

 expect(mockRefreshRecountTasks).not.toHaveBeenCalled();
 expect(post).not.toHaveBeenCalled();

 view.unmount();
});

test('RC1330 task refresh recovers opening counts but never returns malformed ownership',async()=>{
 const view=render(
  <MemoryRouter><ShellHostedOperationsPage/></MemoryRouter>,
  {wrapper:wrapper()}
 );

 const recovery=mockProps.current.recountRecovery;

 mockRefreshRecountTasks.mockResolvedValue([]);

 await expect(recovery.refreshTask(recountTaskId))
  .resolves.toBeNull();

 // #1341 (2026-12-04) made opening-inventory counts recoverable: a well-formed
 // opening row refreshes like any count; malformed ownership still fails closed.
 mockRefreshRecountTasks.mockResolvedValue([{...ordinaryTask,assigned_to:3,purpose:'opening_inventory'}]);
 await expect(recovery.refreshTask(recountTaskId))
  .resolves.toMatchObject({recount_task_id:recountTaskId,assigned_to:3});

 for(const row of [
  {...ordinaryTask,assigned_to:3,claim_generation:'invalid'},
  {...ordinaryTask,assigned_to:3,claimed_by:'3'}
 ]){
  mockRefreshRecountTasks.mockResolvedValue([row]);

  await expect(recovery.refreshTask(recountTaskId)).rejects.toThrow();
 }

 expect(post).not.toHaveBeenCalled();

 view.unmount();
});
