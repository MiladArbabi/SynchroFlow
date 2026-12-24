/**
 * SF-PACK-UX-1337 (A) — continuous Pack.
 * - No mandatory "Next order": after server-confirmed completion the scanner stays ready and focused.
 * - The next scan is handed to the host exactly once (no second request from this page).
 * - Invoice Reprint stays reachable; label success no longer exits the page.
 * - Invoice/label attention never blocks the next order and is carried forward.
 * - While a label request is in flight the scanner is disabled (no lost scans, no second purchase).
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

const initial: PackFreeScanResult = {
  type: 'order_opened', pick_batch_id: 'batch-x', lasyncro_order_id: 'order-x', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null,
  order: { lasyncro_order_id: 'order-x', external_order_id: '1001', external_order_name: '#1001', wms_barcode: null, total_price: 1, currency: 'EUR',
    shipping_name: null, shipping_address1: null, shipping_city: null, shipping_zip: null, shipping_country_code: null },
  line_items: [{ lasyncro_line_item_id: 'line-x', lasyncro_variant_id: 'variant-x', product_title: 'Mug',
    quantity: 1, packed_quantity: 0, packable_quantity: 1, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 1 }],
};
const packed = { lines: [{ lasyncro_line_item_id: 'line-x', packed_quantity: 1, generic_remaining_quantity: 0, pack_scanned: true }],
  order_complete: true, order_packed: true };

const scanner = () => screen.getByRole('textbox', { name: 'Item barcode' });
const scan = async (value: string) => {
  await act(async () => { fireEvent.change(scanner(), { target: { value } }); fireEvent.keyDown(scanner(), { key: 'Enter' }); });
};

function setup(over: Record<string, unknown> = {}) {
  const props = {
    initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn().mockResolvedValue(packed),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }), onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onScanNext: jest.fn(), onCarryWarning: jest.fn(), ...over,
  };
  render(<PackSessionPage {...(props as any)} />);
  return props;
}

async function completeOrder(p: ReturnType<typeof setup>) {
  await scan('MUG');
  await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(scanner()).not.toBeDisabled());
}

beforeEach(() => jest.useRealTimers());

it('C02: labels outside SynchroFlow — completion leaves the workspace by itself, once, with no Next order click', async () => {
  const order: string[] = [];
  const p = setup({ onPackCompleted: jest.fn((c) => order.push('completed:' + c.orderRef)), onComplete: jest.fn(() => order.push('complete')) });
  await scan('MUG');
  await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('button', { name: 'Next order' })).toBeNull();
  expect(order).toEqual(['completed:#1001', 'complete']);
  expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
  expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
  expect(p.onPackFreeScan).not.toHaveBeenCalled();
  expect(p.onScanNext).not.toHaveBeenCalled(); // the host's listening state takes the next scan
  expect(p.onCarryWarning).not.toHaveBeenCalled(); // nothing needs attention
});

it('C02: label purchase enabled + success — exactly one label request, then automatic exit', async () => {
  const p = setup({ labelPurchasingEnabled: true });
  await scan('MUG');
  await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
  expect(p.onPrintLabel).toHaveBeenCalledTimes(1);
  expect(p.onScanNext).not.toHaveBeenCalled();
});

it('scanner is disabled while the label request is in flight (no lost scan, no second purchase)', async () => {
  let release!: () => void;
  const p = setup({ labelPurchasingEnabled: true, onPrintLabel: jest.fn(() => new Promise<void>((r) => { release = r; })) });
  await scan('MUG');
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(scanner()).toBeDisabled();
  await act(async () => { release(); });
  await waitFor(() => expect(scanner()).not.toBeDisabled());
  expect(p.onPrintLabel).toHaveBeenCalledTimes(1);
});

it('invoice failure does not block the next order and is carried forward before the automatic exit', async () => {
  const order: string[] = [];
  const p = setup({ onPrintInvoice: jest.fn().mockRejectedValue(new Error('popup blocked')),
    onCarryWarning: jest.fn(() => order.push('carry')), onComplete: jest.fn(() => order.push('complete')) });
  await scan('MUG');
  await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
  expect(order).toEqual(['carry', 'complete']);
  expect(p.onCarryWarning).toHaveBeenCalledWith({ orderId: 'order-x', orderRef: '#1001', message: expect.stringMatching(/Invoice not delivered/) });
});

it('label configuration refusal is carried forward; no Next order is required', async () => {
  const p = setup({ labelPurchasingEnabled: true,
    onPrintLabel: jest.fn().mockRejectedValue(http(422, { error: 'LABEL_CARRIER_NOT_CONFIGURED', message: 'No active carrier is configured for this shop.' })) });
  await scan('MUG');
  await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('button', { name: 'Next order' })).toBeNull();
  expect(p.onCarryWarning).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Shipping label not created: No active carrier/) }));
  expect(p.onPrintLabel).toHaveBeenCalledTimes(1);
});

it('warnings carried from earlier orders stay visible and can be dismissed', async () => {
  const onDismiss = jest.fn();
  setup({ carriedWarnings: [{ orderId: 'order-0', orderRef: '#1000', message: 'Invoice not delivered.' },
    { orderId: 'order-x', orderRef: '#1001', message: 'own order — not repeated' }], onDismissCarriedWarning: onDismiss });
  const warnings = screen.getAllByTestId('pack-carried-warning');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toHaveTextContent('Order #1000: Invoice not delivered.');
  fireEvent.click(screen.getByRole('button', { name: /close/i }));
  expect(onDismiss).toHaveBeenCalledWith('order-0');
});

it('before completion a scan from another order is still rejected (cross-order guard unchanged)', async () => {
  const lsuInitial = { ...initial, line_items: [{ ...initial.line_items[0], has_tracked_unit: true, generic_remaining_quantity: 0, lsu_outstanding_quantity: 1 }] };
  const p = setup({ initialFreeScanResult: lsuInitial,
    onPackFreeScan: jest.fn().mockResolvedValue({ ...lsuInitial, type: 'unit_resolved', lasyncro_order_id: 'order-y', lasyncro_unit_id: 'LSU-other001',
      order: { ...lsuInitial.order, external_order_id: '2002', external_order_name: '2002' } }) });
  await scan('LSU-other001');
  expect(await screen.findByText(/Wrong order — this item belongs to order 2002/)).toBeInTheDocument();
  expect(p.onScanNext).not.toHaveBeenCalled();
});
