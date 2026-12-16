import type {
 RecountRecovery,RecountAction,PendingRecount
} from '../recountPendingRecovery.js';
// modules/wms/src/ui/pages/CountingSessionPage.tsx
import { formatLocationAddress, type AddressableLocation } from '@lasyncro/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Paper,
  TextField,
  Typography,
  useTheme,
} from '@mui/material';
import {
  CheckCircle,
  MapPin,
  Minus,
  PackageCheck,
} from 'lucide-react';
import {
  DecisionConfirmationModal, SpotlightCoachMark } from '@lasyncro/shared/ui';
import { WmsSessionBrief } from '../components/WmsSessionBrief.js';
import { ScannerField } from '../components/ScannerField.js';
import { recountErrorCode, recountErrorMessage } from '../components/recountErrorCopy.js';
import { WmsConnectionBadge } from '../components/WmsConnectionBadge.js';
import { ReceiveCta, ReceiveExitSheet, ReceiveFooterButton } from '../components/receive/ReceiveSessionShell.js';

// WMS-CTA-CONSISTENCY-34: canonical Tier-1 commit/workflow-action treatment —
// same token pair already used by the Reconcile-inventory and Create-count
// actions in WmsModuleFT2. Without this, an unstyled contained MUI button
// falls through to the theme's default primary palette (structural blue),
// which is what caused these session-progression actions to render blue
// instead of orange.
export const WMS_TIER1_ACTION_SX = {
  bgcolor: 'var(--accent)',
  color: 'var(--accent-ink)',
  '&:hover': { bgcolor: 'var(--accent-hover)' },
} as const;

// WMS-CTA-CONSISTENCY-34: neutral Tier-2 selection-only treatment for the
// finding-type and skip-reason toggle groups below. Deliberately not
// accent-filled and not MUI primary blue — these are selections, not
// commits (the commit is a separate button further down this form). Idle
// state mirrors the existing suggested-bins select-all ghost treatment in
// WmsModuleFT2; the selected state reuses the surface/stronger-rule pair
// already used for active/selected state elsewhere (e.g. the module tab
// bar's active tab) — no new token invented.
export function wmsTier2SelectionSx(selected: boolean) {
  return {
    bgcolor: selected ? 'var(--surface)' : 'transparent',
    border: `1px solid ${selected ? 'var(--rule-2)' : 'var(--rule)'}`,
    color: 'var(--ink)',
    fontWeight: selected ? 700 : 600,
  } as const;
}

export type CountingSkipReason =
  | 'bin_inaccessible'
  | 'stock_in_motion'
  | 'bin_not_found'
  | 'other';

export type CountingTask = {
  recount_task_id: string;
  label: string;
  status: 'draft' | 'dispatched' | 'claimed' | 'counting' | 'manual_review';
  scope: string;
  blind: boolean;
  assigned_to: number | null;
  claimed_by: number | null;
  created_at: string;
  claimed_at: string | null;
  /**
   * RECOUNT-CLAIM-ABANDONED-131: opaque id, fresh on every claim/reassignment
   * (migration 0163). Scopes browser-local provisional state to this specific
   * claim instance — see scanTallyStorageKey/verifiedLocationStorageKey.
   * Null on legacy/never-reassigned rows predating this column.
   */
  claim_generation: string | null;
  line_count: number;
  counted_count: number;
  /**
   * #1164: 'opening_inventory' tasks are one frozen bin each
   * (scope_location_code) and may start with zero lines. Optional for rows
   * that predate the column; absent means ordinary line-driven recount.
   */
  purpose?: 'cycle_count' | 'opening_inventory' | null;
  scope_location_code?: string | null;
};

export type CountingFindingType =
  | 'unexpected_item'
  | 'product_defect'
  | 'packaging_defect';

export type CountingFinding = {
  recount_finding_id: string;
  recount_task_id: string;
  recount_line_id: string | null;
  lasyncro_variant_id: string;
  location_code: string;
  finding_type: CountingFindingType;
  quantity: number;
  notes: string | null;
  reported_by: number | null;
  reported_at: string;
};

export type CountingLine = {
  recount_line_id: string;
  recount_of_line_id?: string | null;
  lasyncro_variant_id: string;
  location_code: string;
  counted_quantity: number | null;
  count_method: 'unit_scan' | 'bin_quantity' | null;
  scan_count: number | null;
  counted_at: string | null;
  skip_reason: CountingSkipReason | null;
  skipped_at: string | null;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  image_url: string | null;
};

/** #1164: the canonical line the server anchored to the opening task's bin. */
export type CountingOpeningLine = Pick<
  CountingLine,
  'recount_line_id' | 'lasyncro_variant_id' | 'location_code'
>;

/** Blind-safe catalogue identity; never a quantity, cost or prefilled count. */
export type CountingProductIdentity = Pick<CountingLine,
  'lasyncro_variant_id' | 'product_title' | 'variant_title' | 'sku' | 'image_url'>;

export type CountingSessionPageProps = {
  onSearchProducts?: (query: string) => Promise<CountingProductIdentity[]>;
  recountRecovery?: RecountRecovery;
  task: CountingTask;
  onComplete: (finishedLabel?: string) => void;
  onFetchLines: (taskId: string) => Promise<CountingLine[]>;
  onFetchFindings: (taskId: string) => Promise<CountingFinding[]>;
  onCreateFinding: (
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
  ) => Promise<CountingFinding>;
  onClaimTask: (taskId: string) => Promise<void>;
  onResolveBarcode: (
    scannedValue: string
  ) => Promise<{ lasyncro_variant_id: string } | null>;
  onRecordCount: (
    taskId: string,
    lineId: string,
    params: {
      counted_quantity: number;
      count_method: 'unit_scan' | 'bin_quantity';
    }
  ) => Promise<void>;
  onSkipLine: (
    taskId: string,
    lineId: string,
    params: {
      skip_reason: CountingSkipReason;
      notes?: string;
    }
  ) => Promise<void>;
  onCloseTask: (taskId: string) => Promise<void>;
  /** #1164: opening_inventory discovery; the server owns location and expected quantity. */
  onCreateOpeningLine: (
    taskId: string,
    params: { lasyncro_variant_id: string }
  ) => Promise<CountingOpeningLine>;
  /** #1164: opening_inventory bin settlement; replaces onCloseTask for that purpose. */
  onCompleteOpening: (taskId: string) => Promise<void>;
  /**
   * #1164: first-time Opening Inventory count coaching. Dismissal persists in
   * the app layer (useSpotlight); ignored for ordinary recounts.
   */
  openingInventorySpotlight?: { isDismissed: boolean; dismiss: () => void };
  /**
   * #1164 / WAREHOUSE-FOCUS-SHELL — Opening Inventory reports protected task
   * focus. Protection begins at the Brief and stays continuous through claim,
   * a failed claim, and execution; claim/start changes ownership and phase,
   * not shell ownership. Session exit owns clearing focus.
   */
  onExecutionFocusChange?: (focused: boolean) => void;
  /**
   * RC04-A — the Ops Console is open over this session. The scanner surface is
   * withdrawn and every handler is inert; session state is preserved and the
   * scanner returns, focused, when the console closes.
   */
  suspended?: boolean;
  /** MI-D23 — floor used only to present the hierarchical bin address. */
  floorZones?: readonly AddressableLocation[];
};

// RC04-A (F21): the approved 44px minimum touch target for every session
// control, including portalled dialogs, at every width (OD4: counting is a
// floor/scanner workflow). Scoped to this session; shared tier styles are
// unchanged for Pick and Opening Inventory.
const COUNT_TOUCH_SX = {
  '& .MuiButton-root, & .MuiInputBase-root': { minHeight: 44 },
} as const;

type Phase = 'brief' | 'location' | 'bin';

type CountingBin = {
  location_code: string;
  lines: CountingLine[];
};

const SKIP_OPTIONS: Array<{
  value: CountingSkipReason;
  label: string;
}> = [
  { value: 'bin_inaccessible', label: 'Cannot access bin' },
  { value: 'stock_in_motion', label: 'Stock is moving' },
  { value: 'bin_not_found', label: 'Cannot find bin' },
  { value: 'other', label: 'Other' },
];

function locationMatches(scanned: string, locationCode: string): boolean {
  const value = scanned.trim().toUpperCase();
  const expected = locationCode.trim().toUpperCase();
  return value === expected || value === `LOC-${expected}`;
}

function isResolved(line: CountingLine): boolean {
  return line.counted_at !== null || line.skipped_at !== null;
}

/**
 * RECOUNT-CLAIM-ABANDONED-131: keys are scoped by claim_generation, not just
 * task id — a reassignment always writes a fresh generation (migration 0163),
 * so a new claimant can never read a previous claimant's leftover local
 * state, and A -> B -> A does not collide with A's first-generation tally.
 *
 * claimGeneration is null only for a task claimed before this column existed
 * and never since reassigned (nullable, non-backfilled migration). 'legacy'
 * is a fixed sentinel for that one transitional case — not a task+user or
 * claimed_at fallback: the moment this task is ever reassigned,
 * claim_generation becomes a real (non-null) value and the key changes,
 * correctly cutting the new claimant over to fresh keys.
 */
function claimGenerationSegment(claimGeneration: string | null): string {
  return claimGeneration ?? 'legacy';
}

function scanTallyStorageKey(recountTaskId: string, claimGeneration: string | null): string {
  return `recount-scan-tally-${recountTaskId}-${claimGenerationSegment(claimGeneration)}`;
}

function verifiedLocationStorageKey(recountTaskId: string, claimGeneration: string | null): string {
  return `recount-verified-location-${recountTaskId}-${claimGenerationSegment(claimGeneration)}`;
}

/**
 * RECOUNT-CLAIM-ABANDONED-131: the pre-generation key format
 * (recount-scan-tally-${taskId} / recount-verified-location-${taskId}, no
 * generation suffix) that every session used before this migration.
 */
function legacyScanTallyStorageKey(recountTaskId: string): string {
  return `recount-scan-tally-${recountTaskId}`;
}

function legacyVerifiedLocationStorageKey(recountTaskId: string): string {
  return `recount-verified-location-${recountTaskId}`;
}

/**
 * RECOUNT-CLAIM-ABANDONED-131: one-time compatibility migration for an
 * already-active task whose provisional local state predates the
 * claim_generation column (task.claim_generation === null).
 *
 * Safe ONLY when claim_generation is null: before reassignment existed, an
 * active task could only ever have had ONE claim generation across its
 * lifetime — claim only ever happens from status='dispatched', and no
 * release/reassign/reset path existed to produce a second one. So "the old
 * task-only key" and "this task's legacy generation" are provably the same
 * data, not a guess. The moment this task is ever claimed again or
 * reassigned, claim_generation becomes a real UUID and this function is
 * never consulted again for it.
 *
 * No-op if the new key already has a value (already migrated, or this
 * session already wrote fresh state under the 'legacy' key) or if there is
 * no old value to migrate.
 */
function migrateLegacyStorageKey(oldKey: string, newKey: string): void {
  if (sessionStorage.getItem(newKey) !== null) return;
  const oldValue = sessionStorage.getItem(oldKey);
  if (oldValue === null) return;
  sessionStorage.setItem(newKey, oldValue);
  sessionStorage.removeItem(oldKey);
}

function normalizeScanTally(tally: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(tally).filter(
      ([, value]) => Number.isSafeInteger(value) && value > 0
    )
  );
}

function persistScanTally(storageKey: string, tally: Record<string, number>): void {
  const normalized = normalizeScanTally(tally);

  if (Object.keys(normalized).length === 0) {
    sessionStorage.removeItem(storageKey);
    return;
  }

  sessionStorage.setItem(storageKey, JSON.stringify(normalized));
}

function readScanTally(storageKey: string): Record<string, number> {
  const stored = sessionStorage.getItem(storageKey);
  if (!stored) return {};

  try {
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return normalizeScanTally(parsed as Record<string, number>);
  } catch {
    sessionStorage.removeItem(storageKey);
    return {};
  }
}

function filterTallyForUnresolvedLines(
  tally: Record<string, number>,
  currentLines: CountingLine[]
): Record<string, number> {
  const unresolvedLineIds = new Set(
    currentLines.filter((line) => !isResolved(line)).map((line) => line.recount_line_id)
  );

  return Object.fromEntries(
    Object.entries(normalizeScanTally(tally)).filter(([lineId]) =>
      unresolvedLineIds.has(lineId)
    )
  );
}

function removeLineFromTally(
  tally: Record<string, number>,
  recountLineId: string
): Record<string, number> {
  const next = { ...tally };
  delete next[recountLineId];
  return next;
}

/**
 * #1164: add a server-returned opening line to the session exactly once.
 * The server reuses the same line for a repeated task+variant discovery, so
 * identity is the recount_line_id.
 */
/** GH-1341 — reloaded lines keep the order already on screen; new lines append. */
function preserveLineOrder(previous: CountingLine[], next: CountingLine[]): CountingLine[] {
  const rank = new Map(previous.map((line, index) => [line.recount_line_id, index]));
  return next
    .map((line, index) => ({ line, index }))
    .sort((a, b) =>
      (rank.get(a.line.recount_line_id) ?? previous.length + a.index) -
      (rank.get(b.line.recount_line_id) ?? previous.length + b.index))
    .map(({ line }) => line);
}

/** GH-1341 — saved items are distinct from scans not yet saved. */
function openingProgressLabel(lines: CountingLine[], tally: Record<string, number>): string {
  const saved = lines.filter((line) => line.counted_at !== null || line.skipped_at !== null).length;
  const unsaved = lines.reduce(
    (sum, line) => sum + (line.counted_at === null && line.skipped_at === null ? (tally[line.recount_line_id] ?? 0) : 0),
    0,
  );
  const savedText = `${saved} of ${lines.length} ${lines.length === 1 ? 'item' : 'items'} saved`;
  return unsaved > 0 ? `${savedText} · ${unsaved} scanned, not saved` : savedText;
}

function mergeOpeningLine(
  currentLines: CountingLine[],
  created: CountingOpeningLine
): CountingLine[] {
  if (currentLines.some((line) => line.recount_line_id === created.recount_line_id)) {
    return currentLines;
  }

  return [
    ...currentLines,
    {
      recount_line_id: created.recount_line_id,
      lasyncro_variant_id: created.lasyncro_variant_id,
      location_code: created.location_code,
      counted_quantity: null,
      count_method: null,
      scan_count: null,
      counted_at: null,
      skip_reason: null,
      skipped_at: null,
      product_title: null,
      variant_title: null,
      sku: null,
      image_url: null,
    },
  ];
}

// RECOUNT-CLAIM-ABANDONED-131: stable copy for a stale session — the old
// claimant's tab is still open after an owner/admin reassigned this task.
// Deliberately does not say "discarded" or "committed": the local tally is
// still sitting in this browser's sessionStorage, untouched — it simply can
// no longer be submitted from this session.
const OWNERSHIP_CHANGED_MESSAGE =
  'This count was reassigned. Your session is no longer active.';

function errorMessage(error: unknown, fallback: string): string {
  const response = (
    error as { response?: { data?: { error?: string; code?: string } } }
  )?.response?.data;

  // RECOUNT_OWNERSHIP_CHANGED is the one stable code the backend emits for
  // this case (inventoryRecount.controller.ts's recountErrorCode) — matched
  // on the code, not by pattern-matching the underlying English message.
  if (response?.code === 'RECOUNT_OWNERSHIP_CHANGED') {
    return OWNERSHIP_CHANGED_MESSAGE;
  }

  // RC04-A (F14): contextual copy by stable code; engineering prose never
  // reaches the operator.
  if (response) return recountErrorMessage(error, fallback);
  // Non-HTTP failures keep their inherited behaviour: a host callback's own
  // message is shown unless it is engineering text or a transport error.
  if (
    error instanceof Error &&
    error.message &&
    !/^\s*\[|RECOUNT_|failed:|^Network Error$/.test(error.message) &&
    !(error as { request?: unknown }).request
  ) {
    return error.message;
  }
  return fallback;
}

export default function CountingSessionPage({
  task:incomingTask,
  recountRecovery:providedRecovery,
  onComplete,
  onFetchLines,
  onFetchFindings,
  onCreateFinding,
  onClaimTask,
  onResolveBarcode,
  onSearchProducts,
  onRecordCount,
  onSkipLine,
  onCloseTask,
  onCreateOpeningLine,
  onCompleteOpening,
  openingInventorySpotlight,
  onExecutionFocusChange,
  suspended:externallySuspended = false,
  floorZones,
}: CountingSessionPageProps) {
  const recovery = providedRecovery;

  const [claimReceipt,setClaimReceipt]=useState<{
   taskId:string;
   scopeKey:string;
   previousGeneration:string|null;
   generation:string;
  }|null>(null);

  const task:CountingTask=(
   recovery&&claimReceipt
   &&claimReceipt.scopeKey===recovery.scopeKey
   &&claimReceipt.taskId===incomingTask.recount_task_id
   &&incomingTask.status==='dispatched'
   &&claimReceipt.previousGeneration===incomingTask.claim_generation
  )?{
   ...incomingTask,
   status:'claimed',
   claim_generation:claimReceipt.generation
  }:incomingTask;

  const recountObserved=useRef<PendingRecount|null>(null);
  const recountClosed=useRef<PendingRecount|null>(null);

  const recountVerified=useRef<
   Awaited<ReturnType<RecountRecovery['resolve']>>|null
  >(null);

  const automaticRecovery=Boolean(recovery?.refreshTask);

  const sameRecount=(a:PendingRecount|null,b:PendingRecount|null)=>
   JSON.stringify(a)===JSON.stringify(b);

  const recountConnection=useRef(
   automaticRecovery&&!navigator.onLine
  );

  const recountEpoch=useRef(0);

  const [recountPaused,setRecountPaused]=useState(
   recountConnection.current
  );

  const [recountStopped,setRecountStopped]=useState('');
  const [recountGuidance,setRecountGuidance]=useState('');

  const pauseRecount=()=>{
   recountEpoch.current++;
   recountConnection.current=true;
   setRecountPaused(true);
  };

  const resumeRecount=()=>{
   recountConnection.current=false;
   setRecountPaused(false);
  };
  const recountInFlight=useRef(false);
  const recountMounted=useRef(true);

  const [recountBlocked,setRecountBlocked]=useState(()=>{
   try{return Boolean(recovery?.read());}
   catch{return Boolean(recovery);}
  });

  const recountLatest=useRef({
   recovery,taskId:task.recount_task_id,
   generation:task.claim_generation,externallySuspended
  });

  recountLatest.current={
   recovery,taskId:task.recount_task_id,
   generation:task.claim_generation,externallySuspended
  };

  const suspended=externallySuspended
   ||Boolean(recovery&&(
    recountBlocked||recountPaused||recountStopped
   ));

  useEffect(()=>{
   recountMounted.current=true;
   return()=>{recountMounted.current=false;};
  },[]);

  const theme = useTheme();
  const locationInputRef = useRef<HTMLInputElement>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);

  // GH-1201 — every dispatched recount (Opening Inventory or ordinary) begins
  // at its Brief; claimed/counting work resumes execution directly.
  const [phase, setPhase] = useState<Phase>(
    task.status === 'dispatched'
      ? 'brief'
      : 'location'
  );
  const [lines, setLines] = useState<CountingLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setError] = useState<string | null>(null);
  const normalRecountConfirmation =
    submitting && recountInFlight.current &&
    !recountPaused && !recountStopped;

  // OC-03: an opening count interrupted by connectivity keeps its execution
  // surface visible (read-only) so preserved progress stays visible. Hard
  // stops (ownership/generation/task change) keep the full-page refusal.
  const openingInterrupted=Boolean(task.purpose==='opening_inventory'&&recovery&&!externallySuspended
   &&!recountStopped&&(recountPaused||(recountBlocked&&!normalRecountConfirmation)));
  const locked=submitting||suspended;
  // SF-UX-FREE-SCAN-CONSOLIDATION-001 A5 — active-session Exit uses the
  // canonical task-based Stow exit sheet. Leaving stays non-mutating.
  const [exitOpen,setExitOpen]=useState(false);
  const interruptionMessage=!openingInterrupted?null:!navigator.onLine
   ?'Connection lost. Counting is paused. Your unsaved counts are kept in this session. Reconnect to continue.'
   :recountBlocked
    ?'Verifying count confirmation. Do not repeat the operation.'
    :'Reconnected. Checking your saved counts before counting resumes.';
  const [isOnline,setIsOnline]=useState(()=>navigator.onLine);
  useEffect(()=>{
   const sync=()=>setIsOnline(navigator.onLine);
   window.addEventListener('online',sync);
   window.addEventListener('offline',sync);
   return()=>{window.removeEventListener('online',sync);window.removeEventListener('offline',sync);};
  },[]);

  const error=recovery&&recountBlocked&&!normalRecountConfirmation
   ?'Count confirmation remains pending. Do not repeat the operation.'
   :localError;
  const [notice, setNotice] = useState<string | null>(null);

  const [locationInput, setLocationInput] = useState('');
  const [scanInput, setScanInput] = useState('');
  const [scanTally, setScanTally] = useState<Record<string, number>>({});
  const [emptyBinConfirmOpen, setEmptyBinConfirmOpen] = useState(false);
  const [quantityTarget, setQuantityTarget] = useState<CountingLine | null>(null);
  const [quantityInput, setQuantityInput] = useState('');
  const [quantityTouched, setQuantityTouched] = useState(false);
  useEffect(() => { setQuantityTouched(false); }, [quantityTarget]);
  const [manualTallyLines, setManualTallyLines] = useState<Set<string>>(() => new Set());
  const [productSearchOpen, setProductSearchOpen] = useState(false);
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<CountingProductIdentity[]>([]);
  const [productSearchBusy, setProductSearchBusy] = useState(false);
  const [productSearchError, setProductSearchError] = useState<string | null>(null);
  useEffect(() => {
    setQuantityTarget(null);
    setQuantityInput('');
    setManualTallyLines(new Set());
    setProductSearchOpen(false);
    setProductQuery('');
    setProductResults([]);
  }, [task.recount_task_id, task.claim_generation]);
  const quantityValue = /^\d+$/.test(quantityInput.trim()) ? Number(quantityInput.trim()) : NaN;
  const quantityValid = Number.isSafeInteger(quantityValue) && quantityValue >= 0 && quantityValue <= 2147483647;
  const tallyStorageKey = useMemo(
    () => scanTallyStorageKey(task.recount_task_id, task.claim_generation),
    [task.recount_task_id, task.claim_generation]
  );
  const verifiedLocationKey = useMemo(
    () => verifiedLocationStorageKey(task.recount_task_id, task.claim_generation),
    [task.recount_task_id, task.claim_generation]
  );

  const [activeBinCode, setActiveBinCode] = useState<string | null>(null);
  const [skipTargetId, setSkipTargetId] = useState<string | null>(null);
  const [skipReason, setSkipReason] = useState<CountingSkipReason | null>(null);
  const [skipNotes, setSkipNotes] = useState('');

  // RECOUNT-EXCEPTIONS-80: findings describe physical observations only.
  // They never alter counted quantity or inventory truth.
  const [, setFindings] = useState<CountingFinding[]>([]);
  const [findingDraft, setFindingDraft] = useState<{
    client_event_id: string;
    line: CountingLine | null;
    lasyncro_variant_id: string;
    location_code: string;
    finding_type: CountingFindingType;
  } | null>(null);
  const [findingQuantity, setFindingQuantity] = useState('1');
  const [findingNotes, setFindingNotes] = useState('');

  // RECOUNT-BINLIST-62 — the domain is location-centric, not line-centric.
  // Lines arrive already sorted into walk order (RECOUNT-WALKORDER-27), so
  // grouping preserves first-appearance order rather than re-sorting: any
  // re-sort here would silently discard the lane ordering the backend built.
  // #1164: an opening_inventory task's bin is its frozen scope location,
  // not something discovered from its (possibly empty) line set.
  const isOpening = task.purpose === 'opening_inventory';
  const openingBinCode = isOpening
    ? task.scope_location_code?.trim() || null
    : null;

  const bins = useMemo<CountingBin[]>(() => {
    const order: string[] = [];
    const grouped = new Map<string, CountingLine[]>();

    if (openingBinCode) {
      grouped.set(openingBinCode, []);
      order.push(openingBinCode);
    }

    for (const line of lines) {
      const existing = grouped.get(line.location_code);

      if (existing) {
        existing.push(line);
      } else {
        grouped.set(line.location_code, [line]);
        order.push(line.location_code);
      }
    }

    return order.map((code) => ({
      location_code: code,
      lines: grouped.get(code) ?? [],
    }));
  }, [lines, openingBinCode]);

  const unresolvedLines = useMemo(
    () => lines.filter((line) => !isResolved(line)),
    [lines]
  );

  const activeBin =
    bins.find((bin) => bin.location_code === activeBinCode) ?? null;
  const activeBinAddress = activeBin && floorZones
    ? formatLocationAddress(activeBin.location_code, floorZones)
    : activeBin?.location_code;

  const activeBinResolved = activeBin
    ? activeBin.lines.filter(isResolved).length
    : 0;

  const activeBinLinesResolved = Boolean(
    activeBin && activeBinResolved === activeBin.lines.length
  );

  // #1164 — Opening Inventory has a deliberate review boundary between
  // recording the physical count and settling it into canonical truth.
  //
  // Do NOT derive this from zero lines: 0 resolved === 0 lines for a fresh
  // empty bin, but that bin must remain scannable until the operator explicitly
  // confirms it empty.
  const openingBinReviewReady = Boolean(
    isOpening &&
      activeBin &&
      activeBin.lines.length > 0 &&
      activeBinLinesResolved
  );

  useEffect(() => {
    let current = true;
    if (!productSearchOpen || !onSearchProducts || suspended || !isOpening) return;
    const query = productQuery.trim();
    setProductResults([]);
    setProductSearchError(null);
    if (query.length < 2) { setProductSearchBusy(false); return; }
    setProductSearchBusy(true);
    const timer = setTimeout(() => {
      onSearchProducts(query).then(results => {
        if (current) setProductResults(results);
      }).catch(() => {
        if (current) setProductSearchError('Products could not be loaded. Try again.');
      }).finally(() => { if (current) setProductSearchBusy(false); });
    }, 175);
    return () => { current = false; clearTimeout(timer); };
  }, [productSearchOpen, productQuery, onSearchProducts, suspended, isOpening, task.recount_task_id, task.claim_generation]);

  const openingRecordedUnits = activeBin
    ? activeBin.lines.reduce(
        (total, line) => total + Number(line.counted_quantity ?? 0),
        0
      )
    : 0;

  const openingRecordedProducts = activeBin
    ? activeBin.lines.filter((line) => line.counted_at !== null).length
    : 0;

  // #1164: an opening bin is finished only by explicit completion — zero
  // resolved of zero discovered lines is not a completed bin, and scanning
  // stays open for further discovery.
  const activeBinComplete = isOpening ? false : activeBinLinesResolved;

  const binsComplete = isOpening
    ? 0
    : bins.filter((bin) => bin.lines.every(isResolved)).length;

  const activeBinNumber = activeBin
    ? bins.findIndex((bin) => bin.location_code === activeBin.location_code) + 1
    : 0;
  const isLocationPhase = phase === 'location';
  const isCountPhase = phase === 'bin';

  // #1164 / WAREHOUSE-FOCUS-SHELL — Opening Inventory task focus begins
  // at the Brief and remains continuous through claim and execution. The
  // parent/session exit owns clearing focus when the task session ends.
  useEffect(() => {
    if (!isOpening) return;
    onExecutionFocusChange?.(true);
  }, [isOpening, onExecutionFocusChange]);

  const firstOpenBin = (fromIndex = 0): CountingBin | null => {
    for (let index = fromIndex; index < bins.length; index += 1) {
      if (bins[index].lines.some((line) => !isResolved(line))) {
        return bins[index];
      }
    }
    return null;
  };

  const updateScanTally = (
    updater: (previous: Record<string, number>) => Record<string, number>
  ) => {
    setScanTally((previous) => {
      const next = normalizeScanTally(updater(previous));
      persistScanTally(tallyStorageKey, next);
      return next;
    });
  };

  const clearLineScanTally = (recountLineId: string) => {
    updateScanTally((previous) => removeLineFromTally(previous, recountLineId));
    setManualTallyLines(previous => { const next = new Set(previous); next.delete(recountLineId); return next; });
  };

  useEffect(() => {
    let cancelled=false;

    void (async () => {
      setLoading(true);
      setError(null);

      // RECOUNT-CLAIM-ABANDONED-131: one-time compatibility migration, must
      // run before either storage key below is read. Only ever applies to a
      // task claimed before the claim_generation column existed and never
      // since reassigned — see migrateLegacyStorageKey's own comment for why
      // that makes this safe.
      if (task.claim_generation === null) {
        migrateLegacyStorageKey(
          legacyScanTallyStorageKey(task.recount_task_id),
          tallyStorageKey
        );
        migrateLegacyStorageKey(
          legacyVerifiedLocationStorageKey(task.recount_task_id),
          verifiedLocationKey
        );
      }

      try {
        const loaded = await onFetchLines(task.recount_task_id);
        const loadedFindings = await onFetchFindings(task.recount_task_id);

        if(cancelled)return;

        setLines(loaded);
        setFindings(loadedFindings);

        const restoredTally = filterTallyForUnresolvedLines(
          readScanTally(tallyStorageKey),
          loaded
        );
        setScanTally(restoredTally);
        persistScanTally(tallyStorageKey, restoredTally);

        // RECOUNT-RESUME-POSITION-72: reopening an in-progress count should
        // resume at its first unresolved bin instead of restarting at brief.
        // Location confirmation is intentionally required again after refresh.
        if (task.status === 'claimed' || task.status === 'counting') {
          const nextUnresolvedLine = loaded.find((line) => !isResolved(line));
          const nextActiveBinCode =
            openingBinCode ??
            nextUnresolvedLine?.location_code ??
            loaded[loaded.length - 1]?.location_code ??
            null;
          const savedVerifiedLocation = sessionStorage.getItem(verifiedLocationKey);
          const locationStillVerified =
            nextActiveBinCode !== null && savedVerifiedLocation === nextActiveBinCode;

          if (savedVerifiedLocation && !locationStillVerified) {
            sessionStorage.removeItem(verifiedLocationKey);
          }

          setActiveBinCode(nextActiveBinCode);
          // #1164: an opening bin always needs its location verified — having
          // no unresolved lines does not mean the bin was physically visited.
          setPhase(
            (!openingBinCode && !nextUnresolvedLine) || locationStillVerified
              ? 'bin'
              : 'location'
          );
        }
      } catch (loadError) {
        if(cancelled)return;
        setError(
          errorMessage(
            loadError,
            'Failed to load this count. Return to Warehouse and try again.'
          )
        );
      } finally {
        if(!cancelled)setLoading(false);
      }
    })();

    return()=>{cancelled=true;};
  }, [task.recount_task_id, onFetchLines, onFetchFindings, tallyStorageKey, verifiedLocationKey, openingBinCode]);

  useEffect(() => {
    if (phase === 'location') {
      setTimeout(() => locationInputRef.current?.focus(), 50);
    }
    if (phase === 'bin' && !openingBinReviewReady) {
      setTimeout(() => scanInputRef.current?.focus(), 50);
    }
  }, [phase, activeBinCode, openingBinReviewReady]);

  useEffect(() => {
    if (!openingBinReviewReady) return;
    setScanInput('');
  }, [openingBinReviewReady]);


  const refreshRecountFence=()=>{
   if(!recovery||recountInFlight.current)return;

   try{
    const pending=recovery.read();

    if(pending&&sameRecount(pending,recountClosed.current)){
     setRecountBlocked(false);
     return;
    }

    if(pending&&!sameRecount(pending,recountObserved.current)){
     recountObserved.current=pending;
     recountVerified.current=null;
     recountClosed.current=null;
    }

    setRecountBlocked(Boolean(
     pending||recountObserved.current||recountVerified.current
    ));
   }catch{
    setRecountBlocked(true);
   }
  };

  useEffect(()=>{
   if(!recovery)return;

   refreshRecountFence();

   window.addEventListener('storage',refreshRecountFence);
   window.addEventListener('focus',refreshRecountFence);

   return()=>{
    window.removeEventListener('storage',refreshRecountFence);
    window.removeEventListener('focus',refreshRecountFence);
   };
  },[recovery]);

  const recountReady=()=>{
   if(!recovery)return true;

   if(suspended||recountInFlight.current
    ||recountConnection.current)return false;

   if(!navigator.onLine){
    if(automaticRecovery)pauseRecount();
    else setError('Waiting for connection.');
    return false;
   }

   try{
    const pending=recovery.read();

    if(pending&&sameRecount(pending,recountClosed.current))
     return true;

    if(pending&&!sameRecount(pending,recountObserved.current)){
     recountObserved.current=pending;
     recountVerified.current=null;
     recountClosed.current=null;
    }

    if(pending||recountObserved.current||recountVerified.current){
     setRecountBlocked(true);
     return false;
    }

    return true;
   }catch{
    setRecountBlocked(true);
    return false;
   }
  };

  const submitOrdinary=async(
   action:RecountAction,
   payload:Record<string,unknown>
  )=>{
   if(!recovery||!recountReady())
    throw new Error('Count operation unavailable.');

   const adapter=recovery;
   const taskId=task.recount_task_id;
   const generation=task.claim_generation;

   const current=()=>recountMounted.current
    &&recountLatest.current.recovery===adapter
    &&recountLatest.current.taskId===taskId
    &&recountLatest.current.generation===generation;

   recountInFlight.current=true;
   setRecountGuidance('');

   const started=recountEpoch.current;

   try{
    const result=await adapter.submit(
     taskId,action,generation,payload,
     recountClosed.current??undefined,
     pending=>{
      if(!current())throw new Error('Count session changed.');

      recountObserved.current=pending;
      recountClosed.current=null;
      recountVerified.current=null;
      setRecountBlocked(true);

      if(recountLatest.current.externallySuspended
       ||recountEpoch.current!==started
       ||!navigator.onLine)
        throw new Error('Count interrupted.');
     }
    );

    if(!current()||result.action!==action)
     throw new Error('Count session changed.');

    const remaining=adapter.read();

    recountObserved.current=remaining;
    recountClosed.current=null;
    recountVerified.current=null;
    setRecountBlocked(Boolean(remaining));

    return result;
   }catch(error){
    if(current()){
     const transport=error as {
      isAxiosError?:boolean;response?:unknown;code?:string
     };

     if(automaticRecovery&&(
      !navigator.onLine||recountEpoch.current!==started
      ||(transport?.isAxiosError&&!transport.response
         &&transport.code!=='ERR_CANCELED')
     ))pauseRecount();

     recountClosed.current=null;

     try{
      const durable=adapter.read();

      if(durable)recountObserved.current=durable;

      setRecountBlocked(Boolean(
       durable||recountObserved.current
      ));
     }catch{
      setRecountBlocked(true);
     }
    }

    throw error;
   }finally{
    recountInFlight.current=false;
   }
  };


  const recoverRecount=async()=>{
   const adapter=recovery;

   if(!adapter?.refreshTask
    ||recountInFlight.current
    ||recountStopped
    ||recountLatest.current.externallySuspended
    ||!navigator.onLine)return;

   recountInFlight.current=true;

   const taskId=task.recount_task_id;
   const generation=task.claim_generation;
   const started=recountEpoch.current;

   // scopeKey is the existing shop:actor:session-generation contract.
   const actor=Number(adapter.scopeKey.split(':')[1]);

   const contextCurrent=()=>recountMounted.current
    &&recountLatest.current.recovery===adapter
    &&recountLatest.current.taskId===taskId;

   const current=()=>contextCurrent()
    &&recountLatest.current.generation===generation
    &&!recountLatest.current.externallySuspended
    &&recountEpoch.current===started
    &&navigator.onLine;

   const stop=(message:string)=>{
    setRecountStopped(message);
    setRecountBlocked(true);
    setNotice(null);
   };

   try{
    if(!Number.isSafeInteger(actor)||actor<=0)
     throw new Error('Count identity unavailable.');

    const durable=adapter.read();

    if(durable&&!sameRecount(durable,recountObserved.current)){
     recountObserved.current=durable;
     recountVerified.current=null;
     recountClosed.current=null;
    }

    const observed=recountObserved.current;

    if(observed&&!recountVerified.current){
     const verified=await adapter.resolve(observed);

     if(!contextCurrent())return;

     // Preserve the receipt even if connection drops during the refresh.
     recountVerified.current=verified;
    }

    if(!current())return;

    const outcome=recountVerified.current;
    const pending=outcome?.pending;
    const request=pending?.request;
    const ownTask=request?.task_id===taskId;

    if(pending&&pending.userId!==actor)
     throw new Error('Count identity changed.');

    const remaining=adapter.read();

    if(remaining&&(
     !pending||!sameRecount(remaining,pending)
    )){
     recountObserved.current=remaining;
     recountVerified.current=null;
     recountClosed.current=null;
     setRecountBlocked(true);
     return;
    }

    if(outcome?.status==='recorded'&&ownTask&&request){
     const result=outcome.result;

     const sameGeneration=result.action==='claim'
      ?request.claim_generation===generation
       ||result.result.claim_generation===generation
      :request.claim_generation===generation;

     if(result.action!==request.action||!sameGeneration){
      stop('Count ownership changed. Return to Warehouse.');
      return;
     }
    }

    // Finishing is confirmed only by its invariant receipt.
    // A completed task may legitimately disappear from the active list.
    if(outcome?.status==='recorded'
     &&ownTask&&outcome.result.action==='finish'){
     sessionStorage.removeItem(
      scanTallyStorageKey(taskId,request!.claim_generation)
     );
     sessionStorage.removeItem(
      verifiedLocationStorageKey(taskId,request!.claim_generation)
     );

     recountObserved.current=null;
     recountVerified.current=null;
     recountClosed.current=null;

     setScanTally({});
     setRecountBlocked(false);
     resumeRecount();

     onComplete(task.label);
     return;
    }

    // Never restore another task's terminally closed operation here.
    if(outcome?.status==='not_committed'&&!ownTask&&remaining){
     stop('A previous count must be resumed before starting this count.');
     return;
    }

    const freshLines=await onFetchLines(taskId);

    if(!current())return;

    const freshFindings=await onFetchFindings(taskId);

    if(!current())return;

    const freshTask=await adapter.refreshTask(taskId);

    if(!current())return;

    const latestFence=adapter.read();

    if(!sameRecount(latestFence,remaining)){
     recountObserved.current=latestFence??pending??null;
     recountVerified.current=null;
     recountClosed.current=null;
     setRecountBlocked(true);
     return;
    }

    const expectedGeneration=
     outcome?.status==='recorded'
      &&ownTask&&outcome.result.action==='claim'
       ?outcome.result.result.claim_generation
       :generation;

    const claimable=task.status==='dispatched'
     &&!(outcome?.status==='recorded'
          &&ownTask&&outcome.result.action==='claim');

    const eligible=Boolean(freshTask
     &&freshTask.recount_task_id===taskId
     &&freshTask.claim_generation===expectedGeneration
     &&(
      claimable
       ?freshTask.status==='dispatched'
        &&freshTask.claimed_by===null
        &&(freshTask.assigned_to===null
           ||freshTask.assigned_to===actor)
       :['claimed','counting'].includes(freshTask.status)
        &&freshTask.claimed_by===actor
        &&expectedGeneration!==null
     ));

    if(!eligible){
     stop('Count ownership changed. Return to Warehouse.');
     return;
    }

    if(!Array.isArray(freshLines)||!Array.isArray(freshFindings))
     throw new Error('Current count could not be verified.');

    if (isOpening && ownTask && request?.action === 'count'
      && outcome?.status === 'not_committed') {
      const target = freshLines.find(line => line.recount_line_id === request.payload.line_id);
      const superseded = freshLines.some(line => line.recount_of_line_id === request.payload.line_id);
      // OC-02: a saved-count correction targets an already-resolved line by design.
      if (!target || superseded || (isResolved(target) && request.payload.correction !== true)) {
        stop('This item changed. Your count is kept. Return to Warehouse.');
        return;
      }
    }

    // GH-1341: keep the operator's row order stable across reconnects.
    setLines(previous => preserveLineOrder(previous, freshLines));
    setFindings(freshFindings);

    const tallyKey=scanTallyStorageKey(
     taskId,expectedGeneration
    );

    const locationKey=verifiedLocationStorageKey(
     taskId,expectedGeneration
    );

    const restored=filterTallyForUnresolvedLines(
     readScanTally(tallyKey),freshLines
    );

    setScanTally(restored);
    persistScanTally(tallyKey,restored);

    setError(null);
    setNotice(null);
    setRecountGuidance('');

    if(outcome?.status==='recorded'){
     recountObserved.current=null;
     recountVerified.current=null;
     recountClosed.current=null;

     if(ownTask){
      const recorded=outcome.result;

      if(recorded.action==='claim'){
       setClaimReceipt({
        taskId,
        scopeKey:adapter.scopeKey,
        previousGeneration:request!.claim_generation,
        generation:recorded.result.claim_generation
       });

       if(generation!==expectedGeneration)setLoading(true);
      }

      if(recorded.action==='count'){
       setQuantityTarget(null);
       setQuantityInput('');
       setNotice('Count confirmed.');
      }

      if(recorded.action==='skip'){
       setSkipTargetId(null);
       setSkipReason(null);
       setSkipNotes('');
       setNotice('Skipped item confirmed.');
      }

      if(recorded.action==='finding'){
       setFindingDraft(null);
       setFindingQuantity('1');
       setFindingNotes('');
       setNotice('Finding confirmed.');
      }
     }

    }else if(outcome?.status==='not_committed'
     &&ownTask&&pending&&request
     &&latestFence&&sameRecount(latestFence,pending)){

     // A terminal receipt permits replacement, not blind repetition.
     recountClosed.current=latestFence;
     recountObserved.current=latestFence;
     recountVerified.current=null;

     const p=request.payload;

     const line=freshLines.find(
      l=>l.recount_line_id===p.line_id
     );

     const targetBin=request.action==='finding'
      ?String(p.location_code)
      :line?.location_code;

     const validLocation=Boolean(targetBin
      &&freshLines.some(l=>l.location_code===targetBin));

     const restoreLocation=()=>{
      if(!targetBin)return;

      setActiveBinCode(targetBin);

      if(sessionStorage.getItem(locationKey)===targetBin){
       setPhase('bin');
      }else{
       sessionStorage.removeItem(locationKey);
       setLocationInput('');
       setPhase('location');
      }
     };

     setQuantityTarget(null);
     setQuantityInput('');
     setSkipTargetId(null);
     setSkipReason(null);
     setSkipNotes('');
     setFindingDraft(null);
     setFindingQuantity('1');
     setFindingNotes('');

     if(request.claim_generation===generation){
      if(request.action==='claim'){
       setPhase('brief');
      }

      if(request.action==='count'
       &&line&&validLocation&&(
        p.correction===true
          ?Boolean(line.counted_at)
          :!isResolved(line)
       )){
       restoreLocation();

       if(p.count_method==='bin_quantity'){
        setQuantityTarget(line);
        setQuantityInput(String(p.counted_quantity));
       }else{
        const next={
         ...restored,
         [line.recount_line_id]:Number(p.counted_quantity)
        };

        setScanTally(next);
        persistScanTally(tallyKey,next);
       }
      }

      if(request.action==='skip'
       &&line&&!isResolved(line)&&validLocation){
       restoreLocation();
       setSkipTargetId(line.recount_line_id);
       setSkipReason(p.skip_reason as CountingSkipReason);
       setSkipNotes(String(p.notes??''));
      }

      if(request.action==='finding'&&validLocation){
       const unexpected=p.finding_type==='unexpected_item';

       const matches=unexpected
        ?p.line_id===null
        :Boolean(line
         &&line.lasyncro_variant_id===p.lasyncro_variant_id
         &&line.location_code===p.location_code
         &&(line.counted_quantity==null
            ||Number(p.quantity)<=line.counted_quantity));

       if(matches){
        restoreLocation();

        setFindingDraft({
         client_event_id:String(p.client_event_id),
         line:unexpected?null:line!,
         lasyncro_variant_id:String(p.lasyncro_variant_id),
         location_code:String(p.location_code),
         finding_type:p.finding_type as CountingFindingType
        });

        setFindingQuantity(String(p.quantity));
        setFindingNotes(String(p.notes??''));
       }
      }
     }

     setRecountGuidance(
      'Previous action was not recorded. Verify the count and confirm again.'
     );

    }else if(outcome?.status==='not_committed'){
     // Another tab removed the old fence. Do not resurrect its inputs.
     recountObserved.current=null;
     recountVerified.current=null;
     recountClosed.current=null;

     setQuantityTarget(null);
     setQuantityInput('');
     setSkipTargetId(null);
     setSkipReason(null);
     setSkipNotes('');
     setFindingDraft(null);
     setFindingQuantity('1');
     setFindingNotes('');

     setRecountGuidance('Count refreshed. Verify current stock.');
    }

    setRecountBlocked(false);
    resumeRecount();

   }catch{
    if(contextCurrent()){
     // Failed reads cannot reopen the scanner or imply completion.
     setRecountBlocked(true);
    }
   }finally{
    recountInFlight.current=false;
   }
  };

  const recoverRecountRef=useRef(recoverRecount);
  recoverRecountRef.current=recoverRecount;

  useEffect(()=>{
   if(!automaticRecovery)return;

   const offline=()=>pauseRecount();

   window.addEventListener('offline',offline);

   if(!navigator.onLine)offline();

   return()=>window.removeEventListener('offline',offline);
  },[automaticRecovery]);

  useEffect(()=>{
   if(!automaticRecovery||externallySuspended
    ||recountStopped||(!recountBlocked&&!recountPaused))return;

   const probe=()=>{void recoverRecountRef.current();};

   probe();

   window.addEventListener('online',probe);
   window.addEventListener('storage',probe);

   const timer=window.setInterval(probe,5000);

   return()=>{
    window.removeEventListener('online',probe);
    window.removeEventListener('storage',probe);
    window.clearInterval(timer);
   };
  },[
   automaticRecovery,externallySuspended,
   recountBlocked,recountPaused,recountStopped,isOpening && submitting
  ]);

  const handleStart = async () => {
    if (submitting || loading || !recountReady()) return;

    setSubmitting(true);
    setError(null);

    try {
      if (task.status === 'dispatched') {
        if(recovery && !isOpening){
          const result=await submitOrdinary('claim',{});

          if(result.action!=='claim')
            throw new Error('Claim could not be verified.');

          setLoading(true);

          setClaimReceipt({
            taskId:task.recount_task_id,
            scopeKey:recovery.scopeKey,
            previousGeneration:task.claim_generation,
            generation:result.result.claim_generation
          });

          // Re-enter through the existing generation-scoped loader.
          return;
        }

        await onClaimTask(task.recount_task_id);
        if (isOpening && recovery) {
          const claimed = await recovery.refreshTask?.(task.recount_task_id);
          const actor = Number(recovery.scopeKey.split(':')[1]);
          if (!claimed || claimed.recount_task_id !== task.recount_task_id
            || claimed.claimed_by !== actor || !['claimed', 'counting'].includes(claimed.status)
            || !claimed.claim_generation
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claimed.claim_generation)) {
            throw new Error('Count ownership could not be verified. Return to Warehouse.');
          }
          setLoading(true);
          setClaimReceipt({ taskId: task.recount_task_id, scopeKey: recovery.scopeKey,
            previousGeneration: task.claim_generation, generation: claimed.claim_generation });
          return;
        }
      }

      const next = firstOpenBin();
      const nextActiveBinCode =
        openingBinCode ??
        next?.location_code ??
        bins[bins.length - 1]?.location_code ??
        null;
      const savedVerifiedLocation = sessionStorage.getItem(verifiedLocationKey);
      const locationStillVerified =
        nextActiveBinCode !== null && savedVerifiedLocation === nextActiveBinCode;

      if (savedVerifiedLocation && !locationStillVerified) {
        sessionStorage.removeItem(verifiedLocationKey);
      }

      setActiveBinCode(nextActiveBinCode);
      setPhase(
        (!openingBinCode && !next) || locationStillVerified ? 'bin' : 'location'
      );
    } catch (startError) {
      setError(
        errorMessage(
          startError,
          'Failed to start this count. Return to Warehouse and try again.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

  const autoStartedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (loading || (recovery && suspended)) return;

    // #1164 / GH-1201 — assignment is not execution. A dispatched task
    // (Opening Inventory or ordinary) stays on its Brief until the operator
    // explicitly claims and starts it. Already-claimed/counting work keeps the
    // existing resume behavior.
    if (task.status === 'dispatched') return;

    if (autoStartedForRef.current === task.recount_task_id) return;
    autoStartedForRef.current = task.recount_task_id;
    void handleStart();
  }, [loading, task.recount_task_id, task.status, isOpening, recovery, suspended]);

  const handleLocation = () => {
    if (!recountReady()) return;
    if (!activeBin) {
      setError('No location is active. Return to Warehouse and try again.');
      return;
    }

    if (!locationMatches(locationInput, activeBin.location_code)) {
      setError(`Wrong bin. Go to ${activeBin.location_code}.`);
      return;
    }

    setError(null);
    setLocationInput('');
    sessionStorage.setItem(verifiedLocationKey, activeBin.location_code);
    setPhase('bin');
  };

  const handleChooseOpeningProduct = async (product: CountingProductIdentity) => {
    if (!isOpening || !activeBin || !productSearchOpen || submitting || suspended || !recountReady()) return;
    const epoch = recountEpoch.current;
    const current = () => recountMounted.current && recountLatest.current.taskId === task.recount_task_id &&
      recountLatest.current.generation === task.claim_generation && !recountLatest.current.externallySuspended &&
      recountEpoch.current === epoch && navigator.onLine;
    const existing = activeBin.lines.find(line => line.lasyncro_variant_id === product.lasyncro_variant_id);
    if (existing && isResolved(existing)) {
      setProductSearchError('This product has already been counted.');
      return;
    }
    setSubmitting(true);
    setProductSearchError(null);
    try {
      if (!existing) {
        const created = await onCreateOpeningLine(task.recount_task_id, { lasyncro_variant_id: product.lasyncro_variant_id });
        if (!current()) return;
        if (created.lasyncro_variant_id !== product.lasyncro_variant_id || created.location_code !== activeBin.location_code) {
          throw new Error('Product identity could not be confirmed.');
        }
        let refreshed: CountingLine[] | null = null;
        try { refreshed = await onFetchLines(task.recount_task_id); } catch { /* discovery succeeded; retain its canonical identity */ }
        if (!current()) return;
        setLines(previous => mergeOpeningLine(refreshed ?? previous, created).map(line =>
          line.recount_line_id === created.recount_line_id ? { ...line,
            product_title: line.product_title ?? product.product_title,
            variant_title: line.variant_title ?? product.variant_title, sku: line.sku ?? product.sku,
            image_url: line.image_url ?? product.image_url } : line));
      }
      if (!current()) return;
      // Identity selection never increments or resets an existing provisional tally.
      setProductSearchOpen(false);
      setScanInput('');
      setTimeout(() => scanInputRef.current?.focus(), 50);
    } catch (error) {
      if (current()) setProductSearchError(errorMessage(error, 'Product could not be selected. Try again.'));
    } finally { setSubmitting(false); }
  };

  // A scan does not commit anything on its own -- unlike stow, a count needs a
  // quantity. The scan only identifies which row the operator is standing in
  // front of and moves focus into that row's input.
  const handleScan = async () => {
    if (!recountReady()) return;
    const scanned = scanInput.trim();

    if (
      suspended ||
      !activeBin ||
      !scanned ||
      submitting ||
      openingBinReviewReady || quantityTarget !== null || productSearchOpen
    ) {
      return;
    }

    setSubmitting(true);
    setError(null);

    const scanEpoch=recountEpoch.current;

    try {
      const resolved = await onResolveBarcode(scanned);

      if(automaticRecovery&&(
       !recountMounted.current
       ||recountConnection.current
       ||recountLatest.current.externallySuspended
       ||recountLatest.current.taskId!==task.recount_task_id
       ||recountLatest.current.generation!==task.claim_generation
       ||recountLatest.current.recovery!==recovery
       ||scanEpoch!==recountEpoch.current
       ||!navigator.onLine
      ))return;

      if (!resolved) {
        setError('Barcode not recognised. Try again.');
        return;
      }

      const match = activeBin.lines.find(
        (line) => line.lasyncro_variant_id === resolved.lasyncro_variant_id
      );

      if (!match && isOpening) {
        // #1164: opening inventory has no expectation to be "unexpected"
        // against — a known variant found in the bin becomes a count line.
        // The server anchors it to the task bin; the scan counts one unit.
        const created = await onCreateOpeningLine(task.recount_task_id, {
          lasyncro_variant_id: resolved.lasyncro_variant_id,
        });

        let refreshed: CountingLine[] | null = null;
        try {
          refreshed = await onFetchLines(task.recount_task_id);
        } catch {
          // The line exists server-side; keep counting from local state.
        }

        setLines((previous) => mergeOpeningLine(refreshed ?? previous, created));
        updateScanTally((previous) => ({
          ...previous,
          [created.recount_line_id]: (previous[created.recount_line_id] ?? 0) + 1,
        }));
        setScanInput('');
        setTimeout(() => scanInputRef.current?.focus(), 50);
        return;
      }

      if (!match) {
        // A resolved barcode physically observed in this bin is evidence,
        // even when the recount line set did not expect it here.
        setFindingDraft({
          client_event_id: crypto.randomUUID(),
          line: null,
          lasyncro_variant_id: resolved.lasyncro_variant_id,
          location_code: activeBin.location_code,
          finding_type: 'unexpected_item',
        });
        setFindingQuantity('1');
        setFindingNotes('');
        setScanInput('');
        return;
      }

      if (isOpening && isResolved(match)) {
        // OC-02: a saved count is replaced only through Edit quantity; a rescan never adds to it.
        setNotice('This product is already counted. Use Edit quantity to change its saved total.');
        setScanInput('');
        setTimeout(() => scanInputRef.current?.focus(), 50);
        return;
      }

      updateScanTally((previous) => ({
        ...previous,
        [match.recount_line_id]: (previous[match.recount_line_id] ?? 0) + 1,
      }));
      setScanInput('');
      setTimeout(() => scanInputRef.current?.focus(), 50);
    } catch (scanError) {
      const transport=scanError as {
       isAxiosError?:boolean;response?:unknown;code?:string
      };

      if(automaticRecovery&&(
       !navigator.onLine
       ||(transport?.isAxiosError&&!transport.response
          &&transport.code!=='ERR_CANCELED')
      ))pauseRecount();

      setError(
        errorMessage(scanError, 'Barcode could not be resolved. Try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveLine = async (
    line: CountingLine,
    quantity: number,
    method: 'unit_scan' | 'bin_quantity' = 'unit_scan'
  ): Promise<boolean> => {
    if (submitting || suspended || !recountReady()) return false;
    if (isOpening && !recovery) {
      setError('Count saving is unavailable. Return to Warehouse.');
      return false;
    }

    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      setError('Enter a valid whole-number quantity.');
      return false;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      let replacementLineId = line.recount_line_id;

      if(recovery){
        // OC-02: saved opening counts reuse the ordinary correction path.
        const correction =
          method === 'bin_quantity' && Boolean(line.counted_at);

        const result = await submitOrdinary('count',{
          line_id:line.recount_line_id,
          counted_quantity:quantity,
          count_method:method,
          ...(correction ? { correction: true } : {})
        });

        if(correction){
          if(result.action !== 'count' ||
             !result.result.replacement_line_id)
            throw new Error('Count correction could not be verified.');

          replacementLineId = result.result.replacement_line_id;
        }
      }else{
        await onRecordCount(task.recount_task_id, line.recount_line_id, {
          counted_quantity: quantity,
          count_method: method,
        });
      }

      setLines((previous) =>
        previous.map((entry) =>
          entry.recount_line_id === line.recount_line_id
            ? {
                ...entry,
                recount_line_id: replacementLineId,
                counted_quantity: quantity,
                count_method: method,
                counted_at: new Date().toISOString(),
                skip_reason: null,
                skipped_at: null,
              }
            : entry
        )
      );

      clearLineScanTally(line.recount_line_id);
      setTimeout(() => scanInputRef.current?.focus(), 50);
      return true;
    } catch (countError) {
      setError(
        errorMessage(
          countError,
          'Count could not be saved. Check the connection and try again.'
        )
      );
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  const canConfirmAtLocation = (locationCode: string) =>
    !recovery || (phase === 'bin' && activeBinCode === locationCode);

  const handleConfirmQuantity = async () => {
    if (!recountReady()) return;
    if (!quantityTarget || !quantityValid || suspended || submitting
      || !canConfirmAtLocation(quantityTarget.location_code)) return;
    if (isOpening && !quantityTarget.counted_at) {
      // A total replaces provisional units. Only Save Bin Count submits it.
      updateScanTally(previous => ({ ...previous, [quantityTarget.recount_line_id]: quantityValue }));
      setManualTallyLines(previous => new Set(previous).add(quantityTarget.recount_line_id));
      setQuantityTarget(null);
      setQuantityInput('');
      setTimeout(() => scanInputRef.current?.focus(), 50);
      return;
    }
    if (await handleResolveLine(quantityTarget, quantityValue, 'bin_quantity')) {
      setQuantityTarget(null);
      setQuantityInput('');
    }
  };

  const handleFinishBin = async () => {
    if (!recountReady()) return;
    if (!activeBin || submitting) return;

    if (!isOpening && activeBin.lines.some(
      (line) => !isResolved(line) &&
        (scanTally[line.recount_line_id] ?? 0) <= 0
    )) {
      setError(
        "Some products haven't been counted. Count them or select None Here."
      );
      return;
    }

    for (const line of activeBin.lines) {
      if (isResolved(line)) continue;

      const ok = await handleResolveLine(
        line,
        scanTally[line.recount_line_id] ?? 0,
        isOpening && manualTallyLines.has(line.recount_line_id) ? 'bin_quantity' : 'unit_scan'
      );

      if (!ok) break;
    }
  };

  const handleSkip = async () => {
    if (!recountReady()) return;
    if (!skipTargetId || !skipReason || submitting) return;

    if (skipReason === 'other' && !skipNotes.trim()) {
      setError('Add a short note for Other.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const params={
        skip_reason:skipReason,
        ...(skipNotes.trim()?{notes:skipNotes.trim()}:{})
      };

      if(recovery && !isOpening){
        await submitOrdinary('skip',{
          line_id:skipTargetId,...params
        });
      }else{
        await onSkipLine(task.recount_task_id,skipTargetId,params);
      }

      setLines((previous) =>
        previous.map((entry) =>
          entry.recount_line_id === skipTargetId
            ? {
                ...entry,
                counted_quantity: null,
                counted_at: null,
                skip_reason: skipReason,
                skipped_at: new Date().toISOString(),
              }
            : entry
        )
      );

      clearLineScanTally(skipTargetId);
      setSkipTargetId(null);
      setSkipReason(null);
      setSkipNotes('');
      setTimeout(() => scanInputRef.current?.focus(), 50);
    } catch (skipError) {
      setError(
        errorMessage(skipError, 'This item could not be skipped. Try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleNextBin = () => {
    if (!recountReady()) return;
    if (!activeBin) return;

    const currentIndex = bins.findIndex(
      (bin) => bin.location_code === activeBin.location_code
    );

    const next = firstOpenBin(currentIndex + 1) ?? firstOpenBin(0);

    setError(null);
    setLocationInput('');
    setScanInput('');
    sessionStorage.removeItem(verifiedLocationKey);

    if (!next) {
      setPhase('bin');
      return;
    }

    setActiveBinCode(next.location_code);
    setPhase('location');
  };

  const handleSaveFinding = async () => {
    if (!recountReady()) return;
    if (!findingDraft || submitting
      || !canConfirmAtLocation(findingDraft.location_code)) return;

    const rawQuantity = findingQuantity.trim();

    if (!/^\d+$/.test(rawQuantity)) {
      setError('Enter a positive whole-number quantity.');
      return;
    }

    const quantity = Number(rawQuantity);

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      setError('Enter a positive whole-number quantity.');
      return;
    }

    if (
      findingDraft.line?.counted_quantity !== null &&
      findingDraft.line?.counted_quantity !== undefined &&
      quantity > findingDraft.line.counted_quantity
    ) {
      setError('Defect quantity cannot exceed the physical quantity counted.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const params = {
        client_event_id: findingDraft.client_event_id,
        recount_line_id: findingDraft.line?.recount_line_id ?? null,
        lasyncro_variant_id: findingDraft.lasyncro_variant_id,
        location_code: findingDraft.location_code,
        finding_type: findingDraft.finding_type,
        quantity,
        ...(findingNotes.trim() ? { notes: findingNotes.trim() } : {}),
      };

      let created:CountingFinding;

      if(recovery && !isOpening){
        const {recount_line_id,...payload}=params;

        const result=await submitOrdinary('finding',{
          ...payload,line_id:recount_line_id
        });

        if(result.action!=='finding')
          throw new Error('Finding could not be verified.');

        created=result.result;
      }else{
        created=await onCreateFinding(task.recount_task_id,params);
      }

      setFindings((previous) => [...previous, created]);
      setFindingDraft(null);
      setFindingQuantity('1');
      setFindingNotes('');

      setTimeout(() => scanInputRef.current?.focus(), 50);
    } catch (findingError) {
      setError(
        errorMessage(
          findingError,
          'This physical finding could not be saved. Try again.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinish = async () => {
    if (!recountReady()) return;
    if (unresolvedLines.length > 0 || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      // The operator session deliberately ignores review/variance details.
      // Blind counting ends with a simple acknowledgement that the task
      // reached the server.
      if(recovery && !isOpening){
        await submitOrdinary('finish',{});
      }else{
        await onCloseTask(task.recount_task_id);
      }
      sessionStorage.removeItem(tallyStorageKey);
      sessionStorage.removeItem(verifiedLocationKey);
      setScanTally({});
      onComplete(task.label);
    } catch (closeError) {
      setError(
        errorMessage(closeError, 'Count could not be finished. Try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  // GH-1341: completing an opening bin settles its count, so both the empty and
  // the counted case confirm first through the canonical decision modal.
  const handleRequestBinCompletionConfirmation = () => {
    if (!activeBin || submitting) return;

    if (scanInput.trim()) {
      setError(
        activeBin.lines.length === 0
          ? 'Submit or clear the product scan before confirming this bin is empty.'
          : 'Submit or clear the product scan before completing this bin.'
      );
      return;
    }

    setError(null);
    setEmptyBinConfirmOpen(true);
  };

  // #1164: explicit operator completion of a verified opening bin — the
  // physical-truth boundary. Never routed through the generic close.
  const handleCompleteOpening = async () => {
    if (!recountReady()) return;
    if (!activeBin || unresolvedLines.length > 0 || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      await onCompleteOpening(task.recount_task_id);
      sessionStorage.removeItem(tallyStorageKey);
      sessionStorage.removeItem(verifiedLocationKey);
      setScanTally({});
      onComplete(task.label);
    } catch (completeError) {
      setError(
        errorMessage(completeError, 'This bin could not be completed. Try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmEmptyOpeningBin = () => {
    if (submitting) return;
    setEmptyBinConfirmOpen(false);
    void handleCompleteOpening();
  };

  // RC04-A (F15): resuming from the Ops Console returns focus to the scanner
  // for the current phase.
  useEffect(() => {
    if (suspended) return;
    const target = phase === 'bin' ? scanInputRef : phase === 'location' ? locationInputRef : null;
    if (target) setTimeout(() => target.current?.focus(), 50);
  }, [suspended]); // eslint-disable-line react-hooks/exhaustive-deps

  // RC04-A (F15): the Ops Console owns input while open. Hooks above keep
  // every piece of session state; nothing here can receive a scan.
  if (externallySuspended) return null;

  if(recovery&&(
    recountPaused||recountStopped||
    (recountBlocked&&!normalRecountConfirmation)
  )&&!(openingInterrupted&&!loading&&phase!=='brief')){
    return (
      <Box sx={{p:3,maxWidth:720,mx:'auto'}}>
        <Alert severity="warning" role="status">
          {recountStopped||(!navigator.onLine
            ?'Waiting for connection. Count preserved.'
            :recountBlocked
             ?'Verifying count confirmation. Do not repeat the operation.'
             :'Verifying current count.')}
        </Alert>
      </Box>
    );
  }

  if (loading) {
    return (
      <Box sx={{ p: '30px 24px', maxWidth: 720, mx: 'auto' }}>
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 10 }}>
          <CircularProgress size={26} />
        </Box>
      </Box>
    );
  }

  // #1164 — initial Opening Inventory mirrors the Receive execution
  // boundary: opening assigned work shows a Brief first. Claim succeeds
  // before any location/product scanner surface becomes available.
  // GH-1201 — ordinary dispatched recounts share this Brief with their own
  // copy; the Shopify-reference notice stays Opening Inventory only.
  if (phase === 'brief') {
    const briefFacts = isOpening
      ? [
          ['Action', 'Brief'],
          ['Task', task.label],
          ['Location', openingBinCode ?? 'Unavailable'],
          ['Next', 'Claim & start count'],
        ]
      : [
          ['Action', 'Brief'],
          ['Task', task.label],
          ['Locations', loading ? '—' : String(bins.length)],
          ['Next', 'Claim & start count'],
        ];
    const briefSteps = isOpening
      ? [
          `Go to bin ${openingBinCode ?? 'shown for this task'} and scan its label.`,
          'Scan each product you physically find there.',
          'Complete the bin when the physical count is finished.',
        ]
      : [
          'Go to the first location and scan its bin label.',
          'Count the products physically present there.',
          'Complete each location until the inventory check is finished.',
        ];


    // WMS-BRIEF-SYSTEM-01A — composition comes from the shared WMS Brief;
    // copy, claim/start and Leave count semantics are unchanged.
    return (
      <WmsSessionBrief
        eyebrow={task.label}
        title={isOpening ? 'Count opening inventory' : 'Count inventory'}
        description={
          isOpening
            ? 'Establish the physical starting stock for this warehouse bin.'
            : 'Count what is physically in the selected locations and compare it with system stock.'
        }
        facts={briefFacts.map(([label, value]) => ({ label, value }))}
        steps={briefSteps}
        notice={
          isOpening && (
            <Alert severity="info" sx={{ mb: 2 }}>
              Shopify stock is a reference only. Your physical warehouse count is
              what LaSyncro records as the opening stock for this bin.
            </Alert>
          )
        }
        error={error}
        primaryAction={
          <Button
            variant="contained"
            size="large"
            onClick={() => { void handleStart(); }}
            disabled={submitting}
            sx={{
              ...WMS_TIER1_ACTION_SX,
              borderRadius: '6px',
              fontWeight: 700,
            }}
          >
            {submitting ? 'Claiming…' : 'Claim & Start Count'}
          </Button>
        }
        secondaryAction={
          /* #1164 — the protected shell hides app chrome from the Brief on,
             so the Brief carries its own non-mutating exit (session exit
             only: no claim, reassignment, count or close). GH-1201 — the
             ordinary Brief uses the same non-mutating exit. */
          <Button
            variant="text"
            size="small"
            onClick={() => onComplete()}
            disabled={submitting}
            sx={{ minWidth: 'auto', px: 0, fontSize: 11, textTransform: 'none' }}
          >
            Leave count
          </Button>
        }
      />
    );
  }

  const renderRow = (line: CountingLine) => {
    const counted = line.counted_at !== null;
    const skipped = line.skipped_at !== null;
    const resolved = counted || skipped;

    return (
      <Box
        key={line.recount_line_id}
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1.25,
          py: 0.75,
          borderBottom: '1px solid var(--rule)',
        }}
      >
        {/* GH-1341 UX-16: saved status dims identity only; actions keep their
            own enabled/disabled styling. */}
        <Box
          sx={{
            opacity: resolved ? 0.6 : 1,
            width: 32,
            height: 32,
            flexShrink: 0,
            borderRadius: '4px',
            bgcolor: 'var(--surface)',
            border: '1px solid var(--rule)',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {line.image_url ? (
            <Box
              component="img"
              src={line.image_url}
              alt=""
              sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <PackageCheck size={14} color="var(--ink-4)" />
          )}
        </Box>

        <Box sx={{ flex: 1, minWidth: 0, opacity: resolved ? 0.6 : 1 }}>
          <Typography
            sx={{
              fontSize: 12,
              lineHeight: 1.35,
              color: 'var(--ink)',
              whiteSpace: 'nowrap',
              flexWrap: 'wrap',
              width: { xs: '100%', sm: 'auto' },
              justifyContent: 'flex-end',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {line.product_title ?? 'Product'}
            {line.variant_title && line.variant_title !== 'Default Title'
              ? ` · ${line.variant_title}`
              : ''}
          </Typography>

          <Typography
            sx={{
              fontSize: 11,
              lineHeight: 1.35,
              fontFamily: 'monospace',
              color: 'var(--ink-4)',
            }}
          >
            {line.sku ?? 'No SKU'}
          </Typography>
        </Box>

        {counted && (
          <Typography
            sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', width: 72, textAlign: 'right' }}
          >
            {line.counted_quantity}
          </Typography>
        )}

        {counted && recovery && (!isOpening || ['claimed', 'counting'].includes(task.status)) && (
          <Button
            size="small"
            variant="text"
            disabled={locked}
            onClick={() => {
              setError(null);
              setQuantityInput(String(line.counted_quantity));
              setQuantityTarget(line);
            }}
            sx={{ color: 'var(--accent)', fontSize: 11 }}
          >
            Edit quantity
          </Button>
        )}

        {counted && Number(line.counted_quantity) > 0 && (
          <Button
            size="small"
            variant="text"
            onClick={() => {
              setError(null);
              setFindingDraft({
                client_event_id: crypto.randomUUID(),
                line,
                lasyncro_variant_id: line.lasyncro_variant_id,
                location_code: line.location_code,
                finding_type: 'product_defect',
              });
              setFindingQuantity('1');
              setFindingNotes('');
            }}
            disabled={locked}
            sx={{ minWidth: 'auto', px: 0.75, fontSize: 11 }}
          >
            Report defect
          </Button>
        )}

        {skipped && (
          <Typography
            sx={{ fontSize: 11, color: 'var(--ink-3)', width: 72, textAlign: 'right' }}
          >
            Skipped
          </Typography>
        )}

        {!resolved && (
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {(scanTally[line.recount_line_id] ?? 0) > 0 && (
              <Button
                size="small"
                onClick={() =>
                  updateScanTally((previous) => ({
                    ...previous,
                    [line.recount_line_id]: Math.max(
                      0,
                      (previous[line.recount_line_id] ?? 0) - 1
                    ),
                  }))
                }
                disabled={locked}
                aria-label="Undo last scan"
                sx={{ minWidth: 24, px: 0.25 }}
              >
                <Minus size={13} />
              </Button>
            )}

            <Typography
              sx={{
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--ink)',
                minWidth: 20,
                textAlign: 'right',
              }}
            >
              {!isOpening && (scanTally[line.recount_line_id] ?? 0) === 0
                ? 'Not counted'
                : (scanTally[line.recount_line_id] ?? 0)}
            </Typography>

            {(scanTally[line.recount_line_id] ?? 0) === 0 && (
              <Button
                size="small"
                variant="contained"
                onClick={() => void handleResolveLine(line, 0)}
                disabled={locked}
                sx={{ ...WMS_TIER1_ACTION_SX, minWidth: 'auto', px: 0.75, fontSize: 11 }}
              >
                None here
              </Button>
            )}

            {(
              <Button
                size="small"
                variant="text"
                disabled={locked || (!isOpening && (scanTally[line.recount_line_id] ?? 0) > 0)}
                onClick={() => {
                  setError(null);
                  setQuantityInput(isOpening && scanTally[line.recount_line_id] !== undefined ? String(scanTally[line.recount_line_id]) : '');
                  setQuantityTarget(line);
                }}
                sx={{ minWidth: 'auto', px: 0.75, fontSize: 11 }}
              >
                Enter quantity
              </Button>
            )}

            <Button
              size="small"
              variant="text"
              onClick={() => {
                setError(null);
                setSkipReason(null);
                setSkipNotes('');
                setSkipTargetId(line.recount_line_id);
              }}
              disabled={locked}
              sx={{ minWidth: 'auto', px: 0.5, fontSize: 11 }}
            >
              Can't count
            </Button>
          </Box>
        )}
      </Box>
    );
  };

  return (
    <Box sx={{ py: { xs: 2, md: 3 }, px: { xs: 2, md: 3 }, maxWidth: 600, mx: 'auto', ...COUNT_TOUCH_SX }}>
      <Box sx={{ mb: 3 }}>
        {/* GH-1341 UX-15: connection badge shares the task-reference row. */}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 0.5 }}>
          <Typography
            sx={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-text)' }}
          >
            {task.label}
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            {isOpening && recovery && (
              <WmsConnectionBadge isOnline={isOnline} queuedCount={0} />
            )}
            <ReceiveFooterButton
              onClick={() => setExitOpen(true)}
              disabled={locked}
              sx={{ height: 36, '&:hover': { bgcolor: 'var(--bg-2)', borderColor: 'var(--rule-2)' } }}
            >
              Exit
            </ReceiveFooterButton>
          </Box>
        </Box>

        <Typography
          sx={{
            fontSize: 26,
            fontWeight: 700,
            color: 'var(--ink)',
            lineHeight: 1.1,
          }}
        >
          {isOpening ? 'Count opening stock' : 'Count inventory'}
        </Typography>

        <Typography
          sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-3)', mt: 0.75 }}
        >
          {isOpening
            ? 'Scan the location, then count the products stored there.'
            : `${binsComplete} of ${bins.length} ${bins.length === 1 ? 'bin' : 'bins'} counted`}
        </Typography>
      </Box>

      {/* #1164: inline and dismissible — never blocks scanning. */}
      {isOpening && openingInventorySpotlight && !openingInventorySpotlight.isDismissed && (
        <Box data-testid="opening-inventory-count-spotlight" sx={{ mb: 2 }}>
          <SpotlightCoachMark
            title="Counting your opening stock"
            body="Scan the location label first, then scan or count each product you find there. Completing the location records its opening stock."
            isDismissed={openingInventorySpotlight.isDismissed}
            onDismiss={openingInventorySpotlight.dismiss}
          />
        </Box>
      )}

      {interruptionMessage && quantityTarget === null && (
        <Alert severity="warning" role="status" sx={{ mb: 2, borderRadius: '10px' }}>
          {interruptionMessage}
        </Alert>
      )}

      {!openingInterrupted && error && quantityTarget === null && (
        <Alert severity="error" sx={{ mb: 2, borderRadius: '10px' }}>
          {error}
        </Alert>
      )}

      {!openingInterrupted&&recountGuidance&&!error&&(
        <Alert severity="info" sx={{mb:2,borderRadius:'10px'}}>
          {recountGuidance}
        </Alert>
      )}

      {!openingInterrupted && notice && !error && (
        <Alert severity="success" role="status" sx={{ mb: 2, borderRadius: '10px' }}>
          {notice}
        </Alert>
      )}

      {activeBin && (
        <Box
          sx={{
            bgcolor: 'var(--surface)',
            border: '1px solid var(--rule)',
            borderRadius: '14px',
            p: 2.25,
          }}
        >
          <Box sx={{ mb: 1.5 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
              <Typography variant="caption" color="text.secondary">
                Bin {activeBinNumber} of {bins.length}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {/* #1164: an opening bin starts with nothing discovered, not
                    with zero expected items. */}
                {isOpening && activeBin.lines.length === 0
                  ? 'No items discovered yet'
                  : isOpening
                    ? openingProgressLabel(activeBin.lines, scanTally)
                    : `${activeBinResolved} of ${activeBin.lines.length} items`}
              </Typography>
            </Box>
            <LinearProgress
              variant="determinate"
              value={isCountPhase ? 100 : 0}
              sx={{
                borderRadius: 1,
                height: 3,
                bgcolor: 'action.hover',
                '& .MuiLinearProgress-bar': { bgcolor: 'var(--accent)' },
              }}
            />
          </Box>

          <Paper
            variant="outlined"
            sx={{ mb: 1.5, p: 2, borderRadius: 2, bgcolor: 'background.default' }}
          >
            <Box sx={{ position: 'relative', height: 100 }}>
              <Box
                sx={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: 19,
                  height: 3,
                  bgcolor: 'action.disabledBackground',
                  borderRadius: 1,
                  overflow: 'hidden',
                }}
              >
                <Box
                  sx={{
                    height: '100%',
                    width: isCountPhase ? '66%' : '0%',
                    bgcolor: theme.palette.success.main,
                    borderRadius: 1,
                    transition: 'width 0.55s ease',
                  }}
                />
              </Box>

              <Box sx={{ position: 'absolute', left: 'calc(33% - 20px)', top: 0, width: 40 }}>
                <Box
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    bgcolor: isLocationPhase ? 'var(--accent)' : theme.palette.success.main,
                    border: `2.5px solid ${isLocationPhase ? 'var(--accent)' : theme.palette.success.main}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'background 0.3s, border-color 0.3s',
                    ...(isLocationPhase && {
                      '@keyframes countNodePulse': {
                        '0%': { boxShadow: '0 0 0 0 rgba(255,107,43,0.55)' },
                        '70%': { boxShadow: '0 0 0 10px rgba(255,107,43,0)' },
                        '100%': { boxShadow: '0 0 0 0 rgba(255,107,43,0)' },
                      },
                      animation: 'countNodePulse 1.3s ease-out infinite',
                    }),
                  }}
                >
                  {isLocationPhase ? (
                    <MapPin size={18} color="white" />
                  ) : (
                    <CheckCircle size={18} color="white" />
                  )}
                </Box>
              </Box>
              <Box sx={{ position: 'absolute', left: 'calc(33% - 50px)', top: 48, width: 100, textAlign: 'center' }}>
                <Typography
                  sx={{
                    fontSize: 9,
                    fontWeight: 500,
                    textTransform: 'uppercase',
                    letterSpacing: '0.07em',
                    color: isLocationPhase ? 'var(--ink)' : theme.palette.success.main,
                    mb: 0.5,
                    transition: 'color 0.3s',
                  }}
                >
                  {isLocationPhase ? 'Scan Location' : '✓ Confirmed'}
                </Typography>
                <Typography sx={{ fontSize: 13, fontWeight: 500, fontFamily: 'monospace', color: 'text.primary' }}>
                  {activeBin.location_code}
                </Typography>
                {activeBinAddress !== activeBin.location_code && (
                  <Typography data-testid="counting-bin-address" sx={{ fontSize: 11, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
                    {`Address ${activeBinAddress}`}
                  </Typography>
                )}
              </Box>

              <Box sx={{ position: 'absolute', left: 'calc(66% - 20px)', top: 0, width: 40 }}>
                <Box
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    bgcolor: isLocationPhase ? 'background.paper' : 'var(--accent)',
                    border: `2.5px solid ${isLocationPhase ? theme.palette.divider : 'var(--accent)'}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'background 0.3s, border-color 0.3s',
                    ...(isCountPhase && {
                      '@keyframes countNodePulse': {
                        '0%': { boxShadow: '0 0 0 0 rgba(255,107,43,0.55)' },
                        '70%': { boxShadow: '0 0 0 10px rgba(255,107,43,0)' },
                        '100%': { boxShadow: '0 0 0 0 rgba(255,107,43,0)' },
                      },
                      animation: 'countNodePulse 1.3s ease-out infinite',
                    }),
                  }}
                >
                  <PackageCheck
                    size={18}
                    color={isLocationPhase ? 'var(--ink-3)' : 'white'}
                  />
                </Box>
              </Box>
              <Box sx={{ position: 'absolute', left: 'calc(66% - 50px)', top: 48, width: 100, textAlign: 'center' }}>
                <Typography
                  sx={{
                    fontSize: 9,
                    fontWeight: 500,
                    textTransform: 'uppercase',
                    letterSpacing: '0.07em',
                    color: isLocationPhase ? 'text.disabled' : 'var(--ink)',
                    mb: 0.5,
                    transition: 'color 0.3s',
                  }}
                >
                  {isOpening ? 'Then' : isLocationPhase ? 'Up next' : 'Count Contents'}
                </Typography>
                <Typography sx={{ fontSize: 11, fontWeight: 500, color: 'text.primary', lineHeight: 1.3 }}>
                  {isOpening
                    ? 'Scan products'
                    : `${activeBin.lines.length} ${activeBin.lines.length === 1 ? 'item' : 'items'}`}
                </Typography>
              </Box>
            </Box>
          </Paper>

          {isLocationPhase && (
            <Box>
              <ScannerField inputRef={locationInputRef} ariaLabel="Scan bin barcode" placeholder="Scan bin barcode"
                value={locationInput} onChange={value => setLocationInput(value.toUpperCase())}
                onSubmit={handleLocation} disabled={locked} />

              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 1.5 }}>
                <Button
                  variant="contained"
                  onClick={handleLocation}
                  disabled={!locationInput.trim() || locked}
                  sx={{ ...WMS_TIER1_ACTION_SX }}
                >
                  Confirm bin
                </Button>

              </Box>
            </Box>
          )}

          {isCountPhase && (
            <Box>
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  mb: 1.25,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                  <MapPin size={17} color="var(--accent)" />
                  <Typography
                    sx={{ fontSize: 20, fontWeight: 700, color: 'var(--ink)' }}
                  >
                    {activeBin.location_code}
                  </Typography>
                </Box>

              </Box>

              {/* RECOUNT-LEAVE-SEMANTICS-138: tally and verified-location
                  already persist in sessionStorage across leave/re-entry —
                  this just makes that existing durability visible so the
                  operator doesn't hesitate before leaving. */}
              <Typography
                sx={{
                  fontSize: 11,
                  color: 'var(--ink-4)',
                  textAlign: 'right',
                  mb: 1.25,
                }}
              >
                {openingBinReviewReady
                  ? 'Count saved. Review the quantities below, then complete the bin.'
                  : isOpening
                    ? 'Scans are kept during this task session until you save the bin count.'
                    : 'Progress is saved automatically.'}
              </Typography>

              {openingBinReviewReady ? (
                <Box
                  role="status"
                  data-testid="opening-bin-count-recorded"
                  sx={{
                    mb: 1.25,
                    px: 1.5,
                    py: 1.25,
                    border: '1px solid var(--rule)',
                    borderRadius: 1,
                    bgcolor: 'var(--surface)',
                  }}
                >
                  <Typography
                    variant="body2"
                    sx={{ fontWeight: 700, color: 'var(--ink)' }}
                  >
                    Count recorded
                  </Typography>

                  <Typography
                    variant="caption"
                    sx={{ color: 'var(--ink-2)' }}
                  >
                    {openingRecordedUnits} unit
                    {openingRecordedUnits === 1 ? '' : 's'} counted ·{' '}
                    {openingRecordedProducts} product
                    {openingRecordedProducts === 1 ? '' : 's'}
                  </Typography>
                </Box>
              ) : (
                <Box sx={{ mb: 1.25 }}><ScannerField inputRef={scanInputRef} ariaLabel="Scan product barcode"
                  placeholder="Scan product barcode" value={scanInput} onChange={setScanInput}
                  onSubmit={() => { void handleScan(); }}
                  disabled={locked || activeBinComplete || quantityTarget !== null || productSearchOpen} /></Box>
              )}

              {isOpening && onSearchProducts && (
                <Button disabled={locked || quantityTarget !== null} onClick={() => {
                  if (!recountReady()) return;
                  setProductQuery(''); setProductResults([]); setProductSearchError(null); setProductSearchOpen(true);
                }} sx={{ mb: 1.25 }}>Find product</Button>
              )}
              <Box sx={{ borderTop: '1px solid var(--rule)' }}>
                {activeBin.lines.map(renderRow)}
              </Box>

              <Box sx={isOpening ? {} : {
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1.5
              }}>
              {isOpening ? (
                activeBinLinesResolved ? (
                  <Button
                    variant="contained"
                    onClick={handleRequestBinCompletionConfirmation}
                    disabled={locked}
                    sx={{ ...WMS_TIER1_ACTION_SX, mt: 2 }}
                  >
                    {activeBin.lines.length === 0 ? 'Confirm bin is empty' : 'Complete bin'}
                  </Button>
                ) : (
                  <Button
                    variant="contained"
                    onClick={() => void handleFinishBin()}
                    disabled={locked}
                    sx={{ ...WMS_TIER1_ACTION_SX, mt: 2 }}
                  >
                    Save Bin Count
                  </Button>
                )
              ) : activeBinComplete ? (
                firstOpenBin() ? (
                  <Button
                    variant="contained"
                    onClick={handleNextBin}
                    disabled={locked}
                    sx={{ ...WMS_TIER1_ACTION_SX, mt: 2 }}
                  >
                    Next Bin
                  </Button>
                ) : (
                  <Button
                    variant="contained"
                    onClick={() => void handleFinish()}
                    disabled={locked}
                    sx={{ ...WMS_TIER1_ACTION_SX, mt: 2 }}
                  >
                    Finish Count
                  </Button>
                )
              ) : (
                <Button
                  variant="contained"
                  onClick={() => void handleFinishBin()}
                  disabled={locked}
                  sx={{ ...WMS_TIER1_ACTION_SX, mt: 2 }}
                >
                  Done With This Bin
                </Button>
              )}
              </Box>
            </Box>
          )}
        </Box>
      )}

      <Dialog open={productSearchOpen} onClose={() => { if (!submitting) setProductSearchOpen(false); }}
        fullWidth maxWidth="sm" PaperProps={{ sx: COUNT_TOUCH_SX }}>
        <DialogTitle>Find product</DialogTitle>
        <DialogContent>
          <Typography sx={{ mb: 2 }}>Choose a product, then scan units or enter the total counted. Choosing a product adds no units.</Typography>
          <TextField autoFocus fullWidth label="Search product or SKU" value={productQuery} disabled={locked}
            onChange={event => setProductQuery(event.target.value)} inputProps={{ autoComplete: 'off' }} />
          {productSearchBusy && <Typography role="status">Searching…</Typography>}
          {productSearchError && <Alert severity="error" sx={{ mt: 1 }}>{productSearchError}</Alert>}
          {!productSearchBusy && productQuery.trim().length >= 2 && productResults.length === 0 && !productSearchError &&
            <Typography sx={{ mt: 1 }}>No products found.</Typography>}
          {productResults.map(product => <Button key={product.lasyncro_variant_id} fullWidth disabled={locked}
            onClick={() => void handleChooseOpeningProduct(product)} sx={{ justifyContent: 'flex-start', mt: 1 }}>
            {[product.product_title, product.variant_title === 'Default Title' ? null : product.variant_title, product.sku].filter(Boolean).join(' · ')}
          </Button>)}
        </DialogContent>
        <DialogActions><Button disabled={locked} onClick={() => setProductSearchOpen(false)}>Cancel</Button></DialogActions>
      </Dialog>

      <Dialog
        open={quantityTarget !== null && canConfirmAtLocation(quantityTarget.location_code)}
        onClose={() => { if (!submitting) { setQuantityTarget(null); setError(null); } }}
        fullWidth
        maxWidth="xs"
        PaperProps={{ sx: COUNT_TOUCH_SX }}
      >
        <DialogTitle>Enter physical count</DialogTitle>
        <DialogContent>
          <Typography sx={{ mb: 1 }}>
            {quantityTarget?.product_title ?? 'Product'} · {quantityTarget?.sku ?? 'No SKU'} · {quantityTarget?.location_code}
          </Typography>
          <Typography sx={{ mb: 2 }}>{quantityTarget?.counted_at
            ? 'Enter the corrected total for this product. It replaces the saved count; it is not added to it. Enter 0 if none are here.'
            : isOpening
            ? 'Enter the total counted, not additional units. This replaces the unsaved tally. Enter 0 if none are here, then save the bin count when finished.'
            : 'Count every item present. Enter 0 if none are here.'}</Typography>
          {interruptionMessage
            ? <Alert severity="warning" role="status" sx={{ mb: 2 }}>{interruptionMessage}</Alert>
            : error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <TextField
            autoFocus fullWidth label="Quantity counted" value={quantityInput}
            disabled={locked}
            onChange={(event) => { setQuantityTouched(true); setQuantityInput(event.target.value); }}
            error={quantityTouched && !quantityValid}
            helperText={quantityTouched && !quantityValid ? 'Enter a whole number of 0 or more.' : undefined}
            onKeyDown={(event) => { if (event.key === 'Enter') void handleConfirmQuantity(); }}
            inputProps={{ inputMode: 'numeric', pattern: '[0-9]*', autoComplete: 'off' }}
          />
        </DialogContent>
        <DialogActions>
          <Button disabled={locked} onClick={() => { setQuantityTarget(null); setError(null); }}>Cancel</Button>
          {/* GH-1341: canonical dialog primary (DecisionConfirmationModal). */}
          <Button variant="contained" sx={{ textTransform: 'none' }} disabled={!quantityValid || locked} onClick={() => void handleConfirmQuantity()}>
            Confirm quantity
          </Button>
        </DialogActions>
      </Dialog>

      <DecisionConfirmationModal
        open={emptyBinConfirmOpen}
        onClose={() => setEmptyBinConfirmOpen(false)}
        onConfirm={handleConfirmEmptyOpeningBin}
        title={
          activeBin && activeBin.lines.length > 0
            ? `Complete ${activeBin.location_code ?? 'this bin'}?`
            : `Confirm ${activeBin?.location_code ?? 'this bin'} is empty`
        }
        description={
          activeBin && activeBin.lines.length > 0 ? (
            <>
              This records the quantities you counted as this bin's opening
              stock. You can't change them after completing. Shopify isn't
              updated until an owner or admin approves the opening sync.
            </>
          ) : (
            <>
              No products were scanned in this bin. Confirming will record this
              bin as having <strong>0 physical stock</strong> for Opening Inventory.
            </>
          )
        }
        confirmLabel={activeBin && activeBin.lines.length > 0 ? 'Complete bin' : 'Confirm empty bin'}
        cancelLabel="Go back"
        isPending={submitting}
        confirmDisabled={suspended}
      />

      <Dialog
        open={findingDraft !== null && canConfirmAtLocation(findingDraft.location_code)}
        PaperProps={{ sx: COUNT_TOUCH_SX }}
        onClose={() => {
          if (!submitting) {
            setFindingDraft(null);
            setError(null);
          }
        }}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>
          {findingDraft?.finding_type === 'unexpected_item'
            ? 'Unexpected item found'
            : 'Report defective stock'}
        </DialogTitle>

        <DialogContent>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}

          <Typography
            sx={{ fontSize: 13, color: 'var(--ink-3)', mb: 2 }}
          >
            {findingDraft?.finding_type === 'unexpected_item'
              ? `This item is not expected at ${findingDraft.location_code}. Record what you physically found.`
              : 'Keep these units in the physical count. Record only the units that are defective.'}
          </Typography>

          {findingDraft?.line && (
            <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
              <Button
                variant="outlined"
                onClick={() =>
                  setFindingDraft((previous) =>
                    previous
                      ? { ...previous, finding_type: 'product_defect' }
                      : previous
                  )
                }
                disabled={locked}
                sx={wmsTier2SelectionSx(findingDraft.finding_type === 'product_defect')}
              >
                Product defect
              </Button>

              <Button
                variant="outlined"
                onClick={() =>
                  setFindingDraft((previous) =>
                    previous
                      ? { ...previous, finding_type: 'packaging_defect' }
                      : previous
                  )
                }
                disabled={locked}
                sx={wmsTier2SelectionSx(findingDraft.finding_type === 'packaging_defect')}
              >
                Packaging defect
              </Button>
            </Box>
          )}

          <TextField
            fullWidth
            label="Quantity"
            value={findingQuantity}
            onChange={(event) => {
              setFindingQuantity(event.target.value);
              setError(null);
            }}
            disabled={locked}
            inputProps={{
              inputMode: 'numeric',
              pattern: '[0-9]*',
            }}
          />

          <TextField
            fullWidth
            multiline
            minRows={2}
            value={findingNotes}
            onChange={(event) => setFindingNotes(event.target.value)}
            placeholder="Optional note"
            disabled={locked}
            sx={{ mt: 2 }}
          />

          {findingDraft?.line && (
            <Typography
              sx={{ fontSize: 11, color: 'var(--ink-4)', mt: 1 }}
            >
              Physically counted: {findingDraft.line.counted_quantity}
            </Typography>
          )}
        </DialogContent>

        <DialogActions>
          <Button
            onClick={() => {
              setFindingDraft(null);
              setError(null);
            }}
            disabled={locked}
          >
            Cancel
          </Button>

          <Button
            variant="contained"
            onClick={() => void handleSaveFinding()}
            disabled={locked || !findingQuantity.trim()}
            sx={WMS_TIER1_ACTION_SX}
          >
            {submitting ? 'Saving…' : 'Record finding'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={skipTargetId !== null}
        PaperProps={{ sx: COUNT_TOUCH_SX }}
        onClose={() => {
          if (!submitting) setSkipTargetId(null);
        }}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Why can’t this item be counted?</DialogTitle>

        <DialogContent>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: '1fr',
              gap: 1,
              pt: 0.5,
            }}
          >
            {SKIP_OPTIONS.map((option) => (
              <Button
                key={option.value}
                variant="outlined"
                onClick={() => {
                  setSkipReason(option.value);
                  setError(null);
                }}
                disabled={locked}
                sx={{ ...wmsTier2SelectionSx(skipReason === option.value), justifyContent: 'flex-start' }}
              >
                {option.label}
              </Button>
            ))}
          </Box>

          {skipReason === 'other' && (
            <TextField
              fullWidth
              multiline
              minRows={2}
              value={skipNotes}
              onChange={(event) => setSkipNotes(event.target.value)}
              placeholder="What prevented the count?"
              disabled={locked}
              sx={{ mt: 2 }}
            />
          )}
        </DialogContent>

        <DialogActions>
          <Button
            onClick={() => setSkipTargetId(null)}
            disabled={locked}
          >
            Cancel
          </Button>

          <Button
            variant="contained"
            onClick={() => void handleSkip()}
            disabled={
              !skipReason ||
              submitting ||
              (skipReason === 'other' && !skipNotes.trim())
            }
            sx={WMS_TIER1_ACTION_SX}
          >
            {submitting ? 'Saving…' : 'Skip item'}
          </Button>
        </DialogActions>
      </Dialog>

      <ReceiveExitSheet
        open={exitOpen}
        eyebrow="Leave count"
        title="Progress is"
        accent="saved."
        body={isOpening
          ? 'Saved bin counts stay recorded. Scans for the current bin are kept in this task session until you save the bin count. The count is not closed or cancelled.'
          : 'Counts already recorded stay saved. The count is not closed or cancelled: reopen it from Warehouse Operations to continue.'}
        onDismiss={() => setExitOpen(false)}
      >
        <ReceiveCta onClick={() => setExitOpen(false)}>Keep counting</ReceiveCta>
        <ReceiveCta tier="secondary" disabled={locked} onClick={() => { setExitOpen(false); onComplete(); }}>Back to Warehouse</ReceiveCta>
      </ReceiveExitSheet>
    </Box>
  );
}
