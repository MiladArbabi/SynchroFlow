// L1.3 FS-D28/D35–D49 — persistent Free Scan owner.
//
// Mounted by AppLayout outside the TopNav visibility conditional and inside
// the per-shop QueryClientProvider, so it survives TopNav, Ops Console and
// route changes but is destroyed by logout and tenant switch. It owns the
// launcher, every entry modal, the single execution instance (Free Stow,
// Problem Bin, Return intake), the global Count setup, scanner arbitration,
// explicit-handoff origins and operation-specific refresh. The originating
// screen is never unmounted: every surface is a modal above it.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { Box, Button, Typography } from '@mui/material';
import { useLocation, useNavigate } from 'react-router-dom';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { useAuth } from 'contexts/AuthContext';
import useConfig from 'hooks/useConfig';
import { usePlanEntitlement } from 'hooks/usePlanEntitlement';
import { useCommercialAccess } from 'runtime/commercialContext';
import { axiosInstance } from 'api/axiosConfig';
import { getSessionGeneration } from 'utils/authStore';
import { useWarehouseScannerBusy } from 'utils/warehouseScannerOwnership';
import { UpgradePrompt } from 'components/UpgradePrompt';
import { renderCanonicalScanEntity } from '../../pages/ft2-pages/VariantDetailModalHost';
import UnitLabelingWorkflow from '../../pages/ft2-pages/UnitLabelingWorkflow';
import { useProblemCenterAccess } from '../../pages/problem-center/useProblemCenterAccess';
import GlobalReplacementFinderDialog from '../../pages/problem-center/GlobalReplacementFinderDialog';
import ReturnScanDialog from '../../pages/returns/ReturnScanDialog';
import type { ReturnScanResult } from '../../pages/returns/useReturnScan';
import { useWarehouseGrid } from '../../pages/floor-planning/useWarehouseGrid';
import { resolveProblemBin } from '../../pages/wms/problemBinApi';
import { createRecountTask, fetchRecountAssignees, fetchRecountPreview, type CreateRecountTaskInput } from '../../pages/wms/recountSetupApi';
import { addReturnLine, completeReturnJob, fetchReturnJob, processReturnLine } from '../../pages/returns/returnIntakeApi';
import FreeScanModeDialog, { type FreeScanMode } from '../../../../../modules/wms/src/ui/components/FreeScanModeDialog';
import ScanInfoDialog, { type ScanInfoResponse } from '../../../../../modules/wms/src/ui/components/ScanInfoDialog';
import FreeScanExecutionView, { type FreeScanExecution } from '../../../../../modules/wms/src/ui/components/FreeScanExecutionView';
import CountSetupWithContext from '../../pages/wms/CountSetupWithContext';
import { warehouseLocationToZone } from '../../../../../modules/wms/src/ui/pages/recountSelection';
import { useFreeScanOperationalAuthorities, type FreeScanOperationalAuthorities } from './useFreeScanOperationalAuthorities';
import { captureFreeScanOrigin, originOwner, stashFreeScanOrigin } from './freeScanOrigin';

import { FreeScanExecutionContext, type FreeScanExecutionContextValue, type FreeScanExecutionKind } from './freeScanExecutionContext';
export { useFreeScanExecution, type FreeScanExecutionContextValue } from './freeScanExecutionContext';

type Surface = 'launcher' | 'replacement' | 'return' | 'unit-labels' | 'info' | 'reconcile';
type ExecutionKind = FreeScanExecutionKind;

export { freeScanAffectedKeys, type FreeScanConfirmedOperation } from './operationRefreshKeys';
import { freeScanAffectedKeys } from './operationRefreshKeys';

function useFloorZones() {
  const { data } = useWarehouseGrid();
  return useMemo(() => data?.locations?.map(warehouseLocationToZone), [data?.locations]);
}

// Operational geometry is acquired (warehouse.operations / wms:read) only for
// executions that draw a floor; Return intake never reads it.
function GeometrySurface(props: Omit<ComponentProps<typeof FreeScanExecutionView>, 'floorZones'>) {
  const floorZones = useFloorZones();
  return <FreeScanExecutionView {...props} floorZones={floorZones} />;
}
function ExecutionSurface(props: Omit<ComponentProps<typeof FreeScanExecutionView>, 'floorZones'>) {
  return props.execution.kind === 'return'
    ? <FreeScanExecutionView {...props} />
    : <GeometrySurface {...props} />;
}

function CountSetupSurface({ onClose, onBack, onCreate, onSetupBins }: {
  onClose: () => void; onBack?: () => void; onCreate: (input: CreateRecountTaskInput) => Promise<void>; onSetupBins: () => void;
}) {
  const { data } = useWarehouseGrid();
  return <CountSetupWithContext gridLocations={data?.locations} onFetchPreview={fetchRecountPreview}
    onFetchAssignees={fetchRecountAssignees} onCreate={onCreate} onSetupBinsClick={onSetupBins} onClose={onClose} onBack={onBack} />;
}

export function FreeScanExecutionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const queryClient = useContext(QueryClientContext);
  const { state: { isOpsConsoleOpen }, dispatch } = useConfig();
  const { decide, isResolved } = useCommercialAccess();
  const { can } = usePlanEntitlement();
  const operations = isResolved && decide('warehouse.operations').allowed;
  const management = user?.role === 'owner' || user?.role === 'admin';
  const warehouseScannerBusy = useWarehouseScannerBusy();

  const [surface, setSurface] = useState<Surface | null>(null);
  // FS-D31: an identified return waits for an explicit handoff.
  const [identified, setIdentified] = useState<ReturnScanResult | null>(null);
  const [execution, setExecution] = useState<FreeScanExecution | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const focusOrigin = useRef<HTMLElement | null>(null);

  const refresh = useCallback((keys: readonly (readonly unknown[])[]) => {
    keys.forEach(queryKey => { void queryClient?.invalidateQueries({ queryKey: [...queryKey] }); });
  }, [queryClient]);

  const authorities = useFreeScanOperationalAuthorities({
    operationsAllowed: operations,
    onFreeStowCommitted: () => refresh(freeScanAffectedKeys({ kind: 'free_stow' })),
  });

  const restoreFocus = useCallback(() => {
    const target = focusOrigin.current;
    focusOrigin.current = null;
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
      else document.getElementById('global-free-scan-trigger')?.focus();
    });
  }, []);

  const closeAll = useCallback(() => {
    setSurface(null);
    setIdentified(null);
    restoreFocus();
  }, [restoreFocus]);

  const executionRef = useRef(execution);
  executionRef.current = execution;

  const begin = useCallback((next: FreeScanExecution) => {
    // FS-D37/D47: exactly one execution; a second request is refused.
    if (executionRef.current || !operations) return;
    if (!focusOrigin.current) focusOrigin.current = document.activeElement as HTMLElement | null;
    setSurface(null);
    setIdentified(null);
    executionRef.current = next; // FS-D45: the new instance is live at once
    setExecution(next);
  }, [operations]);

  const start = useCallback((kind: ExecutionKind) => {
    begin({ id: crypto.randomUUID(), kind });
  }, [begin]);

  const exit = useCallback((id: string) => {
    const current = executionRef.current;
    if (!current || current.id !== id) return; // superseded instance (FS-D37)
    // FS-D45: the instance stops being live before any late completion lands.
    // FS-D49: exit is not an operation, so it refreshes nothing.
    executionRef.current = null;
    setExecution(null);
    restoreFocus();
  }, [restoreFocus]);

  // FS-D38/D46/OD-3: revocation ends every surface and execution. Pending
  // records are untouched; the adapters are already fenced irreversibly.
  useEffect(() => {
    if (operations || isResolved === false) return;
    setExecution(null);
    setSurface(current => (current === 'launcher' || current === 'info' ? current : null));
    setIdentified(null);
  }, [operations, isResolved]);

  const openLauncher = useCallback(() => {
    if (executionRef.current || document.querySelector('[aria-modal="true"]')) return;
    dispatch({ type: 'SET_OPS_CONSOLE', payload: false });
    focusOrigin.current = document.activeElement as HTMLElement | null;
    setIdentified(null);
    setSurface('launcher');
  }, [dispatch]);

  const registerConsumer = useCallback(() => () => {}, []);

  const owner = originOwner(user?.shop_id, user?.id);
  const handoff = useCallback((target: string, route: string) => {
    stashFreeScanOrigin(target, captureFreeScanOrigin(location, owner));
    setSurface(null);
    setIdentified(null);
    focusOrigin.current = null;
    navigate(route);
  }, [navigate, owner, location]);

  // Scan Info request fence: same shop, user and auth session generation.
  const scanInfoGeneration = useRef(getSessionGeneration());
  const scanInfoKey = `${user?.shop_id}:${user?.id}:${scanInfoGeneration.current}`;
  const isScanInfoContextCurrent = useCallback(
    () => getSessionGeneration() === scanInfoGeneration.current, []);
  const scanInfoLookup = useCallback(async (scannedValue: string): Promise<ScanInfoResponse> => {
    const { data } = await axiosInstance.get('/api/v1/wms/scan-info', { params: { scan: scannedValue } });
    return data;
  }, []);
  const pc = useProblemCenterAccess(surface === 'launcher' && operations);

  // FS-D45: every adapter an execution receives is bound to its instance.
  // Reads are rejected before dispatch and on completion once the instance is
  // closed; writes are refused before dispatch, but a dispatched write is never
  // turned into a failure by closing (FS-D39) — its owner-level confirmation
  // and refresh still happen, and the closed instance's UI is unmounted.
  // FS-D49: refresh follows a confirmed operation, never an exit.
  const fence = authorities.fence;
  const executionId = execution?.id ?? null;
  const executionReturnJobId = execution?.kind === 'return' ? execution.returnJobId : null;
  const bound = useMemo(() => {
    if (!executionId) return null;
    const live = () => executionRef.current?.id === executionId;
    const closed = () => new Error('Workflow closed.');
    const guardSync = <R,>(run: () => R): R => { if (!live()) throw closed(); return run(); };
    const read = <A extends unknown[], R>(run: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      if (!live()) throw closed();
      const result = await run(...args);
      if (!live()) throw closed();
      return result;
    };
    const write = <A extends unknown[], R>(run: (...args: A) => Promise<R>, confirmed?: (result: R, ...args: A) => void) =>
      async (...args: A): Promise<R> => {
        if (!live()) throw closed();
        const result = await run(...args);
        confirmed?.(result, ...args);
        return result;
      };
    const problemConfirmed = () => refresh(freeScanAffectedKeys({ kind: 'problem_bin' }));
    const fs = authorities.freeStowRecovery;
    const pb = authorities.problemBinRecovery;
    const pp = authorities.physicalPresence;
    const fenced = fence();
    return {
      freeStowRecovery: {
        ...fs,
        read: () => guardSync(() => fs.read()),
        preview: read(fs.preview),
        probeConnection: read(fs.probeConnection),
        submit: write(fs.submit),
        check: write(fs.check),
        resolve: write(fs.resolve),
      } as typeof fs,
      problemBinRecovery: {
        ...pb,
        read: () => guardSync(() => pb.read()),
        probeConnection: read(pb.probeConnection),
        check: write(pb.check, problemConfirmed),
        resolve: write(pb.resolve, outcome => {
          if ((outcome as { status?: string } | null)?.status === 'recorded') problemConfirmed();
        }),
      } as typeof pb,
      physicalPresence: pp && {
        ...pp,
        verifyBin: read(pp.verifyBin.bind(pp)),
        inspectUnit: read(pp.inspectUnit.bind(pp)),
        submit: write(pp.submit.bind(pp), problemConfirmed),
      } as typeof pp,
      returnIntake: executionReturnJobId === null ? undefined : {
        onFetchReturnJob: read((id: string) => fenced(() => fetchReturnJob(id))),
        onAddReturnLine: write((id: string, input: Parameters<typeof addReturnLine>[1]) => fenced(() => addReturnLine(id, input)),
          (_r, id) => refresh(freeScanAffectedKeys({ kind: 'return_line', returnJobId: id }))),
        onProcessReturnLine: write((id: string, input: Parameters<typeof processReturnLine>[1]) => fenced(() => processReturnLine(id, input)),
          (_r, id) => refresh(freeScanAffectedKeys({ kind: 'return_line', returnJobId: id }))),
        onCompleteReturnJob: write((id: string, input: Parameters<typeof completeReturnJob>[1]) => fenced(() => completeReturnJob(id, input)),
          (_r, id) => refresh(freeScanAffectedKeys({ kind: 'return_complete', returnJobId: id }))),
      },
    };
  }, [executionId, executionReturnJobId, authorities.freeStowRecovery, authorities.problemBinRecovery, authorities.physicalPresence, fence, refresh]);

  // FS-D45: the Count setup surface is an instance too. A create that lands
  // after its setup was closed (or reopened) refreshes but never hands off.
  const surfaceEpoch = useRef(0);
  useEffect(() => { surfaceEpoch.current += 1; }, [surface]);
  const createCount = useCallback(async (input: CreateRecountTaskInput) => {
    const epoch = surfaceEpoch.current;
    const fenced = fence();
    const createdTaskId = await fenced(() => createRecountTask(input));
    refresh(freeScanAffectedKeys({ kind: 'count' }));
    if (surfaceEpoch.current !== epoch) return;
    // GH-1201 parity: only a creator who may count it enters the Brief.
    const assignedTo = input.assigned_to ?? null;
    const creatorOwnsEntry = assignedTo === null || assignedTo === (user?.id ?? null);
    if (creatorOwnsEntry && createdTaskId) {
      handoff(`count:${createdTaskId}`, `/warehouse/operations?countTaskId=${encodeURIComponent(createdTaskId)}`);
    } else {
      closeAll();
    }
  }, [fence, refresh, user?.id, handoff, closeAll]);

  const stowPending = (() => { try { return Boolean(authorities.freeStowRecovery.read()); } catch { return false; } })();
  const problemState = (() => {
    try { return authorities.problemBinRecovery.read() ? 'pending' as const : 'none' as const; }
    catch { return 'unavailable' as const; }
  })();

  const select = (mode: FreeScanMode) => {
    if (mode === 'unit-labels') { setSurface('unit-labels'); return; }
    if (mode === 'return') { setSurface('return'); return; }
    if (mode === 'info') {
      scanInfoGeneration.current = getSessionGeneration();
      setSurface('info');
      return;
    }
    // SF-S8-FIND-REPLACEMENT-001 — resolve the scan to a real exception first.
    if (mode === 'replacement') { setSurface('replacement'); return; }
    if (mode === 'reconcile') {
      if (!management) return;
      if (!operations || !can('wms.recount')) { setSurface(null); setUpgradeOpen(true); return; }
      setSurface('reconcile');
      return;
    }
    if (mode === 'stow') { start('free_stow'); return; }
    if (mode === 'problem') { start('problem_bin'); return; }
  };

  const executionActive = execution !== null;
  const active = executionActive || surface !== null || identified !== null;
  const shopId = user?.shop_id;
  const userId = user?.id;
  const value = useMemo<FreeScanExecutionContextValue>(() => ({
    authorities,
    identity: { shopId, userId },
    active,
    executionActive,
    triggerDisabled: executionActive || warehouseScannerBusy,
    scannerOwned: active,
    pathname: location.pathname,
    openLauncher,
    start,
    registerConsumer,
  }), [authorities, shopId, userId, active, executionActive, warehouseScannerBusy, location.pathname, openLauncher, start, registerConsumer]);

  const backToLauncher = () => setSurface('launcher');

  return <FreeScanExecutionContext.Provider value={value}>
    {children}
    {surface === 'launcher' && <FreeScanModeDialog extended suspended={isOpsConsoleOpen}
      labelingAvailable={operations} onClose={closeAll} onSelect={select}
      commerciallyLocked={!operations}
      stowAvailable={operations && (authorities.freeStowRecovery.writesEnabled || stowPending)}
      stowStatus={authorities.freeStowReadinessStatus}
      reportAvailable={operations && Boolean(authorities.physicalPresence)}
      recoveryState={problemState}
      canReconcile={management} recountLocked={!operations || !can('wms.recount')}
      replacementAvailable={operations && pc.canAccess && pc.canResolve}
      returnAvailable={operations && management && decide('returns.intake').allowed}
    />}
    {surface === 'info' && <ScanInfoDialog open contextKey={scanInfoKey}
      isContextCurrent={isScanInfoContextCurrent} lookup={scanInfoLookup}
      renderEntity={renderCanonicalScanEntity} suspended={isOpsConsoleOpen}
      onBack={backToLauncher} onClose={closeAll} />}
    {surface === 'replacement' && <GlobalReplacementFinderDialog
      onClose={closeAll} onBack={backToLauncher}
      onEnterContext={context => handoff(`replacement:${context.cycle_id}`,
        `/warehouse/problem-center?findReplacement=${encodeURIComponent(context.cycle_id)}`)}
    />}
    {surface === 'unit-labels' && <UnitLabelingWorkflow onClose={closeAll} onBack={backToLauncher} />}
    {surface === 'reconcile' && <CountSetupSurface onClose={closeAll} onBack={backToLauncher} onCreate={createCount}
      onSetupBins={() => { setSurface(null); focusOrigin.current = null; navigate('/warehouse/floor-planning?tab=setup&view=canvas'); }} />}
    {surface === 'return' && <ReturnScanDialog
      onClose={closeAll} onBack={backToLauncher}
      onResolved={result => {
        if (!result.returnJobId) return;
        setSurface(null);
        setIdentified(result);
      }} />}
    {identified?.returnJobId && <EntityDetailModal entityId="return-identified"
      title="Return identified"
      subtitle={identified.status === 'awaiting_decision'
        ? 'This return is waiting for a decision.' : 'This return is ready for intake.'}
      maxWidth="md" onClose={closeAll}
      footerActions={<Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
        <Button onClick={closeAll}>Close</Button>
        <Button variant="contained" onClick={() => {
          const jobId = identified.returnJobId!;
          if (identified.status === 'awaiting_decision') {
            handoff(`return-decision:${jobId}`, `/returns/items?returnJobId=${encodeURIComponent(jobId)}`);
            return;
          }
          // OD-2: intake runs in the execution overlay; nothing navigates.
          begin({ id: crypto.randomUUID(), kind: 'return', returnJobId: jobId });
        }}>{identified.status === 'awaiting_decision' ? 'Open return decision' : 'Continue to intake'}</Button>
      </Box>}>
      <Typography sx={{ fontSize: 14, color: 'var(--ink-2)' }}>
        {identified.status === 'awaiting_decision'
          ? 'Open the decision when you are ready. Nothing changes until you do.'
          : 'Continue to receive it here. Nothing changes until you do.'}
      </Typography>
    </EntityDetailModal>}
    {execution && bound && operations && <ExecutionSurface execution={execution} onExit={exit}
      suspended={isOpsConsoleOpen}
      freeStowRecovery={bound.freeStowRecovery}
      problemBinRecovery={bound.problemBinRecovery}
      physicalPresence={bound.physicalPresence}
      onResolveProblemBin={resolveProblemBin}
      returnIntake={bound.returnIntake} />}
    <UpgradePrompt requiredTier="core" mode="modal" featureName="Reconcile inventory"
      open={upgradeOpen} onClose={() => { setUpgradeOpen(false); restoreFocus(); }} />
  </FreeScanExecutionContext.Provider>;
}
