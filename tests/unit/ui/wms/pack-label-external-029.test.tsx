/**
 * SF-PACK-B2-1-UX-CORRECTION-029 — Pack and Packed Orders when SynchroFlow label buying is unavailable (027 switch).
 *
 * AC1 disabled (prop absent = fail closed): Pack completes, ZERO label requests, neutral state, "Next order"
 *     focused and wired to onComplete (the existing scan-ready exit).
 * AC2 no contradictory copy ("Fix this", Retry, Recheck, Generate) for LABEL_PURCHASE_DISABLED.
 * AC3 server says enabled but the purchase route answers 422 LABEL_PURCHASE_DISABLED → same neutral state.
 * AC7 config-blocked refusals (purchasing enabled) also offer "Next order".
 * AC8 "Next order" touch contract: min-height 44px and full width at the phone (xs) breakpoint.
 * AC5 Packed Orders: neutral row for LABEL_PURCHASE_DISABLED, no Recheck/Generate; Shopify exit explained;
 *     invoice reprint preserved.
 * Preservation: enabled + success → exactly one label request and the existing automatic completion.
 */
import React from 'react';
import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage, { LABEL_EXTERNAL_TEXT } from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import PackedOrdersAccess, { type PackedLabelStatus } from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';

const config = { headers: {} } as InternalAxiosRequestConfig;
const http = (status: number, data: Record<string, unknown>) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, {}, { status, statusText: '', headers: {}, config, data });

const initial: PackFreeScanResult = {
  type: 'order_opened', pick_batch_id: 'batch-x', lasyncro_order_id: 'order-x', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-x', lasyncro_variant_id: 'variant-x', product_title: 'Mug',
    quantity: 1, packed_quantity: 0, packable_quantity: 1, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 1 }],
};
const packed = { lines: [{ lasyncro_line_item_id: 'line-x', packed_quantity: 1, generic_remaining_quantity: 0, pack_scanned: true }],
  order_complete: true, order_packed: true };

const CONTRADICTORY = /Fix this|retry cannot succeed|Retry label|Check label status/i;

async function packLastItem(onPrintLabel: jest.Mock, enabled?: boolean) {
  const props = { initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn().mockResolvedValue(packed),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }), onPrintLabel, onCreateProblemTask: jest.fn(),
    onComplete: jest.fn(), onRefreshOrder: jest.fn(), onRelease: jest.fn() };
  const extra = enabled === undefined ? {} : { labelPurchasingEnabled: enabled };
  render(<PackSessionPage {...(props as any)} {...extra} />);
  const input = screen.getByPlaceholderText(/of \d+ confirmed/i);
  await act(async () => { fireEvent.change(input, { target: { value: 'MUG' } }); fireEvent.keyDown(input, { key: 'Enter' }); });
  await waitFor(() => expect(props.onPrintInvoice).toHaveBeenCalled());
  return props;
}

describe('029 Pack — label buying unavailable', () => {
  it.each([['prop absent (fail closed)', undefined], ['server says disabled', false]] as const)(
    'AC1 %s: completes with ZERO label requests, neutral state, focused "Next order" → onComplete', async (_n, enabled) => {
      const onPrintLabel = jest.fn().mockResolvedValue(undefined);
      const p = await packLastItem(onPrintLabel, enabled);
      const next = await screen.findByRole('button', { name: 'Next order' });
      expect(screen.getByTestId('pack-label-external')).toHaveTextContent(LABEL_EXTERNAL_TEXT);
      expect(onPrintLabel).not.toHaveBeenCalled();
      expect(p.onComplete).not.toHaveBeenCalled(); // the operator moves on explicitly
      expect(screen.queryByRole('alert')).toBeNull();
      expect(document.body).not.toHaveTextContent(CONTRADICTORY);
      expect(document.activeElement).toBe(next); // keyboard / scanner Enter lands on the one forward action
      fireEvent.click(next);
      expect(p.onComplete).toHaveBeenCalledTimes(1);
      expect(onPrintLabel).not.toHaveBeenCalled();
    });

  it('AC1 before completion the hint says labels are created outside SynchroFlow (no "label follows" promise)', () => {
    render(<PackSessionPage {...({ initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
      onPrintInvoice: jest.fn(), onPrintLabel: jest.fn(), onCreateProblemTask: jest.fn(), onComplete: jest.fn() } as any)} />);
    expect(screen.getByText(/Shipping label is created outside SynchroFlow/)).toBeInTheDocument();
    expect(screen.queryByText(/Shipping label follows the last verified item/)).toBeNull();
  });

  it('AC3/AC2 enabled, but the server answers 422 LABEL_PURCHASE_DISABLED → neutral state, one request, no Retry/Fix copy', async () => {
    const onPrintLabel = jest.fn().mockRejectedValueOnce(http(422, { error: 'LABEL_PURCHASE_DISABLED', message: 'Buying shipping labels in SynchroFlow is turned off…' }));
    const p = await packLastItem(onPrintLabel, true);
    await screen.findByRole('button', { name: 'Next order' });
    expect(screen.getByTestId('pack-label-external')).toHaveTextContent(LABEL_EXTERNAL_TEXT);
    expect(onPrintLabel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(CONTRADICTORY);
    expect(p.onComplete).not.toHaveBeenCalled();
  });

  it('Preservation: enabled + label success → exactly one request and the existing automatic completion; no Next order', async () => {
    const onPrintLabel = jest.fn().mockResolvedValue(undefined);
    const p = await packLastItem(onPrintLabel, true);
    await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
    expect(onPrintLabel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('pack-label-external')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next order' })).toBeNull();
  });

  it('AC7 enabled + configuration refusal (422 LABEL_CARRIER_NOT_CONFIGURED) → actionable block AND "Next order"', async () => {
    const onPrintLabel = jest.fn().mockRejectedValueOnce(http(422, { error: 'LABEL_CARRIER_NOT_CONFIGURED', message: 'No active carrier is configured for this shop.' }));
    const p = await packLastItem(onPrintLabel, true);
    await screen.findByText(/No active carrier is configured for this shop\./);
    fireEvent.click(screen.getByRole('button', { name: 'Next order' }));
    expect(p.onComplete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Retry label' })).toBeNull();
  });

  it('AC8 "Next order" touch contract: min-height 44px, full width at the phone breakpoint', async () => {
    await packLastItem(jest.fn(), false);
    const next = await screen.findByRole('button', { name: 'Next order' });
    const cs = window.getComputedStyle(next);
    expect(cs.minHeight).toBe('44px');
    expect(cs.width).toBe('100%'); // unconditional base rule (phone); the sm+ "auto" override is a media query jsdom ignores
  });
});

const ORDER = { lasyncro_order_id: 'order-1', external_order_id: '1001', external_order_name: '1001', packed_at: '2026-11-25T10:00:00Z' };
const TITLE = 'Order 1001';
function packed1(status: PackedLabelStatus) {
  const props = {
    onFetchPackedOrders: jest.fn().mockResolvedValue([ORDER]),
    onReprintInvoice: jest.fn().mockResolvedValue({ status: 'opened' }),
    onFetchLabelStatus: jest.fn().mockResolvedValue(status),
    onGenerateLabel: jest.fn(), onReconcileLabel: jest.fn(), onOpenCarrierSettings: jest.fn(),
  };
  render(<PackedOrdersAccess {...(props as any)} />);
  return props;
}

describe('029 Packed Orders', () => {
  // AC5 "Shopify fulfillment moves packed orders to Shipped" is NOT true today (see AC4 integration evidence): the UI
  // must not claim it. This test guards against the false claim and keeps invoice reprint.
  it('AC5 header makes no false Shopify-exit claim; invoice reprint preserved', async () => {
    const p = packed1({ label: { status: 'blocked', code: 'LABEL_PURCHASE_DISABLED', message: 'x', fix_in: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
    await screen.findByText(/Orders packed and waiting for carrier handoff\./);
    expect(document.body).not.toHaveTextContent(/moves to Shipped/);
    const reprint = await screen.findByRole('button', { name: `Reprint invoice for ${TITLE}` });
    await act(async () => { fireEvent.click(reprint); });
    expect(p.onReprintInvoice).toHaveBeenCalledWith('order-1');
  });

  it('AC5/AC2 LABEL_PURCHASE_DISABLED → neutral status row; no Recheck, Generate, Check or Carrier Settings action', async () => {
    const p = packed1({ label: { status: 'blocked', code: 'LABEL_PURCHASE_DISABLED', message: 'Buying shipping labels in SynchroFlow is turned off…', fix_in: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
    const labelBtn = await screen.findByRole('button', { name: `Shipping label for ${TITLE}` });
    await act(async () => { fireEvent.click(labelBtn); });
    const row = await screen.findByTestId('packed-label-external');
    expect(row).toHaveTextContent(/created outside SynchroFlow/);
    expect(screen.queryByRole('button', { name: /Recheck|Generate label|Check label status|Open Carrier Settings/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(p.onGenerateLabel).not.toHaveBeenCalled();
    expect(p.onReconcileLabel).not.toHaveBeenCalled();
  });
});
