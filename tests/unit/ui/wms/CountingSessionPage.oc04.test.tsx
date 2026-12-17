import { screen as ux11Screen, within as ux11Within } from '@testing-library/react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import { createRecountRecovery } from '../../../../apps/frontend/src/pages/wms/recountRecoveryApi';
import { readPendingRecount } from '../../../../modules/wms/src/ui/recountPendingRecovery';
import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';

jest.mock('../../../../apps/frontend/src/utils/authStore', () => ({ getSessionGeneration: () => 11 }));
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
const scope = { shopId: 7, userId: 9 };
const taskId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';
const generation = '32345678-1234-4234-8234-123456789abc';
const variantId = '42345678-1234-4234-8234-123456789abc';
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-OC04', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-04T00:00:00Z', claimed_at: '2026-12-04T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const line: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: null, count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Mug', variant_title: null, sku: 'MUG', image_url: null };
const get = axiosInstance.get as jest.Mock;
const post = axiosInstance.post as jest.Mock;
const saved = (quantity: number) => ({ ...line, counted_quantity: quantity, counted_at: '2026-12-04T01:00:00Z', count_method: 'unit_scan' as const });
function evidence() {
 const p = readPendingRecount(scope)!;
 return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: lineId, recorded: true } };
}
function setup(fresh: CountingLine[] = [line], taskOverride: Partial<CountingTask> = {}) {
 const adapter = createRecountRecovery(scope, 11, () => true, () => true);
 const fetchLines = jest.fn().mockResolvedValueOnce([line]).mockResolvedValue(fresh);
 const props = { task: { ...task, ...taskOverride }, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue(task) }, onComplete: jest.fn(), onFetchLines: fetchLines, onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(), onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }), onRecordCount: jest.fn().mockRejectedValue(new Error('Save refused')), onSkipLine: jest.fn(), onCloseTask: jest.fn(), onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn() };
 render(<CountingSessionPage {...props} />);
 return props;
}
async function submit(quantity: number) {
 const location = await screen.findByPlaceholderText('Scan bin barcode');
 fireEvent.change(location, { target: { value: 'PICK-01' } });
 fireEvent.keyDown(location, { key: 'Enter' });
 const scanner = await screen.findByPlaceholderText('Scan product barcode');
 if (!quantity) { fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted for Mug' }), { target: { value: '0' } }); await saveBinCount(); return; }
 for (let i = 0; i < quantity; i++) {
  fireEvent.change(scanner, { target: { value: 'MUG' } }); fireEvent.keyDown(scanner, { key: 'Enter' });
  await waitFor(() => expect(scanner).toHaveValue(''));
 }
 await saveBinCount();
}
beforeEach(() => {
 localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
 Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: unknown, _options: unknown, run: (held: object) => unknown) => run({}) } });
 post.mockRejectedValue(new Error('Lost response'));
 get.mockRejectedValue(new Error('Readback unavailable'));
});

it.each([[2, 5], [0, 5], [2, 2]])('submitted %i cannot be confirmed by an earlier saved %i', async (quantity, prior) => {
 const props = setup([saved(prior)]); await submit(quantity);
 await waitFor(() => expect(readPendingRecount(scope)?.request.payload.counted_quantity).toBe(quantity));
 expect(screen.queryByText('Count already saved.')).not.toBeInTheDocument();
 expect(props.onCompleteOpening).not.toHaveBeenCalled();
 expect(post).toHaveBeenCalledTimes(1);
 expect(await screen.findByText(/Do not repeat the operation/)).toBeInTheDocument();
});

it('a lost committed response is confirmed from the matching receipt without another save', async () => {
 get.mockImplementation(async () => ({ data: evidence() }));
 setup([saved(2)]); await submit(2);
 expect(await screen.findByText('Count confirmed.')).toBeInTheDocument();
 expect(readPendingRecount(scope)).toBeNull();
 expect(post).toHaveBeenCalledTimes(1);
});

it.each(['operation', 'quantity', 'line', 'generation', 'actor'])('a mismatched %s receipt preserves pending intent', async mismatch => {
 get.mockImplementation(async () => {
  const r = evidence();
  return { data: { ...r, ...(mismatch === 'operation' ? { operation_identity: variantId } : {}), ...(mismatch === 'actor' ? { operator_id: 10 } : {}), request: { ...r.request, ...(mismatch === 'generation' ? { claim_generation: variantId } : {}), payload: { ...r.request.payload, ...(mismatch === 'quantity' ? { counted_quantity: 5 } : {}), ...(mismatch === 'line' ? { line_id: variantId } : {}) } } } };
 });
 setup([saved(5)]); await submit(2);
 await waitFor(() => expect(get).toHaveBeenCalled());
 expect(readPendingRecount(scope)?.request.payload.counted_quantity).toBe(2);
 expect(screen.queryByText('Count confirmed.')).not.toBeInTheDocument();
 expect(post).toHaveBeenCalledTimes(1);
});

it('a definitive refusal preserves zero intent after terminal noncommitment', async () => {
 get.mockImplementation(async () => ({ data: { status: 'unresolved', operation_identity: readPendingRecount(scope)!.request.operation_id } }));
 post.mockImplementation(async (url: string) => {
  if (!url.endsWith('/resolve')) throw Object.assign(new Error('Refused'), { response: { status: 409 } });
  const p = readPendingRecount(scope)!;
  return { data: { status: 'not_committed', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request } };
 });
 setup(); await submit(0);
 expect(await screen.findByText(/Previous action was not recorded/)).toBeInTheDocument();
 expect(readPendingRecount(scope)?.request.payload.counted_quantity).toBe(0);
 expect(post.mock.calls.filter(([url]) => !url.endsWith('/resolve'))).toHaveLength(1);
});

it('reads the new opening claim generation before its first count save', async () => {
 get.mockImplementation(async () => ({ data: evidence() }));
 const props = setup([line], { status: 'dispatched', claimed_by: null, claim_generation: null });
 post.mockImplementation(async () => { props.onFetchLines.mockResolvedValue([saved(2)]); throw new Error('Lost response'); });
 fireEvent.click(await screen.findByRole('button', { name: 'Claim & Start Count' }));
 await submit(2);
 expect(await screen.findByText('Count confirmed.')).toBeInTheDocument();
 expect(props.onClaimTask).toHaveBeenCalledTimes(1);
 expect(post.mock.calls[0][1].claim_generation).toBe(generation);
});

it.each([[2, 5], [0, 5], [2, 2]])('terminal refusal preserves submitted %i even when readback contains %i', async (quantity, prior) => {
 get.mockImplementation(async () => ({ data: { status: 'unresolved', operation_identity: readPendingRecount(scope)!.request.operation_id } }));
 post.mockImplementation(async (url: string) => {
  if (!url.endsWith('/resolve')) throw Object.assign(new Error('Already resolved'), { response: { status: 409 } });
  const pending = readPendingRecount(scope)!;
  return { data: { status: 'not_committed', shop_id: 7, operator_id: 9, operation_identity: pending.request.operation_id, request: pending.request } };
 });
 const props = setup([saved(prior)]); await submit(quantity);
 expect(await screen.findByText('This item changed. Your count is kept. Return to Warehouse.')).toBeInTheDocument();
 expect(readPendingRecount(scope)?.request.payload.counted_quantity).toBe(quantity);
 expect(post.mock.calls.filter(([url]) => !url.endsWith('/resolve'))).toHaveLength(1);
 expect(props.onCompleteOpening).not.toHaveBeenCalled();
 expect(screen.queryByText('Count confirmed.')).not.toBeInTheDocument();
});

// SF-L2.8 UX-11: Save Bin Count is superseded by Review & Complete Bin ->
// Confirm & Continue/Complete (same exact-operation save path). Opens the review
// and confirms when quantities are valid; otherwise the review shows the refusal.
async function saveBinCount() {
  fireEvent.click(await ux11Screen.findByRole('button', { name: 'Review & Complete Bin' }));
  const dialog = ux11Screen.queryByRole('dialog');
  if (dialog) fireEvent.click(ux11Within(dialog).getByRole('button', { name: /^Confirm & / }));
}
