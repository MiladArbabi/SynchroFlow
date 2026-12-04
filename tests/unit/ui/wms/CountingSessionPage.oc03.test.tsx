import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-OC03', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-04T00:00:00Z', claimed_at: '2026-12-04T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const open: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: null, count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };
const saved: CountingLine = { ...open, counted_quantity: 5, count_method: 'bin_quantity', counted_at: '2026-12-04T01:00:00Z' };
const PAUSED = 'Connection lost. Counting is paused. Your unsaved counts are kept in this session. Reconnect to continue.';
const get = axiosInstance.get as jest.Mock, post = axiosInstance.post as jest.Mock;
let online = true;
function receipt() {
 const p = readPendingRecount(scope)!;
 return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: p.request.payload.line_id, ...(p.request.payload.correction ? { replacement_line_id: '62345678-1234-4234-8234-123456789abc' } : {}), recorded: true } };
}
function setup(initial: CountingLine[], refreshed: Partial<CountingTask> = {}) {
 const adapter = createRecountRecovery(scope, 11, () => true, () => true);
 const props = { task, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue({ ...task, ...refreshed }) }, onComplete: jest.fn(),
  onFetchLines: jest.fn(async () => initial), onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(),
  onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }),
  onRecordCount: jest.fn(), onSkipLine: jest.fn(), onCloseTask: jest.fn(), onSearchProducts: jest.fn().mockResolvedValue([]),
  onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn() };
 render(<CountingSessionPage {...props} />); return props;
}
async function confirmBin() {
 const field = await screen.findByPlaceholderText('Scan bin barcode');
 fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
}
async function scanMug() {
 const field = await screen.findByPlaceholderText('Scan product barcode');
 fireEvent.change(field, { target: { value: 'MUG' } }); fireEvent.keyDown(field, { key: 'Enter' });
 await waitFor(() => expect(field).toHaveValue(''));
}
function disconnect() { online = false; act(() => { window.dispatchEvent(new Event('offline')); }); }
function reconnect() { online = true; act(() => { window.dispatchEvent(new Event('online')); }); }
const button = (name: string | RegExp) => screen.getByRole('button', { name });
// Ready only when verification has finished: no interruption notice remains.
async function resumed() {
 await waitFor(() => expect(screen.queryByText(/Connection lost|Reconnected\.|Verifying count confirmation/)).not.toBeInTheDocument());
}
beforeAll(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online }); });
beforeEach(() => {
 online = true; localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
 Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: unknown, _o: unknown, run: (held: object) => unknown) => run({}) } });
 post.mockResolvedValue({ data: {} }); get.mockImplementation(async () => ({ data: receipt() }));
});

it('OC03 interrupted scanning pauses visibly, keeps the unsaved tally, refuses input and resumes after verification', async () => {
 const props = setup([open]); await confirmBin(); await scanMug(); await scanMug();
 disconnect();
 expect(await screen.findByText(PAUSED)).toBeInTheDocument();
 expect(screen.getByText('Offline')).toBeInTheDocument();
 const field = screen.getByPlaceholderText('Scan product barcode');
 expect(field).toBeDisabled(); expect(screen.getByText('2')).toBeInTheDocument();
 expect(button('Find product')).toBeDisabled(); expect(button('Enter quantity')).toBeDisabled();
 fireEvent.keyDown(field, { key: 'Enter' });
 expect(props.onResolveBarcode).toHaveBeenCalledTimes(2);
 reconnect();
 await resumed();
 expect(screen.getByText('Online')).toBeInTheDocument();
 expect(props.recountRecovery.refreshTask).toHaveBeenCalled();
 expect(screen.getByText('2')).toBeInTheDocument();
 await waitFor(() => expect(screen.getByPlaceholderText('Scan product barcode')).toHaveFocus());
 await scanMug(); expect(screen.getByText('3')).toBeInTheDocument();
 expect(post).not.toHaveBeenCalled(); expect(props.onCompleteOpening).not.toHaveBeenCalled();
});

it('OC03 interrupted manual entry keeps the draft read-only and never submits it', async () => {
 setup([open]); await confirmBin();
 fireEvent.click(await screen.findByRole('button', { name: 'Enter quantity' }));
 fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted' }), { target: { value: '4' } });
 disconnect(); await screen.findByText(PAUSED);
 expect(screen.getByRole('textbox', { name: 'Quantity counted' })).toBeDisabled();
 expect(screen.getByRole('textbox', { name: 'Quantity counted' })).toHaveValue('4');
 expect(button('Confirm quantity')).toBeDisabled();
 reconnect();
 expect(await screen.findByText('Reconnected. Checking your saved counts before counting resumes.')).toBeInTheDocument();
 await resumed();
 expect(screen.getByRole('textbox', { name: 'Quantity counted' })).toBeEnabled();
 expect(screen.getByRole('textbox', { name: 'Quantity counted' })).toHaveValue('4');
 fireEvent.click(button('Confirm quantity'));
 await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 expect(screen.getByText('4')).toBeInTheDocument(); expect(post).not.toHaveBeenCalled();
});

it('OC03 an interrupted correction draft is kept and submitted only once after recovery', async () => {
 setup([saved]); await confirmBin(); await screen.findByText('Count recorded');
 fireEvent.click(button('Edit quantity'));
 fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted' }), { target: { value: '2' } });
 disconnect(); await screen.findByText(PAUSED);
 expect(button('Confirm quantity')).toBeDisabled();
 // The row behind the modal dialog is aria-hidden; its action is disabled too.
 expect(screen.getByRole('button', { name: 'Edit quantity', hidden: true })).toBeDisabled();
 fireEvent.keyDown(screen.getByRole('textbox', { name: 'Quantity counted' }), { key: 'Enter' });
 expect(post).not.toHaveBeenCalled();
 reconnect(); await resumed();
 expect(screen.getByRole('textbox', { name: 'Quantity counted' })).toHaveValue('2');
 fireEvent.click(button('Confirm quantity'));
 await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
 expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 2, correction: true, claim_generation: generation });
});

it('OC03 an uncertain save during interruption is resolved by its receipt, never resubmitted', async () => {
 let committed = false;
 const props = setup([saved]);
 props.onFetchLines.mockImplementation(async () => committed ? [{ ...saved, recount_line_id: '62345678-1234-4234-8234-123456789abc', counted_quantity: 0 }] : [saved]);
 post.mockImplementation(async () => { committed = true; online = false; window.dispatchEvent(new Event('offline')); throw new Error('Network Error'); });
 await confirmBin(); await screen.findByText('Count recorded');
 fireEvent.click(button('Edit quantity'));
 fireEvent.change(screen.getByRole('textbox', { name: 'Quantity counted' }), { target: { value: '0' } });
 fireEvent.click(button('Confirm quantity'));
 expect(await screen.findByText(PAUSED)).toBeInTheDocument();
 expect(readPendingRecount(scope)?.request.payload).toMatchObject({ counted_quantity: 0, correction: true });
 reconnect();
 expect(await screen.findByText('Count confirmed.')).toBeInTheDocument();
 expect(readPendingRecount(scope)).toBeNull();
 expect(post.mock.calls.filter(([url]) => !String(url).endsWith('/resolve'))).toHaveLength(1);
 expect(props.onCompleteOpening).not.toHaveBeenCalled();
});

it('OC03 the browser online signal alone never resumes; failed readback stays paused', async () => {
 const props = setup([open]); await confirmBin(); await scanMug();
 disconnect(); await screen.findByText(PAUSED);
 props.onFetchLines.mockRejectedValue(new Error('Unavailable'));
 reconnect();
 // A failed authoritative readback keeps counting paused; it never reopens the scanner.
 expect(await screen.findByText('Verifying count confirmation. Do not repeat the operation.')).toBeInTheDocument();
 expect(screen.getByPlaceholderText('Scan product barcode')).toBeDisabled();
 expect(button('Find product')).toBeDisabled();
 expect(screen.getByText('1')).toBeInTheDocument();
});

it('OC03 a claim change discovered on reconnect fails safely without restoring the counting surface', async () => {
 setup([open], { claimed_by: 10 }); await confirmBin(); await scanMug();
 disconnect(); await screen.findByText(PAUSED);
 reconnect();
 expect(await screen.findByText('Count ownership changed. Return to Warehouse.')).toBeInTheDocument();
 expect(screen.queryByPlaceholderText('Scan product barcode')).not.toBeInTheDocument();
 expect(post).not.toHaveBeenCalled();
});
