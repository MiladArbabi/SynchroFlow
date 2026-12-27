// GH-1372 — merchant "Correct opening count" entry on the opening inventory card.
//
// Renders the card directly (same precedent as OpeningInventoryCutoverCard.test).
// The card is presentational: it names a bin and calls back. Authorization, the
// pre-sync boundary, in-flight refusals, tenancy and replay all belong to the
// backend, so the only contract proven here is WHEN the entry is offered, WHICH
// bins it lists, and WHAT it reports for a bin that was never counted.
import { fireEvent, render, screen } from '@testing-library/react';
import {
  OpeningInventoryCutoverCard,
  type OpeningInventoryCutoverView,
} from '../../../../modules/wms/src/ui/components/OpeningInventoryCutoverCard';

// OPS-UX-01: the same entry and limits, now a step of the opening count window.
const CORRECT_LABEL = 'Count again';
const openDetails = () => fireEvent.click(screen.getByRole('button', { name: 'View details' }));
const openChoice = () => { openDetails(); fireEvent.click(screen.getByRole('button', { name: CORRECT_LABEL })); };

function bin(
  locationCode: string,
  overrides: Partial<OpeningInventoryCutoverView['progress']['bins'][number]> = {}
) {
  return {
    recount_task_id: `task-${locationCode}`,
    warehouse_id: 'wh-1',
    location_code: locationCode,
    status: 'committed',
    progress_state: 'complete' as const,
    assigned_to: 7,
    claimed_by: 7,
    ...overrides,
  };
}

function view(
  progress: Partial<OpeningInventoryCutoverView['progress']> = {},
  extra: Partial<Omit<OpeningInventoryCutoverView, 'progress'>> = {}
): OpeningInventoryCutoverView {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2',
      reconciliation_required: true,
      started_at: '2026-12-17T00:00:00.000Z',
      state: 'counting',
      total_bins: 1,
      complete_bins: 1,
      in_progress_bins: 0,
      needs_review_bins: 0,
      not_started_bins: 0,
      remaining_bins: 0,
      progress_pct: 100,
      all_bins_settled: true,
      difference_count: 0,
      differences: [],
      bins: [bin('A-1')],
      ...progress,
    },
    cutover: null,
    shopify_synced_at: null,
    comparison: { status: 'ready', token: 'reviewed', resume: false, lines: [] },
    ...extra,
  };
}

function renderCard(props: {
  view: OpeningInventoryCutoverView;
  canApprove?: boolean;
  onCorrectBin?: (locationCode: string) => void;
}) {
  return render(
    <OpeningInventoryCutoverCard
      view={props.view}
      canApprove={props.canApprove ?? true}
      submitting={false}
      error={null}
      onApprove={jest.fn()}
      onCorrectBin={props.onCorrectBin}
    />
  );
}

describe('GH-1372 correct opening count entry', () => {
  it('offers the entry to an owner or admin before the Shopify sync', () => {
    renderCard({ view: view(), onCorrectBin: jest.fn() });
    openDetails();
    expect(screen.getByRole('button', { name: CORRECT_LABEL })).toBeInTheDocument();
  });

  it('is not offered without the callback, or to a non-approver', () => {
    const { unmount } = renderCard({ view: view() });
    openDetails();
    expect(screen.queryByRole('button', { name: CORRECT_LABEL })).not.toBeInTheDocument();
    unmount();
    renderCard({ view: view(), canApprove: false, onCorrectBin: jest.fn() });
    openDetails();
    expect(screen.queryByRole('button', { name: CORRECT_LABEL })).not.toBeInTheDocument();
  });

  it.each([
    ['already synced', view({}, { shopify_synced_at: '2026-12-17T10:00:00.000Z' })],
    ['sync complete', view({}, {
      cutover: { status: 'complete', physical_truth_accepted: true,
        error_code: null, error_message: null, completed_at: '2026-12-17T10:00:00.000Z' },
    })],
    ['sync executing', view({}, {
      cutover: { status: 'executing', physical_truth_accepted: true,
        error_code: null, error_message: null, completed_at: null },
    })],
  ])('is withdrawn once the sync is %s', (_label, synced) => {
    renderCard({ view: synced, onCorrectBin: jest.fn() });
    // A finished sync shows no card at all, so there may be no details to open.
    if (screen.queryByRole('button', { name: 'View details' })) openDetails();
    expect(screen.queryByRole('button', { name: CORRECT_LABEL })).not.toBeInTheDocument();
  });

  it('names the chosen bin back to the page, and nothing before the choice', () => {
    const onCorrectBin = jest.fn();
    renderCard({ view: view({ bins: [bin('A-1'), bin('A-2')] }), onCorrectBin });

    openChoice();
    expect(onCorrectBin).not.toHaveBeenCalled();
    // Opening the dialog is not a correction; the action stays disabled until a
    // bin is picked, so a stray confirm can never correct an unnamed bin.
    expect(screen.getByRole('button', { name: 'Count bins' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'A-2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Count 1 bin' }));
    expect(onCorrectBin).toHaveBeenCalledTimes(1);
    expect(onCorrectBin).toHaveBeenCalledWith('A-2');
  });

  it('requires multi-bin selection and a single consolidated start action', () => {
    const onCorrectBin = jest.fn();
    renderCard({ view: view({ bins: [bin('A-1'), bin('A-2'), bin('A-3')] }), onCorrectBin });

    openChoice();
    fireEvent.click(screen.getByRole('button', { name: 'A-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'A-2' }));

    expect(screen.getByRole('button', { name: 'Count 2 bins' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Count 2 bins' }));
    expect(onCorrectBin).toHaveBeenCalledWith(['A-1', 'A-2']);
  });

  it('allows a wrong bin choice to be removed before starting', () => {
    const onCorrectBin = jest.fn();
    renderCard({ view: view({ bins: [bin('A-1'), bin('A-2')] }), onCorrectBin });

    openChoice();
    fireEvent.click(screen.getByRole('button', { name: 'A-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'A-1' }));

    expect(screen.getByRole('button', { name: 'Count bins' })).toBeDisabled();
    expect(onCorrectBin).not.toHaveBeenCalled();
  });

  it('cancelling corrects nothing', () => {
    const onCorrectBin = jest.fn();
    renderCard({ view: view(), onCorrectBin });
    openChoice();
    fireEvent.click(screen.getByRole('button', { name: 'A-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onCorrectBin).not.toHaveBeenCalled();
  });

  it('warns about an uncounted bin and offers it for counting (C3: no implicit zero)', () => {
    const onCorrectBin = jest.fn();
    renderCard({
      view: view({ bins: [bin('A-1')], uncounted_locations: ['B-NEW'], all_bins_settled: false }),
      onCorrectBin,
    });

    openDetails();
    const dialog = screen.getByRole('dialog', { name: 'Opening count' });
    expect(dialog).toHaveTextContent('1 bin never counted');
    expect(dialog).toHaveTextContent('so their stock never shows as empty');

    fireEvent.click(screen.getByRole('button', { name: 'Count missing bins' }));
    expect(screen.getByRole('button', { name: 'B-NEW' })).toHaveAttribute('aria-pressed', 'true');
    expect(onCorrectBin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Count 1 bin' }));
    expect(onCorrectBin).toHaveBeenCalledWith('B-NEW');
  });

  it('counts several uncounted bins in one message', () => {
    renderCard({
      view: view({ uncounted_locations: ['B-NEW', 'C-NEW'], all_bins_settled: false }),
      onCorrectBin: jest.fn(),
    });
    openDetails();
    expect(screen.getByRole('dialog', { name: 'Opening count' })).toHaveTextContent('2 bins never counted');
  });
});

describe('GH1372-CONSOLIDATION selection scope', () => {
  it('Select all starts one consolidated correction for every eligible bin, and clears again', () => {
    const onCorrectBin = jest.fn();
    renderCard({ view: view({ bins: [bin('A-1'), bin('A-2'), bin('A-3')] }), onCorrectBin });

    openChoice();
    fireEvent.click(screen.getByRole('button', { name: 'Select all 3' }));
    expect(screen.getByRole('button', { name: 'Count 3 bins' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear 3' }));
    expect(screen.getByRole('button', { name: 'Count bins' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Select all 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Count 3 bins' }));
    expect(onCorrectBin).toHaveBeenCalledTimes(1);
    expect(onCorrectBin).toHaveBeenCalledWith(['A-1', 'A-2', 'A-3']);
  });
});
