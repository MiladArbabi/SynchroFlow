export interface ExpectedBalance {original_quantity:number;remaining_quantity:number;released_quantity:number;written_off_quantity:number;expected_version:number}
export interface ExactCustodyItem { id:string; kind:'registration'|'legacy'; mode?:'exact'; representation?:never; lasyncro_unit_id:string; problem_bin_location:string; registered_problem_bin_location?:string | null; quantity:1; product_title?:string }
export interface AggregateCustodyItem extends ExpectedBalance {id:string;kind:'registration';mode:'quantity';representation:'aggregate_counted';variant_id:string;lasyncro_unit_id?:never;problem_bin_location:string;quantity:number;product_title?:string}
export interface CohortCustodyItem extends Omit<AggregateCustodyItem,'representation'> {representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string;settlement_scope:'whole_cohort'}
export type CustodyItem=ExactCustodyItem|AggregateCustodyItem|CohortCustodyItem;
export interface ExactSettlementRequest { operation_id:string; action:'release'|'write_off'; problem_bin_scan:string; lasyncro_unit_id:string; mode?:'exact'; registration_id?:string; problem_task_id?:string; destination_scan?:string; write_off_reason?:'damaged'|'defective' }
export interface AggregateSettlementRequest {operation_id:string;registration_id:string;mode:'quantity';representation:'aggregate_counted';variant_id:string;action:'release'|'write_off';problem_bin_scan:string;product_scan:string;quantity:number;expected_version:number;destination_scan?:string;write_off_reason?:'damaged'|'defective';lasyncro_unit_id?:never;problem_task_id?:never}
export interface CohortSettlementRequest extends Omit<AggregateSettlementRequest,'representation'> {representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string}
export type SettlementRequest=ExactSettlementRequest|AggregateSettlementRequest|CohortSettlementRequest;
export interface PendingSettlement { version:1; shopId:number; userId:number; expectedBin:string; kind:'registration'|'legacy'; request:SettlementRequest;expectedBalance?:ExpectedBalance }
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=255&&x===x.trim()&&!/[\u0000-\u001f\u007f]/.test(x);
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=2147483647;
const positive=(x:unknown):x is number=>integer(x)&&x>0;
export function completeSettlementCohort(r:{member_ids:unknown;cohort_fingerprint:unknown},quantity:number,b:ExpectedBalance):boolean {
 const ids=r.member_ids;
 return positive(quantity)&&quantity===b.original_quantity&&b.remaining_quantity===b.original_quantity&&b.released_quantity===0&&b.written_off_quantity===0
  &&Array.isArray(ids)&&ids.length===quantity&&new Set(ids).size===ids.length&&ids.every(id=>typeof id==='string'&&uuid.test(id))&&JSON.stringify(ids)===JSON.stringify([...ids].sort())
  &&typeof r.cohort_fingerprint==='string'&&/^[0-9a-f]{64}$/.test(r.cohort_fingerprint);
}
const fail=()=>new Error('Settlement confirmation remains pending. Do not repeat it.');
function key(s:{shopId:number;userId:number}) {if(!Number.isSafeInteger(s.shopId)||s.shopId<=0||!Number.isSafeInteger(s.userId)||s.userId<=0)throw fail();return `sf:problem-bin-settlement:v1:${s.shopId}:${s.userId}`;}
function valid(p:PendingSettlement,s:{shopId:number;userId:number}) {
 const r=p?.request;
 if(r?.mode==='quantity'){
  const b=p.expectedBalance,cohort=r.representation==='whole_cohort',keys=r.action==='release'?'action,destination_scan,expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,registration_id,representation,variant_id':'action,expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,registration_id,representation,variant_id,write_off_reason';
  return p.version===1&&p.shopId===s.shopId&&p.userId===s.userId&&p.kind==='registration'&&text(p.expectedBin)
   && (cohort?Object.keys(r).filter(k=>!['member_ids','cohort_fingerprint'].includes(k)).sort().join(','):Object.keys(r).sort().join(','))===keys&&uuid.test(r.operation_id)&&uuid.test(r.registration_id)&&uuid.test(r.variant_id)&&(r.representation==='aggregate_counted'||cohort)
   && text(r.problem_bin_scan)&&text(r.product_scan)&&!/^(LSU|LSO)-/.test(r.product_scan)&&positive(r.quantity)&&integer(r.expected_version)&&r.expected_version<2147483647
   && !!b&&positive(b.original_quantity)&&[b.remaining_quantity,b.released_quantity,b.written_off_quantity,b.expected_version].every(integer)
   && b.expected_version===r.expected_version&&b.original_quantity===b.remaining_quantity+b.released_quantity+b.written_off_quantity&&r.quantity<=b.remaining_quantity
   &&(!cohort||completeSettlementCohort(r,r.quantity,b))
   && (r.action==='release'?text(r.destination_scan):r.action==='write_off'&&['damaged','defective'].includes(r.write_off_reason??''));
 }
 return p?.version===1&&typeof p.expectedBin==='string'&&p.expectedBin.length>0&&p.shopId===s.shopId&&p.userId===s.userId&&['registration','legacy'].includes(p.kind)&&!!r&&uuid.test(r.operation_id)&&/^LSU-[A-Za-z0-9-]{1,16}$/.test(r.lasyncro_unit_id)&&typeof r.problem_bin_scan==='string'&&r.problem_bin_scan.length>0
  && (p.kind==='registration'?uuid.test(r.registration_id??'')&&!r.problem_task_id:uuid.test(r.problem_task_id??'')&&!r.registration_id)
  && (r.action==='release'?typeof r.destination_scan==='string'&&r.destination_scan.length>0&&!r.write_off_reason:r.action==='write_off'&&['damaged','defective'].includes(r.write_off_reason??'')&&!r.destination_scan);
}
export function readSettlement(s:{shopId:number;userId:number}):PendingSettlement|null {
 try{const raw=localStorage.getItem(key(s));if(raw===null)return null;const p=JSON.parse(raw);if(!valid(p,s))throw fail();return p;}catch{throw fail();}
}
async function lock<T>(s:{shopId:number;userId:number},run:()=>Promise<T>) {
 if(!navigator.locks?.request)throw fail();return navigator.locks.request(key(s),{mode:'exclusive',ifAvailable:true},async l=>{if(!l)throw fail();return run();});
}
function assertRecordedSettlement(p:PendingSettlement,receipt:any):void {
 if(receipt?.shop_id!==undefined&&receipt.shop_id!==p.shopId)throw fail();
 if(!exactSettlementRequest(p,receipt))throw fail();
 const r=receipt?.result;
 if(p.request.mode==='quantity'){
  const req=p.request,b=p.expectedBalance!;
  if(receipt?.status!=='recorded'||receipt.operation_identity!==req.operation_id||receipt.operator_id!==p.userId||!receipt.request
   ||Object.keys(receipt.request).sort().join(',')!==Object.keys(req).sort().join(',')||Object.entries(req).some(([k,v])=>JSON.stringify(receipt.request[k])!==JSON.stringify(v))
   ||r?.context!=='problem_bin_registration_resolution'||r.operation_id!==req.operation_id||r.registration_id!==req.registration_id||r.mode!=='quantity'||r.representation!==req.representation||r.variant_id!==req.variant_id
   ||r.problem_bin_location!==p.expectedBin||r.quantity!==req.quantity||r.expected_version!==req.expected_version||r.balance_version!==req.expected_version+1
   ||r.original_quantity!==b.original_quantity||r.remaining_quantity!==b.remaining_quantity-req.quantity
   ||r.released_quantity!==b.released_quantity+(req.action==='release'?req.quantity:0)||r.written_off_quantity!==b.written_off_quantity+(req.action==='write_off'?req.quantity:0)
   ||r.outcome!==(req.action==='release'?'released':'written_off')||(req.action==='release'?(!text(r.destination_location)||r.destination_location===p.expectedBin):r.destination_location!==null)
   ||(req.representation==='whole_cohort'?(r.cohort_fingerprint!==req.cohort_fingerprint||JSON.stringify(r.member_ids)!==JSON.stringify(req.member_ids)||r.remaining_quantity!==0):typeof r.count_anchor!=='string'||!uuid.test(r.count_anchor))||!['management','problem_center'].includes(r.authority)
   ||!Array.isArray(r.movement_ids)||r.movement_ids.length!==(req.action==='release'?2:1)||r.movement_ids.some((id:unknown)=>typeof id!=='string'||!uuid.test(id))||new Set(r.movement_ids).size!==r.movement_ids.length||r.lasyncro_unit_id!=null)throw fail();
 }else if(receipt?.status!=='recorded'||receipt.operation_identity!==p.request.operation_id||receipt.operator_id!==p.userId||!receipt.request
  ||Object.keys(receipt.request).sort().join(',')!==Object.keys(p.request).sort().join(',')||Object.entries(p.request).some(([k,v])=>receipt.request[k]!==v)
  ||r?.lasyncro_unit_id!==p.request.lasyncro_unit_id||r.problem_bin_location!==p.expectedBin||r.outcome!==(p.request.action==='release'?'released':'written_off')
  ||(p.kind==='legacy'&&r.problem_task_id!==p.request.problem_task_id)
  ||(p.kind==='registration'&&(r.registration_id!==p.request.registration_id||r.quantity!==1||r.remaining_quantity!==0)))throw fail();
}

const sameSettlement=(a:PendingSettlement|null,b:PendingSettlement|null)=>
 JSON.stringify(a)===JSON.stringify(b);

function exactSettlementRequest(p:PendingSettlement,value:unknown):boolean {
 const request=(value as {request?:Record<string,unknown>}|null)?.request;
 return Boolean(request&&typeof request==='object'
  &&!Array.isArray(request)
  &&Object.keys(request).length===Object.keys(p.request).length
  &&Object.entries(p.request).every(([k,v])=>
   Object.prototype.hasOwnProperty.call(request,k)
   &&JSON.stringify(request[k])===JSON.stringify(v)));
}

function matchesSettlementClosure(p:PendingSettlement,value:unknown):boolean {
 const r=value as Record<string,any>|null;

 return exactSettlementRequest(p,value)
  &&r?.status==='not_committed'
  &&r.operator_id===p.userId
  &&r.operation_identity===p.request.operation_id
  &&(r.shop_id===undefined||r.shop_id===p.shopId)
  &&r.result===undefined;
}

function clearSettlement(p:PendingSettlement):void {
 if(!sameSettlement(readSettlement(p),p))throw fail();
 localStorage.removeItem(key(p));
 if(localStorage.getItem(key(p))!==null)throw fail();
}

async function confirm(
 p:PendingSettlement,
 get:(p:PendingSettlement)=>Promise<any>,
 current:()=>boolean
){
 if(!current())throw fail();
 const receipt=await get(JSON.parse(JSON.stringify(p)));
 if(!current())throw fail();

 assertRecordedSettlement(p,receipt);
 clearSettlement(p);
}
export interface ClosedSettlementReplacement {
 pending:PendingSettlement;
 resolve:(p:PendingSettlement)=>Promise<unknown>;
}

export async function submitSettlement(
 p:PendingSettlement,
 post:(p:PendingSettlement)=>Promise<unknown>,
 get:(p:PendingSettlement)=>Promise<any>,
 current:()=>boolean,
 replacement?:ClosedSettlementReplacement
){
 const immutable=JSON.parse(JSON.stringify(p)) as PendingSettlement;
 const previous=replacement
  ?JSON.parse(JSON.stringify(replacement.pending)) as PendingSettlement
  :null;
 const resolvePrevious=replacement?.resolve;

 return lock(immutable,async()=>{
  if(!valid(immutable,immutable)||!current())throw fail();

  if(!sameSettlement(readSettlement(immutable),previous))throw fail();

  if(previous){
   if(!valid(previous,immutable)
    ||previous.request.operation_id===immutable.request.operation_id
    ||!resolvePrevious)throw fail();

   const closure=await resolvePrevious(
    JSON.parse(JSON.stringify(previous))
   );

   if(!current()||!matchesSettlementClosure(previous,closure))throw fail();
  }

  if(!current()||!sameSettlement(
   readSettlement(immutable),previous
  ))throw fail();

  const encoded=JSON.stringify(immutable);

  localStorage.setItem(key(immutable),encoded);

  if(localStorage.getItem(key(immutable))!==encoded
   ||!sameSettlement(readSettlement(immutable),immutable))throw fail();

  if(!current())throw fail();

  try{
   await post(JSON.parse(JSON.stringify(immutable)));
  }catch(e){
   // A definitive server refusal of a NEW loss decision proves nothing was
   // recorded (the server replays an existing receipt before it checks loss
   // authority), so only that exact pending submission is released. Every
   // other failure is uncertain and keeps the fence; nothing is resent.
   if(immutable.request.action==='write_off'&&isLossAuthorizationRefusal(e))
    clearSettlement(immutable);
   throw e;
  }
  await confirm(immutable,get,current);
 });
}

/** HTTP 403 ACTION_FORBIDDEN: the server refused a loss decision (owner/admin only). */
export function isLossAuthorizationRefusal(e:unknown):boolean{
 const response=(e as {response?:{status?:unknown;data?:{code?:unknown;error?:unknown}}}|null)?.response;
 return response?.status===403
  &&(response.data?.code==='ACTION_FORBIDDEN'||response.data?.error==='ACTION_FORBIDDEN');
}
export async function recoverSettlement(s:{shopId:number;userId:number},get:(p:PendingSettlement)=>Promise<any>,current:()=>boolean) {
 return lock(s,async()=>{const p=readSettlement(s);if(!p)throw fail();await confirm(p,get,current);});
}
export interface SettlementRecovery {
 scopeKey:string;
 read:()=>PendingSettlement|null;
 /** Which location a scan names; null when none. Rejects when ambiguous or unchecked. */
 resolveLocation?:(scan:string)=>Promise<{location_code:string;barcode:string|null}|null>;
 submit:(
  kind:'legacy'|'registration',
  r:SettlementRequest,
  expectedBin:string,
  expectedBalance?:ExpectedBalance,
  replacement?:PendingSettlement,
  observe?:(pending:PendingSettlement)=>void
 )=>Promise<void>;
 writesEnabled?:boolean;
 check:()=>Promise<void>;
 resolve?:(options?:SettlementResolutionOptions)=>Promise<SettlementResolution>;
 probeConnection?:()=>Promise<void>;
 refreshCustody?:()=>Promise<CustodyItem[]>;
}


// RC1330: resolve custody uncertainty without retrying the settlement.
export type SettlementResolution =
  | {status:'recorded';pending:PendingSettlement}
  | {status:'not_committed';pending:PendingSettlement};

export interface SettlementResolutionOptions {
 observed?:PendingSettlement;
 retainNoncommitment?:boolean;
}

export async function resolvePendingSettlement(
 scope:{shopId:number;userId:number},
 resolve:(p:PendingSettlement)=>Promise<unknown>,
 current:()=>boolean,
 options:SettlementResolutionOptions={}
):Promise<SettlementResolution>{
 const observed=options.observed
  ?JSON.parse(JSON.stringify(options.observed)) as PendingSettlement
  :null;
 const retain=options.retainNoncommitment===true;

 return lock(scope,async()=>{
  if(!current())throw fail();

  const durable=readSettlement(scope);

  if(observed&&!valid(observed,scope))throw fail();
  if(durable&&observed&&!sameSettlement(durable,observed))throw fail();

  const p=durable??observed;
  if(!p)throw fail();

  const receipt=await resolve(JSON.parse(JSON.stringify(p)));
  if(!current())throw fail();

  if(!sameSettlement(readSettlement(scope),durable))throw fail();

  if((receipt as {status?:string}|null)?.status==='recorded'){
   assertRecordedSettlement(p,receipt);

   if(durable)clearSettlement(durable);

   return {status:'recorded',pending:p};
  }

  if(!matchesSettlementClosure(p,receipt))throw fail();

  // An absent fence is never recreated from stale in-memory intent.
  // Operational callers may restore only an exact retained envelope.
  if(durable&&!retain)clearSettlement(durable);

  return {status:'not_committed',pending:p};
 });
}
