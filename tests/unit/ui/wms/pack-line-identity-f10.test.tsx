/**
 * SF-PACK-INTEGRATION-F10 — Pack line identity.
 * - Hero, thumbnails and Order contents show the catalog product title and the
 *   line's own variant_title.
 * - "Default Title" and variant names redundant with the product are suppressed.
 * - Multi-variant lines sharing a SKU keep their own identity per line.
 * - Missing SKU / image fallbacks are preserved.
 * - Older payloads without variant_title still render (scan-reported variant fallback).
 * - Progress stays authoritative (server packed_quantity only).
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import PackUnitProgress, { lineVariantLabel, lineProductTitle } from '../../../../modules/wms/src/ui/components/PackUnitProgress';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

type Line = PackFreeScanResult['line_items'][number];
const small: Line = { lasyncro_line_item_id: 'line-s', lasyncro_variant_id: 'v-s', product_title: 'Merino Crew Sweater',
  variant_title: 'Small', quantity: 1, packed_quantity: 0, packable_quantity: 1, pack_scanned: false, has_tracked_unit: true,
  image_url: 'https://img.test/s.png', sku: 'MCS', lsu_outstanding_quantity: 1, generic_remaining_quantity: 0 };
const large: Line = { ...small, lasyncro_line_item_id: 'line-l', lasyncro_variant_id: 'v-l', variant_title: 'Large',
  image_url: null, sku: 'MCS' }; // shared SKU, missing image
const beanie: Line = { ...small, lasyncro_line_item_id: 'line-b', lasyncro_variant_id: 'v-b', product_title: 'Wool Beanie',
  variant_title: 'Default Title', sku: null, image_url: null }; // single-variant, missing SKU

const base: PackFreeScanResult = {
  type: 'order_opened', pick_batch_id: 'b', lasyncro_order_id: 'o', lasyncro_unit_id: null, order_complete: false,
  order_packed: false, auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null, order: null,
  line_items: [small, large, beanie],
};

function setup(initial: PackFreeScanResult, onPackFreeScan = jest.fn()) {
  render(<PackSessionPage {...({ initialFreeScanResult: initial, onPackFreeScan, onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'skipped', previous: 'printed' }), onPrintLabel: jest.fn(),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onScanNext: jest.fn() } as any)} />);
}
const scan = async (value: string) => {
  const input = screen.getByRole('textbox', { name: 'Item barcode' });
  await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); });
};
const openContents = () => fireEvent.click(screen.getByRole('button', { name: 'Order contents' }));
const contentsRow = (title: RegExp | string, n = 0) =>
  within(screen.getByRole('heading', { name: 'Order contents' }).parentElement!).getAllByText(title)[n].parentElement!;

describe('lineVariantLabel', () => {
  it('suppresses blank, Default Title and redundant names; prefers the line value', () => {
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: 'Red' })).toBe('Red');
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: 'Default Title' })).toBeNull();
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: ' default title ' })).toBeNull();
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: '' })).toBeNull();
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: 'mug' })).toBeNull();
    expect(lineVariantLabel({ product_title: 'Mug - Red', variant_title: 'Red' })).toBeNull();
    expect(lineVariantLabel({ product_title: 'Mug', variant_title: 'Blue' }, 'Red')).toBe('Blue');
    // older payload: no per-line variant_title → scan-reported fallback
    expect(lineVariantLabel({ product_title: 'Mug' }, 'Red')).toBe('Red');
    expect(lineVariantLabel({ product_title: 'Mug' })).toBeNull();
  });
  it('product title falls back when missing', () => {
    expect(lineProductTitle({ product_title: '' })).toBe('Unknown product');
    expect(lineProductTitle({ product_title: 'Mug' })).toBe('Mug');
  });
});

describe('Order contents identity', () => {
  it('multi-variant lines with a shared SKU each show their own variant; single-variant suppresses Default Title', () => {
    setup(base);
    openContents();
    expect(contentsRow('Merino Crew Sweater', 0)).toHaveTextContent('Small · MCS');
    expect(contentsRow('Merino Crew Sweater', 1)).toHaveTextContent('Large · MCS');
    const b = contentsRow('Wool Beanie');
    expect(b).not.toHaveTextContent(/default title/i);
    expect(screen.queryByText(/default title/i)).toBeNull();
  });
  it('older payload without variant_title renders product title only', () => {
    const legacy = { ...base, line_items: base.line_items.map(({ variant_title: _v, ...l }) => l as Line) };
    setup(legacy);
    openContents();
    expect(contentsRow('Merino Crew Sweater', 0).textContent).not.toMatch(/Small|Large/);
  });
});

describe('Hero and thumbnails identity', () => {
  it('the verified scan is confirmed with its own line variant (not another line\'s); thumbnails carry variant in title', async () => {
    const onPackFreeScan = jest.fn().mockResolvedValue({
      ...base, type: 'unit_resolved', lasyncro_unit_id: 'LSU-L',
      variant: { variant_title: 'Large', sku: 'MCS', image_url: null },
      line_items: [small, { ...large, packed_quantity: 1, lsu_outstanding_quantity: 0, pack_scanned: true }, beanie],
    });
    setup(base, onPackFreeScan);
    await scan('LSU-L');
    // S8.4 D02: the green confirmation names the progressed line (Large, shared SKU); the hero is the next suggestion.
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('Verified · Merino Crew Sweater · Large · LSU-L');
    const hero = screen.getByTestId('pack-unit-hero');
    expect(hero).toHaveAttribute('data-line-id', 'line-s');
    expect(within(hero).getByTestId('pack-unit-hero-title')).toHaveTextContent('Merino Crew Sweater');
    expect(hero).toHaveTextContent('Small · MCS');
    // One thumbnail per non-active line; missing image falls back to an icon.
    const titles = screen.getAllByTestId('pack-unit-thumb').map((t) => t.getAttribute('title'));
    expect(titles).toEqual(['Merino Crew Sweater · Large · 1 of 1', 'Wool Beanie · 0 of 1']);
    expect(screen.getAllByTestId('pack-unit-thumb')[0].querySelector('img')).toBeNull();
    expect(screen.getByTestId('pack-unit-progress')).toHaveAttribute('aria-label', '1 of 3 units verified');
  });

  it('a refused scan leaves progress and identity unchanged', async () => {
    setup(base, jest.fn().mockRejectedValue(new Error('pack_context_mismatch')));
    await scan('LSU-X');
    expect(screen.getByTestId('pack-unit-hero')).toHaveAttribute('data-verified', 'false'); // still the next unit to scan
    expect(screen.queryByTestId('pack-unit-confirmation')).toBeNull();
    expect(screen.getByTestId('pack-unit-progress')).toHaveAttribute('aria-label', '0 of 3 units verified');
  });

  it('component: Default Title hero shows SKU fallback only', () => {
    render(<PackUnitProgress lines={[{ ...beanie, sku: 'WBE', packed_quantity: 1 }]} latest={{ lineId: 'line-b', variantTitle: 'Default Title' }} />);
    expect(screen.getByTestId('pack-unit-hero')).toHaveTextContent(/Wool Beanie.*WBE/);
    expect(screen.getByTestId('pack-unit-hero')).not.toHaveTextContent(/default title/i);
  });
});
