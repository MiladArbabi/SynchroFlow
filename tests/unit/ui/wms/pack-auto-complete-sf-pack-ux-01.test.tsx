/** SF-PACK-UX-01 — Pack session print timing and auto-completion. RED contract only. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const ORDER = '2de3e882-385a-49d9-a721-dd79b660539e';
const result = (packed: number, required: number): PackFreeScanResult => ({
  type: 'unit_resolved', pick_batch_id: 'batch-a', lasyncro_unit_id: `LSU-${packed}`,
  lasyncro_order_id: ORDER, order_complete: packed >= required,
  // Approved contract: Pack closure is signalled only by the server's order_packed.
  order_packed: packed >= required, auto_claimed: packed === 1,
  has_carrier_label: false, variant: null,
  order: { wms_barcode: 'LSO-FIXTURE' } as PackFreeScanResult['order'],
  line_items: [{
    lasyncro_line_item_id: 'line-a', lasyncro_variant_id: 'variant-a',
    product_title: 'Fixture item', quantity: required, image_url: null, sku: null,
    pack_scanned: packed >= required, has_tracked_unit: true,
    packed_quantity: packed, packable_quantity: required,
  } as PackFreeScanResult['line_items'][number]],
});

function renderSession(initial: PackFreeScanResult, scanResults: PackFreeScanResult[] = []) {
  const props = {
    onPackFreeScan: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue(undefined),
    onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onComplete: jest.fn(),
  };
  for (const r of scanResults) props.onPackFreeScan.mockResolvedValueOnce(r);
  render(<PackSessionPage labelPurchasingEnabled initialFreeScanResult={initial} onPackFreeScan={props.onPackFreeScan}
    onPackCountConfirm={jest.fn()} onPrintInvoice={props.onPrintInvoice}
    onPrintLabel={props.onPrintLabel} onCreateProblemTask={jest.fn()} onComplete={props.onComplete} />);
  return props;
}

async function scanValue(value: string) {
  const input = screen.getByRole('textbox');
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  });
  await waitFor(() => {
    if (input.getAttribute('placeholder')?.startsWith('Pack complete')) expect(input).toBeDisabled();
    else expect(input).not.toBeDisabled();
  });
}

it('first valid scan of an incomplete order prints the invoice but never requests a shipping label', async () => {
  const p = renderSession(result(1, 2));
  await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledWith(ORDER));
  expect(p.onPrintLabel).not.toHaveBeenCalled();
});

it('final verifying scan requests exactly one label and completes without asking for an LSO scan', async () => {
  const p = renderSession(result(1, 2), [result(2, 2)]);
  await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
  const labelCallsBeforeFinalScan = p.onPrintLabel.mock.calls.length;
  await scanValue('LSU-2');
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(labelCallsBeforeFinalScan).toBe(0);
  expect(p.onPackFreeScan.mock.calls.map((c) => c[0])).toEqual(['LSU-2']);
  expect(screen.queryByPlaceholderText(/LSO-/)).toBeNull();
  expect(p.onComplete).toHaveBeenCalledTimes(1);
});

it('single-unit order verified on its first scan requests one label and auto-completes', async () => {
  const p = renderSession(result(1, 1));
  await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(screen.queryByPlaceholderText(/LSO-/)).toBeNull();
  expect(p.onComplete).toHaveBeenCalledTimes(1);
});
