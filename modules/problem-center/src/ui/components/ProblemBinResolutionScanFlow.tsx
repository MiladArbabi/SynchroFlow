import {useEffect,useRef,useState} from 'react';
import {Alert,Box,Button,TextField,Typography} from '@mui/material';
import {completeSettlementCohort,isLossAuthorizationRefusal} from '../problemBinResolutionRecovery.js';
import type {CustodyItem,SettlementRecovery,PendingSettlement} from '../problemBinResolutionRecovery.js';
function sameCustody(a:CustodyItem,b:CustodyItem):boolean{
 if(a.id!==b.id||a.kind!==b.kind
  ||a.problem_bin_location!==b.problem_bin_location
  ||a.quantity!==b.quantity)return false;

 if(a.mode==='quantity'){
  if(b.mode!=='quantity'
   ||a.representation!==b.representation
   ||a.variant_id!==b.variant_id
   ||a.expected_version!==b.expected_version
   ||a.original_quantity!==b.original_quantity
   ||a.remaining_quantity!==b.remaining_quantity
   ||a.released_quantity!==b.released_quantity
   ||a.written_off_quantity!==b.written_off_quantity)return false;

  if(a.representation==='whole_cohort')
   return b.representation==='whole_cohort'
    &&a.cohort_fingerprint===b.cohort_fingerprint
    &&JSON.stringify(a.member_ids)===JSON.stringify(b.member_ids);

  return true;
 }

 return b.mode!=='quantity'
  &&a.lasyncro_unit_id===b.lasyncro_unit_id;
}

function matchesIntent(p:PendingSettlement,item:CustodyItem):boolean{
 const r=p.request;
 if(p.kind!==item.kind
  ||p.expectedBin!==item.problem_bin_location
  ||(p.kind==='legacy'?r.problem_task_id:r.registration_id)!==item.id)
   return false;

 if(r.mode==='quantity'){
  if(item.mode!=='quantity'||!p.expectedBalance)return false;
  const balance=p.expectedBalance;

  if(r.variant_id!==item.variant_id
   ||r.representation!==item.representation
   ||r.expected_version!==item.expected_version
   ||balance.original_quantity!==item.original_quantity
   ||balance.remaining_quantity!==item.remaining_quantity
   ||balance.released_quantity!==item.released_quantity
   ||balance.written_off_quantity!==item.written_off_quantity
   ||r.quantity>item.remaining_quantity)return false;

  if(r.representation==='whole_cohort')
   return item.representation==='whole_cohort'
    &&r.cohort_fingerprint===item.cohort_fingerprint
    &&JSON.stringify(r.member_ids)===JSON.stringify(item.member_ids)
    &&completeSettlementCohort(item,r.quantity,item);

  return true;
 }

 return item.mode!=='quantity'
  &&r.lasyncro_unit_id===item.lasyncro_unit_id;
}

const samePending=(a:PendingSettlement|null,b:PendingSettlement|null)=>
 JSON.stringify(a)===JSON.stringify(b);

const LOSS_REFUSED='Only an owner or admin can write off stock. Nothing was written off.';

/**
 * canDecideLoss: owner/admin loss authority (Write off). Omitted means hidden
 * (fail closed). Advisory only: the server's 403 ACTION_FORBIDDEN is authoritative.
 * Release stays available to every Problem Center resolver.
 */
export default function ProblemBinResolutionScanFlow({item,recovery,onExit,onSettled,suspended=false,canDecideLoss=false}:{item:CustodyItem;recovery:SettlementRecovery;onExit:()=>void;onSettled:()=>unknown;suspended?:boolean;canDecideLoss?:boolean}) {
 const [bin,setBin]=useState(''),[unit,setUnit]=useState(''),[destination,setDestination]=useState(''),[reason,setReason]=useState<'damaged'|'defective'>('damaged');
 const [quantity,setQuantity]=useState(0);const aggregate=item.mode==='quantity';
 const cohort=item.mode==='quantity'&&item.representation==='whole_cohort';
 const quantityValid=aggregate&&Number.isSafeInteger(quantity)&&quantity>0&&quantity<=item.remaining_quantity&&(!cohort||completeSettlementCohort(item,quantity,item));
 const writesEnabled=!aggregate||recovery.writesEnabled!==false;
 const automatic=Boolean(recovery.resolve);
 const [pending,setPending]=useState(()=>{
  try{return Boolean(recovery.read());}catch{return true;}
 });
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const guard=useRef(false),mounted=useRef(true);
 const input=useRef<HTMLInputElement>(null);
 const unitInput=useRef<HTMLInputElement>(null);
 const destinationInput=useRef<HTMLInputElement>(null);

 const observed=useRef<PendingSettlement|null>(null);
 const closed=useRef<PendingSettlement|null>(null);
 const latest=useRef({recovery,item,suspended,onSettled,onExit});
 latest.current={recovery,item,suspended,onSettled,onExit};

 const connection=useRef(automatic&&!navigator.onLine);
 const epoch=useRef(0);
 const [paused,setPaused]=useState(connection.current);
 const [stale,setStale]=useState(false);

 const pause=()=>{
  epoch.current++;
  connection.current=true;
  setPaused(true);
 };

 const resume=()=>{
  connection.current=false;
  setPaused(false);
 };

 const resetInputs=()=>{
  setBin('');setUnit('');setDestination('');
  setQuantity(0);setReason('damaged');
 };

 const refresh=()=>{
  try{
   const p=latest.current.recovery.read();

   if(!automatic){
    setPending(Boolean(p));
    return;
   }

   if(p&&samePending(p,closed.current))return;

   if(p){
    observed.current=p;
    closed.current=null;
    setPending(true);
   }else if(observed.current){
    closed.current=null;
    setPending(true);
   }else{
    setPending(false);
   }
  }catch{
   setPending(true);
   setError('Browser recovery unavailable. Do not repeat settlement.');
  }
 };

 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);

 useEffect(()=>{
  refresh();
  window.addEventListener('storage',refresh);
  window.addEventListener('focus',refresh);
  return()=>{
   window.removeEventListener('storage',refresh);
   window.removeEventListener('focus',refresh);
  };
 },[recovery]);

 useEffect(()=>{
  if(!automatic)return;
  const offline=()=>pause();
  window.addEventListener('offline',offline);
  if(!navigator.onLine)offline();
  return()=>window.removeEventListener('offline',offline);
 },[automatic]);

 useEffect(()=>{
  if(!pending&&!busy&&!paused&&!stale&&!suspended){
   if(!bin)input.current?.focus();
   else if(!unit)unitInput.current?.focus();
   else destinationInput.current?.focus();
  }
 },[pending,busy,paused,stale,suspended]);

 const recover=async()=>{
  const adapter=latest.current.recovery;

  if(!adapter.resolve||guard.current
   ||latest.current.suspended||!navigator.onLine)return;

  guard.current=true;
  setBusy(true);

  const started=epoch.current;
  const current=()=>mounted.current
   &&!latest.current.suspended
   &&navigator.onLine
   &&started===epoch.current
   &&latest.current.recovery.scopeKey===adapter.scopeKey;

  try{
   const durable=adapter.read();

   if(durable)observed.current=durable;

   const original=observed.current;
   let terminal:PendingSettlement|null=null;

   if(original){
    const outcome=await adapter.resolve({observed:original});

    if(!mounted.current
     ||latest.current.recovery.scopeKey!==adapter.scopeKey)return;

    if(outcome.status==='recorded'){
     observed.current=null;
     closed.current=null;
     setPending(false);
     latest.current.onSettled();
     latest.current.onExit();
     return;
    }

    terminal=outcome.pending;
   }

   if(!current()||!adapter.refreshCustody)return;

   // A noncommitment receipt is not a current stock verification.
   const custody=await adapter.refreshCustody();

   if(!current())return;

   const latestItem=latest.current.item;
   const fresh=custody.find(i=>
    i.kind===latestItem.kind&&i.id===latestItem.id
   );

   const remaining=adapter.read();

   if(remaining&&(!terminal||!samePending(remaining,terminal))){
    observed.current=remaining;
    closed.current=null;
    setPending(true);
    return;
   }

   if(!fresh||!sameCustody(latestItem,fresh)){
    resetInputs();
    setStale(true);
    setPending(false);
    resume();
    setError('Custody changed. Return to Problem Center and select the current stock.');
    return;
   }

   setStale(false);

   if(terminal&&remaining&&samePending(terminal,remaining)){
    closed.current=remaining;
    observed.current=remaining;

    if(matchesIntent(terminal,fresh)){
     const r=terminal.request;
     setBin(r.problem_bin_scan);
     setUnit(r.mode==='quantity'?r.product_scan:r.lasyncro_unit_id);
     setDestination(r.destination_scan??'');
     setReason(r.write_off_reason??'damaged');
     setQuantity(r.mode==='quantity'?r.quantity:0);

     setError(r.action==='release'
      ?'Settlement was not recorded. Confirm the release again.'
      :'Settlement was not recorded. Confirm the write-off again.');
    }else{
     resetInputs();
     setError('Previous settlement was not recorded. Verify the current stock.');
    }
   }else{
    // Another tab cleared the old fence. Never restore obsolete inputs.
    observed.current=null;
    closed.current=null;
    resetInputs();
    setError('Custody refreshed. Verify the current stock.');
   }

   setPending(false);
   resume();
  }catch{
   if(mounted.current){
    setPending(true);
    setError('Settlement confirmation remains pending. Do not repeat it.');
   }
  }finally{
   guard.current=false;
   if(mounted.current)setBusy(false);
  }
 };

 const reconnect=async()=>{
  const adapter=latest.current.recovery;

  if(!connection.current||guard.current||latest.current.suspended
   ||!navigator.onLine||!adapter.refreshCustody)return;

  guard.current=true;
  setBusy(true);
  const started=epoch.current;

  try{
   const custody=await adapter.refreshCustody();

   if(!mounted.current||latest.current.suspended
    ||!navigator.onLine||started!==epoch.current
    ||latest.current.recovery.scopeKey!==adapter.scopeKey)return;

   const durable=adapter.read();

   if((durable&&!samePending(durable,closed.current))
    ||(!durable&&observed.current)){
    refresh();
    return;
   }

   const latestItem=latest.current.item;
   const fresh=custody.find(i=>
    i.kind===latestItem.kind&&i.id===latestItem.id
   );

   if(!fresh||!sameCustody(latestItem,fresh)){
    resetInputs();
    setStale(true);
    setError('Custody changed. Return to Problem Center and select the current stock.');
   }else{
    setError('');
   }

   resume();
  }catch{
   // Failed server verification never reopens settlement controls.
  }finally{
   guard.current=false;
   if(mounted.current)setBusy(false);
  }
 };

 const recoverRef=useRef(recover);
 recoverRef.current=recover;
 const reconnectRef=useRef(reconnect);
 reconnectRef.current=reconnect;

 useEffect(()=>{
  if(!automatic||(!pending&&!paused)||suspended||stale)return;

  const probe=()=>{
   if(pending)void recoverRef.current();
   else void reconnectRef.current();
  };

  probe();
  window.addEventListener('online',probe);
  window.addEventListener('storage',probe);

  const timer=window.setInterval(probe,5000);

  return()=>{
   window.removeEventListener('online',probe);
   window.removeEventListener('storage',probe);
   window.clearInterval(timer);
  };
 },[automatic,pending,paused,suspended,stale]);

 const run=async(action:'release'|'write_off'|'check')=>{
  if(automatic&&!navigator.onLine){pause();return;}

  if(guard.current||suspended||connection.current||stale
   ||(automatic&&pending))return;

  guard.current=true;
  setBusy(true);
  setError('');

  const started=epoch.current;

  const requireCurrent=()=>{
   if(automatic&&(!mounted.current||latest.current.suspended
    ||!navigator.onLine||connection.current||started!==epoch.current))
     throw new Error('Settlement interrupted.');
  };

  const submit: SettlementRecovery['submit']=async(...args)=>{
   requireCurrent();

   if(!automatic)return recovery.submit(...args);

   const durable=recovery.read();

   if(!samePending(durable,closed.current))
    throw new Error('Settlement confirmation remains pending.');

   await recovery.submit(
    args[0],args[1],args[2],args[3],closed.current??undefined,
    p=>{
     observed.current=p;
     closed.current=null;
     requireCurrent();
    }
   );

   observed.current=null;
   closed.current=null;
  };

  try {
   requireCurrent();
   if(action==='check')await recovery.check();else {
    if(!writesEnabled)throw new Error('New settlements are unavailable.');
    if(action==='write_off'&&!canDecideLoss)throw new Error(LOSS_REFUSED);
    if(!bin.trim()||!unit.trim()||(!aggregate&&unit!==item.lasyncro_unit_id))throw new Error(aggregate?'Verify the Problem Bin and product label.':'Verify the exact Problem Bin and unit.');
    if(aggregate&&!quantityValid)throw new Error(cohort?'Confirm the complete outstanding cohort quantity. Partial settlement is not allowed.':'Enter a positive quantity within remaining custody.');
    if(action==='release'&&!destination.trim())throw new Error('Scan a release destination.');
    // Settlements store the code or override. A full address becomes its code
    // before the operation exists, so a retry repeats exactly the same request.
    const stored=async(scan:string)=>{
     const location=await recovery.resolveLocation?.(scan.trim());
     return location&&scan.trim()!==location.location_code&&scan.trim()!==location.barcode?location.location_code:scan;
    };
    const binScan=await stored(bin),destinationScan=action==='release'?await stored(destination):'';
    requireCurrent();
    if(aggregate){
     const common={operation_id:crypto.randomUUID(),registration_id:item.id,mode:'quantity' as const,variant_id:item.variant_id,action,problem_bin_scan:binScan.trim(),product_scan:unit.trim(),quantity,expected_version:item.expected_version,...(action==='release'?{destination_scan:destinationScan.trim()}:{write_off_reason:reason})};
     await submit('registration',item.representation==='whole_cohort'?{...common,representation:'whole_cohort',member_ids:[...item.member_ids],cohort_fingerprint:item.cohort_fingerprint}:{...common,representation:'aggregate_counted'},item.problem_bin_location,{original_quantity:item.original_quantity,remaining_quantity:item.remaining_quantity,released_quantity:item.released_quantity,written_off_quantity:item.written_off_quantity,expected_version:item.expected_version});
    }
    else await submit(item.kind,{operation_id:crypto.randomUUID(),action,problem_bin_scan:binScan,lasyncro_unit_id:unit,...(item.kind==='registration'?{registration_id:item.id}:{problem_task_id:item.id}),...(action==='release'?{destination_scan:destinationScan.trim()}:{write_off_reason:reason})},item.problem_bin_location);
   }if(mounted.current){onSettled();onExit();}
  }catch(e:unknown){
   const transport=e as {
    isAxiosError?:boolean;response?:unknown;code?:string
   };

   if(automatic&&mounted.current&&(
    !navigator.onLine||connection.current||started!==epoch.current
    ||(transport?.isAxiosError&&!transport.response
       &&transport.code!=='ERR_CANCELED')
   ))pause();

   // Definitive refusal: submitSettlement already released this exact pending
   // submission, so the flow is not fenced and Release stays usable.
   const refused=action==='write_off'&&isLossAuthorizationRefusal(e);
   if(refused&&mounted.current){observed.current=null;closed.current=null;}

   if(mounted.current){const server=(e as {response?:{data?:{error?:unknown}}})?.response?.data?.error;const code=(e as {response?:{data?:{code?:string}}})?.response?.data?.code;setError(refused?LOSS_REFUSED:cohort&&code&&/COHORT|LOT_MISMATCH|BALANCE_STALE/.test(code)?'Cohort membership or custody changed. Do not repeat settlement. Check its outcome, then refresh outstanding custody before verifying again.':typeof server==='string'?server:e instanceof Error?e.message:'Unable to confirm settlement.');}}
  finally{guard.current=false;if(mounted.current){setBusy(false);refresh();}}
 };
 return <Box aria-hidden={suspended||undefined} inert={suspended?true:undefined} aria-label="Verify Problem Bin settlement" sx={{p:2,display:'grid',gap:2,minWidth:0,minHeight:0,...(aggregate?{maxHeight:{xs:'none',md:'65vh'},overflowY:'auto',flexShrink:1}: {})}}>
  <Typography>Verify custody · {item.product_title??item.lasyncro_unit_id??'Counted stock'} · {item.problem_bin_location}</Typography>
  {aggregate&&<Typography>Original: {item.original_quantity} · Remaining: {item.remaining_quantity} · Released: {item.released_quantity} · Written off: {item.written_off_quantity}</Typography>}
  {cohort&&<Alert severity="info">Complete cohort required: {item.remaining_quantity}. Release or write off every member together; partial settlement is not allowed.</Alert>}
  {(pending||paused||stale)?<Alert severity="warning">
    {stale?error:paused
     ?(!navigator.onLine?'Waiting for connection. Settlement preserved.':'Verifying current custody.')
     :automatic?error||'Verifying settlement. Do not repeat it.'
     :'Settlement confirmation pending. Do not repeat it.'}
    {!automatic&&pending&&<Button disabled={busy||suspended} onClick={()=>void run('check')}>Check settlement outcome</Button>}
   </Alert>:<>
   <TextField inputRef={input} label="Scan Problem Bin code" value={bin} disabled={busy||suspended} onChange={e=>setBin(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!suspended)unitInput.current?.focus();}} />
   <TextField inputRef={unitInput} label={aggregate?'Scan product label':'Scan exact unit label'} value={unit} disabled={busy||suspended} onChange={e=>setUnit(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!suspended)destinationInput.current?.focus();}} />
   <TextField inputRef={destinationInput} label="Scan release destination" value={destination} disabled={busy||suspended} onChange={e=>setDestination(e.target.value)} />
   {aggregate&&<TextField label="Settlement quantity" type="number" value={quantity} disabled={busy||suspended||!writesEnabled} inputProps={{min:0,max:item.remaining_quantity,step:1}} onChange={e=>setQuantity(Number(e.target.value))}/>}
   <Button disabled={busy||suspended||!writesEnabled||(aggregate&&!quantityValid)} onClick={()=>void run('release')}>{cohort?'Release complete cohort':aggregate?'Release verified quantity':'Release verified unit'}</Button>
   {canDecideLoss&&<><label>Write-off reason<select aria-label="Write-off reason" disabled={busy||suspended} value={reason} onChange={e=>setReason(e.target.value as 'damaged'|'defective')}><option value="damaged">Damaged</option><option value="defective">Defective</option></select></label>
   <Button disabled={busy||suspended||!writesEnabled||(aggregate&&!quantityValid)} onClick={()=>void run('write_off')}>{cohort?'Write off complete cohort':aggregate?'Confirm quantity write-off':'Confirm write-off of verified unit'}</Button></>}
  </>}
  {!writesEnabled&&!pending&&<Alert severity="info">New settlements are unavailable. Existing outcomes can still be checked.</Alert>}
  {error&&(!automatic||(!pending&&!paused&&!stale))&&<Alert severity="error">{error}</Alert>}<Button onClick={onExit}>Back to Problem Center</Button>
 </Box>;
}
