// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 closure — MI-D24 long addresses.
// Within the SAME 4x2in label, a long address wraps at a '-' segment boundary
// instead of being silently replaced by the code. The encoded barcode stays
// the existing scan identity.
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

it('a long hierarchical address wraps on the bin label and keeps the encoded identity', async () => {
  const out = await printed({ location_code: 'BIN-0001', type: 'bin', barcode: null, parent_location_code: 'S', address: LONG });
  expect(out.encoded).toEqual(['BIN-0001']);
  const caption = out.texts.filter((t) => !t.startsWith('SCAN '));
  expect(caption).toHaveLength(2);
  expect(caption.join('')).toBe(LONG);
  expect(caption[0].endsWith('-')).toBe(true);
  expect(out.texts).toContain('SCAN BIN-0001');
});

it('a long lane placard title wraps instead of reverting to the code', async () => {
  const out = await printed({ location_code: 'L-1', type: 'lane', barcode: null, parent_location_code: 'S',
    address: `${LONG}-EXTRA-LANE-SEGMENT-L-1` });
  expect(out.texts.filter((t) => !t.startsWith('SCAN ')).slice(0, 2).join('')).toBe(`${LONG}-EXTRA-LANE-SEGMENT-L-1`);
});

it('short addresses still print on one line, unchanged', async () => {
  const out = await printed({ location_code: 'B-02', type: 'bin', barcode: null, parent_location_code: 'P', address: 'A-01-PICK-02-B-02' });
  expect(out.texts).toEqual(['A-01-PICK-02-B-02', 'SCAN B-02']);
  expect(out.encoded).toEqual(['B-02']);
});

// ── MI-D24 final closure — explicit format compatibility, no silent fallback ──
import { generateWarehouseLabelSheetPdf } from 'api-src/services/wms/warehouseLabelPdf.service';
import * as labelPdf from 'api-src/services/wms/warehouseLabelPdf.service';

// 72 chars: wider than an Avery 5160 cell at the 5pt floor, fits 5163 / Zebra.
const MID = 'ZONE-NORTH-AISLE-12-RACK-07-SHELF-LEVEL-04-POSITION-B-BIN-0001-EXTRA-SEG';
const HUGE = `${MID}-WAREHOUSE-HALL-A-SUB-POSITION-LEVEL-99-FINAL-BIN-SLOT-0001-OVERFLOW`;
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

it('a compatible alternative format prints the full address with the unchanged identity', async () => {
  const png = jest.spyOn(barcodeGenerator, 'generateCode128Png');
  try {
    for (const f of ['avery-5163', 'zebra-4x6']) {
      const out = await sheet([midZone], f);
      expect(out.texts).toContain(MID);
      expect(out.texts).toContain('SCAN BIN-0001-EXTRA-SEG');
    }
    expect(png.mock.calls.map((c) => String(c[0]))).toEqual(['BIN-0001-EXTRA-SEG', 'BIN-0001-EXTRA-SEG']);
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

it('legacy flat labels stay compatible with every format and print exactly as before', async () => {
  const formats = await (labelPdf as unknown as { assessWarehouseLabelFormats: (z: unknown[]) => Promise<Record<string, string[]>> })
    .assessWarehouseLabelFormats([flatZone]);
  expect(Object.values(formats).every((bad) => bad.length === 0)).toBe(true);
  expect((await sheet([flatZone], 'avery-5160')).texts).toEqual(['FLAT-1']);
});
