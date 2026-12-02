/**
 * SF-PACK-B2-1-POST-SCAN-INVOICE-RECOVERY-004 — P1: a lost response to an ACCEPTED Pack scan must not silently
 * skip the order's invoice. After an authoritative "Refresh order":
 *  - accepted progress the client never saw exposes an explicit invoice action (existing invoice endpoint);
 *  - an order the server already packed keeps its identity, offers invoice recovery and warns that the shipping
 *    label status is unconfirmed; it exposes NO label purchase/retry action;
 *  - nothing is replayed or printed automatically.
 */
import React from 'react';
import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const config = { headers: {} } as InternalAxiosRequestConfig;
const lost = () => new AxiosError('Network Error', AxiosError.ERR_NETWORK, config, {});
const http = (status: number, data: Record<string, unknown>) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, {}, { status, statusText: '', headers: {}, config, data });

const initial = (over: Partial<PackFreeScanResult> = {}): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'batch-psr', lasyncro_order_id: 'order-psr', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-psr', lasyncro_variant_id: 'variant-psr', product_title: 'Mug',
    quantity: 2, packed_quantity: 0, packable_quantity: 2, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 2 }], ...over,
});
const accepted = (qty: number, over: Partial<PackFreeScanResult> = {}) => initial({ line_items: [{ ...initial().line_items[0],
  packed_quantity: qty, generic_remaining_quantity: 2 - qty, pack_scanned: qty === 2 }], ...over });
const progressLines = (qty: number) => ({ lines: [{ lasyncro_line_item_id: 'line-psr', packed_quantity: qty,
  generic_remaining_quantity: 2 - qty, pack_scanned: qty === 2 }], order_complete: qty === 2, order_packed: false });

function setup(extra: Record<string, unknown> = {}) {
  const props = { initialFreeScanResult: initial(), onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }), onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onRefreshOrder: jest.fn(), onRelease: jest.fn(), ...extra };
  render(<PackSessionPage labelPurchasingEnabled {...(props as any)} />); return props;
}
const input = () => screen.getByPlaceholderText(/of \d+ confirmed|Pack complete/i);
async function scan(value = 'MUG') { await act(async () => {
  fireEvent.change(input(), { target: { value } }); fireEvent.keyDown(input(), { key: 'Enter' });
}); }
const refresh = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); }); };

describe('PackSessionPage: recovery of side effects after a lost accepted scan (P1)', () => {
  it('RED-1 mid-order: refresh reveals accepted progress → explicit "Print invoice" via the existing invoice action; nothing automatic', async () => {
    const p = setup();
    p.onPackCountConfirm.mockRejectedValueOnce(lost());
    p.onRefreshOrder.mockResolvedValueOnce(accepted(1));
    await scan();
    await waitFor(() => expect(input()).toBeDisabled());
    await refresh();
    await waitFor(() => expect(input()).toBeEnabled());
    expect(screen.getByText(/Invoice not printed/)).toBeInTheDocument();
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print invoice' })); });
    await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
    expect(p.onPrintInvoice).toHaveBeenCalledWith('order-psr', { explicit: true });
    expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1); // the accepted scan is never replayed
    expect(p.onPrintLabel).not.toHaveBeenCalled();
  });

  it('RED-2 mid-order: the server reports the invoice already printed (another device) → reprint offered, never automatic', async () => {
    const p = setup();
    p.onPackCountConfirm.mockRejectedValueOnce(lost());
    p.onRefreshOrder.mockResolvedValueOnce(accepted(1, { invoice_printed: true }));
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await refresh(); await waitFor(() => expect(input()).toBeEnabled());
    expect(screen.getByText(/requested earlier/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reprint invoice' })).toBeInTheDocument();
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
  });

  it('RED-3 final: refresh says already packed → identity kept, invoice recovery, label warning, NO label action', async () => {
    const p = setup();
    p.onPackCountConfirm.mockRejectedValueOnce(lost());
    p.onRefreshOrder.mockRejectedValueOnce(http(409, { error: 'PACK_ORDER_ALREADY_PACKED' }));
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await refresh();
    await waitFor(() => expect(screen.getByText('Shipping label status unconfirmed — reconciliation required.')).toBeInTheDocument());
    expect(screen.getByText('Order already packed. Return to the Pack queue.')).toBeInTheDocument();
    expect(screen.getByText('#ORDER-PS')).toBeInTheDocument(); // order identity preserved
    expect(input()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /label/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Release order' })).toBeDisabled();
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print invoice' })); });
    await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledWith('order-psr', { explicit: true }));
    expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
    expect(p.onPrintLabel).not.toHaveBeenCalled();
    expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
  });

  it('RED-4 after the missed-invoice state, a later accepted scan does not print automatically (explicit only)', async () => {
    const p = setup();
    p.onPackCountConfirm.mockRejectedValueOnce(lost()).mockResolvedValueOnce(progressLines(2));
    p.onRefreshOrder.mockResolvedValueOnce(accepted(1));
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await refresh(); await waitFor(() => expect(input()).toBeEnabled());
    await scan();
    await waitFor(() => expect(p.onPackCountConfirm).toHaveBeenCalledTimes(2));
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Print invoice' })).toBeInTheDocument();
  });

  it('KEEP-1 an uncertain write the server did NOT accept leaves the normal first-scan invoice behaviour', async () => {
    const p = setup();
    p.onPackCountConfirm.mockRejectedValueOnce(lost()).mockResolvedValueOnce(progressLines(1));
    p.onRefreshOrder.mockResolvedValueOnce(initial());
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await refresh(); await waitFor(() => expect(input()).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Print invoice' })).not.toBeInTheDocument();
    expect(screen.getByText(/Invoice follows the first accepted item scan/)).toBeInTheDocument();
    await scan();
    await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
    expect(p.onPrintInvoice).toHaveBeenCalledWith('order-psr');
  });

  it('KEEP-2 the normal flow is unchanged: the first accepted scan prints once automatically', async () => {
    const p = setup();
    p.onPackCountConfirm.mockResolvedValueOnce(progressLines(1));
    await scan();
    await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
    expect(p.onPrintInvoice).toHaveBeenCalledWith('order-psr');
    expect(screen.queryByText(/Invoice not printed/)).not.toBeInTheDocument();
  });
});
