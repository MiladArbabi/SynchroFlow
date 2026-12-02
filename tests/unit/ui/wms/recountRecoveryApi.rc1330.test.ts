import {axiosInstance} from '../../../../apps/frontend/src/api/axiosConfig';

import {
 createRecountRecovery,
 parseRecountRecorded
} from '../../../../apps/frontend/src/pages/wms/recountRecoveryApi';

import {
 canonicalRecountRequest,
 readPendingRecount,
 type PendingRecount,
 type RecountRequest,
 type RecountAction
} from '../../../../modules/wms/src/ui/recountPendingRecovery';

let mockGeneration=11;

jest.mock('../../../../apps/frontend/src/utils/authStore',()=>({
 getSessionGeneration:()=>mockGeneration
}));

jest.mock('../../../../apps/frontend/src/api/axiosConfig',()=>({
 axiosInstance:{get:jest.fn(),post:jest.fn()}
}));

const get=axiosInstance.get as jest.Mock;
const post=axiosInstance.post as jest.Mock;

const scope={shopId:7,userId:9};
const task='12345678-1234-4234-8234-123456789abc';
const line='22345678-1234-4234-8234-123456789abc';
const claim='32345678-1234-4234-8234-123456789abc';
const event='42345678-1234-4234-8234-123456789abc';
const variant='52345678-1234-4234-8234-123456789abc';
const finding='62345678-1234-4234-8234-123456789abc';
const base=`/api/v1/wms/recount-tasks/${task}`;
const storageKey='sf:recount-pending:v1:7:9';
const cfg={_retry:true,_sessionGeneration:11};

function result(r:RecountRequest){
 const p=r.payload;

 switch(r.action){
  case 'claim':
   return {
    recount_task_id:task,status:'claimed',
    claim_generation:claim
   };
  case 'count':
   return {recount_line_id:line,recorded:true};
  case 'skip':
   return {recount_line_id:line,skip_reason:p.skip_reason};
  case 'finding':
   return {
    recount_finding_id:finding,
    recount_task_id:task,
    recount_line_id:p.line_id,
    lasyncro_variant_id:p.lasyncro_variant_id,
    location_code:p.location_code,
    finding_type:p.finding_type,
    quantity:p.quantity,
    notes:p.notes,
    reported_by:9,
    reported_at:'2026-12-01T10:00:00.000Z'
   };
  case 'finish':
   return {finished:true};
 }
}

function receipt(p:PendingRecount,status='recorded'){
 return {
  status,shop_id:7,operator_id:9,
  operation_identity:p.request.operation_id,
  request:p.request,
  ...(status==='recorded'?{result:result(p.request)}:{})
 };
}

function pending():PendingRecount{
 return {
  version:1,...scope,
  request:canonicalRecountRequest(task,'finish',event,claim,{})
 };
}

function save(p=pending()){
 localStorage.setItem(storageKey,JSON.stringify(p));
 return p;
}

beforeEach(()=>{
 localStorage.clear();
 get.mockReset();
 post.mockReset();
 mockGeneration=11;

 Object.defineProperty(navigator,'locks',{
  configurable:true,
  value:{
   request:async(_k:any,_o:any,run:any)=>run({})
  }
 });

 post.mockResolvedValue({data:{}});

 get.mockImplementation(async()=>{
  const p=readPendingRecount(scope)!;
  return {data:receipt(p)};
 });
});

const actions:Array<{
 action:RecountAction;
 payload:Record<string,unknown>;
 path:string;
 body:Record<string,unknown>;
}>=[
 {
  action:'claim',payload:{},path:'/claim',body:{}
 },
 {
  action:'count',
  payload:{
   line_id:line,counted_quantity:0,count_method:'bin_quantity'
  },
  path:`/lines/${line}/count`,
  body:{counted_quantity:0,count_method:'bin_quantity'}
 },
 {
  action:'skip',
  payload:{line_id:line,skip_reason:'other',notes:'Blocked'},
  path:`/lines/${line}/skip`,
  body:{skip_reason:'other',notes:'Blocked'}
 },
 {
  action:'finding',
  payload:{
   line_id:line,client_event_id:event,
   lasyncro_variant_id:variant,location_code:'A',
   finding_type:'product_defect',quantity:1,notes:' Damaged '
  },
  path:'/findings',
  body:{
   recount_line_id:line,client_event_id:event,
   lasyncro_variant_id:variant,location_code:'A',
   finding_type:'product_defect',quantity:1,notes:'Damaged'
  }
 },
 {
  action:'finish',payload:{},path:'/close',body:{}
 }
];

test.each(actions)(
 '$action binds the original HTTP request to an exact recorded receipt',
 async fixture=>{
  const recovery=createRecountRecovery(scope,11,()=>true,()=>true);
  const generation=fixture.action==='claim'?null:claim;
  let observed:PendingRecount|undefined;

  const response=await recovery.submit(
   task,fixture.action,generation,fixture.payload,undefined,
   p=>{
    observed=p;
    expect(recovery.read()).toEqual(p);
    expect(post).not.toHaveBeenCalled();
   }
  );

  expect(observed).toBeDefined();
  expect(response).toEqual({
   action:fixture.action,result:result(observed!.request)
  });

  expect(post).toHaveBeenCalledTimes(1);

  expect(post).toHaveBeenCalledWith(
   base+fixture.path,
   {
    operation_id:observed!.request.operation_id,
    claim_generation:generation,
    ...fixture.body
   },
   cfg
  );

  expect(get).toHaveBeenCalledWith(
   `${base}/operations/${observed!.request.operation_id}`,cfg
  );

  expect(recovery.read()).toBeNull();
 }
);

test('malformed action receipts cannot become success',()=>{
 for(const fixture of actions){
  const r=canonicalRecountRequest(
   task,fixture.action,event,
   fixture.action==='claim'?null:claim,
   fixture.payload
  );

  const good=result(r);

  expect(()=>parseRecountRecorded(
   r,{...good,unexpected:'data'},9
  )).toThrow();

  const bad=fixture.action==='claim'
   ?{...good,claim_generation:null}
   :fixture.action==='count'
   ?{...good,recount_line_id:event}
   :fixture.action==='skip'
   ?{...good,skip_reason:'bin_not_found'}
   :fixture.action==='finding'
   ?{...good,quantity:99}
   :{finished:false};

  expect(()=>parseRecountRecorded(r,bad,9)).toThrow();
 }
});

test('lost original response never replays mutation; recovery closes exact intent',async()=>{
 const recovery=createRecountRecovery(scope,11,()=>true,()=>true);

 post.mockRejectedValueOnce(new Error('Lost response'));

 await expect(recovery.submit(
  task,'finish',claim,{}
 )).rejects.toThrow();

 const p=recovery.read()!;

 get.mockResolvedValue({
  data:{status:'unresolved',operation_identity:p.request.operation_id}
 });

 post.mockResolvedValue({data:receipt(p,'not_committed')});

 await expect(recovery.resolve()).resolves.toEqual({
  status:'not_committed',pending:p,retained:true
 });

 expect(post).toHaveBeenCalledTimes(2);

 expect(post).toHaveBeenLastCalledWith(
  `${base}/operations/${p.request.operation_id}/resolve`,
  p.request,cfg
 );

 expect(recovery.read()).toEqual(p);
});

test('write permission loss preserves own receipt recovery without authorizing mutation',async()=>{
 const p=save();
 const recovery=createRecountRecovery(scope,11,()=>true,()=>false);

 await expect(recovery.submit(
  task,'finish',claim,{}
 )).rejects.toThrow();

 expect(post).not.toHaveBeenCalled();

 get.mockResolvedValue({data:receipt(p)});

 await expect(recovery.resolve()).resolves.toMatchObject({
  status:'recorded',result:{action:'finish',result:{finished:true}}
 });

 expect(post).not.toHaveBeenCalled();
 expect(recovery.read()).toBeNull();
});

test('session generation change during GET preserves the original fence',async()=>{
 const p=save();
 const recovery=createRecountRecovery(scope,11,()=>true,()=>true);

 get.mockImplementation(async()=>{
  mockGeneration++;
  return {data:receipt(p)};
 });

 await expect(recovery.resolve()).rejects.toThrow();

 expect(readPendingRecount(scope)).toEqual(p);
 expect(post).not.toHaveBeenCalled();
});
