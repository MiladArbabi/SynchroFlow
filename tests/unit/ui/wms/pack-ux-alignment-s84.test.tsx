/**
 * SF-S8.4 — Pack UX alignment (lsu_progressive_adoption_decision_contract.md "Pack UX alignment (S8.4)" + S8.4 D01–D03).
 *
 * Regression contract (UI only; server verification, custody and parcel semantics are unchanged and covered elsewhere):
 *  A1  Hero = the next suggested active product (first incomplete line), never a verified duplicate.
 *  A2  Hero carries quantity progress for its line ("n of m") instead of one image per unit.
 *  A3  One thumbnail per NON-active product line; none for the hero line; completed green, pending neutral.
 *  A4  Single-product orders render no thumbnail strip.
 *  A5  The last server-verified scan is confirmed in green with its authoritative identity (LSU or scanned barcode).
 *  A6  Hero identifiers: variant · SKU (· barcode when the payload carries one).
 *  A7  Unrestricted scan order: verifying a non-suggested line confirms it and the suggestion stays put.
 *  D1  Desktop: two equal panels — left contents ledger + packages, right active execution; no redundant Contents button.
 *  D2  Mobile: single column; ledger stays one tap away in the Contents sheet.
 *  E1  Single-order batch: PackOrderPicker opens the order once through the guarded open() flow.
 *  E2  No auto-open for multi-order batches, held/packed/peer orders, or when a resume target exists.
 *  E3  An auto-open refusal keeps the operator on the picker with the server's reason; no retry loop.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import PackOrderPicker from '../../../../modules/wms/src/ui/components/PackOrderPicker';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

type Line = PackFreeScanResult['line_items'][number];
const red: Line = { lasyncro_line_item_id: 'line-red', lasyncro_variant_id: 'v-red', product_title: 'Red Mug', variant_title: 'Large',
  quantity: 2, packed_quantity: 0, packable_quantity: 2, pack_scanned: false, has_tracked_unit: true,
  image_url: 'https://img.test/red.png', sku: 'MUG-R', barcode: '4006381333931', lsu_outstanding_quantity: 2, generic_remaining_quantity: 0 };
const blue: Line = { ...red, lasyncro_line_item_id: 'line-blue', lasyncro_variant_id: 'v-blue', product_title: 'Blue Mug',
  variant_title: null, quantity: 1, packable_quantity: 1, image_url: null, sku: 'MUG-B', barcode: null, lsu_outstanding_quantity: 1 };
const scarf: Line = { ...blue, lasyncro_line_item_id: 'line-scarf', lasyncro_variant_id: 'v-s', product_title: 'Linen Scarf',
  sku: 'LSC', has_tracked_unit: false, lsu_outstanding_quantity: 0, generic_remaining_quantity: 1 };

const base = (lines: Line[]): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'b', lasyncro_order_id: 'o', lasyncro_unit_id: null, order_complete: false,
  order_packed: false, auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null, order: null,
  line_items: lines,
});
const resolved = (lines: Line[], unit: string): PackFreeScanResult => ({ ...base(lines), type: 'unit_resolved', lasyncro_unit_id: unit });

const setDesktop = (on: boolean) => {
  (window as any).matchMedia = on
    ? (q: string) => ({ matches: true, media: q, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })
    : undefined;
};
afterEach(() => setDesktop(false));

function setup(initial: PackFreeScanResult, extra: Record<string, unknown> = {}) {
  const props = { initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'skipped', previous: 'printed' }), onPrintLabel: jest.fn(),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onScanNext: jest.fn(), ...extra };
  render(<PackSessionPage {...(props as any)} />);
  return props;
}
const scan = async (value: string) => {
  const input = screen.getByRole('textbox', { name: 'Item barcode' });
  await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); });
};
const hero = () => screen.getByTestId('pack-unit-hero');
const thumbs = () => screen.queryAllByTestId('pack-unit-thumb');

describe('D02 — active product presentation', () => {
  it('A1/A2/A3/A6 — hero is the next incomplete line with quantity progress; other lines are one thumbnail each', () => {
    setup(base([red, blue]));
    expect(hero()).toHaveAttribute('data-line-id', 'line-red');
    expect(within(hero()).getByTestId('pack-unit-hero-qty')).toHaveTextContent('0 of 2');
    expect(hero()).toHaveTextContent('Large · MUG-R · 4006381333931'); // D05 barcode from the read model
    expect(thumbs()).toHaveLength(1);
    expect(thumbs()[0]).toHaveAttribute('data-line-id', 'line-blue');
    expect(thumbs()[0]).toHaveAttribute('data-verified', 'false');
    expect(thumbs().some((t) => t.getAttribute('data-line-id') === 'line-red')).toBe(false);
  });

  it('A4 — a single-product order (even with repeated units) shows no thumbnail strip', () => {
    setup(base([red]));
    expect(thumbs()).toHaveLength(0);
    expect(screen.queryByRole('list', { name: 'Products in this order' })).toBeNull();
    expect(within(hero()).getByTestId('pack-unit-hero-qty')).toHaveTextContent('0 of 2');
  });

  it('A5/A3 — verifying the last unit of a line confirms it in green and moves the hero; completed thumbnail is green', async () => {
    const onPackFreeScan = jest.fn().mockResolvedValueOnce(resolved([red, { ...blue, packed_quantity: 1, pack_scanned: true,
      lsu_outstanding_quantity: 0 }], 'LSU-BLUE0001'));
    setup(base([blue, red]), { onPackFreeScan });
    expect(hero()).toHaveAttribute('data-line-id', 'line-blue');
    await scan('LSU-BLUE0001');
    const confirmation = screen.getByTestId('pack-unit-confirmation');
    expect(confirmation).toHaveTextContent('Blue Mug');
    expect(confirmation).toHaveTextContent('LSU-BLUE0001');
    expect(hero()).toHaveAttribute('data-line-id', 'line-red');
    expect(thumbs()).toHaveLength(1);
    expect(thumbs()[0]).toHaveAttribute('data-line-id', 'line-blue');
    expect(thumbs()[0]).toHaveAttribute('data-verified', 'true');
  });

  it('A5 — a product-barcode verification is confirmed with the scanned value the server accepted', async () => {
    const onPackCountConfirm = jest.fn().mockResolvedValue({ lines: [{ lasyncro_line_item_id: 'line-scarf', packed_quantity: 1,
      packable_quantity: 1, pack_scanned: true, lsu_outstanding_quantity: 0, generic_remaining_quantity: 0 }] });
    setup(base([scarf, red]), { onPackCountConfirm });
    await scan('5012345678900');
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('Linen Scarf');
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('5012345678900');
  });

  it('A7 — unrestricted order: verifying a non-suggested line confirms it while the suggestion stays on the open line', async () => {
    const onPackFreeScan = jest.fn().mockResolvedValueOnce(resolved([blue, { ...red, packed_quantity: 1, lsu_outstanding_quantity: 1 }], 'LSU-RED00001'));
    setup(base([blue, red]), { onPackFreeScan });
    await scan('LSU-RED00001');
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('Red Mug');
    expect(hero()).toHaveAttribute('data-line-id', 'line-blue');
    const redThumb = thumbs().find((t) => t.getAttribute('data-line-id') === 'line-red')!;
    expect(redThumb).toHaveAttribute('data-verified', 'false'); // 1 of 2: still pending
    expect(redThumb).toHaveTextContent('1/2');
  });

  it('a refused scan shows no confirmation', async () => {
    setup(base([red, blue]), { onPackFreeScan: jest.fn().mockResolvedValue({ error: 'not_picked', message: 'Not picked' }) });
    await scan('LSU-RED00001');
    expect(screen.queryByTestId('pack-unit-confirmation')).toBeNull();
  });
});

describe('D01 — responsive workspace', () => {
  it('D1 — desktop: left panel holds the contents ledger; no redundant Contents button', () => {
    setDesktop(true);
    setup(base([red, blue]));
    const left = screen.getByTestId('pack-workspace-ledger');
    expect(within(left).getByTestId('pack-contents-ledger')).toBeInTheDocument();
    expect(left.closest('.MuiDrawer-root, .MuiModal-root')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Order contents' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Item barcode' })).toBeInTheDocument();
  });

  it('D2 — mobile: single column; the ledger is one tap away in the Contents sheet', () => {
    setup(base([red, blue]));
    expect(screen.queryByTestId('pack-workspace-ledger')).toBeNull();
    expect(screen.queryByTestId('pack-contents-ledger')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Order contents' }));
    expect(screen.getByTestId('pack-contents-ledger')).toBeInTheDocument();
  });
});

describe('D03 — contextual entry', () => {
  const order = (id: string, extra: Record<string, unknown> = {}) => ({ lasyncro_order_id: id, external_order_id: `#${id}`, external_order_name: `#${id}`,
    wms_barcode: null, total_price: 1, currency: 'EUR', warehouse_status: 'picked', packable: true,
    line_items: [{ ...scarf, lasyncro_order_id: id }], ...extra });
  const renderPicker = (orders: unknown[], extra: Record<string, unknown> = {}) => {
    const onOpenOrder = jest.fn().mockResolvedValue(undefined);
    render(<PackOrderPicker batchId="b" onFetchOrders={jest.fn().mockResolvedValue(orders)} onOpenOrder={onOpenOrder} {...extra} />);
    return onOpenOrder;
  };

  it('E1 — a single-order batch opens its order once, through open()', async () => {
    const onOpenOrder = renderPicker([order('o1')]);
    await waitFor(() => expect(onOpenOrder).toHaveBeenCalledWith('o1'));
    await act(async () => { await Promise.resolve(); });
    expect(onOpenOrder).toHaveBeenCalledTimes(1);
  });

  it('E2 — multi-order batches stay scan-ready (no auto-open)', async () => {
    const onOpenOrder = renderPicker([order('o1'), order('o2')]);
    await screen.findByRole('button', { name: 'Pack order #o1' });
    expect(onOpenOrder).not.toHaveBeenCalled();
  });

  it('E2 — a held or packed single order is not auto-opened', async () => {
    const held = renderPicker([order('o1', { packable: false })]);
    await screen.findByText(/needs an owner decision/i);
    expect(held).not.toHaveBeenCalled();
  });

  it('E2 — an order held by another operator is not auto-opened (takeover stays explicit)', async () => {
    const onOpenOrder = renderPicker([order('o1')], { onFetchQueue: jest.fn().mockResolvedValue([{ lasyncro_order_id: 'o1',
      pick_batch_id: 'b', warehouse_status: 'packing', packable: true, pack_state: 'ready', session_state: 'held_by_other',
      session: { id: 's', operator_id: 7 } }]) });
    await screen.findByText(/being packed by operator 7/i);
    expect(onOpenOrder).not.toHaveBeenCalled();
  });

  it('E2 — a resume target wins: it is opened, nothing else', async () => {
    const onOpenOrder = renderPicker([order('o1')], { resumeOrderId: 'o1' });
    await waitFor(() => expect(onOpenOrder).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(onOpenOrder).toHaveBeenCalledTimes(1);
  });

  it('E3 — a refused auto-open keeps the picker with the reason and does not retry', async () => {
    const onOpenOrder = jest.fn().mockRejectedValue({ response: { data: { error: 'PACK_X', message: 'Order is held' } } });
    render(<PackOrderPicker batchId="b" onFetchOrders={jest.fn().mockResolvedValue([order('o1')])} onOpenOrder={onOpenOrder} />);
    await screen.findByRole('button', { name: 'Pack order #o1' });
    await waitFor(() => expect(onOpenOrder).toHaveBeenCalledTimes(1));
    await screen.findByRole('alert');
    expect(onOpenOrder).toHaveBeenCalledTimes(1);
  });
});
