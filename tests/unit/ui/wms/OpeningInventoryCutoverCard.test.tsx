// 4b-2b GRILL-04 — merchant opening inventory cutover card.
//
// Renders the extracted OpeningInventoryCutoverCard directly — not
// WmsModuleFT2 (30+ prop surface; see RecountFreshNoBins.test.tsx for the
// precedent). The card is presentational: canonical state comes from
// GET /api/v1/wms/opening-inventory/progress and the only thing it may
// send back is the explicit physical-truth acceptance boolean. It never
// computes deltas or Shopify quantities.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  OpeningInventoryCutoverCard,
  type OpeningInventoryCutoverView,
  type OpeningInventoryCutoverCardProps,
} from '../../../../modules/wms/src/ui/components/OpeningInventoryCutoverCard';

const ACCEPT_PHRASE = 'Update Shopify to match my physical count';
const SYNC_LABEL = 'Update Shopify';

type ProgressOverrides = Partial<OpeningInventoryCutoverView['progress']>;
type Cutover = NonNullable<OpeningInventoryCutoverView['cutover']>;

function cutover(overrides: Partial<Cutover> & Pick<Cutover, 'status'>): Cutover {
  return {
    physical_truth_accepted: false,
    error_code: null,
    error_message: null,
    completed_at: null,
    ...overrides,
  };
}

function view(
  progress: ProgressOverrides,
  extra: Partial<Omit<OpeningInventoryCutoverView, 'progress'>> = {}
): OpeningInventoryCutoverView {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2',
      reconciliation_required: true,
      started_at: '2026-09-20T00:00:00.000Z',
      state: 'not_started',
      total_bins: 4,
      complete_bins: 0,
      in_progress_bins: 0,
      needs_review_bins: 0,
      not_started_bins: 4,
      remaining_bins: 4,
      progress_pct: 0,
      all_bins_settled: false,
      difference_count: 0,
      differences: [],
      bins: [],
      ...progress,
    },
    cutover: null,
    shopify_synced_at: null,
    comparison: { status: 'ready', token: 'reviewed', resume: false, lines: [] },
    ...extra,
  };
}

function renderCard(props: Partial<OpeningInventoryCutoverCardProps> & { view: OpeningInventoryCutoverView | null }) {
  const onApprove = props.onApprove ?? jest.fn();
  const utils = render(
    <OpeningInventoryCutoverCard
      canApprove={props.canApprove ?? true}
      submitting={props.submitting ?? false}
      error={props.error ?? null}
      view={props.view}
      onApprove={onApprove}
    />
  );
  openReview();
  return { ...utils, onApprove };
}

/** GH-1341 UX-17, OPS-UX-01: comparison and consent live in the window; without that step, the details do. */
function openReview() {
  if (screen.queryByRole('button', { name: /updating shopify/i })) return;
  const review = screen.queryByRole('button', { name: 'Review Shopify sync' }) ?? screen.queryByRole('button', { name: 'View details' });
  if (review && !(review as HTMLButtonElement).disabled) fireEvent.click(review);
}
const details = () => within(screen.getByRole('dialog', { name: 'Opening count' }));

function expectNoAction() {
  // The open window offers nothing but Close.
  expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Close']);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
}

const REVIEW_REQUIRED = view({
  state: 'review_required',
  complete_bins: 4,
  not_started_bins: 0,
  remaining_bins: 0,
  progress_pct: 100,
  all_bins_settled: true,
  difference_count: 2,
  differences: [
    { lasyncro_variant_id: 'v1', expected_quantity: 5, observed_quantity: 3, delta: -2 },
    { lasyncro_variant_id: 'v2', expected_quantity: 1, observed_quantity: 2, delta: 1 },
  ],
});

const READY = view({
  state: 'ready_for_cutover',
  complete_bins: 4,
  not_started_bins: 0,
  remaining_bins: 0,
  progress_pct: 100,
  all_bins_settled: true,
});

describe('OpeningInventoryCutoverCard — non-actionable states', () => {
  test('not_required renders nothing', () => {
    const { container } = renderCard({ view: view({ state: 'not_required', reconciliation_required: false }) });
    expect(container).toBeEmptyDOMElement();
  });

  test('null view renders nothing', () => {
    const { container } = renderCard({ view: null });
    expect(container).toBeEmptyDOMElement();
  });

  test('not_started is informational only', () => {
    renderCard({ view: view({ state: 'not_started' }) });
    expect(details().getByText(/Start it from Setup in Ops Console/)).toBeInTheDocument();
    expectNoAction();
  });

  test('GRILL-04A counting => informational, no cutover CTA', () => {
    renderCard({
      view: view({ state: 'counting', complete_bins: 1, in_progress_bins: 1, not_started_bins: 2, remaining_bins: 3, progress_pct: 25 }),
    });
    expect(screen.getByText(/count in progress/i)).toBeInTheDocument();
    expect(details().getByText(/1 of 4 bins/i)).toBeInTheDocument();
    expectNoAction();
  });

  test('GRILL-04B needs_bin_review => informational, no cutover CTA', () => {
    renderCard({
      view: view({ state: 'needs_bin_review', complete_bins: 3, needs_review_bins: 1, not_started_bins: 0, remaining_bins: 1 }),
    });
    expect(details().getByText(/1 bin needs review/i)).toBeInTheDocument();
    expectNoAction();
  });
});

describe('OpeningInventoryCutoverCard — owner/admin approval', () => {
  test('GRILL-04C review_required: explicit acceptance gates the action and callback receives true', () => {
    const { onApprove } = renderCard({ view: REVIEW_REQUIRED, canApprove: true });

    const checkbox = screen.getByRole('checkbox', { name: ACCEPT_PHRASE });
    expect(checkbox).not.toBeChecked();
    expect(screen.getByText(ACCEPT_PHRASE)).toBeInTheDocument();

    const action = screen.getByRole('button', { name: SYNC_LABEL });
    expect(action).toBeDisabled();

    fireEvent.click(action);
    expect(onApprove).not.toHaveBeenCalled();

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(action).toBeEnabled();

    fireEvent.click(action);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04C review_required: un-accepting disables the action again', () => {
    renderCard({ view: REVIEW_REQUIRED, canApprove: true });
    const checkbox = screen.getByRole('checkbox', { name: ACCEPT_PHRASE });
    const action = screen.getByRole('button', { name: SYNC_LABEL });

    fireEvent.click(checkbox);
    fireEvent.click(checkbox);
    expect(action).toBeDisabled();
  });

  test('GRILL-04D ready_for_cutover: matching quantities still require explicit publication approval', () => {
    const { onApprove } = renderCard({ view: READY, canApprove: true });

    expect(screen.getByRole('checkbox')).not.toBeChecked();
    const action = screen.getByRole('button', { name: SYNC_LABEL });
    expect(action).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));

    fireEvent.click(action);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });
});

describe('OpeningInventoryCutoverCard — operator', () => {
  test.each([
    ['review_required', REVIEW_REQUIRED],
    ['ready_for_cutover', READY],
    ['failed', view(READY.progress, { cutover: cutover({ status: 'failed', error_code: 'OPENING_CUTOVER_SHOPIFY', error_message: 'Shopify did not accept the update.' }) })],
  ])('GRILL-04E operator sees %s status but no approval/cutover action', (_label, v) => {
    const { onApprove } = renderCard({ view: v, canApprove: false });
    expect(details().getByText(/owner or admin/i)).toBeInTheDocument();
    expectNoAction();
    expect(onApprove).not.toHaveBeenCalled();
  });
});

describe('OpeningInventoryCutoverCard — cutover lifecycle', () => {
  test.each([
    ['cutover.status complete', view(READY.progress, { cutover: cutover({ status: 'complete', completed_at: '2026-09-23T10:00:00.000Z' }) })],
    ['shopify_synced_at set', view(REVIEW_REQUIRED.progress, { shopify_synced_at: '2026-09-23T10:00:00.000Z' })],
  ])('GRILL-04F %s => success, no action', (_label, v) => {
    // UX-D02: success is temporary — pin "now" inside the 24h window of the
    // fixture's completion timestamp (lifecycle covered by *.success-lifecycle-uxd).
    jest.useFakeTimers().setSystemTime(Date.parse('2026-09-23T11:00:00.000Z'));
    renderCard({ view: v, canApprove: true });
    expect(screen.getByText(/synced to shopify/i)).toBeInTheDocument();
    // No sync action; the only control is the UX-D02 acknowledgement.
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Dismiss opening inventory confirmation']);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  test('GRILL-04I persisted executing + no local request: owner/admin can resume via the same callback', () => {
    const { onApprove } = renderCard({
      view: view(READY.progress, { cutover: cutover({ status: 'executing' }) }),
      canApprove: true,
      submitting: false,
    });
    expect(screen.getByText(/started but has not finished/i)).toBeInTheDocument();
    const resume = screen.getByRole('button', { name: /resume shopify sync/i });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(resume).toBeEnabled();
    fireEvent.click(resume);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04J persisted executing + local request in flight: action disabled, Updating…', () => {
    const { onApprove } = renderCard({
      view: view(READY.progress, { cutover: cutover({ status: 'executing' }) }),
      canApprove: true,
      submitting: true,
    });
    expect(screen.queryByRole('button', { name: /resume/i })).not.toBeInTheDocument();
    const action = screen.getByRole('button', { name: /updating shopify/i });
    expect(action).toBeDisabled();
    fireEvent.click(action);
    expect(onApprove).not.toHaveBeenCalled();
  });

  test('GRILL-04K persisted approval keeps the frozen operation but resume requires an explicit action', () => {
    const { onApprove } = renderCard({
      view: view(REVIEW_REQUIRED.progress, {
        cutover: cutover({ status: 'executing', physical_truth_accepted: true }),
      }),
      canApprove: true,
    });
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    const resume = screen.getByRole('button', { name: /resume shopify sync/i });
    expect(resume).toBeEnabled();
    fireEvent.click(resume);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04K no persisted acceptance on resume: explicit checkbox still required before true is sent', () => {
    const { onApprove } = renderCard({
      view: view(REVIEW_REQUIRED.progress, {
        cutover: cutover({ status: 'executing', physical_truth_accepted: false }),
      }),
      canApprove: true,
    });
    const resume = screen.getByRole('button', { name: /resume shopify sync/i });
    expect(resume).toBeDisabled();
    fireEvent.click(resume);
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: ACCEPT_PHRASE }));
    fireEvent.click(resume);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04L persisted executing operator: status visible, no executable action', () => {
    const { onApprove } = renderCard({
      view: view(REVIEW_REQUIRED.progress, {
        cutover: cutover({ status: 'executing', physical_truth_accepted: true }),
      }),
      canApprove: false,
    });
    expect(screen.getByText(/started but has not finished/i)).toBeInTheDocument();
    expect(details().getByText(/owner or admin/i)).toBeInTheDocument();
    expectNoAction();
    expect(onApprove).not.toHaveBeenCalled();
  });

  test('GRILL-04G local in-flight submission disables duplicate action', () => {
    const { onApprove } = renderCard({ view: READY, canApprove: true, submitting: true });
    const action = screen.getByRole('button', { name: /updating shopify/i });
    expect(action).toBeDisabled();
    fireEvent.click(action);
    expect(onApprove).not.toHaveBeenCalled();
  });

  test('GRILL-04H failed + ready_for_cutover: shows public failure and retry sends explicit acceptance (same economic operation)', () => {
    const { onApprove } = renderCard({
      view: view(READY.progress, {
        cutover: cutover({
          status: 'failed',
          error_code: 'OPENING_CUTOVER_SHOPIFY',
          error_message: 'Shopify did not accept the opening inventory update.',
        }),
      }),
      canApprove: true,
    });
    expect(screen.getByText(/Shopify did not accept the opening inventory update/)).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: /retry/i });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(retry);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04H failed + review_required: retry keeps the acceptance rule and sends true', () => {
    const { onApprove } = renderCard({
      view: view(REVIEW_REQUIRED.progress, {
        cutover: cutover({ status: 'failed', error_code: 'OPENING_CUTOVER_INTERNAL', error_message: 'Failed unexpectedly.' }),
      }),
      canApprove: true,
    });
    const retry = screen.getByRole('button', { name: /retry/i });
    expect(retry).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: ACCEPT_PHRASE }));
    fireEvent.click(retry);
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('GRILL-04H failed with persisted acceptance: retry requires explicit consent and sends true', () => {
    const { onApprove } = renderCard({
      view: view(REVIEW_REQUIRED.progress, {
        cutover: cutover({ status: 'failed', physical_truth_accepted: true, error_code: 'OPENING_CUTOVER_INTERNAL', error_message: 'Failed unexpectedly.' }),
      }),
      canApprove: true,
    });
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onApprove).toHaveBeenCalledWith(true, 'reviewed');
  });

  test('request error from the page is surfaced', () => {
    renderCard({ view: READY, canApprove: true, error: 'Shopify location mapping missing' });
    expect(screen.getByText('Shopify location mapping missing')).toBeInTheDocument();
  });
});


describe('OC05 publication comparison and consent', () => {
  const comparison = {
    status: 'ready' as const, token: 'comparison-a', resume: false,
    location_id: 'gid://shopify/Location/1',
    lines: [{ lasyncro_variant_id: 'variant-a', current_shopify_quantity: 560, physical_quantity: 680, proposed_adjustment: 120 }],
  };
  it('requires explicit publication consent even when all quantities match', () => {
    renderCard({ view: { ...READY, comparison } as any });
    expect(screen.getByRole('button', { name: SYNC_LABEL })).toBeDisabled();
  });
  it('shows current Shopify, physical count and adjustment before approval', () => {
    renderCard({ view: { ...READY, comparison } as any });
    expect(screen.getByText('560')).toBeInTheDocument();
    expect(screen.getByText('680')).toBeInTheDocument();
    expect(screen.getByText('+120')).toBeInTheDocument();
  });
  it('blocks publication when Shopify comparison is unavailable', () => {
    renderCard({ view: { ...READY, comparison: { status: 'unavailable', lines: [], token: null, resume: false } } as any });
    expect(screen.getByRole('button', { name: SYNC_LABEL })).toBeDisabled();
  });
  it('#1341 states why the comparison is unavailable and what to do next', () => {
    renderCard({ view: { ...READY, comparison: { status: 'unavailable', reason: 'OPENING_CUTOVER_SHOPIFY', lines: [], token: null, resume: false } } as any });
    expect(screen.getByText(/couldn't reach Shopify.*Settings → Connections, then refresh/)).toBeInTheDocument();
    expect(screen.queryByText(/Refresh before approving publication/)).not.toBeInTheDocument();
  });
  it('L28-U1.3 inventory setup is not reported as connectivity and names each affected product', () => {
    renderCard({ view: { ...READY, comparison: { status: 'unavailable', reason: 'OPENING_CUTOVER_INVENTORY_SETUP', lines: [], token: null, resume: false,
      affected: [
        { lasyncro_variant_id: 'v1', issue: 'not_tracked', product_title: 'Ski Wax', variant_title: 'Blue', sku: null },
        { lasyncro_variant_id: 'v2', issue: 'not_stocked_at_location', product_title: 'Archived Board', variant_title: 'Default Title', sku: 'BRD' },
      ] } } as any });
    const dialog = within(screen.getByRole('dialog', { name: 'Update Shopify' }));
    expect(dialog.getByText('Inventory setup needs attention')).toBeInTheDocument();
    expect(screen.getByText('Some counted products are not configured for inventory tracking at this Shopify location. Review the affected products before syncing your stock.')).toBeInTheDocument();
    const affected = within(screen.getByRole('list', { name: 'Affected products' }));
    expect(affected.getByText(/Ski Wax · Blue — Inventory tracking is off in Shopify/)).toBeInTheDocument();
    expect(affected.getByText(/Archived Board · BRD — Not stocked at this Shopify location/)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't reach Shopify/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: SYNC_LABEL })).toBeDisabled();
  });
  it('#1341 falls back to a generic cause with a next step for unknown reasons', () => {
    renderCard({ view: { ...READY, comparison: { status: 'unavailable', lines: [], token: null, resume: false } } as any });
    expect(screen.getByText(/Refresh to try again.*Settings → Connections/)).toBeInTheDocument();
  });
});


it('OC05 clears checked consent when refreshed comparison changes', () => {
  const props = { canApprove: true, submitting: false, error: null, onApprove: jest.fn() };
  const first = { ...READY, comparison: { status: 'ready' as const, token: 'a', resume: false, lines: [] } };
  const { rerender } = render(<OpeningInventoryCutoverCard {...props} view={first} />);
  openReview();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByRole('button', { name: SYNC_LABEL })).toBeEnabled();
  rerender(<OpeningInventoryCutoverCard {...props} view={{ ...first, comparison: { ...first.comparison, token: 'b' } }} />);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByRole('button', { name: SYNC_LABEL })).toBeDisabled();
});

it('GH-1341 UX-17: the card stays compact; review opens a focused dialog and closing it publishes nothing', async () => {
  const onApprove = jest.fn();
  render(<OpeningInventoryCutoverCard canApprove submitting={false} error={null} onApprove={onApprove}
    view={{ ...READY, comparison: { status: 'ready' as const, token: 'a', resume: false, lines: [] } }} />);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review Shopify sync' }));
  const dialog = screen.getByRole('dialog', { name: 'Update Shopify' });
  fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(onApprove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Review Shopify sync' }));
  expect(within(screen.getByRole('dialog')).getByRole('checkbox')).not.toBeChecked();
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: SYNC_LABEL })).toBeDisabled();
});
