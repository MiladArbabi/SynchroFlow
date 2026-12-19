// SF-L2.8 UX-11 — opening bin transition in two clicks (owner-ratified).
//
// UX11-01 Review & Complete Bin validates quantities and opens the
//         confirmation, which lists what will be recorded. Nothing is saved yet.
// UX11-02 Confirm & Continue saves outstanding quantities, then completes the
//         bin, then hands the next eligible location to the orchestration.
// UX11-03 A failed save never completes; a failed completion never advances.
// UX11-04 The final bin exits normally (no Shopify approval from here).
// UX11-05 Continuous counting claims the next location without a Brief click,
//         through the existing claim + ownership verification; a failed claim
//         falls back to the Brief with an error and Claim & Start Count.
// UX11-06 A location entered normally (not via continuation) still shows its Brief.
// Explicit empty-bin confirmation (UX11-07) keeps its own wording and continues.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import { createRecountRecovery } from '../../../../apps/frontend/src/pages/wms/recountRecoveryApi';
import { readPendingRecount } from '../../../../modules/wms/src/ui/recountPendingRecovery';
import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';

jest.mock('../../../../apps/frontend/src/utils/authStore', () => ({ getSessionGeneration: () => 11 }));
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));

const scope = { shopId: 7, userId: 9 };
const taskId = '12345678-1234-4234-8234-123456789abc';
const nextTaskId = 'a2345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';
const generation = '32345678-1234-4234-8234-123456789abc';
const nextGeneration = 'b2345678-1234-4234-8234-123456789abc';
const variantId = '42345678-1234-4234-8234-123456789abc';
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-UX11', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-16T00:00:00Z', claimed_at: '2026-12-16T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const mug: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: null, count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };

const bin = (id: string, code: string, status: string, claimedBy: number | null) => ({ recount_task_id: id, warehouse_id: 'wh', location_code: code, status, progress_state: 'not_started', assigned_to: null, claimed_by: claimedBy });
const withNext = { state: 'counting', total_bins: 2, complete_bins: 0, remaining_bins: 2, all_bins_settled: false, bins: [bin(taskId, 'PICK-01', 'claimed', 9), bin(nextTaskId, 'PICK-02', 'dispatched', null)] };
const lastBin = { ...withNext, total_bins: 1, remaining_bins: 1, bins: [bin(taskId, 'PICK-01', 'claimed', 9)] };

const get = axiosInstance.get as jest.Mock, post = axiosInstance.post as jest.Mock;
function receipt() {
  const p = readPendingRecount(scope)!;
  return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: lineId, recorded: true } };
}
function setup(extra: Record<string, unknown> = {}, lines: CountingLine[] = [mug]) {
  const order: string[] = [];
  const adapter = createRecountRecovery(scope, 11, () => true, () => true);
  const props = {
    task, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue(task) }, onComplete: jest.fn(),
    onFetchLines: jest.fn(async () => lines), onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(),
    onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }),
    onRecordCount: jest.fn(), onSkipLine: jest.fn(), onCloseTask: jest.fn(),
    onSearchProducts: jest.fn().mockResolvedValue([]), onCreateOpeningLine: jest.fn(), onRemoveOpeningLine: jest.fn(),
    onCompleteOpening: jest.fn(async () => { order.push('complete'); }),
    openingInventoryProgress: withNext,
    onContinueOpeningLocation: jest.fn(() => { order.push('continue'); }),
    ...extra,
  };
  post.mockImplementation(async (url: string) => { order.push(String(url).endsWith('/resolve') ? 'resolve' : 'save'); return { data: {} }; });
  render(<CountingSessionPage {...(props as any)} />);
  return { props, order };
}
async function confirmBin() {
  const field = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
  await screen.findByPlaceholderText('Scan barcode or search products');
}
const qty = () => screen.getByRole('textbox', { name: 'Quantity counted for Blue mug' });
const review = () => fireEvent.click(screen.getByRole('button', { name: 'Review & Complete Bin' }));

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: unknown, _o: unknown, run: (held: object) => unknown) => run({}) } });
  get.mockImplementation(async () => ({ data: receipt() }));
});

describe('UX11-01 — review before completing', () => {
  it('opens the confirmation listing the quantities, without saving', async () => {
    setup(); await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    expect(screen.queryByRole('button', { name: 'Save Bin Count' })).not.toBeInTheDocument();
    review();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Blue mug')).toBeInTheDocument();
    expect(within(dialog).getByText('4')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Confirm & Continue' })).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to open while a quantity is missing', async () => {
    setup(); await confirmBin();
    review();
    expect(await screen.findByText('Enter a quantity for each product, or remove it.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Go back keeps quantities editable and saves nothing', async () => {
    setup(); await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(qty()).toHaveValue('4');
    expect(post).not.toHaveBeenCalled();
  });
});

describe('UX11-02 — Confirm & Continue', () => {
  it('saves, then completes, then continues to the next location', async () => {
    const { props, order } = setup(); await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm & Continue' }));
    await waitFor(() => expect(props.onContinueOpeningLocation).toHaveBeenCalledWith(nextTaskId));
    expect(order.filter((step) => step !== 'resolve')).toEqual(['save', 'complete', 'continue']);
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 4, count_method: 'bin_quantity' });
    expect(props.onComplete).not.toHaveBeenCalled();
  });
});

describe('UX11-03 — failure boundaries', () => {
  it('a failed save never completes or advances', async () => {
    const { props } = setup(); await confirmBin();
    post.mockRejectedValue(new Error('Refused')); get.mockRejectedValue(new Error('Unavailable'));
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm & Continue' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(props.onCompleteOpening).not.toHaveBeenCalled();
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();
  });

  it('a failed completion never advances and keeps the session', async () => {
    const { props } = setup({ onCompleteOpening: jest.fn().mockRejectedValue(new Error('Completion refused')) }); await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm & Continue' }));
    expect(await screen.findByText('Completion refused')).toBeInTheDocument();
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();
    expect(props.onComplete).not.toHaveBeenCalled();
  });

  it('selected-scope completion advances only to the next selected task', async () => {
    const { props, order } = setup();
    await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm & Continue' }));

    await waitFor(() => expect(props.onContinueOpeningLocation).toHaveBeenCalledWith(nextTaskId));
    expect(props.onContinueOpeningLocation).toHaveBeenCalledTimes(1);
  });
});

describe('UX11-04 — final bin', () => {
  it('exits normally after completing the last location', async () => {
    const { props } = setup({ openingInventoryProgress: lastBin }); await confirmBin();
    fireEvent.change(qty(), { target: { value: '4' } });
    review();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Confirm & / }));
    await waitFor(() => expect(props.onComplete).toHaveBeenCalledWith('CNT-UX11'));
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();
    expect(props.onCompleteOpening).toHaveBeenCalledTimes(1);
  });
});

describe('UX11-07 — explicit empty-bin confirmation continues', () => {
  it('keeps the empty wording and continues after confirming', async () => {
    const { props } = setup({}, []); await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bin is empty' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/0 physical stock/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm empty bin' }));
    await waitFor(() => expect(props.onContinueOpeningLocation).toHaveBeenCalledWith(nextTaskId));
  });
});

describe('UX11-05/06 — continuous claim without the Brief', () => {
  const dispatched: CountingTask = { ...task, recount_task_id: nextTaskId, status: 'dispatched', claimed_by: null, claim_generation: null, scope_location_code: 'PICK-02' };
  const claimed: CountingTask = { ...dispatched, status: 'claimed', claimed_by: 9, claim_generation: nextGeneration };

  it('claims automatically through the verified claim path and opens the location scan', async () => {
    const refreshTask = jest.fn().mockResolvedValue(claimed);
    const adapter = createRecountRecovery(scope, 11, () => true, () => true);
    const { props } = setup({ task: dispatched, autoClaimOnEntry: true, recountRecovery: { ...adapter, refreshTask } }, []);
    await waitFor(() => expect(props.onClaimTask).toHaveBeenCalledWith(nextTaskId));
    expect(screen.queryByRole('button', { name: /Claim & Start Count/ })).not.toBeInTheDocument();
    await waitFor(() => expect(refreshTask).toHaveBeenCalledWith(nextTaskId));
  });

  it('a failed claim falls back to the Brief with an error and a retry', async () => {
    const { props } = setup({ task: dispatched, autoClaimOnEntry: true, onClaimTask: jest.fn().mockRejectedValue(new Error('Already claimed')) }, []);
    await waitFor(() => expect(props.onClaimTask).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Already claimed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Claim & Start Count/ })).toBeInTheDocument();
    expect(props.onClaimTask).toHaveBeenCalledTimes(1);
    expect(screen.queryByPlaceholderText('Scan bin barcode')).not.toBeInTheDocument();
    expect(props.onRecordCount).not.toHaveBeenCalled();
    expect(props.onCompleteOpening).not.toHaveBeenCalled();
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(dispatched.assigned_to).toBe(9);
    expect(dispatched.claimed_by).toBeNull();
  });

  it('a location entered normally still shows its Brief and does not claim', async () => {
    const { props } = setup({ task: dispatched }, []);
    expect(await screen.findByRole('button', { name: /Claim & Start Count/ })).toBeInTheDocument();
    expect(props.onClaimTask).not.toHaveBeenCalled();
  });
});
