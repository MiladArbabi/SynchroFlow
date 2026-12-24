/**
 * SF-PACK-B2-1-SAFE-CUTOVER-009 — Packed Orders label recovery (F1–F5).
 * Reads (open, Recheck, window focus) only call onFetchLabelStatus. Generate appears only for eligible + can_generate.
 * "Check label status" is the purchase-free reconcile. A lost answer is never repeated automatically.
 */
import React from 'react';
import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackedOrdersAccess, { type PackedLabelStatus } from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';

const config = { headers: {} } as InternalAxiosRequestConfig;
const http = (status: number, data: Record<string, unknown>) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, {}, { status, statusText: '', headers: {}, config, data });
const lost = () => new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
const ORDER = { lasyncro_order_id: 'order-1', external_order_id: '1001', external_order_name: '1001', packed_at: '2026-11-25T10:00:00Z' };
const TITLE = 'Order 1001';
const st = (label: PackedLabelStatus['label'], extra: Partial<PackedLabelStatus> = {}): PackedLabelStatus => ({ label, can_generate: false, can_edit_carrier_settings: false, ...extra });

function setup(statuses: PackedLabelStatus[], over: Record<string, jest.Mock> = {}) {
  const queue = [...statuses];
  const props = {
    onFetchPackedOrders: jest.fn().mockResolvedValue([ORDER]),
    onReprintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    onFetchLabelStatus: jest.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as PackedLabelStatus),
    onGenerateLabel: jest.fn().mockResolvedValue({ labelUrl: null }),
    onReconcileLabel: jest.fn().mockResolvedValue({}),
    onOpenCarrierSettings: jest.fn(),
    onOpenLabel: jest.fn().mockResolvedValue({ status: 'opened' }),
    ...over,
  };
  render(<PackedOrdersAccess {...(props as any)} />);
  return props;
}
async function openLabel(props: ReturnType<typeof setup>) {
  fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
  const row = await screen.findByRole('button', { name: `Shipping label for ${TITLE}` });
  await act(async () => { fireEvent.click(row); });
  await waitFor(() => expect(props.onFetchLabelStatus).toHaveBeenCalled());
}
const writes = (p: ReturnType<typeof setup>) => p.onGenerateLabel.mock.calls.length + p.onReconcileLabel.mock.calls.length;

describe('Packed Orders label recovery (SAFE-CUTOVER-009)', () => {
  beforeEach(() => { jest.spyOn(window, 'open').mockImplementation(() => null); });
  afterEach(() => jest.restoreAllMocks());

  it('F1 existing → "Print label" (stored document, S3 C04) only; never the carrier URL; no generate', async () => {
    const p = setup([st({ status: 'existing', tracking_number: 'TRK-1', label_url: 'https://l/1.pdf', shipment_tracking_id: 'st-1' })]);
    await openLabel(p);
    fireEvent.click(await screen.findByRole('button', { name: `Print label for ${TITLE}` }));
    expect(p.onOpenLabel).toHaveBeenCalledWith(ORDER.lasyncro_order_id, 'st-1');
    expect(window.open).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Generate label/ })).toBeNull();
    expect(writes(p)).toBe(0);
  });

  it('F1 eligible + can_generate → Generate (one POST, double-click guarded) then a status re-read', async () => {
    let resolve!: (v: unknown) => void;
    const p = setup([st({ status: 'eligible' }, { can_generate: true }), st({ status: 'existing', tracking_number: 'TRK-2', label_url: 'https://l/2.pdf', shipment_tracking_id: 'st-2' })],
      { onGenerateLabel: jest.fn(() => new Promise((r) => { resolve = r; })) });
    await openLabel(p);
    const btn = await screen.findByRole('button', { name: `Generate label for ${TITLE}` });
    fireEvent.click(btn); fireEvent.click(btn);
    await act(async () => { resolve({ labelUrl: 'https://l/2.pdf' }); });
    await screen.findByRole('button', { name: `Print label for ${TITLE}` });
    expect({ posts: p.onGenerateLabel.mock.calls.length, reads: p.onFetchLabelStatus.mock.calls.length }).toEqual({ posts: 1, reads: 2 });
  });

  it('F1 eligible without permission → no Generate button', async () => {
    const p = setup([st({ status: 'eligible' }, { can_generate: false })]);
    await openLabel(p);
    await screen.findByText(/You do not have permission to buy labels/);
    expect(screen.queryByRole('button', { name: /Generate label/ })).toBeNull();
  });

  it.each([
    ['LABEL_LEGACY_UNVERIFIED', 'none', /existed before the label-safety update/],
    ['LABEL_SAFETY_CUTOVER_MISSING', 'none', /paused until the label-safety cutover/],
    ['LABEL_PROVENANCE_UNKNOWN', 'none', /history cannot be established/],
  ])('F1 blocked %s → message, no Generate, no settings link', async (code, fix_in, text) => {
    const messages: Record<string, string> = {
      LABEL_LEGACY_UNVERIFIED: 'This order existed before the label-safety update and may already have a label at the carrier.',
      LABEL_SAFETY_CUTOVER_MISSING: 'New label purchases are paused until the label-safety cutover is complete.',
      LABEL_PROVENANCE_UNKNOWN: "This order's label history cannot be established.",
    };
    const p = setup([st({ status: 'blocked', code, fix_in: fix_in as any, message: messages[code] }, { can_edit_carrier_settings: true })]);
    await openLabel(p);
    await screen.findByText(text);
    expect(screen.queryByRole('button', { name: /Generate label|Open Carrier Settings|Check label status/ })).toBeNull();
    expect(writes(p)).toBe(0);
  });

  it('F2/F4 configuration blocked → owner/admin get the settings link, Recheck and window focus only READ', async () => {
    const blocked = st({ status: 'blocked', code: 'LABEL_SENDER_ADDRESS_MISSING', fix_in: 'carrier_settings', message: 'No default sender address is configured.' }, { can_edit_carrier_settings: true });
    const p = setup([blocked, blocked, st({ status: 'eligible' }, { can_generate: true })]);
    await openLabel(p);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Carrier Settings' }));
    expect(p.onOpenCarrierSettings).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Recheck label status for ${TITLE}` })); });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await screen.findByRole('button', { name: `Generate label for ${TITLE}` });
    expect({ reads: p.onFetchLabelStatus.mock.calls.length, writes: writes(p) }).toEqual({ reads: 3, writes: 0 });
  });

  it('F4 operator (no settings permission) → "ask an owner or admin", no link', async () => {
    const p = setup([st({ status: 'blocked', code: 'LABEL_SENDER_ADDRESS_MISSING', fix_in: 'carrier_settings', message: 'No default sender address is configured.' })]);
    await openLabel(p);
    await screen.findByText(/Ask an owner or admin to update Carrier Settings/);
    expect(screen.queryByRole('button', { name: 'Open Carrier Settings' })).toBeNull();
  });

  it('F1 uncertain → "Check label status" (lookup-only endpoint); manual_required → no action', async () => {
    const p = setup([st({ status: 'reconciliation_required', attempt_state: 'uncertain', lookup_allowed: true }),
      st({ status: 'reconciliation_required', attempt_state: 'manual_required', lookup_allowed: false })]);
    await openLabel(p);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: `Check label status for ${TITLE}` })); });
    await screen.findByText(/An owner or admin must resolve this label purchase/);
    expect({ reconcile: p.onReconcileLabel.mock.calls.length, generate: p.onGenerateLabel.mock.calls.length }).toEqual({ reconcile: 1, generate: 0 });
    expect(screen.queryByRole('button', { name: /Check label status|Generate label/ })).toBeNull();
  });

  it('F3 lost Generate response → outcome unknown, no automatic repeat; Recheck reads only', async () => {
    const p = setup([st({ status: 'eligible' }, { can_generate: true }), st({ status: 'existing', tracking_number: 'TRK-3', label_url: 'https://l/3.pdf', shipment_tracking_id: 'st-3' })],
      { onGenerateLabel: jest.fn().mockRejectedValue(lost()) });
    await openLabel(p);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: `Generate label for ${TITLE}` })); });
    await screen.findByText(/outcome is unknown/);
    expect(screen.queryByRole('button', { name: /Generate label/ })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Recheck label status for ${TITLE}` })); });
    await screen.findByRole('button', { name: `Print label for ${TITLE}` });
    expect({ posts: p.onGenerateLabel.mock.calls.length, reads: p.onFetchLabelStatus.mock.calls.length }).toEqual({ posts: 1, reads: 2 });
  });

  it('F3 refused Generate (422) → server message shown from a fresh status read; no repeat', async () => {
    const p = setup([st({ status: 'eligible' }, { can_generate: true }),
      st({ status: 'blocked', code: 'LABEL_SENDER_ADDRESS_MISSING', fix_in: 'carrier_settings', message: 'No default sender address is configured.' })],
      { onGenerateLabel: jest.fn().mockRejectedValue(http(422, { error: 'LABEL_SENDER_ADDRESS_MISSING', message: 'No default sender address is configured.' })) });
    await openLabel(p);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: `Generate label for ${TITLE}` })); });
    const alerts = await screen.findAllByText(/No default sender address is configured/);
    expect(alerts.length).toBeGreaterThan(0);
    expect(p.onGenerateLabel).toHaveBeenCalledTimes(1);
  });

  it('F5 invoice reprint unchanged and independent of the label panel', async () => {
    const p = setup([st({ status: 'eligible' }, { can_generate: true })]);
    fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
    const list = await screen.findByRole('list', { name: 'Packed orders' });
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: `Reprint invoice for ${TITLE}` })); });
    await screen.findByText(/Invoice opened/);
    expect({ reprint: p.onReprintInvoice.mock.calls.length, reads: p.onFetchLabelStatus.mock.calls.length, writes: writes(p) })
      .toEqual({ reprint: 1, reads: 0, writes: 0 });
  });

  it('S3 C03 every package label is listed behind one "Show"; each prints its own stored label; nothing is bought', async () => {
    const parcel = (n: number) => ({ parcel_id: `p${n}`, parcel_sequence: n, shipment_tracking_id: `st-p${n}`,
      label: { status: 'existing', tracking_number: `TRK-P${n}` } });
    const p = setup([st({ status: 'existing', tracking_number: 'TRK-P1', label_url: 'https://l/p1.pdf', shipment_tracking_id: 'st-p1' },
      { parcels: [parcel(1), parcel(2)] })]);
    await openLabel(p);
    expect(await screen.findByText('2 of 2 package labels ready')).toBeTruthy();
    expect(screen.queryByText(/TRK-P2/)).toBeNull(); // progressive disclosure
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('Package 2 · TRK-P2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Print label for ${TITLE}, package 2` }));
    expect(p.onOpenLabel).toHaveBeenCalledWith(ORDER.lasyncro_order_id, 'st-p2');
    expect(window.open).not.toHaveBeenCalled();
    expect(writes(p)).toBe(0);
  });
});
