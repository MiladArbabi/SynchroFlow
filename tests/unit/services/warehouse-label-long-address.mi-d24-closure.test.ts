// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 closure — MI-D24 long addresses.
// A long address wraps at a '-' segment boundary instead of being silently
// replaced by the code. Release D slice 2: the barcode encodes the address and
// has no SCAN line, and bars under 0.25 mm refuse a format (CA-11), so the
// longest addresses fit the A4 placard only.
import { PDFPage } from 'pdf-lib';
import * as barcodeGenerator from 'api-src/services/shared/barcodeGenerator';
import { generateWarehouseLabelPdf } from 'api-src/services/wms/warehouseLabelPdf.service';

const LONG = 'ZONE-NORTH-AISLE-12-RACK-07-SHELF-LEVEL-04-POSITION-B-BIN-0001';

async function printed(zone: Record<string, unknown>) {
  const text = jest.spyOn(PDFPage.prototype, 'drawText');
  const png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  try {
    await generateWarehouseLabelPdf(zone as never);
    return { texts: text.mock.calls.map((c) => String(c[0])), encoded: png.mock.calls.map((c) => String(c[0])) };
  } finally { text.mockRestore(); png.mockRestore(); }
}

it('a long hierarchical address is refused on the bin label: its bars would be too narrow', async () => {
  await expect(printed({ location_code: 'BIN-0001', type: 'bin', barcode: null, parent_location_code: 'S', address: LONG }))
    .rejects.toMatchObject({ code: 'LABEL_FORMAT_INCOMPATIBLE', formatId: 'single', incompatible: ['BIN-0001'] });
});

it('a long lane placard title wraps instead of reverting to the code', async () => {
  const out = await printed({ location_code: 'L-1', type: 'lane', barcode: null, parent_location_code: 'S',
    address: LONG });
  expect(out.texts).toHaveLength(2);
  expect(out.texts.join('')).toBe(LONG);
  expect(out.texts[0].endsWith('-')).toBe(true);
  expect(out.encoded).toEqual([LONG]);
});

it('short addresses still print on one line, unchanged', async () => {
  const out = await printed({ location_code: 'B-02', type: 'bin', barcode: null, parent_location_code: 'P', address: 'A-01-PICK-02-B-02' });
  expect(out.texts).toEqual(['A-01-PICK-02-B-02']);
  expect(out.encoded).toEqual(['A-01-PICK-02-B-02']);
});

// ── MI-D24 final closure — explicit format compatibility, no silent fallback ──
import { generateWarehouseLabelSheetPdf } from 'api-src/services/wms/warehouseLabelPdf.service';
import * as labelPdf from 'api-src/services/wms/warehouseLabelPdf.service';

// 26 chars: bars too narrow on an Avery 5160 cell, fits 5163 / Zebra / 4x2.
const MID = 'AISLE-12-RACK-07-BIN-0001X';
const HUGE = `${LONG}-WAREHOUSE-HALL-A-SUB-POSITION-LEVEL-99-FINAL-BIN-SLOT-0001-OVERFLOW`;
const midZone = { location_code: 'BIN-0001-EXTRA-SEG', type: 'bin', barcode: null, parent_location_code: 'P', address: MID };
const flatZone = { location_code: 'FLAT-1', type: 'bin', barcode: null, parent_location_code: null, address: 'FLAT-1' };

async function sheet(zones: Record<string, unknown>[], formatId: string) {
  const text = jest.spyOn(PDFPage.prototype, 'drawText');
  try {
    const pdf = await generateWarehouseLabelSheetPdf(zones as never, formatId);
    return { pdf, texts: text.mock.calls.map((c) => String(c[0])) };
  } finally { text.mockRestore(); }
}

it('an incompatible sheet format is rejected — the code is never silently substituted', async () => {
  await expect(sheet([midZone], 'avery-5160')).rejects.toMatchObject({
    code: 'LABEL_FORMAT_INCOMPATIBLE', formatId: 'avery-5160', incompatible: ['BIN-0001-EXTRA-SEG'] });
});

it('a mixed selection with one incompatible label rejects the whole sheet (no partial print)', async () => {
  await expect(sheet([flatZone, midZone], 'avery-5160')).rejects.toMatchObject({ incompatible: ['BIN-0001-EXTRA-SEG'] });
});

it('a compatible alternative format prints and encodes the full address', async () => {
  const png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  try {
    for (const f of ['avery-5163', 'zebra-4x6']) {
      const out = await sheet([midZone], f);
      expect(out.texts).toEqual([MID]);
    }
    expect(png.mock.calls.map((c) => String(c[0]))).toEqual([MID, MID]);
  } finally { png.mockRestore(); }
});

it('the single 4x2 label rejects an address that cannot fit even on two lines', async () => {
  await expect(generateWarehouseLabelPdf({ ...midZone, address: HUGE } as never))
    .rejects.toMatchObject({ code: 'LABEL_FORMAT_INCOMPATIBLE', incompatible: ['BIN-0001-EXTRA-SEG'] });
});

it('compatibility assessment is the same decision generation makes, per format', async () => {
  const assess = (labelPdf as unknown as { assessWarehouseLabelFormats: (z: unknown[]) => Promise<Record<string, string[]>> })
    .assessWarehouseLabelFormats;
  const formats = await assess([flatZone, midZone]);
  expect(formats['avery-5160']).toEqual(['BIN-0001-EXTRA-SEG']);
  expect(formats['dymo-1x2']).toContain('BIN-0001-EXTRA-SEG');
  expect(formats['avery-5163']).toEqual([]);
  expect(formats['zebra-4x6']).toEqual([]);
  for (const [formatId, bad] of Object.entries(formats)) {
    if (formatId === 'single') continue;
    if (bad.length) await expect(sheet([flatZone, midZone], formatId)).rejects.toMatchObject({ incompatible: bad });
    else await expect(sheet([flatZone, midZone], formatId)).resolves.toBeTruthy();
  }
});

// Superseded by CA-11: FLAT-1 used to fit Dymo as well, with bars of 0.21 mm.
it('flat labels stay compatible with every format whose bars are wide enough, and print as before', async () => {
  const formats = await (labelPdf as unknown as { assessWarehouseLabelFormats: (z: unknown[]) => Promise<Record<string, string[]>> })
    .assessWarehouseLabelFormats([flatZone]);
  expect(formats).toEqual({ single: [], 'avery-5160': [], 'avery-5163': [], 'zebra-4x6': [], 'dymo-1x2': ['FLAT-1'] });
  expect((await sheet([flatZone], 'avery-5160')).texts).toEqual(['FLAT-1']);
});
