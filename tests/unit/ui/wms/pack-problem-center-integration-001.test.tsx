// SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S4) — the Pack exception journey inside
// the unified Problem Center (re-hosted from SF-PACK-UI-INTEGRATION-001, which
// tested the retired standalone PackExceptionsPanel).
//
// Server contracts kept: Resolve = confirm:false; Confirm = the validated body,
// identical; replay receipt = done; management gates; exactly-once pickup with
// frozen payload. New: progressive stages with ONE primary action, Verify folded
// into Confirm pickup, tenant+actor-scoped recovery drafts, no send on mount.
//
// SF-PACK-UX-1337 alignment (ratified): the Replacement Finder is a modal; stage 'ready'
// runs the READ-ONLY check (confirm:false) automatically, once per operation id; Confirm
// stays the one explicit consequential action; "Open in Pack" is an optional link (the
// module selects the next exception — covered by ProblemCenterPage.pack-unified/C01).
// Nothing consequential is sent on mount; request counts below remain exact.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@lasyncro/problem-center', () => {
  const actual = jest.requireActual('../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2');
  return { ...actual, ProblemCenterModuleFT2: actual.default };
});

import { axiosInstance } from 'api/axiosConfig';
import type { PackCycle } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';
import { packCycleDetailParts } from '../../../../apps/frontend/src/pages/problem-center/PackCycleDetail';
import { PackCycleStore, acquireDraftKey, resolveDraftKey } from '../../../../apps/frontend/src/pages/problem-center/usePackCycleWorkspace';

const http = axiosInstance as unknown as { get: jest.Mock; post: jest.Mock };
const SCOPE = { shopId: 1, userId: 7 };

/** Scenario 3 exactly as the read model projects it (read-only acceptance evidence). */
const S3: PackCycle = {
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
/** A defect with NO replacement acquired yet. */
const DEFECT: PackCycle = { ...S3, exception_cycle_id: 'cycle-defect', lines: [{ ...S3.lines[0], replacement_acquired: 0 }] };
/** A missing item (nothing set aside). */
const MISSING: PackCycle = { ...S3, exception_cycle_id: 'cycle-missing', outbound_registrations: [],
  lines: [{ ...S3.lines[0], lasyncro_line_item_id: 'line-m', exception_type: 'short_pick', defect_units: [], replacement_required: 1, replacement_acquired: 0 }] };

const preview = { outcome: 'full', targets: [{ lineId: 'line-s3', approvedTarget: 2, remainingDeficit: 0 }],
  dispositions: [{ registrationId: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', disposition: 'damaged' }],
  acquisitions: [{ lineId: 'line-s3', kind: 'replacement_damaged', quantity: 1 }], managementRequired: false, missingLossEvidenceRequired: [] };
const discovery = { outstanding_quantity: 1, product: { title: 'K', sku: 'K-1', barcode: 'BAR-1' },
  open_sources: [{ source_exception_id: 'src-m', exception_type: 'short_pick', deficit: 1, acquired: 0, allowed_kinds: ['located_original', 'replacement_missing'] }],
  located_original: [],
  candidates: [
    { location_code: 'PICK-A', available_quantity: 3, acquirable: true, ineligible_reason: null, identity: { verification: 'scan_product', exact_lsu_required: false } },
    { location_code: 'PICK-B', available_quantity: 5, acquirable: false, ineligible_reason: 'reserved_elsewhere', identity: { verification: 'scan_product', exact_lsu_required: false } },
  ] };

const lost = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
const refused = (code: string) => Object.assign(new Error('409'), { response: { status: 409, data: { error: code } } });

beforeEach(() => { jest.clearAllMocks(); sessionStorage.clear(); http.get.mockResolvedValue({ data: discovery }); });

function Harness({ cycle, store, canManage, onChanged, onReturn }: {
  cycle: PackCycle; store: PackCycleStore; canManage: boolean; onChanged: () => void; onReturn: (b: string) => void;
}) {
  const parts = packCycleDetailParts({ store, canManage, onChanged, onReturnToPack: onReturn }, cycle);
  return <div><div data-testid="body">{parts.body}</div><div data-testid="footer">{parts.footer}</div></div>;
}
function RouterLocation() { const l = useLocation(); return <output data-testid="router-location">{l.pathname + l.search}</output>; }
function setup(cycle: PackCycle, { canManage = true, scope = SCOPE, store = new PackCycleStore(scope) } = {}) {
  const onChanged = jest.fn();
  const onReturn = jest.fn();
  // 2M.10: PackCycleDetail renders inside the authenticated router in the app; mirror that here.
  const routed = (c: PackCycle) => <MemoryRouter initialEntries={['/warehouse/problem-center']}><Harness cycle={c} store={store} canManage={canManage} onChanged={onChanged} onReturn={onReturn} /><RouterLocation /></MemoryRouter>;
  const view = render(routed(cycle));
  const rerender = (c: PackCycle) => view.rerender(routed(c));
  return { ...view, store, onChanged, onReturn, rerender };
}
const footer = () => screen.getByTestId('pack-cycle-footer');
const stage = () => footer().getAttribute('data-stage');
const primaries = () => screen.queryAllByTestId('pack-primary');
const primary = () => { expect(primaries()).toHaveLength(1); return within(primaries()[0]).getByRole('button'); };
/** 1337: the Replacement Finder lives in a modal; its Confirm pickup is the dialog's action. */
const finder = () => screen.getByRole('dialog');
const confirmPickup = () => within(finder()).getByRole('button', { name: /^Confirm pickup/ });

describe('Scenario 3 reconstruction (no mutation on mount)', () => {
  it('shows the exact item, Problem Bin, replacement 1/1 and asks only for the item condition', () => {
    setup(S3);
    expect(stage()).toBe('condition');
    expect(screen.getByText(/LSU-992d44a0 · in CERT-PB-74314e/)).toBeInTheDocument();
    expect(screen.getByTestId('replacement-progress-line-s3')).toHaveTextContent('Replacement 1/1');
    expect(primary()).toHaveTextContent('Check resolution');
    expect(primary()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Find replacement/ })).toBeNull(); // already acquired
    expect(http.get).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });
});

describe('progressive disclosure — one primary action per stage', () => {
  it('a usable original needs NO replacement: validated automatically (read-only, once), then one explicit Confirm', async () => {
    http.post.mockResolvedValue({ data: preview });
    setup(DEFECT);
    fireEvent.click(screen.getByRole('radio', { name: /Usable/ }));
    await waitFor(() => expect(stage()).toBe('review'));
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: false, cycle_id: DEFECT.exception_cycle_id,
      disposition_overrides: [{ registration_id: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', disposition: 'usable' }] });
    expect(primary()).toHaveTextContent('Confirm');
    expect(primary()).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Find replacement/ })).toBeNull();
  });
  it('a damaged original with no replacement yet asks for one', () => {
    setup(DEFECT);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    expect(stage()).toBe('replace');
    expect(primary()).toHaveTextContent('Find replacement');
  });
  it('Scenario 3 + damaged → ready (replacement already picked up)', () => {
    setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    expect(stage()).toBe('ready');
  });
  it('a missing item offers Find the item, and resolving without it stays possible', () => {
    setup(MISSING);
    expect(stage()).toBe('replace');
    expect(primary()).toHaveTextContent('Find the item');
    expect(screen.getByRole('button', { name: 'Resolve without it' })).toBeInTheDocument();
  });
});

describe('Resolve → Confirm (server contract unchanged)', () => {
  it('the automatic check is read-only; Confirm sends the identical body with the same operation id once; Open in Pack is optional', async () => {
    http.post.mockResolvedValueOnce({ data: preview }).mockResolvedValue({ data: { preview: false } });
    const { onChanged, onReturn } = setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await waitFor(() => expect(stage()).toBe('review')); // no click: sufficient evidence → automatic check
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: false, cycle_id: S3.exception_cycle_id,
      disposition_overrides: [{ registration_id: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', disposition: 'damaged' }] });
    expect(onChanged).not.toHaveBeenCalled();
    fireEvent.click(primary()); fireEvent.click(primary());
    await waitFor(() => expect(stage()).toBe('done'));
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(http.post.mock.calls[1][1]).toEqual({ ...http.post.mock.calls[0][1], confirm: true });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pack-cycle-done')).toHaveTextContent('back in the Pack queue');
    expect(primaries()).toHaveLength(0); // no mandatory Return to Pack
    expect(onReturn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Pack' })); // optional shortcut, batch-level
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledWith(S3.pick_batch_id);
    expect(http.post).toHaveBeenCalledTimes(2); // nothing further sent
    expect(sessionStorage.getItem(resolveDraftKey(SCOPE, S3.exception_cycle_id))).toBeNull();
  });
  it('changing the condition after a check discards it (a new request must be checked)', async () => {
    let release!: () => void;
    http.post.mockImplementationOnce(() => new Promise((r) => { release = () => r({ data: preview }); }))
      .mockResolvedValue({ data: preview });
    setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    // While the automatic check is in flight the condition is locked: a check can never be paired with another selection.
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('radio', { name: /Usable/ })).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(stage()).toBe('review'));
    // In review the condition can be changed directly: the check is discarded and the new request is validated
    // (automatically) under a NEW operation id, exactly once.
    fireEvent.click(screen.getByRole('radio', { name: /Usable/ }));
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(stage()).toBe('review'));
    await new Promise((r) => setTimeout(r, 50));
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(http.post.mock.calls.every(([, b]) => b.confirm === false)).toBe(true);
    expect(http.post.mock.calls[1][1].operation_id).not.toBe(http.post.mock.calls[0][1].operation_id);
    expect(http.post.mock.calls[0][1].disposition_overrides[0].disposition).toBe('damaged');
    expect(http.post.mock.calls[1][1].disposition_overrides[0].disposition).toBe('usable');
    expect(screen.getByRole('radio', { name: /Usable/ })).toBeChecked();
  });
  it('management: an operator gets no Confirm and cannot pick recount evidence; recount handoff is linked', async () => {
    http.post.mockResolvedValue({ data: { ...preview, managementRequired: true, missingLossEvidenceRequired: ['src'] } });
    setup(MISSING, { canManage: false });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve without it' }));
    await waitFor(() => expect(stage()).toBe('review'));
    expect(primaries()).toHaveLength(0);
    expect(screen.getByText('Approval required. An owner or admin must confirm this resolution.')).toBeInTheDocument();
    expect(screen.getByLabelText('Reviewed missing-stock recount')).toBeDisabled();
    const recount = screen.getByRole('link', { name: 'Open warehouse recount' });
    // Canonical Warehouse Operations destination (2M.6 routing contract).
    expect(recount).toHaveAttribute('href', '/warehouse/operations?warehouseFocus=count');
    // 2M.10: in-app navigation, not a full document load — the router cancels the
    // browser default and moves the in-app location while the shell stays mounted.
    expect(fireEvent.click(recount)).toBe(false);
    expect(screen.getByTestId('router-location')).toHaveTextContent('/warehouse/operations?warehouseFocus=count');
  });
  it('an operator can check a damaged item but needs management to confirm the write-off', async () => {
    http.post.mockResolvedValue({ data: { ...preview, managementRequired: true } });
    setup(S3, { canManage: false });
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await waitFor(() => expect(stage()).toBe('review'));
    expect(screen.getByText('Approval required. An owner or admin must confirm this resolution.')).toBeInTheDocument();
    expect(primaries()).toHaveLength(0);
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: false });
  });
  it('a frozen replay receipt on Check means already confirmed → done, without a fake preview', async () => {
    http.post.mockResolvedValue({ data: { replayed: true, preview: true } });
    const { onChanged } = setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Usable/ }));
    await waitFor(() => expect(stage()).toBe('done')); // the automatic check returned the frozen receipt
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: false });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  it('a lost Confirm keeps the frozen request (scoped draft); a remount offers Confirm again and sends it unchanged', async () => {
    http.post.mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(lost());
    const first = setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await waitFor(() => expect(stage()).toBe('review'));
    fireEvent.click(primary());
    await waitFor(() => expect(stage()).toBe('confirm_uncertain'));
    expect(http.post).toHaveBeenCalledTimes(2);
    const sent = http.post.mock.calls[1][1];
    expect(JSON.parse(sessionStorage.getItem(resolveDraftKey(SCOPE, S3.exception_cycle_id))!)).toMatchObject({ operation_id: sent.operation_id });
    first.unmount();

    http.post.mockClear().mockResolvedValue({ data: { preview: false } });
    setup(S3); // fresh store, same tenant + actor
    expect(stage()).toBe('confirm_uncertain');
    expect(http.post).not.toHaveBeenCalled(); // never on mount
    fireEvent.click(primary());
    await waitFor(() => expect(stage()).toBe('done'));
    expect(http.post).toHaveBeenCalledTimes(1);
    const { confirm: _c, ...resent } = http.post.mock.calls[0][1];
    const { confirm: _d, ...original } = sent;
    expect(resent).toEqual(original);
  });
  it('drafts are account-scoped: another user on the same shop does not inherit the pending Confirm', () => {
    sessionStorage.setItem(resolveDraftKey(SCOPE, S3.exception_cycle_id), JSON.stringify({ cycle_id: S3.exception_cycle_id, operation_id: 'op', batch_id: 'b', missing_evidence: [] }));
    setup(S3, { scope: { shopId: 1, userId: 8 } });
    expect(stage()).toBe('condition');
  });
});

describe('Replacement Finder — one Confirm pickup, no Verify', () => {
  async function pickAtA() {
    fireEvent.click(primary()); // Find the item → opens the Replacement Finder modal
    const dialog = await screen.findByRole('dialog');
    // S8 ATTEMPT 5: the Finder now renders in the canonical EntityDetailModal,
    // so its marker is inside the dialog rather than on the dialog root. Same
    // assertion — the dialog that opened IS the Replacement Finder.
    expect(within(dialog).queryByTestId('replacement-finder-dialog')).not.toBeNull();
    const list = await within(dialog).findByRole('list', { name: 'Where to find it' });
    const rows = within(list).getAllByRole('listitem');
    expect(within(rows[0]).getByRole('button', { name: 'Take item' })).toBeInTheDocument();
    // Ineligible stock offers no pickup action. (S8 adds a non-consequential
    // "Show on the map" affordance to every row, so assert on the action itself.)
    expect(within(rows[1]).queryByRole('button', { name: 'Take item' })).toBeNull();
    expect(rows[1]).toHaveTextContent('can’t use (reserved elsewhere)');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Take item' }));
  }
  it('location scan then item scan, then exactly one confirmed request', async () => {
    http.post.mockResolvedValue({ data: { replayed: false } });
    const { onChanged } = setup(MISSING);
    await pickAtA();
    const location = screen.getByLabelText('Scan location PICK-A');
    expect(location).toHaveFocus();
    expect(screen.getByLabelText('Scan the product barcode')).toBeDisabled();
    fireEvent.change(location, { target: { value: 'PICK-A' } });
    fireEvent.keyDown(location, { key: 'Enter' });
    const item = screen.getByLabelText('Scan the product barcode');
    expect(item).toHaveFocus();
    fireEvent.change(item, { target: { value: 'BAR-1' } });
    fireEvent.keyDown(item, { key: 'Enter' });
    expect(screen.queryByRole('button', { name: /Verify/ })).toBeNull();
    expect(primaries()).toHaveLength(0); // the footer only points at the modal
    expect(confirmPickup()).toHaveTextContent('Confirm pickup');
    const btn = confirmPickup();
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); // modal closes after the confirmed pickup
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][0]).toBe(`/api/v1/wms/problem-center/pack-orders/${MISSING.lasyncro_order_id}/lines/line-m/replacement`);
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: true, kind: 'replacement_missing', location_code: 'PICK-A',
      quantity: 1, product_barcode: 'BAR-1', source_exception_id: 'src-m', cycle_id: MISSING.exception_cycle_id });
    expect(screen.getByText(/Picked up 1 from PICK-A/)).toBeInTheDocument();
    expect(sessionStorage.getItem(acquireDraftKey(SCOPE, MISSING.exception_cycle_id, 'line-m'))).toBeNull();
  });
  it('a lost pickup keeps the item frozen; remount resends the identical payload; never on mount', async () => {
    http.post.mockRejectedValueOnce(lost());
    const first = setup(MISSING);
    await pickAtA();
    fireEvent.change(screen.getByLabelText('Scan location PICK-A'), { target: { value: 'PICK-A' } });
    fireEvent.change(screen.getByLabelText('Scan the product barcode'), { target: { value: 'BAR-1' } });
    fireEvent.keyDown(screen.getByLabelText('Scan the product barcode'), { key: 'Enter' });
    fireEvent.click(confirmPickup());
    await waitFor(() => expect(confirmPickup()).toHaveTextContent('Confirm pickup again'));
    const sent = http.post.mock.calls[0][1];
    expect(screen.getByLabelText('Scan location PICK-A')).toBeDisabled();
    // Pending pickup: the modal cannot be dismissed and offers no Cancel.
    expect(within(finder()).queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.keyDown(finder(), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    first.unmount();

    http.post.mockClear().mockResolvedValue({ data: {} });
    setup(MISSING);
    expect(stage()).toBe('pickup');
    expect(http.post).not.toHaveBeenCalled(); // never on mount
    await screen.findByRole('dialog');
    fireEvent.click(confirmPickup());
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(1));
    expect(http.post.mock.calls[0][1]).toEqual(sent);
  });
  it('a definitive refusal shows a meaningful message, clears the draft and issues a new operation next time', async () => {
    http.post.mockRejectedValueOnce(refused('PACK_REPLACEMENT_SCOPE_INVALID')).mockResolvedValue({ data: {} });
    setup(MISSING);
    await pickAtA();
    fireEvent.change(screen.getByLabelText('Scan location PICK-A'), { target: { value: 'PICK-A' } });
    fireEvent.change(screen.getByLabelText('Scan the product barcode'), { target: { value: 'BAR-1' } });
    fireEvent.keyDown(screen.getByLabelText('Scan the product barcode'), { key: 'Enter' });
    fireEvent.click(confirmPickup());
    expect(await within(finder()).findByText('Check the location and quantity, then try again.')).toBeInTheDocument();
    expect(sessionStorage.getItem(acquireDraftKey(SCOPE, MISSING.exception_cycle_id, 'line-m'))).toBeNull();
    fireEvent.change(screen.getByLabelText('Scan the product barcode'), { target: { value: 'BAR-1' } });
    fireEvent.keyDown(screen.getByLabelText('Scan the product barcode'), { key: 'Enter' });
    fireEvent.click(confirmPickup());
    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(2));
    expect(http.post.mock.calls[1][1].operation_id).not.toBe(http.post.mock.calls[0][1].operation_id);
  });
  it('polling (a new cycle object) keeps scanner input and focus; discovery is not refetched', async () => {
    const view = setup(MISSING);
    await pickAtA();
    fireEvent.change(screen.getByLabelText('Scan location PICK-A'), { target: { value: 'PIC' } });
    act(() => view.rerender({ ...MISSING, lines: [{ ...MISSING.lines[0] }] }));
    expect(screen.getByLabelText('Scan location PICK-A')).toHaveValue('PIC');
    expect(screen.getByLabelText('Scan location PICK-A')).toHaveFocus();
    expect(http.get).toHaveBeenCalledTimes(1);
  });
});

describe('cancelled order recovery', () => {
  it('requires the exact set-aside item and calls the existing endpoint once', async () => {
    http.post.mockResolvedValue({ data: {} });
    const { onChanged } = setup({ ...S3, cancelled: true });
    expect(stage()).toBe('cancelled');
    const btn = screen.getByRole('button', { name: 'Confirm recovery' });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Scan the set-aside item label'), { target: { value: 'LSU-992d44a0' } });
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][0]).toBe('/api/v1/wms/problem-center/pack-outbound/326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9/recover-cancelled');
  });
});

// SF-PACK-INTEGRATION-F09-001 — resolution lock contention is a retryable conflict.
describe('F-09: PACK_RESOLUTION_BUSY', () => {
  const BUSY_TEXT = 'This order is temporarily busy. Try again.';
  it('a busy Confirm keeps the validated request and operation id, retries only when asked, and sends it unchanged', async () => {
    http.post.mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(refused('PACK_RESOLUTION_BUSY'));
    const { onChanged } = setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await waitFor(() => expect(stage()).toBe('review'));
    fireEvent.click(primary());
    await screen.findByText(BUSY_TEXT);
    const sent = http.post.mock.calls[1][1];
    expect(sent).toMatchObject({ confirm: true });
    // Draft (operation id) retained; no automatic replay.
    expect(JSON.parse(sessionStorage.getItem(resolveDraftKey(SCOPE, S3.exception_cycle_id))!)).toMatchObject({ operation_id: sent.operation_id });
    await new Promise(r => setTimeout(r, 50));
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(onChanged).not.toHaveBeenCalled();
    // Operator selection retained; explicit retry available.
    expect(screen.getByRole('radio', { name: /Damaged/ })).toBeChecked();
    http.post.mockResolvedValue({ data: { preview: false } });
    fireEvent.click(primary());
    await waitFor(() => expect(stage()).toBe('done'));
    expect(http.post).toHaveBeenCalledTimes(3);
    expect(http.post.mock.calls[2][1]).toEqual(sent);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  it('a busy Check shows retry guidance, keeps selections and the operation id, and never re-sends on its own', async () => {
    http.post.mockRejectedValueOnce(refused('PACK_RESOLUTION_BUSY'));
    setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await screen.findByText(BUSY_TEXT); // the automatic check hit the busy order
    await new Promise(r => setTimeout(r, 50));
    expect(http.post).toHaveBeenCalledTimes(1); // no automatic retry loop
    expect(http.post.mock.calls[0][1]).toMatchObject({ confirm: false });
    expect(screen.getByRole('radio', { name: /Damaged/ })).toBeChecked();
    http.post.mockResolvedValue({ data: preview });
    expect(primary()).toHaveTextContent('Check again');
    fireEvent.click(primary());
    await waitFor(() => expect(stage()).toBe('review'));
    expect(http.post.mock.calls[1][1]).toEqual(http.post.mock.calls[0][1]);
  });
  it('other definitive refusals keep their existing behaviour (draft discarded, new operation id)', async () => {
    http.post.mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(refused('PACK_RESOLUTION_REPLAY_CONFLICT'));
    setup(S3);
    fireEvent.click(screen.getByRole('radio', { name: /Damaged/ }));
    await waitFor(() => expect(stage()).toBe('review'));
    fireEvent.click(primary());
    await screen.findByText('This was already confirmed by someone else. Refresh.');
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem(resolveDraftKey(SCOPE, S3.exception_cycle_id))).toBeNull();
    expect(screen.queryByText(BUSY_TEXT)).toBeNull();
  });
});
