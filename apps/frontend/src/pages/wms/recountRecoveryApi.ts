import {axiosInstance} from '../../api/axiosConfig';
import {getSessionGeneration} from '../../utils/authStore';

import {
 canonicalRecountRequest,
 readPendingRecount,
 resolvePendingRecount,
 submitRecountOperation,
 type PendingRecount,
 type RecountAction,
 type RecountScope,
 type RecountRequest,
 type RecountTransport,
 type RecountFindingReceipt,
 type RecountRecordedResult,
 type RecountRecovery
} from '../../../../../modules/wms/src/ui/recountPendingRecovery';

const fail=()=>new Error(
 'Count confirmation remains pending. Do not repeat the operation.'
);

const uuid=(v:unknown):v is string=>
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
    ||!uuid(r.claim_generation)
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
        (!uuid(r.replacement_line_id) ||
         r.replacement_line_id===p.line_id))
    ||!uuid(r.recount_line_id)
    ||r.recount_line_id!==p.line_id
    ||r.recorded!==true)throw fail();

   return {
    action:'count',
    result:{
      recount_line_id:r.recount_line_id,
      ...(uuid(r.replacement_line_id)
        ?{replacement_line_id:r.replacement_line_id}:{}),
      recorded:true
     }
   };

  case 'skip':
   if(!exact(r,['recount_line_id','skip_reason'])
    ||!uuid(r.recount_line_id)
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
    ||!uuid(r.recount_finding_id)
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
 return `/api/v1/wms/recount-tasks/${encodeURIComponent(r.task_id)}`;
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

export function createRecountRecovery(
 originalScope:RecountScope,
 generation:ReturnType<typeof getSessionGeneration>,
 isCurrent:()=>boolean,
 canWrite:(action:RecountAction)=>boolean
):RecountRecovery{
 const scope={...originalScope};

 const current=()=>isCurrent()
  &&getSessionGeneration()===generation;

 const assertCurrent=()=>{
  if(!current())throw fail();
 };

 const config={
  _retry:true,
  _sessionGeneration:generation
 } as any;

 const transport:RecountTransport<RecountRecordedResult>={
  get:async request=>{
   assertCurrent();

   const {data}=await axiosInstance.get(
    outcomePath(request),config
   );

   assertCurrent();
   return data;
  },

  resolve:async request=>{
   assertCurrent();

   if(!navigator.onLine)throw fail();

   const {data}=await axiosInstance.post(
    `${outcomePath(request)}/resolve`,request,config
   );

   assertCurrent();
   return data;
  },

  parseRecorded:(request,result)=>
   parseRecountRecorded(request,result,scope.userId)
 };

 return {
  scopeKey:`${scope.shopId}:${scope.userId}:${generation}`,

  read:()=>{
   assertCurrent();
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

     return axiosInstance.post(url,body,config);
    },
    transport,writable,replacement
   );
  }
 };
}

export type {
 RecountFindingReceipt,RecountRecordedResult,RecountRecovery
} from '../../../../../modules/wms/src/ui/recountPendingRecovery';
