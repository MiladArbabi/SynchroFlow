// 4b-2b GRILL-04 — merchant opening inventory cutover card.
//
// Presentational only. Canonical state comes from the page's
// GET /api/v1/wms/opening-inventory/progress; what goes back is the bins to count,
// explicit publication consent and its reviewed comparison token. Readiness,
// owner/admin authority, the economic delta, idempotency and retries are all owned
// by the backend, and `canApprove` is an advisory UI gate.
//
// OPS-UX-01: the card says what is happening and the next step. Everything else is
// in one window, OpeningCountJourney.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionButton, InlineNotice } from '@lasyncro/shared/ui';
import { Box, Typography } from '@mui/material';
import { WorkStageTag } from './OperationsWorkspace.js';
import { BinProgress, OpeningCountJourney, type JourneyFrame, type OpenBin, type OpeningCountStartResult } from './OpeningCountJourney.js';
import { OPENING_INVENTORY_SETUP_TITLE, type OpeningInventoryCutoverView } from './openingInventoryModel.js';

export * from './openingInventoryModel.js';
export type { OpenBin, OpeningCountStartResult } from './OpeningCountJourney.js';

export interface OpeningInventoryCutoverCardProps {
  view: OpeningInventoryCutoverView | null;
  /** Advisory owner/admin gate — the backend re-validates membership. */
  canApprove: boolean;
  /** True while the page's POST is in flight. */
  submitting: boolean;
  /** Last POST error message from the page, if any. */
  error: string | null;
  onRefresh?: () => void;
  /**
   * Tenant scope for the UX-D03 success acknowledgement. Without it the
   * acknowledgement is in-memory only (never written unscoped).
   */
  shopId?: number;
  currentUserId?: number | null;
  onApprove: (acceptPhysicalTruth: boolean, comparisonToken?: string) => void | Promise<void>;
  /**
   * GH-1372: start counts for the chosen bins. Owner/admin only, pre-sync only; the
   * backend owns authorization, the sync boundary and replay. When omitted the entry
   * is not offered. A lone bin is passed as a string.
   *
   * Owner-ratified 2026-12-17: this names only the BIN. The page decides the
   * operator; reassignment stays with the existing recount reassignment path.
   */
  onCorrectBin?: (selection: string | string[]) => void | Promise<OpeningCountStartResult | void>;
  /** How far the page has got while it starts the chosen bins. */
  startProgress?: { done: number; total: number } | null;
  /** The bins still to count or review. */
  openBins?: OpenBin[];
  renderReview?: (key: string, done: () => void) => ReactNode;
  /** JC6: bins of a batch the merchant just left; the window returns only if all are counted. */
  finishedBatch?: string[] | null;
  onFinishedBatchHandled?: () => void;
  /** The window is open: the page keeps its scanner from taking focus. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * OPS-UX-01 — where the opening count sits in the Operations workspace, or null
 * when it is not work: not required, or already synced.
 */
export function openingInventoryColumn(view: OpeningInventoryCutoverView | null): 'attention' | 'progress' | 'ready' | null {
  if (!view || view.progress.state === 'not_required') return null;
  const { progress, cutover } = view;
  if (cutover?.status === 'complete' || view.shopify_synced_at) return null;
  if (cutover?.status === 'failed' || cutover?.status === 'executing') return 'attention';
  if (progress.state === 'not_started') return 'ready';
  if (progress.state !== 'counting' || progress.needs_review_bins > 0 || (progress.uncounted_locations ?? []).length > 0) return 'attention';
  return 'progress';
}

// UX-D01..D05 — the successful-sync confirmation is temporary. It retires on
// explicit acknowledgement or 24h after the AUTHORITATIVE completion timestamp
// (shopify_synced_at, else cutover.completed_at), whichever comes first.
// Presentation only: nothing is sent to the backend and no state is mutated.
export const OPENING_INVENTORY_SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;

/** Shop-scoped localStorage key (same `shop:<id>:` convention as LifecycleProvider). */
export function openingInventorySyncAckKey(shopId: number): string {
  return `shop:${shopId}:opening-inventory-sync-ack`;
}

function readAck(shopId: number | undefined): string | null {
  if (shopId == null || !Number.isFinite(shopId)) return null;
  try { return window.localStorage.getItem(openingInventorySyncAckKey(shopId)); } catch { return null; }
}

function writeAck(shopId: number | undefined, milestone: string): void {
  if (shopId == null || !Number.isFinite(shopId)) return;
  try { window.localStorage.setItem(openingInventorySyncAckKey(shopId), milestone); } catch { /* storage unavailable: in-memory only */ }
}

const CARD_SX = {
  minWidth: 0, bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '10px', p: '10px 12px',
} as const;

type SummaryLine = { text: string; tone?: 'warning' | 'critical' };
const TONE_COLOR = { warning: 'var(--warning-text)', critical: 'var(--critical-text)' } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function OpeningInventoryCutoverCard({
  view, canApprove, submitting, error, onApprove, onCorrectBin, onRefresh, shopId, currentUserId, startProgress,
  openBins = [], renderReview, finishedBatch, onFinishedBatchHandled, onOpenChange,
}: OpeningInventoryCutoverCardProps) {
  // Milestone acknowledged in this mount (covers storage-unavailable scope).
  const [localAck, setLocalAck] = useState<string | null>(null);
  const [, setExpiryTick] = useState(0);
  const isCompleteForTimer = view != null && (view.cutover?.status === 'complete' || Boolean(view.shopify_synced_at));
  const completedAtIso = isCompleteForTimer ? (view?.shopify_synced_at ?? view?.cutover?.completed_at ?? null) : null;
  const completedAtMs = completedAtIso ? Date.parse(completedAtIso) : NaN;
  useEffect(() => {
    if (!Number.isFinite(completedAtMs)) return undefined;
    const remaining = completedAtMs + OPENING_INVENTORY_SUCCESS_TTL_MS - Date.now();
    if (remaining <= 0) return undefined;
    const id = setTimeout(() => setExpiryTick((n) => n + 1), remaining);
    return () => clearTimeout(id);
  }, [completedAtMs]);

  const [stack, setStack] = useState<JourneyFrame[]>([]);
  const [finishedBins, setFinishedBins] = useState(0);
  const isOpen = stack.length > 0;
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const detailsRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<'primary' | 'details'>('details');
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current === isOpen) return;
    wasOpen.current = isOpen;
    onOpenChange?.(isOpen);
    if (isOpen) return;
    setFinishedBins(0);
    // The button that opened the window may be gone, or it opened after a batch.
    ((openerRef.current === 'primary' ? primaryRef.current : null) ?? detailsRef.current)?.focus();
  }, [isOpen, onOpenChange]);

  const canCorrect = Boolean(view) && canApprove && Boolean(onCorrectBin) && !view?.shopify_synced_at
    && view?.cutover?.status !== 'complete' && view?.cutover?.status !== 'executing' && view?.progress.state !== 'not_started';
  // The batch ends before the refreshed progress arrives: wait for one newer view.
  const batchView = useRef<{ batch: string[]; view: OpeningInventoryCutoverView } | null>(null);
  useEffect(() => {
    if (!finishedBatch || !view) return;
    if (batchView.current?.batch !== finishedBatch) batchView.current = { batch: finishedBatch, view };
    const batch = view.progress.bins.filter((bin) => finishedBatch.includes(bin.location_code));
    const allCounted = batch.length === finishedBatch.length && batch.every((bin) => bin.progress_state === 'complete');
    if (canCorrect && !allCounted && batchView.current.view === view) return;
    if (canCorrect && allCounted && (view.progress.uncounted_locations ?? []).length > 0) {
      setFinishedBins(batch.length);
      openerRef.current = 'details';
      setStack([{ step: 'choose' }]);
    }
    onFinishedBatchHandled?.();
  }, [finishedBatch, view, canCorrect, onFinishedBatchHandled]);

  if (!view || view.progress.state === 'not_required') return null;

  const { progress, cutover, comparison } = view;
  // Only the local in-flight request blocks the action. A persisted
  // 'executing' cutover (e.g. the process died mid-sync) is resumable
  // immediately through the same POST: the backend replays the persisted
  // payload under the same Shopify idempotency keys.
  const isPersistedExecuting = cutover?.status === 'executing';
  const isFailed = cutover?.status === 'failed';
  const isActionable =
    progress.state === 'ready_for_cutover' || progress.state === 'review_required' || progress.state === 'comparison_unavailable';

  if (isCompleteForTimer) {
    // Milestone identity: the authoritative timestamp, or the completed status
    // itself when the server supplied none (no timestamp is ever invented).
    const milestone = completedAtIso ?? 'complete';
    const expired = Number.isFinite(completedAtMs) && Date.now() >= completedAtMs + OPENING_INVENTORY_SUCCESS_TTL_MS;
    if (expired || localAck === milestone || readAck(shopId) === milestone) return null;
    return (
      <Box sx={{ mb: 2 }}>
        <InlineNotice tone="success" role="status" dismissLabel="Dismiss opening inventory confirmation"
          onDismiss={() => { writeAck(shopId, milestone); setLocalAck(milestone); }}>
          Opening inventory synced to Shopify.
        </InlineNotice>
      </Box>
    );
  }

  const uncounted = (progress.uncounted_locations ?? []).length;
  const lines: SummaryLine[] = [];
  if (isFailed) lines.push({ text: 'Shopify sync failed', tone: 'critical' });
  else if (isPersistedExecuting) lines.push({ text: 'Shopify sync not finished', tone: 'warning' });
  if (progress.state === 'not_started') {
    lines.push({ text: 'Not started. Start it from Setup in Ops Console.' });
  } else if (progress.needs_review_bins > 0 || progress.state === 'needs_bin_review') {
    lines.push({ text: `${plural(progress.needs_review_bins, 'bin needs', 'bins need')} review`, tone: 'warning' });
  } else if (isActionable && comparison?.status !== 'ready') {
    lines.push({
      text: comparison?.reason === 'OPENING_CUTOVER_INVENTORY_SETUP' ? OPENING_INVENTORY_SETUP_TITLE : 'Shopify quantities unavailable',
      tone: 'warning',
    });
  } else if (!isFailed && !isPersistedExecuting) {
    if (progress.state === 'review_required') {
      lines.push({ text: `Count differs from Shopify for ${plural(progress.difference_count, 'product', 'products')}`, tone: 'warning' });
    } else if (progress.state === 'ready_for_cutover') {
      lines.push({ text: comparison?.resume ? 'Approved sync ready to resume' : 'All bins counted. Ready to sync to Shopify.' });
    } else if (progress.remaining_bins > 0) {
      lines.push({ text: 'Count in progress' });
    }
  }
  if (uncounted > 0) lines.push({ text: `${plural(uncounted, 'warehouse bin', 'warehouse bins')} never counted`, tone: 'warning' });
  if (isActionable && !canApprove) {
    lines.push({ text: isPersistedExecuting || isFailed
      ? 'An owner or admin must resume the Shopify sync.'
      : 'An owner or admin must approve the Shopify sync.' });
  }

  const actionLabel = submitting ? 'Updating Shopify…'
    : isPersistedExecuting ? 'Resume Shopify sync'
      : isFailed ? 'Retry Shopify sync' : 'Update Shopify';

  // The one next step. Every other action is in the window.
  const primary: { label: string; step: JourneyFrame['step'] } | null = isActionable
    ? (canApprove ? { label: submitting && !startProgress ? actionLabel : 'Review Shopify sync', step: 'shopify' } : null)
    : progress.needs_review_bins > 0 && openBins.length > 0 ? { label: 'Review bins', step: 'bins' }
      : uncounted > 0 && canCorrect ? { label: 'Count missing bins', step: 'choose' }
        : openBins.length > 0 ? { label: 'Continue count', step: 'bins' }
          : null;
  const openAt = (opener: 'primary' | 'details', step: JourneyFrame['step']) => { openerRef.current = opener; setStack([{ step }]); };

  return (
    <Box component="article" aria-label="Opening count" data-surface="raised" sx={CARD_SX}>
      <WorkStageTag stage="count" />
      <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>Opening count</Typography>
      {lines.map(({ text, tone }) => (
        <Typography key={text} data-tone={tone} sx={{ mt: 0.25, fontSize: 12, color: tone ? TONE_COLOR[tone] : 'var(--ink-3)' }}>{text}</Typography>
      ))}
      {error && !isOpen && (
        <Typography role="alert" data-tone="critical" sx={{ mt: 0.25, fontSize: 12, color: TONE_COLOR.critical, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{error}</Typography>
      )}
      {progress.total_bins > 0 && <BinProgress completed={progress.complete_bins} total={progress.total_bins} />}
      <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {primary && (
          <ActionButton ref={primaryRef} tone="primary" size="adaptive" aria-haspopup="dialog" disabled={submitting} onClick={() => openAt('primary', primary.step)}>{primary.label}</ActionButton>
        )}
        <ActionButton ref={detailsRef} tone="secondary" size="adaptive" aria-haspopup="dialog" onClick={() => openAt('details', 'details')}>View details</ActionButton>
      </Box>
      <OpeningCountJourney
        view={view} stack={stack} onStack={setStack} canApprove={canApprove} canCorrect={canCorrect} isActionable={isActionable}
        submitting={submitting} error={error} actionLabel={actionLabel} currentUserId={currentUserId} startProgress={startProgress}
        finishedBins={finishedBins} openBins={openBins} renderReview={renderReview}
        onApprove={onApprove} onCorrectBin={onCorrectBin} onRefresh={onRefresh}
      />
    </Box>
  );
}
