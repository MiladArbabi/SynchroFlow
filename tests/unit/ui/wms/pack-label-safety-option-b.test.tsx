/**
 * SF-PACK-B2-1-LABEL-SAFETY-IMPLEMENT-003 — Retry label protection (frontend).
 * An unresolved server purchase attempt (409 LABEL_RECONCILIATION_REQUIRED / LABEL_PURCHASE_IN_PROGRESS) is shown
 * as an unconfirmed label: never "Retry label". While a lookup is still possible the operator may ask the server
 * to check again (the same endpoint only reconciles, it never buys a second label); manual_required offers no
 * label action. A definitive failure keeps the existing "Retry label".
 */
import React from 'react';
import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const config = { headers: {} } as InternalAxiosRequestConfig;
const http = (status: number, data: Record<string, unknown>) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, {}, { status, statusText: '', headers: {}, config, data });
const WARNING = 'Shipping label status unconfirmed — reconciliation required.';

const initial: PackFreeScanResult = {
  type: 'order_opened', pick_batch_id: 'batch-lb', lasyncro_order_id: 'order-lb', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-lb', lasyncro_variant_id: 'variant-lb', product_title: 'Mug',
    quantity: 1, packed_quantity: 0, packable_quantity: 1, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 1 }],
};
const packed = { lines: [{ lasyncro_line_item_id: 'line-lb', packed_quantity: 1, generic_remaining_quantity: 0, pack_scanned: true }],
  order_complete: true, order_packed: true };

async function packAndRequestLabel(onPrintLabel: jest.Mock) {
  const props = { initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn().mockResolvedValue(packed),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }), onPrintLabel, onCreateProblemTask: jest.fn(),
    onComplete: jest.fn(), onRefreshOrder: jest.fn(), onRelease: jest.fn() };
  render(<PackSessionPage labelPurchasingEnabled {...(props as any)} />);
  const input = screen.getByPlaceholderText(/of \d+ confirmed/i);
  await act(async () => { fireEvent.change(input, { target: { value: 'MUG' } }); fireEvent.keyDown(input, { key: 'Enter' }); });
  await waitFor(() => expect(onPrintLabel).toHaveBeenCalledTimes(1));
  return props;
}

describe('PackSessionPage: Retry label protection for unresolved purchase attempts', () => {
  it('uncertain attempt → warning + "Check label status" (asks again), never "Retry label"', async () => {
    const onPrintLabel = jest.fn()
      .mockRejectedValueOnce(http(409, { error: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain', attempt_id: 'a1' }))
      .mockResolvedValueOnce(undefined);
    const p = await packAndRequestLabel(onPrintLabel);
    await waitFor(() => expect(screen.getByText(WARNING)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Retry label' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check label status' })); });
    await waitFor(() => expect(onPrintLabel).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(p.onComplete).toHaveBeenCalled());
  });

  it('purchase in progress → warning + "Check label status"', async () => {
    await packAndRequestLabel(jest.fn().mockRejectedValueOnce(http(409, { error: 'LABEL_PURCHASE_IN_PROGRESS', state: 'calling' })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check label status' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Retry label' })).not.toBeInTheDocument();
  });

  it('manual_required → warning naming owner/admin resolution; no label action at all', async () => {
    const onPrintLabel = jest.fn().mockRejectedValueOnce(http(409, { error: 'LABEL_RECONCILIATION_REQUIRED', state: 'manual_required' }));
    await packAndRequestLabel(onPrintLabel);
    await waitFor(() => expect(screen.getByText(/An owner or admin must resolve this label purchase/)).toBeInTheDocument());
    expect(screen.getByText(new RegExp(WARNING.replace('.', '\\.')))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /label/i })).not.toBeInTheDocument();
    expect(onPrintLabel).toHaveBeenCalledTimes(1);
  });

  it('a definitive failure keeps the existing "Retry label"', async () => {
    await packAndRequestLabel(jest.fn().mockRejectedValueOnce(http(502, { error: 'LABEL_PURCHASE_FAILED', state: 'failed_definitive' })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry label' })).toBeInTheDocument());
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });

  // CORRECTION-005 (D8): a 422 configuration/address refusal is actionable and offers no ineffective Retry.
  it.each([
    ['LABEL_SENDER_ADDRESS_MISSING', 'No default sender address is configured. Add one in Settings → Carriers before buying labels.'],
    ['LABEL_CARRIER_NOT_CONFIGURED', 'No active carrier is configured for this shop.'],
    ['LABEL_ADDRESS_INCOMPLETE', 'The order shipping address is incomplete.'],
    ['LABEL_RECIPIENT_PHONE_MISSING', 'The order has no recipient phone number, which this carrier requires.'],
  ])('422 %s → server message + fix guidance; no "Retry label" and no automatic repeat', async (error, message) => {
    const onPrintLabel = jest.fn().mockRejectedValueOnce(http(422, { error, message }));
    await packAndRequestLabel(onPrintLabel);
    await waitFor(() => expect(screen.getByText(message, { exact: false })).toBeInTheDocument());
    expect(screen.getByText(/No label was bought\. Fix this before requesting the label again/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry label' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check label status' })).not.toBeInTheDocument();
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(onPrintLabel).toHaveBeenCalledTimes(1);
  });
});
