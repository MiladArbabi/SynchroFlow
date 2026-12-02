import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const initial = (over: Partial<PackFreeScanResult> = {}): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'batch-c2', lasyncro_order_id: 'order-c2', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-c2', lasyncro_variant_id: 'variant-c2', product_title: 'Mug',
    quantity: 2, packed_quantity: 0, packable_quantity: 2, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 2 }], ...over,
});
const progress = (qty: number) => [{ ...initial().line_items[0], packed_quantity: qty, generic_remaining_quantity: 2 - qty,
  lsu_outstanding_quantity: 0, pack_scanned: qty === 2 }];
function setup(value = initial()) {
  const props = { initialFreeScanResult: value, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue(undefined), onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn() };
  const view = render(<PackSessionPage labelPurchasingEnabled {...props} />); return { ...props, ...view };
}
async function scan() { await act(async () => {
  const input = screen.getByPlaceholderText(/scan product barcode/i);
  fireEvent.change(input, { target: { value: 'MUG' } }); fireEvent.keyDown(input, { key: 'Enter' });
}); }

it('IC-1: opening an order and rerendering never print an invoice or purchase a label', async () => {
  const p = setup(); await act(async () => {}); p.rerender(<PackSessionPage labelPurchasingEnabled {...p} />);
  expect(p.onPrintInvoice).not.toHaveBeenCalled(); expect(p.onPrintLabel).not.toHaveBeenCalled();
});
it('IC-2/5: accepted contents print once, further accepted scans do not print again', async () => {
  const p = setup(); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1), order_packed: false });
  await scan(); await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
  p.onPackCountConfirm.mockResolvedValue({ lines: progress(2), order_packed: true });
  await scan(); await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
});
it('IC-4: refused contents never print or purchase a label', async () => {
  const p = setup(); p.onPackCountConfirm.mockRejectedValue({ response: { data: { error: 'PACK_SESSION_SUPERSEDED', message: 'Resume this order.' } } });
  await scan(); expect(await screen.findByText('Resume this order.')).toBeInTheDocument();
  expect(p.onPrintInvoice).not.toHaveBeenCalled(); expect(p.onPrintLabel).not.toHaveBeenCalled();
});
it('IC-3: accepted LSU start-by-scan prints once, without an early label', async () => {
  const p = setup(initial({ type: 'unit_resolved', lasyncro_unit_id: 'LSU-C2', line_items: progress(1) }));
  await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1)); expect(p.onPrintLabel).not.toHaveBeenCalled();
});
it('IC-5: a resumed printed order never prints again', async () => {
  const p = setup(initial({ invoice_printed: true })); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
  await scan(); expect(p.onPrintInvoice).not.toHaveBeenCalled();
});

const issued = { id: 'session-c2', generation: 2, operator_id: 3, pick_batch_id: 'batch-c2', lasyncro_order_id: 'order-c2', custody_ack_required: true };
it('custody gates scans and decision requests until explicit acknowledgement; resume never prints', async () => {
  const p = setup(initial({ pack_session: issued })); const ack = jest.fn().mockResolvedValue({ ...issued, custody_ack_required: false });
  p.rerender(<PackSessionPage labelPurchasingEnabled {...p} onAcknowledgeCustody={ack} />);
  expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'I have the items' })); });
  await waitFor(() => expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeEnabled());
  expect(ack).toHaveBeenCalledTimes(1); expect(p.onPrintInvoice).not.toHaveBeenCalled();
});
it('decision-only contents stay disabled; valid decision and approved refresh keep the session', async () => {
  const p = setup(initial({ decision_only: true, pack_session: { ...issued, custody_ack_required: false } }));
  const request = jest.fn().mockResolvedValue({ id: 'decision' });
  const refresh = jest.fn().mockResolvedValue(initial({ decision_only: false, pack_session: { ...issued, custody_ack_required: false } }));
  p.rerender(<PackSessionPage labelPurchasingEnabled {...p} onRequestDecision={request} onRefreshOrder={refresh} />);
  expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /request decision: mug/i })); });
  expect(request).toHaveBeenCalledWith('line-c2'); expect(p.onPackCountConfirm).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); });
  await waitFor(() => expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeEnabled());
  expect(p.onPrintInvoice).not.toHaveBeenCalled();
});
it('retryable conflict stops scanning and never replays; explicit refresh is required', async () => {
  const p = setup(); p.onPackCountConfirm.mockRejectedValue({ response: { data: { error: 'PACK_RETRYABLE_CONFLICT' } } });
  await scan(); expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
  expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeDisabled();
  expect(p.onPrintInvoice).not.toHaveBeenCalled();
});
it('duplicate scanner events while a request is pending issue one contents write', async () => {
  const p = setup(); let finish!: (v: unknown) => void;
  p.onPackCountConfirm.mockReturnValue(new Promise((r) => { finish = r; }));
  const input = screen.getByPlaceholderText(/scan product barcode/i);
  act(() => { fireEvent.change(input, { target: { value: 'MUG' } }); fireEvent.keyDown(input, { key: 'Enter' }); fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ lines: progress(1) }); });
  expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
});

it('an uncertain network outcome blocks further scans until explicit server refresh', async () => {
  const p = setup(); p.onPackCountConfirm.mockRejectedValue(new Error('Connection lost'));
  await scan(); expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
  expect(screen.getByPlaceholderText(/scan product barcode/i)).toBeDisabled();
  expect(p.onPrintInvoice).not.toHaveBeenCalled();
});
