export type RecountAction =
 'claim'|'count'|'skip'|'finding'|'finish';

export interface RecountScope {
 shopId:number;
 userId:number;
}

export interface RecountRequest {
 operation_id:string;
 task_id:string;
 action:RecountAction;
 claim_generation:string|null;
 payload:Record<string,unknown>;
}

export interface PendingRecount extends RecountScope {
 version:1;
 request:RecountRequest;
}

export type RecountResolution<T> =
 |{status:'recorded';pending:PendingRecount;result:T}
 |{status:'not_committed';pending:PendingRecount;retained:boolean};

export interface RecountTransport<T> {
 get:(request:RecountRequest)=>Promise<unknown>;
 resolve:(request:RecountRequest)=>Promise<unknown>;
 parseRecorded:(request:RecountRequest,result:unknown)=>T;
}

const fail=()=>new Error(
 'Count confirmation remains pending. Do not repeat the operation.'
);

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const object=(v:unknown):v is Record<string,unknown>=>
 Boolean(v&&typeof v==='object'&&!Array.isArray(v));

const integer=(v:unknown):v is number=>
 typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;

function id(v:unknown):string{
 if(typeof v!=='string'||!uuid.test(v))throw fail();
 return v.toLowerCase();
}

function keys(v:Record<string,unknown>,allowed:string[]){
 if(Object.keys(v).some(k=>!allowed.includes(k)))throw fail();
}

function same(a:unknown,b:unknown):boolean{
 if(a===b)return true;

 if(Array.isArray(a)||Array.isArray(b))
  return Array.isArray(a)&&Array.isArray(b)
   &&a.length===b.length
   &&a.every((v,i)=>same(v,b[i]));

 if(!object(a)||!object(b))return false;

 return Object.keys(a).length===Object.keys(b).length
  &&Object.keys(a).every(k=>
   Object.prototype.hasOwnProperty.call(b,k)&&same(a[k],b[k]));
}

const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v));

export function canonicalRecountRequest(
 taskId:string,
 action:RecountAction,
 operationId:string,
 generation:string|null,
 input:Record<string,unknown>
):RecountRequest{
 if(!object(input))throw fail();

 const payload={...input};

 switch(action){
  case 'claim':
  case 'finish':
   keys(payload,[]);
   break;

  case 'count':
   keys(payload,[
    'line_id','counted_quantity','count_method','scan_count','correction'
   ]);

   payload.line_id=id(payload.line_id);

   if(!integer(payload.counted_quantity)
    ||!['unit_scan','bin_quantity'].includes(String(payload.count_method))
    ||(payload.scan_count!=null&&!integer(payload.scan_count)))throw fail();

   if('correction' in payload && payload.correction!==true)throw fail();
   payload.scan_count??=null;
   break;

  case 'skip':
   keys(payload,['line_id','skip_reason','notes']);

   payload.line_id=id(payload.line_id);

   if(!['bin_inaccessible','stock_in_motion','bin_not_found','other']
    .includes(String(payload.skip_reason))
    ||(payload.notes!=null&&typeof payload.notes!=='string')
    ||(payload.skip_reason==='other'
       &&!(payload.notes as string|undefined)?.trim()))throw fail();

   payload.notes??=null;
   break;

  case 'finding':
   keys(payload,[
    'line_id','client_event_id','lasyncro_variant_id',
    'location_code','finding_type','quantity','notes'
   ]);

   payload.client_event_id=id(payload.client_event_id);
   payload.lasyncro_variant_id=id(payload.lasyncro_variant_id);

   if(typeof payload.location_code!=='string'||!payload.location_code
    ||!['unexpected_item','product_defect','packaging_defect']
     .includes(String(payload.finding_type))
    ||!integer(payload.quantity)||payload.quantity===0
    ||(payload.notes!=null&&typeof payload.notes!=='string'))throw fail();

   if(payload.finding_type==='unexpected_item'){
    if(payload.line_id!=null)throw fail();
    payload.line_id=null;
   }else{
    payload.line_id=id(payload.line_id);
   }

   payload.notes=(payload.notes as string|null|undefined)?.trim()||null;
   break;

  default:throw fail();
 }

 return {
  operation_id:id(operationId),
  task_id:id(taskId),
  action,
  claim_generation:action==='claim'&&generation===null
   ?null:id(generation),
  payload
 };
}

function key(scope:RecountScope):string{
 if(!integer(scope.shopId)||!scope.shopId
  ||!integer(scope.userId)||!scope.userId)throw fail();

 return `sf:recount-pending:v1:${scope.shopId}:${scope.userId}`;
}

function valid(p:PendingRecount,scope:RecountScope):boolean{
 if(!p||p.version!==1
  ||p.shopId!==scope.shopId||p.userId!==scope.userId)return false;

 const r=p.request;

 return Boolean(r&&same(p,{
  version:1,shopId:scope.shopId,userId:scope.userId,
  request:canonicalRecountRequest(
   r.task_id,r.action,r.operation_id,r.claim_generation,r.payload
  )
 }));
}

export function readPendingRecount(scope:RecountScope):PendingRecount|null{
 try{
  const raw=localStorage.getItem(key(scope));
  if(raw===null)return null;

  const pending=JSON.parse(raw) as PendingRecount;
  if(!valid(pending,scope))throw fail();

  return pending;
 }catch{throw fail();}
}

async function lock<T>(scope:RecountScope,run:()=>Promise<T>):Promise<T>{
 if(!navigator.locks?.request)throw fail();

 return navigator.locks.request(
  key(scope),{mode:'exclusive',ifAvailable:true},
  async held=>{
   if(!held)throw fail();
   return run();
  }
 );
}

function assertCurrent(current:()=>boolean){
 if(!current())throw fail();
}

function clear(p:PendingRecount){
 if(!same(readPendingRecount(p),p))throw fail();

 localStorage.removeItem(key(p));

 if(localStorage.getItem(key(p))!==null)throw fail();
}

function matches(p:PendingRecount,r:unknown):r is Record<string,unknown>{
 return object(r)
  &&r.shop_id===p.shopId
  &&r.operator_id===p.userId
  &&r.operation_identity===p.request.operation_id
  &&same(r.request,p.request);
}

function closed(p:PendingRecount,r:unknown):boolean{
 return matches(p,r)
  &&r.status==='not_committed'
  &&r.result===undefined;
}

function recorded<T>(
 p:PendingRecount,r:unknown,transport:RecountTransport<T>
):T{
 if(!matches(p,r)||r.status!=='recorded'||!object(r.result))throw fail();

 // Finish cannot reveal whether review or correction was required.
 if(p.request.action==='finish'&&!same(r.result,{finished:true}))
  throw fail();

 return transport.parseRecorded(copy(p.request),copy(r.result));
}

async function resolveEvidence<T>(
 p:PendingRecount,transport:RecountTransport<T>,
 current:()=>boolean
):Promise<unknown>{
 assertCurrent(current);

 if(!navigator.onLine)throw fail();

 const receipt=await transport.get(copy(p.request));

 assertCurrent(current);

 if(!object(receipt)
  ||receipt.status!=='unresolved'
  ||receipt.operation_identity!==p.request.operation_id
  ||receipt.request!==undefined
  ||receipt.result!==undefined
  ||(receipt.shop_id!==undefined&&receipt.shop_id!==p.shopId)
  ||(receipt.operator_id!==undefined&&receipt.operator_id!==p.userId))
   return receipt;

 if(!navigator.onLine)throw fail();

 // Terminal resolution is not an original business mutation retry.
 return transport.resolve(copy(p.request));
}

export async function resolvePendingRecount<T>(
 scope:RecountScope,
 transport:RecountTransport<T>,
 current:()=>boolean,
 observed?:PendingRecount
):Promise<RecountResolution<T>>{
 const prior=observed?copy(observed):null;

 return lock(scope,async()=>{
  assertCurrent(current);

  const durable=readPendingRecount(scope);

  if(prior&&!valid(prior,scope))throw fail();
  if(durable&&prior&&!same(durable,prior))throw fail();

  const pending=durable??prior;

  if(!pending)throw fail();

  const receipt=await resolveEvidence(pending,transport,current);

  assertCurrent(current);

  if(!same(readPendingRecount(scope),durable))throw fail();

  if(closed(pending,receipt)){
   // Never recreate an old fence that another tab has removed.
   return {
    status:'not_committed',pending,retained:Boolean(durable)
   };
  }

  const result=recorded(pending,receipt,transport);

  assertCurrent(current);

  if(durable)clear(durable);

  return {status:'recorded',pending,result};
 });
}

export async function submitRecountOperation<T>(
 pending:PendingRecount,
 post:(request:RecountRequest)=>Promise<unknown>,
 transport:RecountTransport<T>,
 current:()=>boolean,
 replacement?:PendingRecount
):Promise<T>{
 if(!valid(pending,pending))throw fail();

 const immutable=copy(pending);
 const previous=replacement?copy(replacement):null;

 return lock(immutable,async()=>{
  assertCurrent(current);

  if(!navigator.onLine
   ||!same(readPendingRecount(immutable),previous))throw fail();

  if(previous){
   if(!valid(previous,immutable)
    ||previous.request.operation_id===immutable.request.operation_id)
     throw fail();

   const evidence=await resolveEvidence(previous,transport,current);

   if(!closed(previous,evidence))throw fail();
  }

  assertCurrent(current);

  if(!navigator.onLine
   ||!same(readPendingRecount(immutable),previous))throw fail();

  const encoded=JSON.stringify(immutable);

  localStorage.setItem(key(immutable),encoded);

  if(localStorage.getItem(key(immutable))!==encoded
   ||!same(readPendingRecount(immutable),immutable))throw fail();

  assertCurrent(current);

  if(!navigator.onLine)throw fail();

  await post(copy(immutable.request));

  assertCurrent(current);

  const receipt=await transport.get(copy(immutable.request));

  assertCurrent(current);

  const result=recorded(immutable,receipt,transport);

  assertCurrent(current);
  clear(immutable);

  return result;
 });
}

export interface RecountFindingReceipt {
 recount_finding_id:string;
 recount_task_id:string;
 recount_line_id:string|null;
 lasyncro_variant_id:string;
 location_code:string;
 finding_type:'unexpected_item'|'product_defect'|'packaging_defect';
 quantity:number;
 notes:string|null;
 reported_by:number;
 reported_at:string;
}

export type RecountRecordedResult=
 |{action:'claim';result:{
   recount_task_id:string;
   status:'claimed';
   claim_generation:string;
 }}
 |{action:'count';result:{
   recount_line_id:string;
   replacement_line_id?:string;
   recorded:true;
 }}
 |{action:'skip';result:{
   recount_line_id:string;
   skip_reason:string;
 }}
 |{action:'finding';result:RecountFindingReceipt}
 |{action:'finish';result:{finished:true}};


export interface RecountTaskSnapshot {
 recount_task_id:string;
 status:string;
 claim_generation:string|null;
 claimed_by:number|null;
 assigned_to:number|null;
}

export interface RecountRecovery {
 refreshTask?:(taskId:string)=>Promise<RecountTaskSnapshot|null>;
 scopeKey:string;
 read:()=>PendingRecount|null;
 resolve:(observed?:PendingRecount)=>
  Promise<RecountResolution<RecountRecordedResult>>;
 submit:(
  taskId:string,
  action:RecountAction,
  claimGeneration:string|null,
  payload:Record<string,unknown>,
  replacement?:PendingRecount,
  observe?:(p:PendingRecount)=>void
 )=>Promise<RecountRecordedResult>;
}

const canonicalUuid=(v:unknown):v is string=>
 typeof v==='string'
 &&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);

function exact(r:Record<string,unknown>,keys:string[]){
 return Object.keys(r).length===keys.length
  &&keys.every(k=>Object.prototype.hasOwnProperty.call(r,k));
}

export function parseRecountRecorded(
 request:RecountRequest,
 value:unknown,
 actor:number
):RecountRecordedResult{
 if(!value||typeof value!=='object'||Array.isArray(value))throw fail();

 const r=value as Record<string,unknown>;
 const p=request.payload;

 switch(request.action){
  case 'claim':
   if(!exact(r,['recount_task_id','status','claim_generation'])
    ||r.recount_task_id!==request.task_id
    ||r.status!=='claimed'
    ||!canonicalUuid(r.claim_generation)
    ||r.claim_generation===request.claim_generation)throw fail();

   return {
    action:'claim',
    result:{
     recount_task_id:request.task_id,
     status:'claimed',
     claim_generation:r.claim_generation
    }
   };

  case 'count':
   if(!exact(r,p.correction===true
      ?['recount_line_id','replacement_line_id','recorded']
      :['recount_line_id','recorded'])
     ||(p.correction===true &&
        (!canonicalUuid(r.replacement_line_id) ||
         r.replacement_line_id===p.line_id))
    ||!canonicalUuid(r.recount_line_id)
    ||r.recount_line_id!==p.line_id
    ||r.recorded!==true)throw fail();

   return {
    action:'count',
    result:{
      recount_line_id:r.recount_line_id,
      ...(canonicalUuid(r.replacement_line_id)
        ?{replacement_line_id:r.replacement_line_id}:{}),
      recorded:true
     }
   };

  case 'skip':
   if(!exact(r,['recount_line_id','skip_reason'])
    ||!canonicalUuid(r.recount_line_id)
    ||r.recount_line_id!==p.line_id
    ||typeof r.skip_reason!=='string'
    ||r.skip_reason!==p.skip_reason)throw fail();

   return {
    action:'skip',
    result:{
     recount_line_id:r.recount_line_id,
     skip_reason:r.skip_reason
    }
   };

  case 'finding':
   if(!exact(r,[
    'recount_finding_id','recount_task_id','recount_line_id',
    'lasyncro_variant_id','location_code','finding_type',
    'quantity','notes','reported_by','reported_at'
   ])
    ||!canonicalUuid(r.recount_finding_id)
    ||r.recount_task_id!==request.task_id
    ||r.recount_line_id!==p.line_id
    ||r.lasyncro_variant_id!==p.lasyncro_variant_id
    ||r.location_code!==p.location_code
    ||r.finding_type!==p.finding_type
    ||r.quantity!==p.quantity
    ||r.notes!==p.notes
    ||r.reported_by!==actor
    ||typeof r.reported_at!=='string'
    ||!Number.isFinite(Date.parse(r.reported_at)))throw fail();

   return {
    action:'finding',
    result:{
     recount_finding_id:r.recount_finding_id,
     recount_task_id:request.task_id,
     recount_line_id:r.recount_line_id as string|null,
     lasyncro_variant_id:r.lasyncro_variant_id as string,
     location_code:r.location_code as string,
     finding_type:r.finding_type as RecountFindingReceipt['finding_type'],
     quantity:r.quantity as number,
     notes:r.notes as string|null,
     reported_by:actor,
     reported_at:r.reported_at
    }
   };

  case 'finish':
   if(!exact(r,['finished'])||r.finished!==true)throw fail();
   return {action:'finish',result:{finished:true}};

  default:throw fail();
 }
}

function taskPath(r:RecountRequest){
 return `/wms/recount-tasks/${encodeURIComponent(r.task_id)}`;
}

function outcomePath(r:RecountRequest){
 return `${taskPath(r)}/operations/${encodeURIComponent(r.operation_id)}`;
}

function mutation(r:RecountRequest){
 const base=taskPath(r);
 const p=r.payload;

 const identity={
  operation_id:r.operation_id,
  claim_generation:r.claim_generation
 };

 switch(r.action){
  case 'claim':
   return {url:`${base}/claim`,body:identity};

  case 'count':
   return {
    url:`${base}/lines/${encodeURIComponent(String(p.line_id))}/count`,
    body:{
     ...identity,
     counted_quantity:p.counted_quantity,
     count_method:p.count_method,
     ...(p.scan_count!=null?{scan_count:p.scan_count}:{}),
     ...(p.correction===true?{correction:true}:{})
    }
   };

  case 'skip':
   return {
    url:`${base}/lines/${encodeURIComponent(String(p.line_id))}/skip`,
    body:{
     ...identity,skip_reason:p.skip_reason,
     ...(p.notes!=null?{notes:p.notes}:{})
    }
   };

  case 'finding':
   return {
    url:`${base}/findings`,
    body:{
     ...identity,
     client_event_id:p.client_event_id,
     lasyncro_variant_id:p.lasyncro_variant_id,
     location_code:p.location_code,
     finding_type:p.finding_type,
     quantity:p.quantity,
     ...(p.line_id!=null?{recount_line_id:p.line_id}:{}),
     ...(p.notes!=null?{notes:p.notes}:{})
    }
   };

  case 'finish':
   return {url:`${base}/close`,body:identity};

  default:throw fail();
 }
}

/** A signed-in client. Paths are relative to the API root, and each call returns the response body. */
export interface RecountHttp {
 get:(path:string)=>Promise<unknown>;
 post:(path:string,body:unknown)=>Promise<unknown>;
}

/**
 * Count recovery over any signed-in client: the computer's (recountRecoveryApi) or a phone session's. The scope is the
 * shop and worker the server says are signed in, and `session` tells one sign-in from the next.
 */
export function createRecountRecoveryOver(
 originalScope:RecountScope,
 session:string|number,
 http:RecountHttp,
 current:()=>boolean,
 canWrite:(action:RecountAction)=>boolean
):RecountRecovery{
 const scope={...originalScope};

 const transport:RecountTransport<RecountRecordedResult>={
  get:async request=>{
   assertCurrent(current);
   const data=await http.get(outcomePath(request));
   assertCurrent(current);
   return data;
  },

  resolve:async request=>{
   assertCurrent(current);
   if(!navigator.onLine)throw fail();
   const data=await http.post(`${outcomePath(request)}/resolve`,request);
   assertCurrent(current);
   return data;
  },

  parseRecorded:(request,result)=>
   parseRecountRecorded(request,result,scope.userId)
 };

 return {
  scopeKey:`${scope.shopId}:${scope.userId}:${session}`,

  read:()=>{
   assertCurrent(current);
   return readPendingRecount(scope);
  },

  resolve:(observed?:PendingRecount)=>
   resolvePendingRecount(scope,transport,current,observed),

  submit:async(
   taskId:string,
   action:RecountAction,
   claimGeneration:string|null,
   payload:Record<string,unknown>,
   replacement?:PendingRecount,
   observe?:(p:PendingRecount)=>void
  )=>{
   const writable=()=>current()&&canWrite(action);

   if(!writable()||!navigator.onLine)throw fail();

   const pending:PendingRecount={
    version:1,...scope,
    request:canonicalRecountRequest(
     taskId,action,crypto.randomUUID(),
     claimGeneration,payload
    )
   };

   return submitRecountOperation(
    pending,
    async request=>{
     const durable=readPendingRecount(scope);

     if(!durable
      ||durable.request.operation_id!==request.operation_id)
       throw fail();

     observe?.(durable);

     if(!writable()||!navigator.onLine)throw fail();

     const {url,body}=mutation(request);

     return http.post(url,body);
    },
    transport,writable,replacement
   );
  }
 };
}
