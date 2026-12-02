/**
 * SF-PACK-LSU-ENFORCEMENT-01 — Pack session UI (UQ-01 Option D + UQ-07).
 * One scanner: LSU- → exact free-scan; any other value → server-resolved
 * product barcode (generic). Progress is applied only from server responses.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const ORDER = '7b0f4f8e-0f5d-4a52-9d6c-3c1f2b6a9e10';
type Line = PackFreeScanResult['line_items'][number];

const line = (over: Partial<Line> = {}): Line => ({
  lasyncro_line_item_id: 'line-a', lasyncro_variant_id: 'variant-a',
  product_title: 'Fixture item', quantity: 2, image_url: null, sku: null,
  packed_quantity: 1, packable_quantity: 2, pack_scanned: false, has_tracked_unit: true,
  lsu_required_quantity: 1, lsu_outstanding_quantity: 0, generic_remaining_quantity: 1,
  ...over,
});

const opened = (lines: Line[], packed = false): PackFreeScanResult => ({
  type: 'unit_resolved', pick_batch_id: 'batch-a', lasyncro_unit_id: 'LSU-aaaa0001',
  lasyncro_order_id: ORDER, order_complete: packed, order_packed: packed, auto_claimed: true,
  has_carrier_label: false, variant: null,
  order: { wms_barcode: 'LSO-FIXTURE' } as PackFreeScanResult['order'],
  line_items: lines,
});

function renderSession(initial: PackFreeScanResult) {
  const props = {
    onPackFreeScan: jest.fn(),
    onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue(undefined),
    onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onComplete: jest.fn(),
  };
  render(<PackSessionPage labelPurchasingEnabled initialFreeScanResult={initial} onPackFreeScan={props.onPackFreeScan}
    onPackCountConfirm={props.onPackCountConfirm} onPrintInvoice={props.onPrintInvoice}
    onPrintLabel={props.onPrintLabel} onCreateProblemTask={jest.fn()} onComplete={props.onComplete} />);
  return props;
}

async function scanValue(value: string) {
  const input = screen.getAllByRole('textbox')[0];
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  });
}

it('a product barcode goes to the generic channel with the scanned value — never to LSU free-scan', async () => {
  const p = renderSession(opened([line()]));
  expect(screen.getByTestId('pack-requirement')).toHaveTextContent('1 by product barcode');
  p.onPackCountConfirm.mockResolvedValueOnce({ order_complete: true, order_packed: true,
    lines: [{ lasyncro_line_item_id: 'line-a', packed_quantity: 2, packable_quantity: 2, pack_scanned: true,
      has_tracked_unit: true, lsu_outstanding_quantity: 0, generic_remaining_quantity: 0 }] });
  await scanValue('5012345678901');
  await waitFor(() => expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1));
  expect(p.onPackCountConfirm.mock.calls[0][0]).toEqual({
    scanned_value: '5012345678901', quantity_confirmed: 1, client_event_id: expect.any(String),
  });
  expect(p.onPackFreeScan).not.toHaveBeenCalled();
  // Server-confirmed closure: exactly one label, no completion click.
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
});

it('an LSU- scan goes to exact free-scan, never to the generic channel', async () => {
  const p = renderSession(opened([line({ lsu_outstanding_quantity: 1, generic_remaining_quantity: 0, packed_quantity: 1 })]));
  p.onPackFreeScan.mockResolvedValueOnce(opened([line({ packed_quantity: 2, pack_scanned: true,
    lsu_outstanding_quantity: 0, generic_remaining_quantity: 0 })], true));
  await scanValue('LSU-bbbb0002');
  await waitFor(() => expect(p.onPackFreeScan).toHaveBeenCalledWith('LSU-bbbb0002', ORDER));
  expect(p.onPackCountConfirm).not.toHaveBeenCalled();
});

it('mixed lines show both requirements; a refused product scan shows the server reason and changes no progress', async () => {
  const p = renderSession(opened([line({ packed_quantity: 0, lsu_outstanding_quantity: 1, generic_remaining_quantity: 1 })]));
  expect(screen.getByTestId('pack-requirement')).toHaveTextContent('1 unit label (LSU) · 1 by product barcode');
  p.onPackCountConfirm.mockRejectedValueOnce({ response: { data: {
    error: 'PACK_LSU_VERIFICATION_REQUIRED',
    message: 'Scan each labelled unit (LSU) individually — a count cannot confirm it.',
  } } });
  await scanValue('5012345678901');
  await waitFor(() => expect(screen.getByText(/Scan each labelled unit \(LSU\) individually/)).toBeInTheDocument());
  expect(screen.getByTestId('pack-requirement')).toHaveTextContent('1 unit label (LSU) · 1 by product barcode');
  expect(p.onPrintLabel).not.toHaveBeenCalled();
});

it('server progress (not the request) updates what is still owed', async () => {
  const p = renderSession(opened([line({ packed_quantity: 0, quantity: 3, packable_quantity: 3,
    lsu_outstanding_quantity: 1, generic_remaining_quantity: 2 })]));
  p.onPackCountConfirm.mockResolvedValueOnce({ order_complete: false, order_packed: false,
    lines: [{ lasyncro_line_item_id: 'line-a', packed_quantity: 1, packable_quantity: 3, pack_scanned: false,
      has_tracked_unit: true, lsu_outstanding_quantity: 1, generic_remaining_quantity: 1 }] });
  await scanValue('5012345678901');
  await waitFor(() => expect(screen.getByTestId('pack-requirement'))
    .toHaveTextContent('1 unit label (LSU) · 1 by product barcode'));
  expect(p.onPrintLabel).not.toHaveBeenCalled();
});

it('manual fallback needs a reason, sends the explicit line, and shows an authorization refusal', async () => {
  const p = renderSession(opened([line()]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Product barcode unreadable/ })); });
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'barcode torn' } });
  expect(confirm).not.toBeDisabled();
  p.onPackCountConfirm.mockRejectedValueOnce({ response: { data: {
    error: 'PACK_MANUAL_FALLBACK_NOT_AUTHORIZED',
    message: 'Only an owner or admin can confirm Pack contents without a product scan.',
  } } });
  await act(async () => { fireEvent.click(confirm); });
  await waitFor(() => expect(p.onPackCountConfirm).toHaveBeenCalledWith({
    verification_method: 'manual_fallback', manual_reason: 'barcode torn', quantity_confirmed: 1,
    lasyncro_line_item_id: 'line-a', client_event_id: expect.any(String),
  }));
  await waitFor(() => expect(screen.getAllByText(/Only an owner or admin/).length).toBeGreaterThan(0));
  expect(p.onPrintLabel).not.toHaveBeenCalled();
});

it('a single-unit order already verified by its opening scan completes with no further input', async () => {
  const p = renderSession(opened([line({ quantity: 1, packable_quantity: 1, packed_quantity: 1, pack_scanned: true,
    lsu_outstanding_quantity: 0, generic_remaining_quantity: 0 })], true));
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(p.onPackCountConfirm).not.toHaveBeenCalled();
  expect(p.onComplete).toHaveBeenCalledTimes(1);
});
