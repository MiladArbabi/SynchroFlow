// apps/backend/src/services/wms/unitLabelPdf.service.ts
//
// WM-46 — Unit Label PDF Generator
// ----------------------------------
// Generates a thermal-format PDF (50mm × 25mm per page) for LSU- unit labels.
// One page per unit — operator prints to thermal printer from browser dialog.
//
// Canonical #1357 layout: scannable LSU, matching readable LSU, authoritative
// product name and distinguishing variant text. One page per existing unit.
//
// Uses same bwip-js + pdf-lib stack as invoicePdf.service.ts (WM-34).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import bwipjs from 'bwip-js';
import { Knex } from 'knex';

// 50mm × 25mm in points (1mm = 2.8346pt)
const LABEL_W = 141.73;
const LABEL_H =  70.87;
const BLACK   = rgb(0, 0, 0);
const GREY    = rgb(0.45, 0.45, 0.45);

async function generateCode128Png(value: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    bwipjs.toBuffer(
      {
        bcid: 'code128',
        text: value,
        scale: 2,
        height: 10,
        includetext: false,
        paddingwidth: 4,
        paddingheight: 2,
      },
      (err, png) => { if (err) reject(err); else resolve(png); }
    );
  });
}

export interface UnitLabelInput {
  lasyncro_unit_id: string;
  receive_sequence?: number;
  sku: string | null;
  product_title: string | null;
  variant_title: string | null;
}

export function unitLabelContent(unit: UnitLabelInput) {
  const product = unit.product_title?.trim();
  if (!product) throw new Error('UNIT_LABEL_PRODUCT_NAME_REQUIRED');
  const variant = unit.variant_title?.trim();
  return {
    lsu: unit.lasyncro_unit_id,
    product,
    variant: variant && variant.toLowerCase() !== 'default title' ? variant : null,
    sku: unit.sku?.trim() || null,
  };
}

const TEXT_W = LABEL_W - 16;
const MIN_SIZE = 4.5;
/** Text rows available below the barcode and its readable LSU line. */
const TEXT_ROWS = 4;

type EmbeddedFont = Awaited<ReturnType<PDFDocument['embedFont']>>;

/** Word-wraps at a fixed size, breaking a single over-wide word by character. */
function wrapAtSize(text: string, font: EmbeddedFont, maxWidth: number, size: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) { current = candidate; continue; }
    if (current) { lines.push(current); current = ''; }
    let rest = word;
    while (rest.length > 1 && font.widthOfTextAtSize(rest, size) > maxWidth) {
      let cut = rest.length;
      while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [text];
}

/**
 * Fits text by wrapping, then shrinking to the minimum legible size. Returns
 * null when the text cannot be rendered legibly in `maxLines` — it never
 * truncates. Required identification (#1357 product name and distinguishing
 * variant text) must therefore either print in full or stop the label;
 * supplementary text may be omitted by its caller instead.
 */
export function fitBlock(
  text: string, font: EmbeddedFont, maxWidth: number, preferred: number, maxLines: number
): { lines: string[]; size: number } | null {
  for (let size = preferred; size >= MIN_SIZE; size -= 0.5) {
    const lines = wrapAtSize(text, font, maxWidth, size);
    if (lines.length <= maxLines && lines.every((line) => font.widthOfTextAtSize(line, size) <= maxWidth)) {
      return { lines, size };
    }
  }
  return null;
}

/**
 * Generates a multi-page PDF — one 50×25mm page per unit.
 * Caller must ensure units belong to the correct shop (RLS enforced upstream).
 */
export async function generateUnitLabelPdf(units: UnitLabelInput[]): Promise<Uint8Array> {
  const doc  = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  for (const unit of units) {
    const content = unitLabelContent(unit);
    const page = doc.addPage([LABEL_W, LABEL_H]);

    // Barcode
    const barcodePng = await generateCode128Png(unit.lasyncro_unit_id);
    const barcodeImg = await doc.embedPng(barcodePng);
    const barcodeW   = LABEL_W - 16;
    const barcodeH   = Math.min(barcodeImg.height * (barcodeW / barcodeImg.width), 23);
    const barcodeY   = LABEL_H - barcodeH - 5;

    page.drawImage(barcodeImg, { x: 8, y: barcodeY, width: barcodeW, height: barcodeH });

    // LSU- id — human readable below barcode
    page.drawText(content.lsu, {
      x: 8, y: barcodeY - 9,
      size: 7, font: mono, color: BLACK,
    });

    // Required identification first: the authoritative product name, then every
    // distinguishing variant token. Neither may be abbreviated away (#1357), so
    // an unfittable label fails closed instead of printing partial identity.
    const rows: { text: string; size: number; grey: boolean }[] = [];
    const required = (text: string, preferred: number, maxLines: number, field: string) => {
      const fitted = fitBlock(text, font, TEXT_W, preferred, maxLines);
      if (!fitted) {
        throw new Error(
          `UNIT_LABEL_TEXT_DOES_NOT_FIT: ${content.lsu} ${field} "${text}" cannot be printed legibly `
          + 'on the supported 50x25mm unit label — shorten the product or variant name before printing'
        );
      }
      for (const line of fitted.lines) rows.push({ text: line, size: fitted.size, grey: false });
    };

    required(content.product, 6, 2, 'product name');
    if (content.variant) required(content.variant, 5.5, TEXT_ROWS - rows.length, 'variant text');

    // SKU is supplementary: omitted, never truncated, when no legible row remains.
    if (content.sku && rows.length < TEXT_ROWS) {
      const sku = fitBlock(content.sku, font, TEXT_W, 5, 1);
      if (sku) rows.push({ text: sku.lines[0], size: sku.size, grey: true });
    }

    rows.slice(0, TEXT_ROWS).forEach((row, index) => {
      page.drawText(row.text, {
        x: 8, y: barcodeY - 17 - index * 7,
        size: row.size, font, color: row.grey ? GREY : BLACK,
      });
    });
  }

  return doc.save();
}

/**
 * Fetches units for a receive job line and their variant context,
 * then generates the label PDF.
 * Returns null if no units found (not yet confirmed).
 */
export async function generateUnitLabelsForUnits(
  trx: Knex | Knex.Transaction,
  shopId: number,
  unitIds: string[]
): Promise<Uint8Array | null> {
  if (unitIds.length === 0 || new Set(unitIds).size !== unitIds.length) return null;
  const units = await trx('inventory_units as iu')
    .join('variants as v', function () { this.on('v.lasyncro_variant_id', '=', 'iu.lasyncro_variant_id').andOn('v.shop_id', '=', 'iu.shop_id'); })
    .join('products as p', function () { this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'iu.shop_id'); })
    .where('iu.shop_id', shopId)
    .whereIn('iu.lasyncro_unit_id', unitIds)
    .select('iu.lasyncro_unit_id', 'iu.receive_sequence', 'v.sku', 'v.title as variant_title', 'p.title as product_title');
  // Units exist but lack authoritative product context: fail loudly rather than
  // report "no units", which would send the operator to re-inspect a sound line.
  if (units.length !== unitIds.length) throw new Error('UNIT_LABEL_CONTEXT_MISSING');
  const byId = new Map(units.map((unit) => [unit.lasyncro_unit_id, unit]));
  return generateUnitLabelPdf(unitIds.map((id) => byId.get(id)!));
}

export async function generateUnitLabelsForLine(
  trx: Knex | Knex.Transaction,
  shopId: number,
  receiveJobLineId: string,
  /** GH-1396 — held units only, when the accepted stock uses the product code. */
  heldOnly = false
): Promise<Uint8Array | null> {
  const units = await trx('inventory_units as iu')
    .where({ 'iu.shop_id': shopId, 'iu.receive_job_line_id': receiveJobLineId })
    .modify((query) => { if (heldOnly) void query.where('iu.status', 'held'); })
    .orderBy('iu.receive_sequence', 'asc')
    .pluck('iu.lasyncro_unit_id');

  if (!units.length) return null;

  return generateUnitLabelsForUnits(trx, shopId, units);
}
