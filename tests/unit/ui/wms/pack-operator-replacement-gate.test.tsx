import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@lasyncro/problem-center', () => {
  const actual = jest.requireActual('../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2');
  return { ...actual, ProblemCenterModuleFT2: actual.default };
});

import { axiosInstance } from 'api/axiosConfig';
import type { PackCycle } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';
import { packCycleDetailParts } from '../../../../apps/frontend/src/pages/problem-center/PackCycleDetail';
import { PackCycleStore, resolveDraftKey } from '../../../../apps/frontend/src/pages/problem-center/usePackCycleWorkspace';

const http = axiosInstance as unknown as { get: jest.Mock; post: jest.Mock };
const SCOPE = { shopId: 1, userId: 7 };

const ACQUIRED: PackCycle = {
  exception_cycle_id: '0c90838a-0aaf-4c8f-b93f-6eb238250b45', lasyncro_order_id: 'a89bbac4-f22b-4586-85da-c569320abb2e',
  external_order_id: '1796064603427162586', pick_batch_id: 'cd2ebfc5-ec2c-479f-93c0-6e93b1ffa040',
  raised_at: '2026-11-30T19:51:43Z', cancelled: false, claimed_problem_task_ids: ['e1e704c4-37b2-4fce-9e17-5be86759e986'],
  outbound_registrations: [{ registration_id: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', lasyncro_unit_id: 'LSU-992d44a0',
    problem_bin_location: 'CERT-PB-74314e', lasyncro_line_item_id: 'line-s3' }],
  recount_candidates: [],
  lines: [{ lasyncro_line_item_id: 'line-s3', exception_type: 'packaging_defect', product_title: 'SF-PICK-ASSIGN-01 line',
    variant_title: 'Default Title', sku: 'CWB-002', quantity: 2, source_exception_ids: ['fd93288c'], problem_task_ids: ['e1e704c4'],
    defect_units: ['LSU-992d44a0'], replacement_required: 1, replacement_acquired: 1 }],
};
const DEFECT: PackCycle = { ...ACQUIRED, exception_cycle_id: 'cycle-defect', lines: [{ ...ACQUIRED.lines[0], replacement_acquired: 0 }] };
const preview = { outcome: 'full', targets: [{ lineId: 'line-s3', approvedTarget: 2, remainingDeficit: 0 }],
  dispositions: [{ registrationId: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', disposition: 'damaged' }],
  acquisitions: [{ lineId: 'line-s3', kind: 'replacement_damaged', quantity: 1 }], managementRequired: true, missingLossEvidenceRequired: [] };
const discovery = { outstanding_quantity: 1, product: { title: 'K', sku: 'K-1', barcode: 'BAR-1' },
  open_sources: [{ source_exception_id: 'src-d', exception_type: 'packaging_defect', deficit: 1, acquired: 0, allowed_kinds: ['replacement_damaged'] }],
  located_original: [],
  candidates: [
    { location_code: 'PICK-A', available_quantity: 3, acquirable: true, ineligible_reason: null, identity: { verification: 'scan_product', exact_lsu_required: false } },
    { location_code: 'PICK-B', available_quantity: 5, acquirable: false, ineligible_reason: 'reserved_elsewhere', identity: { verification: 'scan_product', exact_lsu_required: false } },
  ] };

function Harness({ cycle, store, canManage, onChanged, onReturn }: {
  cycle: PackCycle; store: PackCycleStore; canManage: boolean; onChanged: () => void; onReturn: (b: string) => void;
}) {
  const parts = packCycleDetailParts({ store, canManage, onChanged, onReturnToPack: onReturn }, cycle);
  return <div><div data-testid="body">{parts.body}</div><div data-testid="footer">{parts.footer}</div></div>;
}
function setup(cycle: PackCycle, { canManage = true, scope = SCOPE, store = new PackCycleStore(scope) } = {}) {
  const onChanged = jest.fn();
  const onReturn = jest.fn();
  const view = render(<Harness cycle={cycle} store={store} canManage={canManage} onChanged={onChanged} onReturn={onReturn} />);
  const rerender = (c: PackCycle) => view.rerender(<Harness cycle={c} store={store} canManage={canManage} onChanged={onChanged} onReturn={onReturn} />);
  return { ...view, store, onChanged, onReturn, rerender };
}
const footer = () => screen.getByTestId('pack-cycle-footer');
const stage = () => footer().getAttribute('data-stage');

beforeEach(() => {
  jest.resetAllMocks();
  sessionStorage.clear();
  http.get.mockResolvedValue({ data: discovery });
});

it.each([false, true])('separates replacement pickup from write-off confirmation (canManage=%s)', async (canManage) => {
  http.post
    .mockResolvedValueOnce({ data: { replayed: false } })
    .mockResolvedValueOnce({ data: preview })
    .mockResolvedValueOnce({ data: { replayed: false } });
  const view = setup(DEFECT, { canManage });
  fireEvent.click(screen.getByRole('radio', { name: 'Damaged' }));
  const find = screen.getByRole('button', { name: 'Find replacement' });
  expect(find).toBeEnabled();
  fireEvent.click(find);
  const dialog = screen.getByRole('dialog');
  const useStock = await within(dialog).findByRole('button', { name: 'Take item' });
  expect(http.get).toHaveBeenCalledTimes(1);
  expect(http.get.mock.calls[0][0]).toBe(
    `/api/v1/wms/problem-center/pack-orders/${DEFECT.lasyncro_order_id}/lines/line-s3/replacement`,
  );
  expect(within(dialog).getByText(/reserved elsewhere/)).toBeInTheDocument();
  fireEvent.click(useStock);

  const pickup = within(dialog).getByRole('button', { name: 'Confirm pickup' });
  const item = within(dialog).getByLabelText('Scan the product barcode');
  expect(pickup).toBeDisabled();
  expect(item).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Scan location PICK-A'), { target: { value: 'PICK-A' } });
  expect(pickup).toBeDisabled();
  fireEvent.change(item, { target: { value: 'BAR-1' } });
  fireEvent.keyDown(item, { key: 'Enter' });
  fireEvent.click(pickup);
  fireEvent.click(pickup);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(view.onChanged).toHaveBeenCalledTimes(1);
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(http.post.mock.calls[0]).toEqual([http.get.mock.calls[0][0], expect.objectContaining({
    confirm: true, cycle_id: DEFECT.exception_cycle_id, kind: 'replacement_damaged',
    source_exception_id: 'src-d', location_code: 'PICK-A', product_barcode: 'BAR-1', quantity: 1,
  })]);

  const refreshed = { ...DEFECT, lines: ACQUIRED.lines };
  view.rerender(refreshed);
  await waitFor(() => expect(stage()).toBe('review'));
  view.rerender({ ...refreshed });
  expect(http.post).toHaveBeenCalledTimes(2);
  const [resolveUrl, validation] = http.post.mock.calls[1];
  expect(resolveUrl).toBe(`/api/v1/wms/problem-center/pack-orders/${DEFECT.lasyncro_order_id}/resolve`);
  expect(validation).toMatchObject({
    confirm: false, cycle_id: DEFECT.exception_cycle_id,
    disposition_overrides: [{ registration_id: DEFECT.outbound_registrations![0].registration_id, disposition: 'damaged' }],
  });

  if (canManage) {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm', exact: true }));
    await waitFor(() => expect(stage()).toBe('done'));
    expect(http.post).toHaveBeenCalledTimes(3);
    expect(http.post).toHaveBeenLastCalledWith(resolveUrl, { ...validation, confirm: true });
  } else {
    expect(screen.getByText('Approval required. An owner or admin must confirm this resolution.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm', exact: true })).toBeNull();
    expect(http.post).toHaveBeenCalledTimes(2);
  }
});

it('blocks an operator from resending a restored write-off confirmation', () => {
  sessionStorage.setItem(resolveDraftKey(SCOPE, DEFECT.exception_cycle_id), JSON.stringify({
    cycle_id: DEFECT.exception_cycle_id,
    batch_id: DEFECT.pick_batch_id,
    operation_id: 'pending-write-off',
    missing_evidence: [],
    disposition_overrides: [{ registration_id: DEFECT.outbound_registrations![0].registration_id, disposition: 'damaged' }],
  }));

  setup(DEFECT, { canManage: false });
  expect(stage()).toBe('confirm_uncertain');
  expect(screen.getByText('Approval required. An owner or admin must confirm this resolution.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm again' })).toBeNull();
  expect(http.post).not.toHaveBeenCalled();
});
