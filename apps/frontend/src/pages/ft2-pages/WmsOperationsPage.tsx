import { startOpeningCorrections, describeCorrectionFailures } from './startOpeningCorrections';
import { setWarehouseScannerBusy } from '../../utils/warehouseScannerOwnership';
import { useFreeScanExecution } from '../../runtime/freeScan/freeScanExecutionContext';
import CountSetupWithContext from '../wms/CountSetupWithContext';
import { PhoneTaskGate } from '../../components/UsePhone/PhoneTaskGate';
import { freeScanAffectedKeys } from '../../runtime/freeScan/operationRefreshKeys';
import { QueryClientContext } from '@tanstack/react-query';
import { originOwner, restoreFreeScanOrigin, takeFreeScanOrigin } from '../../runtime/freeScan/freeScanOrigin';
import { addReturnLine, completeReturnJob, fetchReturnJob, processReturnLine } from '../returns/returnIntakeApi';
import { createRecountTask, fetchRecountAssignees, fetchRecountPreview } from '../wms/recountSetupApi';
import { createRecountRecovery } from '../wms/recountRecoveryApi';
import type { RecountRecovery } from '../../../../../modules/wms/src/ui/recountPendingRecovery';
import { createStowQuantityRecovery } from '../../../../../modules/wms/src/ui/stowQuantityPendingRecovery';
import type { WmsStowConfirmResult } from '../../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import { getSessionGeneration } from 'utils/authStore';
import { readPendingPick, withPickPendingLock, savePendingPick, clearPendingPick, matchesPickReceipt, pickOutcomeSelector, isUncertainPickOutcome, type PickReceipt } from '@lasyncro/wms';
/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/pages/ft2-pages/WmsOperationsPage.tsx
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { 
  WmsModuleFT2, 
  useOfflineScanQueue, 
  WmsConnectionBadge,
  useWebPush,
} from '@lasyncro/wms';
import { useWms } from '../wms/useWms';
import { quarantineStowUnit, resolveProblemBin, getProblemBinOperationOutcome } from '../wms/problemBinApi';
import { useSpotlight } from '../../hooks/useSpotlight';
import useConfig from 'hooks/useConfig';
import { useReadyToPack } from '../wms/useReadyToPack';
import { createPackSessionApi, postWithAuthReplay, printPackInvoiceOnce } from '../wms/packSessionApi';
import type { PackInvoicePrintOutcome, PackOutboundRegistrationParams, PackOutboundRegistrationResult } from '../../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { ExternalLabelInput, HandoverItem, HandoverResult } from '../../../../../modules/wms/src/ui/components/PackedOrdersAccess';
import { axiosInstance } from 'api/axiosConfig';
import type {
  ConfirmScanParams,
  VerifyLocationParams,
  ReportExceptionParams,
  ReportPackExceptionParams,
  CreateProblemTaskParams,
  LineItem,
  PackOrder,
  CountingLine,
  CountingSkipReason,
  CountingFinding,
  CountingFindingType,
  PickClaimResult,
} from '@lasyncro/wms';
import { useAuth } from 'contexts/AuthContext';
import { useWarehouseGrid } from '../floor-planning/useWarehouseGrid';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Typography } from '@mui/material';
import { printViaQz } from 'utils/qzPrint';
import { QzTrayOnboardingPrompt } from '../../components/QzTrayOnboardingPrompt';
import { hasQzPromptBeenDismissed, dismissQzPrompt } from 'utils/qzPrompt';
import { UpgradePrompt } from '../../components/UpgradePrompt';
import { useAlerts } from '../alerts/useAlerts';
import { alertDeepLink } from '../alerts/alertDeepLink';
import { buildHistoryRows, buildNowRows } from '../../components/OpsConsole/opsConsoleModel';
import { useHistory } from '../operations/useHistory';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { renderCanonicalScanEntity } from './VariantDetailModalHost';

/** WMS-OPS-NEEDS-ATTENTION-01 — Operations shows a bounded slice of Ops Console NOW. */
const NEEDS_ATTENTION_VISIBLE_LIMIT = 3;

/** SF-PICK-ASSIGN-01 C003 — refusals meaning this tab's Pick ownership context is gone. */
/** C010 — a local refusal shaped like the server's, so callers handle one shape. */
function pickRecoveryRefusal(code: string, message: string): Error {
  return Object.assign(new Error(message), { response: { status: 409, data: { code, error: message } } });
}

const PICK_OWNERSHIP_LOST_CODES = new Set([
  'PICK_OWNERSHIP_REVOKED',
  'PICK_GENERATION_STALE',
  'PICK_GENERATION_REQUIRED',
  'PICK_BATCH_NOT_PICKING',
]);
/** WMS-OPS-MODAL-PARITY-01 — each repeated modal row is its own bounded raised surface. */
const MODAL_LIST_ITEM_SX = {
  minWidth: 0,
  bgcolor: 'var(--surface)',
  border: '1px solid var(--rule)',
  borderRadius: '10px',
  px: 1.5,
  py: 1.25,
} as const;

/**
 * WMS GATE PAGE
 * -------------
 * Thin wrapper — data fetching via useWms hook,
 * API callbacks wired here and injected into WmsModuleFT2.
 *
 * All HTTP calls live here — module stays decoupled.
 */

export default function WmsOperationsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // WMS-OPS-LIFECYCLE-IA-01 / WMS-OPS-NEEDS-ATTENTION-01 / PARITY-03 — app-shell
  // authority. The topnav is the sole alert polling owner and the persistent
  // Ops Console icon its only entry point; ConfigContext owns open state and
  // this page only reads it. Needs attention's trailing action is History.
  const { state: { isOpsConsoleOpen } } = useConfig();
  const [recountUpgradeOpen, setRecountUpgradeOpen] = useState(false);
  const {
    data, isLoading, isError, refetch, stowTasks,
    openReceiveJobs, recountTasks, recountLocked, recountTasksSettled,
    recountRecoveryReadable = !recountLocked,
    refreshRecountTasks,
    openingInventory = null, refetchOpeningInventory,
  } = useWms();
  const readyToPackQuery = useReadyToPack();
  const { data: gridData } = useWarehouseGrid();

  const { user } = useAuth();
  const userRole =
    (user as { role?: string } | null)?.role ?? 'operator';
  // #1164: AuthContext canonicalizes user.id to the access token's user_id.
  const currentUserId = user?.id ?? null;
  // Scope tokens invalidate late work even if the account switches away and back.
  const problemScopeKey = `${user?.shop_id}:${currentUserId}`;
  const problemScopeRef = useRef({ key: problemScopeKey, token: {} });
  if (problemScopeRef.current.key !== problemScopeKey) problemScopeRef.current = { key: problemScopeKey, token: {} };
  const problemHostMounted = useRef(true);
  useEffect(() => { problemHostMounted.current = true; return () => { problemHostMounted.current = false; }; }, []);
  const problemAuthGeneration = getSessionGeneration();

  const recountAdmission=useRef({
    allowed:false,
    readable:false,
    tasks:recountTasks,
    refresh:refreshRecountTasks
  });

  recountAdmission.current={
    allowed:Boolean(user)
      &&recountLocked===false
      &&['owner','admin','operator'].includes(userRole),
    readable:Boolean(user)
      &&recountRecoveryReadable===true
      &&['owner','admin','operator'].includes(userRole),
    tasks:recountTasks,
    refresh:refreshRecountTasks
  };

  const recountRecovery=useMemo<RecountRecovery>(()=>{
    const token=problemScopeRef.current.token;

    const current=()=>problemHostMounted.current
      &&problemScopeRef.current.token===token
      &&getSessionGeneration()===problemAuthGeneration;

    const adapter=createRecountRecovery(
      {shopId:Number(user?.shop_id),userId:Number(currentUserId)},
      problemAuthGeneration,current,
      ()=>recountAdmission.current.allowed
    );

    return {
      ...adapter,

      refreshTask:async taskId=>{
        if(!current()||!navigator.onLine
         ||!recountAdmission.current.readable)
          throw new Error('Count access unavailable.');

        const refresh=recountAdmission.current.refresh;

        if(!refresh)
          throw new Error('Current count could not be verified.');

        const rows:unknown[]=await refresh();

        if(!current()||!navigator.onLine
         ||!recountAdmission.current.readable
         ||!Array.isArray(rows))
          throw new Error('Current count could not be verified.');

        const matches=rows.filter(
         (row):row is Record<string,unknown>=>
          Boolean(row&&typeof row==='object'
           &&(row as Record<string,unknown>).recount_task_id===taskId)
        );

        if(matches.length===0)return null;
        if(matches.length!==1)
         throw new Error('Current count could not be verified.');

        const task=matches[0];

        const nullableUser=(value:unknown):value is number|null=>
         value===null
         ||(typeof value==='number'
          &&Number.isSafeInteger(value)&&value>0);

        const nullableGeneration=(value:unknown):value is string|null=>
         value===null
         ||(typeof value==='string'
          &&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));

        if(typeof task.status!=='string'
         ||!nullableGeneration(task.claim_generation)
         ||!nullableUser(task.claimed_by)
         ||!nullableUser(task.assigned_to))
          throw new Error('Current count could not be verified.');

        return {
         recount_task_id:taskId,
         status:task.status,
         claim_generation:task.claim_generation,
         claimed_by:task.claimed_by,
         assigned_to:task.assigned_to
        };
      },

      submit:async(...args)=>{
        const task=recountAdmission.current.tasks?.find(
          t=>t.recount_task_id===args[0]
        );

        if(!current()||!task||(task.purpose==='opening_inventory' && args[1]!=='count'))
          throw new Error('Count session unavailable.');

        return adapter.submit(...args);
      }
    };
  },[problemScopeKey,problemAuthGeneration,user?.shop_id,currentUserId]);
  // L1.3 FS-D35/D36 — Free Stow, Problem Bin and physical presence are the
  // persistent shell owner's authorities, shared with global Free Scan. This
  // page only consumes them and keeps readiness probing alive while mounted.
  const freeScan = useFreeScanExecution();
  const registerFreeScanConsumer = freeScan?.registerConsumer;
  useEffect(() => registerFreeScanConsumer?.(), [registerFreeScanConsumer]);
  const freeScanAuthorities = freeScan?.authorities;
  // L1.3 OD-1/FS-D48: a Count entered from Free Scan returns to the
  // originating screen once its explicit exit has cleared the count identity.
  // Owner-fenced; every other exit is unchanged.
  const countTaskIdParam = searchParams.get('countTaskId');
  const previousCountTaskId = useRef(countTaskIdParam);
  useEffect(() => {
    const previous = previousCountTaskId.current;
    previousCountTaskId.current = countTaskIdParam;
    if (!previous || countTaskIdParam) return;
    const origin = takeFreeScanOrigin(`count:${previous}`, originOwner(user?.shop_id, currentUserId));
    if (origin) restoreFreeScanOrigin(navigate, origin);
  }, [countTaskIdParam, navigate, user?.shop_id, currentUserId]);

  const canReleaseBatch = userRole === 'owner' || userRole === 'admin';
  // WMS-OPS-LIFECYCLE-IA-02 — AuthContext user.role is the only role input:
  // owner/admin get the pipeline overview, everyone else the operator shell.
  const operationsShell = canReleaseBatch ? 'management' : 'operator';

  // WMS-OPS-NEEDS-ATTENTION-01 — passive reader of the canonical inbox cache
  // entry (no poll: the topnav owns the cadence). Operators never query it.
  const alertsInbox = useAlerts({ status: 'inbox' }, { enabled: canReleaseBatch });
  const attentionNowRows = useMemo(
    () => (canReleaseBatch && alertsInbox.isSuccess && alertsInbox.data
      ? buildNowRows(alertsInbox.data.data ?? [], alertDeepLink)
      : []),
    [canReleaseBatch, alertsInbox.isSuccess, alertsInbox.data],
  );
  // Count is the full canonical NOW row count — never alerts meta.total.
  const needsAttention = useMemo(
    () => (attentionNowRows.length === 0 ? null : {
      total: attentionNowRows.length,
      rows: attentionNowRows.slice(0, NEEDS_ATTENTION_VISIBLE_LIMIT).map((row) => ({
        id: row.id,
        title: row.label,
        actionLabel: row.action?.label ?? '',
        tone: row.tone ?? 'warning',
        a11yLabel: row.a11yLabel,
      })),
      overflowCount: Math.max(0, attentionNowRows.length - NEEDS_ATTENTION_VISIBLE_LIMIT),
    }),
    [attentionNowRows],
  );
  // PARITY-05 — "{n} more" opens a page-owned, read-only list of ALL canonical
  // NOW rows: the same attentionNowRows (no second reader, no re-sort) and the
  // same row action handler. Never opens the Ops Console or History.
  const [attentionModalOpen, setAttentionModalOpen] = useState(false);
  const handleOpenAllAttention = useCallback(() => setAttentionModalOpen(true), []);
  // Row navigation is page-owned: no alert lifecycle write, no Console open.
  const handleNeedsAttentionAction = useCallback((rowId: string) => {
    const action = attentionNowRows.find((row) => row.id === rowId)?.action;
    if (action?.kind === 'navigate') navigate(action.route);
  }, [attentionNowRows, navigate]);
  // PARITY-03 — Needs attention "History": the canonical HISTORY V1 feed
  // (useHistory → GET /api/v1/operations/history), read-only, in a page-owned
  // dialog. Fetched only while the dialog is open (no polling); rows come from
  // the canonical buildHistoryRows mapping in backend order. Never opens or
  // touches the Ops Console.
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyQuery = useHistory({ enabled: historyOpen && canReleaseBatch });
  const historyRows = useMemo(
    () => buildHistoryRows(historyQuery.data?.items ?? []),
    [historyQuery.data],
  );
  const handleOpenHistory = useCallback(() => setHistoryOpen(true), []);
  // WMS-OPS-OWNER-1A-VISUAL-PARITY-02 — Ship's carrier-setup action; Settings
  // owns carrier configuration. Page-owned so the module stays router-free.
  const handleConnectCarrier = useCallback(() => {
    navigate('/settings/carriers');
  }, [navigate]);
  // GH-1109 residual: teaches an assigned operator that assignment reserves
  // Receive work but does not start it — claim/start is a distinct step.
  const receiveAssignedWorkSpotlight = useSpotlight('receive_assigned_work');
  // #1164: first-time Opening Inventory count coaching; shown only inside an
  // opening_inventory count session (CountingSessionPage decides).
  const openingInventorySpotlight = useSpotlight('opening_inventory_count');
  // RECOUNT-CLAIM-ABANDONED-131: advisory UI gate only — backend
  // requireAction('wms:recount:reassign') is the real authority.
  const canReassignRecount = userRole === 'owner' || userRole === 'admin';
  // GH-1222: advisory UI gate only — recount management entry ("Reconcile
  // inventory", "Set up bins"). Backend wms:recount:create/review/commit remain
  // the authority; operator claim/count execution is not gated by this.
  const canManageRecount = userRole === 'owner' || userRole === 'admin';
  // STOW-LIFECYCLE-02: advisory UI gate only — backend
  // requireAction('wms:stow:assign') is the real authority (see J).
  const canAssignStow = userRole === 'owner' || userRole === 'admin';
  // GH-1143 RECEIVE-REASSIGN-UI-01: advisory UI gate only, same pattern as
  // canAssignStow — the backend assignment PATCH remains authoritative.
  const canReassignReceive = userRole === 'owner' || userRole === 'admin';
  // 4b-2b GRILL-04: advisory UI gate only — requireAction('wms:recount:commit')
  // plus the cutover service's owner/admin membership check are the authority.
  const canApproveOpeningInventoryCutover = userRole === 'owner' || userRole === 'admin';

  const httpPost = useCallback(async (url: string, body: Record<string, unknown>) => {
    await axiosInstance.post(url, body);
  }, []);

  // SF-PICK-ASSIGN-01 — rejected-scan review fields are additive; default them
  // so hosts (and existing test doubles) without them render unchanged.
  const offlineScanQueue = useOfflineScanQueue({ httpPost });
  const { isOnline, queuedCount, submitScan } = offlineScanQueue;
  const rejectedScans = offlineScanQueue.rejectedScans ?? [];
  const dismissRejectedScan = offlineScanQueue.dismissRejectedScan ?? (async () => {});
  // C011 (NEW-1) — a fence-refused scan may already be recorded: dismissing it
  // records the audited review first. A failure keeps the scan and is shown.
  const [rejectedDismissError, setRejectedDismissError] = useState<string | null>(null);
  const handleDismissRejectedScan = useCallback(async (id: string) => {
    setRejectedDismissError(null);
    try {
      await dismissRejectedScan(id);
    } catch (err: unknown) {
      // C012: name the actual cause — only a lost connection waits for one.
      const response = (err as { response?: { status?: unknown } })?.response;
      const kept = 'The review could not be recorded, so the scan is kept on this device.';
      // C012 (LOW-2): this device's own storage failed (value of the hook's
      // SCAN_QUEUE_STORAGE_FAILED) — not the connection, and the review may or
      // may not have been recorded, so claim neither.
      const localStorageFailed = (err as { code?: unknown })?.code === 'SCAN_QUEUE_STORAGE_FAILED';
      setRejectedDismissError(
        localStorageFailed
          ? 'This device could not finish updating its saved scans, so the scan is kept on this device. Reload the page and try again; if it keeps failing, ask your supervisor to check the batch. Do not re-scan the item.'
          : !response
          ? `${kept} Try again when connected.`
          : response.status === 401
            ? `${kept} Sign in again, then dismiss it.`
            : `${kept} Try again in a moment; if it keeps failing, ask your supervisor to check the batch. Do not re-scan the item.`,
      );
    }
  }, [dismissRejectedScan]);
  // C010 (REVIEW-006 F2) — generation-less historical scans: outcome unknown.
  const unconfirmedScans = offlineScanQueue.unconfirmedScans ?? [];
  const reviewUnconfirmedScan = offlineScanQueue.reviewUnconfirmedScan;
  const [unconfirmedReviewError, setUnconfirmedReviewError] = useState<string | null>(null);
  const handleReviewUnconfirmedScan = useCallback(async (id: string) => {
    if (!reviewUnconfirmedScan) return;
    setUnconfirmedReviewError(null);
    try {
      await reviewUnconfirmedScan(id);
    } catch (err: unknown) {
      // C012 (UX-TRUTH-004, F-A): name the actual cause, as for dismissals.
      // A local storage failure may come after the review was recorded, so it
      // claims neither outcome of the review.
      const response = (err as { response?: { status?: unknown } })?.response;
      const kept = 'The review could not be recorded, so the scan is kept on this device.';
      // C012 (FINAL-UX-006): only a request that got no answer is a lost
      // connection. Any other local error (for example "not awaiting review")
      // claims neither outcome of the review.
      const networkFailure = !response && (err as { isAxiosError?: unknown })?.isAxiosError === true;
      setUnconfirmedReviewError(
        (err as { code?: unknown })?.code === 'SCAN_QUEUE_STORAGE_FAILED'
          ? 'This device could not finish updating its saved scans, so the scan is kept on this device. Reload the page and try again; if it keeps failing, ask your supervisor to check the batch. Do not re-scan the item.'
          : networkFailure
          ? `${kept} Try again when connected.`
          : !response
          ? 'This scan could not be removed. Reload the page to refresh the list; if it is still shown, ask your supervisor to check the batch. Do not re-scan the item.'
          : response.status === 401
            ? `${kept} Sign in again, then remove it.`
            : `${kept} Try again in a moment; if it keeps failing, ask your supervisor to check the batch. Do not re-scan the item.`,
      );
    }
  }, [reviewUnconfirmedScan]);

  const handleFetchReceiveJob = useCallback(async (jobId: string) => {
    const { data } = await axiosInstance.get(`/api/v1/suppliers/receive-jobs/${jobId}`);
    return data;
  }, []);

  // GH-1241 S3C-M1 — canonical grouped-reconciliation evidence for session mode routing.
  const handleFetchReceiveReconciliation = useCallback(async (jobId: string) => {
    const { data } = await axiosInstance.get(`/api/v1/suppliers/receive-jobs/${jobId}/reconciliation`);
    return data;
  }, []);

  /**
   * RECEIVE SESSION AUTO-ENTRY
   * --------------------------
   * When navigating from SuppliersPortal via "Receive via WMS",
   * the URL contains ?receiveJobId=xxx. We fetch the job and
   * enter the receive session automatically, then clean the param
   * so refreshing doesn't re-trigger the session.
   */
  const [pendingReceiveSession, setPendingReceiveSession] = useState<{
    receiveJobId: string;
    poId: string;
    poNumber?: number | null;
    supplierName: string;
    jobStatus?: string;
    assignedOperatorId?: number | null;
    closedAt?: string | null;
    actualDeliveryDate?: string | null;
    deliveryAccountingVersion?: number | null;
    lines: import('@lasyncro/wms').ReceiveJobLine[];
  } | null>(null);
  const [showQzPrompt, setShowQzPrompt] = useState(false);
  const [finishedCountLabel, setFinishedCountLabel] = useState<string | null>(null);

  // GH-1245 — a page that ARRIVES with ?receiveJobId (Suppliers Portal
  // handoff or refresh) holds WmsModuleFT2 until that exact job resolves, so
  // the ordinary Operations board never paints first. In-module entry (the
  // module is already mounted) never holds.
  const requestedReceiveJobId = searchParams.get('receiveJobId');
  const [awaitingReceiveHandoff, setAwaitingReceiveHandoff] = useState(
    () => requestedReceiveJobId != null
  );
  const [receiveHandoffFailedJobId, setReceiveHandoffFailedJobId] = useState<string | null>(null);
  const [receiveHandoffAttempt, setReceiveHandoffAttempt] = useState(0);

  useEffect(() => {
    const receiveJobId = searchParams.get('receiveJobId');
    if (!receiveJobId) {
      // GH-1245 — destination dropped; the hold must never re-arm later.
      setAwaitingReceiveHandoff(false);
      // GH-1241 S3C-E1 — nor may the last handoff outlive it: a stale
      // pendingReceiveSession would re-enter the exited Receive session.
      setPendingReceiveSession(null);
      return;
    }
    // GH-1245 — ignore responses for a job ID the URL no longer requests.
    let superseded = false;
    // Keep param in URL while session is active — enables refresh recovery
    // Param is cleaned only when session completes (exitSession below)
    handleFetchReceiveJob(receiveJobId)
      .then((result) => {
        if (superseded) return;
        setAwaitingReceiveHandoff(false);
        // Hand off pre-fetched job to WmsModuleFT2 — auto-enters receive session on mount
        setPendingReceiveSession({
          receiveJobId,
          poId: result.job.po_id,
          poNumber: result.job.po_number ?? null,
          supplierName: result.job.supplier_name,
          jobStatus: result.job.status,
          assignedOperatorId: result.job.assigned_operator_id ?? null,
          closedAt: result.job.closed_at ?? null,
          actualDeliveryDate: result.job.actual_delivery_date ?? null,
          deliveryAccountingVersion: result.job.delivery_accounting_version ?? null,
          lines: result.lines,
        });
      })
      .catch(() => {
        if (superseded) return;
        setReceiveHandoffFailedJobId(receiveJobId);
        console.error('[WmsOperationsPage] Failed to auto-enter receive session', { receiveJobId });
      });
    return () => {
      superseded = true;
    };
  }, [searchParams, setSearchParams, handleFetchReceiveJob, receiveHandoffAttempt]);

  // Register Web Push subscription on first WMS load (WM-22)
  useWebPush({ httpPost });

  // 4b-2b GRILL-04 — opening inventory cutover. The backend owns readiness,
  // acceptance, economics and idempotency; the page only reads the canonical
  // view and posts the merchant's explicit physical-truth acceptance.
  // #1164: the view comes from useWms's canonical progress query — the same
  // one the Ops Console re-reads after a start — never a page-local copy.
  const [openingCutoverSubmitting, setOpeningCutoverSubmitting] = useState(false);
  const [openingCutoverError, setOpeningCutoverError] = useState<string | null>(null);

  const fetchOpeningInventory = useCallback(async () => {
    await refetchOpeningInventory?.();
  }, [refetchOpeningInventory]);

  // MI-D07: confirmed inventory changes refresh every map's authorities.
  // Same tolerant read as the Free Scan host (FS-D49): no client, no refresh.
  const queryClient = useContext(QueryClientContext);
  const refreshCommittedInventory = useCallback((kind: 'count_commit' | 'opening_cutover') => {
    freeScanAffectedKeys({ kind }).forEach(queryKey => { void queryClient?.invalidateQueries({ queryKey: [...queryKey] }); });
  }, [queryClient]);

  const handleApproveOpeningInventoryCutover = useCallback(async (acceptPhysicalTruth: boolean, comparisonToken?: string) => {
    setOpeningCutoverSubmitting(true);
    setOpeningCutoverError(null);
    try {
      await axiosInstance.post('/api/v1/wms/opening-inventory/cutover', {
        accept_physical_truth: acceptPhysicalTruth,
        ...(comparisonToken ? { comparison_token: comparisonToken } : {}),
      });
      refreshCommittedInventory('opening_cutover');
      refetch();
    } catch (err) {
      const message = (err as { response?: { data?: { error?: unknown } } })
        ?.response?.data?.error;
      setOpeningCutoverError(
        typeof message === 'string' && message
          ? message
          : 'Opening inventory sync failed. Try again.'
      );
    } finally {
      setOpeningCutoverSubmitting(false);
      // Refresh after every attempt so a persisted failed/complete state shows.
      await fetchOpeningInventory();
    }
  }, [refetch, fetchOpeningInventory, refreshCommittedInventory]);

  /**
   * GH-1372 — start a pre-sync correction count for one opening bin.
   *
   * Owner-ratified 2026-12-17: the correction INHERITS the opening count's
   * assignee rather than asking again, so no second operator choice is imposed
   * on the merchant. The bin's own assignee is preferred so the person who
   * counted it recounts it; the cohort's assignee is the fallback for a bin
   * that never had a task (an uncounted location). Reassignment goes through
   * the existing recount reassignment path, not this entry.
   *
   * Authorization (owner/admin), the pre-sync boundary, the in-flight and
   * converged refusals, tenancy and replay all belong to the backend; this only
   * names the bin and surfaces the server's own refusal text.
   */
  const handleCorrectOpeningInventoryBin = useCallback(async (selection: string | string[]) => {
    const requested = Array.isArray(selection) ? selection : [selection];
    setOpeningCutoverSubmitting(true);
    setOpeningCutoverError(null);
    try {
      const outcome = await startOpeningCorrections({
        locationCodes: requested,
        currentUserId,
        create: async (locationCode, assignedTo) => (
          await axiosInstance.post('/api/v1/wms/opening-inventory/supplements', {
            location_code: locationCode,
            assigned_to: assignedTo,
          })
        ).data,
      });
      if (!outcome.enter) {
        // Every unavailable bin is named; nothing is silently dropped and the
        // task assignments are never altered here.
        setOpeningCutoverError(describeCorrectionFailures(outcome, new Set(requested).size));
        return;
      }
      await Promise.resolve(refreshRecountTasks?.());
      await fetchOpeningInventory();
      // Scope is navigation context only; claim and ownership stay server-side.
      setFinishedCountLabel(null);
      setSearchParams(
        {
          countTaskId: outcome.enter.firstTaskId,
          warehouseFocus: 'count',
          correctionBins: outcome.enter.locationCodes.join(','),
        },
        { replace: true }
      );
    } finally {
      setOpeningCutoverSubmitting(false);
      await fetchOpeningInventory();
    }
  }, [fetchOpeningInventory, refreshRecountTasks, currentUserId, setSearchParams]);

  const handleCountFinished = useCallback((label: string) => {
    setFinishedCountLabel(label);
    void fetchOpeningInventory();
  }, [fetchOpeningInventory]);

  // ── PICK CALLBACKS ──────────────────────────────────────
  // SF-PICK-ASSIGN-01 — every consequential Pick write carries the ownership
  // generation returned by claim. Cached per batch. C003 (REVIEW-001 M2):
  // when absent, it is restored through the read-only GET pick-session, which
  // answers only the current owner and can never claim or take over — only
  // the explicit Start Picking / Take over action calls POST /claim. The cache
  // is dropped only for an ownership/generation refusal, never for unrelated
  // 409s (inventory changed, exception exists, …).
  const pickGenerationsRef = useRef<Map<string, string>>(new Map());

  const handleClaimBatch = useCallback(async (batchId: string): Promise<PickClaimResult> => {
    const { data } = await axiosInstance.post(`/api/v1/wms/batch/${batchId}/claim`);
    if (typeof data?.pick_claim_generation === 'string') {
      pickGenerationsRef.current.set(batchId, data.pick_claim_generation);
    }
    return data as PickClaimResult;
  }, []);

  // SF-PICK-ASSIGN-01 C010 (REVIEW-006 F1) — the page never adopts a
  // generation it did not receive from its own explicit claim. Without one
  // (e.g. after a reload) writes are refused until the operator re-enters the
  // batch through Start / Continue (POST /claim).
  const pickGeneration = useCallback(async (batchId: string): Promise<string> => {
    const cached = pickGenerationsRef.current.get(batchId);
    if (cached) return cached;
    throw pickRecoveryRefusal('PICK_GENERATION_REQUIRED', 'Pick session could not be restored. Reopen the batch to continue.');
  }, []);

  const forgetPickGenerationOnRefusal = useCallback((batchId: string, err: unknown) => {
    const code = (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
    if (typeof code === 'string' && PICK_OWNERSHIP_LOST_CODES.has(code)) {
      pickGenerationsRef.current.delete(batchId);
    }
  }, []);

  // SF-PICK-RESUME-GENERATION-001 — opening an already-owned, in-progress
  // batch. With no generation in this page (reload, re-login), the resume-only
  // claim returns the EXISTING generation to its current owner only (the
  // server never claims, takes over or rotates in this mode). A generation
  // this page already holds is verified as-is through the fenced pick-session
  // and is never replaced. Called on opening only — never as recovery from a
  // generation/ownership refusal.
  const handleResumePickSession = useCallback(async (batchId: string): Promise<PickClaimResult | void> => {
    const held = pickGenerationsRef.current.get(batchId);
    if (held) {
      try {
        await axiosInstance.get(`/api/v1/wms/batch/${batchId}/pick-session`, {
          headers: { 'X-Pick-Claim-Generation': held },
        });
      } catch (err) {
        forgetPickGenerationOnRefusal(batchId, err);
        throw err;
      }
      return;
    }
    const { data } = await axiosInstance.post(`/api/v1/wms/batch/${batchId}/claim`, { resume_only: true });
    if (typeof data?.pick_claim_generation !== 'string' || data.pick_claim_generation.length === 0) {
      throw pickRecoveryRefusal('PICK_GENERATION_REQUIRED', 'Pick session could not be verified. Reopen the batch to continue.');
    }
    pickGenerationsRef.current.set(batchId, data.pick_claim_generation);
    return data as PickClaimResult;
  }, [forgetPickGenerationOnRefusal]);

  const handleAssignPickBatch = useCallback(async (batchId: string, operatorId: number | null) => {
    await axiosInstance.patch(`/api/v1/wms/batch/${batchId}/assignment`, {
      assigned_operator_id: operatorId,
    });
  }, []);

  const handleAcknowledgePickCustody = useCallback(async (batchId: string) => {
    try {
      await axiosInstance.post(`/api/v1/wms/batch/${batchId}/custody-ack`, {
        pick_claim_generation: await pickGeneration(batchId),
      });
    } catch (err) {
      forgetPickGenerationOnRefusal(batchId, err);
      throw err;
    }
  }, [pickGeneration, forgetPickGenerationOnRefusal]);

  // SF-PICK-ASSIGN-01 C008 / C010 (REVIEW-006 F1) — after a lost connection,
  // verify the generation this page HOLDS through the read-only pick-session
  // (never claims). The server confirms that exact generation or refuses; a
  // different generation is never adopted. No answer → still disconnected,
  // and the held generation is kept for the next attempt.
  const handleRevalidatePickOwnership = useCallback(async (batchId: string) => {
    const pending = readPendingPick(Number(user?.shop_id), Number(currentUserId), batchId);
    const held = pending?.generation ?? pickGenerationsRef.current.get(batchId);
    if (!held) {
      throw pickRecoveryRefusal('PICK_GENERATION_REQUIRED', 'Pick session could not be restored. Reopen the batch to continue.');
    }
    let data: { pick_claim_generation?: unknown; outcome?: PickReceipt } | undefined;
    try {
      ({ data } = await axiosInstance.get(`/api/v1/wms/batch/${batchId}/pick-session`, {
        headers: { 'X-Pick-Claim-Generation': held },
        params: pending ? pickOutcomeSelector(pending) : undefined,
      }));
    } catch (err) {
      if (!(err as { response?: unknown })?.response && (err as { request?: unknown })?.request !== undefined) {
        throw Object.assign(new Error('No connection — Picking is paused.'), { code: 'PICK_CONNECTION_LOST' });
      }
      forgetPickGenerationOnRefusal(batchId, err);
      throw err;
    }
    if (data?.pick_claim_generation !== held) {
      pickGenerationsRef.current.delete(batchId);
      throw pickRecoveryRefusal('PICK_GENERATION_STALE', 'This batch was taken over. Your confirmed picks are kept.');
    }
    if (pending && (!data.outcome || !matchesPickReceipt(pending, data.outcome, batchId, currentUserId ?? undefined))) {
      return { status: 'unresolved' as const, operation_identity: data.outcome?.operation_identity ?? '' };
    }
    pickGenerationsRef.current.set(batchId, held); // verified original generation, never adopted
    return data.outcome;
  }, [forgetPickGenerationOnRefusal, currentUserId, user?.shop_id]);

  const handleFetchLineItems = useCallback(async (batchId: string): Promise<LineItem[]> => {
    const { data } = await axiosInstance.get(`/api/v1/wms/batch/${batchId}/line-items`);
    return data.line_items;
  }, []);

  // L2.8: the opening task's countable catalogue (browsable with no query).
  // Non-physical records holding stock are appended as non-countable exceptions.
  const handleSearchCountingProducts = useCallback(async (query: string, taskId: string) => {
    const { data } = await axiosInstance.get(
      `/api/v1/wms/recount-tasks/${encodeURIComponent(taskId)}/opening-catalogue`,
      { params: query.trim() ? { q: query.trim() } : {} }
    );
    const items = (data.items ?? []).map((item: Record<string, any>) => ({
      lasyncro_variant_id: String(item.lasyncro_variant_id),
      product_title: item.product_title ?? null,
      variant_title: item.variant_title ?? null,
      sku: item.sku ?? null,
      image_url: item.image_url ?? null,
      product_status: item.product_status ?? null,
      inventory_warning: item.inventory_warning ?? null,
    }));
    const exceptions = query.trim() ? [] : (data.exceptions ?? []).map((item: Record<string, any>) => ({
      lasyncro_variant_id: String(item.lasyncro_variant_id),
      product_title: item.product_title ?? null,
      variant_title: item.variant_title ?? null,
      sku: item.sku ?? null,
      image_url: item.image_url ?? null,
      countable: false,
    }));
    return [...items, ...exceptions];
  }, []);

  const handleResolveBarcode = useCallback(async (scannedValue: string) => {
    try {
      const { data } = await axiosInstance.post('/api/v1/wms/barcode/resolve', {
        scanned_value: scannedValue,
      });
      return data;
    } catch (err) {
      // GH-1241 S3C-M2 (H1) — only an answered 404 means "unknown barcode".
      // Network and server failures reject, so a session can say the lookup
      // failed instead of misreporting the barcode as unrecognised.
      if ((err as { response?: { status?: number } })?.response?.status === 404) return null;
      throw err;
    }
  }, []);

  const handleConfirmScan = useCallback(async (batchId: string, params: ConfirmScanParams) => {
    const { recovery_item, ...payload } = params;
    if (!recovery_item) throw new Error('Pick recovery snapshot is required.');
    const deviceEventId = params.device_event_id ?? crypto.randomUUID();
    const generation = await pickGeneration(batchId);
    const pending = { version: 1 as const, shopId: Number(user?.shop_id), userId: Number(currentUserId), batchId,
      generation, requestId: deviceEventId, kind: 'pick' as const, item: recovery_item,
      body: { pick_batch_id: batchId, ...payload, device_event_id: deviceEventId, pick_claim_generation: generation } };
    return withPickPendingLock(pending.shopId, pending.userId, batchId, async () => {
    savePendingPick(pending); // durable write succeeds BEFORE the first HTTP write
    try {
      await submitScan({ deviceEventId, requireExactOutcome: true, url: '/api/v1/wms/pick/scan', body: pending.body });
    } catch (err) {
      if (!isUncertainPickOutcome(err)) clearPendingPick(pending);
      forgetPickGenerationOnRefusal(batchId, err);
      throw err;
    }
    clearPendingPick(pending); // failure to clear stays fenced for receipt reconciliation
    });
  }, [submitScan, pickGeneration, forgetPickGenerationOnRefusal, currentUserId, user?.shop_id]);

  // SF-PICK-LOCATION-TRUTH-01 — read-only; the server answers from the
  // persisted allocation. A refusal throws with the server's short message.
  const handleVerifyPickLocation = useCallback(async (batchId: string, params: VerifyLocationParams) => {
    const { data } = await axiosInstance.post('/api/v1/wms/pick/location/verify', {
      pick_batch_id: batchId,
      ...params,
    });
    return data as { location_code: string };
  }, []);

  const handleReportException = useCallback(async (batchId: string, params: ReportExceptionParams) => {
    const { recovery_item, ...payload } = params;
    if (!recovery_item) throw new Error('Pick recovery snapshot is required.');
    const generation = await pickGeneration(batchId);
    const pending = { version: 1 as const, shopId: Number(user?.shop_id), userId: Number(currentUserId), batchId,
      generation, requestId: params.device_event_id, kind: 'exception' as const, item: recovery_item,
      body: { ...payload, pick_claim_generation: generation } };
    return withPickPendingLock(pending.shopId, pending.userId, batchId, async () => {
    savePendingPick(pending);
    let data: { pick_exception_id: string };
    try {
      ({ data } = await axiosInstance.post(`/api/v1/wms/batch/${batchId}/exception`, pending.body));
    } catch (err) {
      if (!isUncertainPickOutcome(err)) clearPendingPick(pending);
      forgetPickGenerationOnRefusal(batchId, err);
      throw err;
    }
    clearPendingPick(pending);
    return data;
    });
  }, [pickGeneration, forgetPickGenerationOnRefusal, currentUserId, user?.shop_id]);

  const handleCreateProblemTask = useCallback(async (params: CreateProblemTaskParams) => {
    await axiosInstance.post('/api/v1/wms/problem-center', params);
  }, []);

  const handlePickComplete = useCallback(async (batchId: string) => {
    try {
      await axiosInstance.post(`/api/v1/wms/batch/${batchId}/pick-complete`, {
        pick_claim_generation: await pickGeneration(batchId),
      });
      pickGenerationsRef.current.delete(batchId);
    } catch (err) {
      forgetPickGenerationOnRefusal(batchId, err);
      throw err;
    }
  }, [pickGeneration, forgetPickGenerationOnRefusal]);

  const packApi = useMemo(() => createPackSessionApi(axiosInstance), [user?.shop_id, currentUserId]);

  const handlePackFreeScan = packApi.freeScan;

  // WMS-OPS-LIFECYCLE-IA-02 — Operations overview Quick Scan. The canonical
  // read-only resolver: identifies a unit, product, bin or order and creates no
  // warehouse evidence. Never /pack/free-scan, which stays inside Pack.
  const handleOperationsScanResolve = useCallback(async (scannedValue: string) => {
    const { data } = await axiosInstance.post('/api/v1/wms/scan/resolve', {
      scanned_value: scannedValue,
      include_unit: true,
    });
    return data;
  }, []);

  // SF-INTEGRATION-SCAN-INFO-UNIFICATION — Quick Scan's explicit web opt-in:
  // every match from the shared identification service, LSU matches with
  // only their authorized action. Mobile keeps the legacy shape.
  const handleQuickScanIdentify = useCallback(async (scannedValue: string) => {
    const { data } = await axiosInstance.post('/api/v1/wms/scan/resolve', {
      scanned_value: scannedValue,
      identify: true,
    });
    return data;
  }, []);

  // Dedicated Scan Info uses the same safe read projection as Starter.
  const handleScanInfoLookup = useCallback(async (scannedValue: string) => {
    const { data } = await axiosInstance.get('/api/v1/wms/scan-info', { params: { scan: scannedValue } });
    return data;
  }, []);

  // SF-PACK-GENERIC-ENTRY-01 — open an eligible Pack order by selection (no LSU needed).
  const handleOpenPackOrder = packApi.open;

  const handleFetchPackOrders = useCallback(async (batchId: string): Promise<PackOrder[]> => {
    const { data } = await axiosInstance.get(`/api/v1/wms/batch/${batchId}/orders`);
    return data.orders;
  }, []);

  const handleConfirmPackScan = useCallback(async (
    batchId: string,
    params: {
      lasyncro_order_id: string;
      lasyncro_line_item_id?: string;
      lasyncro_variant_id?: string;
      quantity_confirmed: number;
      scanned_value?: string;
      verification_method?: 'product_barcode' | 'manual_fallback';
      manual_reason?: string;
      client_event_id?: string;
    }
  ) => {
    // SF-PACK-LSU-ENFORCEMENT-01 / UQ-07: generic Pack — the server resolves the barcode.
    return packApi.scan(batchId, params);
  }, [packApi]);

  const handleReportPackException = useCallback(async (batchId: string, params: ReportPackExceptionParams) => {
    const orders = await handleFetchPackOrders(batchId);
    const order = orders.find((o) => o.line_items.some((li) => li.lasyncro_line_item_id === params.lasyncro_line_item_id));
    if (!order) throw new Error('Refresh this order before reporting its line.');
    return packApi.exception(batchId, order.lasyncro_order_id, { ...params }) as Promise<{ pick_exception_id: string }>;
  }, [packApi, handleFetchPackOrders]);

  // SF-PACK-UI-INTEGRATION-001 — outbound Problem Bin registration (never replayed on an unknown outcome).
  // F04 G2: replayed once, identically (same operation_id), only after a pre-handler 401 TOKEN_EXPIRED.
  const handleRegisterPackOutbound = useCallback(async (params: PackOutboundRegistrationParams) =>
    (await postWithAuthReplay<PackOutboundRegistrationResult>(axiosInstance,
      '/api/v1/wms/problem-bin/pack-outbound/register', params)).data, []);

  const openBlobInTab = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (win) win.focus();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return !!win;
  }, []);

  const printUnitLabelBlob = useCallback(async (data: BlobPart) => {
    const blob = new Blob([data], { type: 'application/pdf' });
    // SHOP-REVIEW-BARCODE-PRINT-05: printViaQz now returns a structured result.
    // Behaviour here is unchanged — dispatched → done; anything else → browser tab.
    const dispatch = await printViaQz(blob, 'unit_label', axiosInstance);
    if (dispatch.status !== 'dispatched') {
      openBlobInTab(blob);
      if (!hasQzPromptBeenDismissed()) setShowQzPrompt(true);
    }
  }, [openBlobInTab]);

  const handlePrintUnitLabels = useCallback(async (receiveJobLineId: string, scope?: 'held') => {
    const response = await axiosInstance.get(
      `/api/v1/wms/receive-job-lines/${receiveJobLineId}/unit-labels`,
      { responseType: 'blob', ...(scope ? { params: { scope } } : {}) }
    );
    await printUnitLabelBlob(response.data);
  }, [printUnitLabelBlob]);

  // GH-1396 — one laSyncro product code for barcode-less stock, on the same
  // label stock. Printing records nothing; the confirmation below does.
  const handlePrintProductCode = useCallback(async (receiveJobLineId: string) => {
    const response = await axiosInstance.post(
      `/api/v1/wms/receive-job-lines/${receiveJobLineId}/product-code/labels`, {}, { responseType: 'blob' }
    );
    await printUnitLabelBlob(response.data);
  }, [printUnitLabelBlob]);

  const handleConfirmProductCode = useCallback(async (receiveJobLineId: string) => {
    const { data } = await axiosInstance.post(`/api/v1/wms/receive-job-lines/${receiveJobLineId}/product-code/confirmed`);
    return data as { held_labels_outstanding: number };
  }, []);

  /**
   * GH-1085 — records the operator's confirmation that this line's LSU- labels
   * were printed AND attached. Deliberately NOT folded into
   * handlePrintUnitLabels: fetching the PDF is not evidence the label reached
   * the box, and only this explicit action may unlock Stow.
   */
  const handleConfirmUnitLabelsPrinted = useCallback(async (receiveJobLineId: string, scope?: 'held') => {
    await axiosInstance.post(
      `/api/v1/wms/receive-job-lines/${receiveJobLineId}/unit-labels/printed`, scope ? { scope } : undefined
    );
  }, []);

  // Reuses the order's existing invoice job: the GET is idempotent and never creates a job.
  const handlePrintInvoice = useCallback(async (orderId: string, options?: { explicit?: boolean }) => printPackInvoiceOnce(
    String(user?.shop_id ?? 'unknown'), orderId, async (): Promise<PackInvoicePrintOutcome> => {
    const response = await axiosInstance.get(
      `/api/v1/wms/orders/${orderId}/invoice`,
      { responseType: 'blob' }
    );
    const blob = new Blob([response.data], { type: 'application/pdf' });
    const dispatch = await printViaQz(blob, 'invoice', axiosInstance);
    if (dispatch.status === 'dispatched') return { status: 'dispatched' };
    const opened = openBlobInTab(blob);
    if (!hasQzPromptBeenDismissed()) setShowQzPrompt(true);
    if (!opened) throw new Error('Invoice PDF popup blocked');
    return { status: 'opened' };
  }, options), [openBlobInTab, user?.shop_id]);

  // UX-CORRECTION-029 (AC3): whether SynchroFlow may buy NEW shipping labels comes only from the server
  // (GET /carrier-settings → label_purchasing_enabled, the 027 deployment switch). Until it is read, and when the
  // read fails or the field is missing, Pack behaves as "labels handled outside SynchroFlow" (fail closed).
  const [labelPurchasingEnabled, setLabelPurchasingEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve(axiosInstance.get('/api/v1/wms/carrier-settings'))
      .then((res) => { if (live) setLabelPurchasingEnabled(res?.data?.label_purchasing_enabled === true); })
      .catch(() => { if (live) setLabelPurchasingEnabled(false); });
    return () => { live = false; };
  }, []);

  // C2-005 — read-only, tenant-scoped discovery of packed (not yet shipped) orders (wms:read).
  const handleFetchPackedOrders = useCallback(async () => {
    const { data } = await axiosInstance.get('/api/v1/wms/outbound/handoff-queue');
    return Array.isArray(data?.orders) ? data.orders : [];
  }, []);

  // SAFE-CUTOVER-009 — Packed Orders label recovery. Status is a read; generate re-uses the purchase route
  // (server re-checks eligibility under its lock); "Check label status" is the purchase-free lookup endpoint.
  const handleFetchLabelStatus = useCallback(async (orderId: string) => {
    const { data } = await axiosInstance.get(`/api/v1/wms/orders/${orderId}/label-purchase`);
    return data;
  }, []);
  const handleGeneratePackedLabel = useCallback(async (orderId: string) => {
    const { data } = await axiosInstance.post(`/api/v1/wms/orders/${orderId}/generate-label`, {});
    return { labelUrl: data?.labelUrl ?? null };
  }, []);
  const handleReconcilePackedLabel = useCallback(async (orderId: string) => {
    const { data } = await axiosInstance.post(`/api/v1/wms/orders/${orderId}/label-purchase/reconcile`, {});
    return data;
  }, []);
  const handleOpenCarrierSettings = useCallback(() => navigate('/settings/carriers'), [navigate]);

  const handlePrintLabel = useCallback(async (orderId: string) => {
    /**
     * Get (buy or reuse) the label of every package, then print each stored label document.
     * S3-6: the PDF comes from SynchroFlow (stored on first retrieval), so a reprint never re-buys and never depends
     * on the carrier link. QZ Tray dispatch is reported as "sent to printer" (not proof of paper); otherwise the PDF
     * opens in the browser. Failure must reject so Pack Session shows a truthful, non-blocking warning.
     */
    try {
      const { data } = await axiosInstance.post(
        `/api/v1/wms/orders/${orderId}/generate-label`,
        {}
      );
      if (data?.label_required === false) return { status: 'not_required' as const };
      const labels: Array<{ shipmentTrackingId?: string | null; labelUrl?: string | null }> =
        Array.isArray(data?.labels) && data.labels.length > 0 ? data.labels
          : [{ shipmentTrackingId: data?.shipmentTrackingId ?? null, labelUrl: data?.labelUrl ?? null }];
      let printerName: string | null = null;
      let opened = 0;
      for (const label of labels) {
        if (!label.shipmentTrackingId) {
          if (!label.labelUrl) throw new Error('Carrier returned no printable shipping label');
          window.open(label.labelUrl, '_blank', 'noopener,noreferrer');
          opened += 1;
          continue;
        }
        const response = await axiosInstance.get(
          `/api/v1/wms/orders/${orderId}/labels/${label.shipmentTrackingId}/document`,
          { responseType: 'blob' }
        );
        const blob = new Blob([response.data], { type: 'application/pdf' });
        const dispatch = await printViaQz(blob, 'shipping_label', axiosInstance);
        if (dispatch.status === 'dispatched') { printerName = dispatch.printerName; continue; }
        if (!openBlobInTab(blob)) throw new Error('Shipping label PDF popup blocked');
        if (!hasQzPromptBeenDismissed()) setShowQzPrompt(true);
        opened += 1;
      }
      return opened === 0 && printerName
        ? { status: 'dispatched' as const, printerName, count: labels.length }
        : { status: 'opened' as const, count: labels.length };
    } catch (error) {
      console.error('[WMS] Shipping label generation failed', {
        orderId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }, [openBlobInTab]);

  // S3 C04: print/open the label SynchroFlow stored for one shipment. Reads the stored document only; never buys.
  const handleOpenStoredLabel = useCallback(async (orderId: string, shipmentTrackingId: string) => {
    let response;
    try {
      response = await axiosInstance.get(
        `/api/v1/wms/orders/${orderId}/labels/${shipmentTrackingId}/document`, { responseType: 'blob' });
    } catch (err) {
      // S4: a label bought elsewhere is opened from its own https link; the server never fetches it.
      const data = (err as { response?: { status?: number; data?: Blob } })?.response;
      if (data?.status === 409 && data.data && typeof data.data.text === 'function') {
        const body = JSON.parse(await data.data.text()) as { error?: string; label_url?: string | null };
        if (body.error === 'LABEL_DOCUMENT_EXTERNAL' && body.label_url && /^https:\/\//i.test(body.label_url)) {
          if (!window.open(body.label_url, '_blank', 'noopener,noreferrer')) throw new Error('Label link popup blocked');
          return { status: 'opened' as const };
        }
      }
      throw err;
    }
    const blob = new Blob([response.data], { type: 'application/pdf' });
    const dispatch = await printViaQz(blob, 'shipping_label', axiosInstance);
    if (dispatch.status === 'dispatched') return dispatch;
    if (!openBlobInTab(blob)) throw new Error('Shipping label PDF popup blocked');
    return { status: 'opened' as const };
  }, [openBlobInTab]);

  // S4: attach a label bought outside SynchroFlow to one closed package (never buys).
  const handleAttachExternalLabel = useCallback(async (orderId: string, parcelId: string, body: ExternalLabelInput) => {
    const res = await axiosInstance.post(`/api/v1/wms/orders/${orderId}/parcels/${parcelId}/external-label`, body);
    return res.data;
  }, []);

  // S5.2: packages handed to the carrier (one, an order's, or a bulk collection). A refused item is reported per order.
  const handleConfirmHandover = useCallback(async (items: HandoverItem[]): Promise<HandoverResult[]> => {
    const res = await axiosInstance.post('/api/v1/wms/outbound/handover', { items },
      { validateStatus: (s) => s === 200 || s === 409 });
    return (res.data?.results ?? []) as HandoverResult[];
  }, []);

  // S3-3: a package's actual weight / size, recorded only when the label was refused for missing measurements.
  const handleRecordParcelMeasurement = useCallback(async (orderId: string, parcelId: string,
    m: { weight_g?: number; length_mm?: number; width_mm?: number; height_mm?: number }) => {
    await axiosInstance.post(`/api/v1/wms/orders/${orderId}/parcels/${parcelId}/measurement`, m);
  }, []);

  const handlePackComplete = useCallback(async (batchId: string) => {
    await axiosInstance.post(`/api/v1/wms/batch/${batchId}/pack-complete`);
  }, []);

  const handleConfirmShipment = useCallback(async (
    batchId: string,
    orderId: string,
    partial = false
  ) => {
    await axiosInstance.post(`/api/v1/wms/batch/${batchId}/ship`, {
      lasyncro_order_id: orderId,
      partial_shipment: partial,
    });
  }, []);

  const handleRaisePackDecision = useCallback(async (
    _batchId: string,
    params: {
      pick_batch_id: string;
      lasyncro_order_id: string;
      lasyncro_line_item_id: string;
      exception_type: 'item_missing' | 'short_pick';
      question: 'ship_partial';
    }
  ): Promise<{ id: string }> => {
    return packApi.decision(params);
  }, [packApi]);

  const handlePollPackDecision = useCallback(async (
    requestId: string
  ): Promise<{ status: 'pending' | 'approved' | 'rejected'; partial_shipment: boolean | null; note: string | null }> => {
    const { data } = await axiosInstance.get(`/api/v1/wms/pack/decision-request/${requestId}`);
    return data.request;
  }, []);

  /**
   * RECEIVE VIA WMS
   * ---------------
   * Creates a receive job for a shipped PO.
   * Navigation to WMS receive session is handled by PoAccordion → handleReceive.
   */
  const handleCreateReceiveJob = useCallback(async (poId: string) => {
    const { data } = await axiosInstance.post(
      `/api/v1/suppliers/purchase-orders/${poId}/receive-jobs`
    );
    return data;
  }, []);

  const handleClaimReceiveJob = useCallback(async (jobId: string) => {
    await axiosInstance.post(
      `/api/v1/suppliers/receive-jobs/${jobId}/claim`
    );
  }, []);

  // Keep a device event through a lost-response retry; a completed action
  // releases its key so an intentional later allocation is a new event.
  const receiveEvents = useRef(new Map<string, string>());
  const newReceiveEventId = () => {
    if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const postReceiveEvent = useCallback(async (url: string, params: object) => {
    const key = JSON.stringify([url, params]);
    const eventId = receiveEvents.current.get(key) ?? newReceiveEventId();
    receiveEvents.current.set(key, eventId);
    await axiosInstance.post(url, { ...params, device_event_id: eventId });
    receiveEvents.current.delete(key);
  }, []);

  // S4-4C — problem-bin scan resolution for held-unit custody (read-only).
  const handleResolveReceiveProblemBin = useCallback(async (jobId: string, scannedValue: string) => {
    const { data } = await axiosInstance.get(
      `/api/v1/suppliers/receive-jobs/${jobId}/problem-bins/resolve`,
      { params: { scanned_value: scannedValue } }
    );
    return data as { location_code: string; barcode: string | null };
  }, []);

  // S4-4C — one held LSU into a problem bin. Same event discipline as
  // postReceiveEvent: the event survives a failed request, so a retry replays.
  const handlePlaceReceiveHeldUnit = useCallback(async (
    jobId: string,
    params: { lasyncro_unit_id: string; location_code: string }
  ) => {
    const url = `/api/v1/suppliers/receive-jobs/${jobId}/held-units/${encodeURIComponent(params.lasyncro_unit_id)}/custody`;
    const key = JSON.stringify([url, params.location_code]);
    const eventId = receiveEvents.current.get(key) ?? newReceiveEventId();
    receiveEvents.current.set(key, eventId);
    const { data } = await axiosInstance.post(url, { location_code: params.location_code, device_event_id: eventId });
    receiveEvents.current.delete(key);
    return data as { replayed: boolean };
  }, []);

  const handleInspectReceiveLine = useCallback(async (
    jobId: string,
    params: { lasyncro_variant_id: string | null; receive_job_line_id: string; quantity_accepted: number; quantity_rejected: number; quantity_missing?: number; quantity_deferred?: number }
  ) => {
    await postReceiveEvent(`/api/v1/suppliers/receive-jobs/${jobId}/inspect`, params);
  }, [postReceiveEvent]);

  // GH-1241 S3-A1 — one pending count confirmation per line. Its event is
  // replayed only by a network retry of that same confirmation; the backend
  // permanently refuses a consumed event once it is no longer the line's
  // active count, so every new count intent needs a new event.
  const pendingCountConfirmations = useRef(new Map<string, { quantity: number; eventId: string }>());

  const handlePersistReceiveLineProgress = useCallback(async (
    jobId: string,
    lineId: string,
    params: { quantity_sellable_provisional: number; reconciliation_required?: boolean; quantity_deferred?: number }
  ) => {
    // A count-changing draft voids the confirmation server-side: a later
    // confirmation is a new intent, never a replay of the pending one.
    const pendingKey = `${jobId}:${lineId}`;
    if (pendingCountConfirmations.current.get(pendingKey)?.quantity !== params.quantity_sellable_provisional) {
      pendingCountConfirmations.current.delete(pendingKey);
    }
    await axiosInstance.patch(`/api/v1/suppliers/receive-jobs/${jobId}/lines/${lineId}/progress`, params);
  }, []);

  const handleConfirmReceiveLineCount = useCallback(async (
    jobId: string,
    lineId: string,
    params: { quantity_confirmed: number }
  ) => {
    const pendingKey = `${jobId}:${lineId}`;
    const pending = pendingCountConfirmations.current.get(pendingKey);
    const eventId = pending?.quantity === params.quantity_confirmed ? pending.eventId : newReceiveEventId();
    pendingCountConfirmations.current.set(pendingKey, { quantity: params.quantity_confirmed, eventId });
    try {
      await axiosInstance.post(`/api/v1/suppliers/receive-jobs/${jobId}/lines/${lineId}/confirm-count`, {
        ...params, device_event_id: eventId,
      });
    } catch (err: any) {
      // Only an unanswered request may still have been applied; a definitive
      // refusal ends this confirmation, so a retry is a new event.
      const status = err?.response?.status;
      if (status >= 400 && status < 500) pendingCountConfirmations.current.delete(pendingKey);
      throw err;
    }
    pendingCountConfirmations.current.delete(pendingKey);
  }, []);

  // S8-C5 Recount: same event discipline as count confirmation — an unanswered
  // request keeps its event id so a retry replays (never supersedes twice).
  const pendingRecounts = useRef(new Map<string, string>());
  const handleRecountReceiveLine = useCallback(async (jobId: string, lineId: string) => {
    const pendingKey = `${jobId}:${lineId}`;
    const send = async (eventId: string) => {
      pendingRecounts.current.set(pendingKey, eventId);
      try {
        const response = await axiosInstance.post(`/api/v1/suppliers/receive-jobs/${jobId}/lines/${lineId}/recount`, { device_event_id: eventId });
        pendingRecounts.current.delete(pendingKey);
        return response?.data;
      } catch (err: any) {
        const status = err?.response?.status;
        if (status >= 400 && status < 500) pendingRecounts.current.delete(pendingKey);
        throw err;
      }
    };
    // Server truth after the Recount: no confirmed count, no active shortfall allocation.
    const stillCounted = (result: any) => result?.quantity_count_confirmed != null
      || (result?.reconciliation?.allocations ?? []).some((a: any) => a.counts_toward_shortfall && a.accounting_role !== 'overage');

    let result = await send(pendingRecounts.current.get(pendingKey) ?? newReceiveEventId());
    // A replay that still shows a count or allocations means the pending event
    // already applied (its response was lost) and the line changed since: that
    // event is spent, so this Recount is a new intent with a new event.
    if (result?.replayed === true && stillCounted(result)) result = await send(newReceiveEventId());
    if (stillCounted(result)) throw new Error('Recount was not applied; the line still has a count or allocations');
  }, []);

  const handleReportReceiveException = useCallback(async (
    jobId: string,
    params: { lasyncro_variant_id: string | null; receive_job_line_id: string; exception_type: string; quantity_affected: number; accounting_role?: string; notes?: string }
  ) => {
    await postReceiveEvent(`/api/v1/suppliers/receive-jobs/${jobId}/exception`, params);
  }, [postReceiveEvent]);

  // Explicit overage approval is supplier delivery evidence, not recovery work.
  const handleApproveOverDelivery = useCallback(async (
    jobId: string,
    params: { lasyncro_variant_id: string | null; receive_job_line_id: string; quantity_affected: number; notes: string }
  ) => {
    await postReceiveEvent(`/api/v1/suppliers/receive-jobs/${jobId}/exception`, {
      ...params, exception_type: 'extra_item', accounting_role: 'overage',
    });
  }, [postReceiveEvent]);

  // GH-1241 S3C-M3 — grouped draft/finalize. One stable device_event_id per
  // unchanged intent: an unanswered request (or 5xx) may have been applied,
  // so its retry replays the same event; a definitive answer (success or 4xx)
  // ends the intent, and any changed payload is a new intent.
  const reconciliationIntents = useRef(new Map<string, { intent: string; eventId: string }>());
  const sendReconciliationIntent = useCallback(async <T,>(
    slot: string,
    intent: string,
    send: (deviceEventId: string) => Promise<T>,
  ): Promise<T> => {
    const pending = reconciliationIntents.current.get(slot);
    const eventId = pending?.intent === intent ? pending.eventId : newReceiveEventId();
    reconciliationIntents.current.set(slot, { intent, eventId });
    try {
      const result = await send(eventId);
      reconciliationIntents.current.delete(slot);
      return result;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status >= 400 && status < 500) reconciliationIntents.current.delete(slot);
      throw err;
    }
  }, []);

  const handleSaveReceiveReconciliationDraft = useCallback(async (
    jobId: string,
    payload: { base_revision_id: string | null; lines: unknown[] }
  ) => {
    const baseRevisionId = payload.base_revision_id ?? null;
    return sendReconciliationIntent(`draft:${jobId}`, JSON.stringify([baseRevisionId, payload.lines]), async (deviceEventId) => {
      const { data } = await axiosInstance.put(`/api/v1/suppliers/receive-jobs/${jobId}/reconciliation/draft`, {
        base_revision_id: baseRevisionId,
        lines: payload.lines,
        device_event_id: deviceEventId,
      });
      return data;
    });
  }, [sendReconciliationIntent]);

  const handleFinalizeReceiveReconciliation = useCallback(async (
    jobId: string,
    payload: { current_revision_id: string; lines: unknown[] }
  ) => sendReconciliationIntent(`finalize:${jobId}`, JSON.stringify([payload.current_revision_id, payload.lines]), async (deviceEventId) => {
    const { data } = await axiosInstance.post(`/api/v1/suppliers/receive-jobs/${jobId}/reconciliation/finalize`, {
      current_revision_id: payload.current_revision_id,
      lines: payload.lines,
      device_event_id: deviceEventId,
    });
    return data;
  }), [sendReconciliationIntent]);

  const handleCloseReceiveJob = useCallback(async (
    jobId: string,
    params: { actual_delivery_date?: string }
  ) => {
    await axiosInstance.post(`/api/v1/suppliers/receive-jobs/${jobId}/close`, params);
  }, []);

  const handleClaimStowTask = useCallback(async (taskId: string) => {
    await axiosInstance.post(`/api/v1/wms/stow-tasks/${taskId}/claim`);
  }, []);

  const handleConfirmStow = useCallback(async (
  taskId: string,
  quantityPlaced?: number,
  lasyncroUnitId?: string
) => {
  // STOW-SPLIT-01 — propagate the committed server result back to the scanner.
  // Browser-local counters must not decide whether warehouse work completed.
  const { data } = await axiosInstance.post(
      `/api/v1/wms/stow-tasks/${taskId}/confirm`,
      {
        ...(quantityPlaced !== undefined && { quantity_placed: quantityPlaced }),
        ...(lasyncroUnitId ? { lasyncro_unit_id: lasyncroUnitId } : {}),
      }
    );

    return data;
  }, []);

  // GH-1396 — counted Stow with a stored operation, so a lost reply is retried, not repeated.
  const countedStow = useMemo(() => createStowQuantityRecovery<WmsStowConfirmResult>(
    { shopId: Number(user?.shop_id), userId: Number(currentUserId) },
    async (taskId, body) => (await axiosInstance.post(`/api/v1/wms/stow-tasks/${taskId}/confirm`, body)).data,
  ), [user?.shop_id, currentUserId]);

  const handleFetchStowTasks = useCallback(async () => {
    const { data } = await axiosInstance.get('/api/v1/wms/stow-tasks');
    return data.stow_tasks ?? [];
  }, []);

  // STOW-UX-SCAN-RAIL-01 — canonical current-bin activity trace, task-scoped.
  const handleFetchStowPlacements = useCallback(async (taskId: string) => {
    const { data } = await axiosInstance.get(`/api/v1/wms/stow-tasks/${taskId}/placements`);
    return data.placements ?? [];
  }, []);

  const handleResolveLocation = useCallback(async (scannedValue: string) => {
    try {
      const { data } = await axiosInstance.post('/api/v1/wms/location/resolve', {
        scanned_value: scannedValue,
      });
      return data?.location_code ? data : null;
    } catch {
      return null;
    }
  }, []);

  const handleAssignStowLocation = useCallback(async (taskId: string, locationCode: string) => {
    const { data } = await axiosInstance.patch(`/api/v1/wms/stow-tasks/${taskId}/location`, {
      location_code: locationCode,
    });
    return data;
  }, []);

  // STOW-LIFECYCLE-02: owner/admin optional dispatch. null clears
  // assignment ("Make first one to claim"); the existing PATCH assignment
  // route and wms:stow:assign permission are reused unchanged.
  const handleAssignStowTask = useCallback(async (taskId: string, operatorId: number | null) => {
    await axiosInstance.patch(`/api/v1/wms/stow-tasks/${taskId}/assignment`, {
      assigned_operator_id: operatorId,
    });
  }, []);

  // GH-1143 RECEIVE-REASSIGN-UI-01 — canonical Receive assignee source,
  // same endpoint SuppliersPortalPage already uses for the initial Assign
  // Receive dialog (apps/frontend/src/pages/ft2-pages/SuppliersPortalPage.tsx).
  const handleFetchReceiveAssignees = useCallback(async () => {
    const { data } = await axiosInstance.get('/api/v1/operators/receive-assignees');
    return data.operators ?? [];
  }, []);

  // GH-1143 RECEIVE-REASSIGN-UI-01 — owner/admin reassignment of a
  // pending/unstarted Receive job. Reuses the existing assignment PATCH;
  // the backend re-validates pending/unstarted state atomically regardless
  // of what this UI gate renders.
  const handleReassignReceiveJob = useCallback(async (jobId: string, operatorId: number) => {
    await axiosInstance.patch(`/api/v1/suppliers/receive-jobs/${jobId}/assignment`, {
      assigned_operator_id: operatorId,
    });
  }, []);

  // ── COUNTING CALLBACKS ──────────────────────────────────

  const handleFetchCountingLines = useCallback(
    async (taskId: string): Promise<CountingLine[]> => {
      const { data } = await axiosInstance.get(
        `/api/v1/wms/recount-tasks/${taskId}/lines`
      );
      return data.lines ?? [];
    },
    []
  );

  const handleFetchCountingFindings = useCallback(
    async (taskId: string): Promise<CountingFinding[]> => {
      const { data } = await axiosInstance.get(
        `/api/v1/wms/recount-tasks/${taskId}/findings`
      );
      return data.findings ?? [];
    },
    []
  );

  const handleFetchCountingPreview = fetchRecountPreview;
  const handleFetchCountingAssignees = fetchRecountAssignees;

  const handleCreateCountingTask = useCallback(async (input: {
    scope: 'location' | 'locations' | 'suggested';
    location_code?: string;
    location_codes?: string[];
    assigned_to?: number | null;
    notes?: string;
  }) => {
    const createdTaskId = await createRecountTask(input);
    refetch();

    // GH-1201 — a creator who may count the new task (unassigned, or assigned
    // to themselves) enters its Brief at once. Identity comes from the server;
    // the dispatch choice is the just-persisted submitted assignment (create
    // does not return it). Ordinary recount: countTaskId only — never
    // warehouseFocus. Entry never claims; Claim & Start Count stays explicit.
    const assignedTo = input.assigned_to ?? null;
    const creatorOwnsEntry = assignedTo === null || assignedTo === currentUserId;
    if (creatorOwnsEntry && createdTaskId) {
      setSearchParams({ countTaskId: createdTaskId }, { replace: true });
    }
  }, [refetch, currentUserId, setSearchParams]);

  const handleCreateCountingFinding = useCallback(async (
    taskId: string,
    params: {
      client_event_id: string;
      recount_line_id?: string | null;
      lasyncro_variant_id: string;
      location_code: string;
      finding_type: CountingFindingType;
      quantity: number;
      notes?: string;
    }
  ): Promise<CountingFinding> => {
    const { data } = await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/findings`,
      params
    );
    return data.finding;
  }, []);

  const handleClaimCountingTask = useCallback(async (taskId: string) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/claim`
    );
  }, []);

  // RECOUNT-FRESH-NOBINS-40 — navigation ownership stays at the page level,
  // not inside the presentational WMS module. Must use React Router's
  // useNavigate(), not runtime.navigate() — the latter only calls
  // window.history.pushState/replaceState and never notifies the active
  // <Routes> tree, so the rendered page never actually changes.
  const handleSetupBinsClick = useCallback(() => {
    navigate('/warehouse/floor-planning?tab=setup&view=canvas');
  }, [navigate]);

  // RECOUNT-CLAIM-ABANDONED-131
  const handleReassignCountingTask = useCallback(async (
    taskId: string,
    targetUserId: number
  ) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/reassign`,
      { target_user_id: targetUserId }
    );
  }, []);

  const handleRecordCountingLine = useCallback(async (
    taskId: string,
    lineId: string,
    params: {
      counted_quantity: number;
      count_method: 'unit_scan' | 'bin_quantity';
    }
  ) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/count`,
      params
    );
  }, []);

  const handleSkipCountingLine = useCallback(async (
    taskId: string,
    lineId: string,
    params: {
      skip_reason: CountingSkipReason;
      notes?: string;
    }
  ) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/skip`,
      params
    );
  }, []);

  const handleCloseCountingTask = useCallback(async (taskId: string) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/close`
    );
  }, []);

  // RC04-A — owner/admin review inside Reconcile inventory. Backend
  // wms:recount:review / wms:recount:commit are the authority; every write is
  // followed by a canonical re-read of the task list.
  const handleFetchRecountReview = useCallback(async (taskId: string) => {
    const { data } = await axiosInstance.get(`/api/v1/wms/recount-tasks/${taskId}/review-lines`);
    return data;
  }, []);
  const handleReviewRecountLine = useCallback(async (
    taskId: string,
    lineId: string,
    body: { decision: 'accept' | 'recount' | 'escalate'; variance_reason?: string }
  ) => {
    try {
      await axiosInstance.post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/review`, body);
    } finally {
      refetch();
    }
  }, [refetch]);
  const handleCommitRecount = useCallback(async (taskId: string) => {
    try {
      const { data } = await axiosInstance.post(`/api/v1/wms/recount-tasks/${taskId}/commit`);
      refreshCommittedInventory('count_commit');
      return data;
    } finally {
      refetch();
    }
  }, [refetch, refreshCommittedInventory]);

  // D6: read-only comparison of an unsent correction with Shopify's quantity now.
  const handleCheckShopifyQuantity = useCallback(async (taskId: string, lineId: string) => {
    const { data } = await axiosInstance.post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/shopify-check`, {});
    return data;
  }, []);

  // #1164: opening inventory discovery — the server anchors the line to the
  // task's frozen bin, so no location is sent.
  const handleCreateOpeningLine = useCallback(async (
    taskId: string,
    params: { lasyncro_variant_id: string }
  ): Promise<Pick<CountingLine, 'recount_line_id' | 'lasyncro_variant_id' | 'location_code'>> => {
    const { data } = await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/opening-lines`,
      { lasyncro_variant_id: params.lasyncro_variant_id }
    );
    return data.line;
  }, []);

  // SF-L2.8 QTY-03: remove an unsaved opening selection.
  const handleRemoveOpeningLine = useCallback(async (taskId: string, lineId: string, claimGeneration: string | null) => {
    await axiosInstance.delete(`/api/v1/wms/recount-tasks/${taskId}/opening-lines/${lineId}`, { data: { claim_generation: claimGeneration } });
  }, []);

  // #1164: opening inventory bin settlement (physical-truth boundary).
  const handleCompleteOpening = useCallback(async (taskId: string, claimGeneration: string | null) => {
    const res = await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/opening-complete`, { claim_generation: claimGeneration }
    );
    return res?.data;
  }, []);

  // GH-1372: exact-unit identity step for a labelled opening correction.
  const handleScanIdentity = useCallback(async (taskId: string, lineId: string, claimGeneration: string, value: string) => {
    const res = await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/identity-scans`,
      { claim_generation: claimGeneration, scanned_value: value }
    );
    return res.data as { scanned_units: number };
  }, []);

  const handleSealIdentity = useCallback(async (taskId: string, lineId: string, claimGeneration: string) => {
    await axiosInstance.post(
      `/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/identity-seal`,
      { claim_generation: claimGeneration }
    );
  }, []);

  // STOW-SPLIT-01 — stow no longer reports quantity shortfalls from a separate
  // confirmation screen. Unit-placement failures remain scanner failures and
  // do not create an exception through the retired bulk-stow callback.

  // GH-1245 — Receive handoff hold. Rendered only before the module has ever
  // mounted for this page instance and only while the requested job is
  // unresolved; no work is created, assigned or claimed here.
  if (awaitingReceiveHandoff && requestedReceiveJobId) {
    const handoffFailed = receiveHandoffFailedJobId === requestedReceiveJobId;
    return (
      <Box
        role="status"
        aria-live="polite"
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, py: 8, px: 2 }}
      >
        {handoffFailed ? (
          <>
            <Typography sx={{ fontSize: 14, color: 'var(--ink-2)' }}>
              Couldn’t open this Receive job.
            </Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <Button
                variant="contained"
                size="small"
                onClick={() => {
                  setReceiveHandoffFailedJobId(null);
                  setReceiveHandoffAttempt((attempt) => attempt + 1);
                }}
              >
                Retry
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={() => {
                  setAwaitingReceiveHandoff(false);
                  setReceiveHandoffFailedJobId(null);
                  setSearchParams({}, { replace: true });
                }}
              >
                Back to Warehouse
              </Button>
            </Box>
          </>
        ) : (
          <Typography sx={{ fontSize: 14, color: 'var(--ink-3)' }}>Opening Receive…</Typography>
        )}
      </Box>
    );
  }

  return (
    <>
    {finishedCountLabel && (
      <Alert severity="success" onClose={() => setFinishedCountLabel(null)}>
        {finishedCountLabel} counted and submitted for review.
      </Alert>
    )}
    {/* SF-PICK-ASSIGN-01 — offline Pick scans the server refused (for example
        after the batch was reassigned) are kept for review, never dropped.
        C009: a refusal does not prove the scan was never recorded (an earlier
        attempt may have been), so the copy only says it could not be confirmed. */}
    {rejectedScans.length > 0 && (
      <Alert severity="warning" data-testid="rejected-offline-scans" sx={{ mb: 1 }}>
        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
          {rejectedScans.length} offline scan{rejectedScans.length === 1 ? '' : 's'} could not be confirmed
        </Typography>
        <Typography sx={{ fontSize: 12, mb: 1 }}>
          Keep those items aside and check them with your supervisor before dismissing.
        </Typography>
        {rejectedDismissError && (
          <Typography sx={{ fontSize: 12, mb: 1, color: 'error.main' }}>{rejectedDismissError}</Typography>
        )}
        {rejectedScans.map((entry) => {
          let batchShort = '';
          try { batchShort = String(JSON.parse(entry.body)?.pick_batch_id ?? '').slice(0, 8).toUpperCase(); } catch { /* unparsable body */ }
          return (
            <Box key={entry.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 12 }}>
              <span>
                {batchShort ? `Batch ${batchShort}: ` : ''}
                {entry.rejected?.error ?? `Refused (${entry.rejected?.status ?? '4xx'})`}
              </span>
              <Button size="small" onClick={() => void handleDismissRejectedScan(entry.id)} sx={{ textTransform: 'none' }}>
                Reviewed — dismiss
              </Button>
            </Box>
          );
        })}
      </Alert>
    )}
    {unconfirmedScans.length > 0 && (
      <Alert severity="info" data-testid="unconfirmed-offline-scans" sx={{ mb: 1 }}>
        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
          Unconfirmed: {unconfirmedScans.length} earlier offline scan{unconfirmedScans.length === 1 ? '' : 's'}
        </Typography>
        <Typography sx={{ fontSize: 12, mb: 1 }}>
          Saved on this device before Pick required a connection. It may or may not have been recorded,
          so it is never sent automatically. Check the batch with your supervisor, then remove it.
        </Typography>
        {unconfirmedReviewError && (
          <Typography sx={{ fontSize: 12, mb: 1, color: 'error.main' }}>{unconfirmedReviewError}</Typography>
        )}
        {unconfirmedScans.map((entry) => {
          let batchShort = '';
          try { batchShort = String(JSON.parse(entry.body)?.pick_batch_id ?? '').slice(0, 8).toUpperCase(); } catch { /* unparsable body */ }
          return (
            <Box key={entry.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 12 }}>
              <span>
                {batchShort ? `Batch ${batchShort}` : 'Unknown batch'}
                {entry.queuedAt ? ` · saved ${new Date(entry.queuedAt).toLocaleString()}` : ''}
              </span>
              {reviewUnconfirmedScan && (
                <Button size="small" onClick={() => void handleReviewUnconfirmedScan(entry.id)} sx={{ textTransform: 'none' }}>
                  Reviewed with supervisor — remove
                </Button>
              )}
            </Box>
          );
        })}
      </Alert>
    )}
    <WmsModuleFT2
      data={data ?? null}
      isLoading={isLoading}
      isError={isError}
      isOpsConsoleOpen={isOpsConsoleOpen}
      hideLocalFreeScan={userRole === 'owner' || userRole === 'admin'}
      requestedFreeScanMode={searchParams.get('freeScanMode')}
      freeStowRecoveryReady={freeScanAuthorities?.freeStowRecoveryReady ?? false}
      onStartFreeScanExecution={freeScan?.start}
      renderCountSetup={(countSetupProps) => <CountSetupWithContext {...countSetupProps} />}
      renderTaskDevice={(task, session) => <PhoneTaskGate task={task}>{session}</PhoneTaskGate>}
      // FS-D47: entry modals own the scanner as well as executions.
      externalExecutionActive={Boolean(freeScan?.scannerOwned)}
      onScannerBusyChange={setWarehouseScannerBusy}
      onFreeScanRequestHandled={() => setSearchParams(previous => {
        const next = new URLSearchParams(previous);
        next.delete('freeScanMode');
        return next;
      }, { replace: true })}
      needsAttention={needsAttention}
      onNeedsAttentionAction={handleNeedsAttentionAction}
      onOpenHistory={handleOpenHistory}
      onOpenAllAttention={handleOpenAllAttention}
      onConnectCarrier={handleConnectCarrier}
      readyToPackOrders={readyToPackQuery.data?.orders}
      readyToPackCount={readyToPackQuery.data?.orderCount}
      openReceiveJobCount={openReceiveJobs.length}
      openReceiveJobs={openReceiveJobs}
      receiveAssignedWorkSpotlight={{
        isDismissed: receiveAssignedWorkSpotlight.isDismissed,
        dismiss: receiveAssignedWorkSpotlight.dismiss,
      }}
      openingInventorySpotlight={{
        isDismissed: openingInventorySpotlight.isDismissed,
        dismiss: openingInventorySpotlight.dismiss,
      }}
      onReceiveSessionEnter={(id) =>
        setSearchParams(
          { receiveJobId: id },
          { replace: true }
        )
      }
      canReassignReceive={canReassignReceive}
      onFetchReceiveAssignees={handleFetchReceiveAssignees}
      onReassignReceiveJob={handleReassignReceiveJob}
      recountRecovery={recountRecovery}
      recountRecoveryReadable={recountRecoveryReadable}
      recountLocked={recountLocked}
      recountTasks={recountTasks}
      recountTasksSettled={recountTasksSettled}
      onRecountUpgrade={() => setRecountUpgradeOpen(true)}
      onFetchCountingPreview={handleFetchCountingPreview}
      onFetchCountingAssignees={handleFetchCountingAssignees}
      onCreateCountingTask={handleCreateCountingTask}
      onFetchCountingLines={handleFetchCountingLines}
      onFetchCountingFindings={handleFetchCountingFindings}
      onCreateCountingFinding={handleCreateCountingFinding}
      onClaimCountingTask={handleClaimCountingTask}
      onReassignCountingTask={handleReassignCountingTask}
      onRecordCountingLine={handleRecordCountingLine}
      onSkipCountingLine={handleSkipCountingLine}
      onCloseCountingTask={handleCloseCountingTask}
      onFetchRecountReview={handleFetchRecountReview}
      onReviewRecountLine={handleReviewRecountLine}
      onCommitRecount={handleCommitRecount}
      onCheckShopifyQuantity={handleCheckShopifyQuantity}
      pendingReviewCountId={searchParams.get('reviewCountId')}
      onReviewCountClosed={() => {
        if (!searchParams.has('reviewCountId')) return;
        const next = new URLSearchParams(searchParams);
        next.delete('reviewCountId');
        setSearchParams(next, { replace: true });
      }}
      onSearchCountingProducts={handleSearchCountingProducts}
      onCreateOpeningLine={handleCreateOpeningLine}
      onRemoveOpeningLine={handleRemoveOpeningLine}
      onCompleteOpening={handleCompleteOpening}
      onScanIdentity={handleScanIdentity}
      onSealIdentity={handleSealIdentity}
      onCountFinished={handleCountFinished}
      currentUserId={currentUserId}
      canReassignCount={canReassignRecount}
      canManageRecount={canManageRecount}
      pendingCountTaskId={searchParams.get('countTaskId')}
      correctionScopeLocations={searchParams.get('correctionBins')?.split(',').filter(Boolean)}
      // GH-1188 — URL count-focus intent; the module holds its ordinary body
      // only while this task is still resolving.
      countFocusRequested={searchParams.get('warehouseFocus') === 'count'}
      // #1164 / WAREHOUSE-FOCUS-SHELL — opening an Opening Inventory task
      // begins its protected task session at the Brief; claim/start changes
      // task ownership/phase, not shell ownership. Ordinary cycle recounts
      // keep the plain countTaskId entry, and an id that does not resolve
      // here never invents protected focus.
      onCountSessionEnter={(id) => {
        // SF-L2.8 UX-11: a previous count's success notice never outlives the next session.
        setFinishedCountLabel(null);
        const entered = recountTasks.find(
          (task: { recount_task_id: string; purpose?: string | null }) =>
            task.recount_task_id === id
        );
        const scopeParam = searchParams.get('correctionBins');
        setSearchParams(
          entered?.purpose === 'opening_inventory'
            ? {
                countTaskId: id,
                warehouseFocus: 'count',
                ...(scopeParam ? { correctionBins: scopeParam } : {}),
              }
            : { countTaskId: id },
          { replace: true }
        );
      }}
      onCountSessionFocusChange={(taskId, focused) => {
        // #1164 — idempotent: the WMS fail-open path may report the same
        // unfocused state repeatedly; only a real change touches the URL.
        if (
          searchParams.get('countTaskId') === taskId &&
          (searchParams.get('warehouseFocus') === 'count') === focused
        ) {
          return;
        }
        const scopeParam = searchParams.get('correctionBins');
        setSearchParams(
          focused
            ? {
                countTaskId: taskId,
                warehouseFocus: 'count',
                ...(scopeParam ? { correctionBins: scopeParam } : {}),
              }
            : { countTaskId: taskId },
          { replace: true }
        );
      }}
      onSetupBinsClick={handleSetupBinsClick}
      onCreateReceiveJob={handleCreateReceiveJob}
      onFetchReceiveJob={handleFetchReceiveJob}
      onFetchReceiveReconciliation={handleFetchReceiveReconciliation}
      onSaveReceiveReconciliationDraft={handleSaveReceiveReconciliationDraft}
      onFinalizeReceiveReconciliation={handleFinalizeReceiveReconciliation}
      onClaimReceiveJob={handleClaimReceiveJob}
      onInspectReceiveLine={handleInspectReceiveLine}
      onPersistReceiveLineProgress={handlePersistReceiveLineProgress}
      onConfirmReceiveLineCount={handleConfirmReceiveLineCount}
      onRecountReceiveLine={handleRecountReceiveLine}
      onReportReceiveException={handleReportReceiveException}
      onApproveOverDelivery={handleApproveOverDelivery}
      onCloseReceiveJob={handleCloseReceiveJob}
      // WAREHOUSE-FOCUS-SHELL-01A — ReceiveSessionPage reports focused
      // (sessionPhase !== 'brief') for the exact job it's showing.
      // receiveJobId is never removed here — only explicit session exit
      // (onSessionExit above) clears it — so refresh recovery is preserved
      // in both the focused and unfocused state.
      onReceiveSessionFocusChange={(jobId, focused) =>
        setSearchParams(
          focused
            ? { receiveJobId: jobId, warehouseFocus: 'receive' }
            : { receiveJobId: jobId },
          { replace: true }
        )
      }
      onClaimBatch={handleClaimBatch}
      // SF-PICK-ASSIGN-01: advisory gate only — wms:pick:assign (LOCKED) decides.
      canAssignPick={userRole === 'owner' || userRole === 'admin'}
      onAssignPickBatch={handleAssignPickBatch}
      onFetchPickAssignees={handleFetchCountingAssignees}
      onAcknowledgePickCustody={handleAcknowledgePickCustody}
      onReadPendingPick={batchId => readPendingPick(Number(user?.shop_id), Number(currentUserId), batchId)}
      onClearPendingPick={(batchId, receipt) => {
        const pending = readPendingPick(Number(user?.shop_id), Number(currentUserId), batchId);
        if (!pending || !matchesPickReceipt(pending, receipt, batchId, currentUserId ?? undefined)) throw new Error('Pick confirmation remains pending.');
        clearPendingPick(pending);
      }}
      onRevalidatePickOwnership={handleRevalidatePickOwnership}
      onResumePickSession={handleResumePickSession}
      onFetchLineItems={handleFetchLineItems}
      onResolveBarcode={handleResolveBarcode}
      onConfirmScan={handleConfirmScan}
      onVerifyPickLocation={handleVerifyPickLocation}
      onReportException={handleReportException}
      onCreateProblemTask={handleCreateProblemTask}
      onPickComplete={handlePickComplete}
      onFetchPackQueue={packApi.queue}
      onTakeOverPackOrder={packApi.takeover}
      onAuthorizePackTakeover={packApi.authorize}
      onAcknowledgePackCustody={packApi.acknowledge}
      onReleasePackOrder={packApi.release}
      canAssignPack={userRole === 'owner' || userRole === 'admin'}
      onFetchPackAssignees={handleFetchCountingAssignees}
      onFetchPackOrders={handleFetchPackOrders}
      onConfirmPackScan={handleConfirmPackScan}
      onReportPackException={handleReportPackException}
      packShopId={Number(user?.shop_id)}
      onReadPackRecovery={packApi.recovery}
      onRegisterPackOutbound={handleRegisterPackOutbound}
      onPrintLabel={handlePrintLabel}
      onRecordParcelMeasurement={handleRecordParcelMeasurement}
      onOpenLabel={handleOpenStoredLabel}
      onAttachExternalLabel={handleAttachExternalLabel}
      onConfirmHandover={handleConfirmHandover}
      labelPurchasingEnabled={labelPurchasingEnabled}
      onPrintInvoice={handlePrintInvoice}
      onFetchPackedOrders={handleFetchPackedOrders}
      onFetchLabelStatus={handleFetchLabelStatus}
      onGeneratePackedLabel={handleGeneratePackedLabel}
      onReconcilePackedLabel={handleReconcilePackedLabel}
      onOpenCarrierSettings={handleOpenCarrierSettings}
      onPackFreeScan={handlePackFreeScan}
      onOperationsScanResolve={handleOperationsScanResolve}
      onScanInfoLookup={handleScanInfoLookup}
      onQuickScanIdentify={handleQuickScanIdentify}
      renderScanEntity={renderCanonicalScanEntity}
      scanInfoScopeKey={`${user?.shop_id}:${currentUserId}:${problemAuthGeneration}`}
      isScanInfoContextCurrent={() => problemHostMounted.current && problemScopeRef.current.key === problemScopeKey && getSessionGeneration() === problemAuthGeneration}
      operationsShell={operationsShell}
      onPrintUnitLabels={handlePrintUnitLabels}
      onPrintProductCode={handlePrintProductCode}
      onConfirmProductCode={handleConfirmProductCode}
      onConfirmUnitLabelsPrinted={handleConfirmUnitLabelsPrinted}
      onResolveReceiveProblemBin={handleResolveReceiveProblemBin}
      onPlaceReceiveHeldUnit={handlePlaceReceiveHeldUnit}
      onPackComplete={handlePackComplete}
      onConfirmShipment={handleConfirmShipment}
      onRaisePackDecision={handleRaisePackDecision}
      onPollPackDecision={handlePollPackDecision}
      onRefresh={refetch}
      onSessionExit={() => setSearchParams({}, { replace: true })}
      gridLocations={gridData?.locations}
      pendingReceiveSession={pendingReceiveSession}
      pendingStowTaskId={searchParams.get('stowTaskId')}
      pendingStowStep={searchParams.get('stowStep') === 'location' ? 'location' : null}
      pendingReturnJobId={searchParams.get('returnJobId')}
      pendingHandoverOrderId={searchParams.get('handoverOrderId')}
      pendingHandoverParcelId={searchParams.get('handoverParcelId')}
      // WAREHOUSE-FOCUS-SHELL-01A — opening a task writes stowTaskId ONLY.
      // No warehouseFocus here: the Brief is pre-execution and keeps the
      // normal application shell.
      onStowSessionEnter={(id) => setSearchParams({ stowTaskId: id }, { replace: true })}
      // Any actual execution transition (reported via onActiveTaskChange in
      // StowSessionPage, forwarded here as onStowSessionStepChange) adds
      // warehouseFocus=stow so AppLayout hides topnav+sidenav. Fires on
      // every step change — including the transition INTO execution, a
      // same-task phase change, and Task A -> Task B auto-advance — so
      // focus stays continuous exactly as long as an execution phase is
      // reported, without introducing any state beyond the URL.
      onStowSessionStepChange={(id, step) =>
        setSearchParams(
          step === 'location'
            ? { stowTaskId: id, stowStep: 'location', warehouseFocus: 'stow' }
            : { stowTaskId: id, warehouseFocus: 'stow' },
          { replace: true }
        )
      }
      pendingPickBatchId={searchParams.get('batchId')}
      // WAREHOUSE-SESSION-FOCUS-02A — Pick is focused from its Brief onward:
      // entering (or restoring) a Pick session always lands on the canonical
      // focused URL and never strips warehouseFocus=pick. Only onSessionExit
      // clears batchId + focus together.
      onPickSessionEnter={(id) =>
        setSearchParams({ batchId: id, warehouseFocus: 'pick' }, { replace: true })
      }
      pendingPackBatchId={searchParams.get('packBatchId')}
      pendingPackOrderId={searchParams.get('packOrderId')}
      onOpenPackOrder={handleOpenPackOrder}
      onNextPackParcel={packApi.nextParcel}
      onSetPackParcelPackaging={packApi.setParcelPackaging}
      onLoadPackagingProfiles={packApi.packagingProfiles}
      onPackOrderEnter={(batchId, orderId) => setSearchParams({ packBatchId: batchId, packOrderId: orderId }, { replace: true })}
      // Entry and automatic completion both land here. Replacing the query drops the order resume target.
      onPackSessionEnter={(id) => setSearchParams({ packBatchId: id }, { replace: true })}
      isOnline={isOnline}
      queuedCount={queuedCount}
      stowTasks={stowTasks}
      onClaimStowTask={handleClaimStowTask}
      onConfirmStow={handleConfirmStow}
      countedStow={countedStow}
      onQuarantineStow={quarantineStowUnit}
      physicalPresence={freeScanAuthorities?.physicalPresence}
      problemBinRecovery={freeScanAuthorities?.problemBinRecovery}
      freeStowRecovery={freeScanAuthorities?.freeStowRecovery}
      onResolveProblemBin={resolveProblemBin}
      onFetchStowTasks={handleFetchStowTasks}
      onFetchStowPlacements={handleFetchStowPlacements}
      onResolveLocation={handleResolveLocation}
      onAssignStowLocation={handleAssignStowLocation}
      canAssignStow={canAssignStow}
      onFetchStowAssignees={handleFetchCountingAssignees}
      onAssignStowTask={handleAssignStowTask}
      onFetchReturnJob={fetchReturnJob}
      onAddReturnLine={addReturnLine}
      onProcessReturnLine={processReturnLine}
      onCompleteReturnJob={completeReturnJob}
      openingInventory={openingInventory}
      canApproveOpeningInventoryCutover={canApproveOpeningInventoryCutover}
      openingInventoryCutoverSubmitting={openingCutoverSubmitting}
      openingInventoryCutoverError={openingCutoverError}
      onApproveOpeningInventoryCutover={handleApproveOpeningInventoryCutover}
      onCorrectOpeningInventoryBin={handleCorrectOpeningInventoryBin}
      onRefreshOpeningInventory={fetchOpeningInventory}
    />
   <UpgradePrompt
      requiredTier="core"
      mode="modal"
      featureName="Reconcile inventory"
      open={recountUpgradeOpen}
      onClose={() => setRecountUpgradeOpen(false)}
    />
   {/* S4-4D F3 — onboarding is deferred while a Receive session is active
       (?receiveJobId stays until explicit exit) so the fixed prompt never
       covers label acknowledgement, scanning, custody or Close. Printing and
       its browser fallback are unaffected; the prompt shows once they leave. */}
   { showQzPrompt && !requestedReceiveJobId && (
    <QzTrayOnboardingPrompt
      onDismiss={() => {
        dismissQzPrompt();
        setShowQzPrompt(false);
      }}
    />
   )}
    {/* WMS-OPS-MODAL-PARITY-01 — canonical EntityDetailModal shell (top-right X,
        no footer); body states, rows and backend order unchanged. */}
    <EntityDetailModal
      entityId={historyOpen ? 'wms-operations-history' : null}
      title="History"
      onClose={() => setHistoryOpen(false)}
      maxWidth="md"
    >
      {historyQuery.isError && !historyQuery.data ? (
        <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>History unavailable.</Typography>
      ) : !historyQuery.data ? (
        <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>Loading history…</Typography>
      ) : historyRows.length === 0 ? (
        <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>Nothing verified resolved yet.</Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.25 }}>
          {historyRows.map((row) => (
            <Box component="li" key={row.id} data-surface="raised" sx={MODAL_LIST_ITEM_SX}>
              <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>
                <Typography sx={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
                  {row.label}
                </Typography>
                {row.meta && (
                  <Typography sx={{ flexShrink: 0, fontSize: 11.5, color: 'var(--ink-4)', fontVariantNumeric: 'tabular-nums' }}>
                    {row.meta}
                  </Typography>
                )}
              </Box>
              {row.subtitle && (
                <Typography sx={{ mt: 0.25, fontSize: 12, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
                  {row.subtitle}
                </Typography>
              )}
            </Box>
          ))}
        </Box>
      )}
    </EntityDetailModal>
    <EntityDetailModal
      entityId={attentionModalOpen ? 'wms-needs-attention' : null}
      title="Needs attention"
      onClose={() => setAttentionModalOpen(false)}
      maxWidth="md"
    >
      <Box component="ul" role="list" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.25 }}>
        {attentionNowRows.map((row) => (
          <Box component="li" role="listitem" key={row.id} data-surface="raised" sx={{ ...MODAL_LIST_ITEM_SX, display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <Typography sx={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
              {row.label}
            </Typography>
            {row.action && (
              <Button
                size="small"
                onClick={() => handleNeedsAttentionAction(row.id)}
                sx={{ flexShrink: 0, color: 'var(--accent-text)', fontWeight: 500, textTransform: 'none' }}
              >
                {row.action.label} <span aria-hidden="true">→</span>
              </Button>
            )}
          </Box>
        ))}
      </Box>
    </EntityDetailModal>
   </>
  );
}
