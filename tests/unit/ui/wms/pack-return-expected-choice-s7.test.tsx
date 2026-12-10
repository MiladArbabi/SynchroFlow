/**
 * SF-SHIP-S7-RETURNS-CASCADE-001 RC05 — several packages of one order are expected back from the carrier.
 * The scan must ask which package the operator is holding and continue from their answer:
 *   - no return session opens on the ambiguous reply (the server resolved no package)
 *   - one prompt lists the packages by number
 *   - choosing one re-sends the SAME scanned value with that return job and opens its session
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const BATCH = 'batch-s7-0001';
const QUEUE = [
  { pick_batch_id: BATCH, lasyncro_order_id: 'order-s7', external_order_id: '8001', session_operator_id: null, session_id: null, warehouse_status: 'shipped' },
];

const AMBIGUOUS = {
  type: 'return', lasyncro_order_id: 'order-s7', returnJobId: null, status: 'expected', isNew: false, claimedByOther: false,
  ambiguous: true,
  candidates: [
    { returnJobId: 'rj-package-1', parcelSequence: 1 },
    { returnJobId: 'rj-package-2', parcelSequence: 2 },
  ],
};
const RESOLVED = {
  type: 'return', lasyncro_order_id: 'order-s7', returnJobId: 'rj-package-2', status: 'in_progress', isNew: false, claimedByOther: false,
};
const JOB = {
  return_job_id: 'rj-package-2', origin: 'undelivered_return', status: 'in_progress', external_order_id: '8001',
  total_refund_amount: '0.00', created_at: '2026-12-01T10:00:00Z', lines: [],
};

const STUBS = ['onReceiveSessionEnter', 'onCreateReceiveJob', 'onFetchReceiveJob', 'onClaimReceiveJob', 'onInspectReceiveLine',
  'onPersistReceiveLineProgress', 'onReportReceiveException', 'onCloseReceiveJob', 'onPrintUnitLabels', 'onConfirmUnitLabelsPrinted',
  'onClaimBatch', 'onFetchLineItems', 'onResolveBarcode', 'onConfirmScan', 'onReportException', 'onCreateProblemTask', 'onPickComplete',
  'onClaimPack', 'onConfirmPackScan', 'onReportPackException', 'onPrintLabel', 'onPackComplete', 'onConfirmShipment', 'onRaisePackDecision',
  'onPollPackDecision', 'onRefresh', 'onFetchCountingPreview', 'onFetchCountingAssignees', 'onCreateCountingTask', 'onFetchCountingLines',
  'onFetchCountingFindings', 'onCreateCountingFinding', 'onClaimCountingTask', 'onReassignCountingTask', 'onRecordCountingLine',
  'onSkipCountingLine', 'onCloseCountingTask', 'onReceiveSessionFocusChange', 'onSessionExit', 'onPackOrderEnter',
  'onAddReturnLine', 'onProcessReturnLine', 'onCompleteReturnJob'];

function setup(over: Record<string, unknown> = {}) {
  const props: Record<string, unknown> = {
    data: { batches: [{ pick_batch_id: BATCH, status: 'pick_complete', total_line_items: 1, total_units: 1, units_picked: 1 }] },
    isLoading: false, isError: false, currentUserId: 7, openReceiveJobs: [], isOnline: true, queuedCount: 0,
    stowTasks: [], recountLocked: false, recountTasks: [], pendingPackBatchId: BATCH, labelPurchasingEnabled: false,
    onFetchPackQueue: jest.fn().mockResolvedValue(QUEUE),
    onFetchPackOrders: jest.fn().mockResolvedValue([]),
    onOpenPackOrder: jest.fn(),
    onFetchPackedOrders: jest.fn().mockResolvedValue([]),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    onFetchReturnJob: jest.fn().mockResolvedValue(JOB),
    ...over,
  };
  for (const k of STUBS) if (!(k in props)) props[k] = jest.fn();
  render(<WmsModuleFT2 {...(props as any)} />);
  return props;
}

const entry = () => screen.getByPlaceholderText(/^(Scan an item or invoice barcode to begin packing|Scanning paused — reconnecting…)$/) as HTMLInputElement;
const scan = async (value: string) => {
  await act(async () => { fireEvent.change(entry(), { target: { value } }); fireEvent.keyDown(entry(), { key: 'Enter' }); });
};

it('RC05 asks which package came back, then continues the same scan with the operator choice', async () => {
  const onPackFreeScan = jest.fn()
    .mockResolvedValueOnce(AMBIGUOUS)
    .mockResolvedValueOnce(RESOLVED);
  const props = setup({ onPackFreeScan });

  await scan('LSU-R1');

  // One prompt, both packages named, and no session opened for an unresolved package.
  const choice = await screen.findByTestId('return-package-choice');
  expect(choice).toHaveTextContent('This order has more than one package coming back. Which package are you holding?');
  expect(screen.getByTestId('return-package-choice-rj-package-1')).toHaveTextContent('Package 1');
  expect(screen.getByTestId('return-package-choice-rj-package-2')).toHaveTextContent('Package 2');
  expect(props.onFetchReturnJob).not.toHaveBeenCalled();
  expect(onPackFreeScan).toHaveBeenCalledTimes(1);
  expect(onPackFreeScan).toHaveBeenLastCalledWith('LSU-R1', undefined, undefined);

  await act(async () => { fireEvent.click(screen.getByTestId('return-package-choice-rj-package-2')); });

  // The SAME scanned value is sent again, now naming the chosen package, and its session opens.
  expect(onPackFreeScan).toHaveBeenCalledTimes(2);
  expect(onPackFreeScan).toHaveBeenLastCalledWith('LSU-R1', undefined, 'rj-package-2');
  expect(props.onFetchReturnJob).toHaveBeenCalledWith('rj-package-2');
  expect(screen.queryByTestId('return-package-choice')).toBeNull();
});
