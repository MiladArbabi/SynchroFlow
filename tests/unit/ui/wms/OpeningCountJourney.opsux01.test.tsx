/** OPS-UX-01 count journey: one window for choosing bins, open bins, review and Shopify.
 * Contract: docs/playbooks/wms_webapp_workflow_playbook.md, "Count journey" (JC1-JC10).
 * JC3 page fit is a browser check; without layout a page falls back to 48 bins.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  OpeningInventoryCutoverCard, OPENING_INVENTORY_ACCEPT_PHRASE, type OpeningInventoryCutoverView,
} from '../../../../modules/wms/src/ui/components/OpeningInventoryCutoverCard';

type Props = Partial<Parameters<typeof OpeningInventoryCutoverCard>[0]>;
type Bin = OpeningInventoryCutoverView['progress']['bins'][number];
const ME = 7;
const codes = (n: number, prefix = 'PICK-') => Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1).padStart(3, '0')}`);
const bin = (code: string, extra: Partial<Bin> = {}): Bin => ({
  recount_task_id: `task-${code}`, warehouse_id: 'wh-1', location_code: code, status: 'committed',
  progress_state: 'complete', assigned_to: ME, claimed_by: ME, ...extra,
});
const COHORT = [
  bin('A-1'), bin('A-2'),
  bin('A-3', { status: 'dispatched', progress_state: 'not_started', claimed_by: null }),
  bin('A-4', { status: 'counting', progress_state: 'in_progress', assigned_to: 9, claimed_by: 9 }),
  bin('A-5', { status: 'manual_review', progress_state: 'needs_review' }),
];
function view(progress: Partial<OpeningInventoryCutoverView['progress']> = {}, extra: Partial<Omit<OpeningInventoryCutoverView, 'progress'>> = {}): OpeningInventoryCutoverView {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: '2026-12-17T00:00:00.000Z',
      state: 'counting', total_bins: 5, complete_bins: 2, in_progress_bins: 1, needs_review_bins: 0, not_started_bins: 1,
      remaining_bins: 3, progress_pct: 40, all_bins_settled: false, difference_count: 0, differences: [],
      bins: COHORT, uncounted_locations: codes(12), ...progress,
    },
    cutover: null, shopify_synced_at: null,
    comparison: { status: 'ready', token: 'reviewed', resume: false, lines: [] }, ...extra,
  };
}
const line = (id: string, now: number, counted: number) => ({
  lasyncro_variant_id: id, display_name: id, current_shopify_quantity: now, physical_quantity: counted, proposed_adjustment: counted - now,
});
const settled = (extra: Partial<Omit<OpeningInventoryCutoverView, 'progress'>> = {}) => view({
  state: 'review_required', bins: [bin('A-1')], uncounted_locations: [], total_bins: 1, complete_bins: 1, difference_count: 1,
}, { comparison: { status: 'ready', token: 'tok-1', resume: false, lines: [line('Mug', 5, 7), line('Bowl', 3, 3)] }, ...extra });

function setup(v = view(), props: Props = {}) {
  const spies = { onApprove: jest.fn(), onCorrectBin: jest.fn().mockResolvedValue({ entered: true, ready: 1, failures: [] }), onRefresh: jest.fn(), onOpenChange: jest.fn() };
  const tree = (nextView: OpeningInventoryCutoverView, next: Props = {}) => (
    <OpeningInventoryCutoverCard view={nextView} canApprove submitting={false} error={null} currentUserId={ME} {...spies} {...props} {...next} />
  );
  const utils = render(tree(v));
  return { ...spies, update: (nextView: OpeningInventoryCutoverView, next?: Props) => utils.rerender(tree(nextView, next)) };
}
const card = () => screen.getByRole('article', { name: 'Opening count', hidden: true });
const press = (name: string | RegExp) => { const b = within(card()).getByRole('button', { name, hidden: true }); b.focus(); fireEvent.click(b); };
const dialog = (name: string | RegExp) => screen.getByRole('dialog', { name });
const tile = (code: string) => within(screen.getByRole('group', { name: 'Bins' })).getByRole('button', { name: code });
const show = (name: RegExp) => fireEvent.click(within(screen.getByRole('group', { name: 'Show bins' })).getByRole('button', { name }));
const start = () => screen.getByRole('button', { name: /^Count (\d+ )?bins?$/ });
const back = (to: string) => fireEvent.click(screen.getByRole('button', { name: to }));

describe('JC1, JC2 — shortest path', () => {
  it('two presses start every never-counted bin, and nothing starts before the second', () => {
    const { onCorrectBin } = setup();
    press('Count missing bins');
    dialog('Choose bins to count');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Opening count' })).toBeNull();
    expect(onCorrectBin).not.toHaveBeenCalled();
    expect(start()).toHaveTextContent('Count 12 bins');
    fireEvent.click(start());
    expect(onCorrectBin).toHaveBeenCalledTimes(1);
    expect(onCorrectBin).toHaveBeenCalledWith(codes(12));
  });

  it('selects the first 50 of many; the merchant may still choose all', () => {
    const { onCorrectBin } = setup(view({ uncounted_locations: codes(120) }));
    press('Count missing bins');
    expect(start()).toHaveTextContent('Count 50 bins');
    fireEvent.click(screen.getByRole('button', { name: 'Select all 120' }));
    fireEvent.click(start());
    expect(onCorrectBin).toHaveBeenCalledWith(codes(120));
  });

  it('counting again never selects anything by itself', () => {
    const { onCorrectBin } = setup();
    press('View details');
    fireEvent.click(within(dialog('Opening count')).getByRole('button', { name: 'Count again' }));
    dialog('Choose bins to count');
    expect(start()).toBeDisabled();
    fireEvent.click(tile('A-2'));
    expect(screen.getByText(/1 counted bin will be counted again/)).toBeInTheDocument();
    fireEvent.click(start());
    expect(onCorrectBin).toHaveBeenCalledWith('A-2');
  });
});

describe('JC3, JC4 — choosing', () => {
  it('keeps the selection across pages, groups, search and Back', () => {
    setup(view({ uncounted_locations: codes(120) }));
    press('View details');
    fireEvent.click(screen.getByRole('button', { name: 'Count missing bins' }));
    fireEvent.click(tile('PICK-002'));
    fireEvent.click(screen.getByRole('button', { name: 'Next bins' }));
    fireEvent.click(tile('PICK-060'));
    expect(start()).toHaveTextContent('Count 50 bins');
    show(/^Counted/);
    fireEvent.click(tile('A-1'));
    show(/^Never counted/);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a bin' }), { target: { value: '119' } });
    fireEvent.click(tile('PICK-119'));
    expect(start()).toHaveTextContent('Count 52 bins');
    back('Opening count');
    dialog('Opening count');
    fireEvent.click(screen.getByRole('button', { name: 'Count missing bins' }));
    expect(start()).toHaveTextContent('Count 52 bins');
    expect(tile('PICK-002')).toHaveAttribute('aria-pressed', 'false');
  });

  it('says why a bin is not available and never offers it', () => {
    setup();
    press('Count missing bins');
    show(/^Not available/);
    const list = screen.getByRole('list', { name: 'Bins not available' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['A-4With someone else', 'A-5Needs review']);
    expect(within(list).queryByRole('button')).toBeNull();
    show(/^To finish/);
    expect(tile('A-3')).toHaveAttribute('aria-pressed', 'false');
  });

  it('is one tab stop; arrow keys move between bins', () => {
    setup();
    press('Count missing bins');
    const all = within(screen.getByRole('group', { name: 'Bins' })).getAllByRole('button');
    expect(all.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    all[0].focus();
    fireEvent.keyDown(all[0], { key: 'ArrowRight' });
    expect(all[1]).toHaveFocus();
    fireEvent.keyDown(all[1], { key: 'End' });
    expect(all[11]).toHaveFocus();
  });
});

describe('JC5, JC8 — starting', () => {
  const partial = { entered: false, ready: 11, failures: [{ locationCode: 'PICK-003', message: 'is being counted by someone else.' }] };

  it('a refused bin keeps the window, the selection and the ready counts; leaving it out starts the rest', async () => {
    const { onCorrectBin, update } = setup();
    onCorrectBin.mockResolvedValueOnce(partial);
    press('Count missing bins');
    await act(async () => { fireEvent.click(start()); });
    const alert = within(dialog('Choose bins to count')).getByRole('alert');
    expect(alert).toHaveTextContent('11 of 12 bins are ready');
    expect(alert).toHaveTextContent('PICK-003 is being counted by someone else.');
    // The refreshed progress moves the ready bins to "To finish"; they stay selected.
    const ready = codes(12).filter((c) => c !== 'PICK-003');
    update(view({
      uncounted_locations: [],
      bins: [...COHORT, ...ready.map((c) => bin(c, { status: 'dispatched', progress_state: 'not_started', claimed_by: null })),
        bin('PICK-003', { status: 'counting', progress_state: 'in_progress', assigned_to: 9, claimed_by: 9 })],
    }));
    expect(start()).toHaveTextContent('Count 12 bins');
    fireEvent.click(screen.getByRole('button', { name: 'Leave out PICK-003' }));
    expect(within(dialog('Choose bins to count')).queryByRole('alert')).toBeNull();
    await act(async () => { fireEvent.click(start()); });
    expect(onCorrectBin).toHaveBeenLastCalledWith(ready);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose bins to count' })).toBeNull());
  });

  it('an unconfirmed start says so and can be retried with the same bins', async () => {
    const { onCorrectBin } = setup();
    onCorrectBin.mockRejectedValueOnce(new Error('network'));
    press('Count missing bins');
    await act(async () => { fireEvent.click(start()); });
    expect(within(dialog('Choose bins to count')).getByRole('alert')).toHaveTextContent(/couldn’t confirm the start.*Try again/);
    await act(async () => { fireEvent.click(start()); });
    expect(onCorrectBin.mock.calls[1]).toEqual(onCorrectBin.mock.calls[0]);
  });

  it('cannot be closed, left or pressed twice while pending, and shows real progress', async () => {
    let finish: (v: unknown) => void = () => {};
    const { onCorrectBin, update } = setup();
    onCorrectBin.mockReturnValue(new Promise((r) => { finish = r; }));
    press('View details');
    fireEvent.click(screen.getByRole('button', { name: 'Count missing bins' }));
    fireEvent.click(start());
    update(view(), { submitting: true, startProgress: { done: 4, total: 12 } });
    expect(screen.getByRole('status')).toHaveTextContent('Preparing 4 of 12 bins');
    fireEvent.click(screen.getByRole('button', { name: /^Preparing/ }));
    expect(onCorrectBin).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Opening count' })).toBeDisabled();
    fireEvent.keyDown(dialog('Choose bins to count'), { key: 'Escape' });
    dialog('Choose bins to count');
    await act(async () => { finish({ entered: false, ready: 0, failures: [] }); });
  });
});

describe('JC6 — the next batch', () => {
  const finished = view({ bins: [bin('B-1'), bin('B-2')], uncounted_locations: codes(60) });
  it('returns with the next bins selected, starts nothing, and closing goes to the card', async () => {
    const onFinishedBatchHandled = jest.fn();
    const { onCorrectBin } = setup(finished, { finishedBatch: ['B-1', 'B-2'], onFinishedBatchHandled });
    expect(dialog('Choose bins to count')).toHaveTextContent('2 bins counted. 60 left.');
    expect(start()).toHaveTextContent('Count 50 bins');
    expect(onCorrectBin).not.toHaveBeenCalled();
    expect(onFinishedBatchHandled).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(card()).getByRole('button', { name: 'View details' })).toHaveFocus();
  });
  it.each([
    ['the batch was left early', view({ bins: [bin('B-1'), bin('B-2', { status: 'counting', progress_state: 'in_progress' })] }), {}],
    ['no bin is left', view({ bins: [bin('B-1'), bin('B-2')], uncounted_locations: [] }), {}],
    ['the viewer cannot start counts', finished, { canApprove: false }],
  ])('stays closed when %s', (_label, v, props) => {
    const onFinishedBatchHandled = jest.fn();
    const batch = { finishedBatch: ['B-1', 'B-2'], onFinishedBatchHandled };
    const { update } = setup(v, { ...batch, ...props });
    update({ ...v });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onFinishedBatchHandled).toHaveBeenCalled();
  });
  it('waits for the refreshed progress instead of judging the old one', () => {
    const onFinishedBatchHandled = jest.fn();
    const stale = view({ bins: [bin('B-1'), bin('B-2', { status: 'counting', progress_state: 'in_progress' })], uncounted_locations: codes(60) });
    const { update } = setup(stale, { finishedBatch: ['B-1', 'B-2'], onFinishedBatchHandled });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onFinishedBatchHandled).not.toHaveBeenCalled();
    update(finished);
    dialog('Choose bins to count');
    expect(onFinishedBatchHandled).toHaveBeenCalledTimes(1);
  });
});

describe('JC1, JC9 — steps, Back and focus', () => {
  const openBins = [
    { key: 'r', label: 'RC-5', render: (review: () => void) => <button type="button" onClick={review}>Review RC-5</button> },
    { key: 'c', label: 'RC-3', render: () => <button type="button">Start RC-3</button> },
  ];
  it('review opens in the same window; Back returns step by step to the control that opened it', async () => {
    setup(view({ needs_review_bins: 1, state: 'needs_bin_review' }), {
      openBins, renderReview: (key: string, done: () => void) => <button type="button" onClick={done}>Done {key}</button>,
    });
    press('View details');
    expect(dialog('Opening count')).toHaveTextContent('2 of 5 bins counted');
    fireEvent.click(screen.getByRole('button', { name: 'View bins' }));
    dialog('Bins still open');
    fireEvent.click(screen.getByRole('button', { name: 'Review RC-5' }));
    expect(dialog('Review count')).toHaveTextContent('RC-5');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done r' }));
    dialog('Bins still open');
    back('Opening count');
    expect(screen.getByRole('button', { name: 'View bins' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(card()).getByRole('button', { name: 'View details' })).toHaveFocus();
  });
  it('tells the page while the window is open, so the scanner does not take focus', () => {
    const { onOpenChange } = setup();
    press('View details');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe('JC7 — Shopify', () => {
  const tick = () => screen.getByRole('checkbox', { name: OPENING_INVENTORY_ACCEPT_PHRASE });
  const update = () => screen.getByRole('button', { name: 'Update Shopify' });
  it('shows what changes first and every product on request; consent sends the reviewed token', () => {
    const { onApprove } = setup(settled());
    press('Review Shopify sync');
    dialog('Update Shopify');
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Mug57+2');
    expect(table).not.toHaveTextContent('Bowl');
    fireEvent.click(screen.getByRole('button', { name: 'All products 2' }));
    expect(screen.getByRole('table')).toHaveTextContent('Bowl');
    expect(tick()).not.toBeChecked();
    expect(update()).toBeDisabled();
    fireEvent.click(tick());
    fireEvent.click(update());
    expect(onApprove).toHaveBeenCalledWith(true, 'tok-1');
  });
  it('consent clears on refresh, on Back and on close', async () => {
    const { onRefresh, onApprove } = setup(settled());
    press('View details');
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Review Shopify sync' }));
    open();
    fireEvent.click(tick());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(tick()).not.toBeChecked();
    fireEvent.click(tick());
    back('Opening count');
    open();
    expect(tick()).not.toBeChecked();
    fireEvent.click(tick());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('Review Shopify sync');
    expect(tick()).not.toBeChecked();
    expect(onApprove).not.toHaveBeenCalled();
  });
});

it('JC10 — the count surfaces use no direct MUI dialog, button, alert or checkbox', () => {
  for (const file of ['OpeningInventoryCutoverCard', 'OpeningCountJourney', 'CountSetupDialog', 'RecountReviewPanel']) {
    const source = readFileSync(join(__dirname, `../../../../modules/wms/src/ui/components/${file}.tsx`), 'utf8');
    expect(source.match(/<(Dialog|Button|Alert|Checkbox|FormControlLabel|IconButton)\b/g)).toBeNull();
  }
});
