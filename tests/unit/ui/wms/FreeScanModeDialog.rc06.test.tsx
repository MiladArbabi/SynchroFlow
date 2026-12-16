import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import FreeScanExecutionView, { type FreeScanExecution } from '../../../../modules/wms/src/ui/components/FreeScanExecutionView';
import { readPendingProblemBin, savePendingProblemBin } from '../../../../modules/wms/src/ui/problemBinPendingRecovery';

const scope = { shopId: 7, userId: 9 };
const pending = { version: 1 as const, ...scope, context: 'free_scan' as const, body: {
  device_event_id: '12345678-1234-4234-8234-123456789abc', lasyncro_unit_id: 'LSU-a',
  problem_bin_location: 'PROBLEM', quarantine_reason: 'damaged' as const,
} };
function props(overrides: Record<string, unknown> = {}) {
  return {
    data: { batches: [] }, isLoading: false, isError: false, currentUserId: 9,
    stowTasks: [], openReceiveJobs: [], recountTasks: [], recountTasksSettled: true,
    readyToPackOrders: [], operationsShell: 'management', canManageRecount: true,
    recountLocked: false, onRefresh: jest.fn(), onSessionExit: jest.fn(),
    onClaimStowTask: jest.fn(), onConfirmStow: jest.fn(), onClaimBatch: jest.fn(),
    onScanInfoLookup: jest.fn().mockResolvedValue({ status: 'found', matches: [{kind:'location', location_code:'BIN-1', contents:[{variant_id:'v',product_name:'Widget',variant:null,sku:'SKU',barcode:null,image_url:null,stock:{state:'positive',quantity:2,locations:[{location_code:'BIN-1',quantity:2}]}}]}] }),
    onFetchCountingPreview: jest.fn().mockResolvedValue([]), onFetchCountingAssignees: jest.fn().mockResolvedValue([]),
    onRecountUpgrade: jest.fn(), onResolveProblemBin: jest.fn().mockResolvedValue({ location_code: 'PROBLEM' }),
    onQuarantineProblemBin: jest.fn(), problemBinEnabled: true,
    problemBinRecovery: { scopeKey: '7:9', writesEnabled: true, read: () => readPendingProblemBin(scope), submit: jest.fn(), check: jest.fn() },
    ...overrides,
  } as any;
}
function openLauncher() {
  const trigger = screen.getByRole('button', { name: 'Free Scan' });
  fireEvent.click(trigger);
  return screen.getByRole('dialog', { name: 'Free Scan' });
}
beforeEach(() => localStorage.clear());
// L1.3 FS-D36/D41 — Warehouse-local entry requests the shared execution host,
// which renders the canonical flow over the mounted Operations screen.
function Hosted(p: any) {
  const [execution, setExecution] = React.useState<FreeScanExecution | null>(null);
  return <>
    <WmsModuleFT2 {...p} externalExecutionActive={execution !== null}
      onStartFreeScanExecution={(kind: 'free_stow' | 'problem_bin') => setExecution({ id: `${kind}-1`, kind })} />
    {execution && <FreeScanExecutionView execution={execution} onExit={() => setExecution(null)}
      freeStowRecovery={p.freeStowRecovery}
      problemBinRecovery={p.problemBinRecovery} onResolveProblemBin={p.onResolveProblemBin} />}
  </>;
}
const quickScan = () => screen.getByPlaceholderText('Scan an item or invoice barcode');

test('one dashboard entry opens exactly four ordered modes without placeholders', () => {
  render(<WmsModuleFT2 {...props()} />);
  expect(screen.getAllByRole('button', { name: 'Free Scan' })).toHaveLength(1);
  // Integration: Pack's read-only Quick Scan is retained on the dashboard; it is the only textbox.
  expect(screen.getAllByRole('textbox')).toEqual([quickScan()]);
  expect(screen.queryByRole('button', { name: /Problem Bin|Reconcile inventory/i })).not.toBeInTheDocument();
  const dialog = openLauncher();
  const tiles = within(dialog).getByRole('list', { name: 'Free Scan modes' });
  expect(within(tiles).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Free Stow', 'Register into Problem Bin', 'Reconcile Inventory', 'Scan Info']);
  expect(within(tiles).queryByText('Reserved')).not.toBeInTheDocument();
  expect(within(tiles).getAllByRole('listitem')).toHaveLength(4);
});

test('unavailable Free Stow never invokes assigned-task callbacks', () => {
  const p = props(); render(<WmsModuleFT2 {...p} />); openLauncher();
  const tile = screen.getByRole('button', { name: 'Free Stow' });
  expect(tile).toBeDisabled(); fireEvent.click(tile);
  expect(p.onClaimStowTask).not.toHaveBeenCalled(); expect(p.onConfirmStow).not.toHaveBeenCalled();
});

test('Scan Info handoff closes launcher, focuses scanner and uses only the existing read resolver', async () => {
  const p = props(); render(<WmsModuleFT2 {...p} />); openLauncher();
  fireEvent.click(screen.getByRole('button', { name: 'Scan Info' }));
  expect(screen.queryByRole('dialog', { name: 'Free Scan' })).not.toBeInTheDocument();
  const dialog = screen.getByRole('dialog', { name: 'Scan Info' });
  const input = within(dialog).getByRole('textbox');
  await waitFor(() => expect(input).toHaveFocus());
  fireEvent.change(input, { target: { value: 'BIN-1' } }); fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByText('Recorded location: BIN-1')).toBeInTheDocument();
  expect(screen.getByText('Widget')).toBeInTheDocument();
  expect(p.onScanInfoLookup).toHaveBeenCalledWith('BIN-1');
  expect(p.onConfirmStow).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Free Scan' })).toHaveFocus());
  // Scan Info's scanner is gone; only the retained Quick Scan remains, and it did not take focus.
  expect(screen.getAllByRole('textbox')).toEqual([quickScan()]);
  expect(quickScan()).not.toHaveFocus();
});

test('Reconcile Inventory closes launcher before existing management setup opens', async () => {
  const p = props(); render(<WmsModuleFT2 {...p} />); openLauncher();
  fireEvent.click(screen.getByRole('button', { name: 'Reconcile Inventory' }));
  expect(screen.queryByRole('dialog', { name: 'Free Scan' })).not.toBeInTheDocument();
  expect(await screen.findByRole('dialog', { name: /Reconcile inventory/i })).toBeInTheDocument();
  expect(p.onFetchCountingPreview).toHaveBeenCalledTimes(1);
  expect(p.onFetchCountingAssignees).toHaveBeenCalledTimes(1);
});

test('operator keeps all named tiles but cannot enter management reconciliation', () => {
  const p = props({ operationsShell: 'operator', canManageRecount: false });
  render(<WmsModuleFT2 {...p} />); openLauncher();
  expect(screen.getByRole('button', { name: 'Reconcile Inventory' })).toBeDisabled();
  expect(p.onFetchCountingPreview).not.toHaveBeenCalled();
});

test('existing locked reconciliation routes to its existing upgrade callback only', () => {
  const p = props({ recountLocked: true }); render(<WmsModuleFT2 {...p} />); openLauncher();
  fireEvent.click(screen.getByRole('button', { name: 'Reconcile Inventory' }));
  expect(p.onRecountUpgrade).toHaveBeenCalledTimes(1);
  expect(p.onFetchCountingPreview).not.toHaveBeenCalled();
});

test('flag OFF disables new reporting without hiding the named mode', () => {
  const p = props({ problemBinEnabled: false });
  p.problemBinRecovery.writesEnabled = false;
  render(<WmsModuleFT2 {...p} />); openLauncher();
  expect(screen.getByRole('button', { name: 'Register into Problem Bin' })).toBeDisabled();
  expect(p.problemBinRecovery.submit).not.toHaveBeenCalled();
});

test('pending reporting stays discoverable with flag OFF and survives close, exit and remount', async () => {
  savePendingProblemBin(pending);
  const p = props({ problemBinEnabled: false });
  p.problemBinRecovery.writesEnabled = false;
  p.problemBinRecovery.check.mockRejectedValue(new Error('Still unresolved'));
  const view = render(<Hosted {...p} />);
  let dialog = openLauncher(); expect(within(dialog).getByText('Confirmation pending')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(readPendingProblemBin(scope)).toEqual(pending);
  dialog = openLauncher(); fireEvent.click(within(dialog).getByRole('button', { name: 'Register into Problem Bin' }));
  expect(screen.queryByRole('dialog', { name: 'Free Scan' })).not.toBeInTheDocument();
  expect(await screen.findByRole('heading', { name: 'Register into Problem Bin' })).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check again' })); await screen.findByText('Still unresolved');
  fireEvent.click(screen.getByRole('button', { name: 'Exit Problem Bin' }));
  expect(readPendingProblemBin(scope)).toEqual(pending); view.unmount();
  render(<Hosted {...p} />); openLauncher();
  expect(screen.getByRole('button', { name: 'Register into Problem Bin' })).not.toBeDisabled();
  expect(p.problemBinRecovery.submit).not.toHaveBeenCalled(); expect(p.onQuarantineProblemBin).not.toHaveBeenCalled();
});

test('closing launcher restores trigger focus; scanner is absent while choosing a mode', async () => {
  render(<WmsModuleFT2 {...props()} />); const dialog = openLauncher();
  expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Free Scan' })).toHaveFocus());
});

test('Ops Console suspends the relocated scanner and restores only its prior focus ownership', async () => {
  const p = props(); const view = render(<WmsModuleFT2 {...p} />);
  openLauncher(); fireEvent.click(screen.getByRole('button', { name: 'Scan Info' }));
  const input = screen.getByRole('textbox'); await waitFor(() => expect(input).toHaveFocus());
  view.rerender(<WmsModuleFT2 {...p} isOpsConsoleOpen />);
  expect(input).toBeDisabled(); expect(input).not.toHaveFocus();
  view.rerender(<WmsModuleFT2 {...p} isOpsConsoleOpen={false} />);
  await waitFor(() => expect(input).toHaveFocus());
  const close = within(screen.getByRole('dialog', { name: 'Scan Info' })).getByRole('button', { name: 'Close' });
  close.focus();
  view.rerender(<WmsModuleFT2 {...p} isOpsConsoleOpen />);
  view.rerender(<WmsModuleFT2 {...p} isOpsConsoleOpen={false} />);
  await waitFor(() => expect(close).toHaveFocus());
});

test('ready Free Stow hands off to its dedicated scanner and preserves assigned callbacks', async () => {
 const recovery={scopeKey:'7:9',writesEnabled:true,read:()=>null,preview:jest.fn(),submit:jest.fn(),check:jest.fn()};
 const p=props({freeStowRecovery:recovery});render(<Hosted {...p}/>);openLauncher();
 expect(screen.getByText('Move stock between locations')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Free Stow'}));
 expect(screen.queryByRole('dialog',{name:'Free Scan'})).not.toBeInTheDocument();
 expect(await screen.findByRole('textbox',{name:'Scan current location'})).toHaveFocus();
 expect(p.onClaimStowTask).not.toHaveBeenCalled();expect(p.onConfirmStow).not.toHaveBeenCalled();
});

test('Problem Bin mode describes registration and collection',()=>{
 render(<WmsModuleFT2 {...props()}/>);const dialog=openLauncher();
 expect(within(dialog).getByText('Register or collect items at a Problem Bin.')).toBeInTheDocument();
 expect(within(dialog).queryByText('Scan an exact unit')).toBeNull();
});
