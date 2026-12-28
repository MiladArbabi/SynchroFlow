// SF-SCAN-ACT-01 RC04-A I4 — review entry inside the existing Reconcile
// Inventory experience, and Ops Console suspension of the count session.
//
// RC04-UI-M1: a count in manual_review is offered to owner/admin under
//   Reconcile Inventory and opens the review panel — no new tab or sidebar.
// RC04-UI-M2: operators, locked (Starter) shops and unwired hosts get no
//   review entry (fail closed).
// RC04-UI-M3: an open Ops Console suspends the counting session scanner.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const reviewTask = {
  recount_task_id: 'task-review', label: 'CNT-1-0007', status: 'manual_review', scope: 'location', blind: true,
  assigned_to: null, claimed_by: 9, created_at: '2026-11-28T00:00:00.000Z', claimed_at: '2026-11-28T00:00:00.000Z',
  claim_generation: 'g', line_count: 1, counted_count: 1,
};
const countingTask = { ...reviewTask, recount_task_id: 'task-count', label: 'CNT-1-0008', status: 'claimed', counted_count: 0 };

function props(overrides: Record<string, unknown> = {}) {
  return {
    data: { batches: [] }, isLoading: false, isError: false, currentUserId: 9,
    stowTasks: [], openReceiveJobs: [], recountTasks: [reviewTask], recountTasksSettled: true,
    readyToPackOrders: [], operationsShell: 'management', canManageRecount: true,
    recountLocked: false, onRefresh: jest.fn(), onSessionExit: jest.fn(),
    onClaimStowTask: jest.fn(), onConfirmStow: jest.fn(), onClaimBatch: jest.fn(),
    onFetchCountingPreview: jest.fn().mockResolvedValue([]), onFetchCountingAssignees: jest.fn().mockResolvedValue([]),
    onRecountUpgrade: jest.fn(),
    onFetchCountingLines: jest.fn().mockResolvedValue([]), onFetchCountingFindings: jest.fn().mockResolvedValue([]),
    onCreateCountingFinding: jest.fn(), onClaimCountingTask: jest.fn(), onResolveBarcode: jest.fn(),
    onRecordCountingLine: jest.fn(), onSkipCountingLine: jest.fn(), onCloseCountingTask: jest.fn(),
    onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn(),
    onFetchRecountReview: jest.fn().mockResolvedValue({ task: { recount_task_id: 'task-review', status: 'manual_review' }, lines: [] }),
    onReviewRecountLine: jest.fn(), onCommitRecount: jest.fn(),
    ...overrides,
  } as any;
}

// OPS-UX-01: a count waiting for review is already on the page, in Needs attention.
function needsAttention() { return screen.getByRole('region', { name: 'Needs attention' }); }

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

test('RC04-UI-M1 owner reviews a count from Needs attention', async () => {
  const p = props();
  render(<WmsModuleFT2 {...p} />);
  const entry = await within(needsAttention()).findByTestId('recount-review-entry-task-review');
  expect(within(entry).getByText('Count needs review')).toBeInTheDocument();
  fireEvent.click(within(entry).getByRole('button', { name: 'Review' }));
  expect(await screen.findByRole('dialog', { name: /Review count/i })).toBeInTheDocument();
  expect(p.onFetchRecountReview).toHaveBeenCalledWith('task-review');
  expect(p.onFetchCountingPreview).not.toHaveBeenCalled();
});

test.each([
  ['operator shell', { operationsShell: 'operator', canManageRecount: false }],
  ['locked shop', { recountLocked: true }],
  ['unwired host', { onFetchRecountReview: undefined }],
])('RC04-UI-M2 %s gets no review entry', (_name, overrides) => {
  const p = props(overrides);
  render(<WmsModuleFT2 {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Free Scan' }));
  const tile = within(screen.getByRole('dialog', { name: 'Free Scan' })).getByRole('button', { name: 'Reconcile Inventory' });
  if (!(tile as HTMLButtonElement).disabled) fireEvent.click(tile);
  expect(screen.queryByTestId('recount-review-entry-task-review')).not.toBeInTheDocument();
  expect(p.onFetchRecountReview ?? jest.fn()).not.toHaveBeenCalled();
});

test('RC04-UI-M3 Ops Console suspends the counting session scanner', async () => {
  const line = { recount_line_id: 'l1', lasyncro_variant_id: 'v1', location_code: 'A-1', counted_quantity: null, count_method: null,
    scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'S', image_url: null };
  const base = props({ recountTasks: [countingTask], pendingCountTaskId: 'task-count', onFetchCountingLines: jest.fn().mockResolvedValue([line]) });
  const { rerender } = render(<WmsModuleFT2 {...base} />);
  expect(await screen.findByPlaceholderText('Scan bin barcode')).toBeInTheDocument();
  rerender(<WmsModuleFT2 {...base} isOpsConsoleOpen />);
  expect(screen.queryByPlaceholderText('Scan bin barcode')).not.toBeInTheDocument();
  rerender(<WmsModuleFT2 {...base} isOpsConsoleOpen={false} />);
  expect(await screen.findByPlaceholderText('Scan bin barcode')).toBeInTheDocument();
});


test('RC04 recount replacement returns from review to the existing Continue counting journey', async () => {
  const old = { recount_line_id: 'old', counted_quantity: 29, variance: -1, expected_quantity: 30, expected_at_count: 30,
    requires_disposition: true, disposition: null, superseded: false, skip_reason: null, product_title: 'Product 14066', location_code: 'C-4', contested: false };
  const replacement = { ...old, recount_line_id: 'replacement', counted_quantity: null, variance: null,
    requires_disposition: false, recount_of_line_id: 'old', count_method: null, scan_count: null, counted_at: null,
    skipped_at: null, lasyncro_variant_id: 'variant', sku: 'TEC-14066-7218', variant_title: 'Variant 7218' };
  const p = props({
    onFetchRecountReview: jest.fn()
      .mockResolvedValueOnce({ task: { recount_task_id: 'task-review', status: 'manual_review' }, lines: [old] })
      .mockResolvedValue({ task: { recount_task_id: 'task-review', status: 'counting' }, lines: [{ ...old, superseded: true, disposition: 'recounted' }, replacement] }),
    onFetchCountingLines: jest.fn().mockResolvedValue([old, replacement]),
  });
  const { rerender } = render(<WmsModuleFT2 {...p} />);
  fireEvent.click(within(await within(needsAttention()).findByTestId('recount-review-entry-task-review')).getByRole('button', { name: 'Review' }));
  const modal = await screen.findByRole('dialog', { name: /Review count/i });
  fireEvent.click(await within(modal).findByRole('button', { name: 'Recount' }));
  expect(await within(modal).findByText('Count not yet recorded.')).toBeInTheDocument();
  rerender(<WmsModuleFT2 {...p} recountTasks={[{ ...reviewTask, status: 'counting', line_count: 2, counted_count: 1 }]} />);
  fireEvent.click(within(modal).getByRole('button', { name: 'Continue counting' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Resume count/ }));
  expect(await screen.findByPlaceholderText('Scan bin barcode')).toBeInTheDocument();
  expect(p.onFetchCountingLines).toHaveBeenCalledWith('task-review');
  expect(p.onClaimCountingTask).not.toHaveBeenCalled();
  expect(p.onRecordCountingLine).not.toHaveBeenCalled();
  expect(p.onCommitRecount).not.toHaveBeenCalled();
});


test('RC1330 preserves count draft during task-list failure', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
  let online = true;

  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => online
  });

  const line = {
    recount_line_id: 'l1', lasyncro_variant_id: 'v1',
    location_code: 'A-1', counted_quantity: null,
    count_method: null, scan_count: null, counted_at: null,
    skip_reason: null, skipped_at: null,
    product_title: 'Blue mug', variant_title: null,
    sku: 'S', image_url: null
  };

  const recovery = {
    scopeKey: '7:9:1',
    read: jest.fn().mockReturnValue(null),
    resolve: jest.fn(),
    submit: jest.fn(),
    refreshTask: jest.fn().mockResolvedValue(countingTask)
  };

  const base = props({
    recountTasks: [countingTask],
    pendingCountTaskId: 'task-count',
    recountRecovery: recovery,
    recountRecoveryReadable: true,
    onFetchCountingLines: jest.fn().mockResolvedValue([line])
  });

  const view = render(<WmsModuleFT2 {...base} />);

  try {
    fireEvent.change(await screen.findByPlaceholderText('Scan bin barcode'),
      { target: { value: 'A-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Enter quantity' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted' }),
      { target: { value: '7' } });

    online = false;
    fireEvent(window, new Event('offline'));

    view.rerender(<WmsModuleFT2 {...base}
      recountLocked={true} recountTasks={[]} />);

    await screen.findByText('Waiting for connection. Count preserved.');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Scan product barcode')).not.toBeInTheDocument();
    expect(recovery.submit).not.toHaveBeenCalled();

    view.rerender(<WmsModuleFT2 {...base} />);
    online = true;
    fireEvent(window, new Event('online'));

    expect(await screen.findByRole('textbox', {
      name: 'Quantity counted'
    })).toHaveValue('7');

    expect(recovery.refreshTask).toHaveBeenCalledTimes(1);
    expect(recovery.submit).not.toHaveBeenCalled();
    expect(base.onRecordCountingLine).not.toHaveBeenCalled();
  } finally {
    view.unmount();

    if (descriptor)
      Object.defineProperty(navigator, 'onLine', descriptor);
    else Reflect.deleteProperty(navigator, 'onLine');
  }
});

test('correction refresh resumes an unfinished selected bin after the URL task committed', async () => {
  const committed = { ...countingTask, recount_task_id: 'committed', status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' };
  const next = { ...countingTask, recount_task_id: 'next', status: 'dispatched', purpose: 'opening_inventory', scope_location_code: 'A-2', claimed_by: null, assigned_to: 9 };
  const p = props({ pendingCountTaskId: 'committed', recountTasks: [committed, next], correctionScopeLocations: ['A-1', 'A-2'],
    onCountSessionEnter: jest.fn(), onCountSessionFocusChange: jest.fn(),
    openingInventory: { progress: { bins: [
      { recount_task_id: 'committed', location_code: 'A-1', status: 'committed' },
      { recount_task_id: 'next', location_code: 'A-2', status: 'dispatched' },
    ] } },
  });
  render(<WmsModuleFT2 {...p} />);
  await waitFor(() => expect(p.onCountSessionEnter).toHaveBeenCalledWith('next'));
});

test('correction refresh exits when every selected bin is committed, ignoring unselected bins', async () => {
  const committed = { ...countingTask, recount_task_id: 'committed', status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' };
  const p = props({ pendingCountTaskId: 'committed', recountTasks: [committed], correctionScopeLocations: ['A-1'], onCountSessionEnter: jest.fn(),
    openingInventory: { progress: { bins: [{ recount_task_id: 'committed', location_code: 'A-1', status: 'committed' }, { recount_task_id: 'other', location_code: 'A-2', status: 'dispatched' }] } },
  });
  render(<WmsModuleFT2 {...p} />);
  await waitFor(() => expect(p.onSessionExit).toHaveBeenCalledTimes(1));
  expect(p.onCountSessionEnter).not.toHaveBeenCalled();
});

test('JC6: after the last bin of a batch, the window returns for the next bins once progress is refreshed', async () => {
  const committed = { ...countingTask, recount_task_id: 'committed', status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' };
  const progress = (state: string) => ({
    progress: { bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: '2026-12-26T08:00:00.000Z', state: 'counting',
      total_bins: 1, complete_bins: 1, in_progress_bins: 0, needs_review_bins: 0, not_started_bins: 0, remaining_bins: 0, progress_pct: 100, all_bins_settled: false,
      difference_count: 0, differences: [], uncounted_locations: ['B-1', 'B-2'],
      bins: [{ recount_task_id: 'committed', warehouse_id: 'w', location_code: 'A-1', status: 'committed', progress_state: state, assigned_to: 9, claimed_by: 9 }] },
    cutover: null, shopify_synced_at: null, comparison: { status: 'ready', token: 't', resume: false, lines: [] },
  });
  const p = props({ pendingCountTaskId: 'committed', recountTasks: [committed], correctionScopeLocations: ['A-1'], canApproveOpeningInventoryCutover: true,
    onApproveOpeningInventoryCutover: jest.fn(), onCorrectOpeningInventoryBin: jest.fn(), openingInventory: progress('in_progress') });
  const view = render(<WmsModuleFT2 {...p} />);
  await waitFor(() => expect(p.onSessionExit).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(<WmsModuleFT2 {...p} pendingCountTaskId={null} correctionScopeLocations={undefined} openingInventory={progress('complete')} />);
  expect(await screen.findByRole('dialog', { name: 'Choose bins to count' })).toHaveTextContent('1 bin counted. 2 left.');
  expect(p.onCorrectOpeningInventoryBin).not.toHaveBeenCalled();
});

test('JC5: the window and its refusal stay when the started bins move the card to another column', async () => {
  const bin = (code: string, x = {}) => ({ recount_task_id: `t-${code}`, warehouse_id: 'w', location_code: code, status: 'committed', progress_state: 'complete', assigned_to: 9, claimed_by: 9, ...x });
  const progress = (uncounted: string[], bins: unknown[], x = {}) => ({
    progress: { bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: '2026-12-26T08:00:00.000Z', state: 'counting',
      total_bins: bins.length, complete_bins: 1, in_progress_bins: 0, needs_review_bins: 0, not_started_bins: 0, remaining_bins: bins.length - 1, progress_pct: 50, all_bins_settled: false,
      difference_count: 0, differences: [], uncounted_locations: uncounted, bins, ...x },
    cutover: null, shopify_synced_at: null, comparison: null,
  });
  const start = jest.fn().mockResolvedValue({ entered: false, ready: 1, failures: [{ locationCode: 'B-2', kind: 'ownership', message: 'is being counted by someone else.' }] });
  const p = props({ recountTasks: [], canApproveOpeningInventoryCutover: true, onApproveOpeningInventoryCutover: jest.fn(), onCorrectOpeningInventoryBin: start,
    openingInventory: progress(['B-1', 'B-2'], [bin('A-1')]) });
  const view = render(<WmsModuleFT2 {...p} />);
  const column = (name: string) => screen.getByRole('region', { name, hidden: true });
  expect(within(column('Needs attention')).getByRole('article', { name: 'Opening count' })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Count missing bins' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Count 2 bins' }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  view.rerender(<WmsModuleFT2 {...p} openingInventory={progress([], [bin('A-1'), bin('B-1', { status: 'dispatched', progress_state: 'not_started', claimed_by: null }), bin('B-2', { status: 'claimed', progress_state: 'in_progress', assigned_to: 10, claimed_by: 10 })])} />);
  const open = await screen.findByRole('dialog', { name: 'Choose bins to count' });
  expect(open).toHaveTextContent('1 of 2 bins is ready. B-2 is being counted by someone else.');
  fireEvent.click(within(open).getByRole('button', { name: 'Leave out B-2' }));
  fireEvent.click(within(open).getByRole('button', { name: 'Count 1 bin' }));
  await waitFor(() => expect(start).toHaveBeenLastCalledWith('B-1'));
  fireEvent.click(within(open).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(within(column('In progress')).getByRole('article', { name: 'Opening count' })).toBeInTheDocument());
});

test('Bins still open names the bin, not the task number, and keeps the reassignment rule', async () => {
  const held = { ...countingTask, recount_task_id: 'held', label: 'CNT-1-0005', status: 'dispatched', purpose: 'opening_inventory', scope_location_code: 'PICK-01', claimed_by: null, assigned_to: 10 };
  const review = { ...held, recount_task_id: 'review', label: 'CNT-1-0006', status: 'manual_review', scope_location_code: 'PICK-02' };
  const legacy = { ...held, recount_task_id: 'legacy', label: 'CNT-1-0007', scope_location_code: null };
  const p = props({ recountTasks: [held, review, legacy], canApproveOpeningInventoryCutover: true, canReassignCount: true, onApproveOpeningInventoryCutover: jest.fn(), onCorrectOpeningInventoryBin: jest.fn(),
    openingInventory: { progress: { bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true, started_at: '2026-12-26T08:00:00.000Z', state: 'counting',
      total_bins: 3, complete_bins: 0, in_progress_bins: 0, needs_review_bins: 1, not_started_bins: 2, remaining_bins: 3, progress_pct: 0, all_bins_settled: false, difference_count: 0, differences: [], uncounted_locations: [], bins: [] },
      cutover: null, shopify_synced_at: null, comparison: null } });
  render(<WmsModuleFT2 {...p} />);
  fireEvent.click(await screen.findByRole('button', { name: 'View details' }));
  fireEvent.click(await screen.findByRole('button', { name: 'View bins' }));
  const open = await screen.findByRole('dialog', { name: 'Bins still open' });
  expect(within(open).getByRole('article', { name: 'Bin PICK-01' })).toHaveTextContent('Assigned to another operator');
  expect(within(open).getByRole('article', { name: 'Bin PICK-02' })).toHaveTextContent('Count needs review');
  expect(within(open).getByRole('article', { name: 'CNT-1-0007' })).toBeInTheDocument();
  expect(open).not.toHaveTextContent('CNT-1-0005');
  expect(within(open).queryByRole('button', { name: 'Reassign count' })).toBeNull();
});

test('correction refresh surfaces a selected bin owned by another operator', async () => {
  const committed = { ...countingTask, recount_task_id: 'committed', status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' };
  const other = { ...countingTask, recount_task_id: 'other', status: 'claimed', purpose: 'opening_inventory', scope_location_code: 'A-2', claimed_by: 10, assigned_to: 10 };
  const p = props({ pendingCountTaskId: 'committed', recountTasks: [committed, other], correctionScopeLocations: ['A-1', 'A-2'], onCountSessionEnter: jest.fn(),
    openingInventory: { progress: { bins: [{ recount_task_id: 'committed', location_code: 'A-1', status: 'committed' }, { recount_task_id: 'other', location_code: 'A-2', status: 'claimed' }] } },
  });
  render(<WmsModuleFT2 {...p} />);
  expect(await screen.findByText(/belongs to another operator/)).toBeInTheDocument();
  expect(p.onCountSessionEnter).not.toHaveBeenCalled();
  expect(p.onClaimCountingTask).not.toHaveBeenCalled();
});

test('CC-06 refresh recovers a selected bin when the URL names a superseded committed task', async () => {
  const tip = { ...countingTask, recount_task_id: 'tip', status: 'dispatched', purpose: 'opening_inventory', scope_location_code: 'A-1', claimed_by: null, assigned_to: 9 };
  const p = props({ pendingCountTaskId: 'old', recountTasks: [tip], correctionScopeLocations: ['A-1'],
    onCountSessionEnter: jest.fn(), onCountSessionFocusChange: jest.fn(),
    openingInventory: { progress: { bins: [{ recount_task_id: 'tip', location_code: 'A-1', status: 'dispatched' }] } },
  });
  render(<WmsModuleFT2 {...p} />);
  await waitFor(() => expect(p.onCountSessionEnter).toHaveBeenCalledWith('tip'));
  expect(p.onSessionExit).not.toHaveBeenCalled();
});

test('UX11 continuous entry survives URL resolution while the next bin loads', async () => {
  const first = { ...countingTask, recount_task_id: 'first', purpose: 'opening_inventory', scope_location_code: 'A-1', assigned_to: 9, claimed_by: 9 };
  const next = { ...countingTask, recount_task_id: 'next', purpose: 'opening_inventory', scope_location_code: 'A-2', status: 'dispatched', assigned_to: 9, claimed_by: null, claim_generation: null };
  let releaseNext!: (lines: never[]) => void;
  const nextLines = new Promise<never[]>((resolve) => { releaseNext = resolve; });
  const p = props({ recountTasks: [first, next], pendingCountTaskId: 'first', onCountSessionEnter: jest.fn(),
    onFetchCountingLines: jest.fn((id: string) => id === 'next' ? nextLines : Promise.resolve([])),
    onCompleteOpening: jest.fn().mockResolvedValue(undefined), onClaimCountingTask: jest.fn().mockResolvedValue(undefined),
    openingInventory: { progress: { bins: [
      { recount_task_id: 'first', location_code: 'A-1', status: 'claimed', assigned_to: 9, claimed_by: 9 },
      { recount_task_id: 'next', location_code: 'A-2', status: 'dispatched', assigned_to: 9, claimed_by: null },
    ] } },
  });
  const view = render(<WmsModuleFT2 {...p} />);
  const bin = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(bin, { target: { value: 'A-1' } }); fireEvent.keyDown(bin, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm bin is empty' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm empty bin' }));
  await waitFor(() => expect(p.onCountSessionEnter).toHaveBeenCalledWith('next'));
  view.rerender(<WmsModuleFT2 {...p} pendingCountTaskId="next" />);
  releaseNext([]);
  await waitFor(() => expect(p.onClaimCountingTask).toHaveBeenCalledWith('next'));
  expect(screen.queryByRole('button', { name: /Claim & Start Count/ })).not.toBeInTheDocument();
});
