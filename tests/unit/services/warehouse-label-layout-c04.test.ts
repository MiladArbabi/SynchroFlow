// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C04 — one warehouse label layout.
// Every format draws: barcode first; the full human-readable address below,
// left-aligned with the FIRST BARCODE BAR (raster quiet zone excluded); a
// separate SCAN identity line beneath when the address is not scannable.
// Barcode payload, barcode rectangles and label dimensions are unchanged.
import { PDFPage, PDFDocument, StandardFonts } from 'pdf-lib';
import * as barcodeGenerator from 'api-src/services/shared/barcodeGenerator';
import {
  generateWarehouseLabelPdf,
  generateWarehouseLabelSheetPdf,
  computeWarehouseLabelSheetLayout,
} from 'api-src/services/wms/warehouseLabelPdf.service';

const QUIET_ZONE_PX = 8; // bwip-js paddingwidth 4 × scale 2 (measured)
const pngWidth = (png: Buffer) => png.readUInt32BE(16);

type Drawn = { texts: { text: string; x: number; y: number; size: number }[]; images: { x: number; y: number; width: number; height: number }[];
  encoded: string[]; rasterWidths: number[]; pageHeights: number[] };

async function capture(run: () => Promise<unknown>): Promise<Drawn> {
  const text = jest.spyOn(PDFPage.prototype, 'drawText');
  const image = jest.spyOn(PDFPage.prototype, 'drawImage');
  const png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  try {
    await run();
    const rasters = await Promise.all(png.mock.results.map((r) => r.value as Promise<Buffer>));
    return {
      texts: text.mock.calls.map((c) => ({ text: String(c[0]), x: (c[1] as any).x, y: (c[1] as any).y, size: (c[1] as any).size })),
      images: image.mock.calls.map((c) => c[1] as any),
      encoded: png.mock.calls.map((c) => String(c[0])),
      rasterWidths: rasters.map(pngWidth),
      pageHeights: [],
    };
  } finally { text.mockRestore(); image.mockRestore(); png.mockRestore(); }
}

let ascent: (size: number) => number;
beforeAll(async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold);
  ascent = (size) => font.heightAtSize(size, { descender: false });
});

const firstBarX = (image: Drawn['images'][number], rasterWidth: number) => image.x + image.width * QUIET_ZONE_PX / rasterWidth;

function expectUnderBarcodeLayout(d: Drawn, index: number, texts: Drawn['texts'], expected: { address: string[]; scan: string | null }) {
  const image = d.images[index];
  const x0 = firstBarX(image, d.rasterWidths[index]);
  // Barcode first: every text glyph top is below the barcode bottom edge.
  for (const t of texts) expect(t.y + ascent(t.size)).toBeLessThanOrEqual(image.y + 1e-6);
  // Left-aligned with the first bar.
  for (const t of texts) expect(t.x).toBeCloseTo(x0, 3);
  // Order top → bottom: address line(s), then the SCAN identity.
  const ordered = [...texts].sort((a, b) => b.y - a.y).map((t) => t.text);
  expect(ordered.slice(0, expected.address.length + (expected.scan ? 1 : 0)))
    .toEqual([...expected.address, ...(expected.scan ? [expected.scan] : [])]);
}

const zone = { location_code: 'B-02', type: 'bin', barcode: null, parent_location_code: 'P', address: 'A-01-PICK-02-B-02' };
const flat = { location_code: 'FLAT-1', type: 'bin', barcode: null, parent_location_code: null, address: 'FLAT-1' };

it('single 4x2 bin label: barcode, address, SCAN — left-aligned at the first bar; payload and barcode rect unchanged', async () => {
  const d = await capture(() => generateWarehouseLabelPdf(zone as never));
  expect(d.encoded).toEqual(['B-02']);
  expect(d.images).toEqual([{ x: 20, y: 64, width: 248, height: 60 }]);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: ['A-01-PICK-02-B-02'], scan: 'SCAN B-02' });
});

it('single label: a wrapped long address stays under the barcode with SCAN beneath', async () => {
  const LONG = 'ZONE-NORTH-AISLE-12-RACK-07-SHELF-LEVEL-04-POSITION-B-BIN-0001';
  const d = await capture(() => generateWarehouseLabelPdf({ ...zone, location_code: 'BIN-0001', address: LONG } as never));
  const address = d.texts.filter((t) => !t.text.startsWith('SCAN '));
  expect(address.map((t) => t.text).join('')).toBe(LONG);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: address.sort((a, b) => b.y - a.y).map((t) => t.text), scan: 'SCAN BIN-0001' });
  for (const t of d.texts) expect(t.y).toBeGreaterThan(0);
});

it('lane placard: barcode first, then the address title and SCAN, every line aligned at the first bar', async () => {
  const d = await capture(() => generateWarehouseLabelPdf({ location_code: 'L-1', type: 'lane', barcode: null,
    parent_location_code: 'Z', address: 'ZONE-A-L-1', zone_type: 'pick' } as never, ['B-1', 'B-2']));
  expect(d.images[0].width).toBeCloseTo(595.28 - 80, 2);
  expect(d.images[0].height).toBe(80);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: ['ZONE-A-L-1'], scan: 'SCAN L-1' });
});

it.each(['avery-5160', 'avery-5163', 'zebra-4x6', 'dymo-1x2'])('%s sheet: same order and first-bar alignment; barcode rects unchanged', async (formatId) => {
  const zones = [zone, flat];
  const d = await capture(() => generateWarehouseLabelSheetPdf(zones as never, formatId));
  const layout = computeWarehouseLabelSheetLayout(formatId, zones.length);
  expect(d.encoded).toEqual(['B-02', 'FLAT-1']);
  expect(d.images).toEqual(layout.slots.map((s) => s.barcode));
  layout.slots.forEach((slot, j) => {
    const inFrame = d.texts.filter((t) => t.x >= slot.frame.x && t.x <= slot.frame.x + slot.frame.width
      && t.y >= slot.frame.y && t.y <= slot.frame.y + slot.frame.height
      && (layout.perPage > 1 || d.texts.indexOf(t) >= (j === 0 ? 0 : 2)));
    const own = layout.perPage > 1 ? inFrame : d.texts.slice(j === 0 ? 0 : 2, j === 0 ? 2 : 3);
    expectUnderBarcodeLayout(d, j, own, j === 0 ? { address: ['A-01-PICK-02-B-02'], scan: 'SCAN B-02' } : { address: ['FLAT-1'], scan: null });
    for (const t of own) expect(t.y).toBeGreaterThanOrEqual(slot.frame.y);
  });
});
