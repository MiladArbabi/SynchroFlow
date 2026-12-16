import { ReceiveCta, ReceiveExitSheet, ReceiveFooterButton } from './receive/ReceiveSessionShell.js';
import { ExecutionSessionShell } from './ExecutionSessionShell.js';
import { ScanProductCard } from './ScanProductCard.js';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';
import type { ExactRegistrationPreview, QuantityRegistrationPreview, RegistrationProduct } from '../problemBinPendingRecovery.js';
import {completeCohortPreview} from '../problemBinPendingRecovery.js';
import { useEffect, useRef, useState } from 'react';
import type { ProblemBinRecovery, ProblemBinReason, PendingProblemBinOperation } from '../problemBinPendingRecovery.js';
import { Alert, Box, Button, TextField, Typography } from '@mui/material';

/** Shared scan surface. Free Scan opts into durable recovery; assigned Stow
 * retains its existing in-memory retry and task-adapter behavior. */
export interface ProblemBinScanFlowProps<R> {
  onResolveBin: (scan: string) => Promise<{ location_code: string }>;
  onQuarantine: (lsu: string, bin: string, eventId: string) => Promise<R>;
  onQuarantined?: (result: R, lsu: string, bin: string) => void;
  onExit?: () => void;
  exitLabel?: string;
  disabled?: boolean;
  recovery?: ProblemBinRecovery;
  floorZones?: WarehouseZone[];
}

function newEventId(): string {
  return globalThis.crypto.randomUUID();
}

export default function ProblemBinScanFlow<R>(props: ProblemBinScanFlowProps<R>) {
  if (props.recovery?.registration) return <ExactRegistrationFlow key={props.recovery.scopeKey} {...props} recovery={props.recovery} />;
  if (props.recovery) return <FreeScanProblemBinFlow key={props.recovery.scopeKey} recovery={props.recovery} onResolveBin={props.onResolveBin} onExit={props.onExit} exitLabel={props.exitLabel} disabled={props.disabled} />;
  return <LegacyProblemBinScanFlow {...props} />;
}

function LegacyProblemBinScanFlow<R>({
  onResolveBin, onQuarantine, onQuarantined, onExit, exitLabel = 'Done', disabled = false,
}: ProblemBinScanFlowProps<R>) {
  const [bin, setBin] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const pending = useRef<{ lsu: string; bin: string; id: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const locked = busy || disabled;

  useEffect(() => {
    if (locked) return;
    const timer = setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 50);
    return () => clearTimeout(timer);
  }, [locked, bin]);

  const submit = async (raw: string) => {
    const scan = raw.trim();
    if (!scan || locked) return;
    setValue('');
    setError(null);
    setBusy(true);
    try {
      if (!bin) {
        const resolved = await onResolveBin(scan);
        setSuccess(null);
        setBin(resolved.location_code);
        return;
      }
      if (!scan.startsWith('LSU-')) throw new Error('Scan the exact LSU label on the unit.');
      const prior = pending.current;
      if (prior && (prior.lsu !== scan || prior.bin !== bin)) {
        throw new Error('Retry the previous LSU scan to confirm its saved result before continuing.');
      }
      const request = prior ?? { lsu: scan, bin, id: newEventId() };
      pending.current = request;
      const result = await onQuarantine(request.lsu, request.bin, request.id);
      pending.current = null;
      setBin(null);
      setSuccess(`Unit quarantined · ${request.lsu} · ${request.bin}`);
      onQuarantined?.(result, request.lsu, request.bin);
    } catch (err: any) {
      const status = err?.response?.status;
      if (typeof status === 'number' && status >= 400 && status < 500) pending.current = null;
      setError(err?.response?.data?.error ?? err?.message ?? 'Unable to quarantine the unit. Retry the same scan.');
    } finally {
      setBusy(false);
    }
  };

  const hint = bin ? 'Scan exact LSU label' : 'Scan Problem Bin barcode';
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>
        {bin ? `Scan exact LSU · ${bin}` : 'Scan Problem Bin'}
      </Typography>
      <TextField
        inputRef={inputRef}
        fullWidth
        placeholder={hint}
        inputProps={{ 'aria-label': hint, autoCapitalize: 'off', spellCheck: false }}
        sx={{ '& .MuiInputBase-root': { minHeight: 56, borderRadius: '12px', bgcolor: 'var(--surface)' } }}
        value={value}
        disabled={locked}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') void submit(value); }}
        helperText={locked ? 'Saving scan…' : 'Scanner auto-submits · manual entry: press Enter'}
        autoComplete="off"
      />
      {error && <Alert severity="error" sx={{ py: 0.5, fontSize: 13, borderRadius: '8px' }}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ py: 0.5, fontSize: 13, borderRadius: '8px' }}>{success}</Alert>}
      <Box sx={{ display: 'flex', gap: 1 }}>
        {bin && (
          <Button disabled={locked || Boolean(pending.current)} onClick={() => { setBin(null); setError(null); }}>
            Change Problem Bin
          </Button>
        )}
        {onExit && (
          <Button disabled={locked || Boolean(pending.current)} onClick={onExit}>{exitLabel}</Button>
        )}
      </Box>
    </Box>
  );
}

/** Opt-in Free Scan recovery. Assigned Stow retains its existing adapter path. */
function FreeScanProblemBinFlow({ recovery, onResolveBin, onExit, exitLabel = 'Done', disabled = false }: {
  recovery: ProblemBinRecovery;
  onResolveBin: (scan: string) => Promise<{ location_code: string }>;
  onExit?: () => void;
  exitLabel?: string;
  disabled?: boolean;
}) {
  const read = () => {
    try { return { pending: recovery.read(), storageFailed: false }; }
    catch { return { pending: null, storageFailed: true }; }
  };
  const [durable, setDurable] = useState(read);
  const [bin, setBin] = useState<string | null>(null);
  const [reason, setReason] = useState<ProblemBinReason | ''>('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const latest = useRef(recovery);
  latest.current = recovery;
  useEffect(() => {
    mounted.current = true;
    const refresh = () => {
      try { setDurable({ pending: latest.current.read(), storageFailed: false }); }
      catch { setDurable({ pending: null, storageFailed: true }); }
    };
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => { mounted.current = false; window.removeEventListener('storage', refresh); window.removeEventListener('focus', refresh); };
  }, []);
  const fenced = durable.storageFailed || Boolean(durable.pending);
  useEffect(() => {
    if (!busy && !disabled && !fenced && recovery.writesEnabled) inputRef.current?.focus({ preventScroll: true });
  }, [busy, disabled, fenced, bin, reason, recovery.writesEnabled]);
  const run = async (check: boolean) => {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setBusy(true); setError(null); setSuccess(null);
    let operation: PendingProblemBinOperation | null = null;
    try {
      operation = recovery.read();
      setDurable({ pending: operation, storageFailed: false });
      if (check) {
        if (!operation) throw new Error('No pending operation to check.');
        await recovery.check();
      } else {
        if (operation) throw new Error('Confirmation is pending. Check again before reporting another unit.');
        if (!recovery.writesEnabled) throw new Error('New Problem Bin reports are unavailable.');
        const scan = value.trim();
        if (!scan) return;
        setValue('');
        if (!bin) {
          const resolved = await onResolveBin(scan);
          if (mounted.current) setBin(resolved.location_code);
          return;
        }
        if (!/^LSU-[A-Za-z0-9-]{1,16}$/.test(scan)) throw new Error('Scan the exact LSU label on the unit.');
        if (!reason) throw new Error('Select Routine, Damaged or Defective before reporting the unit.');
        await recovery.submit(scan, bin, reason);
      }
      if (mounted.current) { setBin(null); setReason(''); setSuccess('Unit quarantine confirmed.'); }
    } catch (err: unknown) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Unable to confirm the operation. Check again; do not repeat it.');
    } finally {
      if (mounted.current) { setDurable(read()); setBusy(false); }
      inFlight.current = false;
    }
  };
  return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
    <Typography component="h1">Register into Problem Bin</Typography>
    {durable.storageFailed ? <Alert severity="error">Browser recovery storage is unavailable. Reporting is paused.</Alert>
      : durable.pending ? <Alert severity="warning">Confirmation pending · {durable.pending.body.lasyncro_unit_id} · {durable.pending.body.problem_bin_location} · {durable.pending.body.quarantine_reason}. Do not repeat this operation.</Alert>
      : !recovery.writesEnabled ? <Alert severity="info">New Problem Bin reports are unavailable.</Alert>
      : <>
        <Typography>{bin ? `Scan exact LSU · ${bin}` : 'Scan Problem Bin'}</Typography>
        {bin && <label>Reason<select aria-label="Reason" value={reason} disabled={busy || disabled} onChange={e => setReason(e.target.value as ProblemBinReason | '')}>
          <option value="">Select reason</option><option value="routine">Routine</option><option value="damaged">Damaged</option><option value="defective">Defective</option>
        </select></label>}
        <TextField inputRef={inputRef} value={value} disabled={busy || disabled} placeholder={bin ? 'Scan exact LSU label' : 'Scan Problem Bin barcode'}
          inputProps={{ 'aria-label': bin ? 'Scan exact LSU label' : 'Scan Problem Bin barcode', autoCapitalize: 'off', spellCheck: false }}
          onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void run(false); }} autoComplete="off" />
        {bin && <Button disabled={busy || disabled} onClick={() => { setBin(null); setReason(''); }}>Change Problem Bin</Button>}
      </>}
    {fenced && <Button disabled={busy || disabled || durable.storageFailed} onClick={() => void run(true)}>Check again</Button>}
    {error && <Alert severity="error">{error}</Alert>}
    {success && <Alert severity="success">{success}</Alert>}
    {onExit && <Button onClick={onExit}>{exitLabel}</Button>}
  </Box>;
}

const registrationActionSx = { alignSelf: 'start', justifySelf: 'start', width: { xs: '100%', md: 'auto' } } as const;

/** A persistent bin serves exact scan intent and explicitly confirmed counted stock. */
function ExactRegistrationFlow<R>({recovery,onResolveBin,onExit,disabled=false,floorZones=[]}: ProblemBinScanFlowProps<R> & {recovery:ProblemBinRecovery}) {
 const [bin,setBin]=useState(''),[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [pending,setPending]=useState(false),[confirmed,setConfirmed]=useState(0),[product,setProduct]=useState<ExactRegistrationPreview|null>(null);
 const [identified,setIdentified]=useState<RegistrationProduct|null>(null),[productScan,setProductScan]=useState(''),[quantityProof,setQuantityProof]=useState<QuantityRegistrationPreview|null>(null),[quantity,setQuantity]=useState(0);
 const quantityInput=useRef<HTMLInputElement>(null);
 // MI-D05: same rule as Stow's hasPlacedFloor — the root alone is not a floor.
 const placedFloor=floorZones.some(z=>z.type!=='warehouse'&&z.position_x!=null&&z.position_y!=null);
 const [exitOpen,setExitOpen]=useState(false);
 const input=useRef<HTMLInputElement>(null),guard=useRef(false),mounted=useRef(true),suspended=useRef(disabled),latest=useRef(recovery);suspended.current=disabled;latest.current=recovery;
 const automatic=Boolean(recovery.resolve);
 const connectionRef=useRef(automatic&&!navigator.onLine);
 const connectionEpoch=useRef(0);
 const [connectionPaused,setConnectionPaused]=useState(connectionRef.current);

 const pauseConnection=()=>{
  connectionEpoch.current++;
  connectionRef.current=true;
  setConnectionPaused(true);
 };

 const resumeScanning=()=>{
  connectionRef.current=false;
  setConnectionPaused(false);
 };

 const connectionLost=(e:unknown)=>{
  const err=e as {isAxiosError?:boolean;response?:unknown;code?:string};
  return automatic&&(!navigator.onLine||
   (err?.isAxiosError===true&&!err.response&&err.code!=='ERR_CANCELED'));
 };

 useEffect(()=>{
  if(!automatic)return;
  const offline=()=>pauseConnection();
  window.addEventListener('offline',offline);
  if(!navigator.onLine)offline();
  return()=>window.removeEventListener('offline',offline);
 },[automatic]);
 const observed=useRef<PendingProblemBinOperation|null>(null);
 const closed=useRef<PendingProblemBinOperation|null>(null);
 const same=(a:PendingProblemBinOperation|null,b:PendingProblemBinOperation|null)=>
  JSON.stringify(a)===JSON.stringify(b);
 const resetItem=()=>{setError('');setIdentified(null);setProductScan('');setQuantityProof(null);setQuantity(0);setProduct(null);};
 const cohort=quantityProof?.representation==='whole_cohort';
 const quantityValid=!!quantityProof&&Number.isSafeInteger(quantity)&&quantity>0&&quantity<=quantityProof.quantity_max&&quantity<=2147483647&&(!cohort||(completeCohortPreview(quantityProof)&&quantity===quantityProof.quantity_required));
 const scanLabel=!bin?'Scan Problem Bin barcode':identified?'Scan source location':recovery.registration?.aggregate?'Scan product or exact LSU label':'Scan exact LSU label';
 const refresh=()=>{
  try{
   const p=latest.current.read();

   if(!automatic){
    setPending(Boolean(p));
    return;
   }

   if(p&&same(p,closed.current))return;

   if(p){
    observed.current=p;
    closed.current=null;
    setPending(true);
   }else if(observed.current){
    closed.current=null;
    setPending(true);
   }
  }catch{
   setPending(true);
   setError('Browser recovery is unavailable. Do not repeat a registration.');
  }
 };
 useEffect(()=>{mounted.current=true;refresh();window.addEventListener('storage',refresh);window.addEventListener('focus',refresh);return()=>{mounted.current=false;window.removeEventListener('storage',refresh);window.removeEventListener('focus',refresh);};},[recovery]);
 useEffect(()=>{if(!busy&&!pending&&!connectionPaused&&!disabled&&recovery.writesEnabled)(quantityProof?quantityInput:input).current?.focus({preventScroll:true});},[busy,pending,connectionPaused,disabled,bin,identified,quantityProof,recovery.writesEnabled]);

 const recover=async()=>{
  const adapter=latest.current;
  if(!adapter.resolve||guard.current||suspended.current||!navigator.onLine)return;

  guard.current=true;
  setBusy(true);
  const epoch=connectionEpoch.current;
  const stillConnected=()=>mounted.current
   &&!suspended.current&&navigator.onLine
   &&epoch===connectionEpoch.current;

  let terminal:PendingProblemBinOperation|null=null;

  try{
   const durable=adapter.read();
   if(durable)observed.current=durable;

   if(!observed.current){
    setPending(false);
    return;
   }

   const result=await adapter.resolve({observed:observed.current});
   if(!mounted.current)return;

   const p=result.pending;

   if(result.status==='recorded'){
    observed.current=null;
    closed.current=null;
    resetItem();
    setValue('');
    setBin(p.body.problem_bin_location);
    setConfirmed(n=>n+(p.version===2&&p.body.mode==='quantity'?p.body.quantity:1));
    setPending(false);
    if(stillConnected())resumeScanning();
    refresh();
    return;
   }

   if(!stillConnected())return;

   const remaining=latest.current.read();

   if(!same(remaining,p)){
    observed.current=remaining;
    closed.current=null;

    if(!remaining){
     resetItem();
     setValue('');
     resumeScanning();
    }

    setPending(Boolean(remaining));
    return;
   }

   terminal=p;
   observed.current=p;

   if(!stillConnected())return;

   if(!latest.current.writesEnabled){
    setError('Previous registration was not recorded. New registrations are unavailable.');
    return;
   }

   const adoptClosed=()=>{
    if(!stillConnected())return false;

    const current=latest.current.read();

    if(!same(current,p)){
     if(current)observed.current=current;
     closed.current=null;
     setPending(true);
     return false;
    }

    closed.current=p;
    resumeScanning();
    return true;
   };

   if(p.version===1||p.body.mode==='exact'){
    const unit=p.body.lasyncro_unit_id;

    if(typeof unit!=='string'||!/^LSU-[A-Za-z0-9-]{1,16}$/.test(unit))
     throw new Error('Invalid recovery unit identity.');

    if(!adoptClosed())return;

    resetItem();
    setBin(p.body.problem_bin_location);
    setValue(unit);
    setPending(false);
    setError(p.version===1
     ? 'Previous report was not recorded. Confirm the unit to start a new registration.'
     : 'Registration was not recorded. Confirm the unit again.');
    return;
   }

   const b=p.body;
   const aggregate=latest.current.registration?.aggregate;

   if(!aggregate){
    setError('Counted registrations are unavailable.');
    return;
   }

   const identity=await aggregate.identify(b.product_scan);
   if(!stillConnected())return;

   const proof=await aggregate.preview(
    b.product_scan,b.source_location,b.problem_bin_location
   );
   if(!stillConnected())return;

   const valid=identity.variant_id===b.variant_id
    &&proof.variant_id===b.variant_id
    &&proof.source_location===b.source_location
    &&proof.problem_bin_location===b.problem_bin_location
    &&proof.representation===b.representation
    &&proof.custody_version===b.custody_version
    &&Number.isSafeInteger(proof.quantity_max)
    &&b.quantity<=proof.quantity_max
    &&(b.representation!=='whole_cohort'
     ||(proof.representation==='whole_cohort'
      &&completeCohortPreview(proof)
      &&proof.quantity_required===b.quantity
      &&proof.cohort_fingerprint===b.cohort_fingerprint
      &&JSON.stringify(proof.member_ids)===JSON.stringify(b.member_ids)));

   if(!adoptClosed())return;

   resetItem();
   setBin(b.problem_bin_location);
   setPending(false);

   if(!valid){
    setValue(b.product_scan);
    setError('Stock changed. Verify the product and source again.');
    return;
   }

   setIdentified(identity);
   setProductScan(b.product_scan);
   setQuantityProof(JSON.parse(JSON.stringify(proof)));
   setQuantity(b.quantity);
   setValue('');
   setError('Registration was not recorded. Confirm the quantity again.');
  }catch(e){
   if(mounted.current){
    if(connectionLost(e))pauseConnection();

    const status=(e as {response?:{status?:number}})?.response?.status;

    if(terminal&&terminal.version===2&&terminal.body.mode==='quantity'
     &&stillConnected()&&[400,404,409].includes(status??0)){
     try{
      const durable=latest.current.read();

      if(same(durable,terminal)){
       closed.current=terminal;
       observed.current=terminal;
       resetItem();
       setBin(terminal.body.problem_bin_location);
       setValue(terminal.body.product_scan);
       setPending(false);
       resumeScanning();
       setError('Stock changed. Verify the product and source again.');
       return;
      }

      if(durable)observed.current=durable;
      closed.current=null;
     }catch{
      // Storage failure must remain fenced.
     }
    }

    setPending(true);
    setError('Confirmation remains pending. Do not repeat the registration.');
   }
  }finally{
   guard.current=false;
   if(mounted.current)setBusy(false);
  }
 };

 const resumeConnection=async()=>{
  if(!connectionRef.current||guard.current||suspended.current
   ||!navigator.onLine||!latest.current.probeConnection)return;

  guard.current=true;
  setBusy(true);
  const epoch=connectionEpoch.current;

  const stillConnected=()=>mounted.current
   &&!suspended.current&&navigator.onLine
   &&epoch===connectionEpoch.current;

  try{
   await latest.current.probeConnection();
   if(!stillConnected())return;

   const durable=latest.current.read();

   if(durable&&!same(durable,closed.current)){
    observed.current=durable;
    closed.current=null;
    setPending(true);
    return;
   }

   if(!durable&&observed.current){
    closed.current=null;
    setPending(true);
    return;
   }

   if(quantityProof){
    const aggregate=latest.current.registration?.aggregate;
    if(!aggregate||!latest.current.writesEnabled)return;

    let fresh:QuantityRegistrationPreview;

    try{
     fresh=await aggregate.preview(
      productScan,quantityProof.source_location,bin
     );
    }catch(e){
     if(!stillConnected())return;
     const status=(e as {response?:{status?:number}})?.response?.status;

     if([400,404,409].includes(status??0)){
      setQuantityProof(null);
      setQuantity(0);
      setError('Stock changed. Verify the source again.');
      resumeScanning();
      return;
     }

     throw e;
    }

    if(!stillConnected())return;

    const unchanged=fresh.variant_id===quantityProof.variant_id
     &&fresh.representation===quantityProof.representation
     &&fresh.custody_version===quantityProof.custody_version
     &&fresh.source_location===quantityProof.source_location
     &&fresh.problem_bin_location===bin
     &&Number.isSafeInteger(fresh.quantity_max)
     &&fresh.quantity_max>0
     &&quantity<=fresh.quantity_max
     &&(quantityProof.representation!=='whole_cohort'
      ||(fresh.representation==='whole_cohort'
       &&completeCohortPreview(fresh)
       &&fresh.cohort_fingerprint===quantityProof.cohort_fingerprint
       &&JSON.stringify(fresh.member_ids)===JSON.stringify(quantityProof.member_ids)));

    if(!unchanged){
     setQuantityProof(null);
     setQuantity(0);
     setError('Stock changed. Verify the source again.');
     resumeScanning();
     return;
    }

    setQuantityProof(JSON.parse(JSON.stringify(fresh)));
   }

   const again=latest.current.read();

   if(again&&!same(again,closed.current)){
    observed.current=again;
    closed.current=null;
    setPending(true);
    return;
   }

   if(!again&&observed.current){
    closed.current=null;
    setPending(true);
    return;
   }

   resumeScanning();
   setError('');
  }catch{
   // Failed probes never reopen the scanner.
  }finally{
   guard.current=false;
   if(mounted.current)setBusy(false);
  }
 };

 const recoverRef=useRef(recover);
 recoverRef.current=recover;

 const resumeRef=useRef(resumeConnection);
 resumeRef.current=resumeConnection;

 useEffect(()=>{
  if(!automatic||(!pending&&!connectionPaused)||disabled)return;

  const probe=()=>{
   if(pending)void recoverRef.current();
   else void resumeRef.current();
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
 },[automatic,pending,connectionPaused,disabled]);

 const submitRegistration=async(
  body:Parameters<NonNullable<ProblemBinRecovery['registration']>['submit']>[0],
  requireConnection:()=>void
 )=>{
  requireConnection();
  const registration=latest.current.registration;

  if(!registration||suspended.current||!navigator.onLine)
   throw new Error('Registration unavailable.');

  if(automatic){
   await registration.submit(
    body,closed.current??undefined,p=>{
     observed.current=p;
     // Host invokes this only after durable persistence and before POST.
     requireConnection();
    }
   );
   observed.current=null;
   closed.current=null;
  }else{
   await registration.submit(body);
  }
 };

 const run=async(check=false,confirmQuantity=false)=>{
  if(automatic&&!navigator.onLine){pauseConnection();return;}
  if(guard.current||disabled||connectionRef.current||(automatic&&pending))return;

  guard.current=true;
  setBusy(true);
  setError('');

  const raw=value.trim();
  const epoch=connectionEpoch.current;

  const requireConnection=()=>{
   if(!automatic)return;

   if(!mounted.current||suspended.current
    ||!navigator.onLine||connectionRef.current
    ||epoch!==connectionEpoch.current)
     throw new Error('Registration interrupted.');
  };

  try {
   requireConnection();
   if(check){const p=recovery.read();if(!p)throw new Error('No pending registration.');await recovery.check();if(mounted.current){if(p.version===2){setBin(p.body.problem_bin_location);setConfirmed(n=>n+(p.body.mode==='quantity'?p.body.quantity:1));resetItem();}}return;}
   const durable=recovery.read();

   if((durable&&!same(durable,closed.current))
      ||(!durable&&closed.current)
      ||!recovery.writesEnabled){
    throw new Error('Registration is unavailable or confirmation is pending.');
   }
   if(confirmQuantity){
    if(!quantityValid||!quantityProof||!identified)throw new Error(cohort?'Enter the required complete cohort quantity. Partial registration is not allowed.':'Enter a positive quantity within the verified source balance.');
    if(!latest.current.registration?.aggregate||!latest.current.writesEnabled)throw new Error('Aggregate registration unavailable.');
    const common={operation_id:crypto.randomUUID(),mode:'quantity' as const,variant_id:quantityProof.variant_id,product_scan:productScan,source_location:quantityProof.source_location,problem_bin_location:bin,quantity,custody_version:quantityProof.custody_version};
    await submitRegistration(quantityProof.representation==='whole_cohort'?{...common,representation:'whole_cohort',member_ids:[...quantityProof.member_ids],cohort_fingerprint:quantityProof.cohort_fingerprint}:{...common,representation:'aggregate_counted'},requireConnection);
    if(mounted.current){setConfirmed(n=>n+quantity);resetItem();}return;
   }
   if(quantityProof)return;
   const scan=value.trim();if(!scan)return;setValue('');
   if(!bin){
    const r=await onResolveBin(scan);
    requireConnection();
    if(mounted.current)setBin(r.location_code);
    return;
   }
   if(identified){
    const proof=await recovery.registration!.aggregate!.preview(productScan,scan,bin);
    requireConnection();
   if(!mounted.current||suspended.current)return;
    if(!latest.current.writesEnabled||proof.mode!=='quantity'||!['aggregate_counted','whole_cohort'].includes(proof.representation)||proof.variant_id!==identified.variant_id||proof.problem_bin_location!==bin||!proof.source_location||proof.source_location===bin||!proof.custody_version||!Number.isSafeInteger(proof.quantity_max)||proof.quantity_max<1)throw new Error('Source custody could not be verified.');
    if(proof.representation==='whole_cohort'&&!completeCohortPreview(proof))throw new Error('Complete cohort membership could not be verified. Rescan the product and source.');
    setQuantityProof(JSON.parse(JSON.stringify(proof)));setQuantity(0);return;
   }
   if(!/^LSU-[A-Za-z0-9-]{1,16}$/.test(scan)){
    if(!recovery.registration?.aggregate)throw new Error('Scan the exact unit label.');
    const product=await recovery.registration.aggregate.identify(scan);
    requireConnection();
   if(!mounted.current||suspended.current)return;
    if(!product.variant_id)throw new Error('Product identity could not be verified.');
    setProduct(null);setIdentified(product);setProductScan(scan);setQuantity(0);return;
   }
   setProduct(null);
   const proof=await recovery.registration!.preview(scan,bin);
   requireConnection();
   if(!mounted.current||suspended.current)return;
   if(proof.lasyncro_unit_id!==scan||!proof.custody_version)throw new Error('Unit custody could not be verified.');
   setProduct(proof);
   if(!latest.current.writesEnabled)throw new Error('Registration unavailable.');
   await submitRegistration({operation_id:crypto.randomUUID(),mode:'exact',lasyncro_unit_id:scan,problem_bin_location:bin,custody_version:proof.custody_version},requireConnection);
   if(mounted.current)setConfirmed(n=>n+1);
  }catch(e:unknown){
   if(mounted.current&&automatic&&(
    connectionLost(e)||connectionRef.current||epoch!==connectionEpoch.current
   )){
    pauseConnection();

    try{
     const durable=latest.current.read();

     if(durable&&!same(durable,closed.current)){
      observed.current=durable;
      closed.current=null;
      setPending(true);
     }else if(!confirmQuantity){
      setValue(raw);
     }
    }catch{setPending(true);}

    return;
   }

   if(mounted.current){const server=(e as {response?:{data?:{error?:unknown}}})?.response?.data?.error;const code=(e as {response?:{data?:{code?:string}}})?.response?.data?.code;setError(cohort&&code&&/COHORT|SOURCE_CHANGED|BALANCE_STALE/.test(code)?'Cohort membership or custody changed. Do not repeat registration. Check its outcome; rescan the product and source only after confirmation.':(code ?? server ?? (e instanceof Error ? e.message : ''))==='FREE_STOW_ASSIGNED_STOW_REQUIRED'?'Use the assigned Stow task for this stock.':(code ?? server ?? (e instanceof Error ? e.message : ''))==='FREE_STOW_LOCATION_INELIGIBLE'?'Scan an active warehouse or pick-bin source location.':typeof server==='string'?server:e instanceof Error?e.message:'Registration could not be confirmed. Check its outcome.');}}
  finally{guard.current=false;if(mounted.current){setBusy(false);refresh();}}
 };
 return <ExecutionSessionShell workflowLabel="Register into Problem Bin" workflowAsHeading testId="problem-bin-registration-session" backAriaLabel="Exit registration" sourceLabel={bin?`Problem Bin: ${bin}`:'Scan Problem Bin first'} positionLabel={cohort?'Complete cohort':identified?'Counted stock':'Scan items'} progressLabel={`Registered: ${confirmed}`} bars={[]} onBack={onExit&&(()=>{if(!busy)setExitOpen(true);})} onExit={onExit&&(()=>{if(!busy)setExitOpen(true);})} exitDisabled={busy} desktopMapLayout={false} map={null}
  overlay={onExit&&<ReceiveExitSheet open={exitOpen} eyebrow="Leave Problem Bin"
   title={pending?'Confirmation is':identified||quantityProof?'This registration is':'Progress is'}
   accent={pending?'pending.':identified||quantityProof?'not finished.':'saved.'}
   body={pending
    ?'This registration is still being confirmed. Its record stays on this device: reopen Problem Bin to check the outcome before registering this stock again.'
    :identified||quantityProof
     ?'Registrations already confirmed stay recorded. The registration you started is not saved and will be discarded.'
     :'Registrations already confirmed stay recorded. Nothing else changes when you leave.'}
   onDismiss={()=>setExitOpen(false)}>
   <ReceiveCta onClick={()=>setExitOpen(false)}>Keep scanning</ReceiveCta>
   <ReceiveCta tier="secondary" disabled={busy} onClick={()=>{setExitOpen(false);onExit();}}>Leave Problem Bin</ReceiveCta>
  </ReceiveExitSheet>}>
  <Box aria-hidden={disabled||undefined} inert={disabled?true:undefined} sx={{display:'grid',gridTemplateColumns:{xs:'minmax(0,1fr)',md:placedFloor?'minmax(0,1fr) minmax(0,1fr)':'minmax(0,1fr)'},gap:2,minWidth:0,p:2}}>
   {placedFloor&&<Box aria-label="Warehouse map" sx={{height:{xs:220,md:480},minWidth:0,overflow:'hidden'}}><IsometricCanvas zones={floorZones} selectedLocationCode={bin||null} showLegend={false} showControls={false} disablePan autoFit /></Box>}
   <Box sx={{display:'grid',gap:2,minWidth:0,alignContent:'start',alignItems:'start'}}>
    <Typography>{connectionPaused
     ?(!navigator.onLine?'Waiting for connection':'Verifying connection')
     :quantityProof?`${cohort?'Confirm complete cohort':'Confirm counted quantity'} from ${quantityProof.source_location}`:scanLabel}</Typography>
    <TextField inputRef={input} value={value} disabled={disabled||busy||connectionPaused||pending||!!quantityProof||!recovery.writesEnabled} inputProps={{'aria-label':scanLabel,autoCapitalize:'off',spellCheck:false}} onChange={e=>setValue(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void run();}} autoComplete="off"/>
    {product&&<ScanProductCard stage="units" productTitle={product.product_title??'Registered unit'} variantTitle={product.variant_title} imageUrl={product.image_url} sku={product.sku} scanUnitId={product.lasyncro_unit_id} quantity={1}/>}
    {identified&&<ScanProductCard stage="product" productTitle={identified.product_title??'Product'} variantTitle={identified.variant_title} imageUrl={identified.image_url} sku={identified.sku} quantity={quantity} stageLabel={cohort?'Verify complete cohort':'Verify counted stock'}/>}
    {quantityProof&&<>{cohort&&<Alert severity="info">Complete cohort required: {quantityProof.quantity_required}. Partial registration is not allowed.</Alert>}<TextField inputRef={quantityInput} label="Registration quantity" type="number" value={quantity} inputProps={{min:0,max:quantityProof.quantity_max,step:1}} disabled={disabled||busy||connectionPaused||pending||!recovery.writesEnabled} onChange={e=>setQuantity(Number(e.target.value))}/><ReceiveCta sx={registrationActionSx} disabled={disabled||busy||connectionPaused||pending||!quantityValid||!recovery.writesEnabled} onClick={()=>void run(false,true)}>{cohort?'Confirm complete cohort registration':'Confirm registration'}</ReceiveCta></>}
    {identified&&!pending&&<ReceiveFooterButton sx={registrationActionSx} disabled={disabled||busy||connectionPaused} onClick={resetItem}>Scan a different product</ReceiveFooterButton>}
    {connectionPaused&&<Alert severity="warning">Connection interrupted. Your registration is preserved.</Alert>}
    {pending&&!connectionPaused&&<Alert severity="warning">
     {automatic
      ? error||'Verifying registration. Scanning is paused.'
      : 'Confirmation pending. Do not repeat the registration.'}
     {!automatic&&<ReceiveFooterButton sx={{...registrationActionSx,display:'flex',mt:1}} disabled={disabled||busy||connectionPaused} onClick={()=>void run(true)}>Check again</ReceiveFooterButton>}
    </Alert>}
    {!recovery.writesEnabled&&!pending&&<Alert severity="info">New registrations are unavailable.</Alert>}
    {error&&!connectionPaused&&(!automatic||!pending)&&<Alert severity="error">{error}</Alert>}
    {confirmed>0&&<Typography role="status">Registered: {confirmed}</Typography>}
    {bin&&<ReceiveFooterButton sx={registrationActionSx} disabled={disabled||busy||connectionPaused||pending} onClick={()=>{setBin('');resetItem();}}>Change Problem Bin</ReceiveFooterButton>}
   </Box>
  </Box>
 </ExecutionSessionShell>;
}
