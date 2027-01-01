import { orderReference } from '@lasyncro/shared';
import type { PendingSettlement } from '../problemBinResolutionRecovery.js';
import { Alert, Button, Typography } from '@mui/material';
import ProblemBinResolutionScanFlow from '../components/ProblemBinResolutionScanFlow.js';
import type { CustodyItem, SettlementRecovery } from '../problemBinResolutionRecovery.js';
// modules/problem-center/src/ui/pages/ProblemCenterModuleFT2.tsx
//
// PROBLEM CENTER V2 — FT2 EXCEPTION WORKSPACE (S4-5 I5)
// Queue (58) / detail (42) workspace for pick, pack, stow, receive and
// returns exceptions.
//
// DESIGN CONTRACT:
// - Approved V2 composition: header filters, three operational indicators,
//   independently scrolling queue and detail panels. At desktop widths the
//   workspace fills its AppLayout content area; the document never scrolls.
// - Tokens only (themes/tokens.ts). CTA: var(--accent) + var(--accent-ink).
// - No optimistic state. Every decision is submitted to the backend, which
//   stays authoritative for eligibility and role; the queue then refetches.
// - Only actions the backend supports are offered (problemCenterModel.ts).
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent, type ReactNode,
} from 'react';
import { Box, useMediaQuery } from '@mui/material';
import { ArrowRight, Check } from 'lucide-react';
import { ActionButton, FilterChipGroup, ListSearchField, ModuleErrorBoundary, ModuleLoadingSkeleton } from '@lasyncro/shared/ui';
import {
  PACK_PROBLEM_LABEL,
  STAGES,
  STATE_LABEL,
  actionErrorMessage,
  countableReview,
  buildQueue,
  filterAndSort,
  fmtAge,
  isReceiveUnitTask,
  lineName,
  packOrderRef,
  resolutionLabel,
  reviewWithoutBins,
  shippingOrderLabel,
  type Bucket,
  type PackCycle,
  type Filters,
  type ItemAction,
  type PackDecisionCopy,
  type PackDecisionItem,
  type ProblemTask,
  type QueueItem,
  type RecoverySync,
  type ShippingProblem,
  type StageKey,
  type StatusFilter,
} from './problemCenterModel.js';
import { CARD_RADIUS, PAGE_FRAME, PAGE_TITLE } from '@lasyncro/shared/ui/pageFrame';

export type { ProblemTask, PackDecisionItem, PackDecisionCopy, RecoverySync, PackCycle, PackCycleLine, PackCycleRegistration, ShippingProblem } from './problemCenterModel.js';
export { lineName, packOrderRef, PACK_PROBLEM_LABEL } from './problemCenterModel.js';
export { ActionButton };

/** Host-rendered Pack cycle journey: body in the detail scroll, footer in the action bar. */
export type PackCycleDetailParts = { body: ReactNode; footer?: ReactNode };

export type ProblemCenterData = {
  tasks: ProblemTask[];
  custody?: CustodyItem[];
  total_unresolved: number;
  /** SAFETY-015 shop-scoped recovery eligibility (absent on older responses). */
  recovery_sync?: RecoverySync | null;
} | null;

export type ProblemCenterModuleFT2Props = {
  viewState?: { filters: Filters; selectedKey: string | null };
  onViewStateChange?: (state: { filters: Filters; selectedKey: string | null }) => void;
  data: ProblemCenterData;
  settlementRecovery?: SettlementRecovery;
  settlementSuspended?: boolean;
  isLoading: boolean;
  isError: boolean;
  /** A background refetch is in flight (data stays on screen). */
  isRefreshing?: boolean;
  /** Epoch ms of the last successful load — drives the stale notice. */
  updatedAt?: number;
  onResolve: (taskId: string, action: string, note: string) => Promise<unknown>;
  onRefresh: () => unknown;
  onStartShortageRecovery?: (taskId: string) => Promise<string>;
  /**
   * GH-1222: advisory presentation gate for management decisions. Omitted
   * means hidden (fail closed). Not a security boundary — the backend's
   * requireAction('wms:problem:resolve') remains authoritative.
   */
  canResolve?: boolean;
  /**
   * Owner/admin loss decisions (Discard, Write off). Omitted means hidden (fail
   * closed). Advisory only — the backend's 403 ACTION_FORBIDDEN is authoritative.
   */
  canDecideLoss?: boolean;
  currentUserId?: number | null;
  /** Pending pack decision requests (owner/admin only — never fetched for operators). */
  packDecisions?: PackDecisionItem[];
  onPackDecision?: (requestId: string, status: 'approved' | 'rejected', note: string) => Promise<unknown>;
  /** GH-1086 contractual pack decision copy, owned by the host page. */
  packDecisionCopy?: PackDecisionCopy;
  /** Navigate to the actual Stow task (/wms?stowTaskId=<id>). */
  onOpenStowTask?: (stowTaskId: string) => void;
  /** D6: start or reopen the count that settles a stock review, and go to it. Owner/admin only; omitted means hidden. */
  onCountReview?: (reviewId: string) => Promise<void>;
  /**
   * SF-PACK-PROBLEM-CENTER-UNIFICATION-001: outstanding Pack exception cycles.
   * Each is ONE queue entry; the tasks it claims are folded into it.
   */
  packCycles?: PackCycle[];
  /** Host-owned journey for the selected cycle (the module stays transport-agnostic). */
  renderPackCycleDetail?: (cycle: PackCycle) => PackCycleDetailParts;
  /** A host operation is in flight: keep the current selection. */
  selectionLocked?: boolean;
  /**
   * SF-S8-FIND-REPLACEMENT-001 — a deep link asked for one specific queue
   * entry (e.g. the global Replacement Finder entry resolving a scan to its
   * exception). Honoured once, only while that entry is selectable; the host
   * is told when it has been consumed so the URL can be cleaned up.
   */
  requestedKey?: string | null;
  /** D4-C — a link to the resolved list opens on it. */
  initialStatus?: 'open' | 'resolved';
  onRequestedKeyConsumed?: () => void;
  /** SF-PACK-UX-1337 (C): optional shortcut from the resolution notice into Pack (never required). */
  onReturnToPack?: (batchId: string) => void;
  // ── SF-SHIP-S6: shipping exceptions in the one canonical queue ──
  /** GET /wms/problem-center/shipping items. Absent = not loaded yet. */
  shippingProblems?: ShippingProblem[];
  /** The shipping endpoint's own can_resolve (wms:writeback:resolve). */
  canResolveShipping?: boolean;
  /** The shipping read failed and produced no list — never shown as "nothing wrong". */
  shippingIsError?: boolean;
  /** A shipping retry is in flight. */
  shippingIsFetching?: boolean;
  /** Retry the shipping read only (the projection is refreshed by onRefresh). */
  onRetryShipping?: () => void;
  /**
   * Existing writeback resolution (POST /wms/orders/:id/shopify-writeback/:attemptId/resolve).
   * Resolves to the operator notice for the outcome the host received.
   */
  onResolveShipping?: (problem: ShippingProblem, action: 'authorize_resend' | 'reconcile' | 'acknowledge', note: string) => Promise<string | void>;
  /** Open the existing surface that resolves the condition. */
  onOpenShipping?: (target: 'handover' | 'outbound', problem: ShippingProblem) => void;
};

const TONE: Record<Bucket, { bg: string; fg: string; border: string }> = {
  decision: { bg: 'var(--accent-ghost)', fg: 'var(--accent-text)', border: 'var(--accent-border)' },
  awaiting: { bg: 'transparent', fg: 'var(--ink-2)', border: 'var(--rule-2)' },
  progress: { bg: 'var(--bg-2)', fg: 'var(--ink-2)', border: 'var(--rule)' },
  resolved: { bg: 'var(--confirm-ghost)', fg: 'var(--confirm-ink)', border: 'var(--confirm-border)' },
};

const INDICATORS: { key: Exclude<Bucket, 'resolved'>; label: string; dot: string }[] = [
  { key: 'decision', label: 'Needs decision', dot: 'var(--accent)' },
  { key: 'awaiting', label: 'Awaiting action', dot: 'var(--ink-2)' },
  { key: 'progress', label: 'In progress', dot: 'var(--ink-4)' },
];

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'open', label: 'All open' },
  { value: 'decision', label: 'Needs decision' },
  { value: 'awaiting', label: 'Awaiting action' },
  { value: 'progress', label: 'In progress' },
  { value: 'resolved', label: 'Completed' },
];

/** Stage chips: every stage the queue can hold, Shipping included. */
const STAGE_OPTIONS: { key: 'all' | StageKey; label: string }[] = [
  { key: 'all', label: 'All stages' },
  ...STAGES.map((s) => ({ key: s.key as 'all' | StageKey, label: s.label })),
];
const STATUS_CHIP_OPTIONS: { key: StatusFilter; label: string }[] =
  STATUS_OPTIONS.map((o) => ({ key: o.value, label: o.label }));

const EMPTY_FILTERS: Filters = { q: '', stage: 'all', status: 'open', mine: false };
const FOCUS_RING = { outline: '2px solid var(--accent)', outlineOffset: '2px' };
const EYEBROW = { fontSize: 11, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' } as const;
const CONTROL = {
  height: 36, borderRadius: '8px', border: '1px solid var(--rule-2)', bgcolor: 'var(--surface)',
  color: 'var(--ink-2)', fontFamily: 'inherit', fontSize: 13, fontWeight: 500, outline: 'none',
  boxSizing: 'border-box', '&:focus-visible': FOCUS_RING,
} as const;
const VISUALLY_HIDDEN = {
  position: 'absolute', top: 0, left: 0, width: '1px', height: '1px', p: 0, m: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
} as const;
const STALE_AGE_MS = 8 * 3_600_000;

const shortId = (id: string) => id.slice(0, 8).toUpperCase();
const sameAction = (a: ItemAction, b: ItemAction) => {
  if (a.kind === 'resolve' && b.kind === 'resolve') return a.action === b.action;
  if (a.kind === 'pack_decision' && b.kind === 'pack_decision') return a.status === b.status;
  if (a.kind === 'open_stow' && b.kind === 'open_stow') return a.stowTaskId === b.stowTaskId;
  if (a.kind === 'count_bins' && b.kind === 'count_bins') return a.reviewId === b.reviewId;
  if (a.kind === 'shipping_resolve' && b.kind === 'shipping_resolve') return a.action === b.action;
  if (a.kind === 'shipping_open' && b.kind === 'shipping_open') return a.target === b.target;
  return false;
};

const memberStatus = (m: QueueItem) =>
  m.bucket === 'resolved' ? 'Settled' : m.state === 'investigating' ? 'Investigating' : m.state === 'transferred' ? 'With count' : 'Open';

function StateChip({ item }: { item: QueueItem }) {
  const tone = TONE[item.bucket];
  return (
    <Box component="span" sx={{
      flex: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px', px: '9px', py: '2px',
      borderRadius: '100px', border: `1px solid ${tone.border}`, bgcolor: tone.bg, color: tone.fg,
      fontSize: 11, fontWeight: 500, lineHeight: 1.5, whiteSpace: 'nowrap',
    }}>
      <Box component="span" aria-hidden sx={{ width: 5, height: 5, borderRadius: '50%', bgcolor: 'currentColor' }} />
      {STATE_LABEL[item.state]}
    </Box>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={EYEBROW}>{label}</Box>
      {children}
    </Box>
  );
}

function whatHappened(item: QueueItem): string {
  // Shipping: the server owns the operator copy for each condition.
  if (item.shipping) return item.shipping.message;
  if (item.cycle) {
    const c = item.cycle;
    const problems = c.lines.map((l) => `${(PACK_PROBLEM_LABEL[l.exception_type] ?? item.type).toLowerCase()} (${lineName(l)})`).join(', ');
    if (c.cancelled) return `Order ${packOrderRef(c)} was cancelled while Pack was blocked by ${problems}. Recover the set-aside item separately.`;
    return `The packer reported ${problems} on order ${packOrderRef(c)}. Pack stays blocked until this is resolved.`;
  }
  if (item.decision) {
    const d = item.decision;
    return `The packer raised a ${item.type.toLowerCase()} decision on order ${d.order_ref} (batch ${d.batch_ref}) and is waiting for an owner or admin.`;
  }
  const t = item.task!;
  if (isReceiveUnitTask(t)) {
    return `${item.type} reported at Receive. One unit was held and placed in ${t.problem_bin_location ?? 'a problem bin'}. A held unit is not sellable inventory until a confirmed recovery Stow.`;
  }
  const units = `${t.quantity} unit${t.quantity === 1 ? '' : 's'}`;
  if (countableReview(t)) return `Shopify reported a shipment change for ${units}. LaSyncro can’t tell which stock it affects, so the bins need a count.`;
  // A review's label field holds its internal reference, not a label on an item.
  if (t.review_id) return `Shopify reported a shipment change for ${units}, and LaSyncro can’t match it to stock.`;
  return `${units} reported at ${item.stageLabel}: ${item.type.toLowerCase()}.${t.prob_label ? ` Labelled ${t.prob_label}.` : ''}`;
}

/** Why a held Receive unit has no recovery decision, from projected facts only. */
function receiveBlockReason(t: ProblemTask): string | null {
  if (!isReceiveUnitTask(t)) return null;
  if (t.unit_status && t.unit_status !== 'held') return `The unit is ${t.unit_status.replace(/_/g, ' ')}, not held — recovery is not available.`;
  if (t.receive_custody_verified !== true) return 'The unit\'s problem-bin placement is not verified, so recovery cannot be approved yet.';
  if (t.receive_job_status !== 'closed') return 'The originating Receive status could not be confirmed, so no recovery decision is offered. Refresh, or check the Receive job.';
  return 'This classification is not recoverable. Investigate on the floor.';
}

function facts(item: QueueItem): { k: string; v: string }[] {
  if (item.shipping) {
    const p = item.shipping;
    return [
      { k: 'Order', v: orderReference(p.external_order_name, p.external_order_id, p.lasyncro_order_id) },
      { k: 'Stage', v: 'Shipping' },
      { k: 'Problem', v: item.type },
      { k: 'Attempt', v: p.attempt_id ? shortId(p.attempt_id) : '—' },
    ];
  }
  if (item.cycle) {
    const c = item.cycle;
    const regs = c.outbound_registrations ?? [];
    const units = [...new Set([...regs.map((r) => r.lasyncro_unit_id), ...c.lines.flatMap((l) => l.defect_units ?? [])])];
    const required = c.lines.reduce((n, l) => n + (l.replacement_required ?? 0), 0);
    return [
      { k: 'Order', v: packOrderRef(c) },
      { k: 'Problem', v: `${item.type} · ${required || item.qty} unit${(required || item.qty) === 1 ? '' : 's'}` },
      { k: 'Item', v: units.length > 0 ? units.join(', ') : 'Not set aside' },
      { k: 'Problem Bin', v: regs.length > 0 ? [...new Set(regs.map((r) => r.problem_bin_location))].join(', ') : '—' },
    ];
  }
  if (item.decision) {
    return [
      { k: 'Order', v: item.decision.order_ref },
      { k: 'Batch', v: item.decision.batch_ref },
      { k: 'Stage', v: 'Pack' },
      { k: 'SKU', v: item.sku ?? '—' },
    ];
  }
  const t = item.task!;
  if (isReceiveUnitTask(t)) {
    const destination = t.recovery_stow_location_code
      ?? (item.state === 'awaiting_stow' || item.state === 'stow_in_progress' ? 'Chosen at Stow scan' : '—');
    return [
      { k: 'Now at', v: item.location ?? '—' },
      { k: 'Destination', v: destination },
      { k: 'Unit (LSU)', v: t.lasyncro_unit_id! },
      { k: 'Stow task', v: t.recovery_stow_task_id ? shortId(t.recovery_stow_task_id) : '—' },
    ];
  }
  return [
    { k: 'Now at', v: item.location ?? '—' },
    { k: 'Stage', v: item.stageLabel },
    { k: 'Problem label', v: (t.review_id ? null : t.prob_label) ?? '—' },
    { k: 'Qty', v: String(t.quantity) },
  ];
}

function timeline(item: QueueItem, now: number): { text: string; t: string }[] {
  if (item.shipping) return [{ text: `Detected at Shipping · ${item.type}`, t: `${fmtAge(item.createdAt, now)} ago` }];
  if (item.cycle) return [{ text: `Reported at Pack · ${item.type}`, t: `${fmtAge(item.createdAt, now)} ago` }];
  if (item.decision) return [{ text: `Decision requested · ${item.type}`, t: `${fmtAge(item.createdAt, now)} ago` }];
  const t = item.task!;
  const events: { text: string; at: string }[] = [{ text: `Reported at ${item.stageLabel} · ${item.type}`, at: t.created_at }];
  if (t.recovery_stow_created_at) events.push({ text: 'Recovery approved · Stow task created', at: t.recovery_stow_created_at });
  if (t.resolved_at) {
    events.push({
      text: item.state === 'recovered'
        ? `Stow confirmed · +1 credited at ${t.recovery_stow_location_code ?? 'storage'}`
        : item.state === 'transferred' ? STATE_LABEL.transferred : resolutionLabel(t.resolution_action),
      at: t.resolved_at,
    });
  }
  return events
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .map((e) => ({ text: e.text, t: `${fmtAge(e.at, now)} ago` }));
}

function ProblemCenterModuleFT2Inner({
  data, settlementRecovery, settlementSuspended=false, isLoading, isError, isRefreshing = false, updatedAt, onResolve, onRefresh, canResolve = false, canDecideLoss = false,
  currentUserId = null, packDecisions, onPackDecision, packDecisionCopy, onOpenStowTask, onCountReview,
  packCycles, renderPackCycleDetail, selectionLocked = false, onStartShortageRecovery, onReturnToPack,
  requestedKey = null, onRequestedKeyConsumed, initialStatus = 'open',
  viewState, onViewStateChange,
  shippingProblems, canResolveShipping = false, shippingIsError = false, shippingIsFetching = false,
  onRetryShipping, onResolveShipping, onOpenShipping,
}: ProblemCenterModuleFT2Props) {
  const [custodySelection,setCustodySelection] = useState<CustodyItem|null>(null);
  const currentCustodySelection=data?.custody?.find(item=>item.kind===custodySelection?.kind&&item.id===custodySelection?.id&&item.lasyncro_unit_id===custodySelection?.lasyncro_unit_id&&item.problem_bin_location===custodySelection?.problem_bin_location)??null;
  const split = useMediaQuery('(min-width:900px)', { noSsr: true });
  const [filters, setFilters] = useState<Filters>({ ...EMPTY_FILTERS, status: initialStatus });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const restoredView = useRef<typeof viewState>(undefined);
  useEffect(() => {
    if (!viewState || restoredView.current === viewState) return;
    restoredView.current = viewState;
    setFilters(viewState.filters);
    setSelectedKey(viewState.selectedKey);
  }, [viewState]);
  useEffect(() => { onViewStateChange?.({ filters, selectedKey }); }, [filters, selectedKey, onViewStateChange]);
  const [confirm, setConfirm] = useState<{ key: string; action: ItemAction } | null>(null);
  const [note, setNote] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Per-item outcome copy from a completed action (shipping reconcile/acknowledge). */
  const [notices, setNotices] = useState<Record<string, string>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [custodyPending,setCustodyPending]=useState(false),[custodyRecoveryError,setCustodyRecoveryError]=useState(''),[custodyRecoveryBusy,setCustodyRecoveryBusy]=useState(false);
  const custodyRecoveryContext=useRef(settlementRecovery);custodyRecoveryContext.current=settlementRecovery;
  const custodyRecoveryGuard=useRef(false);
  const automaticCustodyRecovery=Boolean(settlementRecovery?.resolve);
  const hasCustodySelection=Boolean(currentCustodySelection&&canResolve);
  const [custodyRecoveryNotice,setCustodyRecoveryNotice]=useState('');
  useEffect(()=>{
    if(automaticCustodyRecovery)return;
    const refresh=()=>{try{setCustodyPending(canResolve&&!!settlementRecovery?.read());}catch{setCustodyPending(true);setCustodyRecoveryError('Browser recovery unavailable. Do not repeat settlement.');}};
    refresh();window.addEventListener('storage',refresh);window.addEventListener('focus',refresh);
    return()=>{window.removeEventListener('storage',refresh);window.removeEventListener('focus',refresh);};
  },[settlementRecovery,canResolve,currentCustodySelection,automaticCustodyRecovery]);

  useEffect(()=>{
   const adapter=settlementRecovery;
   const resolve=adapter?.resolve;

   if(!adapter||!resolve||hasCustodySelection)return;

   let active=true;
   let observed:PendingSettlement|null=null;
   let verified:{
    status:'recorded'|'not_committed';
    pending:PendingSettlement;
   }|null=null;

   let completed:string|null=null;

   const current=()=>active&&mounted.current
    &&custodyRecoveryContext.current?.scopeKey===adapter.scopeKey;

   const same=(a:PendingSettlement|null,b:PendingSettlement|null)=>
    JSON.stringify(a)===JSON.stringify(b);

   setCustodyRecoveryNotice('');

   const recover=async()=>{
    if(!current()||custodyRecoveryGuard.current)return;

    let durable:PendingSettlement|null;

    try{
     durable=adapter.read();
    }catch{
     setCustodyPending(true);
     setCustodyRecoveryError('Browser recovery unavailable. Do not repeat settlement.');
     return;
    }

    if(durable&&!same(durable,observed)){
     observed=durable;
     verified=null;
     completed=null;
     setCustodyRecoveryNotice('');
    }

    if(durable&&JSON.stringify(durable)===completed){
     setCustodyPending(false);
     return;
    }

    if(!durable&&!observed&&!verified){
     setCustodyPending(false);
     setCustodyRecoveryError('');
     return;
    }

    setCustodyPending(true);

    if(settlementSuspended)return;

    if(!navigator.onLine){
     setCustodyRecoveryError('Waiting for connection.');
     return;
    }

    custodyRecoveryGuard.current=true;
    setCustodyRecoveryBusy(true);
    setCustodyRecoveryError('Verifying settlement. Do not repeat it.');

    try{
     if(!verified){
      verified=await resolve({
       observed:observed??undefined
      });
     }

     if(!current())return;

     // No paid custody query after Problem Center access is revoked.
     if(canResolve){
      if(!adapter.refreshCustody)
       throw new Error('Current custody could not be verified.');

      await adapter.refreshCustody();
     }

     if(!current())return;

     const remaining=adapter.read();

     if(remaining&&(
      verified.status==='recorded'
      ||!same(remaining,verified.pending)
     )){
      observed=remaining;
      verified=null;
      completed=null;
      return;
     }

     if(verified.status==='recorded'){
      setCustodyRecoveryNotice('Settlement confirmed.');
      observed=null;
      completed=null;
      verified=null;
     }else if(remaining&&same(remaining,verified.pending)){
      completed=JSON.stringify(remaining);
      observed=remaining;

      setCustodyRecoveryNotice(canResolve
       ?'Previous settlement was not recorded. Select current stock to resume.'
       :'Previous settlement was not recorded. Resume when resolution access returns.');
     }else{
      observed=null;
      verified=null;
      completed=null;
      setCustodyRecoveryNotice('Previous settlement was not recorded. Verify current stock.');
     }

     setCustodyPending(false);
     setCustodyRecoveryError('');
    }catch{
     if(current()){
      setCustodyPending(true);
      setCustodyRecoveryError('Settlement confirmation remains pending. Do not repeat it.');
     }
    }finally{
     custodyRecoveryGuard.current=false;
     if(mounted.current)setCustodyRecoveryBusy(false);
    }
   };

   const probe=()=>{void recover();};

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
  },[settlementRecovery,canResolve,hasCustodySelection,settlementSuspended]);

  const checkCustodyOutcome=async()=>{
    if(!settlementRecovery||settlementSuspended||custodyRecoveryGuard.current)return;
    const recovery=settlementRecovery;custodyRecoveryGuard.current=true;setCustodyRecoveryBusy(true);setCustodyRecoveryError('');
    try{await recovery.check();if(mounted.current&&custodyRecoveryContext.current===recovery){setCustodyPending(!!recovery.read());onRefresh();}}
    catch(e:unknown){if(mounted.current&&custodyRecoveryContext.current===recovery)setCustodyRecoveryError(e instanceof Error?e.message:'Settlement remains unresolved.');}
    finally{custodyRecoveryGuard.current=false;if(mounted.current)setCustodyRecoveryBusy(false);}
  };
  const now = Date.now();

  const hasData = data != null;
  // The queue exists only once the Problem Center projection has loaded. Pack
  // decisions load independently and join it then — never before, so loading
  // and error states cannot select or offer an item the queue does not show.
  const allItems = useMemo(() => {
    if (data == null) return [];
    const opts = {
      canResolve, canDecideLoss, currentUserId,
      canStartShortageRecovery: !!onStartShortageRecovery,
      recoverySync: data.recovery_sync ?? null,
      canResolveShipping: canResolveShipping && !!onResolveShipping,
      canCountReviews: !!onCountReview,
    };
    // One entry per Pack cycle; only the tasks a cycle claims are folded into it.
    // Shipping exceptions join the same queue; they are never folded into anything.
    return buildQueue(data.tasks, packCycles ?? [], packDecisions ?? [], opts, packDecisionCopy, shippingProblems ?? []);
  }, [data, packCycles, packDecisions, packDecisionCopy, canResolve, canDecideLoss, currentUserId, onStartShortageRecovery,
    shippingProblems, canResolveShipping, onResolveShipping, onCountReview]);

  const visible = useMemo(() => filterAndSort(allItems, filters), [allItems, filters]);
  // Actions are submitted only for an item visible in the CURRENT queue.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Select the most urgent exception once data arrives; never silently
  // replace a selection that disappeared (that is the stale notice below).
  // SF-PACK-UX-1337 C01: a task claimed by a cycle resolved HERE is released by buildQueue until the
  // authoritative refresh removes it — it is not an outstanding exception and must never be auto-selected.
  const resolvedClaims = useMemo(() => new Set(allItems
    .filter((i) => i.cycle?.resolved_locally).flatMap((i) => i.cycle!.claimed_problem_task_ids ?? [])), [allItems]);
  const selectable = useCallback((i: QueueItem) =>
    !i.cycle?.resolved_locally && !(i.task && resolvedClaims.has(i.task.problem_task_id)), [resolvedClaims]);
  // A deep-linked entry wins over the default first-selectable pick, but only
  // while it is really present and selectable — a stale link never hijacks the
  // queue, and never suppresses the normal selection.
  const requestedRef = useRef<string | null>(null);
  // D4-B: which obligation of a shared source exception is being worked.
  const [memberKey, setMemberKey] = useState<string | null>(null);
  useEffect(() => {
    if (!requestedKey || requestedRef.current === requestedKey) return;
    const target = visible.find((i) => (i.key === requestedKey || i.members?.some((m) => m.key === requestedKey)) && selectable(i));
    if (!target && (!hasData || (requestedKey.startsWith('shipping:') && shippingProblems === undefined)))
      return; // the targeted source has not loaded yet
    requestedRef.current = requestedKey;
    if (target) { setSelectedKey(target.key); setMemberKey(requestedKey); }
    onRequestedKeyConsumed?.();
  }, [requestedKey, visible, selectable, hasData, shippingProblems, onRequestedKeyConsumed]);

  useEffect(() => {
    if (selectedKey !== null) return;
    if (requestedKey) {
      if (requestedRef.current !== requestedKey) return;
      if (visible.some((i) => (i.key === requestedKey || i.members?.some((m) => m.key === requestedKey)) && selectable(i))) return;
    }
    const first = visible.find(selectable);
    if (first) setSelectedKey(first.key);
  }, [selectedKey, visible, selectable, requestedKey]);

  const selected = selectedKey ? allItems.find((i) => i.key === selectedKey) ?? null : null;
  // A just-resolved Pack cycle (host receipt) stays on screen with its success
  // state and Return to Pack even though the open filter no longer lists it.
  const selectedVisible = selected && (visible.some((i) => i.key === selected.key) || selected.cycle?.resolved_locally) ? selected : null;
  const selectionGone = hasData && selectedKey !== null && selected === null;

  // SF-PACK-UX-1337 (C): a Pack cycle confirmed here moves the operator straight to the next outstanding
  // exception (once per cycle — never a loop); the confirmation stays as a dismissible notice.
  const [resolvedNotice, setResolvedNotice] = useState<{ ref: string; batchId: string } | null>(null);
  const advancedRef = useRef(new Set<string>());
  useEffect(() => {
    const c = selected?.cycle;
    if (!selected || !c?.resolved_locally || advancedRef.current.has(selected.key)) return;
    advancedRef.current.add(selected.key);
    setResolvedNotice({ ref: packOrderRef(c), batchId: c.pick_batch_id });
    const next = visible.find((i) => i.key !== selected.key && selectable(i));
    setSelectedKey(next?.key ?? null);
    setConfirm(null);
    setNote('');
  }, [selected, visible, selectable]);

  const lockedRef = useRef(selectionLocked);
  lockedRef.current = selectionLocked;
  const select = useCallback((key: string) => {
    // A host operation in flight keeps its exception selected (no lost receipt).
    if (lockedRef.current) return;
    setSelectedKey(key);
    setConfirm((c) => (c && c.key !== key ? null : c));
    setNote('');
  }, []);

  const actionInFlight = useRef(false);

  const execute = useCallback(async (item: QueueItem, action: ItemAction) => {
    if (actionInFlight.current) return;
    // Never submit an action that is not offered on a visible item of the CURRENT projection.
    const live = visibleRef.current.flatMap((i) => i.members ?? [i]).find((i) => i.key === item.key);
    if (!live || !live.actions.some((a) => sameAction(a, action))) return;
    if (action.kind === 'open_stow') { onOpenStowTask?.(action.stowTaskId); return; }
    if (action.kind === 'shipping_open') { onOpenShipping?.(action.target, item.shipping!); return; }
    if (action.kind === 'count_bins') {
      if (!onCountReview) return;
      actionInFlight.current = true;
      setPending(item.key);
      setErrors(({ [item.key]: _cleared, ...rest }) => rest);
      try {
        await onCountReview(action.reviewId);
      } catch {
        if (mounted.current) setErrors((e) => ({ ...e, [item.key]: 'The count could not be started. Check that these bins are still active, then try again.' }));
      } finally {
        actionInFlight.current = false;
        if (mounted.current) setPending(null);
      }
      return;
    }
    if (action.kind === 'resolve' && action.unavailable) return;
    if (action.kind === 'shipping_resolve') {
      // The existing writeback resolve endpoint, through the host. Acknowledge
      // must carry what the owner confirmed in Shopify.
      const text = note.trim();
      if (!onResolveShipping || !canResolveShipping) return;
      if (action.noteRequired && text === '') return;
      actionInFlight.current = true;
      setPending(item.key);
      setErrors(({ [item.key]: _cleared, ...rest }) => rest);
      setNotices(({ [item.key]: _old, ...rest }) => rest);
      try {
        const outcome = await onResolveShipping(item.shipping!, action.action, text);
        if (mounted.current) {
          setConfirm(null);
          setNote('');
          if (typeof outcome === 'string' && outcome) setNotices((n) => ({ ...n, [item.key]: outcome }));
        }
      } catch (err) {
        if (mounted.current) setErrors((e) => ({ ...e, [item.key]: actionErrorMessage(err) }));
      } finally {
        try { await onRefresh(); } catch { /* the stale notice reports a failed refresh */ }
        actionInFlight.current = false;
        if (mounted.current) setPending(null);
      }
      return;
    }
    const shortage = action.kind === 'resolve' &&
      action.action === 'start_shortage_recovery';

    if (shortage ? !onStartShortageRecovery : !canResolve) return;

    actionInFlight.current = true;
    setPending(item.key);
    setErrors(({ [item.key]: _cleared, ...rest }) => rest);
    let refreshed = false;
    try {
      if (shortage && onStartShortageRecovery) {
        const cycleId = await onStartShortageRecovery(item.task!.problem_task_id);
        refreshed = true;
        if (mounted.current) {
          setFilters(EMPTY_FILTERS);
          setSelectedKey(`pack-cycle:${cycleId}`);
        }
      } else if (action.kind === 'resolve') await onResolve(item.task!.problem_task_id, action.action, note.trim());
      else await onPackDecision?.(item.decision!.id, action.status, note.trim());
      if (mounted.current) { setConfirm(null); setNote(''); }
    } catch (err) {
      if (mounted.current) setErrors((e) => ({ ...e, [item.key]: actionErrorMessage(err) }));
    } finally {
      if (!refreshed) {
        try { await onRefresh(); } catch { /* the stale notice reports a failed refresh */ }
      }
      actionInFlight.current = false;
      if (mounted.current) setPending(null);
    }
  }, [canResolve, canResolveShipping, note, onCountReview, onOpenShipping, onOpenStowTask, onPackDecision, onRefresh, onResolve,
    onResolveShipping, onStartShortageRecovery]);

  const run = useCallback((item: QueueItem, action: ItemAction) => {
    if (pending) return;
    if (action.kind !== 'open_stow' && action.kind !== 'count_bins' && action.kind !== 'shipping_open' && action.confirm && confirm?.key !== item.key) {
      setConfirm({ key: item.key, action });
      setNote('');
      return;
    }
    void execute(item, action);
  }, [confirm, execute, pending]);

  // ── Queue keyboard navigation (listbox, roving focus) ─────────────────────
  const optionRefs = useRef(new Map<string, HTMLDivElement>());
  const onQueueKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (visible.length === 0) return;
    const idx = Math.max(0, visible.findIndex((i) => i.key === selectedKey));
    let next = idx;
    if (e.key === 'ArrowDown') next = Math.min(visible.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = visible.length - 1;
    else return;
    e.preventDefault();
    const key = visible[next].key;
    select(key);
    optionRefs.current.get(key)?.focus();
  };

  const counts = useMemo(() => {
    const result = {} as Record<Exclude<Bucket, 'resolved'>, { count: number; sub: string }>;
    for (const { key } of INDICATORS) {
      const arr = allItems.filter((i) => i.bucket === key);
      const oldest = arr.reduce<string | null>((o, i) => (!o || new Date(i.createdAt) < new Date(o) ? i.createdAt : o), null);
      result[key] = { count: arr.length, sub: oldest ? `oldest ${fmtAge(oldest, now)}` : 'clear' };
    }
    return result;
  }, [allItems, now]);

  const filtersActive = filters.q.trim() !== '' || filters.stage !== 'all' || filters.status !== 'open' || filters.mine;
  const stale = isError && hasData;

  const keepOpenRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirm) keepOpenRef.current?.focus(); }, [confirm]);
  // A refetch or filter that no longer shows or offers the action under
  // confirmation closes it.
  useEffect(() => {
    if (!confirm || pending) return;
    const live = visible.flatMap((i) => i.members ?? [i]).find((i) => i.key === confirm.key);
    if (!live || !live.actions.some((a) => sameAction(a, confirm.action))) setConfirm(null);
  }, [visible, confirm, pending]);

  // ── Detail panel ──────────────────────────────────────────────────────────
  const renderDetail = (listing: QueueItem) => {
    const item = listing.members
      ? listing.members.find((m) => m.key === memberKey)
        ?? listing.members.find((m) => m.bucket !== 'resolved') ?? listing.members[0]
      : listing;
    const inv = item.inventory;
    const isPending = pending === item.key;
    const error = errors[item.key];
    const confirming = confirm?.key === item.key ? confirm.action : null;
    const requiresNote = confirming?.kind === 'shipping_resolve' && confirming.noteRequired === true;
    const noteLabel = confirming?.kind === 'shipping_resolve' && confirming.noteLabel ? confirming.noteLabel : 'Note (optional)';
    const noteMissing = requiresNote && note.trim() === '';
    const primary = item.actions.find((a) => a.tone === 'primary');
    const others = item.actions.filter((a) => a !== primary);
    const t = item.task;
    const wait =
      primary?.kind === 'resolve' && primary.action === 'start_shortage_recovery'
        ? null
        : (item.state === 'awaiting_stow' || item.state === 'stow_in_progress') && t
        ? `Waiting on an operator to scan ${t.lasyncro_unit_id} into an eligible storage bin. Inventory credits on the confirmed scan, not before.`
        : item.state === 'transferred'
          ? 'The missing stock was handed to a count. This is finished only when that count is committed.'
        : item.state === 'awaiting_receive_close'
          ? 'Recovery decisions become available after the Receive closes. The unit stays held in the problem bin and is not in inventory until then.'
        : t && reviewWithoutBins(t)
          ? 'LaSyncro records this product in no bin, so there is nothing to count yet. Once it has been received and put away, a count that matches closes this problem.'
        : item.awaitingManager
          ? 'An owner or admin decides how this exception is resolved.'
          : item.state === 'investigating'
            ? 'Replacement search is underway. The exception stays open until it is resolved.'
            : item.shipping
              ? 'This exception is derived from current state and clears by itself once the condition is resolved. Nothing is recorded here.'
            : item.state === 'needs_investigation'
              ? (t && receiveBlockReason(t)) ?? 'No verified safe resolution exists for this exception type. Investigate on the floor; it stays open until resolved.'
              : null;
    const notes = t?.resolution_notes ? [t.resolution_notes] : [];
    // Pack cycle: host-owned journey inside the existing shell (never generic actions).
    const host = item.cycle && renderPackCycleDetail ? renderPackCycleDetail(item.cycle) : null;

    return (
      <Box sx={{ minHeight: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
        <Box data-testid="pc-detail-scroll" sx={{ flex: 1, minHeight: split ? 180 : 0, overflowY: split ? 'auto' : 'visible', px: 2.5, py: 2.25, display: 'flex', flexDirection: 'column', gap: 2.25, '& > *': { flexShrink: 0 } }}>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <StateChip item={item} />
              <Box component="span" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                {/* Shipping exceptions have no assignment — show the order, never an invented assignment state. */}
                {fmtAge(item.createdAt, now)} · {item.shipping ? shippingOrderLabel(item.shipping) : item.cycle ? `Order ${packOrderRef(item.cycle)}` : item.mine ? 'Assigned to you' : item.task?.assigned_operator_id ? 'Assigned' : 'Unassigned'}
              </Box>
            </Box>
            <Box component="h2" sx={{ m: 0, fontSize: 20, fontWeight: 600, lineHeight: 1.25, letterSpacing: '-0.01em', color: 'var(--ink)' }}>{item.name}</Box>
            <Box sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
              {[item.sku, item.task ? shortId(item.task.problem_task_id) : null, item.type].filter(Boolean).join(' · ')}
            </Box>
          </Box>

          {listing.members && (
            <Section label={`Same exception · ${listing.members.length} to settle one by one`}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {listing.members.map((m) => (
                  <Box
                    component="button" type="button" key={m.key} aria-pressed={m.key === item.key}
                    onClick={() => { setMemberKey(m.key); setConfirm(null); setNote(''); }}
                    sx={{ ...CONTROL, height: 'auto', minHeight: 34, maxWidth: '100%', px: 1.25, py: 0.5, cursor: 'pointer', textAlign: 'left', overflowWrap: 'anywhere', color: 'var(--ink)', bgcolor: m.key === item.key ? 'var(--bg-2)' : 'transparent', borderColor: m.key === item.key ? 'var(--accent)' : undefined }}
                  >
                    {m.task!.lasyncro_unit_id ?? shortId(m.task!.problem_task_id)} · {memberStatus(m)}
                  </Box>
                ))}
              </Box>
            </Section>
          )}

          {t?.registered_problem_bin_location && (
            <Alert severity="info">Registered Problem Bin: {t.registered_problem_bin_location}</Alert>
          )}
          {/* A Pack cycle's header, facts and journey already say what happened —
              keep its active step above the fold. */}
          {(!item.cycle || item.cycle.cancelled) && (
            <Section label="What happened">
              <Box sx={{ fontSize: 14, fontWeight: 300, lineHeight: 1.6, color: 'var(--ink-2)' }}>{whatHappened(item)}</Box>
            </Section>
          )}

          <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1px', bgcolor: 'var(--rule)', border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}>
            {facts(item).map((f) => (
              <Box key={f.k} sx={{ bgcolor: 'var(--surface)', px: 1.5, py: 1.25, display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                <Box component="dt" sx={{ ...EYEBROW, letterSpacing: '0.06em' }}>{f.k}</Box>
                <Box component="dd" sx={{ m: 0, fontSize: 13, fontWeight: 500, color: 'var(--ink)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{f.v}</Box>
              </Box>
            ))}
          </Box>

          {host?.body}

          {inv && (
            <Box data-testid="pc-inventory" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, px: 1.75, py: 1.5, borderRadius: '8px', border: `1px solid ${inv.tone === 'pending' ? 'var(--accent-border)' : inv.tone === 'credited' ? 'var(--confirm-border)' : 'var(--rule)'}` }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
                <Box component="span" sx={EYEBROW}>Inventory</Box>
                <Box component="span" sx={{ fontSize: 12, fontWeight: 500, textAlign: 'right', color: inv.tone === 'pending' ? 'var(--accent-text)' : inv.tone === 'credited' ? 'var(--confirm-ink)' : 'var(--ink-2)' }}>{inv.text}</Box>
              </Box>
              {inv.track && (
                <Box component="ol" aria-label="Recovery progress" sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' }}>
                  {inv.track.map((s) => (
                    <Box component="li" key={s.label} sx={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <Box aria-hidden sx={{ height: 3, borderRadius: '3px', bgcolor: s.done ? (inv.tone === 'credited' ? 'var(--confirm-ink)' : 'var(--accent)') : 'var(--rule)' }} />
                      <Box component="span" sx={{ fontSize: 11, lineHeight: 1.35, color: s.done ? 'var(--ink)' : 'var(--ink-3)' }}>
                        {s.label}<Box component="span" sx={VISUALLY_HIDDEN}>{s.done ? ' — done' : ' — not yet'}</Box>
                      </Box>
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          )}

          {!item.cycle && <Section label="Timeline">
            <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
              {timeline(item, now).map((e, i) => (
                <Box component="li" key={`${e.text}-${i}`} sx={{ display: 'grid', gridTemplateColumns: '14px minmax(0,1fr) auto', gap: 1.25, py: 0.75, alignItems: 'start' }}>
                  <Box aria-hidden sx={{ width: 7, height: 7, mt: '6px', borderRadius: '50%', bgcolor: i === 0 ? 'var(--accent)' : 'var(--ink-4)' }} />
                  <Box component="span" sx={{ fontSize: 13, fontWeight: 300, lineHeight: 1.5, color: 'var(--ink-2)' }}>{e.text}</Box>
                  <Box component="span" sx={{ fontSize: 12, lineHeight: 1.6, color: 'var(--ink-4)', whiteSpace: 'nowrap' }}>{e.t}</Box>
                </Box>
              ))}
            </Box>
          </Section>}

          {notes.length > 0 && (
            <Section label="Notes">
              {notes.map((n) => (
                <Box key={n} sx={{ fontSize: 13, fontWeight: 300, lineHeight: 1.55, color: 'var(--ink-2)', px: 1.25, py: 1, borderRadius: '8px', bgcolor: 'var(--bg-2)' }}>{n}</Box>
              ))}
            </Section>
          )}
        </Box>

        <Box sx={{ flex: 'none', borderTop: '1px solid var(--rule)', px: 2.5, py: 2, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          {error && (
            <Box role="alert" sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--critical-text)', px: 1.5, py: 1.25, borderRadius: '8px', border: '1px solid var(--critical-border)', bgcolor: 'var(--critical-ghost)' }}>{error}</Box>
          )}
          {notices[item.key] && (
            <Box role="status" data-testid="pc-action-notice" sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink-2)', px: 1.5, py: 1.25, borderRadius: '8px', bgcolor: 'var(--bg-2)' }}>{notices[item.key]}</Box>
          )}
          {isPending && <Box role="status" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Saving and refreshing…</Box>}

          {item.cycle ? (
            host?.footer ?? (
              <Box sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink-2)' }}>
                Resolve this Pack problem from the Pack recovery journey.
              </Box>
            )
          ) : confirming && confirming.kind !== 'open_stow' && confirming.kind !== 'count_bins' && confirming.kind !== 'shipping_open' ? (
            <Box
              role="group"
              aria-label="Confirm action"
              onKeyDown={(e) => { if (e.key === 'Escape' && !isPending) { e.stopPropagation(); setConfirm(null); } }}
              sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}
            >
              <Box sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink)' }}>{confirming.confirm}</Box>
              {/* Most decisions take an optional note; a shipping acknowledge
                  records what the owner actually verified, so it is required. */}
              <Box
                component="input"
                aria-label={noteLabel}
                placeholder={noteLabel}
                value={note}
                disabled={isPending}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setNote(e.target.value)}
                sx={{ ...CONTROL, height: 34, px: 1.25, fontWeight: 400, color: 'var(--ink)' }}
              />
              <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
                <ActionButton ref={keepOpenRef} tone="secondary" disabled={isPending} onClick={() => setConfirm(null)}>Keep open</ActionButton>
                <ActionButton tone={confirming.tone === 'primary' ? 'primary' : 'destructive'} disabled={isPending || noteMissing} onClick={() => run(item, confirming)}>
                  {confirming.label}
                </ActionButton>
              </Box>
            </Box>
          ) : (
            <>
              {wait && (
                <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start', px: 1.5, py: 1.25, borderRadius: '8px', bgcolor: 'var(--bg-2)' }}>
                  <Box aria-hidden sx={{
                    width: 7, height: 7, mt: '6px', flex: 'none', borderRadius: '50%', bgcolor: 'var(--accent)',
                    '@keyframes pcBlink': { '0%,100%': { transform: 'scale(1)', opacity: 1 }, '50%': { transform: 'scale(.75)', opacity: 0.4 } },
                    '@media (prefers-reduced-motion: no-preference)': { animation: 'pcBlink 2.4s ease-in-out infinite' },
                  }} />
                  <Box component="span" sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>{wait}</Box>
                </Box>
              )}
              {primary && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                  <ActionButton tone="primary" size="lg" disabled={!!pending || (primary.kind === 'resolve' && !!primary.unavailable)} onClick={() => run(item, primary)}>
                    {primary.label}<ArrowRight size={14} aria-hidden />
                  </ActionButton>
                  {primary.kind === 'resolve' && primary.unavailable
                    ? <Box component="span" data-testid="pc-recovery-unavailable" sx={{ fontSize: 12, lineHeight: 1.45, color: 'var(--ink-2)' }}>{primary.unavailable}</Box>
                    : primary.hint && <Box component="span" sx={{ fontSize: 12, fontWeight: 300, lineHeight: 1.45, color: 'var(--ink-3)' }}>{primary.hint}</Box>}
                </Box>
              )}
              {others.length > 0 && (
                <Box sx={{ display: 'flex', gap: 1 }}>
                  {others.map((a) => (
                    <ActionButton key={a.label} grow tone={a.tone === 'destructive' ? 'destructive' : 'secondary'} disabled={!!pending} onClick={() => run(item, a)}>
                      {a.label}
                    </ActionButton>
                  ))}
                </Box>
              )}
              {item.bucket === 'resolved' && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 1.5, py: 1.25, borderRadius: '8px', border: '1px solid var(--confirm-border)', bgcolor: 'var(--confirm-ghost)' }}>
                  <Check size={16} color="var(--confirm-ink)" aria-hidden />
                  <Box component="span" sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>{item.next}</Box>
                </Box>
              )}
            </>
          )}
        </Box>
      </Box>
    );
  };

  // ── Layout ────────────────────────────────────────────────────────────────
  const panel = {
    minHeight: 0, display: 'flex', flexDirection: 'column', border: '1px solid var(--rule)',
    borderRadius: CARD_RADIUS, bgcolor: 'var(--surface)', overflow: 'hidden',
  } as const;

  return (
    <Box
      data-testid="problem-center-v2"
      data-layout={split ? 'split' : 'stacked'}
      sx={{
        flex: split ? 1 : 'none', height: split ? '100%' : 'auto', minHeight: split ? 0 : '100%', display: 'flex', flexDirection: 'column',
        gap: 1.75, ...PAGE_FRAME, bgcolor: 'var(--bg)', color: 'var(--ink)',
        overflow: split ? 'hidden' : 'visible', boxSizing: 'border-box',
      }}
    >
      {settlementRecovery&&custodyPending&&!hasCustodySelection&&(automaticCustodyRecovery||canResolve)&&<Alert severity="warning">
       {automaticCustodyRecovery
        ?custodyRecoveryError||'Verifying settlement. Do not repeat it.'
        :'Settlement confirmation pending. Do not repeat it.'}
       {!automaticCustodyRecovery&&<Button disabled={custodyRecoveryBusy||settlementSuspended} onClick={()=>void checkCustodyOutcome()}>Check settlement outcome</Button>}
       {!automaticCustodyRecovery&&custodyRecoveryError&&<Typography>{custodyRecoveryError}</Typography>}
      </Alert>}
      {automaticCustodyRecovery&&!custodyPending&&!hasCustodySelection&&custodyRecoveryNotice&&
       <Typography role="status">{custodyRecoveryNotice}</Typography>}
      {canResolve && settlementRecovery && currentCustodySelection && <ProblemBinResolutionScanFlow key={`${settlementRecovery.scopeKey}:${currentCustodySelection.id}:${currentCustodySelection.mode==='quantity'?`${currentCustodySelection.expected_version}:${currentCustodySelection.representation==='whole_cohort'?currentCustodySelection.cohort_fingerprint:'aggregate'}`:'exact'}`} item={currentCustodySelection} suspended={settlementSuspended} canDecideLoss={canDecideLoss} recovery={settlementRecovery} onExit={()=>setCustodySelection(null)} onSettled={onRefresh}/>}
      {data?.custody && data.custody.length>0 && <Box aria-label="Problem Bin custody" sx={{flex:'none',maxHeight:240,overflow:'auto'}}>{data.custody.map(item=><Box key={`${item.kind}:${item.id}`} sx={{display:'flex',flexWrap:'wrap',gap:1,alignItems:'center',minWidth:0}}><Typography sx={{minWidth:0,overflowWrap:'anywhere'}}>{item.product_title ?? item.lasyncro_unit_id ?? 'Counted stock'}{item.mode==='quantity'&&item.representation==='whole_cohort'?' · Complete cohort':''} · {item.problem_bin_location} · {item.mode==='quantity'?`Original: ${item.original_quantity} · Remaining: ${item.remaining_quantity} · Released: ${item.released_quantity} · Written off: ${item.written_off_quantity}`:'1 unit in custody'}</Typography>{item.mode !== 'quantity' && item.registered_problem_bin_location && (
        <Typography>Registered Problem Bin: {item.registered_problem_bin_location}</Typography>
      )}{canResolve && settlementRecovery && <Button disabled={automaticCustodyRecovery&&(custodyPending||custodyRecoveryBusy||settlementSuspended||hasCustodySelection)} onClick={()=>{
       if(automaticCustodyRecovery&&custodyRecoveryGuard.current)return;
       setCustodySelection(item);
      }}>Investigate and settle {item.lasyncro_unit_id??item.product_title??'counted stock'}</Button>}</Box>)}</Box>}
      {/* ── HEADER + FILTERS ─────────────────────────────────────── */}
      <Box sx={{ flex: 'none', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '12px 16px' }}>
        <Box component="h1" sx={{ ...PAGE_TITLE, flex: 1, minWidth: 180 }}>
          Problem Center
        </Box>
        <Box role="search" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Box sx={{ width: 240, maxWidth: '100%' }}>
            <ListSearchField fill label="Search exceptions" placeholder="Search order, SKU, unit, bin" value={filters.q} onChange={(q) => setFilters((f) => ({ ...f, q }))} />
          </Box>
          <Box
            component="button"
            type="button"
            role="switch"
            aria-checked={filters.mine}
            onClick={() => setFilters((f) => ({ ...f, mine: !f.mine }))}
            sx={{ ...CONTROL, bgcolor: 'transparent', display: 'flex', alignItems: 'center', gap: 1, px: 1.5, cursor: 'pointer' }}
          >
            <Box component="span" aria-hidden sx={{ width: 28, height: 16, borderRadius: '100px', position: 'relative', bgcolor: filters.mine ? 'var(--accent)' : 'var(--rule-2)', transition: 'background-color .15s' }}>
              <Box component="span" sx={{ position: 'absolute', top: 2, left: filters.mine ? 14 : 2, width: 12, height: 12, borderRadius: '50%', bgcolor: 'var(--surface)', transition: 'left .15s' }} />
            </Box>
            Assigned to me
          </Box>
        </Box>
      </Box>

      {/* ── STAGE / STATUS FILTERS ───────────────────────────────
          The shared canonical FilterChipGroup (@lasyncro/shared/ui), the exact
          component and styling the Outbound ledger uses. Stage and status are
          separate dimensions and stack vertically, left-aligned with the
          panels below. */}
      <Box sx={{ flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
        <FilterChipGroup
          label="Stage"
          options={STAGE_OPTIONS}
          active={filters.stage}
          onSelect={(stage) => setFilters((f) => ({ ...f, stage }))}
        />
        <FilterChipGroup
          label="Status"
          options={STATUS_CHIP_OPTIONS}
          active={filters.status}
          onSelect={(status) => setFilters((f) => ({ ...f, status }))}
        />
      </Box>

      {stale && (
        <Box role="status" sx={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, px: 1.75, py: 1, borderRadius: '8px', border: '1px solid var(--warning-border)', bgcolor: 'var(--warning-ghost)', fontSize: 13, color: 'var(--warning-text)' }}>
          <span>
            Couldn&apos;t refresh. Showing the queue as of {updatedAt ? new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'the last update'} — it may be out of date.
          </span>
          <ActionButton tone="secondary" disabled={isRefreshing} onClick={() => void onRefresh()}>{isRefreshing ? 'Retrying…' : 'Retry'}</ActionButton>
        </Box>
      )}

      {/* SF-SHIP-S6: a failed shipping read is never silent — an empty queue must
          not be read as "no shipping problems". Same guarantee as before, now
          inside the one canonical queue. */}
      {shippingIsError && shippingProblems == null && (
        <Box role="status" data-testid="pc-shipping-error" sx={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, px: 1.75, py: 1, borderRadius: '8px', border: '1px solid var(--critical-border)', bgcolor: 'var(--critical-ghost)', fontSize: 13, color: 'var(--critical-text)' }}>
          <span>
            Shipping problems could not be loaded. Shipping exceptions are not shown, so this queue is not proof that there are none.
          </span>
          {onRetryShipping && (
            <ActionButton tone="secondary" disabled={shippingIsFetching} onClick={() => onRetryShipping()}>
              {shippingIsFetching ? 'Retrying…' : 'Try again'}
            </ActionButton>
          )}
        </Box>
      )}

      {/* ── OPERATIONAL INDICATORS ───────────────────────────────── */}
      <Box sx={{ flex: 'none', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.25 }}>
        {INDICATORS.map(({ key, label, dot }) => {
          const active = filters.status === key;
          const c = counts[key];
          return (
            <Box
              key={key}
              component="button"
              type="button"
              aria-pressed={active}
              aria-label={`${label}: ${hasData ? c.count : isError && !isRefreshing ? 'unavailable' : 'loading'}`}
              onClick={() => setFilters((f) => ({ ...f, status: active ? 'open' : key }))}
              sx={{
                display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0, height: 44, px: 1.75, borderRadius: '8px',
                border: `1px solid ${active ? 'var(--accent-border)' : 'var(--rule)'}`, bgcolor: active ? 'var(--accent-ghost)' : 'var(--surface)',
                color: 'var(--ink)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', '&:focus-visible': FOCUS_RING,
              }}
            >
              <Box component="span" aria-hidden sx={{ flex: 'none', width: 7, height: 7, borderRadius: '50%', bgcolor: dot }} />
              {/* The label keeps its width; the secondary "oldest …" age yields
                  first at narrow widths (full value in its title). */}
              <Box component="span" sx={{ flexGrow: 0, flexShrink: { xs: 1, md: 0 }, flexBasis: 'auto', minWidth: 0, fontSize: 13, fontWeight: 500, color: 'var(--ink-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</Box>
              <Box component="span" title={hasData ? c.sub : undefined} sx={{ flex: '0 100 auto', minWidth: 0, ml: 'auto', fontSize: 12, fontWeight: 300, color: 'var(--ink-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hasData ? c.sub : ''}</Box>
              <Box component="span" sx={{ flex: 'none', fontSize: 20, fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{hasData ? c.count : '–'}</Box>
            </Box>
          );
        })}
      </Box>

      {/* ── WORKSPACE 58 / 42 ────────────────────────────────────── */}
      <Box sx={{
        flex: split ? 1 : 'none', minHeight: 0, display: 'grid', gap: 2,
        gridTemplateColumns: split ? 'minmax(0, 58fr) minmax(0, 42fr)' : 'minmax(0, 1fr)',
      }}>
        <Box component="section" aria-label="Exception queue" sx={{ ...panel, maxHeight: split ? 'none' : '60vh' }}>
          <Box sx={{ ...EYEBROW, flex: 'none', display: 'flex', justifyContent: 'space-between', px: 2.25, py: 1.25, borderBottom: '1px solid var(--rule)', whiteSpace: 'nowrap' }}>
            <span>Exception queue</span><span>State · next action</span>
          </Box>
          <Box data-testid="pc-queue-scroll" sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {isLoading && !hasData ? (
              <Box sx={{ p: 2 }}><ModuleLoadingSkeleton /></Box>
            ) : isError && !hasData ? (
              <Box role="alert" sx={{ px: 3, py: 8, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'center' }}>
                <Box sx={{ fontSize: 15, fontWeight: 500, color: 'var(--ink)' }}>Problem Center could not load.</Box>
                <ActionButton tone="secondary" onClick={() => void onRefresh()}>Retry</ActionButton>
              </Box>
            ) : visible.length === 0 ? (
              <Box sx={{ px: 3, py: 8, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 0.75, alignItems: 'center' }}>
                <Box sx={{ fontSize: 18, fontWeight: 600, color: 'var(--ink)' }}>
                  Nothing <Box component="em" sx={{ color: 'var(--accent-text)' }}>stuck here.</Box>
                </Box>
                <Box sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-3)' }}>
                  {allItems.length === 0 ? 'No open exceptions.' : 'No exceptions match these filters.'}
                </Box>
                {filtersActive && allItems.length > 0 && (
                  <ActionButton tone="secondary" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</ActionButton>
                )}
              </Box>
            ) : (
              <Box role="listbox" aria-label="Exceptions" onKeyDown={onQueueKey}>
                {visible.map((it, index) => {
                  const isSel = it.key === selectedKey;
                  const focusable = isSel || (selectedVisible === null && index === 0);
                  const aged = it.bucket !== 'resolved' && now - new Date(it.createdAt).getTime() > STALE_AGE_MS;
                  return (
                    <Box
                      key={it.key}
                      ref={(el: HTMLDivElement | null) => { if (el) optionRefs.current.set(it.key, el); else optionRefs.current.delete(it.key); }}
                      role="option"
                      aria-selected={isSel}
                      tabIndex={focusable ? 0 : -1}
                      onClick={() => select(it.key)}
                      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(it.key); } }}
                      sx={{
                        display: 'flex', flexDirection: 'column', gap: '5px', px: 2.25, py: 1.5, cursor: 'pointer',
                        borderBottom: '1px solid var(--rule)', bgcolor: isSel ? 'var(--accent-selected)' : 'transparent',
                        opacity: it.bucket === 'resolved' ? 0.75 : 1, outline: 'none',
                        '&:hover': { bgcolor: isSel ? 'var(--accent-selected)' : 'var(--row-hover)' },
                        '&:focus-visible': { boxShadow: 'inset 0 0 0 2px var(--accent)' },
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
                        {/* A long name truncates before the SKU does; full name on hover. */}
                        <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1, whiteSpace: 'nowrap' }}>
                          <Box component="span" title={it.name} sx={{ flex: '0 1 auto', minWidth: 0, fontSize: 14, fontWeight: 500, lineHeight: 1.3, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {it.name}
                          </Box>
                          {it.sku && it.sku !== it.name && <Box component="span" title={it.sku} sx={{ flex: '0 0 auto', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 400, fontSize: 12, color: 'var(--ink-3)' }}>{it.sku}</Box>}
                        </Box>
                        <StateChip item={it} />
                      </Box>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0, fontSize: 12, lineHeight: 1.4, color: 'var(--ink-3)' }}>
                        {/* Facts and next action share the line by content width; the
                            next action yields faster only when both cannot fit. */}
                        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', gap: 1, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                          <Box component="span" sx={{ flex: 'none', color: 'var(--ink-2)', fontWeight: 500 }}>{it.stageLabel}</Box>
                          <Box component="span" sx={{ flex: 'none', fontVariantNumeric: 'tabular-nums', color: aged ? 'var(--accent-text)' : 'var(--ink-3)' }}>{fmtAge(it.createdAt, now)}</Box>
                          {it.qty > 0 && <Box component="span" sx={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>Qty {it.qty}</Box>}
                          {it.location && <Box component="span" sx={{ flex: 'none', color: 'var(--ink-2)' }}>{it.location}</Box>}
                          <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.type}</Box>
                        </Box>
                        <Box component="span" title={it.next} sx={{ flex: '0 3 auto', minWidth: 0, maxWidth: '60%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.next}</Box>
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            )}
          </Box>
          <Box sx={{ flex: 'none', px: 2.25, py: 1, borderTop: '1px solid var(--rule)', fontSize: 12, fontWeight: 300, color: 'var(--ink-4)', display: 'flex', justifyContent: 'space-between', gap: 1 }}>
            <span>{hasData ? `${visible.length} of ${allItems.length} exceptions` : ''}</span>
            <span>{isRefreshing ? 'Refreshing…' : 'Sorted by urgency, then age'}</span>
          </Box>
        </Box>

        <Box component="section" aria-label="Exception detail" sx={{ ...panel, borderRadius: '14px', minHeight: split ? 0 : 320 }}>
          {resolvedNotice && (
            <Box role="status" data-testid="pc-resolved-notice" sx={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', m: 1.5, mb: 0, px: 1.5, py: 1, borderRadius: '8px', border: '1px solid var(--confirm-border)', bgcolor: 'var(--confirm-ghost)', fontSize: 13, color: 'var(--ink)' }}>
              <Check size={16} color="var(--confirm-ink)" aria-hidden />
              <Box component="span" sx={{ flex: '1 1 200px', minWidth: 0 }}>
                Resolved. Order {resolvedNotice.ref} is back in the Pack queue{selectedVisible ? ' — showing the next exception.' : visible.length === 0 ? ' — no exceptions left.' : '.'}
              </Box>
              {onReturnToPack && <ActionButton tone="secondary" onClick={() => onReturnToPack(resolvedNotice.batchId)}>Open in Pack</ActionButton>}
              <ActionButton tone="secondary" onClick={() => setResolvedNotice(null)}>Dismiss</ActionButton>
            </Box>
          )}
          {selectedVisible ? renderDetail(selectedVisible) : (
            <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'center', justifyContent: 'center', p: 3, textAlign: 'center', fontSize: 13, fontWeight: 300, color: 'var(--ink-3)' }}>
              {selectionGone ? (
                <>
                  <span role="status">This exception is no longer in your queue — it was closed or reassigned.</span>
                  <ActionButton tone="secondary" onClick={() => { setSelectedKey(null); setConfirm(null); }}>Show next exception</ActionButton>
                </>
              ) : 'Select an exception to see what to do next.'}
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}

export default function ProblemCenterModuleFT2(props: ProblemCenterModuleFT2Props) {
  return <ModuleErrorBoundary moduleName="problem-center"><ProblemCenterModuleFT2Inner {...props} /></ModuleErrorBoundary>;
}
