import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  generateUnitLabelPdf,
  unitLabelContent,
  fitBlock,
} from 'api-src/services/wms/unitLabelPdf.service';

const base = {
  lasyncro_unit_id: 'LSU-1f9bacca',
  receive_sequence: 1,
  sku: 'SNOW-001',
  product_title: 'The Complete Snowboard',
  variant_title: 'Large / Blue',
};

it('uses authoritative product and distinguishing variant text, with the exact LSU', async () => {
  expect(unitLabelContent(base)).toEqual({
    lsu: 'LSU-1f9bacca',
    product: 'The Complete Snowboard',
    variant: 'Large / Blue',
    sku: 'SNOW-001',
  });
  const pdf = await PDFDocument.load(await generateUnitLabelPdf([base]));
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(141.73, 1);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(70.87, 1);
});

it('omits meaningless default variant text and rejects missing product names', () => {
  expect(unitLabelContent({ ...base, variant_title: 'Default Title' }).variant).toBeNull();
  expect(() => unitLabelContent({ ...base, product_title: null })).toThrow('UNIT_LABEL_PRODUCT_NAME_REQUIRED');
});

it('renders one page per existing LSU without changing or minting identities', async () => {
  const second = { ...base, lasyncro_unit_id: 'LSU-e4045f34', variant_title: 'Small / Red' };
  const before = [base, second].map((unit) => unit.lasyncro_unit_id);
  const pdf = await PDFDocument.load(await generateUnitLabelPdf([base, second]));
  expect(pdf.getPageCount()).toBe(2);
  expect([base, second].map((unit) => unit.lasyncro_unit_id)).toEqual(before);
});

describe('text-fit safeguard (#1357)', () => {
  const widthOf = async () => {
    const doc = await PDFDocument.create();
    return doc.embedFont(StandardFonts.HelveticaBold);
  };
  const TEXT_W = 141.73 - 16;

  it('wraps long distinguishing variant text instead of dropping tokens', async () => {
    const font = await widthOf();
    const variant = 'Extra Extra Large / Midnight Navy Blue / Left Handed';
    const { lines } = fitBlock(variant, font, TEXT_W, 5.5, 2);
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.join(' ').replace(/…/g, '')).toBe(variant);
    for (const line of lines) expect(line).not.toContain('…');
  });

  it('keeps every rendered line inside the printable width', async () => {
    const font = await widthOf();
    const { lines, size } = fitBlock('The Complete Snowboard Collectors Edition', font, TEXT_W, 6, 2);
    for (const line of lines) expect(font.widthOfTextAtSize(line, size)).toBeLessThanOrEqual(TEXT_W);
  });

  it('never truncates: unfittable required text yields no fit at all', async () => {
    const font = await widthOf();
    expect(fitBlock('X'.repeat(400), font, TEXT_W, 6, 1)).toBeNull();
  });

  it('refuses to print a label rather than abbreviate required identification', async () => {
    const unfittable = {
      ...base,
      product_title: 'Professional All-Mountain Freeride Snowboard Limited Collectors Anniversary Edition '
        + 'With Reinforced Carbon Sidewalls And Sintered Base Finish For Advanced Backcountry Riders',
      variant_title: 'Extra Extra Large / Midnight Navy Blue Metallic Flake / Left Handed Regular Stance',
    };
    await expect(generateUnitLabelPdf([unfittable])).rejects.toThrow('UNIT_LABEL_TEXT_DOES_NOT_FIT');
    await expect(generateUnitLabelPdf([unfittable])).rejects.toThrow(/shorten the product or variant name/);
  });

  it('still prints realistic long-but-fittable product and variant text in full', async () => {
    const pdf = await PDFDocument.load(await generateUnitLabelPdf([{
      ...base,
      product_title: 'The Complete Snowboard Collectors Edition',
      variant_title: 'Extra Large / Midnight Navy / Wide',
    }]));
    expect(pdf.getPageCount()).toBe(1);
  });

  it('omits supplementary SKU without failing the label', async () => {
    const font = await widthOf();
    expect(fitBlock('S'.repeat(200), font, TEXT_W, 5, 1)).toBeNull();
    const pdf = await PDFDocument.load(await generateUnitLabelPdf([{ ...base, sku: 'S'.repeat(200) }]));
    expect(pdf.getPageCount()).toBe(1);
  });
});
