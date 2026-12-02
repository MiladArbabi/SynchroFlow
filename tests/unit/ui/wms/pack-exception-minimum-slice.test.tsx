import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const line = (id: string) => ({ lasyncro_line_item_id: id, lasyncro_variant_id: `variant-${id}`,
  product_title: `Product ${id}`, quantity: 2, packed_quantity: 0, packable_quantity: 2,
  image_url: null, sku: `SKU-${id}`, pack_scanned: false, has_tracked_unit: true });
const initial: PackFreeScanResult = { type: 'order_opened', pick_batch_id: 'batch',
  lasyncro_order_id: 'order', lasyncro_unit_id: null, order_complete: false,
  auto_claimed: false, has_carrier_label: false, variant: null, order: null,
  line_items: [line('a'), line('b')] };
beforeEach(() => sessionStorage.clear());
function setup(extra: Record<string, unknown> = {}) {
  const report = jest.fn().mockResolvedValue({ exception_cycle_id: 'cycle' });
  const print = jest.fn();
  const scan = jest.fn();
  render(<PackSessionPage initialFreeScanResult={initial} onPackFreeScan={scan}
    onPackCountConfirm={jest.fn()} onPrintInvoice={print} onPrintLabel={print}
    onCreateProblemTask={jest.fn()} onReportPackProblem={report} onComplete={jest.fn()} {...extra} />);
  fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
  return { report, print, scan };
}
it('requires explicit product selection and reports the selected line, never the first line by default', async () => {
  const { report } = setup();
  expect(screen.getByRole('button', { name: 'Report' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'b' } });
  fireEvent.change(screen.getByLabelText('Notes (optional)'), { target: { value: 'Second product missing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  await waitFor(() => expect(report).toHaveBeenCalledWith(initial.line_items[1], 'item_missing', 'Second product missing'));
});
it.each(['Product defect', 'Packaging defect'])('%s reports only the selected exact LSU through the cycle writer', async (classification) => {
  const { report, print, scan } = setup();
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: classification }));
  const unit = screen.getByLabelText('Defective unit LSU');
  fireEvent.change(unit, { target: { value: 'LSU-AFFECTED' } });
  expect(unit).toHaveValue('LSU-AFFECTED');
  expect(screen.getByRole('button', { name: 'Report' })).toBeEnabled();
  expect(screen.getByText(/Never register a missing unit/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'a' } });
  expect(unit).toHaveValue('');
  fireEvent.change(unit, { target: { value: 'LSU-AFFECTED' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  await waitFor(() => expect(report).toHaveBeenCalledWith(initial.line_items[0], classification === 'Product defect' ? 'product_defect' : 'packaging_defect', '', expect.objectContaining({ lasyncro_unit_id: 'LSU-AFFECTED', device_event_id: expect.any(String) })));
  expect(print).not.toHaveBeenCalled(); expect(scan).not.toHaveBeenCalled();
});

it('suspends ordinary scanning while the recovery dialog is open', () => {
  const { scan } = setup();
  const ordinary = screen.getByLabelText('Item barcode');
  expect(ordinary).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Product defect' }));
  fireEvent.change(screen.getByLabelText('Defective unit LSU'), { target: { value: 'LSU-DEFECT' } });
  fireEvent.keyDown(screen.getByLabelText('Defective unit LSU'), { key: 'Enter' });
  expect(scan).not.toHaveBeenCalled();
});
it('retains deferred placement and retries an uncertain confirmation with the same operation and evidence', async () => {
  const register = jest.fn().mockResolvedValueOnce({ preview: true, custody_version: 'v1', lasyncro_unit_id: 'LSU-DEFECT', problem_bin_location: 'PB' })
    .mockRejectedValueOnce(new Error('response lost')).mockResolvedValue({ preview: false, problem_bin_location: 'PB' });
  const { report } = setup({ onRegisterOutbound: register });
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Product defect' }));
  fireEvent.change(screen.getByLabelText('Defective unit LSU'), { target: { value: 'LSU-DEFECT' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  await screen.findByLabelText('Problem Bin location');
  fireEvent.click(screen.getByRole('button', { name: 'Later' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Report a problem' }));
  expect(screen.getByLabelText('Problem Bin location')).toBeInTheDocument();
  expect(report).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('Problem Bin location'), { target: { value: 'PB' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check Problem Bin' }));
  await screen.findByRole('button', { name: 'Confirm registration' });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm registration' }));
  await screen.findByText('response lost');
  const frozen = register.mock.calls[1][0];
  fireEvent.click(screen.getByRole('button', { name: 'Confirm registration' }));
  await waitFor(() => expect(register).toHaveBeenCalledTimes(3));
  expect(register.mock.calls[2][0]).toEqual(frozen);
  expect(frozen).toMatchObject({ order_id: 'order', batch_id: 'batch', cycle_id: 'cycle', custody_version: 'v1', confirm: true });
});
it('does not describe an unsupported missing report as recovery', async () => {
  setup();
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  expect(await screen.findByText(/No recovery cycle was started/)).toBeInTheDocument();
});
it('links a recorded shortage using its source identity', async () => {
  const withShortage = { ...initial, line_items: [{ ...line('a'), open_shortages: [{ source_exception_id: 'source', exception_type: 'short_pick', deficit: 1 }] }] };
  const { report } = setup({ initialFreeScanResult: withShortage });
  fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'a' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  await waitFor(() => expect(report).toHaveBeenCalledWith(withShortage.line_items[0], 'short_pick', '', expect.objectContaining({ source_exception_id: 'source' })));
});

// SF-PACK-INTEGRATION-ALIGNMENT-001 — server-authoritative registration recovery (readRecovery wired).
describe('registration recovery from the server', () => {
  const rrLine = { lasyncro_line_item_id: 'line', lasyncro_variant_id: 'v', product_title: 'P', quantity: 2, packed_quantity: 0,
    packable_quantity: 2, image_url: null, sku: 'S', pack_scanned: false, has_tracked_unit: true };
  const rrSession = { id: 'sess', operator_id: 7, generation: 3, custody_ack_required: false };
  const rrInitial: any = { type: 'order_opened', pick_batch_id: 'batch', lasyncro_order_id: 'order', lasyncro_unit_id: null,
    order_complete: false, auto_claimed: false, has_carrier_label: false, variant: null, order: null, line_items: [rrLine],
    pack_session: rrSession, exception_cycle_id: 'cycle' };
  const row = (unit: string, state: string, receipt: any = null) => ({ source_exception_id: 'src-' + unit,
    lasyncro_line_item_id: 'line', exception_type: 'product_defect', lasyncro_unit_id: unit, registration_state: state, receipt });
  const rec = (over: any = {}) => ({ shop_id: 1, pick_batch_id: 'batch', lasyncro_order_id: 'order', operator_id: 7,
    pack_session_id: 'sess', session_generation: 3, pack_verification_epoch: 'cycle', exception_cycle_id: 'cycle',
    cycle_state: 'open', pack_gate: 'blocked',
    reports: [row('LSU-A', 'registered', { operation_id: 'server-op', problem_bin_location: 'PB-1' }), row('LSU-B', 'not_registered')], ...over });
  const key = (s = rrSession, shop = 1) => ['pack-exception-v2', shop, s.operator_id, 'batch', 'order', s.id, s.generation].join(':');
  const writes = () => ({ onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(), onPrintInvoice: jest.fn(), onPrintLabel: jest.fn(),
    onCreateProblemTask: jest.fn(), onReportPackProblem: jest.fn(), onComplete: jest.fn(), onRegisterOutbound: jest.fn() });
  const mount = (read: jest.Mock, extra: any = {}) => {
    const w = writes();
    render(<PackSessionPage initialFreeScanResult={rrInitial} shopId={1} readRecovery={read} {...w} {...extra} />);
    return w;
  };
  const preview = { preview: true, custody_version: 'v1', problem_bin_location: 'PB-1' };
  const draft = (unit: string, extra: any = {}) => sessionStorage.setItem(key(), JSON.stringify({ type: 'product_defect',
    lineId: 'line', unitId: unit, operationId: 'op', binStep: { lsu: unit, cycleId: 'cycle' }, binScan: 'PB-1',
    binPreview: preview, submitted: null, ...extra }));
  const frozen = (unit: string, op: string) => ({ batch_id: 'batch', order_id: 'order', cycle_id: 'cycle', pack_session_id: 'sess',
    lasyncro_unit_id: unit, problem_bin_location: 'PB-1', custody_version: 'v1', confirm: true, operation_id: op });

  it('C4/C6/C7/C12: empty storage recovers registered and unregistered items solely from GET; registered hides controls; no writes', async () => {
    const read = jest.fn().mockResolvedValue(rec());
    const w = mount(read);
    await screen.findByText(/Item registered in PB-1/);
    expect(read).toHaveBeenCalledWith('batch', 'order', 'sess', undefined);
    expect(screen.getAllByRole('button', { name: 'Continue registration' })).toHaveLength(1);
    expect(screen.getByText(/LSU-A/).textContent).not.toMatch(/Continue/);
    for (const fn of Object.values(w)) expect(fn).not.toHaveBeenCalled();
  });

  it('C6: a matching receipt with a different operation id discards the local draft and offers no confirm', async () => {
    draft('LSU-A', { operationId: 'local-op', submitted: frozen('LSU-A', 'local-op') });
    const w = mount(jest.fn().mockResolvedValue(rec()));
    await screen.findByText(/Item registered in PB-1/);
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(key()) ?? 'null'))
      .toMatchObject({ binStep: null, submitted: null, binPreview: null }));
    expect(JSON.parse(sessionStorage.getItem(key())!).operationId).not.toBe('local-op');
    expect(screen.queryByRole('button', { name: 'Confirm registration' })).toBeNull();
    expect(w.onRegisterOutbound).not.toHaveBeenCalled();
  });

  it('C3: an uncertain send reads first, then re-sends the identical frozen payload', async () => {
    const submitted = frozen('LSU-B', 'frozen-op');
    draft('LSU-B', { operationId: 'frozen-op', submitted });
    const order: string[] = [];
    const read = jest.fn(async () => { order.push('read'); return rec(); });
    const register = jest.fn(async () => { order.push('confirm'); return { preview: false, problem_bin_location: 'PB-1' }; });
    mount(read, { onRegisterOutbound: register });
    fireEvent.click(await screen.findByRole('button', { name: 'Continue registration' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm registration' }));
    await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    expect(register.mock.calls[0][0]).toEqual(submitted);
    expect(order[0]).toBe('read');
  });

  it('C3: a retained preview without a send resumes but must be revalidated', async () => {
    draft('LSU-B');
    mount(jest.fn().mockResolvedValue(rec()));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue registration' }));
    expect(screen.queryByRole('button', { name: 'Confirm registration' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check Problem Bin' })).toBeInTheDocument();
  });

  it('C2: a lost confirmation response reconciles from GET with zero additional confirmations', async () => {
    draft('LSU-B', { operationId: 'op-1', submitted: frozen('LSU-B', 'op-1') });
    const read = jest.fn().mockResolvedValueOnce(rec())
      .mockResolvedValue(rec({ reports: [row('LSU-A', 'registered', { operation_id: 'server-op', problem_bin_location: 'PB-1' }),
        row('LSU-B', 'registered', { operation_id: 'op-1', problem_bin_location: 'PB-1' })] }));
    const register = jest.fn().mockRejectedValue(new Error('response lost'));
    mount(read, { onRegisterOutbound: register });
    fireEvent.click(await screen.findByRole('button', { name: 'Continue registration' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm registration' }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText(/Item registered in PB-1/)).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Confirm registration' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue registration' })).toBeNull();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('C5/C8: another session or account cannot restore the draft; mismatched recovery identity is refused', async () => {
    draft('LSU-B');
    for (const [s, shop] of [[{ ...rrSession, id: 'sess2', operator_id: 9 }, 1], [rrSession, 2]] as const) {
      const { unmount } = render(<PackSessionPage initialFreeScanResult={{ ...rrInitial, pack_session: s }} shopId={shop}
        readRecovery={jest.fn().mockResolvedValue(rec())} {...writes()} />);
      await screen.findByRole('button', { name: 'Check registration' });
      expect(screen.queryByText(/Item registered/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Continue registration' })).toBeNull();
      unmount();
    }
    expect(JSON.parse(sessionStorage.getItem(key())!).unitId).toBe('LSU-B');
  });

  it('C7: a recovery response for another batch or order is rejected', async () => {
    for (const over of [{ pick_batch_id: 'other-batch' }, { lasyncro_order_id: 'other-order' }]) {
      draft('LSU-B');
      const w = writes();
      const { unmount } = render(<PackSessionPage initialFreeScanResult={rrInitial} shopId={1}
        readRecovery={jest.fn().mockResolvedValue(rec(over))} {...w} />);
      await screen.findByRole('button', { name: 'Check registration' });
      expect(screen.queryByText(/Item registered/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Continue registration' })).toBeNull();
      expect(w.onRegisterOutbound).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('C10: resolved, fresh-verification and newer active cycle each refuse a stale draft', async () => {
    for (const r of [rec({ cycle_state: 'resolved', pack_gate: 'fresh_verification_allowed' }),
                     rec({ cycle_state: 'none', exception_cycle_id: null, pack_gate: 'fresh_verification_allowed', reports: [] }),
                     rec({ exception_cycle_id: 'newer', pack_verification_epoch: 'newer' })]) {
      draft('LSU-B');
      const w = writes();
      const { unmount } = render(<PackSessionPage initialFreeScanResult={rrInitial} shopId={1} readRecovery={jest.fn().mockResolvedValue(r)} {...w} />);
      await waitFor(() => expect(JSON.parse(sessionStorage.getItem(key()) ?? 'null')).toMatchObject({ binStep: null, submitted: null }));
      expect(screen.queryByRole('button', { name: 'Confirm registration' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Check Problem Bin' })).toBeNull();
      expect(w.onRegisterOutbound).not.toHaveBeenCalled();
      unmount();
    }
  });
});
