import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
let mockPaidAccess=false;
beforeEach(()=>{
 mockPaidAccess=false;
 localStorage.clear();
 (axiosInstance.get as jest.Mock).mockClear();
 (axiosInstance.post as jest.Mock).mockReset();
});
const mockOperations=jest.fn(()=> <div>Paid Operations mounted</div>);
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsOperationsPage',()=>({__esModule:true,default:(props:any)=>mockOperations(props)}));
jest.mock('../../../../apps/frontend/src/components/ModuleTabBar',()=>({ModuleTabBar:()=>null}));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved:true, decide:(id:string) => ({allowed:id==='warehouse.free_scan'||(mockPaidAccess&&id==='warehouse.operations'),reason:id==='warehouse.free_scan'?'ALLOWED':'TIER_TOO_LOW',requiredTier:'core'}) }) }));
jest.mock('contexts/AuthContext', () => ({useAuth:()=>({user:{id:9,shop_id:7,role:'admin'}}),AuthContext:require('react').createContext({user:{id:9,shop_id:7,role:'admin'}})}));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements:()=>({tier:'starter',billingCurrency:'USD'}) }));
jest.mock('api/axiosConfig',()=>({axiosInstance:{get:jest.fn(),post:jest.fn()}}));
jest.mock('../../../../apps/frontend/src/analytics/adapter',()=>({sendEvent:jest.fn()}));
import { axiosInstance } from 'api/axiosConfig';
import WmsFT2Page from 'pages/ft2-pages/WmsFT2Page';
import FreeScanPage from 'pages/ft2-pages/FreeScanPage';
test('Starter discovers all modes, scans only narrow endpoint and cannot initiate upgrades',async()=>{
 const scanBody={status:'found',matches:[{kind:'product',variant_id:'v1',product_name:'Widget',variant:'Blue',sku:'SKU',barcode:'123',image_url:null,stock:{state:'positive',quantity:2,locations:[{quantity:2,location_code:'BIN'}]}}]};
 // The canonical Product detail (VariantDetailModalBody) reads the inventory.core catalog, a read-only
 // products-module endpoint with no tier minimum; it is the only GET allowed besides /scan-info.
 (axiosInstance.get as jest.Mock).mockImplementation((url:string)=>Promise.resolve({data:url==='/api/v1/wms/scan-info'?scanBody:{variants:[{lasyncro_variant_id:'v1',lasyncro_product_id:'p1',product_title:'Widget',variant_title:'Blue',sku:'SKU',barcode:'123',lasyncro_barcode:null,image_url:null,has_inventory_record:true,on_hand_quantity:2,available_quantity:2,reserved_quantity:0,sellable_quantity:2,unit_cost:null,cost_state:'unavailable',scan_identity_issue:false}]}}));
 const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
 render(<QueryClientProvider client={qc}><MemoryRouter><FreeScanPage/></MemoryRouter></QueryClientProvider>);
 fireEvent.click(screen.getByRole('button',{name:'Free Scan'}));
 expect(screen.getAllByRole('listitem')).toHaveLength(4);
 expect(screen.getByRole('button',{name:'Free Stow'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:'Free Stow'}));
 expect(mockOperations).not.toHaveBeenCalled();
 expect(axiosInstance.get).not.toHaveBeenCalled();
 expect(axiosInstance.post).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Reconcile Inventory'}));
 expect(screen.queryByRole('button',{name:/Upgrade to/})).not.toBeInTheDocument();
 expect(axiosInstance.get).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:/close/i}));
 fireEvent.click(screen.getByRole('button',{name:'Free Scan'}));
 fireEvent.click(screen.getByRole('button',{name:'Scan Info'}));
 const input=screen.getByRole('textbox',{name:'Scan Info barcode'});
 fireEvent.change(input,{target:{value:'123'}});fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(screen.getAllByText('Widget').length).toBeGreaterThan(0));
 expect(input).toHaveValue('');
 await waitFor(()=>expect(input).toHaveFocus());
 const getUrls=(axiosInstance.get as jest.Mock).mock.calls.map(c=>c[0]);
 expect(getUrls.filter(u=>u==='/api/v1/wms/scan-info')).toHaveLength(1);
 expect(getUrls.every(u=>u==='/api/v1/wms/scan-info'||u==='/api/v1/modules/products/items')).toBe(true);
 expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/scan-info',expect.objectContaining({params:{scan:'123'}}));
 expect(axiosInstance.post).not.toHaveBeenCalled();
 // Scan Info is strictly read-only even for owner/admin: no cost edit, no label print, no workflow action.
 expect(screen.queryByRole('button',{name:/edit cost|print|open order in pack|put-away/i})).not.toBeInTheDocument();
});

test('direct Starter warehouse route never mounts paid Operations',async()=>{
 mockOperations.mockClear();
 render(<MemoryRouter initialEntries={['/warehouse']}><Routes><Route path="/warehouse/*" element={<WmsFT2Page/>}/></Routes></MemoryRouter>); // canonical mount (2M.6)
 expect(await screen.findByRole('button',{name:'Free Scan'})).toBeInTheDocument();
 expect(mockOperations).not.toHaveBeenCalled();
 expect(screen.queryByText('Paid Operations mounted')).not.toBeInTheDocument();
});

const stowBody = { operation_id: '12345678-1234-4234-8234-123456789abc', source_scan: 'A', destination_scan: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' };
const stowKey = 'sf:free-stow-pending:v1:7:9';
const stowReceipt = { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: stowBody.operation_id, request: stowBody,
 result: { operation_id: stowBody.operation_id, context: 'free_stow', quantity: 1, source_location: 'A', destination_location: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' } };
function pendingMovement() {
 localStorage.setItem(stowKey, JSON.stringify({ version: 1, shopId: 7, userId: 9, body: stowBody }));
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
}
test('Starter downgrade recovers an exact same-actor movement with GET only and no paid host',async()=>{
 localStorage.clear(); pendingMovement(); mockOperations.mockClear(); (axiosInstance.get as jest.Mock).mockClear().mockResolvedValue({data:stowReceipt});
 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);
 await screen.findByText('Previous movement confirmed.');
 expect(localStorage.getItem(stowKey)).toBeNull(); expect(mockOperations).not.toHaveBeenCalled();
 expect(axiosInstance.get).toHaveBeenCalledTimes(1);
 expect(axiosInstance.get).toHaveBeenCalledWith(`/api/v1/wms/free-stow/operations/${stowBody.operation_id}/outcome`,expect.objectContaining({_retry:true}));
});
test('Starter preserves unresolved and foreign-actor receipts across remount without replay',async()=>{
 localStorage.clear(); pendingMovement(); (axiosInstance.get as jest.Mock).mockResolvedValue({data:{...stowReceipt,operator_id:10}});
 const first=render(<MemoryRouter><FreeScanPage/></MemoryRouter>);
 await screen.findByText('Movement confirmation remains pending. Do not repeat it.');
 expect(localStorage.getItem(stowKey)).not.toBeNull(); first.unmount();
 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);
 await screen.findByText('Movement confirmation remains pending. Do not repeat it.');
 expect(screen.queryByRole('textbox')).not.toBeInTheDocument(); localStorage.clear();
});
test('Starter account change/unmount cannot clear a late movement receipt',async()=>{
 localStorage.clear(); pendingMovement(); let resolve!:(value:any)=>void;
 (axiosInstance.get as jest.Mock).mockImplementation(()=>new Promise(r=>{resolve=r;}));
 const view=render(<MemoryRouter><FreeScanPage/></MemoryRouter>);
 await waitFor(()=>expect(resolve).toBeDefined()); view.unmount(); resolve({data:stowReceipt});
 await waitFor(()=>expect(localStorage.getItem(stowKey)).not.toBeNull()); localStorage.clear();
});

test('RC02B Starter recovers v2 quantity by GET only without mounting the paid host',async()=>{
 localStorage.clear();const body={operation_id:'32345678-1234-4234-8234-123456789abc',mode:'quantity',representation:'aggregate_counted',source_scan:'A',destination_scan:'B',product_scan:'EAN',variant_id:'11111111-1111-4111-8111-111111111111',quantity:3,custody_version:'a'.repeat(64)};
 localStorage.setItem(stowKey,JSON.stringify({version:2,shopId:7,userId:9,body}));Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
 (axiosInstance.get as jest.Mock).mockClear().mockResolvedValue({data:{status:'recorded',shop_id:7,operator_id:9,operation_identity:body.operation_id,request:body,result:{context:'free_stow',operation_id:body.operation_id,mode:'quantity',representation:'aggregate_counted',variant_id:body.variant_id,quantity:3,custody_version:body.custody_version,source_location:'A',destination_location:'B',verification:'aggregate_count',scanned_unit_ids:[]}}});mockOperations.mockClear();
 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);
 await screen.findByText('Previous movement confirmed.');expect(localStorage.getItem(stowKey)).toBeNull();expect(mockOperations).not.toHaveBeenCalled();expect(axiosInstance.get).toHaveBeenCalledTimes(1);localStorage.clear();
});

test('I1 revoked PC access on Starter can confirm settlement through GET only',async()=>{
 localStorage.clear();const id='12345678-1234-4234-8234-123456789abc';const request={operation_id:id,registration_id:id,action:'write_off',problem_bin_scan:'PB',lasyncro_unit_id:'LSU-a',write_off_reason:'damaged'};
 const key='sf:problem-bin-settlement:v1:7:9';localStorage.setItem(key,JSON.stringify({version:1,shopId:7,userId:9,expectedBin:'PB',kind:'registration',request}));
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
 (axiosInstance.get as jest.Mock).mockClear().mockResolvedValue({data:{status:'recorded',operation_identity:id,operator_id:9,request,result:{registration_id:id,quantity:1,remaining_quantity:0,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',outcome:'written_off'}}});mockOperations.mockClear();
 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);await screen.findByText('Settlement confirmed.');expect(localStorage.getItem(key)).toBeNull();expect(mockOperations).not.toHaveBeenCalled();expect(axiosInstance.get).toHaveBeenCalledTimes(1);expect(axiosInstance.get).toHaveBeenCalledWith(`/api/v1/wms/problem-bin/registration-resolutions/${id}/outcome`,expect.objectContaining({_retry:true}));
});

test('I1 Core can recover its own unsettled response after PC revocation without reopening PC',async()=>{
 localStorage.clear();mockPaidAccess=true;const id='12345678-1234-4234-8234-123456789abc';const request={operation_id:id,registration_id:id,action:'write_off',problem_bin_scan:'PB',lasyncro_unit_id:'LSU-a',write_off_reason:'damaged'};const key='sf:problem-bin-settlement:v1:7:9';localStorage.setItem(key,JSON.stringify({version:1,shopId:7,userId:9,expectedBin:'PB',kind:'registration',request}));
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
 (axiosInstance.get as jest.Mock).mockClear().mockResolvedValue({data:{status:'recorded',operation_identity:id,operator_id:9,request,result:{registration_id:id,quantity:1,remaining_quantity:0,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',outcome:'written_off'}}});
 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);await screen.findByText('Settlement confirmed.');expect(localStorage.getItem(key)).toBeNull();expect(axiosInstance.get).toHaveBeenCalledTimes(1);expect(String((axiosInstance.get as jest.Mock).mock.calls[0][0])).toContain('/registration-resolutions/');
});


const reportKey='sf:problem-bin-pending:v1:7:9';

const reportBody={
 device_event_id:stowBody.operation_id,
 lasyncro_unit_id:'LSU-a',
 problem_bin_location:'PB',
 quarantine_reason:'damaged'
};

const reportPending={
 version:1,shopId:7,userId:9,
 context:'free_scan',body:reportBody
};

const registrationBody={
 operation_id:stowBody.operation_id,
 mode:'exact',
 lasyncro_unit_id:'LSU-a',
 problem_bin_location:'PB',
 custody_version:'v1'
};

const registrationPending={
 ...reportPending,version:2,body:registrationBody
};

test.each(['movement','legacy report','registration'])(
 'RC1330 Starter resolves uncommitted %s without inventory mutation',
 async kind=>{
  pendingMovement();

  const movement=kind==='movement';

  if(!movement){
   localStorage.removeItem(stowKey);

   localStorage.setItem(
    reportKey,JSON.stringify(kind==='legacy report'
     ?reportPending:registrationPending)
   );
  }

  const key=movement?stowKey:reportKey;
  const before=localStorage.getItem(key);

  const body=movement?stowBody:kind==='legacy report'
   ?reportBody:registrationBody;

  const id=stowBody.operation_id;

  (axiosInstance.get as jest.Mock).mockResolvedValue({
   data:{status:'unresolved',operation_identity:id}
  });

  (axiosInstance.post as jest.Mock).mockResolvedValue({
   data:{
    status:'not_committed',
    operation_identity:id,
    shop_id:7,operator_id:9,
    request:body
   }
  });

  mockOperations.mockClear();

  render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

  await screen.findByText(movement
   ?'Previous movement was not recorded. Resume when warehouse access returns.'
   :'Previous report was not recorded. Resume when warehouse access returns.');

  expect(localStorage.getItem(key)).toBe(before);
  expect(mockOperations).not.toHaveBeenCalled();

  const path=movement
   ?`/api/v1/wms/free-stow/operations/${id}/resolve-outcome`
   :`/api/v1/wms/problem-bin/${kind==='legacy report'?'operations':'registrations'}/${id}/resolve-outcome`;

  expect(axiosInstance.post).toHaveBeenCalledTimes(1);

  expect(axiosInstance.post).toHaveBeenCalledWith(
   path,body,expect.objectContaining({_retry:true})
  );

  fireEvent(window,new Event('focus'));
  fireEvent(window,new Event('online'));
  fireEvent(window,new Event('storage'));

  expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  expect(axiosInstance.get).toHaveBeenCalledTimes(1);

  expect(screen.queryByText('Previous movement confirmed.')).not.toBeInTheDocument();
  expect(screen.queryByText('Previous report confirmed.')).not.toBeInTheDocument();
 }
);

test('RC1330 Starter recovers committed legacy report through GET only',async()=>{
 pendingMovement();
 localStorage.removeItem(stowKey);
 localStorage.setItem(reportKey,JSON.stringify(reportPending));

 (axiosInstance.get as jest.Mock).mockResolvedValue({
  data:{
   status:'recorded',
   operation_identity:reportBody.device_event_id,
   operator_id:9,
   result:{
    context:'free_scan',
    ...reportBody,
    problem_task_id:'22345678-1234-4234-8234-123456789abc',
    source_location:'SRC',
    source_status:'stowed'
   }
  }
 });

 mockOperations.mockClear();

 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

 await screen.findByText('Previous report confirmed.');

 expect(localStorage.getItem(reportKey)).toBeNull();
 expect(axiosInstance.post).not.toHaveBeenCalled();
 expect(mockOperations).not.toHaveBeenCalled();
});

test('RC1330 Starter rejects foreign unresolved identity before terminal POST',async()=>{
 pendingMovement();

 const before=localStorage.getItem(stowKey);

 (axiosInstance.get as jest.Mock).mockResolvedValue({
  data:{
   status:'unresolved',
   operation_identity:'22345678-1234-4234-8234-123456789abc'
  }
 });

 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

 await screen.findByText(
  'Movement confirmation remains pending. Do not repeat it.'
 );

 expect(localStorage.getItem(stowKey)).toBe(before);
 expect(axiosInstance.post).not.toHaveBeenCalled();
});

test('RC1330 Starter resumes recovery automatically after connection returns',async()=>{
 pendingMovement();

 let online=false;
 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 (axiosInstance.get as jest.Mock).mockResolvedValue({
  data:stowReceipt
 });

 const view=render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

 try{
  await screen.findByText('Waiting for connection.');

  expect(axiosInstance.get).not.toHaveBeenCalled();
  expect(axiosInstance.post).not.toHaveBeenCalled();

  online=true;
  fireEvent(window,new Event('online'));

  await screen.findByText('Previous movement confirmed.');

  expect(localStorage.getItem(stowKey)).toBeNull();
  expect(axiosInstance.post).not.toHaveBeenCalled();
 }finally{
  view.unmount();

  if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});


test('RC1330 Starter retains terminally closed settlement without repeating disposition',async()=>{
 const id='12345678-1234-4234-8234-123456789abc';

 const request={
  operation_id:id,
  registration_id:id,
  action:'write_off',
  problem_bin_scan:'PB',
  lasyncro_unit_id:'LSU-a',
  write_off_reason:'damaged'
 };

 pendingMovement();
 localStorage.removeItem(stowKey);

 const key='sf:problem-bin-settlement:v1:7:9';

 localStorage.setItem(key,JSON.stringify({
  version:1,shopId:7,userId:9,
  expectedBin:'PB',kind:'registration',request
 }));

 const before=localStorage.getItem(key);

 (axiosInstance.get as jest.Mock).mockResolvedValue({
  data:{status:'unresolved',operation_identity:id}
 });

 (axiosInstance.post as jest.Mock).mockResolvedValue({
  data:{
   status:'not_committed',
   operation_identity:id,
   operator_id:9,
   request
  }
 });

 mockOperations.mockClear();

 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

 await screen.findByText(
  'Previous settlement was not recorded. Resume when resolution access returns.'
 );

 expect(localStorage.getItem(key)).toBe(before);
 expect(mockOperations).not.toHaveBeenCalled();
 expect(axiosInstance.post).toHaveBeenCalledTimes(1);

 expect(axiosInstance.post).toHaveBeenCalledWith(
  `/api/v1/wms/problem-bin/registration-resolutions/${id}/resolve-outcome`,
  request,expect.objectContaining({_retry:true})
 );

 fireEvent(window,new Event('focus'));
 fireEvent(window,new Event('online'));
 fireEvent(window,new Event('storage'));

 expect(axiosInstance.post).toHaveBeenCalledTimes(1);
 expect(screen.queryByText('Settlement confirmed.')).not.toBeInTheDocument();
});

test('RC1330 Starter refuses foreign settlement receipt without terminal POST',async()=>{
 const id='12345678-1234-4234-8234-123456789abc';

 pendingMovement();
 localStorage.removeItem(stowKey);

 const key='sf:problem-bin-settlement:v1:7:9';

 localStorage.setItem(key,JSON.stringify({
  version:1,shopId:7,userId:9,
  expectedBin:'PB',kind:'legacy',
  request:{
   operation_id:id,problem_task_id:id,
   action:'release',problem_bin_scan:'PB',
   lasyncro_unit_id:'LSU-a',destination_scan:'DEST'
  }
 }));

 const before=localStorage.getItem(key);

 (axiosInstance.get as jest.Mock).mockResolvedValue({
  data:{
   status:'unresolved',
   operation_identity:id,
   operator_id:10
  }
 });

 render(<MemoryRouter><FreeScanPage/></MemoryRouter>);

 await screen.findByText(
  'Settlement confirmation remains pending. Do not repeat it.'
 );

 expect(localStorage.getItem(key)).toBe(before);
 expect(axiosInstance.post).not.toHaveBeenCalled();
 expect(screen.queryByText('Settlement confirmed.')).not.toBeInTheDocument();
});

test('Starter confirms its interrupted physical collection through the read-only receipt route', async () => {
  const operation_id = '12345678-1234-4234-8234-123456789abc';
  const registration = '22345678-1234-4234-8234-123456789abc';
  const pending = { action: 'collect', operation_id, unit: 'LSU-a', registration };
  const key = 'sf:problem-bin:physical-presence:7:9';
  localStorage.setItem(key, JSON.stringify(pending));
  Object.defineProperty(navigator, 'locks', {
    configurable: true, value: { request: async (_key: string, _options: object, run: (lock: object) => unknown) => run({}) },
  });
  (axiosInstance.get as jest.Mock).mockResolvedValue({ data: {
    status: 'recorded', request: pending, result: { action: 'collect', operation_id, location: 'PB' },
  } });
  render(<MemoryRouter><FreeScanPage /></MemoryRouter>);
  expect(await screen.findByText('Previous Problem Bin scan confirmed.')).toBeInTheDocument();
  expect(axiosInstance.get).toHaveBeenCalledWith(
    `/api/v1/wms/problem-bin/physical-presence/${operation_id}/outcome`, expect.objectContaining({ _retry: true }),
  );
  expect(axiosInstance.post).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBeNull();
});
