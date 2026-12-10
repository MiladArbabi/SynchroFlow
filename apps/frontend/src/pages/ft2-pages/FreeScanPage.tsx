import { useSearchParams } from 'react-router-dom';
import { readSettlement, resolvePendingSettlement } from '../../../../../modules/problem-center/src/ui/problemBinResolutionRecovery';
import { getProblemBinSettlementOutcome, resolveProblemBinSettlementOutcome } from '../wms/problemBinApi';
import { readPendingFreeStow, resolvePendingFreeStowOperation } from '../../../../../modules/wms/src/ui/freeStowPendingRecovery';
import { getFreeStowOutcome, resolveFreeStowOutcome } from '../wms/freeStowApi';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { useAuth } from '../../contexts/AuthContext';
import { axiosInstance } from '../../api/axiosConfig';
import { UpgradePrompt } from '../../components/UpgradePrompt';
import ScanInfoDialog, { type ScanInfoResponse } from '../../../../../modules/wms/src/ui/components/ScanInfoDialog';
import { renderCanonicalScanEntity } from './VariantDetailModalHost';
import FreeScanModeDialog from '../../../../../modules/wms/src/ui/components/FreeScanModeDialog';
import { readPendingProblemBin, resolvePendingProblemBinOperation } from '../../../../../modules/wms/src/ui/problemBinPendingRecovery';
import { getProblemBinRegistrationOutcome, getProblemBinOperationOutcome, recoverRecordedPhysicalPresence, resolveProblemBinOutcome } from '../wms/problemBinApi';
import { physicalPresenceStorageKey, readPendingPhysicalPresence } from '../../../../../modules/wms/src/ui/problemBinPresencePending';
import { getSessionGeneration } from '../../utils/authStore';
const Operations = lazy(() => import('./WmsOperationsPage'));
/** Only an allowed Core+ branch mounts Operations and its paid hooks. */
export default function FreeScanPage(){
 const {decide,isResolved}=useCommercialAccess();
 const {user}=useAuth();
 if(!isResolved) return null;
 const identity=`${user?.shop_id}:${user?.id}:${getSessionGeneration()}`;
 if(decide('warehouse.operations').allowed) return <><SettlementOutcomeRecovery key={identity}/><Suspense fallback={null}><Operations/></Suspense></>;
 return <><SettlementOutcomeRecovery key={identity}/><StarterScan key={identity}/></>;
}

type StarterRecoveryState = 'none'|'pending'|'unavailable';

function useStarterRecovery<P>(
 read:()=>P|null,
 recover:(current:()=>boolean)=>Promise<{
  status:'recorded'|'not_committed';
  pending:P;
 }>,
 subject:'movement'|'report'|'settlement'|'presence'
){
 const [state,setState]=useState<{
  status:StarterRecoveryState;message:string
 }>({status:'none',message:''});

 const latest=useRef({read,recover});
 latest.current={read,recover};

 useEffect(()=>{
  let active=true;
  let running=false;
  let attempted:string|null=null;
  let closed:string|null=null;
  let storageFailed=false;

  const generation=getSessionGeneration();
  const current=()=>active&&generation===getSessionGeneration();

  const publish=(status:StarterRecoveryState,message:string)=>{
   if(current())setState(previous=>
    previous.status===status&&previous.message===message
     ?previous:{status,message}
   );
  };

  const pendingMessage=subject==='movement'
   ?'Movement confirmation remains pending. Do not repeat it.'
   :subject==='settlement'
    ?'Settlement confirmation remains pending. Do not repeat it.'
    :'Confirmation remains pending. Do not repeat the operation.';

  const verify=async()=>{
   if(!current()||running)return;

   let pending:P|null;

   try{
    pending=latest.current.read();
   }catch{
    storageFailed=true;
    publish('unavailable','Browser recovery is unavailable.');
    return;
   }

   if(!pending){
    if(attempted!==null||storageFailed){
     attempted=null;
     closed=null;
     publish('none','');
    }

    storageFailed=false;
    return;
   }

   storageFailed=false;

   const identity=JSON.stringify(pending);

   if(identity===closed)return;

   if(identity!==attempted){
    attempted=identity;
    closed=null;
    publish('pending',`Verifying previous ${subject}.`);
   }

   if(!navigator.onLine){
    publish('pending','Waiting for connection.');
    return;
   }

   running=true;

   try{
    const result=await latest.current.recover(current);
    if(!current())return;

    const durable=latest.current.read();

    if(result.status==='recorded'){
     if(durable){
      closed=null;
      publish('pending',pendingMessage);
      return;
     }

     attempted=null;
     closed=null;

     publish('none',subject==='movement'
      ?'Previous movement confirmed.'
      :subject==='settlement'
      ?'Settlement confirmed.'
      :'Previous report confirmed.');

     return;
    }

    const exact=JSON.stringify(result.pending);

    if(!durable||JSON.stringify(durable)!==exact){
     closed=null;
     publish('pending',pendingMessage);
     return;
    }

    closed=exact;
    attempted=exact;

    publish('none',subject==='movement'
     ?'Previous movement was not recorded. Resume when warehouse access returns.'
     :subject==='settlement'
     ?'Previous settlement was not recorded. Resume when resolution access returns.'
     :'Previous report was not recorded. Resume when warehouse access returns.');
   }catch{
    publish('pending',pendingMessage);
   }finally{
    running=false;
   }
  };

  const probe=()=>{void verify();};

  probe();

  window.addEventListener('online',probe);
  window.addEventListener('storage',probe);
  window.addEventListener('focus',probe);

  const timer=window.setInterval(probe,5000);

  return()=>{
   active=false;
   window.clearInterval(timer);
   window.removeEventListener('online',probe);
   window.removeEventListener('storage',probe);
   window.removeEventListener('focus',probe);
  };
 },[subject]);

 return state;
}

function isUnresolvedStarterReceipt(
 value:unknown,id:string,scope:{shopId:number;userId:number}
):boolean{
 const r=value as Record<string,unknown>|null;

 return r?.status==='unresolved'
  &&r.operation_identity===id
  &&r.result===undefined
  &&r.request===undefined
  &&(r.shop_id===undefined||r.shop_id===scope.shopId)
  &&(r.operator_id===undefined||r.operator_id===scope.userId);
}

function StarterScan(){
 const [params, setParams] = useSearchParams();
 const requested = params.get('freeScanMode');
 const {user}=useAuth();const {decide}=useCommercialAccess();
 const [launcher,setLauncher]=useState(false);const [info,setInfo]=useState(false);
 const [locked,setLocked]=useState<string|null>(null);
 const mounted=useRef(true);
 const generation=getSessionGeneration();
 const trigger=useRef<HTMLButtonElement>(null);

 const current=()=>mounted.current
  &&generation===getSessionGeneration();

 const scope={
  shopId:Number(user?.shop_id),
  userId:Number(user?.id)
 };

 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);

  const presenceScope = `${scope.shopId}:${scope.userId}`;
 const presence = useStarterRecovery(
  () => readPendingPhysicalPresence(physicalPresenceStorageKey(presenceScope)),
  active => recoverRecordedPhysicalPresence(presenceScope, generation, () => active() && current()),
  'presence',
 );

 const report=useStarterRecovery(
  ()=>readPendingProblemBin(scope),
  active=>resolvePendingProblemBinOperation(
   scope,async pending=>{
    const id=pending.version===2
     ?pending.body.operation_id
     :pending.body.device_event_id;

    const receipt=await (
     pending.version===2
      ?getProblemBinRegistrationOutcome(id)
      :getProblemBinOperationOutcome(id)
    );

    if(!active())throw new Error('Session changed.');

    if(!isUnresolvedStarterReceipt(receipt,id,scope))
     return receipt;

    if(!navigator.onLine)
     throw new Error('Connection unavailable.');

    return resolveProblemBinOutcome(pending);
   },
   active,{retainNoncommitment:true}
  ),
  'report'
 );

 const movement=useStarterRecovery(
  ()=>readPendingFreeStow(scope),
  active=>resolvePendingFreeStowOperation(
   scope,async body=>{
    const receipt=await getFreeStowOutcome(body.operation_id);

    if(!active())throw new Error('Session changed.');

    if(!isUnresolvedStarterReceipt(
     receipt,body.operation_id,scope
    ))return receipt;

    if(!navigator.onLine)
     throw new Error('Connection unavailable.');

    return resolveFreeStowOutcome(body);
   },
   active,{retainNoncommitment:true}
  ),
  'movement'
 );

 const close=()=>{
  setLauncher(false);
  setInfo(false);
  setLocked(null);
  setTimeout(()=>trigger.current?.focus(),0);
 };

 useEffect(() => {
  if (!requested) return;
  setLauncher(false);
  if (requested === 'info') setInfo(true);
  else if (requested === 'problem') setLocked('Register into Problem Bin');
  else if (requested === 'reconcile' && (user?.role === 'owner' || user?.role === 'admin'))
    setLocked('Reconcile Inventory');
  setParams(previous => {
    const next = new URLSearchParams(previous);
    next.delete('freeScanMode');
    return next;
  }, { replace: true });
 }, [requested, setParams, user?.role]);

 const lookupInfo=async(scan:string):Promise<ScanInfoResponse>=>{
  const {data}=await axiosInstance.get('/api/v1/wms/scan-info',{params:{scan}});return data;
 };
 return <Box sx={{p:3}}>
  <Button ref={trigger} variant="contained"
   onClick={()=>setLauncher(true)}>Free Scan</Button>

  {presence.message && (
   <Alert severity={presence.status === 'none' ? 'success' : 'warning'} sx={{mt:2}}>
    {presence.status === 'none' ? 'Previous Problem Bin scan confirmed.' : 'Problem Bin scan pending confirmation.'}
   </Alert>
  )}
  {report.status!=='none'&&
   <Alert severity="warning" sx={{mt:2}}>
    {report.message}
   </Alert>}

  {movement.status!=='none'&&
   <Alert severity="warning" sx={{mt:2}}>
    {movement.message}
   </Alert>}

  {movement.status==='none'&&movement.message&&
   <Typography role="status">{movement.message}</Typography>}

  {report.status==='none'&&report.message&&
   <Typography role="status">{report.message}</Typography>}

  {launcher&&<FreeScanModeDialog onClose={close} onSelect={mode=>{setLauncher(false);if(mode==='info')setInfo(true);else setLocked(mode==='problem'?'Register into Problem Bin':'Reconcile Inventory');}}
   commerciallyLocked reportAvailable={false} recoveryState={report.status} canReconcile={user?.role==='owner'||user?.role==='admin'} recountLocked/>}
  {locked&&<UpgradePrompt decision={decide('warehouse.operations')} initiationPolicy="free-scan-pending-shopify" mode="modal" open featureName={locked} onClose={close}/>}
  {info&&<ScanInfoDialog open onClose={close} contextKey={`${user?.shop_id}:${user?.id}:${generation}`} isContextCurrent={current} lookup={lookupInfo} renderEntity={renderCanonicalScanEntity}/>}

 </Box>;
}

/** Minimal own-receipt recovery is available on Core and Starter without PC access. */
function SettlementOutcomeRecovery(){
 const {user}=useAuth();
 const scope={
  shopId:Number(user?.shop_id),
  userId:Number(user?.id)
 };

 const settlement=useStarterRecovery(
  ()=>readSettlement(scope),
  active=>resolvePendingSettlement(
   scope,async pending=>{
    const receipt=await getProblemBinSettlementOutcome(pending);

    if(!active())throw new Error('Session changed.');

    if(!isUnresolvedStarterReceipt(
     receipt,pending.request.operation_id,scope
    ))return receipt;

    if(!navigator.onLine)
     throw new Error('Connection unavailable.');

    return resolveProblemBinSettlementOutcome(pending);
   },
   active,{retainNoncommitment:true}
  ),
  'settlement'
 );

 if(settlement.status==='none'&&!settlement.message)return null;

 return <Box sx={{p:2}}>
  {settlement.status!=='none'
   ?<Alert severity="warning">{settlement.message}</Alert>
   :<Typography role="status">{settlement.message}</Typography>}
 </Box>;
}
