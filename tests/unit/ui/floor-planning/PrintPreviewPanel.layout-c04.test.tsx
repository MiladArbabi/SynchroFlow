// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C04 — the print preview matches the
// printed label: barcode first (no duplicate human-readable text inside the
// barcode), the full address beneath it left-aligned with the first bar
// (zero quiet-zone margin in the preview raster), then the SCAN identity.
import { render, screen, cleanup } from '@testing-library/react';
import JsBarcode from 'jsbarcode';

jest.mock('jsbarcode', () => jest.fn());
import { PrintPreviewPanel, type LabelFormat } from '../../../../modules/floor-planning/src/ui/components/PrintPreviewPanel';

const FORMATS: LabelFormat[] = [
  { id: 'avery-5160', label: 'Avery 5160 · 24/sheet', labelsPerSheet: 24, columns: 3, labelWidthMm: 66, labelHeightMm: 25, paperSize: 'A4' },
];
afterEach(() => cleanup());

it('preview label: barcode without embedded text, then left-aligned address and SCAN line', () => {
  render(<PrintPreviewPanel formats={FORMATS} defaultFormatId="avery-5160" emptyMessage="none" onBatchPrint={jest.fn()}
    items={[{ id: 'B-02', code: 'B-02', caption: 'A-01-PICK-02-B-02', scanLine: 'SCAN B-02' }]} />);
  const cell = screen.getByTestId('print-label-B-02');
  expect(JsBarcode).toHaveBeenCalledWith(expect.anything(), 'B-02',
    expect.objectContaining({ format: 'CODE128', displayValue: false, margin: 0 }));
  const lines = Array.from(cell.querySelectorAll('[data-label-line]'));
  expect(lines.map((l) => [l.getAttribute('data-label-line'), l.textContent]))
    .toEqual([['address', 'A-01-PICK-02-B-02'], ['scan', 'SCAN B-02']]);
  for (const l of lines) expect(getComputedStyle(l).textAlign).toBe('left');
  expect(getComputedStyle(cell).alignItems).toBe('stretch');
});
