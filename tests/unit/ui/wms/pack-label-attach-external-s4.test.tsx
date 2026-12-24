/**
 * SF-SHIP-S4 — attach a label bought elsewhere (A1–A3). Uses the existing association endpoint via onAttachExternalLabel;
 * never calls generate; https-only links; re-reads status so the attached label is printed/reused like any other.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackedOrdersAccess, { type PackedLabelStatus } from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';

const ORDER = { lasyncro_order_id: 'order-1', external_order_id: '1001', external_order_name: '1001', packed_at: '2026-11-25T10:00:00Z' };
const TITLE = 'Order 1001';
const blocked = (extra: Partial<PackedLabelStatus> = {}): PackedLabelStatus => ({
  label: { status: 'blocked', code: 'LABEL_PURCHASE_DISABLED', message: 'Label buying is switched off.' } as PackedLabelStatus['label'],
  can_generate: false, can_edit_carrier_settings: false, can_attach_external: true,
  parcels: [{ parcel_id: 'parcel-1', parcel_sequence: 1, label: { status: 'blocked', code: 'LABEL_PURCHASE_DISABLED' } }] as PackedLabelStatus['parcels'], ...extra });
const existing: PackedLabelStatus = { label: { status: 'existing', tracking_number: 'EXT-1', label_url: 'https://carrier.example/l.pdf', shipment_tracking_id: 'st-9' } as PackedLabelStatus['label'], can_generate: false, can_edit_carrier_settings: false };

function setup(statuses: PackedLabelStatus[]) {
  const queue = [...statuses];
  const props = {
    onFetchPackedOrders: jest.fn().mockResolvedValue([ORDER]),
    onReprintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    onFetchLabelStatus: jest.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as PackedLabelStatus),
    onGenerateLabel: jest.fn(), onReconcileLabel: jest.fn(), onOpenCarrierSettings: jest.fn(),
    onOpenLabel: jest.fn().mockResolvedValue({ status: 'opened' }),
    onAttachExternalLabel: jest.fn().mockResolvedValue({ external: true }),
  };
  render(<PackedOrdersAccess {...(props as any)} />);
  return props;
}
async function openLabel(p: ReturnType<typeof setup>) {
  fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
  const row = await screen.findByRole('button', { name: `Shipping label for ${TITLE}` });
  await act(async () => { fireEvent.click(row); });
  await waitFor(() => expect(p.onFetchLabelStatus).toHaveBeenCalled());
}
const type = (name: string, v: string) => fireEvent.change(screen.getByLabelText(name), { target: { value: v } });

describe('Attach external label (SF-SHIP-S4)', () => {
  it('A1 hidden without can_attach_external', async () => {
    const p = setup([blocked({ can_attach_external: false })]);
    await openLabel(p);
    await act(async () => { await p.onFetchLabelStatus.mock.results[0]?.value; });
    expect(screen.queryByRole('button', { name: /Attach a label bought elsewhere/ })).toBeNull();
  });

  it('A2 rejects non-https links; submit stays disabled', async () => {
    const p = setup([blocked()]);
    await openLabel(p);
    fireEvent.click(await screen.findByRole('button', { name: `Attach a label bought elsewhere for ${TITLE}` }));
    type('Tracking number', 'EXT-1'); type('Carrier', 'PostNord'); type('Why it was bought elsewhere', 'Bought in carrier portal');
    type('Label PDF link (https, optional)', 'http://carrier.example/l.pdf');
    expect(screen.getByRole('button', { name: 'Attach label' })).toBeDisabled();
    expect(p.onAttachExternalLabel).not.toHaveBeenCalled();
  });

  it('A3 attaches once to the parcel, never buys, then re-reads and offers Print (reuse)', async () => {
    const p = setup([blocked(), existing]);
    await openLabel(p);
    fireEvent.click(await screen.findByRole('button', { name: `Attach a label bought elsewhere for ${TITLE}` }));
    type('Tracking number', 'EXT-1'); type('Carrier', 'PostNord'); type('Why it was bought elsewhere', 'Bought in carrier portal');
    type('Label PDF link (https, optional)', 'https://carrier.example/l.pdf');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Attach label' })); });
    expect(p.onAttachExternalLabel).toHaveBeenCalledTimes(1);
    expect(p.onAttachExternalLabel).toHaveBeenCalledWith('order-1', 'parcel-1', { tracking_number: 'EXT-1', carrier: 'PostNord',
      reason: 'Bought in carrier portal', tracking_url: null, label_url: 'https://carrier.example/l.pdf' });
    fireEvent.click(await screen.findByRole('button', { name: `Print label for ${TITLE}` }));
    expect(p.onOpenLabel).toHaveBeenCalledWith('order-1', 'st-9');
    expect(p.onGenerateLabel).not.toHaveBeenCalled();
  });
  it('A4 two packages: one attach action per unlabelled package; the chosen package id is sent', async () => {
    const two = blocked({ parcels: [
      { parcel_id: 'parcel-1', parcel_sequence: 1, shipment_tracking_id: 'st-1', label: { status: 'existing', tracking_number: 'T1' } },
      { parcel_id: 'parcel-2', parcel_sequence: 2, shipment_tracking_id: null, label: { status: 'blocked' } },
    ] as PackedLabelStatus['parcels'] });
    const p = setup([two]);
    await openLabel(p);
    fireEvent.click(await screen.findByRole('button', { name: `Attach a label bought elsewhere for ${TITLE}, package 2` }));
    expect(screen.queryByRole('button', { name: `Attach a label bought elsewhere for ${TITLE}, package 1` })).toBeNull();
    // The already-labelled package stays printable while the order is still partly unlabelled.
    expect(screen.getByText('1 of 2 package labels ready')).toBeTruthy();
    type('Tracking number', 'EXT-2'); type('Carrier', 'PostNord'); type('Why it was bought elsewhere', 'portal');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Attach label' })); });
    expect(p.onAttachExternalLabel).toHaveBeenCalledWith('order-1', 'parcel-2', expect.objectContaining({ tracking_number: 'EXT-2' }));
    expect(p.onGenerateLabel).not.toHaveBeenCalled();
  });
});
