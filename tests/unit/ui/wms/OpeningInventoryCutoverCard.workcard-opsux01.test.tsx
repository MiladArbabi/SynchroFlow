/** OPS-UX-01 final presentation: the opening count as one compact work card.
 * The card says what is happening and the next step; everything else is one
 * click away in "View details". Safety rules stay in the older card suites.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  OpeningInventoryCutoverCard, OPENING_INVENTORY_ACCEPT_PHRASE, type OpeningInventoryCutoverView,
} from '../../../../modules/wms/src/ui/components/OpeningInventoryCutoverCard';

const NEVER_COUNTED = Array.from({ length: 12 }, (_, i) => `PICK-${String(i + 5).padStart(2, '0')}`);
const bin = (code: string) => ({
  recount_task_id: `task-${code}`, warehouse_id: 'wh-1', location_code: code, status: 'committed',
  progress_state: 'complete' as const, assigned_to: 7, claimed_by: 7,
});
function view(
  progress: Partial<OpeningInventoryCutoverView['progress']> = {},
  extra: Partial<Omit<OpeningInventoryCutoverView, 'progress'>> = {},
): OpeningInventoryCutoverView {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: '2026-12-17T00:00:00.000Z',
      state: 'counting', total_bins: 4, complete_bins: 3, in_progress_bins: 1, needs_review_bins: 0, not_started_bins: 0,
      remaining_bins: 1, progress_pct: 75, all_bins_settled: false, difference_count: 0, differences: [],
      bins: [bin('PICK-01'), bin('PICK-02'), bin('PICK-03'), bin('PICK-04')], ...progress,
    },
    cutover: null, shopify_synced_at: null,
    comparison: { status: 'ready', token: 'reviewed', resume: false, lines: [] }, ...extra,
  };
}
const settled = { complete_bins: 4, in_progress_bins: 0, remaining_bins: 0, all_bins_settled: true, progress_pct: 100 };
const cutover = (status: 'failed' | 'executing') => ({
  status, physical_truth_accepted: true, error_code: null, error_message: status === 'failed' ? 'Shopify refused the update' : null, completed_at: null,
});
const OPEN_BINS = [{ key: 't', label: 'PICK-04', render: () => 'PICK-04' }];
type Props = Partial<Parameters<typeof OpeningInventoryCutoverCard>[0]>;
function renderCard(v: OpeningInventoryCutoverView, props: Props = {}) {
  const onApprove = jest.fn();
  const onCorrectBin = jest.fn();
  render(<OpeningInventoryCutoverCard view={v} canApprove submitting={false} error={null} openBins={OPEN_BINS}
    onApprove={onApprove} onCorrectBin={onCorrectBin} {...props} />);
  return { onApprove, onCorrectBin };
}
const card = () => screen.getByRole('article', { name: 'Opening count' });
const cardButtons = () => within(card()).getAllByRole('button').map((b) => b.textContent);
const openDetails = async () => {
  const trigger = within(card()).getByRole('button', { name: 'View details' });
  trigger.focus();
  fireEvent.click(trigger);
  return screen.findByRole('dialog', { name: 'Opening count' });
};

describe('C1 — compact card', () => {
  it('shows this count and the warehouse total separately, with no bin codes', () => {
    renderCard(view({ uncounted_locations: NEVER_COUNTED }));
    const bar = within(card()).getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '3');
    expect(bar).toHaveAttribute('aria-valuemax', '4');
    expect(card()).toHaveTextContent('3 of 4 bins counted');
    expect(card()).toHaveTextContent('12 warehouse bins never counted');
    expect(card()).not.toHaveTextContent(/PICK-/);
    expect(within(card()).queryAllByRole('alert')).toHaveLength(0);
    // Nothing opens by itself.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['bins to review', view({ state: 'needs_bin_review', needs_review_bins: 2 }), 'Review bins', '2 bins need review'],
    ['never-counted bins', view({ uncounted_locations: ['C-04'] }), 'Count missing bins', '1 warehouse bin never counted'],
    ['being counted', view(), 'Continue count', 'Count in progress'],
    ['differences', view({ ...settled, state: 'review_required', difference_count: 1 }), 'Review Shopify sync', 'Count differs from Shopify for 1 product'],
    ['ready', view({ ...settled, state: 'ready_for_cutover' }), 'Review Shopify sync', 'All bins counted'],
    ['failed', view({ ...settled, state: 'ready_for_cutover' }, { cutover: cutover('failed') }), 'Review Shopify sync', 'Shopify sync failed'],
    ['unfinished', view({ ...settled, state: 'ready_for_cutover' }, { cutover: cutover('executing') }), 'Review Shopify sync', 'Shopify sync not finished'],
    ['quantities unavailable', view({ ...settled, state: 'comparison_unavailable' }, { comparison: { status: 'unavailable', token: null, resume: false, lines: [] } }), 'Review Shopify sync', 'Shopify quantities unavailable'],
  ])('%s: one contextual action beside View details, same size', (_label, v, action, text) => {
    renderCard(v);
    expect(cardButtons()).toEqual([action, 'View details']);
    expect(card()).toHaveTextContent(text);
    const [a, b] = within(card()).getAllByRole('button').map((el) => getComputedStyle(el));
    expect(a.height).toBe('36px');
    expect(b.height).toBe(a.height);
    expect(b.fontSize).toBe(a.fontSize);
  });

  it('red is kept for a real failure; ordinary attention is amber', () => {
    const { unmount } = render(<OpeningInventoryCutoverCard view={view({ uncounted_locations: ['C-04'] })} canApprove submitting={false} error={null} onApprove={jest.fn()} />);
    expect(card().querySelector('[data-tone="critical"]')).toBeNull();
    expect(card().querySelector('[data-tone="warning"]')).toHaveTextContent('never counted');
    unmount();
    renderCard(view({ ...settled, state: 'ready_for_cutover' }, { cutover: cutover('failed') }));
    expect(card().querySelector('[data-tone="critical"]')).toHaveTextContent('Shopify sync failed');
  });

  it('not started says where to start and offers no false action; a viewer without approval gets details only', () => {
    const first = render(<OpeningInventoryCutoverCard view={view({ state: 'not_started', total_bins: 0, complete_bins: 0, bins: [] })} canApprove submitting={false} error={null} onApprove={jest.fn()} />);
    expect(card()).toHaveTextContent('Start it from Setup in Ops Console');
    expect(within(card()).queryByRole('progressbar')).toBeNull();
    expect(cardButtons()).toEqual(['View details']);
    first.unmount();
    renderCard(view({ ...settled, state: 'ready_for_cutover' }), { canApprove: false, openBins: [] });
    expect(cardButtons()).toEqual(['View details']);
    expect(card()).toHaveTextContent('An owner or admin must approve the Shopify sync.');
  });

  it('a failed action is announced on the card', () => {
    renderCard(view(), { error: 'The bins could not be opened.' });
    expect(within(card()).getByRole('alert')).toHaveTextContent('The bins could not be opened.');
  });
});

// Choosing bins, open bins, steps, focus and consent: OpeningCountJourney.opsux01.test.tsx.
describe('C2 — details', () => {
  it('keeps the full failure text and the setup product list', async () => {
    const affected = [{ lasyncro_variant_id: 'v1', issue: 'not_tracked' as const, product_title: 'Blue mug', variant_title: 'Default Title', sku: 'MUG' }];
    renderCard(view({ ...settled, state: 'comparison_unavailable' }, {
      cutover: cutover('failed'),
      comparison: { status: 'unavailable', token: null, resume: false, lines: [], reason: 'OPENING_CUTOVER_INVENTORY_SETUP', affected },
    }));
    expect(card()).toHaveTextContent('Shopify sync failed');
    expect(card()).toHaveTextContent('Inventory setup needs attention');
    expect(card()).not.toHaveTextContent('Blue mug');
    const dialog = await openDetails();
    expect(dialog).toHaveTextContent('Shopify sync failed: Shopify refused the update');
    expect(within(dialog).getByRole('list', { name: 'Affected products' })).toHaveTextContent('Blue mug · MUG — Inventory tracking is off in Shopify');
  });
});
