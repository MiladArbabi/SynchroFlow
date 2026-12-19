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

function openReconcile() {
  fireEvent.click(screen.getByRole('button', { name: /^Count tasks \(1\)$/i }));
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

test('RC04-UI-M1 owner reviews a count from Reconcile Inventory', async () => {
  const p = props();
  render(<WmsModuleFT2 {...p} />);
  openReconcile();
  const entry = await screen.findByTestId('recount-review-entry-task-review');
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
  openReconcile();
  fireEvent.click(within(await screen.findByTestId('recount-review-entry-task-review')).getByRole('button', { name: 'Review' }));
  const modal = await screen.findByRole('dialog', { name: /Review count/i });
  fireEvent.click(await within(modal).findByRole('button', { name: 'Recount' }));
  expect(await within(modal).findByText('Count not yet recorded.')).toBeInTheDocument();
  rerender(<WmsModuleFT2 {...p} recountTasks={[{ ...reviewTask, status: 'counting', line_count: 2, counted_count: 1 }]} />);
  fireEvent.click(within(modal).getByRole('button', { name: 'Continue counting' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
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
