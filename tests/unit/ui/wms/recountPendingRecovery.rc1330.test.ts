import {
 canonicalRecountRequest,
 readPendingRecount,
 resolvePendingRecount,
 submitRecountOperation,
 type PendingRecount,
 type RecountAction,
 type RecountRequest
} from '../../../../modules/wms/src/ui/recountPendingRecovery';

const scope={shopId:7,userId:9};

const id='12345678-1234-4234-8234-123456789abc';
const task='22345678-1234-4234-8234-123456789abc';
const generation='32345678-1234-4234-8234-123456789abc';
const line='42345678-1234-4234-8234-123456789abc';
const freshId='52345678-1234-4234-8234-123456789abc';

const key='sf:recount-pending:v1:7:9';

function pending(
 action:RecountAction='finish',
 payload:Record<string,unknown>={},
 op=id
):PendingRecount{
 return {
  version:1,...scope,
  request:canonicalRecountRequest(
   task,action,op,action==='claim'?null:generation,payload
  )
 };
}

const finish=pending();

const variants=[
 pending('claim'),
 pending('count',{
  line_id:line,counted_quantity:0,count_method:'bin_quantity'
 }),
 pending('skip',{
  line_id:line,skip_reason:'other',notes:'Obstructed'
 }),
 pending('finding',{
  client_event_id:id,lasyncro_variant_id:line,
  location_code:'A',finding_type:'unexpected_item',
  quantity:2,notes:' Observed '
 }),
 finish
];

function receipt(p:PendingRecount,status='recorded'){
 return {
  status,shop_id:7,operator_id:9,
  operation_identity:p.request.operation_id,
  request:p.request,
  ...(status==='recorded'?{result:{finished:true}}:{})
 };
}

// Fixture parser tests the finish contract only.
// Actual claim/count/skip/finding result adapters are tested separately.
function transport(p=finish){
 return {
  get:jest.fn().mockResolvedValue(receipt(p)),
  resolve:jest.fn().mockResolvedValue(receipt(p,'not_committed')),
  parseRecorded:jest.fn((r:RecountRequest,result:unknown)=>{
   if(r.action!=='finish'
    ||JSON.stringify(result)!==JSON.stringify({finished:true}))
     throw new Error('Invalid result');

   return {finished:true};
  })
 };
}

function save(p:PendingRecount){
 localStorage.setItem(key,JSON.stringify(p));
}

beforeEach(()=>{
 localStorage.clear();

 Object.defineProperty(navigator,'locks',{
  configurable:true,
  value:{
   request:async(_key:any,_options:any,run:any)=>run({})
  }
 });
});

test('canonical requests preserve five actions, explicit zero and finding identity',()=>{
 expect(variants[0].request.claim_generation).toBeNull();

 expect(variants[1].request.payload).toEqual({
  line_id:line,counted_quantity:0,
  count_method:'bin_quantity',scan_count:null
 });

 expect(variants[3].request.payload).toMatchObject({
  line_id:null,client_event_id:id,notes:'Observed',quantity:2
 });

 expect(variants[4].request.payload).toEqual({});
});

test('invalid generation and malformed payloads fail closed',()=>{
 expect(()=>canonicalRecountRequest(
  task,'finish',id,null,{}
 )).toThrow();

 for(const payload of [
  {line_id:line,counted_quantity:-1,count_method:'bin_quantity'},
  {line_id:line,counted_quantity:1.5,count_method:'bin_quantity'},
  {line_id:line,counted_quantity:0,count_method:'bin_quantity',expected_quantity:3}
 ]){
  expect(()=>pending('count',payload)).toThrow();
 }

 expect(()=>pending('skip',{
  line_id:line,skip_reason:'other'
 })).toThrow();
});

test('durable request precedes POST and only exact GET receipt confirms',async()=>{
 const api=transport();

 const post=jest.fn(async(r:RecountRequest)=>{
  expect(readPendingRecount(scope)).toEqual(finish);
  r.payload.changed=true;
 });

 await expect(submitRecountOperation(
  finish,post,api,()=>true
 )).resolves.toEqual({finished:true});

 expect(post).toHaveBeenCalledTimes(1);
 expect(api.get).toHaveBeenCalledWith(finish.request);
 expect(api.resolve).not.toHaveBeenCalled();
 expect(readPendingRecount(scope)).toBeNull();
});

test('all five actions retain immutable intent after a lost response and terminal closure',async()=>{
 for(const p of variants){
  localStorage.clear();

  const api=transport(p);
  const post=jest.fn().mockRejectedValue(new Error('Lost response'));

  await expect(submitRecountOperation(
   p,post,api,()=>true
  )).rejects.toThrow();

  expect(readPendingRecount(scope)).toEqual(p);

  api.get.mockResolvedValue({
   status:'unresolved',
   operation_identity:p.request.operation_id
  });

  await expect(resolvePendingRecount(
   scope,api,()=>true
  )).resolves.toEqual({
   status:'not_committed',pending:p,retained:true
  });

  expect(readPendingRecount(scope)).toEqual(p);
  expect(api.resolve).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
 }
});

test('GET terminal evidence needs no resolution POST',async()=>{
 save(finish);

 const api=transport();
 api.get.mockResolvedValue(receipt(finish,'not_committed'));

 await expect(resolvePendingRecount(
  scope,api,()=>true
 )).resolves.toEqual({
  status:'not_committed',pending:finish,retained:true
 });

 expect(api.resolve).not.toHaveBeenCalled();
 expect(readPendingRecount(scope)).toEqual(finish);
});

test('foreign identity, generation, request and revealing finish result retain the fence',async()=>{
 save(finish);

 const api=transport();

 for(const bad of [
  {...receipt(finish),shop_id:8},
  {...receipt(finish),operator_id:10},
  {...receipt(finish),operation_identity:freshId},
  {...receipt(finish),request:{
   ...finish.request,claim_generation:freshId
  }},
  {...receipt(finish),result:{finished:true,status:'manual_review'}},
  {status:'unresolved',operation_identity:freshId}
 ]){
  api.get.mockResolvedValue(bad);

  await expect(resolvePendingRecount(
   scope,api,()=>true
  )).rejects.toThrow();

  expect(readPendingRecount(scope)).toEqual(finish);
 }

 expect(api.resolve).not.toHaveBeenCalled();
});

test('terminal replacement requires fresh identity and exact old closure',async()=>{
 save(finish);

 const next=pending('finish',{},freshId);
 const api=transport();
 const post=jest.fn(async()=>{
  expect(readPendingRecount(scope)).toEqual(next);
 });

 await expect(submitRecountOperation(
  next,post,api,()=>true,finish
 )).rejects.toThrow();

 expect(post).not.toHaveBeenCalled();

 api.get.mockResolvedValue(receipt(finish,'not_committed'));

 await expect(submitRecountOperation(
  finish,post,api,()=>true,finish
 )).rejects.toThrow();

 api.get.mockImplementation(async(r:RecountRequest)=>
  r.operation_id===id
   ?receipt(finish,'not_committed')
   :receipt(next)
 );

 await submitRecountOperation(
  next,post,api,()=>true,finish
 );

 expect(post).toHaveBeenCalledTimes(1);
 expect(readPendingRecount(scope)).toBeNull();
});

test('cross-tab recorded confirmation is exact; obsolete closures never resurrect',async()=>{
 save(finish);

 const api=transport();

 localStorage.removeItem(key);

 await expect(resolvePendingRecount(
  scope,api,()=>true,finish
 )).resolves.toMatchObject({status:'recorded',pending:finish});

 api.get.mockResolvedValue(receipt(finish,'not_committed'));

 await expect(resolvePendingRecount(
  scope,api,()=>true,finish
 )).resolves.toEqual({
  status:'not_committed',pending:finish,retained:false
 });

 expect(readPendingRecount(scope)).toBeNull();

 const next=pending('finish',{},freshId);
 save(next);

 api.get.mockClear();

 await expect(resolvePendingRecount(
  scope,api,()=>true,finish
 )).rejects.toThrow();

 expect(api.get).not.toHaveBeenCalled();
 expect(readPendingRecount(scope)).toEqual(next);
});

test('session change during receipt lookup cannot clear pending',async()=>{
 save(finish);

 const api=transport();
 let current=true;

 api.get.mockImplementation(async()=>{
  current=false;
  return receipt(finish);
 });

 await expect(resolvePendingRecount(
  scope,api,()=>current
 )).rejects.toThrow();

 expect(readPendingRecount(scope)).toEqual(finish);
});

test('storage failure, occupied lock and unresolved pending prevent new POST',async()=>{
 const api=transport();
 const post=jest.fn();

 const storage=jest.spyOn(Storage.prototype,'setItem')
  .mockImplementation(()=>{throw new Error('Quota');});

 try{
  await expect(submitRecountOperation(
   finish,post,api,()=>true
  )).rejects.toThrow();
 }finally{storage.mockRestore();}

 Object.defineProperty(navigator,'locks',{
  configurable:true,
  value:{request:async(_k:any,_o:any,run:any)=>run(null)}
 });

 await expect(submitRecountOperation(
  finish,post,api,()=>true
 )).rejects.toThrow();

 Object.defineProperty(navigator,'locks',{
  configurable:true,
  value:{request:async(_k:any,_o:any,run:any)=>run({})}
 });

 save(finish);

 await expect(submitRecountOperation(
  pending('finish',{},freshId),post,api,()=>true
 )).rejects.toThrow();

 expect(post).not.toHaveBeenCalled();
 expect(api.get).not.toHaveBeenCalled();
 expect(readPendingRecount(scope)).toEqual(finish);
});
