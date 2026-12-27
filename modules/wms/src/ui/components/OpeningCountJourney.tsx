// OPS-UX-01 count journey (JC1-JC10) — everything behind the opening count card,
// in one window with steps. Presentation only: it names bins and consent, and the
// page and server decide. Contract: docs/playbooks/wms_webapp_workflow_playbook.md.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { ActionButton, CheckField, EntityDetailModal, FilterChipGroup, InlineNotice } from '@lasyncro/shared/ui';
import { BinPicker, PageControls, useFitRows, type PickerGroup } from './BinPicker.js';
import {
  comparisonUnavailableMessage, OPENING_INVENTORY_ACCEPT_PHRASE, OPENING_INVENTORY_SETUP_MESSAGE, OPENING_INVENTORY_SETUP_TITLE,
  SETUP_ISSUE_COPY, type OpeningInventoryBinProgress, type OpeningInventoryCutoverView,
} from './openingInventoryModel.js';

/** A starting choice, not a limit (JC2): the rest stays one press away. */
export const PRESELECT_BINS = 50;
const OPEN_BINS_PER_PAGE = 6;

export type JourneyStep = 'details' | 'choose' | 'bins' | 'review' | 'shopify';
export type JourneyFrame = { step: JourneyStep; openBin?: string };
export interface OpeningCountStartResult {
  /** The page moved on to the first count. */
  entered: boolean;
  ready: number;
  failures: { locationCode: string; message: string }[];
}
export interface OpenBin { key: string; label: string; render: (review: () => void, leave: () => void) => ReactNode }

const STEP_TITLE: Record<JourneyStep, string> = {
  details: 'Opening count', choose: 'Choose bins to count', bins: 'Bins still open', review: 'Review count', shopify: 'Update Shopify',
};
const bins = (n: number) => `${n} ${n === 1 ? 'bin' : 'bins'}`;
/** Page messages continue the bin code ("is being counted…"); server messages are sentences of their own. */
const refusal = (f: OpeningCountStartResult['failures'][number]) => `${f.locationCode}${/^[a-z]/.test(f.message) ? ' ' : ': '}${f.message}`;
const products = (n: number) => `${n} ${n === 1 ? 'product' : 'products'}`;

type GroupKey = 'missing' | 'open' | 'counted' | 'unavailable';
/** Mirrors what the server would refuse, so a merchant is not offered a dead end. The server still decides. */
export function groupOpeningBins(progress: OpeningInventoryCutoverView['progress'], currentUserId?: number | null): PickerGroup<GroupKey>[] {
  const reason = (bin: OpeningInventoryBinProgress): string | null => {
    if (bin.progress_state === 'needs_review') return 'Needs review';
    if (bin.progress_state === 'complete' || currentUserId == null) return null;
    return [bin.claimed_by, bin.assigned_to].some((holder) => holder != null && holder !== currentUserId) ? 'With someone else' : null;
  };
  const free = progress.bins.filter((bin) => reason(bin) === null);
  const as = (list: OpeningInventoryBinProgress[]) => list.map((bin) => ({ code: bin.location_code }));
  return [
    { key: 'missing', label: 'Never counted', bins: (progress.uncounted_locations ?? []).map((code) => ({ code })) },
    { key: 'open', label: 'To finish', bins: as(free.filter((bin) => bin.progress_state !== 'complete')) },
    { key: 'counted', label: 'Counted', bins: as(free.filter((bin) => bin.progress_state === 'complete')) },
    { key: 'unavailable', label: 'Not available', unavailable: true,
      bins: progress.bins.filter((bin) => reason(bin) !== null).map((bin) => ({ code: bin.location_code, detail: reason(bin) as string })) },
  ];
}

export interface OpeningCountJourneyProps {
  view: OpeningInventoryCutoverView;
  /** Empty = closed. The last frame is the visible step. */
  stack: JourneyFrame[];
  onStack: (stack: JourneyFrame[]) => void;
  canApprove: boolean;
  canCorrect: boolean;
  isActionable: boolean;
  submitting: boolean;
  error: string | null;
  actionLabel: string;
  currentUserId?: number | null;
  startProgress?: { done: number; total: number } | null;
  /** Bins counted in the batch that just ended, when this window returned for the next one. */
  finishedBins: number;
  openBins: OpenBin[];
  renderReview?: (key: string, done: () => void) => ReactNode;
  onApprove: (acceptPhysicalTruth: boolean, comparisonToken?: string) => void | Promise<void>;
  onCorrectBin?: (selection: string | string[]) => void | Promise<OpeningCountStartResult | void>;
  onRefresh?: () => void;
}

/** Server totals for this count only; bins outside it are reported separately. */
export function BinProgress({ completed, total }: { completed: number; total: number }) {
  const label = `${completed} of ${total} ${total === 1 ? 'bin' : 'bins'} counted`;
  return (
    <Box role="progressbar" aria-label="Opening count progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={completed} aria-valuetext={label}
      sx={{ mt: 0.75, display: 'grid', gap: 0.5, minWidth: 0 }}>
      <Box aria-hidden="true" sx={{ height: 4, borderRadius: '100px', bgcolor: 'var(--rule-2)', overflow: 'hidden' }}>
        <Box sx={{ height: '100%', width: `${Math.min(100, Math.max(0, (completed / total) * 100))}%`, borderRadius: '100px', bgcolor: 'var(--space-azure)' }} />
      </Box>
      <Typography sx={{ fontSize: 11.5, color: 'var(--ink-2)', fontVariantNumeric: 'tabular-nums' }}>{label}</Typography>
    </Box>
  );
}

function Row({ title, body, tone, action }: { title: string; body?: string; tone?: 'warning'; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, py: 1.25, borderTop: '1px solid var(--rule)', minWidth: 0 }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography sx={{ fontSize: 14, fontWeight: 500, color: tone ? 'var(--warning-text)' : 'var(--ink)' }}>{title}</Typography>
        {body && <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>{body}</Typography>}
      </Box>
      {action && <Box sx={{ flexShrink: 0 }}>{action}</Box>}
    </Box>
  );
}

const Footer = ({ children }: { children: ReactNode }) => (
  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.25, minWidth: 0 }}>{children}</Box>
);

function Comparison({ view }: { view: OpeningInventoryCutoverView }) {
  const lines = view.comparison?.lines ?? [];
  const changed = lines.filter((line) => line.proposed_adjustment !== 0);
  const [filter, setFilter] = useState<'changes' | 'all'>(changed.length > 0 ? 'changes' : 'all');
  const [requestedPage, setPage] = useState(0);
  const bodyRef = useRef<HTMLElement | null>(null);
  // A phone gives a product name three lines, so variants stay apart.
  const rowHeight = typeof window !== 'undefined' && window.innerWidth <= 600 ? 56 : 36;
  const { rows } = useFitRows(bodyRef, rowHeight, 0, 10);
  const shown = filter === 'changes' && changed.length > 0 ? changed : lines;
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(shown.length / rows) - 1));
  if (lines.length === 0) return null;
  return (
    <Box sx={{ minWidth: 0 }}>
      {changed.length > 0 && changed.length < lines.length && (
        <Box sx={{ mb: 1, '@media (max-width: 600px), (pointer: coarse)': { '& button': { minHeight: 44 } } }}>
          <FilterChipGroup label="Show products" active={filter} onSelect={(key) => { setFilter(key); setPage(0); }}
            options={[{ key: 'changes', label: `Changes ${changed.length}` }, { key: 'all', label: `All products ${lines.length}` }]} />
        </Box>
      )}
      <Box component="table" aria-label="Shopify and counted quantities" sx={{
        width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 13, fontVariantNumeric: 'tabular-nums',
        '& td': { height: rowHeight }, '& th, & td': { p: 0, px: 0.75, textAlign: 'right', borderBottom: '1px solid var(--rule)' },
        '& th': { height: 36, fontSize: 12, fontWeight: 500, color: 'var(--ink-3)' },
        '& th:first-of-type, & td:first-of-type': { width: '46%', pl: 0, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        '& td:last-of-type': { fontWeight: 600 },
      }}>
        <thead><tr><th scope="col">Product</th><th scope="col">{view.comparison?.resume ? 'Approved' : 'Shopify now'}</th><th scope="col">Counted</th><th scope="col">Change</th></tr></thead>
        <Box component="tbody" ref={bodyRef}>{shown.slice(page * rows, (page + 1) * rows).map((line) => {
          const name = line.display_name || line.lasyncro_variant_id;
          return (
            <tr key={line.lasyncro_variant_id}>
              <td title={name}><Box component="span" sx={{ '@media (max-width: 600px)': { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'normal', fontSize: 12, lineHeight: 1.35 } }}>{name}</Box></td><td>{line.current_shopify_quantity}</td><td>{line.physical_quantity}</td>
              <td>{line.proposed_adjustment > 0 ? '+' : ''}{line.proposed_adjustment}</td>
            </tr>
          );
        })}</Box>
      </Box>
      <PageControls page={page} pageSize={rows} total={shown.length} noun="products" onPage={setPage} />
    </Box>
  );
}

export function OpeningCountJourney({
  view, stack, onStack, canApprove, canCorrect, isActionable, submitting, error, actionLabel, currentUserId, startProgress,
  finishedBins, openBins, renderReview, onApprove, onCorrectBin, onRefresh,
}: OpeningCountJourneyProps) {
  const { progress, cutover, comparison } = view;
  const open = stack.length > 0;
  const groups = useMemo(() => groupOpeningBins(progress, currentUserId), [progress, currentUserId]);
  const missing = progress.uncounted_locations ?? [];

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [group, setGroup] = useState<GroupKey>('missing');
  const preselected = useRef(false);
  const [outcome, setOutcome] = useState<OpeningCountStartResult | 'unconfirmed' | null>(null);
  const [starting, setStarting] = useState(false);
  const inFlight = useRef(false);
  const [acceptedToken, setAcceptedToken] = useState<string | null>(null);
  const [binsPage, setBinsPage] = useState(0);
  const pending = submitting || starting;

  // A step whose reason disappeared (a refresh, another person) falls back to the overview.
  const valid = (frame: JourneyFrame) => frame.step === 'shopify' ? isActionable && canApprove
    : frame.step === 'choose' ? canCorrect || pending
      : frame.step === 'bins' ? openBins.length > 0 : true;
  const last = useRef<JourneyFrame>({ step: 'details' });
  const top = stack[stack.length - 1];
  // While the window fades out it keeps showing its last step.
  if (top) last.current = valid(top) ? top : { step: 'details' };
  const frame = last.current;
  const parent = frame.step === 'details' ? undefined : stack[stack.length - 2];

  // Every opening starts fresh; Back and filters inside one opening keep the choice.
  // The choice is cleared on opening, so it stays visible while the window fades out.
  useEffect(() => {
    setAcceptedToken(null);
    if (!open) return;
    preselected.current = false;
    setSelected(new Set());
    setOutcome(null);
    setBinsPage(0);
  }, [open]);
  const wantsMissing = top?.step === 'choose' && top.openBin !== 'counted';
  useEffect(() => {
    if (!wantsMissing || preselected.current) return;
    preselected.current = true;
    setGroup('missing');
    setSelected((current) => new Set([...current, ...missing.slice(0, PRESELECT_BINS)]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsMissing]);

  // JC9 — moving between steps moves focus with it.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const previousDepth = useRef(0);
  const openedBy = useRef<string[]>([]);
  useEffect(() => {
    const before = previousDepth.current;
    previousDepth.current = stack.length;
    if (before === 0 || stack.length === 0 || before === stack.length) return;
    const opener = before > stack.length ? openedBy.current[stack.length - 1] : undefined;
    const target = opener && bodyRef.current?.querySelector<HTMLElement>(`#${opener}`);
    (target || bodyRef.current)?.focus();
  }, [stack.length]);

  const go = (next: JourneyFrame, openerId: string) => {
    openedBy.current[stack.length - 1] = openerId;
    if (next.step === 'choose') setGroup(next.openBin === 'counted' ? 'counted' : 'missing');
    onStack([...stack, next]);
  };
  const back = () => { if (!pending) { setAcceptedToken(null); onStack(stack.slice(0, -1)); } };
  const close = () => { if (!pending) onStack([]); };

  // ── Choose bins ──
  const failures = outcome && outcome !== 'unconfirmed' ? outcome.failures.filter((f) => selected.has(f.locationCode)) : [];
  const counted = new Set(groups[2].bins.map((bin) => bin.code));
  const refused = new Set(failures.map((f) => f.locationCode));
  const unavailable = new Set(groups[3].bins.map((bin) => bin.code));
  // Walk order, and only bins that can still be started or were just refused by name.
  const chosen = [...progress.bins.map((bin) => bin.location_code), ...missing]
    .filter((code) => selected.has(code) && (!unavailable.has(code) || refused.has(code)));
  const again = chosen.filter((code) => counted.has(code)).length;
  const start = async () => {
    if (chosen.length === 0 || !onCorrectBin || inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setOutcome(null);
    try {
      const result = await onCorrectBin(chosen.length === 1 ? chosen[0] : chosen);
      if (!result || result.entered) onStack([]);
      else setOutcome(result);
    } catch {
      setOutcome('unconfirmed');
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  };
  const leaveOut = () => {
    setSelected((current) => new Set([...current].filter((code) => !refused.has(code))));
    setOutcome(null);
    bodyRef.current?.focus();
  };

  // ── Shopify ──
  const comparisonKey = comparison?.token ?? (comparison?.resume ? 'resume-frozen' : null);
  const accepted = comparisonKey !== null && acceptedToken === comparisonKey;
  const canUpdate = comparison?.status === 'ready' && accepted && !pending;
  const isFailed = cutover?.status === 'failed';
  const isUnfinished = cutover?.status === 'executing';

  const syncNotices = (
    <>
      {isUnfinished && !submitting && <InlineNotice tone="warning">A Shopify sync was started but has not finished. Resuming continues the same sync.</InlineNotice>}
      {isFailed && cutover?.error_message && <InlineNotice tone="error">Shopify sync failed: {cutover.error_message}</InlineNotice>}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      {isActionable && comparison?.status !== 'ready' && (
        <InlineNotice tone="warning">
          {comparison?.reason === 'OPENING_CUTOVER_INVENTORY_SETUP' ? (
            <>
              <Typography sx={{ fontWeight: 600, fontSize: 13 }}>{OPENING_INVENTORY_SETUP_TITLE}</Typography>
              <Typography sx={{ fontSize: 13 }}>{OPENING_INVENTORY_SETUP_MESSAGE}</Typography>
              {(comparison.affected ?? []).length > 0 && (
                <Box component="ul" aria-label="Affected products" sx={{ m: 0, mt: 0.5, pl: 2.25 }}>
                  {(comparison.affected ?? []).map((product) => (
                    <li key={product.lasyncro_variant_id}>
                      <Typography sx={{ fontSize: 13 }}>
                        {[product.product_title ?? 'Untitled product', product.variant_title === 'Default Title' ? null : product.variant_title, product.sku].filter(Boolean).join(' · ')}
                        {' — '}{SETUP_ISSUE_COPY[product.issue]}
                      </Typography>
                    </li>
                  ))}
                </Box>
              )}
            </>
          ) : comparisonUnavailableMessage(comparison?.reason)}
        </InlineNotice>
      )}
    </>
  );

  const openStates = progress.needs_review_bins > 0
    ? `${progress.needs_review_bins} ${progress.needs_review_bins === 1 ? 'bin needs' : 'bins need'} review`
    : `${bins(progress.remaining_bins)} to finish`;

  let subtitle: ReactNode;
  let body: ReactNode;
  let footer: ReactNode;
  switch (frame.step) {
    case 'choose':
      subtitle = finishedBins > 0 && missing.length > 0 ? `${bins(finishedBins)} counted. ${missing.length} left.` : undefined;
      body = (
        <Box sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
          {(outcome === 'unconfirmed' || failures.length > 0) && (
            <InlineNotice tone="error" action={failures.length > 0 && (
              <ActionButton tone="secondary" size="adaptive" onClick={leaveOut}>
                {failures.length === 1 ? `Leave out ${failures[0].locationCode}` : `Leave out ${bins(failures.length)}`}
              </ActionButton>
            )}>
              {outcome === 'unconfirmed' || !outcome
                ? 'We couldn’t confirm the start. Try again; no bin is started twice.'
                : (
                  <>
                    {outcome.ready > 0 && <>{outcome.ready} of {bins(outcome.ready + outcome.failures.length)} {outcome.ready === 1 ? 'is' : 'are'} ready. </>}
                    {failures.slice(0, 3).map(refusal).join(' ')}
                    {failures.length > 3 && ` ${bins(failures.length - 3)} more could not start: ${failures.slice(3).map((f) => f.locationCode).join(', ')}.`}
                  </>
                )}
            </InlineNotice>
          )}
          {groups.some((g) => g.bins.length > 0)
            ? <BinPicker<GroupKey> groups={groups} group={group} onGroup={setGroup} selected={selected} onChange={setSelected} disabled={pending} />
            : <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>There is no bin to count yet.</Typography>}
        </Box>
      );
      footer = (
        <Footer>
          <Typography role="status" sx={{ flex: '1 1 200px', fontSize: 13, color: 'var(--ink-2)' }}>
            {pending
              ? startProgress ? `Preparing ${startProgress.done} of ${bins(startProgress.total)}…` : 'Preparing…'
              : `${chosen.length} selected. ${again > 0
                ? `${again} counted ${again === 1 ? 'bin' : 'bins'} will be counted again; the first count is kept.`
                : 'Starting changes no stock.'}`}
          </Typography>
          <Box sx={{ ml: 'auto' }}>
            <ActionButton tone="primary" size="adaptive" disabled={pending || chosen.length === 0} onClick={() => void start()}>
              {pending ? 'Preparing…' : chosen.length === 0 ? 'Count bins' : `Count ${bins(chosen.length)}`}
            </ActionButton>
          </Box>
        </Footer>
      );
      break;
    case 'bins': {
      const page = Math.min(binsPage, Math.max(0, Math.ceil(openBins.length / OPEN_BINS_PER_PAGE) - 1));
      subtitle = bins(openBins.length);
      body = (
        <Box>
          {/* Same work-in-progress blue as the page; a dialog does not inherit it. */}
          <Box sx={{ '--work-now-bar': 'var(--space-azure)', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1, minWidth: 0, '@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' } }}>
            {openBins.slice(page * OPEN_BINS_PER_PAGE, (page + 1) * OPEN_BINS_PER_PAGE).map((bin) => (
              <Box key={bin.key} sx={{ minWidth: 0 }}>{bin.render(() => go({ step: 'review', openBin: bin.key }, 'opening-count-step'), close)}</Box>
            ))}
          </Box>
          <PageControls page={page} pageSize={OPEN_BINS_PER_PAGE} total={openBins.length} noun="open bins" onPage={setBinsPage} />
        </Box>
      );
      break;
    }
    case 'review':
      subtitle = openBins.find((bin) => bin.key === frame.openBin)?.label;
      body = frame.openBin && renderReview?.(frame.openBin, () => onStack(stack.slice(0, -1)));
      break;
    case 'shopify': {
      const changes = comparison?.status === 'ready' ? comparison.lines.filter((line) => line.proposed_adjustment !== 0).length : 0;
      const same = (comparison?.lines.length ?? 0) - changes;
      subtitle = comparison?.status !== 'ready' ? undefined
        : comparison.resume ? 'Resume with the quantities already approved.'
          : changes === 0 ? 'Every quantity matches. Confirm to finish.'
            : `${products(changes)} will change.${same > 0 ? ` ${same} already ${same === 1 ? 'matches' : 'match'}.` : ''}`;
      body = <>
        <Box sx={{ display: 'grid', gap: 1, '&:not(:empty)': { mb: 1.5 } }}>{syncNotices}</Box>
        {comparison?.status === 'ready' && <Comparison view={view} />}
      </>;
      footer = (
        <Footer>
          <CheckField label={OPENING_INVENTORY_ACCEPT_PHRASE} checked={accepted} disabled={pending || comparison?.status !== 'ready'}
            onChange={(on) => setAcceptedToken(on ? comparisonKey : null)} />
          <Box sx={{ display: 'flex', gap: 1, ml: 'auto' }}>
            {onRefresh && <ActionButton tone="secondary" size="adaptive" disabled={pending} onClick={() => { setAcceptedToken(null); onRefresh(); }}>Refresh</ActionButton>}
            <ActionButton tone="primary" size="adaptive" disabled={!canUpdate} onClick={() => {
              if (!canUpdate) return;
              setAcceptedToken(null);
              void onApprove(true, comparison?.token ?? undefined);
            }}>{actionLabel}</ActionButton>
          </Box>
        </Footer>
      );
      break;
    }
    default:
      body = (
        <Box sx={{ minWidth: 0 }}>
          {progress.total_bins > 0 && <Box sx={{ mb: 1.5 }}><BinProgress completed={progress.complete_bins} total={progress.total_bins} /></Box>}
          <Box sx={{ display: 'grid', gap: 1, '&:not(:empty)': { mb: 1.5 } }}>{syncNotices}</Box>
          {progress.state === 'not_started' && <Row title="Not started" body="Start it from Setup in Ops Console. Count every bin before stock is sent to Shopify." />}
          {isActionable && (
            <Row title={progress.state === 'review_required' ? `Count differs from Shopify for ${products(progress.difference_count)}` : 'All bins counted'}
              body={canApprove ? 'Updating Shopify sets it to what you counted.'
                : submitting ? 'Updating Shopify.'
                  : isUnfinished || isFailed ? 'An owner or admin must resume the Shopify sync.' : 'An owner or admin must approve the Shopify sync.'}
              action={canApprove && <ActionButton id="opening-count-shopify" tone={missing.length > 0 && canCorrect ? 'secondary' : 'primary'} size="adaptive" disabled={pending} onClick={() => go({ step: 'shopify' }, 'opening-count-shopify')}>Review Shopify sync</ActionButton>} />
          )}
          {missing.length > 0 && (
            <Row tone="warning" title={`${bins(missing.length)} never counted`} body="Shopify can’t be updated until these are counted, so their stock never shows as empty."
              action={canCorrect && <ActionButton id="opening-count-missing" tone="primary" size="adaptive" disabled={pending} onClick={() => go({ step: 'choose' }, 'opening-count-missing')}>Count missing bins</ActionButton>} />
          )}
          {progress.state !== 'not_started' && (progress.remaining_bins > 0 || openBins.length > 0) && (
            <Row tone={progress.needs_review_bins > 0 ? 'warning' : undefined} title={openStates}
              body={progress.needs_review_bins > 0 ? 'Review these before updating Shopify.' : undefined}
              action={openBins.length > 0 && <ActionButton id="opening-count-open" tone="secondary" size="adaptive" disabled={pending} onClick={() => go({ step: 'bins' }, 'opening-count-open')}>View bins</ActionButton>} />
          )}
          {progress.complete_bins > 0 && canCorrect && (
            <Row title={`${bins(progress.complete_bins)} counted`} body="You can count a bin again until Shopify is updated."
              action={<ActionButton id="opening-count-again" tone="secondary" size="adaptive" disabled={pending} onClick={() => go({ step: 'choose', openBin: 'counted' }, 'opening-count-again')}>Count again</ActionButton>} />
          )}
        </Box>
      );
  }

  const narrow = typeof window !== 'undefined' && window.innerWidth <= 600;
  return (
    <EntityDetailModal
      entityId={open ? 'opening-count' : null}
      onClose={close}
      title={STEP_TITLE[frame.step]}
      subtitle={subtitle}
      maxWidth="md"
      placement={narrow ? 'bottom' : 'center'}
      dismissDisabled={pending}
      parentNavigation={parent ? { label: STEP_TITLE[parent.step], onNavigate: back } : undefined}
      footerActions={footer}
    >
      <Box ref={bodyRef} id="opening-count-step" tabIndex={-1} aria-label={STEP_TITLE[frame.step]} role="group" sx={{ outline: 'none', minWidth: 0 }}>{body}</Box>
    </EntityDetailModal>
  );
}
