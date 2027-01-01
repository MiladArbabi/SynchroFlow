// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C04 — the print preview matches the
// printed label: barcode first (no duplicate human-readable text inside the
// barcode), the full address beneath it left-aligned with the first bar
// (zero quiet-zone margin in the preview raster). Release D slice 2 retires
// the SCAN line: the barcode encodes the address that is printed.
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import JsBarcode from 'jsbarcode';

jest.mock('jsbarcode', () => jest.fn());
import { PrintPreviewPanel, type LabelFormat } from '../../../../modules/floor-planning/src/ui/components/PrintPreviewPanel';

const FORMATS: LabelFormat[] = [
  { id: 'avery-5160', label: 'Avery 5160 · 24/sheet', labelsPerSheet: 24, columns: 3, labelWidthMm: 66, labelHeightMm: 25, paperSize: 'A4' },
];
afterEach(() => cleanup());

it('preview label: barcode without embedded text, then the left-aligned address it encodes, and nothing else', () => {
  render(<PrintPreviewPanel formats={FORMATS} defaultFormatId="avery-5160" emptyMessage="none" onBatchPrint={jest.fn()}
    items={[{ id: 'B-02', code: 'A-01-PICK-02-B-02', caption: 'A-01-PICK-02-B-02' }]} />);
  const cell = screen.getByTestId('print-label-B-02');
  expect(JsBarcode).toHaveBeenCalledWith(expect.anything(), 'A-01-PICK-02-B-02',
    expect.objectContaining({ format: 'CODE128', displayValue: false, margin: 0 }));
  const lines = Array.from(cell.querySelectorAll('[data-label-line]'));
  expect(lines.map((l) => [l.getAttribute('data-label-line'), l.textContent]))
    .toEqual([['address', 'A-01-PICK-02-B-02']]);
  expect(cell).not.toHaveTextContent('SCAN');
  for (const l of lines) expect(getComputedStyle(l).textAlign).toBe('left');
  expect(getComputedStyle(cell).alignItems).toBe('stretch');
});

// Release D slice 2 (L4): the map changed after the preview was drawn.
it('a stale selection says that no label was generated, also after the new address has loaded, until the next attempt', async () => {
  const print = jest.fn().mockResolvedValueOnce({ outcome: 'stale' }).mockResolvedValueOnce({ outcome: 'dispatched', printerName: 'Zebra' });
  const check = jest.fn().mockResolvedValue({ 'avery-5160': [] });
  const panel = (address: string) => <PrintPreviewPanel formats={FORMATS} defaultFormatId="avery-5160" emptyMessage="none"
    onBatchPrint={print} onCheckFormats={check} items={[{ id: 'B-02', code: address, caption: address }]} />;
  const { rerender } = render(panel('A-01-B-02'));
  const button = () => screen.getByRole('button', { name: 'Print sheet' });
  await waitFor(() => expect(button()).toBeEnabled());
  fireEvent.click(button());
  expect(await screen.findByRole('alert')).toHaveTextContent('Some locations changed, so no label was generated.');
  rerender(panel('A-02-B-02'));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2)); // another address is another barcode
  expect(screen.getByRole('alert')).toBeInTheDocument();
  await waitFor(() => expect(button()).toBeEnabled());
  fireEvent.click(button());
  expect(await screen.findByText('Sent to Zebra')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
