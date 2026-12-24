// modules/wms/src/ui/components/RecountReviewPanel.tsx
import { formatLocationAddress, type AddressableLocation } from '@lasyncro/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, TextField, Typography } from '@mui/material';
import { ReceiveCta } from './receive/ReceiveSessionShell.js';
import { recountCopyForCode, recountErrorCode, recountErrorLines, recountErrorMessage } from './recountErrorCopy.js';

/**
 * SF-SCAN-ACT-01 RC04-A — owner/admin review and commit of a count that found
 * discrepancies, shown inside the existing Reconcile Inventory experience.
 *
 * The server is the authority for every rule; disabled states here only mirror
 * it so the reviewer is never offered an action that will be refused. After
 * every decision, and after any uncertain result, the panel reads the task back
 * instead of retrying.
 */

export type RecountReviewLine = {
  recount_line_id: string;
  lasyncro_variant_id: string;
  location_code: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  image_url: string | null;
  expected_quantity: number;
  window_delta: number | null;
  expected_at_count: number | null;
  counted_quantity: number | null;
  variance: number | null;
  count_method: string | null;
  contested: boolean;
  window_state: string;
  window_movement_count: number | null;
  skip_reason: string | null;
  variance_reason: string | null;
  notes: string | null;
  recount_of_line_id: string | null;
  superseded: boolean;
  requires_disposition: boolean;
  disposition: 'escalated' | 'accepted' | 'acknowledged' | 'recounted' | null;
  escalation: { problem_task_id: string; status: string } | null;
  representation: { class: string; code: string | null } | null;
  correction_movement_id: string | null;
  publication: { status: string; hold_reason: string | null } | null;
  /** D6: not sent, because Shopify may already have made this change. Compare the two quantities. */
  shopify_check?: boolean;
};

export type ShopifyStockCheck =
  | { status: 'wait'; reason: string }
  | { status: 'matched' | 'different'; shopify_quantity: number; expected_quantity: number; adjustment: number; checked_at: string };

export type RecountReviewFinding = {
  recount_finding_id: string;
  finding_type: 'unexpected_item' | 'product_defect' | 'packaging_defect';
  quantity: number;
  notes: string | null;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
};

export type RecountReviewDecision = {
  decision: 'accept' | 'recount' | 'escalate';
  variance_reason?: string;
};

export type RecountCommitResult = {
  corrections: number;
  units: number;
  replayed?: boolean;
  publication?: { pending: number; held: number };
};

export type RecountReviewPanelProps = {
  taskId: string;
  onFetchReview: (taskId: string) => Promise<{
    task: { recount_task_id: string; status: string; opening_correction?: boolean };
    lines: RecountReviewLine[];
    findings?: RecountReviewFinding[];
  }>;
  onReviewLine: (taskId: string, lineId: string, body: RecountReviewDecision) => Promise<void>;
  onCommit: (taskId: string) => Promise<RecountCommitResult>;
  onDone: () => void;
  /** D6: read Shopify's quantity now. Omitted means the comparison is not offered. */
  onCheckShopify?: (taskId: string, lineId: string) => Promise<ShopifyStockCheck>;
  /** MI-D23 — floor used only to present the hierarchical address. */
  floorZones?: readonly AddressableLocation[];
};

const REASONS: Array<[string, string]> = [
  ['shrinkage', 'Shrinkage'],
  ['damage', 'Damage'],
  ['misplaced_stock', 'Misplaced stock'],
  ['count_error', 'Count error'],
  ['unrecorded_external_workflow', 'Unrecorded movement'],
  ['unknown', 'Unknown'],
];

const FINDING_LABELS: Record<RecountReviewFinding['finding_type'], string> = {
  unexpected_item: 'Unexpected item',
  product_defect: 'Product defect',
  packaging_defect: 'Packaging defect',
};

const SKIP_LABELS: Record<string, string> = {
  bin_inaccessible: 'Bin inaccessible',
  stock_in_motion: 'Stock in motion',
  bin_not_found: 'Bin not found',
  other: 'Other',
};

// OD4: approved 44px minimum touch target for every control in the panel.
const TOUCH_SX = { '& .MuiButton-root, & .MuiInputBase-root': { minHeight: 44 } } as const;

function signed(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;
  return '0';
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function publicationSummary(publication?: { pending: number; held: number }): string[] {
  if (!publication) return [];
  const out: string[] = [];
  if (publication.pending > 0) out.push(`Shopify update pending for ${plural(publication.pending, 'correction', 'corrections')}.`);
  if (publication.held > 0) out.push(`${plural(publication.held, 'correction', 'corrections')} not sent to Shopify: opening inventory sync isn’t complete.`);
  return out;
}

/** The correction summary of a finished count. Corrections to compare with Shopify have their own section. */
function publicationOf(lines: RecountReviewLine[]) {
  const applied = lines.filter((line) => line.correction_movement_id && !line.shopify_check);
  return {
    pending: applied.filter((l) => l.publication && l.publication.status !== 'held_no_baseline').length,
    held: applied.filter((l) => l.publication?.status === 'held_no_baseline').length,
  };
}

const WAIT_COPY: Record<string, string> = {
  STOCK_REVIEW_OPEN: 'Another problem for this product is still open. Count its bins first, then check again.',
  ORDER_NOT_SETTLED: 'An order placed before this count is not picked or fulfilled yet. Check again when it is.',
  SHOPIFY_UPDATE_PENDING: 'Another stock change for this product is still on its way to Shopify. Check again in a few minutes.',
  STOCK_IN_MOTION: 'Units from a cancelled order are not back in a bin yet. Put them away, then check again.',
};

/** An instruction is only true while nothing sells or moves: it is withdrawn after this long. */
const SHOPIFY_ANSWER_MS = 5 * 60_000;

function ShopifyCheck({ taskId, line, onCheck }: {
  taskId: string; line: RecountReviewLine; onCheck: NonNullable<RecountReviewPanelProps['onCheckShopify']>;
}) {
  const [answer, setAnswer] = useState<ShopifyStockCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (answer?.status !== 'different') return;
    const timer = setTimeout(() => { setAnswer(null); setExpired(true); }, SHOPIFY_ANSWER_MS);
    return () => clearTimeout(timer);
  }, [answer]);

  const check = async () => {
    if (busy) return;
    setBusy(true);
    setAnswer(null);
    setError(null);
    setExpired(false);
    try {
      setAnswer(await onCheck(taskId, line.recount_line_id));
    } catch (e) {
      setError(recountErrorMessage(e, 'Shopify could not be checked. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const name = [line.product_title, line.variant_title].filter(Boolean).join(' · ') || line.sku || 'Item';
  return (
    <Box data-testid={`shopify-check-${line.recount_line_id}`}
      sx={{ border: '1px solid var(--rule)', borderRadius: '10px', p: 1.5, display: 'grid', gap: 1, justifyItems: 'start', minWidth: 0 }}>
      <Typography sx={{ fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</Typography>
      {answer?.status !== 'matched' && (
        <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>
          LaSyncro is corrected. The change was not sent to Shopify, because Shopify may already have made it. Compare the two quantities.
        </Typography>
      )}
      {answer?.status === 'wait' && <Alert severity="info" role="status">{WAIT_COPY[answer.reason] ?? 'Something for this product is still in progress. Check again later.'}</Alert>}
      {answer && answer.status !== 'wait' && (
        <Alert severity={answer.status === 'matched' ? 'success' : 'warning'} role="status">
          {`On hand in Shopify: ${answer.shopify_quantity}. Expected: ${answer.expected_quantity}. `}
          {answer.status === 'matched' ? 'They match. Nothing more to do.'
            : `In Shopify, adjust On hand by ${signed(answer.adjustment)} at your connected location, then check again.`}
          {` Checked at ${new Date(answer.checked_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`}
        </Alert>
      )}
      {expired && <Typography role="status" sx={{ fontSize: 13, color: 'var(--ink-2)' }}>The last answer is out of date. Check again.</Typography>}
      {error && <Alert severity="error">{error}</Alert>}
      {answer?.status !== 'matched' && (
        <Button variant="outlined" color="inherit" disabled={busy} onClick={() => void check()} sx={{ textTransform: 'none', borderColor: 'var(--rule-2)' }}>
          {busy ? 'Checking Shopify…' : answer || error || expired ? 'Check again' : 'Check Shopify quantity'}
        </Button>
      )}
    </Box>
  );
}

function isUncertain(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === undefined || status >= 500;
}

export default function RecountReviewPanel({ taskId, onFetchReview, onReviewLine, onCommit, onDone, onCheckShopify, floorZones }: RecountReviewPanelProps) {
  const [lines, setLines] = useState<RecountReviewLine[] | null>(null);
  const [taskStatus, setTaskStatus] = useState<string | null>(null);
  const [correction, setCorrection] = useState(false);
  const [findings, setFindings] = useState<RecountReviewFinding[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ corrections: number; publication: string[] } | null>(null);
  const inFlight = useRef(false);

  const visible = (lines ?? []).filter((line) => !line.superseded);
  // No discrepancy decision is required for a line that has not been counted
  // yet. That does not make the replacement resolved or eligible for commit.
  const unresolved = visible.filter((line) =>
    line.counted_quantity == null && !line.skip_reason
    && line.disposition !== 'escalated' && line.disposition !== 'recounted');
  const open = visible.filter((line) => line.requires_disposition && !line.disposition).length;
  const canCommit = lines !== null && taskStatus === 'manual_review'
    && unresolved.length === 0 && open === 0;

  const load = useCallback(async () => {
    const review = await onFetchReview(taskId);
    setLines(review.lines);
    setTaskStatus(review.task.status);
    setCorrection(Boolean(review.task.opening_correction));
    setFindings(review.findings ?? []);
    return review;
  }, [onFetchReview, taskId]);

  useEffect(() => {
    load().catch((e) => setError(recountErrorMessage(e, 'This count could not be loaded. Try again.')));
  }, [load]);

  const run = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const decide = (line: RecountReviewLine, body: RecountReviewDecision) => run(async () => {
    setLineErrors((prev) => ({ ...prev, [line.recount_line_id]: '' }));
    try {
      await onReviewLine(taskId, line.recount_line_id, body);
    } catch (e) {
      if (!isUncertain(e)) {
        setLineErrors((prev) => ({ ...prev, [line.recount_line_id]: recountErrorMessage(e, 'This decision could not be saved.') }));
      }
    }
    // Authoritative state, including after an uncertain result.
    try {
      await load();
    } catch (e) {
      setError(recountErrorMessage(e, 'This count could not be refreshed. Try again.'));
    }
  });

  const commit = () => run(async () => {
    if (!canCommit) return;
    setLineErrors({});
    try {
      const result = await onCommit(taskId);
      // What was not sent, and why, is on the lines. Without them, the result itself says how many.
      const after = onCheckShopify ? await load().catch(() => null) : null;
      setDone({
        corrections: result.corrections,
        publication: publicationSummary(after?.lines.some((l) => l.shopify_check) ? publicationOf(after.lines) : result.publication),
      });
      return;
    } catch (e) {
      if (isUncertain(e)) {
        try {
          const review = await load();
          if (review.task.status === 'committed') {
            const applied = review.lines.filter((l) => l.correction_movement_id);
            setDone({
              corrections: applied.length,
              publication: publicationSummary(publicationOf(review.lines)),
            });
            return;
          }
        } catch {
          // fall through
        }
        setError('Corrections could not be confirmed. Check the connection, then try again.');
        return;
      }
      const perLine: Record<string, string> = {};
      for (const refusal of recountErrorLines(e)) perLine[refusal.recount_line_id] = recountCopyForCode(refusal.code, 'This item can’t be corrected yet.');
      setLineErrors(perLine);
      setError(recountCopyForCode(recountErrorCode(e), 'Corrections could not be applied.'));
      try { await load(); } catch { /* keep current view */ }
    }
  });

  const shopifyChecks = onCheckShopify
    ? visible.filter((line) => line.shopify_check).map((line) => (
      <ShopifyCheck key={line.recount_line_id} taskId={taskId} line={line} onCheck={onCheckShopify} />
    ))
    : null;

  if (done) {
    return (
      <Box sx={{ display: 'grid', gap: 1.5, ...TOUCH_SX }}>
        <Alert severity="success" role="status">Corrections applied.</Alert>
        <Typography sx={{ fontSize: 14, color: 'var(--ink-2)' }}>
          {done.corrections === 0 ? 'No stock changed.' : `${plural(done.corrections, 'bin', 'bins')} corrected.`}
        </Typography>
        {done.publication.map((text) => (
          <Typography key={text} sx={{ fontSize: 13, color: 'var(--ink-3)' }}>{text}</Typography>
        ))}
        {shopifyChecks}
        <ReceiveCta onClick={onDone}>Done</ReceiveCta>
      </Box>
    );
  }

  if (!lines) {
    return error
      ? <Alert severity="error">{error}</Alert>
      : <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress size={24} /></Box>;
  }

  return (
    <Box sx={{ display: 'grid', gap: 1.5, minWidth: 0, ...TOUCH_SX }}>
      <Typography sx={{ fontSize: 14, color: 'var(--ink-2)' }}>
        {correction && taskStatus === 'manual_review' ? 'This correction wasn’t applied. Count this bin again.'
          : unresolved.length > 0
          ? `${plural(unresolved.length, 'item still needs', 'items still need')} counting.`
          : taskStatus === 'counting' ? 'Counting is still in progress.'
            : taskStatus === 'committed' ? 'Corrections applied.'
            : open > 0 ? `Decide ${plural(open, 'item', 'items')} before applying corrections.` : 'Every item is decided.'}
      </Typography>

      {error && <Alert severity="error">{error}</Alert>}
      {taskStatus === 'counting' && (
        <>
          <Alert severity="info">Recount requested. Continue counting before reviewing corrections.</Alert>
          <ReceiveCta disabled={busy} onClick={onDone}>Continue counting</ReceiveCta>
        </>
      )}

      {findings.length > 0 && (
        <Box sx={{ display: 'grid', gap: 0.5 }}>
          <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Reported during this count</Typography>
          {findings.map((f) => (
            <Typography key={f.recount_finding_id} sx={{ fontSize: 13, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
              {[`${FINDING_LABELS[f.finding_type]} × ${f.quantity}`,
                [f.product_title, f.variant_title].filter(Boolean).join(' · ') || f.sku, f.notes].filter(Boolean).join(' — ')}
            </Typography>
          ))}
        </Box>
      )}

      {shopifyChecks}

      {visible.map((line) => {
        const counted = line.counted_quantity !== null && line.counted_quantity !== undefined;
        const skipped = !counted && Boolean(line.skip_reason);
        const variance = line.variance ?? 0;
        const decided = line.disposition;
        const reason = reasons[line.recount_line_id] ?? '';
        const applyBlock = skipped ? null
          : line.contested ? recountCopyForCode('RECOUNT_COUNT_CONTESTED', '')
            : line.representation?.code ? recountCopyForCode(line.representation.code, '') : null;
        const canEscalate = !skipped && !decided && (variance !== 0 || (line.contested && (line.counted_quantity ?? 0) > 0));
        const name = [line.product_title, line.variant_title].filter(Boolean).join(' · ') || line.sku || 'Item';

        return (
          <Box
            key={line.recount_line_id}
            data-testid={`recount-review-line-${line.recount_line_id}`}
            sx={{ border: '1px solid var(--rule)', borderRadius: '10px', bgcolor: 'var(--surface)', p: 1.5, display: 'grid', gap: 1, minWidth: 0 }}
          >
            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
              <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', minWidth: 0, overflowWrap: 'anywhere' }}>{name}</Typography>
              <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>{floorZones ? formatLocationAddress(line.location_code, floorZones) : line.location_code}</Typography>
            </Box>

            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', fontSize: 13 }}>
              {!correction && <Typography sx={{ fontSize: 13 }}>{`Expected ${line.expected_at_count ?? line.expected_quantity}`}</Typography>}
              {counted
                ? <Typography sx={{ fontSize: 13 }}>{`Counted ${line.counted_quantity}`}</Typography>
                : skipped
                  ? <Typography sx={{ fontSize: 13 }}>{`Skipped: ${SKIP_LABELS[line.skip_reason ?? ''] ?? 'Not counted'}`}</Typography>
                  : <Typography sx={{ fontSize: 13 }}>Count not yet recorded.</Typography>}
              {counted && !correction && <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{`Difference ${signed(variance)}`}</Typography>}
            </Box>

            {line.contested && !correction && (
              <Typography sx={{ fontSize: 12, color: 'var(--accent-text)' }}>Stock moved during this count.</Typography>
            )}

            {correction && taskStatus === 'manual_review' && (counted || skipped) && (
              <Button
                variant="outlined"
                color="inherit"
                disabled={busy}
                onClick={() => void decide(line, { decision: 'recount' })}
                sx={{ textTransform: 'none', borderColor: 'var(--rule-2)', justifySelf: 'start' }}
              >
                Count again
              </Button>
            )}

            {counted && !correction && line.variance === 0 && !line.requires_disposition && !decided && (
              <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>Matched.</Typography>
            )}
            {decided === 'accepted' && <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>{taskStatus === 'committed' ? 'Correction applied.' : 'Correction will be applied.'}</Typography>}
            {decided === 'acknowledged' && <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>Skip recorded.</Typography>}
            {decided === 'escalated' && <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>With Problem Center.</Typography>}

            {!correction && (counted || skipped) && line.requires_disposition && decided !== 'escalated' && taskStatus !== 'committed' && (
              <Box sx={{ display: 'grid', gap: 1 }}>
                {!decided && (
                  <TextField
                    select
                    size="small"
                    label="Reason"
                    value={reason}
                    onChange={(e) => setReasons((prev) => ({ ...prev, [line.recount_line_id]: e.target.value }))}
                    SelectProps={{ native: true }}
                    InputLabelProps={{ shrink: true }}
                    id={`recount-reason-${line.recount_line_id}`}
                    disabled={busy || Boolean(applyBlock)}
                    sx={{ maxWidth: { xs: '100%', sm: 280 } }}
                  >
                    <option value="" disabled>Choose a reason</option>
                    {REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </TextField>
                )}
                {applyBlock && !decided && (
                  <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>{applyBlock}</Typography>
                )}
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', flexDirection: { xs: 'column', sm: 'row' } }}>
                  {!decided && (
                    <Button
                      variant="contained"
                      disableElevation
                      disabled={busy || !reason || Boolean(applyBlock)}
                      onClick={() => void decide(line, { decision: 'accept', variance_reason: reason })}
                      sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', textTransform: 'none', '&:hover': { bgcolor: 'var(--accent-hover)' } }}
                    >
                      {skipped ? 'Record skip' : 'Apply correction'}
                    </Button>
                  )}
                  <Button
                    variant="outlined"
                    color="inherit"
                    disabled={busy}
                    onClick={() => void decide(line, { decision: 'recount' })}
                    sx={{ textTransform: 'none', borderColor: 'var(--rule-2)' }}
                  >
                    Recount
                  </Button>
                  <Button
                    variant="outlined"
                    color="inherit"
                    disabled={busy || !canEscalate}
                    onClick={() => void decide(line, { decision: 'escalate' })}
                    sx={{ textTransform: 'none', borderColor: 'var(--rule-2)' }}
                  >
                    Send to Problem Center
                  </Button>
                </Box>
              </Box>
            )}

            {lineErrors[line.recount_line_id] && (
              <Alert severity="warning" sx={{ py: 0 }}>{lineErrors[line.recount_line_id]}</Alert>
            )}
          </Box>
        );
      })}

      {!correction && taskStatus === 'committed' && <ReceiveCta onClick={onDone}>Done</ReceiveCta>}
      {!correction && taskStatus !== 'committed' && (
        <ReceiveCta disabled={busy || !canCommit} onClick={() => void commit()}>
          Apply corrections
        </ReceiveCta>
      )}
    </Box>
  );
}
