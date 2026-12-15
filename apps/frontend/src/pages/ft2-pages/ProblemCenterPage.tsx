import { resolveProblemBinSettlementOutcome } from '../wms/problemBinApi';
import useConfig from 'hooks/useConfig';
import { useMemo as useSettlementMemo, useRef } from 'react';
import { readSettlement, submitSettlement, recoverSettlement,
 resolvePendingSettlement, type PendingSettlement,
 type SettlementRecovery, type SettlementRequest, type ExpectedBalance } from '../../../../../modules/problem-center/src/ui/problemBinResolutionRecovery';
import { getSessionGeneration } from '../../utils/authStore';
import { useProblemCenterAccess, setProblemCenterAccess } from '../problem-center/useProblemCenterAccess';
import { useShippingProblems, useResolveShippingProblem } from '../problem-center/useShippingProblems';
import type { ShippingProblem } from '@lasyncro/problem-center';
import { useEffect, useState } from 'react';
import { Button, Alert, Checkbox, FormControlLabel, Typography } from '@mui/material';
import { EntityDetailModal } from '@lasyncro/shared/ui';
// apps/frontend/src/pages/ft2-pages/ProblemCenterPage.tsx
import { useCallback, useMemo } from 'react';
import { Box } from '@mui/material';
import { useFreeScanOriginReturn } from '../../runtime/freeScan/useFreeScanOriginReturn';
import { useFreeScanViewState } from '../../runtime/freeScan/useFreeScanViewState';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ProblemCenterModuleFT2, type PackCycle, type PackDecisionCopy, type PackDecisionItem } from '@lasyncro/problem-center';
import { useProblemCenter } from '../problem-center/useProblemCenter';
import { usePackDecisions, useResolvePackDecision } from '../problem-center/usePackDecisions';
import { packCycleDetailParts, openReplacementFinder, type PackCycleContext } from '../problem-center/PackCycleDetail';
import { PackCycleStore, useStoreVersion } from '../problem-center/usePackCycleWorkspace';
import { axiosInstance } from 'api/axiosConfig';
import { CommercialGate } from '../../components/CommercialGate';
import { useAuth } from 'contexts/AuthContext';

/** Problem Center polls so floor progress (e.g. a confirmed recovery Stow) appears without reload. */
const PROBLEM_CENTER_POLL_MS = 15_000;

// GH-1086: pack decision copy is a protected contract
// (tests/contract/pack-decision-hold-semantics-1086). A held order stays held
// and is never re-queued, so the owner is told exactly that.
const PACK_DECISION_COPY: PackDecisionCopy = {
  approveLabel: 'Ship partial',
  approveConfirm: (orderRef) => `Order ${orderRef} will ship without the missing item. The packer will be notified.`,
  holdLabel: 'Hold order',
  holdConfirm: (orderRef) => `Order ${orderRef} will remain on hold and will not move to packing. The packer will be notified.`,
};

export default function ProblemCenterPage() {
  type ProblemView = NonNullable<Parameters<typeof ProblemCenterModuleFT2>[0]['viewState']>;
  const [problemViewState, setProblemViewState] = useState<ProblemView | null>(null);
  const [restoredProblemView, setRestoredProblemView] = useState<ProblemView | null>(null);
  useFreeScanViewState('problem-center-view', problemViewState, value => { if (value) setRestoredProblemView(value); });
  const navigate = useNavigate();
  const {state:{isOpsConsoleOpen}}=useConfig();
  // GH-1222: pack approve/hold decisions (wms:batch:release) and problem
  // resolution (wms:problem:resolve) are owner/admin management. The pending
  // pack-decision query never runs for operators, and the module hides
  // decision controls. Advisory UI gate only — the backend stays authoritative.
  const { user } = useAuth();
  const canManage = user?.role === 'owner' || user?.role === 'admin';

  const pcAccess = useProblemCenterAccess();
  const settlementGeneration=getSessionGeneration();
  const settlementScope={shopId:Number(user?.shop_id),userId:Number(user?.id)};
  const settlementKey=`${settlementScope.shopId}:${settlementScope.userId}:${settlementGeneration}`;
  const settlementContext=useRef(settlementKey);
  settlementContext.current=settlementKey;

  const settlementIdentity=useRef({key:settlementKey,token:{}});
  if(settlementIdentity.current.key!==settlementKey)
   settlementIdentity.current={key:settlementKey,token:{}};
  const settlementMounted=useRef(true);useEffect(()=>{settlementMounted.current=true;return()=>{settlementMounted.current=false;};},[]);
  const settlementWriteAccess=useRef({resolve:pcAccess.canResolve,enabled:pcAccess.enabled});settlementWriteAccess.current={resolve:pcAccess.canResolve,enabled:pcAccess.enabled};
  const settlementRecovery=useSettlementMemo<SettlementRecovery>(()=>{
   const scope=settlementScope;
   const token=settlementIdentity.current.token;

   const current=()=>settlementMounted.current
    &&settlementIdentity.current.token===token
    &&getSessionGeneration()===settlementGeneration;
   const config={_retry:true,_sessionGeneration:settlementGeneration} as any;
   const get=async(p:any)=>{const kind=p.kind==='legacy'?'resolution-operations':'registration-resolutions';const {data}=await axiosInstance.get(`/api/v1/wms/problem-bin/${kind}/${p.request.operation_id}/outcome`,config);return data;};
   return {
    scopeKey:settlementKey,
    writesEnabled:pcAccess.enabled,

    read:()=>{
     if(!current())throw new Error('Account changed.');
     return readSettlement(scope);
    },

    check:()=>recoverSettlement(scope,get,current),

    resolve:options=>resolvePendingSettlement(
     scope,resolveProblemBinSettlementOutcome,current,
     {...options,retainNoncommitment:true}
    ),

    probeConnection:async()=>{
     if(!current()||!navigator.onLine)
      throw new Error('Connection unavailable.');

     const id=crypto.randomUUID();

     const {data}=await axiosInstance.get(
      `/api/v1/wms/problem-bin/registration-resolutions/${id}/outcome`,
      config
     );

     if(!current()||!navigator.onLine
      ||data?.status!=='unresolved'
      ||data.operation_identity!==id)
       throw new Error('Connection could not be verified.');
    },

    submit:async(
     kind:'legacy'|'registration',
     request:SettlementRequest,
     expectedBin:string,
     expectedBalance?:ExpectedBalance,
     replacement?:PendingSettlement,
     observe?:(pending:PendingSettlement)=>void
    )=>{
    const writable=()=>current()&&navigator.onLine
     &&settlementWriteAccess.current.resolve
     &&(request.mode!=='quantity'||settlementWriteAccess.current.enabled);

    if(!writable())throw new Error('Problem Center access unavailable.');

    const pending:PendingSettlement={
     version:1,...scope,kind,request,expectedBin,
     ...(request.mode==='quantity'?{expectedBalance}:{})
    };

    await submitSettlement(pending,async(p)=>{
     observe?.(JSON.parse(JSON.stringify(p)));

     if(!writable())
      throw new Error('Problem Center access unavailable.');

     const r=p.request;
     const path=p.kind==='legacy'
      ?`incidents/${r.problem_task_id}`
      :`registrations/${r.registration_id}`;
     const body=r.mode==='quantity'?Object.fromEntries(Object.entries(r).filter(([key])=>!['registration_id','action'].includes(key))):p.kind==='legacy'?{device_event_id:r.operation_id,problem_bin_scan:r.problem_bin_scan,lasyncro_unit_id:r.lasyncro_unit_id,...(r.action==='release'?{destination_scan:r.destination_scan}:{write_off_reason:r.write_off_reason})}:{operation_id:r.operation_id,problem_bin_scan:r.problem_bin_scan,lasyncro_unit_id:r.lasyncro_unit_id,...(r.action==='release'?{destination_scan:r.destination_scan}:{write_off_reason:r.write_off_reason})};
     return axiosInstance.post(`/api/v1/wms/problem-bin/${path}/${r.action==='release'?'release':'write-off'}`,body,config);
    },get,current,replacement?{
     pending:replacement,
     resolve:resolveProblemBinSettlementOutcome
    }:undefined);
   }};
  },[settlementKey,pcAccess.canResolve,pcAccess.enabled]);
  const [accessMembers,setAccessMembers] = useState<{key:string;members:Array<{user_id:number;grant_id:string|null;display_name?:string}>}>({key:'',members:[]});
  const [accessOpen,setAccessOpen] = useState(false);
  const [accessError,setAccessError] = useState('');
  const [accessSuccess,setAccessSuccess] = useState('');
  const [accessBusy,setAccessBusy] = useState(false);
  const [accessFresh,setAccessFresh] = useState(false);
  const accessGuard=useRef(false);
  const accessSequence=useRef(0);
  const accessAuthority=useRef(pcAccess.canManageAccess);accessAuthority.current=pcAccess.canManageAccess;
  const accessCurrent=()=>settlementMounted.current && settlementContext.current===settlementKey && getSessionGeneration()===settlementGeneration;
  const refreshMembers = async () => {
    const sequence=++accessSequence.current;
    setAccessFresh(false);
    try {
      const {data}=await axiosInstance.get('/api/v1/wms/problem-center/access/members',{_retry:true,_sessionGeneration:settlementGeneration} as any);
      if(accessCurrent() && sequence===accessSequence.current){setAccessMembers({key:settlementKey,members:data.members ?? []});setAccessFresh(true);setAccessError('');return true;}
    } catch {
      if(accessCurrent() && sequence===accessSequence.current)setAccessError('Unable to read Problem Center access. Refresh access before making changes.');
    }
  };
  useEffect(()=>{if(pcAccess.canManageAccess)void refreshMembers();else {accessSequence.current++;setAccessFresh(false);setAccessMembers({key:settlementKey,members:[]});}},[pcAccess.canManageAccess,settlementKey]);
  const changeAccess=async(userId:number,grant:boolean)=>{
    if(accessGuard.current || !accessFresh || !accessAuthority.current || !accessCurrent() || (grant&&!pcAccess.enabled))return;
    accessGuard.current=true;setAccessBusy(true);setAccessSuccess('');setAccessError('');setAccessFresh(false);
    try {
      await setProblemCenterAccess(userId,grant);
      if(!accessCurrent())return;
      const refreshed=await refreshMembers();
      if(accessCurrent()&&refreshed)setAccessSuccess('Problem Center access updated.');
    } catch {
      if(accessCurrent())setAccessError('Unable to change Problem Center access. Refresh access before trying again.');
    } finally {
      accessGuard.current=false;if(accessCurrent())setAccessBusy(false);
    }
  };
  const problems = useProblemCenter(pcAccess.canAccess, PROBLEM_CENTER_POLL_MS, { includeRecentResolved: true });
  const shipping = useShippingProblems(pcAccess.canAccess);
  const resolveShippingProblem = useResolveShippingProblem();
  const packDecisions = usePackDecisions('pending', canManage);
  const { mutateAsync: resolvePackDecision } = useResolvePackDecision();

  const decisions = useMemo<PackDecisionItem[]>(
    () => (canManage ? packDecisions.data?.requests ?? [] : []).map((req) => ({
      id: req.id,
      exception_type: req.exception_type,
      order_ref: req.external_order_id ? `#${req.external_order_id}` : req.lasyncro_order_id.slice(0, 8).toUpperCase(),
      item_label: req.variant_title ?? req.sku ?? req.lasyncro_line_item_id.slice(0, 8).toUpperCase(),
      sku: req.sku,
      batch_ref: req.pick_batch_id.slice(0, 8).toUpperCase(),
      raised_at: req.raised_at,
    })),
    [canManage, packDecisions.data],
  );

  const { refetch: refetchProblems } = problems;
  const { refetch: refetchDecisions } = packDecisions;

  const handleResolve = useCallback(async (taskId: string, action: string, note: string) => {
    const { data } = await axiosInstance.post(`/api/v1/wms/problem-center/${taskId}/resolve`, {
      resolution_action: action,
      resolution_notes: note || undefined,
    });
    return data;
  }, []);
  const handleResolveShipping = useCallback(
    (problem: ShippingProblem, action: 'reconcile' | 'acknowledge', note: string) =>
      resolveShippingProblem(problem, action, note),
    [resolveShippingProblem],
  );
  const handleOpenShipping = useCallback(
    (target: 'handover' | 'outbound', problem: ShippingProblem) => {
      if (target === 'handover') {
        const params = new URLSearchParams({ handoverOrderId: problem.lasyncro_order_id });
        if (problem.parcel_ids?.length === 1) params.set('handoverParcelId', problem.parcel_ids[0]);
        if (problem.exception_keys?.length === 1) params.set('exceptionKey', problem.exception_keys[0]);
        navigate(`/warehouse/operations?${params}`);
        return;
      }
      const params = new URLSearchParams({ orderId: problem.lasyncro_order_id, shippingKind: problem.kind });
      if (problem.parcel_ids?.length === 1) params.set('parcelId', problem.parcel_ids[0]);
      if (problem.exception_keys?.length === 1) params.set('exceptionKey', problem.exception_keys[0]);
      navigate(`/orders/outbound?${params}`);
    },
    [navigate],
  );

  const handlePackDecision = useCallback(
    (requestId: string, status: 'approved' | 'rejected', note: string) =>
      resolvePackDecision({
        requestId,
        status,
        partialShipment: status === 'approved' ? true : undefined,
        note: note || undefined,
      }),
    [resolvePackDecision],
  );

  const settlementCustodyRecovery=useMemo<SettlementRecovery>(()=>({
    ...settlementRecovery,
    refreshCustody:async()=>{
     settlementRecovery.read();

     if(!settlementWriteAccess.current.resolve)
      throw new Error('Problem Center access unavailable.');

     const result=await refetchProblems({throwOnError:true});

     settlementRecovery.read();

     if(!settlementWriteAccess.current.resolve
      ||!result.isSuccess||!Array.isArray(result.data?.custody))
       throw new Error('Current custody could not be verified.');

     return result.data.custody;
    }
  }),[settlementRecovery,refetchProblems]);

  const handleRefresh = useCallback(
    () => Promise.all([refetchProblems(), canManage ? refetchDecisions() : Promise.resolve()]),
    [canManage, refetchDecisions, refetchProblems],
  );

  // S4-5 I5: the recovery is completed only by the actual Stow task — open it.
  const openStowTask = useCallback(
    (stowTaskId: string) => navigate(`/warehouse/operations?stowTaskId=${encodeURIComponent(stowTaskId)}`),
    [navigate],
  );

  // SF-PACK-PROBLEM-CENTER-UNIFICATION-001 — Pack cycles live in the unified queue.
  // The workspace store is scoped to this tenant + actor and outlives selection
  // and polling; a new identity gets a new store (no cross-account drafts).
  const store = useMemo(() => new PackCycleStore({ shopId: user?.shop_id, userId: user?.id }), [user?.shop_id, user?.id]);
  useStoreVersion(store);
  const projected = problems.data?.pack_cycles;
  const packCycles = useMemo<PackCycle[]>(() => {
    // A confirmed cycle leaves the projection; its receipt (same key) marks the
    // transition so the module can announce it and move to the next exception.
    const receipts = store.receipts();
    const done = new Set(receipts.map((r) => r.exception_cycle_id));
    return [...(projected ?? []).filter((c) => !done.has(c.exception_cycle_id)), ...receipts];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projected, store, store.receipts().length]);
  // Return to Pack: the existing batch-level entry (GETs only). Never packOrderId,
  // which would open (claim) a Pack session on arrival.
  const returnToPack = useCallback(
    (batchId: string) => navigate(`/warehouse/operations?packBatchId=${encodeURIComponent(batchId)}`),
    [navigate],
  );
  const packCtx = useMemo<PackCycleContext>(
    () => ({ store, canManage, onChanged: () => void handleRefresh(), onReturnToPack: returnToPack }),
    [store, canManage, handleRefresh, returnToPack],
  );
  // SF-S8-FIND-REPLACEMENT-001 — the global Free Scan entry deep-links here
  // with the exception cycle it resolved the scan to. We select that queue
  // entry and open the SAME canonical Finder, then drop the parameter so a
  // reload or a Back never re-opens it.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedCycleId = searchParams.get('findReplacement');
  const requestedShippingOrder = searchParams.get('orderId');
  const requestedShippingKind = searchParams.get('shippingKind');
  const requestedKey = requestedCycleId ? `pack-cycle:${requestedCycleId}`
    : requestedShippingOrder && requestedShippingKind
      ? `shipping:${requestedShippingKind}:${requestedShippingOrder}` : null;
  const openedFinderFor = useRef<string | null>(null);
  // L1.3 FS-D48: remember the Free Scan handoff target after the parameter
  // is consumed, so the explicit Back can restore the originating screen.
  const [handoffCycleId, setHandoffCycleId] = useState<string | null>(requestedCycleId);
  useEffect(() => { if (requestedCycleId) setHandoffCycleId(requestedCycleId); }, [requestedCycleId]);
  const originReturn = useFreeScanOriginReturn(handoffCycleId ? `replacement:${handoffCycleId}` : null);
  useEffect(() => {
    if (!requestedCycleId || openedFinderFor.current === requestedCycleId) return;
    const cycle = packCycles.find((c) => c.exception_cycle_id === requestedCycleId);
    if (!cycle) return;
    openedFinderFor.current = requestedCycleId;
    openReplacementFinder(store, cycle);
  }, [requestedCycleId, packCycles, store]);
  const clearRequestedKey = useCallback(() => {
    if (!requestedCycleId) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('findReplacement');
      return next;
    }, { replace: true });
  }, [requestedCycleId, setSearchParams]);

  const shortageEvents = useMemo(() => new Map<string, string>(), [store]);

  const startShortageRecovery = useCallback(async (taskId: string) => {
    let eventId = shortageEvents.get(taskId);
    if (!eventId) {
      eventId = crypto.randomUUID();
      shortageEvents.set(taskId, eventId);
    }

    const { data } = await axiosInstance.post(
      `/api/v1/wms/problem-center/${taskId}/start-shortage-recovery`,
      { device_event_id: eventId }
    );

    const fresh = await refetchProblems();
    const cycle = fresh.data?.pack_cycles?.find(
      c => c.exception_cycle_id === data.exception_cycle_id &&
        c.claimed_problem_task_ids?.includes(taskId)
    );

    if (fresh.isError || !cycle) {
      throw new Error('Recovery opened but could not be refreshed. Refresh Problem Center.');
    }

    const line = cycle.lines.find(
      l => l.lasyncro_line_item_id === data.line_id
    );

    const workspace = store.get(cycle);

    if (line &&
        !cycle.cancelled &&
        !workspace.busy &&
        !workspace.finder &&
        !workspace.preview &&
        !workspace.pendingConfirm &&
        (line.replacement_required ?? 0) > (line.replacement_acquired ?? 0)) {
      store.update(cycle, {
        acquireError: null,
        acquireNotice: null,
        finder: {
          lineId: line.lasyncro_line_item_id,
          choice: null,
          operationId: crypto.randomUUID(),
          locationScan: '',
          scanValue: '',
          scans: [],
          quantity: 1,
          pending: null
        }
      });
    }

    shortageEvents.delete(taskId);
    return cycle.exception_cycle_id;
  }, [shortageEvents, refetchProblems, store]);

  const renderPackCycleDetail = useCallback((cycle: PackCycle) => packCycleDetailParts(packCtx, cycle), [packCtx]);


  if (!pcAccess.resolved) return <Box role="status">Checking Problem Center access…</Box>;
  if (!pcAccess.canAccess) return <Alert severity="info">Problem Center access is unavailable.</Alert>;
  return (
    // GH-1222: the BASE page is the operational exception queue and follows
    // warehouse.operations (its list/resolve APIs are warehouse.operations).
    // warehouse.problem_center still gates Growth-only functions inside the
    // surface, never entry to it. A direct URL into /problem-center/* must not
    // bypass this gate.
    <CommercialGate capabilityId="warehouse.operations">
      {/* At desktop widths the page fills the AppLayout content area so only
          the queue and detail panels scroll — never the document. */}
      <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100%', '@media (min-width:900px)': { height: '100%' } }}>
        {/* Warehouse-level tab bar — shared definition, see warehouseModuleTabs.ts. */}
        <Box sx={{ flex: 'none' }}>
          {originReturn.available && <Box sx={{ display: 'flex', px: 2, pt: 1 }}>
            <Button onClick={() => { originReturn.back(); }} sx={{ minHeight: 44, color: 'var(--accent-text)' }}>
              ← Back to where you were
            </Button>
          </Box>}
          {pcAccess.canManageAccess && <Box sx={{display:'flex',justifyContent:'flex-end',px:2,py:1}}>
            <Button variant="outlined" sx={{minHeight:44,borderRadius:'6px',color:'var(--accent-text)',borderColor:'var(--accent)'}} onClick={()=>{setAccessOpen(true);setAccessSuccess('');void refreshMembers();}}>Manage Access</Button>
            <EntityDetailModal entityId={accessOpen&&!isOpsConsoleOpen?'problem-center-access':null} title="Manage Problem Center Access" subtitle="Allow or remove access for each operator" maxWidth="md" onClose={()=>setAccessOpen(false)}
              footerActions={<Button variant="outlined" disabled={accessBusy} sx={{minHeight:44,color:'var(--accent-text)',borderColor:'var(--accent)',borderRadius:'6px'}} onClick={()=>void refreshMembers()}>Refresh access</Button>}>
              <Box sx={{display:'grid',gap:2}}>
                {accessBusy&&<Typography role="status">Updating access…</Typography>}
                {!accessFresh&&!accessBusy&&!accessError&&<Typography role="status">Checking current access…</Typography>}
                {accessError&&<Alert severity="error">{accessError}</Alert>}
                {accessSuccess&&<Alert severity="success">{accessSuccess}</Alert>}
                {(accessMembers.key===settlementKey?accessMembers.members:[]).map(member=><FormControlLabel key={member.user_id} label={member.display_name??'Operator'} control={<Checkbox checked={Boolean(member.grant_id)} disabled={accessBusy||!accessFresh||(!member.grant_id&&!pcAccess.enabled)} inputProps={{'aria-label':`Problem Center access for ${member.display_name??'Operator'}`}} onChange={()=>void changeAccess(member.user_id,!member.grant_id)}/>}/>)}
                {accessFresh&&accessMembers.members.length===0&&<Typography>No operators available.</Typography>}
              </Box>
            </EntityDetailModal>
          </Box>}
        </Box>
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <ProblemCenterModuleFT2
            viewState={restoredProblemView ?? undefined}
            onViewStateChange={setProblemViewState}
            key={`${user?.shop_id}:${user?.id}`}
            onStartShortageRecovery={startShortageRecovery}
            settlementRecovery={settlementCustodyRecovery}
            settlementSuspended={isOpsConsoleOpen}
            data={pcAccess.canAccess ? problems.data ?? null : null}
            isLoading={problems.isLoading}
            isError={problems.isError}
            isRefreshing={problems.isFetching && !problems.isLoading}
            updatedAt={problems.dataUpdatedAt || undefined}
            onResolve={handleResolve}
            onRefresh={handleRefresh}
            canResolve={pcAccess.canResolve}
            // can_manage_access is the server's management authority (owner/admin), the
            // same predicate that authorizes discard / write-off.
            canDecideLoss={pcAccess.canManageAccess}
            currentUserId={user?.id ?? null}
            packDecisions={decisions}
            onPackDecision={handlePackDecision}
            packDecisionCopy={PACK_DECISION_COPY}
            onOpenStowTask={openStowTask}
            packCycles={packCycles}
            renderPackCycleDetail={renderPackCycleDetail}
            selectionLocked={store.busy()}
            requestedKey={requestedKey}
            onRequestedKeyConsumed={clearRequestedKey}
            // SF-PACK-UX-1337 (C): optional shortcut only — after Confirm the module selects the next exception.
            onReturnToPack={returnToPack}
            shippingProblems={shipping.problems}
            canResolveShipping={shipping.canResolve}
            shippingIsError={shipping.isError}
            shippingIsFetching={shipping.isFetching}
            onRetryShipping={() => void shipping.refetch()}
            onResolveShipping={handleResolveShipping}
            onOpenShipping={handleOpenShipping}
          />
        </Box>
      </Box>
    </CommercialGate>
  );
}
