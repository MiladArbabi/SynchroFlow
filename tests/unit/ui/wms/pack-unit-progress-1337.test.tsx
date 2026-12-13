/**
 * SF-PACK-UX-1337 (B) — visual scan progression.
 * - S8.4 D02: the next suggested product is the hero (with quantity progress); each other product is one thumbnail;
 *   the latest server-verified scan is confirmed in green.
 * - Verified thumbnails keep a check; unverified ones are visually distinct.
 * - Identity is the order line the verified unit counted toward — correct even when two lines share a SKU.
 * - Only authoritative results move progress (a refused scan changes nothing).
 * - Image fallback; gallery rendered in the main column (no drawer needed at any width).
 * - Completion banner uses theme tokens (readable in light and dark).
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import PackUnitProgress, { progressedLine, unitSlots } from '../../../../modules/wms/src/ui/components/PackUnitProgress';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

type Line = PackFreeScanResult['line_items'][number];
const red: Line = { lasyncro_line_item_id: 'line-red', lasyncro_variant_id: 'v-red', product_title: 'Red Mug', quantity: 2,
  packed_quantity: 0, packable_quantity: 2, pack_scanned: false, has_tracked_unit: true, image_url: 'https://img.test/red.png',
  sku: 'MUG', lsu_outstanding_quantity: 2, generic_remaining_quantity: 0 };
const blue: Line = { ...red, lasyncro_line_item_id: 'line-blue', lasyncro_variant_id: 'v-blue', product_title: 'Blue Mug', quantity: 1,
  packable_quantity: 1, image_url: null, lsu_outstanding_quantity: 1 }; // same SKU on purpose

const base: PackFreeScanResult = {
  type: 'order_opened', pick_batch_id: 'b', lasyncro_order_id: 'o', lasyncro_unit_id: null, order_complete: false,
  order_packed: false, auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null, order: null,
  line_items: [red, blue],
};
const after = (redPacked: number, bluePacked: number, unit: string, variant: string): PackFreeScanResult => ({
  ...base, type: 'unit_resolved', lasyncro_unit_id: unit, variant: { variant_title: variant, sku: 'MUG', image_url: null },
  line_items: [{ ...red, packed_quantity: redPacked, lsu_outstanding_quantity: 2 - redPacked },
    { ...blue, packed_quantity: bluePacked, lsu_outstanding_quantity: 1 - bluePacked }],
});

const scan = async (value: string) => {
  const input = screen.getByRole('textbox', { name: 'Item barcode' });
  await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); });
};
const thumbs = () => screen.getAllByTestId('pack-unit-thumb');

function setup(onPackFreeScan: jest.Mock) {
  render(<PackSessionPage {...({ initialFreeScanResult: base, onPackFreeScan, onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'skipped', previous: 'printed' }), onPrintLabel: jest.fn(),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onScanNext: jest.fn() } as any)} />);
}

describe('model', () => {
  it('slots follow server-confirmed quantities; the progressed line is the one whose packed quantity grew', () => {
    expect(unitSlots([{ ...red, packed_quantity: 1 }, blue]).map((s) => s.verified)).toEqual([true, false, false]);
    expect(progressedLine([red, blue], [red, { ...blue, packed_quantity: 1 }])).toBe('line-blue');
    expect(progressedLine([red, blue], [red, blue])).toBeNull();
    expect(progressedLine([red, blue], [{ ...red, packed_quantity: 1 }, { ...blue, packed_quantity: 1 }])).toBeNull();
  });
});

describe('PackSessionPage gallery', () => {
  // S8.4 D02: the hero is the next suggested product with quantity progress; other products are one thumbnail each.
  it('before any verification: the hero is the next product; every other product is one unverified thumbnail', () => {
    setup(jest.fn());
    expect(screen.getByTestId('pack-unit-hero')).toHaveAttribute('data-verified', 'false');
    expect(screen.getByTestId('pack-unit-hero')).toHaveTextContent(/scan next/i);
    expect(screen.getByTestId('pack-unit-hero-qty')).toHaveTextContent('0 of 2');
    expect(thumbs().map((t) => [t.getAttribute('data-line-id'), t.getAttribute('data-verified')])).toEqual([['line-blue', 'false']]);
    expect(screen.getByTestId('pack-unit-progress')).toHaveAttribute('aria-label', '0 of 3 units verified');
  });

  it('each verification is confirmed in green by its own line (not SKU); completed products turn green', async () => {
    const onPackFreeScan = jest.fn()
      .mockResolvedValueOnce(after(0, 1, 'LSU-blue0001', 'Blue'))
      .mockResolvedValueOnce(after(1, 1, 'LSU-red00001', 'Red'));
    setup(onPackFreeScan);

    await scan('LSU-blue0001');
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('Blue Mug'); // shared SKU, still correct
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('LSU-blue0001');
    expect(screen.getByTestId('pack-unit-hero')).toHaveAttribute('data-line-id', 'line-red');
    const blueThumb = thumbs()[0];
    expect(blueThumb).toHaveAttribute('data-line-id', 'line-blue');
    expect(blueThumb).toHaveAttribute('data-verified', 'true');
    expect(within(blueThumb).getByLabelText('verified')).toBeInTheDocument();
    expect(blueThumb.querySelector('img')).toBeNull(); // image fallback (icon)

    await scan('LSU-red00001');
    expect(screen.getByTestId('pack-unit-confirmation')).toHaveTextContent('Red Mug');
    const hero = screen.getByTestId('pack-unit-hero');
    expect(hero).toHaveAttribute('data-line-id', 'line-red'); // 1 of 2: still the next suggestion
    expect(within(hero).getByTestId('pack-unit-hero-qty')).toHaveTextContent('1 of 2');
    expect(hero.querySelector('img')).toHaveAttribute('src', 'https://img.test/red.png');
    expect(screen.getByTestId('pack-unit-progress')).toHaveAttribute('aria-label', '2 of 3 units verified');
  });

  it('a refused scan never moves progress (authoritative only)', async () => {
    setup(jest.fn().mockResolvedValue({ error: 'not_picked', message: 'Not picked' }));
    await scan('LSU-red00001');
    expect(screen.getByTestId('pack-unit-hero')).toHaveAttribute('data-verified', 'false');
    expect(thumbs().every((t) => t.getAttribute('data-verified') === 'false')).toBe(true);
  });

  it('gallery is in the main column — visible without opening the Order contents drawer', () => {
    setup(jest.fn());
    expect(screen.getByTestId('pack-unit-progress')).toBeVisible();
    expect(screen.getByTestId('pack-unit-progress').closest('.MuiDrawer-root, .MuiModal-root')).toBeNull(); // not in a drawer
  });

  it('status banner uses theme tokens, not hard-coded light-only colours', () => {
    setup(jest.fn());
    const banner = screen.getByTestId('pack-status-banner');
    expect(banner).toHaveAttribute('data-tone', 'ok');
    expect(banner).toHaveStyle({ backgroundColor: 'var(--confirm-ghost)' });
  });
});

it('PackUnitProgress renders nothing for an order without units', () => {
  const { container } = render(<PackUnitProgress lines={[]} latest={null} />);
  expect(container).toBeEmptyDOMElement();
});
