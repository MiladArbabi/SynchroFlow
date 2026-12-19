// 4b-2b GRILL-04 — merchant opening inventory cutover card.
//
// Presentational only. Canonical state comes from the page's
// GET /api/v1/wms/opening-inventory/progress; the inputs this card sends
// back are explicit publication consent and its reviewed comparison token. Readiness,
// owner/admin authority, the economic delta, idempotency and retries are
// all owned by the backend cutover service — this card displays server
// comparison rows without computing Shopify quantities, and `canApprove` is an advisory UI gate.
//
// Extracted from WmsModuleFT2 so its contract can be proven with a direct
// render (same precedent as RecountEmptyState).
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Typography } from '@mui/material';
import { WMS_TIER1_ACTION_SX } from '../pages/CountingSessionPage';

/**
 * JSON wire shape of the backend's ShopOpeningInventoryProgress
 * (apps/backend/src/services/wms/inventoryRecount.service.ts). Dates arrive
 * as ISO strings.
 */
export type OpeningInventoryReconciliationState =
  | 'not_required'
  | 'not_started'
  | 'counting'
  | 'needs_bin_review'
  | 'ready_for_cutover'
  | 'review_required'
  | 'comparison_unavailable';

export interface OpeningInventoryDifference {
  lasyncro_variant_id: string;
  expected_quantity: number;
  observed_quantity: number;
  delta: number;
}

export interface OpeningInventoryBinProgress {
  recount_task_id: string;
  warehouse_id: string;
  location_code: string;
  status: string;
  progress_state: 'not_started' | 'in_progress' | 'needs_review' | 'complete';
  /** Served by the progress endpoint; L2.8 continuation mirrors the claim rule with it. */
  assigned_to?: number | null;
  claimed_by: number | null;
}

export interface OpeningInventoryProgress {
  bootstrap_model: 'legacy_opening_balance_v1' | 'reconcile_opening_expectation_v2';
  reconciliation_required: boolean;
  started_at: string | null;
  state: OpeningInventoryReconciliationState;
  total_bins: number;
  complete_bins: number;
  in_progress_bins: number;
  needs_review_bins: number;
  not_started_bins: number;
  remaining_bins: number;
  progress_pct: number;
  all_bins_settled: boolean;
  /**
   * GH-1372 C3: active stock bins of the cohort warehouse with no settled
   * opening task. While any exists the sync is refused, because publishing
   * would silently claim those bins hold nothing.
   */
  uncounted_locations?: string[];
  difference_count: number;
  differences: OpeningInventoryDifference[];
  bins: OpeningInventoryBinProgress[];
}

/** L2.8 U1.3: an identified configuration incompatibility (identity only). */
export interface OpeningInventorySetupAffectedProduct {
  lasyncro_variant_id: string;
  issue: 'not_stocked_at_location' | 'inactive_at_location' | 'not_tracked';
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
}

const SETUP_ISSUE_COPY: Record<OpeningInventorySetupAffectedProduct['issue'], string> = {
  not_stocked_at_location: 'Not stocked at this Shopify location',
  inactive_at_location: 'Inactive at this Shopify location',
  not_tracked: 'Inventory tracking is off in Shopify',
};

/** L2.8 U1.3 (owner-ratified copy): configuration, never connectivity. */
export const OPENING_INVENTORY_SETUP_TITLE = 'Inventory setup needs attention';
export const OPENING_INVENTORY_SETUP_MESSAGE =
  'Some counted products are not configured for inventory tracking at this Shopify location. Review the affected products before syncing your stock.';

/** JSON wire shape of the backend's OpeningInventoryCutoverView. */
export type OpeningInventoryCutoverStatus = 'prepared' | 'executing' | 'failed' | 'complete';

export interface OpeningInventoryCutoverView {
  comparison?: {
    status: 'ready' | 'unavailable'; token: string | null; resume: boolean; location_id?: string;
    /** Classified cause when status is 'unavailable' (never raw provider text). */
    reason?: string;
    /** L2.8 U1.3: products whose Shopify inventory setup blocks the sync. */
    affected?: OpeningInventorySetupAffectedProduct[];
    lines: { display_name?: string; lasyncro_variant_id: string; current_shopify_quantity: number; physical_quantity: number; proposed_adjustment: number }[];
  };
  progress: OpeningInventoryProgress;
  cutover: {
    status: OpeningInventoryCutoverStatus;
    /** Persisted merchant acceptance (physical_truth_accepted_at IS NOT NULL). */
    physical_truth_accepted: boolean;
    /** Merchant-safe classification; the raw persisted error is never sent. */
    error_code: string | null;
    error_message: string | null;
    completed_at: string | null;
  } | null;
  shopify_synced_at: string | null;
}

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
  onApprove: (acceptPhysicalTruth: boolean, comparisonToken?: string) => void | Promise<void>;
  /**
   * GH-1372: start a correction count for one bin. Owner/admin only, pre-sync
   * only; the backend owns authorization, the sync boundary and replay. When
   * omitted the entry is not offered (the page has not wired it).
   *
   * Owner-ratified 2026-12-17: this card names only the BIN. The operator is
   * inherited from the opening count by the page, deliberately, so the merchant
   * is not asked to choose one again; reassignment stays with the existing
   * recount reassignment path.
   */
  onCorrectBin?: (selection: string | string[]) => void | Promise<void>;
}

export const OPENING_INVENTORY_ACCEPT_PHRASE = 'Update Shopify to match my physical count';

/** GH-1341: say why Shopify quantities could not be read and what to do next. */
export function comparisonUnavailableMessage(reason?: string): string {
  switch (reason) {
    case 'OPENING_CUTOVER_INVENTORY_SETUP':
      return OPENING_INVENTORY_SETUP_MESSAGE;
    case 'OPENING_CUTOVER_FORBIDDEN':
      return 'Only an owner or admin can view current Shopify quantities. Ask one of them to review and approve the sync.';
    case 'OPENING_CUTOVER_LOCATION':
      return "We couldn't read the Shopify location linked to this warehouse. Check the Shopify location in Settings → Warehouse, then refresh.";
    case 'OPENING_CUTOVER_IDENTITY':
    case 'OPENING_CUTOVER_PREFLIGHT':
      return "Some counted products aren't linked to a tracked Shopify product at this location. Check that inventory tracking is on for them in Shopify, then refresh.";
    case 'OPENING_CUTOVER_SHOPIFY':
      return "We couldn't reach Shopify to read current quantities. Check your Shopify connection in Settings → Connections, then refresh.";
    default:
      return "We couldn't load current Shopify quantities. Refresh to try again. If this keeps happening, check your Shopify connection in Settings → Connections.";
  }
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
  bgcolor: 'var(--surface)',
  border: '1px solid var(--rule)',
  borderRadius: '14px',
  p: 2,
  mb: 3,
} as const;

export function OpeningInventoryCutoverCard({
  view,
  canApprove,
  submitting,
  error,
  onApprove,
  onCorrectBin,
  onRefresh,
  shopId,
}: OpeningInventoryCutoverCardProps) {
  const [acceptedToken, setAcceptedToken] = useState<string | null>(null);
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
  // GH-1341 UX-17: the comparison and consent live in a focused review dialog.
  // Opening or closing it never publishes; closing withdraws consent.
  const [reviewOpen, setReviewOpen] = useState(false);
  // GH-1372: correcting a bin is a separate, pre-sync decision from approving
  // the sync, so it gets its own dialog and never shares the consent state.
  const [correctOpen, setCorrectOpen] = useState(false);
  // Independent multi-selection: any bin may be added or removed on its own.
  const [selectedBins, setSelectedBins] = useState<string[]>([]);

  if (!view || view.progress.state === 'not_required') return null;

  const { progress, cutover } = view;
  const isComplete = cutover?.status === 'complete' || Boolean(view.shopify_synced_at);
  // Only the local in-flight request blocks the action. A persisted
  // 'executing' cutover (e.g. the process died mid-sync) is resumable
  // immediately through the same POST: the backend replays the persisted
  // payload under the same Shopify idempotency keys.
  const isPersistedExecuting = cutover?.status === 'executing';
  const isFailed = cutover?.status === 'failed';
  const isActionable =
    progress.state === 'ready_for_cutover' || progress.state === 'review_required' || progress.state === 'comparison_unavailable';
  // GH-1372: bins the merchant may count again — every bin of the frozen
  // cohort, plus any active stock bin that never got an opening task at all.
  const uncountedLocations = progress.uncounted_locations ?? [];
  const correctableBins = [
    ...progress.bins.map((bin) => ({ code: bin.location_code, uncounted: false })),
    ...uncountedLocations.map((code) => ({ code, uncounted: true })),
  ];
  const allSelected = correctableBins.length > 0 && selectedBins.length === correctableBins.length;

  const comparison = view.comparison;
  const comparisonKey = comparison?.token ?? (comparison?.resume ? 'resume-frozen' : null);
  const accepted = comparisonKey !== null && acceptedToken === comparisonKey;
  const acceptanceSatisfied = comparison?.status === 'ready' && accepted;

  const title = (
    <Typography sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)', mb: 1 }}>
      Opening inventory
    </Typography>
  );

  if (isComplete) {
    // Milestone identity: the authoritative timestamp, or the completed status
    // itself when the server supplied none (no timestamp is ever invented).
    const milestone = completedAtIso ?? 'complete';
    const expired = Number.isFinite(completedAtMs) && Date.now() >= completedAtMs + OPENING_INVENTORY_SUCCESS_TTL_MS;
    const acknowledged = localAck === milestone || readAck(shopId) === milestone;
    if (expired || acknowledged) return null;
    return (
      <Box sx={CARD_SX}>
        {title}
        <Alert
          severity="success"
          slotProps={{ closeButton: { 'aria-label': 'Dismiss opening inventory confirmation' } }}
          onClose={() => { writeAck(shopId, milestone); setLocalAck(milestone); }}
        >
          Opening inventory synced to Shopify.
        </Alert>
      </Box>
    );
  }

  let status: ReactNode;
  switch (progress.state) {
    case 'not_started':
      status = (
        <Alert severity="info">
          Your first warehouse count has not started yet. Count every bin before stock is synced to Shopify.
        </Alert>
      );
      break;
    case 'counting':
      status = (
        <Alert severity="info">
          Count in progress — {progress.complete_bins} of {progress.total_bins} bins counted.
        </Alert>
      );
      break;
    case 'needs_bin_review':
      status = (
        <Alert severity="warning">
          {progress.needs_review_bins} {progress.needs_review_bins === 1 ? 'bin needs' : 'bins need'} bin review.
          Resolve them before stock can be synced to Shopify.
        </Alert>
      );
      break;
    case 'review_required':
      status = (
        <Alert severity="warning">
          Your count differs from Shopify for {progress.difference_count}{' '}
          {progress.difference_count === 1 ? 'product' : 'products'}. Syncing will correct Shopify to match what you counted.
        </Alert>
      );
      break;
    case 'ready_for_cutover':
      status = (
        <Alert severity="info">
          All bins are counted and match Shopify. Confirm to finish the opening sync.
        </Alert>
      );
      break;
    default:
      status = null;
  }

  if (isActionable && comparison?.resume) {
    status = <Alert severity="info">Resume the existing sync using the approved quantities below.</Alert>;
  }
  if (isActionable && comparison?.status !== 'ready') {
    status = comparison?.reason === 'OPENING_CUTOVER_INVENTORY_SETUP' ? (
      <Alert severity="warning">
        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{OPENING_INVENTORY_SETUP_TITLE}</Typography>
        <Typography sx={{ fontSize: 13 }}>{OPENING_INVENTORY_SETUP_MESSAGE}</Typography>
        {(comparison.affected ?? []).length > 0 && (
          <Box component="ul" aria-label="Affected products" sx={{ m: 0, mt: 1, pl: 2.5 }}>
            {(comparison.affected ?? []).map(product => (
              <li key={product.lasyncro_variant_id}>
                <Typography sx={{ fontSize: 13 }}>
                  {[product.product_title ?? 'Untitled product',
                    product.variant_title === 'Default Title' ? null : product.variant_title,
                    product.sku].filter(Boolean).join(' · ')}
                  {' — '}{SETUP_ISSUE_COPY[product.issue]}
                </Typography>
              </li>
            ))}
          </Box>
        )}
      </Alert>
    ) : <Alert severity="warning">{comparisonUnavailableMessage(comparison?.reason)}</Alert>;
  }

  const actionLabel = submitting
    ? 'Syncing to Shopify…'
    : isPersistedExecuting
      ? 'Resume Shopify sync'
      : isFailed
        ? 'Retry Shopify sync'
        : 'Sync opening inventory to Shopify';

  return (
    <Box sx={CARD_SX}>
      {title}
      {/* While the review dialog is open it owns status and errors. */}
      {!reviewOpen && status}

      {isPersistedExecuting && !submitting && (
        <Alert severity="info" sx={{ mt: 1 }}>
          A Shopify sync was started but has not finished. Resuming continues the same sync.
        </Alert>
      )}

      {isFailed && cutover?.error_message && (
        <Alert severity="error" sx={{ mt: 1 }}>
          Shopify sync failed: {cutover.error_message}
        </Alert>
      )}

      {error && !reviewOpen && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}

      {/*
        GH-1372 C1/C2/C3 — correcting an opening count before the Shopify sync.
        Two distinct cases share one entry:
          - a bin that was counted but is now known to be wrong, and
          - a bin mapped after the cohort froze, which blocks the sync as an
            uncounted stock location rather than being published as empty.
        Only offered pre-sync and to an owner or admin; the backend re-checks
        both, and refuses once the sync is in flight or converged.
      */}
      {canApprove && onCorrectBin && !view.shopify_synced_at
        && cutover?.status !== 'complete' && cutover?.status !== 'executing' && (
        <Box sx={{ mt: 1.5 }}>
          {uncountedLocations.length > 0 && (
            <Alert severity="warning" sx={{ mb: 1 }}>
              {uncountedLocations.length === 1
                ? `Bin ${uncountedLocations[0]} has never been counted. Count it before syncing, so its stock is not published as empty.`
                : `${uncountedLocations.length} bins have never been counted (${uncountedLocations.join(', ')}). Count them before syncing, so their stock is not published as empty.`}
            </Alert>
          )}
          <Button
            variant="outlined"
            disabled={submitting}
            onClick={() => setCorrectOpen(true)}
            sx={{ borderRadius: '6px', fontWeight: 600 }}
          >
            Correct opening count
          </Button>
        </Box>
      )}

      <Dialog
        open={correctOpen}
        onClose={() => { if (!submitting) setCorrectOpen(false); }}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Correct opening count</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14, mb: 1.5 }}>
            Choose the bins to count again. The new count replaces each selected
            bin&apos;s figures with what is physically there; the original count is
            kept. Other bins are untouched.
          </Typography>
          {correctableBins.length === 0 ? (
            <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>
              There is no bin to correct yet.
            </Typography>
          ) : (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
              <Button
                disabled={submitting}
                onClick={() => setSelectedBins(
                  allSelected ? [] : correctableBins.map((bin) => bin.code)
                )}
                sx={{ justifyContent: 'flex-start', borderRadius: '6px', fontWeight: 600 }}
              >
                {allSelected ? 'Clear selection' : 'Select all bins'}
              </Button>
              {correctableBins.map((bin) => {
                const selected = selectedBins.includes(bin.code);
                return (
                  <Button
                    key={bin.code}
                    variant={selected ? 'contained' : 'text'}
                    aria-pressed={selected}
                    disabled={submitting}
                    onClick={() => setSelectedBins((current) => (
                      current.includes(bin.code)
                        ? current.filter((code) => code !== bin.code)
                        : [...current, bin.code]
                    ))}
                    sx={{ justifyContent: 'flex-start', borderRadius: '6px' }}
                  >
                    {bin.code}
                    {bin.uncounted ? ' — never counted' : ''}
                  </Button>
                );
              })}
              <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mt: 0.5 }}>
                {selectedBins.length === 0
                  ? 'No bins selected.'
                  : `${selectedBins.length} of ${correctableBins.length} ${correctableBins.length === 1 ? 'bin' : 'bins'} selected.`}
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            disabled={submitting}
            onClick={() => setCorrectOpen(false)}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={submitting || selectedBins.length === 0}
            onClick={() => {
              if (selectedBins.length === 0 || !onCorrectBin) return;
              // Selection order is the page's walk order; a lone bin keeps the
              // single-bin contract.
              const chosen = correctableBins
                .map((bin) => bin.code)
                .filter((code) => selectedBins.includes(code));
              setCorrectOpen(false);
              setSelectedBins([]);
              void onCorrectBin(chosen.length === 1 ? chosen[0] : chosen);
            }}
          >
            {selectedBins.length > 1
              ? `Start correction count for ${selectedBins.length} bins`
              : 'Start correction count'}
          </Button>
        </DialogActions>
      </Dialog>

      {isActionable && !canApprove && (
        <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mt: 1.5 }}>
          {submitting
            ? 'Syncing to Shopify.'
            : isPersistedExecuting || isFailed
              ? 'An owner or admin must resume the Shopify sync.'
              : 'An owner or admin must approve the Shopify sync.'}
        </Typography>
      )}

      {isActionable && canApprove && (
        <Box sx={{ mt: 1.5 }}>
          <Button
            variant="contained"
            disabled={submitting}
            onClick={() => { setAcceptedToken(null); setReviewOpen(true); }}
            sx={{ ...WMS_TIER1_ACTION_SX, borderRadius: '6px', fontWeight: 600 }}
          >
            {submitting ? actionLabel : 'Review Shopify sync'}
          </Button>
        </Box>
      )}

      <Dialog
        open={reviewOpen && isActionable && canApprove}
        onClose={() => { if (!submitting) { setAcceptedToken(null); setReviewOpen(false); } }}
        fullWidth
        maxWidth="md"
        aria-labelledby="opening-inventory-review-title"
      >
        <DialogTitle id="opening-inventory-review-title">Review Shopify sync</DialogTitle>
        <DialogContent>
          {status}
          {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
          {comparison?.status === 'ready' ? (
            <Box sx={{ mt: 1.5, maxHeight: '50vh', overflowY: 'auto', border: '1px solid var(--rule)', borderRadius: '8px' }}>
              <Box component="table" aria-label="Opening inventory publication comparison" sx={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, '& th, & td': { textAlign: 'left', p: 0.75, overflowWrap: 'anywhere', borderBottom: '1px solid var(--rule)' }, '& th': { position: 'sticky', top: 0, bgcolor: 'var(--surface)', fontWeight: 600 } }}>
                <thead><tr><th>Variant</th><th>{comparison.resume ? 'Approved Shopify quantity' : 'Current Shopify quantity'}</th><th>Physical quantity</th><th>Proposed adjustment</th></tr></thead>
                <tbody>{comparison.lines.map(line => <tr key={line.lasyncro_variant_id}>
                  <td>{line.display_name || line.lasyncro_variant_id}</td><td>{line.current_shopify_quantity}</td><td>{line.physical_quantity}</td>
                  <td>{line.proposed_adjustment > 0 ? '+' : ''}{line.proposed_adjustment}</td>
                </tr>)}</tbody>
              </Box>
            </Box>
          ) : null}
          <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
            <FormControlLabel control={<Checkbox checked={accepted} disabled={submitting || comparison?.status !== 'ready'}
              onChange={event => setAcceptedToken(event.target.checked ? comparisonKey : null)} />}
              label={OPENING_INVENTORY_ACCEPT_PHRASE} />
            {onRefresh && <Button disabled={submitting} onClick={() => { setAcceptedToken(null); onRefresh(); }}>Refresh comparison</Button>}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button disabled={submitting} onClick={() => { setAcceptedToken(null); setReviewOpen(false); }}>Cancel</Button>
          <Button
            variant="contained"
            disabled={submitting || !acceptanceSatisfied}
            onClick={() => {
              if (submitting || !acceptanceSatisfied) return;
              setAcceptedToken(null);
              void onApprove(true, comparison?.token ?? undefined);
            }}
            sx={{ ...WMS_TIER1_ACTION_SX, borderRadius: '6px', fontWeight: 600 }}
          >
            {actionLabel}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
