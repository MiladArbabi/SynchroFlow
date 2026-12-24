/**
 * SF-PACK-INTEGRATION-F04 G1 — a session-free Pack scan (listening state / continuous next-order scan)
 * whose response is lost. The server may have committed it (session started, unit verified, or — for a
 * single-unit order — the order packed). No read-only API maps an LSU to its order, so:
 *   - scanning pauses; the uncertain scan is NEVER replayed
 *   - on recovery the authoritative Pack queue is re-read (read-only) and the picker reloaded
 *   - no order is opened automatically (not even the operator's own in-progress order)
 *   - an actionable warning with Packed orders + Reprint stays visible, also inside the next order
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const BATCH = 'batch-f04-0001';
const lost = () => Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
const http = (status: number, data: Record<string, unknown>) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data } });
const QUEUE = [
  { pick_batch_id: BATCH, lasyncro_order_id: 'order-own', external_order_id: '7001', external_order_name: '7001', session_operator_id: 7, session_id: 's-own', warehouse_status: 'packing' },
  { pick_batch_id: BATCH, lasyncro_order_id: 'order-other', external_order_id: '7002', external_order_name: '7002', session_operator_id: null, session_id: null, warehouse_status: 'picked' },
];
const unitResolved = (orderId: string, ext: string) => ({
  type: 'unit_resolved', pick_batch_id: BATCH, lasyncro_unit_id: 'LSU-A2', lasyncro_order_id: orderId, order_complete: false, order_packed: false,
  auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null, pack_session: null,
  order: { lasyncro_order_id: orderId, external_order_id: ext, external_order_name: ext, wms_barcode: null, total_price: 1, currency: 'EUR', shipping_name: null,
    shipping_address1: null, shipping_city: null, shipping_zip: null, shipping_country_code: null },
  line_items: [{ lasyncro_line_item_id: 'l1', lasyncro_variant_id: 'v1', product_title: 'Mug', quantity: 2, image_url: null, sku: 'M',
    packed_quantity: 2, packable_quantity: 2, pack_scanned: true, has_tracked_unit: true, lsu_outstanding_quantity: 0, generic_remaining_quantity: 0 }],
});

const STUBS = ['onReceiveSessionEnter', 'onCreateReceiveJob', 'onFetchReceiveJob', 'onClaimReceiveJob', 'onInspectReceiveLine',
  'onPersistReceiveLineProgress', 'onReportReceiveException', 'onCloseReceiveJob', 'onPrintUnitLabels', 'onConfirmUnitLabelsPrinted',
  'onClaimBatch', 'onFetchLineItems', 'onResolveBarcode', 'onConfirmScan', 'onReportException', 'onCreateProblemTask', 'onPickComplete',
  'onClaimPack', 'onConfirmPackScan', 'onReportPackException', 'onPrintLabel', 'onPackComplete', 'onConfirmShipment', 'onRaisePackDecision',
  'onPollPackDecision', 'onRefresh', 'onFetchCountingPreview', 'onFetchCountingAssignees', 'onCreateCountingTask', 'onFetchCountingLines',
  'onFetchCountingFindings', 'onCreateCountingFinding', 'onClaimCountingTask', 'onReassignCountingTask', 'onRecordCountingLine',
  'onSkipCountingLine', 'onCloseCountingTask', 'onReceiveSessionFocusChange', 'onSessionExit', 'onPackOrderEnter'];

function setup(over: Record<string, unknown> = {}) {
  const props: Record<string, unknown> = {
    data: { batches: [{ pick_batch_id: BATCH, status: 'pick_complete', total_line_items: 2, total_units: 4, units_picked: 4 }] },
    isLoading: false, isError: false, currentUserId: 7, openReceiveJobs: [], isOnline: true, queuedCount: 0,
    stowTasks: [], recountLocked: false, recountTasks: [], pendingPackBatchId: BATCH, labelPurchasingEnabled: false,
    onPackFreeScan: jest.fn(),
    onFetchPackQueue: jest.fn().mockResolvedValue(QUEUE),
    onFetchPackOrders: jest.fn().mockResolvedValue([]),
    onOpenPackOrder: jest.fn(),
    onFetchPackedOrders: jest.fn().mockResolvedValue([{ lasyncro_order_id: 'order-packed', external_order_id: '7003', external_order_name: '7003', packed_at: '2026-12-01T10:00:00Z' }]),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    ...over,
  };
  for (const k of STUBS) if (!(k in props)) props[k] = jest.fn();
  const view = render(<WmsModuleFT2 {...(props as any)} />);
  return { props, view };
}
const entry = () => screen.getByPlaceholderText(/^(Scan an item or invoice barcode to begin packing|Scanning paused — reconnecting…)$/) as HTMLInputElement;
const scan = async (value: string) => {
  await act(async () => { fireEvent.change(entry(), { target: { value } }); fireEvent.keyDown(entry(), { key: 'Enter' }); });
};

it('lost response (single-unit or multi-unit alike): no replay, read-only reconciliation, warning + Packed orders, nothing opened', async () => {
  const { props } = setup({ onPackFreeScan: jest.fn().mockRejectedValueOnce(lost()) });
  await scan('LSU-B1');
  const warning = await screen.findByTestId('pack-carried-warning');
  expect(warning).toHaveTextContent('Order of item LSU-B1: The scan may have been recorded, but its reply was lost.');
  expect(warning).toHaveTextContent(/its invoice was not printed/);
  expect(props.onPackFreeScan).toHaveBeenCalledTimes(1);          // never replayed
  expect(props.onFetchPackQueue).toHaveBeenCalled();              // authoritative re-read
  expect(props.onOpenPackOrder).not.toHaveBeenCalled();           // not even the operator's own in-progress order
  expect(props.onPrintInvoice).not.toHaveBeenCalled();            // no blind invoice
  expect(screen.queryByTestId('pack-session-shell')).toBeNull();
  expect(screen.queryByTestId('pack-entry-uncertain')).toBeNull();
  await waitFor(() => expect(entry()).not.toBeDisabled());        // scanning resumes after reconciliation

  // Packed orders + explicit Reprint are one click away.
  const packed = screen.getByTestId('pack-carried-packed-orders');
  fireEvent.click(within(packed).getByRole('button', { name: 'Packed orders · Reprint invoice' }));
  const reprint = await screen.findByRole('button', { name: 'Reprint invoice for Order 7003' });
  await act(async () => { fireEvent.click(reprint); });
  expect(props.onPrintInvoice).toHaveBeenCalledTimes(1);
  expect(props.onPrintInvoice).toHaveBeenCalledWith('order-packed', { explicit: true });
});

it('scanning is paused while the reconciliation is in flight or connectivity is unavailable', async () => {
  let release!: (v: unknown) => void;
  const { props, view } = setup({ onPackFreeScan: jest.fn().mockRejectedValueOnce(lost()),
    onFetchPackQueue: jest.fn(() => new Promise((r) => { release = r; })) });
  await scan('LSU-A1');
  expect(await screen.findByTestId('pack-entry-uncertain')).toHaveTextContent('Checking what was recorded for LSU-A1');
  expect(entry()).toBeDisabled();
  expect(entry()).toHaveAttribute('placeholder', 'Scanning paused — reconnecting…');
  await act(async () => { release(QUEUE); });
  await waitFor(() => expect(entry()).not.toBeDisabled());
  view.rerender(<WmsModuleFT2 {...(props as any)} isOnline={false} />);
  expect(entry()).toBeDisabled(); // offline: paused
  view.rerender(<WmsModuleFT2 {...(props as any)} isOnline />);
  expect(entry()).not.toBeDisabled();
});

it('reconciliation that cannot reach the server keeps scanning paused with an explicit "Check again"', async () => {
  let down = false; // the picker also reads the queue on mount; the server becomes unreachable only afterwards
  const queue = jest.fn(async () => { if (down) throw lost(); return QUEUE; });
  const { props } = setup({ onPackFreeScan: jest.fn().mockRejectedValueOnce(lost()), onFetchPackQueue: queue });
  await waitFor(() => expect(queue).toHaveBeenCalled());
  down = true;
  await scan('LSU-A1');
  const status = await screen.findByText(/Could not reach SynchroFlow to check LSU-A1/);
  expect(entry()).toBeDisabled();
  expect(screen.queryByTestId('pack-carried-warning')).toBeNull();
  down = false;
  await act(async () => { fireEvent.click(within(status.closest('[data-testid="pack-entry-uncertain"]') as HTMLElement).getByRole('button', { name: 'Check again' })); });
  await screen.findByTestId('pack-carried-warning');
  expect(props.onPackFreeScan).toHaveBeenCalledTimes(1);
  expect(props.onOpenPackOrder).not.toHaveBeenCalled();
});

it('multi-unit: re-scanning the committed LSU gets actionable guidance; the next unit opens its order exactly once and the warning stays', async () => {
  const free = jest.fn()
    .mockRejectedValueOnce(lost())                                                        // LSU-A1: committed, reply lost
    .mockRejectedValueOnce(http(409, { error: 'already_packed', message: 'Unit is already packed' })) // LSU-A1 again
    .mockResolvedValueOnce(unitResolved('order-own', '7001'));                            // LSU-A2 opens its order
  const { props } = setup({ onPackFreeScan: free });
  await scan('LSU-A1');
  await screen.findByTestId('pack-carried-warning');
  await waitFor(() => expect(entry()).not.toBeDisabled());
  await scan('LSU-A1');
  expect(await screen.findByText(/LSU-A1 is already verified\. If its order is still open, resume it below/)).toBeInTheDocument();
  expect(screen.queryByText('Unit is already packed')).toBeNull();
  await scan('LSU-A2');
  expect(await screen.findByTestId('pack-session-shell')).toBeInTheDocument();
  expect(free).toHaveBeenCalledTimes(3);
  expect(free.mock.calls.map((c) => c[0])).toEqual(['LSU-A1', 'LSU-A1', 'LSU-A2']);
  expect(screen.getByTestId('pack-carried-warning')).toHaveTextContent('Order of item LSU-A1');
  expect(props.onOpenPackOrder).not.toHaveBeenCalled();
});

it('ordinary refusals keep their existing immediate message (no pause)', async () => {
  setup({ onPackFreeScan: jest.fn().mockRejectedValueOnce(http(404, { error: 'unit_not_found', message: 'Unit not found' })) });
  await scan('LSU-ZZ');
  expect(await screen.findByText('Unit not found')).toBeInTheDocument();
  expect(screen.queryByTestId('pack-entry-uncertain')).toBeNull();
  expect(entry()).not.toBeDisabled();
});
