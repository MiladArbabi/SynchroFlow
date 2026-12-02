/** Free Scan write-ahead fence. Never an offline queue; recovery only reads. */
export type ProblemBinReason = 'routine' | 'damaged' | 'defective';
export interface ProblemBinScope { shopId: number; userId: number }
export interface ProblemBinBody {
  device_event_id: string;
  lasyncro_unit_id: string;
  problem_bin_location: string;
  quarantine_reason: ProblemBinReason;
}
export interface LegacyPendingProblemBinOperation extends ProblemBinScope {
  version: 1;
  context: 'free_scan';
  body: ProblemBinBody;
}
export interface ExactRegistrationBody {
  operation_id: string; mode: 'exact'; lasyncro_unit_id: string;
  problem_bin_location: string; custody_version: string;
  quarantine_reason?: never; device_event_id?: never;
}
export interface AggregateRegistrationBody {
 lasyncro_unit_id?:never; quarantine_reason?:never; device_event_id?:never;
 operation_id:string; mode:'quantity'; representation:'aggregate_counted'; product_scan:string; variant_id:string; source_location:string; problem_bin_location:string; quantity:number; custody_version:string;
}
export interface CohortRegistrationBody extends Omit<AggregateRegistrationBody,'representation'> {representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string}
export interface PendingExactRegistration extends ProblemBinScope {
  version: 2; context: 'free_scan'; body: ExactRegistrationBody | AggregateRegistrationBody | CohortRegistrationBody;
}
export type PendingProblemBinOperation = LegacyPendingProblemBinOperation | PendingExactRegistration;
export interface ExactRegistrationPreview { lasyncro_unit_id: string; custody_version: string; source_location: string; product_title?: string; variant_title?: string; image_url?: string; sku?: string }
export interface AggregateRegistrationPreview { mode:'quantity'; representation:'aggregate_counted'; variant_id:string; source_location:string; problem_bin_location:string; custody_version:string; quantity_max:number; product_title?:string; variant_title?:string; image_url?:string; sku?:string }
export interface CohortRegistrationPreview extends Omit<AggregateRegistrationPreview,'representation'> {representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string;quantity:number;quantity_required:number}
export type QuantityRegistrationPreview=AggregateRegistrationPreview|CohortRegistrationPreview;
export interface RegistrationProduct {variant_id:string;product_title?:string;variant_title?:string;image_url?:string;sku?:string}
export interface ProblemBinRecovery {
  registration?: { preview: (lsu: string, bin: string) => Promise<ExactRegistrationPreview>; submit: (body: ExactRegistrationBody | AggregateRegistrationBody | CohortRegistrationBody,
    replacement?: PendingProblemBinOperation,
    observe?: (pending:PendingProblemBinOperation)=>void) => Promise<void>; aggregate?: {identify:(scan:string)=>Promise<RegistrationProduct>;preview:(product:string,source:string,bin:string)=>Promise<QuantityRegistrationPreview>} };
  scopeKey: string;
  writesEnabled: boolean;
  read: () => PendingProblemBinOperation | null;
  submit: (lsu:string,bin:string,reason:ProblemBinReason,
    replacement?:PendingProblemBinOperation,
    observe?:(pending:PendingProblemBinOperation)=>void)=>Promise<void>;
  check: () => Promise<void>;
  resolve?: (options?:ProblemBinResolutionOptions)=>Promise<ProblemBinResolution>;
  probeConnection?: ()=>Promise<void>;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 255;
export function completeCohortMembers(ids:unknown,quantity:number,fingerprint:unknown):ids is string[] {
 return Array.isArray(ids)&&Number.isSafeInteger(quantity)&&quantity>0&&ids.length===quantity&&new Set(ids).size===ids.length
  && ids.every(id=>typeof id==='string'&&uuid.test(id))&&JSON.stringify(ids)===JSON.stringify([...ids].sort())&&typeof fingerprint==='string'&&/^[0-9a-f]{64}$/.test(fingerprint);
}
export function completeCohortPreview(p:CohortRegistrationPreview):boolean {
 return completeCohortMembers(p.member_ids,p.quantity_required,p.cohort_fingerprint)&&p.quantity===p.quantity_required&&p.quantity_max===p.quantity_required;
}
const failure = () => new Error('Problem Bin confirmation remains pending. Do not repeat the operation; check again when access and browser storage are available.');
const key = (s: ProblemBinScope) => {
  if (!Number.isSafeInteger(s.shopId) || s.shopId <= 0 || !Number.isSafeInteger(s.userId) || s.userId <= 0) throw failure();
  return `sf:problem-bin-pending:v1:${s.shopId}:${s.userId}`;
};
function valid(p: PendingProblemBinOperation, s: ProblemBinScope): boolean {
  if (p?.version === 2) {
    const b = p.body;
    if(b.mode==='quantity'&&b.representation==='whole_cohort')return p.shopId===s.shopId&&p.userId===s.userId&&p.context==='free_scan'
      &&Object.keys(b).sort().join(',')==='cohort_fingerprint,custody_version,member_ids,mode,operation_id,problem_bin_location,product_scan,quantity,representation,source_location,variant_id'
      &&uuid.test(b.operation_id)&&uuid.test(b.variant_id)&&text(b.product_scan)&&!/^(LSU|LSO)-/.test(b.product_scan)&&text(b.source_location)&&text(b.problem_bin_location)&&b.source_location!==b.problem_bin_location
      &&/^[0-9a-f]{64}$/.test(b.custody_version)&&completeCohortMembers(b.member_ids,b.quantity,b.cohort_fingerprint)&&b.quantity<=2147483647;
    if (b.mode === 'quantity') return p.shopId === s.shopId && p.userId === s.userId && p.context === 'free_scan'
      && Object.keys(b).sort().join(',') === 'custody_version,mode,operation_id,problem_bin_location,product_scan,quantity,representation,source_location,variant_id'
      && uuid.test(b.operation_id) && b.representation === 'aggregate_counted' && uuid.test(b.variant_id)
      && text(b.product_scan) && text(b.source_location) && text(b.problem_bin_location) && b.source_location !== b.problem_bin_location
      && text(b.custody_version) && Number.isSafeInteger(b.quantity) && b.quantity > 0 && b.quantity <= 2147483647;
    return p.shopId === s.shopId && p.userId === s.userId && p.context === 'free_scan'
      && Object.keys(b).sort().join(',') === 'custody_version,lasyncro_unit_id,mode,operation_id,problem_bin_location'
      && uuid.test(b.operation_id) && b.mode === 'exact' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id)
      && text(b.problem_bin_location) && text(b.custody_version);
  }
  const b = p?.body;
  return p?.version === 1 && p.shopId === s.shopId && p.userId === s.userId && p.context === 'free_scan'
    && !!b && typeof b.device_event_id === 'string' && uuid.test(b.device_event_id)
    && typeof b.lasyncro_unit_id === 'string' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id)
    && text(b.problem_bin_location) && b.problem_bin_location === b.problem_bin_location.trim()
    && ['routine', 'damaged', 'defective'].includes(b.quarantine_reason);
}
export function readPendingProblemBin(s: ProblemBinScope): PendingProblemBinOperation | null {
  try {
    const raw = window.localStorage.getItem(key(s));
    if (raw === null) return null;
    const p = JSON.parse(raw);
    if (!valid(p, s)) throw failure();
    return p;
  } catch { throw failure(); }
}
/** Caller holds the scoped Web Lock. Never replace an unresolved operation. */
export function savePendingProblemBin(p: PendingProblemBinOperation): void {
  persistPendingProblemBin(p,null);
}

const samePending = (
  a:PendingProblemBinOperation|null,
  b:PendingProblemBinOperation|null
) => JSON.stringify(a) === JSON.stringify(b);

function persistPendingProblemBin(
  p:PendingProblemBinOperation,
  expected:PendingProblemBinOperation|null
):void {
  try {
    if (!valid(p,p) || !samePending(readPendingProblemBin(p),expected)) throw failure();
    const encoded = JSON.stringify(p);
    window.localStorage.setItem(key(p), encoded);
    if (window.localStorage.getItem(key(p)) !== encoded || !readPendingProblemBin(p)) throw failure();
  } catch { throw failure(); }
}
function matches(p: PendingProblemBinOperation, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, any>;
  if (r.shop_id !== undefined && r.shop_id !== p.shopId) return false;
  if (r.request !== undefined && !exactRecoveryRequest(p,value)) return false;
  const result = r.result;
  if(p.version===2&&p.body.mode==='quantity'&&p.body.representation==='whole_cohort'){
    const b=p.body;
    return r.status==='recorded'&&r.operation_identity===b.operation_id&&r.operator_id===p.userId&&!!r.request
      &&Object.keys(r.request).sort().join(',')===Object.keys(b).sort().join(',')&&Object.entries(b).every(([k,v])=>JSON.stringify(r.request[k])===JSON.stringify(v))
      &&result?.context==='problem_bin_registration'&&result.operation_id===b.operation_id&&result.registration_id===b.operation_id&&result.mode==='quantity'&&result.representation==='whole_cohort'
      &&result.variant_id===b.variant_id&&result.quantity===b.quantity&&result.quantity_required===b.quantity&&result.quantity_max===b.quantity
      &&JSON.stringify(result.member_ids)===JSON.stringify(b.member_ids)&&result.cohort_fingerprint===b.cohort_fingerprint
      &&result.source_location===b.source_location&&result.problem_bin_location===b.problem_bin_location&&result.custody_version===b.custody_version&&['received','stowed'].includes(result.source_status)
      &&Array.isArray(result.movement_ids)&&result.movement_ids.length===2&&result.movement_ids.every((id:unknown)=>typeof id==='string'&&uuid.test(id))&&new Set(result.movement_ids).size===2&&result.lasyncro_unit_id==null;
  }
  if (p.version === 2 && p.body.mode === 'quantity') {
    const b=p.body;
    return r.status==='recorded' && r.operation_identity===b.operation_id && r.operator_id===p.userId && !!r.request
      && Object.keys(r.request).sort().join(',')===Object.keys(b).sort().join(',') && Object.entries(b).every(([k,v])=>r.request[k]===v)
      && result?.context==='problem_bin_registration' && result.operation_id===b.operation_id && result.registration_id===b.operation_id
      && result.mode==='quantity' && result.representation==='aggregate_counted' && result.variant_id===b.variant_id
      && result.quantity===b.quantity && result.source_location===b.source_location && result.problem_bin_location===b.problem_bin_location
      && result.custody_version===b.custody_version && typeof result.count_anchor==='string' && uuid.test(result.count_anchor)
      && Array.isArray(result.movement_ids) && result.movement_ids.length===2 && result.movement_ids.every((id:unknown)=>typeof id==='string'&&uuid.test(id))
      && result.movement_ids[0]!==result.movement_ids[1] && result.lasyncro_unit_id==null;
  }
  if (p.version === 2) return r.status === 'recorded' && r.operation_identity === p.body.operation_id
    && r.operator_id === p.userId && !!r.request
    && Object.keys(r.request).sort().join(',') === Object.keys(p.body).sort().join(',')
    && Object.entries(p.body).every(([k,v]) => r.request[k] === v)
    && result?.context === 'problem_bin_registration' && result.registration_id === p.body.operation_id
    && result.operation_id === p.body.operation_id && result.quantity === 1
    && result.lasyncro_unit_id === p.body.lasyncro_unit_id && result.problem_bin_location === p.body.problem_bin_location
    && text(result.source_location) && result.source_location !== p.body.problem_bin_location
    && ['received','stowed'].includes(result.source_status);

  return r.status === 'recorded' && r.operation_identity === p.body.device_event_id && r.operator_id === p.userId
    && !!result && result.context === 'free_scan' && result.lasyncro_unit_id === p.body.lasyncro_unit_id
    && result.problem_bin_location === p.body.problem_bin_location && result.quarantine_reason === p.body.quarantine_reason
    && typeof result.problem_task_id === 'string' && uuid.test(result.problem_task_id)
    && text(result.source_location) && result.source_location !== p.body.problem_bin_location
    && (result.source_status === 'stowed' || (result.source_status === 'received' && result.source_location === `WH-${p.shopId}-ROOT`));
}
async function locked<T>(s: ProblemBinScope, run: () => Promise<T>): Promise<T> {
  const name = key(s);
  if (!navigator.locks?.request) throw failure();
  return navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, async lock => {
    if (!lock) throw failure();
    return run();
  });
}
function assertCurrent(current: () => boolean): void { if (!current()) throw failure(); }
async function confirm(p: PendingProblemBinOperation, get: (id: string) => Promise<unknown>, current: () => boolean): Promise<void> {
  assertCurrent(current);
  const receipt = await get(p.version === 2 ? p.body.operation_id : p.body.device_event_id);
  assertCurrent(current);
  if (!matches(p, receipt)) throw failure();
  // Full envelope comparison protects against clearing newer/different pending work.
  const encoded = JSON.stringify(p);
  if (JSON.stringify(readPendingProblemBin(p)) !== encoded) throw failure();
  window.localStorage.removeItem(key(p));
  if (window.localStorage.getItem(key(p)) !== null) throw failure();
}
export async function submitProblemBinOperation<T extends PendingProblemBinOperation>(p: T,
  post: (body: T['body']) => Promise<unknown>,
  get: (id: string) => Promise<unknown>,
  current: () => boolean,
  replacement?: ClosedProblemBinReplacement
): Promise<void> {
  const immutable = JSON.parse(JSON.stringify(p)) as T;
  const previous = replacement
    ? JSON.parse(JSON.stringify(replacement.pending)) as PendingProblemBinOperation
    : null;
  const resolvePrevious = replacement?.resolve;

  return locked(immutable, async () => {
    assertCurrent(current);

    if (previous) {
      if (!valid(immutable,immutable)
        || !valid(previous,immutable)
        || operationIdentity(previous) === operationIdentity(immutable)
        || !samePending(readPendingProblemBin(immutable),previous)
        || !resolvePrevious) throw failure();

      const closure = await resolvePrevious(
        JSON.parse(JSON.stringify(previous))
      );

      assertCurrent(current);
      if (!matchesNoncommitment(previous,closure)) throw failure();
    }

    persistPendingProblemBin(immutable,previous);
    assertCurrent(current);
    await post(JSON.parse(JSON.stringify(immutable.body)));
    await confirm(immutable, get, current);
  });
}
export async function recoverProblemBinOperation(s: ProblemBinScope,
  get: (id: string) => Promise<unknown>, current: () => boolean): Promise<void> {
  return locked(s, async () => {
    assertCurrent(current);
    const p = readPendingProblemBin(s);
    if (!p) throw failure();
    await confirm(p, get, current);
  });
}



function operationIdentity(p:PendingProblemBinOperation):string {
  return p.version===2?p.body.operation_id:p.body.device_event_id;
}

function exactRecoveryRequest(
  p:PendingProblemBinOperation,value:unknown
):boolean {
  const r=value as Record<string,any>|null;
  const request=r?.request;

  return Boolean(request && typeof request==='object'
    && !Array.isArray(request)
    && Object.keys(request).length===Object.keys(p.body).length
    && Object.entries(p.body).every(([k,v])=>
      Object.prototype.hasOwnProperty.call(request,k)
      && JSON.stringify(request[k])===JSON.stringify(v)));
}

function matchesNoncommitment(
  p:PendingProblemBinOperation,value:unknown
):boolean {
  const r=value as Record<string,any>|null;

  return exactRecoveryRequest(p,value)
    && r?.status==='not_committed'
    && r.operator_id===p.userId
    && r.operation_identity===operationIdentity(p)
    && (r.shop_id===undefined||r.shop_id===p.shopId)
    && r.result===undefined;
}

export interface ClosedProblemBinReplacement {
  pending:PendingProblemBinOperation;
  resolve:(pending:PendingProblemBinOperation)=>Promise<unknown>;
}

export interface ProblemBinResolutionOptions {
  observed?:PendingProblemBinOperation;
  retainNoncommitment?:boolean;
}

export type ProblemBinResolution =
  | {status:'recorded';pending:PendingProblemBinOperation}
  | {status:'not_committed';pending:PendingProblemBinOperation};

export async function resolvePendingProblemBinOperation(
  scope:ProblemBinScope,
  resolve:(pending:PendingProblemBinOperation)=>Promise<unknown>,
  current:()=>boolean,
  options:ProblemBinResolutionOptions={}
):Promise<ProblemBinResolution> {
  const observed=options.observed
    ? JSON.parse(JSON.stringify(options.observed)) as PendingProblemBinOperation
    : null;
  const retain=options.retainNoncommitment===true;

  return locked(scope,async()=>{
    assertCurrent(current);

    const durable=readPendingProblemBin(scope);

    if(observed&&!valid(observed,scope))throw failure();
    if(durable&&observed&&!samePending(durable,observed))throw failure();

    const p=durable??observed;
    if(!p)throw failure();

    const value=await resolve(JSON.parse(JSON.stringify(p)));
    assertCurrent(current);

    const closed=matchesNoncommitment(p,value);
    const recorded=matches(p,value);

    if(!closed&&!recorded)throw failure();
    if(!samePending(readPendingProblemBin(scope),durable))throw failure();

    // Retain existing fences, never recreate cleared ones.
    if(!(closed&&retain)&&durable){
      window.localStorage.removeItem(key(scope));
      if(window.localStorage.getItem(key(scope))!==null)throw failure();
    }

    return closed
      ? {status:'not_committed',pending:p}
      : {status:'recorded',pending:p};
  });
}
