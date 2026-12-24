/**
 * SF-PACK-UX-1337-C02 — after successful Pack completion the completed order leaves the workspace.
 * Host-level (real WmsModuleFT2 listening state + PackSessionPage):
 *   - completion clears the order's details/images/progress automatically (no click)
 *   - the existing Pack listening scanner is enabled and focused afterwards
 *   - a brief completion notice keeps "Reprint invoice" reachable for that order
 *   - an invalid scan leaves the listening state scanner-ready
 *   - the next LSU opens its order; each scan is sent exactly once; no label request when labels are external
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const BATCH = 'batch-c02-0001';
const result = (orderId: string, ext: string, packed: boolean) => ({
  type: 'unit_resolved', pick_batch_id: BATCH, lasyncro_unit_id: `LSU-${ext}`, lasyncro_order_id: orderId, order_complete: packed,
  order_packed: packed, auto_claimed: false, has_carrier_label: false, invoice_printed: false, variant: null, pack_session: null,
  order: { lasyncro_order_id: orderId, external_order_id: ext, external_order_name: `#${ext}`, wms_barcode: null, total_price: 1, currency: 'EUR', shipping_name: null,
    shipping_address1: null, shipping_city: null, shipping_zip: null, shipping_country_code: null },
  line_items: [{ lasyncro_line_item_id: `l-${ext}`, lasyncro_variant_id: 'v1', product_title: `Product ${ext}`, quantity: 1,
    image_url: 'https://img.test/p.png', sku: 'SKU', packed_quantity: packed ? 1 : 0, packable_quantity: 1, pack_scanned: packed,
    has_tracked_unit: true, lsu_outstanding_quantity: packed ? 0 : 1, generic_remaining_quantity: 0 }],
});

const STUBS = ['onReceiveSessionEnter', 'onCreateReceiveJob', 'onFetchReceiveJob', 'onClaimReceiveJob', 'onInspectReceiveLine',
  'onPersistReceiveLineProgress', 'onReportReceiveException', 'onCloseReceiveJob', 'onPrintUnitLabels', 'onConfirmUnitLabelsPrinted',
  'onClaimBatch', 'onFetchLineItems', 'onResolveBarcode', 'onConfirmScan', 'onReportException', 'onCreateProblemTask', 'onPickComplete',
  'onClaimPack', 'onConfirmPackScan', 'onReportPackException', 'onPrintLabel', 'onPackComplete', 'onConfirmShipment', 'onRaisePackDecision',
  'onPollPackDecision', 'onRefresh', 'onFetchCountingPreview', 'onFetchCountingAssignees', 'onCreateCountingTask', 'onFetchCountingLines',
  'onFetchCountingFindings', 'onCreateCountingFinding', 'onClaimCountingTask', 'onReassignCountingTask', 'onRecordCountingLine',
  'onSkipCountingLine', 'onCloseCountingTask', 'onReceiveSessionFocusChange', 'onSessionExit', 'onPackOrderEnter', 'onPackSessionEnter'];

function setup(over: Record<string, unknown> = {}) {
  const props: Record<string, unknown> = {
    data: { batches: [{ pick_batch_id: BATCH, status: 'pick_complete', total_line_items: 2, total_units: 2, units_picked: 2 }] },
    isLoading: false, isError: false, currentUserId: 7, openReceiveJobs: [], isOnline: true, queuedCount: 0,
    stowTasks: [], recountLocked: false, recountTasks: [], pendingPackBatchId: BATCH, labelPurchasingEnabled: false,
    onFetchPackQueue: jest.fn().mockResolvedValue([]), onFetchPackOrders: jest.fn().mockResolvedValue([]), onOpenPackOrder: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    ...over,
  };
  for (const k of STUBS) if (!(k in props)) props[k] = jest.fn();
  render(<WmsModuleFT2 {...(props as any)} />);
  return props as Record<string, jest.Mock>;
}
const entry = () => screen.getByPlaceholderText('Scan an item or invoice barcode to begin packing') as HTMLInputElement;
const scanEntry = async (value: string) => {
  await act(async () => { fireEvent.change(entry(), { target: { value } }); fireEvent.keyDown(entry(), { key: 'Enter' }); });
};

it('completion returns to a scanner-ready listening state; reprint stays; invalid scan stays ready; next LSU opens once', async () => {
  const p = setup({
    onPackFreeScan: jest.fn()
      .mockResolvedValueOnce(result('order-1', '8001', true))                       // single-unit: this scan packs it
      .mockResolvedValueOnce({ error: 'unknown_barcode', message: 'Barcode not recognised.' })
      .mockResolvedValueOnce(result('order-2', '8002', false)),
  });

  // 1. Initiating scan → order opened, packed by that scan, invoice once, then automatic exit.
  await scanEntry('LSU-8001');
  await waitFor(() => expect(screen.queryByTestId('pack-session-shell')).toBeNull());
  expect(p.onPackFreeScan).toHaveBeenCalledTimes(1);
  expect(p.onPackSessionEnter).toHaveBeenCalledTimes(1);
  expect(p.onPackSessionEnter).toHaveBeenCalledWith(BATCH);
  expect(p.onSessionExit).not.toHaveBeenCalled();
  expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
  expect(p.onPrintLabel).not.toHaveBeenCalled();                // labels external: no purchase
  expect(screen.queryByText('Product 8001')).toBeNull();        // details/progress cleared
  expect(screen.queryByTestId('pack-unit-progress')).toBeNull();
  const notice = screen.getByTestId('pack-completed-notice');
  expect(notice).toHaveTextContent('Order #8001 packed. Scan the next order.');
  await waitFor(() => expect(entry()).not.toBeDisabled());
  await waitFor(() => expect(entry()).toHaveFocus());

  // 2. Reprint access for the completed order is preserved (explicit reprint, exactly one request).
  await act(async () => { fireEvent.click(within(notice).getByRole('button', { name: 'Reprint invoice' })); });
  expect(p.onPrintInvoice).toHaveBeenCalledTimes(2);
  expect(p.onPrintInvoice).toHaveBeenLastCalledWith('order-1', { explicit: true });
  expect(notice).toHaveTextContent('Invoice requested.');

  // 3. Invalid scan: error shown, still listening, scanner ready, nothing opened.
  await scanEntry('NOPE-1');
  expect(await screen.findByText('Barcode not recognised.')).toBeInTheDocument();
  expect(screen.queryByTestId('pack-session-shell')).toBeNull();
  await waitFor(() => expect(entry()).not.toBeDisabled());
  expect(p.onPackFreeScan).toHaveBeenCalledTimes(2);

  // 4. Next eligible LSU opens its order, sent exactly once; the notice belongs to the previous order and clears.
  await scanEntry('LSU-8002');
  await waitFor(() => expect(screen.getByTestId('pack-session-shell')).toBeInTheDocument());
  expect(p.onPackFreeScan).toHaveBeenCalledTimes(3);
  // Next LSU opens unbound: no stale expected order or return job carried over.
  expect(p.onPackFreeScan).toHaveBeenLastCalledWith('LSU-8002', undefined, undefined);
  expect(within(screen.getByTestId('pack-session-shell')).getByText('#8002')).toBeInTheDocument();
  expect(screen.queryByTestId('pack-completed-notice')).toBeNull();
  expect(p.onPrintLabel).not.toHaveBeenCalled();
});

it('label purchasing: exactly one label request; the workspace clears only after it settles', async () => {
  let settle!: () => void;
  const p = setup({ labelPurchasingEnabled: true,
    onPrintLabel: jest.fn(() => new Promise<void>((r) => { settle = r; })),
    onPackFreeScan: jest.fn().mockResolvedValueOnce(result('order-1', '8001', true)) });
  await scanEntry('LSU-8001');
  await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId('pack-session-shell')).toBeInTheDocument();   // still busy: not cleared yet
  await act(async () => { settle(); });
  await waitFor(() => expect(screen.queryByTestId('pack-session-shell')).toBeNull());
  expect(screen.getByTestId('pack-completed-notice')).toHaveTextContent('Order #8001 packed.');
  await waitFor(() => expect(entry()).toHaveFocus());
  expect(p.onPrintLabel).toHaveBeenCalledTimes(1);
});

it('unresolved invoice warning is carried into the listening state with Packed orders access', async () => {
  const p = setup({ onPrintInvoice: jest.fn().mockRejectedValueOnce(new Error('popup blocked')).mockResolvedValue({ status: 'opened' }),
    onFetchPackedOrders: jest.fn().mockResolvedValue([]),
    onPackFreeScan: jest.fn().mockResolvedValueOnce(result('order-1', '8001', true)) });
  await scanEntry('LSU-8001');
  await waitFor(() => expect(screen.queryByTestId('pack-session-shell')).toBeNull());
  expect(screen.getByTestId('pack-carried-warning')).toHaveTextContent(/Order #8001: Invoice not delivered/);
  expect(screen.getByTestId('pack-carried-packed-orders')).toBeInTheDocument();
  expect(within(screen.getByTestId('pack-completed-notice')).getByRole('button', { name: 'Reprint invoice' })).toBeInTheDocument();
  await waitFor(() => expect(entry()).not.toBeDisabled());
  expect(p.onPackFreeScan).toHaveBeenCalledTimes(1);
});
