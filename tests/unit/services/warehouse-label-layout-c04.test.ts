// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C04 — one warehouse label layout.
// Every format draws: barcode first; the full human-readable address below,
// left-aligned with the FIRST BARCODE BAR (raster quiet zone excluded).
// Barcode rectangles and label dimensions are unchanged. Release D slice 2
// (A1, A2) retires the SCAN line: the barcode encodes the printed address.
import { PDFPage, PDFDocument, StandardFonts } from 'pdf-lib';
import * as barcodeGenerator from 'api-src/services/shared/barcodeGenerator';
import {
  assessWarehouseLabelFormats,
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

function expectUnderBarcodeLayout(d: Drawn, index: number, texts: Drawn['texts'], expected: { address: string[] }) {
  const image = d.images[index];
  const x0 = firstBarX(image, d.rasterWidths[index]);
  // Barcode first: every text glyph top is below the barcode bottom edge.
  for (const t of texts) expect(t.y + ascent(t.size)).toBeLessThanOrEqual(image.y + 1e-6);
  // Left-aligned with the first bar.
  for (const t of texts) expect(t.x).toBeCloseTo(x0, 3);
  // Order top → bottom: the address line(s) first, and no SCAN line anywhere.
  const ordered = [...texts].sort((a, b) => b.y - a.y).map((t) => t.text);
  expect(ordered.slice(0, expected.address.length)).toEqual(expected.address);
  expect(ordered.filter((t) => t.startsWith('SCAN'))).toEqual([]);
}

const zone = { location_code: 'B-02', type: 'bin', barcode: null, parent_location_code: 'P', address: 'A-01-PICK-02-B-02' };
const flat = { location_code: 'FLAT-1', type: 'bin', barcode: null, parent_location_code: null, address: 'FLAT-1' };

it('single 4x2 bin label: barcode, then the address it encodes, left-aligned at the first bar; barcode rect unchanged', async () => {
  const d = await capture(() => generateWarehouseLabelPdf(zone as never));
  expect(d.encoded).toEqual(['A-01-PICK-02-B-02']);
  expect(d.texts).toHaveLength(1);
  expect(d.images).toEqual([{ x: 20, y: 64, width: 248, height: 60 }]);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: ['A-01-PICK-02-B-02'] });
});

it('placard: a wrapped long address stays under the barcode', async () => {
  const LONG = 'ZONE-NORTH-AISLE-12-RACK-07-SHELF-LEVEL-04-POSITION-B-L-0001';
  const d = await capture(() => generateWarehouseLabelPdf({ ...zone, type: 'lane', zone_type: null, location_code: 'L-0001', address: LONG } as never));
  expect(d.texts).toHaveLength(2);
  expect(d.texts.map((t) => t.text).join('')).toBe(LONG);
  expect(d.encoded).toEqual([LONG]);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: d.texts.map((t) => t.text) });
  for (const t of d.texts) expect(t.y).toBeGreaterThan(0);
});

it('lane placard: barcode first, then the address title, every line aligned at the first bar', async () => {
  const d = await capture(() => generateWarehouseLabelPdf({ location_code: 'L-1', type: 'lane', barcode: null,
    parent_location_code: 'Z', address: 'ZONE-A-L-1', zone_type: 'pick' } as never, ['B-1', 'B-2']));
  expect(d.images[0].width).toBeCloseTo(595.28 - 80, 2);
  expect(d.images[0].height).toBe(80);
  expectUnderBarcodeLayout(d, 0, d.texts, { address: ['ZONE-A-L-1'] });
});

// CA-11: a Dymo barcode is 64 pt wide, so at 0.25 mm it carries four letters or so.
const short = { ...zone, location_code: 'B1', address: 'A-B1' }, tiny = { ...flat, location_code: 'F1', address: 'F1' };
it.each([['avery-5160', zone, flat], ['avery-5163', zone, flat], ['zebra-4x6', zone, flat], ['dymo-1x2', short, tiny]])('%s sheet: same order and first-bar alignment; barcode rects unchanged', async (formatId, first, second) => {
  const zones = [first, second];
  const d = await capture(() => generateWarehouseLabelSheetPdf(zones as never, formatId));
  const layout = computeWarehouseLabelSheetLayout(formatId, zones.length);
  expect(d.encoded).toEqual([first.address, second.address]);
  expect(d.texts.map((t) => t.text)).toEqual([first.address, second.address]);
  expect(d.images).toEqual(layout.slots.map((s) => s.barcode));
  layout.slots.forEach((slot, j) => {
    const own = [d.texts[j]];
    expect(own[0].x).toBeGreaterThanOrEqual(slot.frame.x);
    expect(own[0].x).toBeLessThanOrEqual(slot.frame.x + slot.frame.width);
    expectUnderBarcodeLayout(d, j, own, { address: [zones[j].address] });
    for (const t of own) expect(t.y).toBeGreaterThanOrEqual(slot.frame.y);
  });
});

// Release D slice 2 (CA-11): the narrowest bar is at least 0.25 mm, else the format is refused. Provisional until a print-and-scan test.
describe('0.25 mm minimum bar width', () => {
  const bin = (address: string) => ({ ...zone, location_code: address, address });
  const narrowestMm = (d: Drawn) => (d.images[0].width / 72 * 25.4) * 2 / d.rasterWidths[0]; // 2 px per narrowest bar (scale 2)
  const limits: [string, number][] = [['single', 27], ['avery-5160', 19], ['avery-5163', 31], ['zebra-4x6', 32], ['dymo-1x2', 4]];
  it.each(limits)('%s takes %i letters and refuses one more', async (formatId, letters) => {
    const run = (address: string) => capture(() => (formatId === 'single' ? generateWarehouseLabelPdf(bin(address) as never) : generateWarehouseLabelSheetPdf([bin(address)] as never, formatId)));
    expect(narrowestMm(await run('X'.repeat(letters)))).toBeGreaterThanOrEqual(0.25);
    await expect(run('X'.repeat(letters + 1))).rejects.toMatchObject({ code: 'LABEL_FORMAT_INCOMPATIBLE', formatId });
  });
  it('the format check gives the same answer', async () => {
    const formats = await assessWarehouseLabelFormats([bin('X'.repeat(20)), bin('X'.repeat(4))] as never);
    expect(formats).toEqual({ single: [], 'avery-5160': ['X'.repeat(20)], 'avery-5163': [], 'zebra-4x6': [], 'dymo-1x2': ['X'.repeat(20)] });
  });
});
