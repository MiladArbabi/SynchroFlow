// apps/backend/src/services/wms/warehouseLabelPdf.service.ts
//
// FP-15 — Warehouse Location Label PDF Generator
// -------------------------------------------------
// First sub-issue of GitHub #1047 (Unified Printing System). Replaces the
// old client-side JsBarcode/SVG path that rendered fine on-screen but
// printed blank (missing viewBox on an SVG relying on height:auto). Follows
// the same server-rendered pattern as invoicePdf.service.ts.
//
// Two formats, chosen by zone.type:
//   - 'bin' (and all other non-frame types): small Code128 label, sized for
//     thermal label stock.
//   - 'lane': A4 directional placard — larger, includes zone_type and a
//     list of child bin codes for operator wayfinding to a full aisle.
//
// Scope note: this covers single-zone generation only. Batch print (from
// the Barcodes tab) and printViaQz delivery-layer wiring are separate,
// later sub-issues under #1047 — kept out of this pass deliberately so
// generation and delivery aren't mixed in one change.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { generateCode128Png } from '../shared/barcodeGenerator.js';

export interface WarehouseLabelZone {
  location_code: string;
  type: string;
  zone_type: string | null;
  /**
   * Full hierarchical address from the shared formatter
   * (`formatLocationAddress`); absent means the code itself.
   */
  address?: string | null;
}

/**
 * Release D (CA-1, CA-2) — what a location label says: its canonical address,
 * printed and encoded alike. There is no separate SCAN line, and an override
 * is not printed. A flat location is addressed by its own code.
 */
export function warehouseLabelAddress(zone: WarehouseLabelZone): string {
  return zone.address?.trim() || zone.location_code;
}

/** Largest size in [min, max] at which `text` fits `maxWidth`, or null. */
function fitSize(font: PDFFont, text: string, max: number, min: number, maxWidth: number): number | null {
  const fit = fitThermalCaptionFontSize({ text, maxSize: max, minSize: min, maxWidth,
    measure: (t, sz) => font.widthOfTextAtSize(t, sz) });
  return fit.fits ? fit.fontSize : null;
}

/**
 * Package 2 closure — long-address readability inside the SAME label
 * dimensions: one line when it fits, otherwise two lines broken only at a
 * '-' segment boundary (the most balanced split), at the largest size both fit.
 * null when even two lines cannot fit at `min`.
 */
function fitAddressLines(font: PDFFont, text: string, max: number, min: number, maxWidth: number,
  twoLineMax = max): { lines: string[]; size: number } | null {
  const single = fitSize(font, text, max, min, maxWidth);
  if (single != null) return { lines: [text], size: single };
  let best: { lines: string[]; longest: string; width: number } | null = null;
  for (let i = text.indexOf('-'); i > 0; i = text.indexOf('-', i + 1)) {
    const lines = [text.slice(0, i + 1), text.slice(i + 1)];
    const longest = font.widthOfTextAtSize(lines[0], 10) >= font.widthOfTextAtSize(lines[1], 10) ? lines[0] : lines[1];
    const width = font.widthOfTextAtSize(longest, 10);
    if (!best || width < best.width) best = { lines, longest, width };
  }
  const size = best ? fitSize(font, best.longest, twoLineMax, min, maxWidth) : null;
  return best && size != null ? { lines: best.lines, size } : null;
}

function drawLine(page: PDFPage, font: PDFFont, text: string, x: number, y: number, size: number) {
  page.drawText(text, { x, y, size, font, color: rgb(0, 0, 0) });
}

// ── MI-D24 final closure — ONE fit decision ─────────────────────────────────
// Every caption placement is planned here, from the real embedded font and
// the existing geometry. Generation draws exactly the plan; compatibility
// assessment (print preview guard) asks the same planners. A plan of `null`
// means the full address cannot be printed on that format: generation is
// REJECTED (LabelFormatIncompatibleError) — never silently swapped for the
// code. Legacy labels (address === location_code) keep their prior behaviour.
type DrawOp = { text: string; x: number; y: number; size: number };

function isLegacyLabel(zone: WarehouseLabelZone): boolean {
  return warehouseLabelAddress(zone) === zone.location_code;
}

/** The single-label format id (4x2in bin label / A4 lane placard). */
export const SINGLE_LABEL_FORMAT = 'single';

export class LabelFormatIncompatibleError extends Error {
  readonly code = 'LABEL_FORMAT_INCOMPATIBLE';
  constructor(readonly formatId: string, readonly incompatible: string[]) {
    super(`[warehouseLabelPdf] ${incompatible.length} label(s) do not fit format ${formatId}`);
  }
}

// ── UX-C04 — ONE label layout ───────────────────────────────────────────────
// Every format: barcode first; the full address beneath it, left-aligned with
// the FIRST BARCODE BAR (the raster's quiet zone excluded).

/** bwip-js paddingwidth 4 × scale 2 — quiet-zone pixels on each raster side. */
const BARCODE_QUIET_ZONE_PX = 8;

/** CA-11 — the narrowest bar a label may have. Provisional until a print-and-scan test. */
const MIN_BAR_WIDTH_MM = 0.25;
/** bwip-js scale 2 — the narrowest bar is this many raster pixels wide. */
const NARROW_BAR_PX = 2;

/** Whether the bars are too narrow to scan once the raster is drawn `drawnWidth` pt wide. */
function barsTooNarrow(drawnWidth: number, pngWidthPx: number): boolean {
  return ((drawnWidth / 72) * 25.4 * NARROW_BAR_PX) / pngWidthPx < MIN_BAR_WIDTH_MM;
}

/** Width of a PNG raster (IHDR). */
function rasterWidth(png: Buffer): number {
  return png.readUInt32BE(16);
}

/** Drawn inset from the image edge to the first bar, in pt. */
function firstBarInset(drawnWidth: number, pngWidthPx: number): number {
  return (drawnWidth * BARCODE_QUIET_ZONE_PX) / pngWidthPx;
}

interface UnderBarcodeArea {
  barcode: WarehouseLabelRect;
  /** First-bar inset of THIS label's raster at `barcode.width`. */
  inset: number;
  /** Gap between the barcode bottom and the first glyph top. */
  gap: number;
  /** Lowest permitted descender bottom. */
  floor: number;
  /** Right text limit; defaults to the barcode rectangle's right edge. */
  right?: number;
}

interface UnderBarcodeFonts {
  max: number; min: number;
  /** Wrap at '-' boundaries (two lines) when one line does not fit. */
  wrap?: { twoLineMax: number };
}

function planUnderBarcode(font: PDFFont, zone: WarehouseLabelZone, area: UnderBarcodeArea,
  o: UnderBarcodeFonts): DrawOp[] | null {
  const text = warehouseLabelAddress(zone);
  const x = area.barcode.x + area.inset;
  // From the first bar to the barcode rectangle's right edge (inside the label).
  const width = (area.right ?? area.barcode.x + area.barcode.width) - x;
  const top = area.barcode.y - area.gap;
  const ascent = (s: number) => font.heightAtSize(s, { descender: false });
  const descent = (s: number) => font.heightAtSize(s) - ascent(s);
  // Shrink until the stack also fits vertically (bounded, deterministic).
  for (let cap = o.max; cap >= o.min - 1e-9; cap = Math.round((cap - 0.5) * 100) / 100) {
    const address = o.wrap
      ? fitAddressLines(font, text, cap, o.min, width, Math.min(cap, o.wrap.twoLineMax))
      : (() => { const s = fitSize(font, text, cap, o.min, width); return s == null ? null : { lines: [text], size: s }; })();
    if (!address) return null;
    const ops: DrawOp[] = [];
    let y = top - ascent(address.size);
    address.lines.forEach((line, i) => {
      if (i > 0) y -= address.size * 1.1;
      ops.push({ text: line, x, y, size: address.size });
    });
    if (y - descent(address.size) >= area.floor) return ops;
  }
  return null;
}

const BIN_BARCODE: WarehouseLabelRect = { x: 20, y: 64, width: 248, height: 60 };
const BIN_FONTS: UnderBarcodeFonts = { max: 18, min: 8, wrap: { twoLineMax: 12 } };

function planBinLabel(font: PDFFont, zone: WarehouseLabelZone, pngWidthPx: number): DrawOp[] | null {
  if (barsTooNarrow(BIN_BARCODE.width, pngWidthPx)) return null;
  const area = { barcode: BIN_BARCODE, inset: firstBarInset(BIN_BARCODE.width, pngWidthPx), gap: 4, floor: 3 };
  return planUnderBarcode(font, zone, area, BIN_FONTS)
    ?? (isLegacyLabel(zone) ? planUnderBarcode(font, zone, area, { ...BIN_FONTS, min: 4 }) : null);
}

const LANE_BARCODE: WarehouseLabelRect = { x: 40, y: 841.89 - 40 - 80, width: 595.28 - 80, height: 80 };
const LANE_FONTS: UnderBarcodeFonts = { max: 64, min: 20, wrap: { twoLineMax: 64 } };

function planLaneTitle(fontBold: PDFFont, zone: WarehouseLabelZone, pngWidthPx: number): DrawOp[] | null {
  if (barsTooNarrow(LANE_BARCODE.width, pngWidthPx)) return null;
  const area = { barcode: LANE_BARCODE, inset: firstBarInset(LANE_BARCODE.width, pngWidthPx), gap: 16, floor: 40,
    // A4 placard: keep the full title capacity (515pt) despite the first-bar inset.
    right: 595.28 - 20 };
  return planUnderBarcode(fontBold, zone, area, LANE_FONTS)
    ?? (isLegacyLabel(zone) ? planUnderBarcode(fontBold, zone, area, { ...LANE_FONTS, min: 8 }) : null);
}

function planSheetCaption(font: PDFFont, zone: WarehouseLabelZone, slot: WarehouseLabelSlotLayout,
  pngWidthPx: number): DrawOp[] | null {
  if (barsTooNarrow(slot.barcode.width, pngWidthPx)) return null;
  const cap = slot.caption;
  const area = { barcode: slot.barcode, inset: firstBarInset(slot.barcode.width, pngWidthPx),
    gap: cap.mode === 'fixed' ? 2 : cap.gapPt, floor: slot.frame.y + 1 };
  const fonts: UnderBarcodeFonts = cap.mode === 'fixed'
    ? { max: cap.fontSize, min: 5 }
    : { max: cap.maxFontSize, min: cap.minFontSize };
  const plan = planUnderBarcode(font, zone, area, fonts);
  if (plan || !isLegacyLabel(zone)) return plan;
  if (cap.mode === 'fixed') return planUnderBarcode(font, zone, area, { ...fonts, min: 3 });
  // Defensive internal invariant (thermal): every supported location_code fits
  // at or above the floor. Fail loudly rather than clip or overflow.
  throw new Error(
    `[warehouseLabelPdf] location_code "${zone.location_code}" does not fit the ` +
    `${cap.maxWidth.toFixed(0)}pt thermal caption width at the ${cap.minFontSize}pt floor`,
  );
}

function incompatibleCodes(font: PDFFont, zones: WarehouseLabelZone[], formatId: string,
  widths: number[]): string[] {
  const fits = (plan: () => unknown) => {
    try { return plan() != null; } catch { return false; }
  };
  if (formatId === SINGLE_LABEL_FORMAT) {
    return zones.filter((z, j) => !fits(() => (z.type === 'lane'
      ? planLaneTitle(font, z, widths[j]) : planBinLabel(font, z, widths[j]))))
      .map((z) => z.location_code);
  }
  const layout = computeWarehouseLabelSheetLayout(formatId, zones.length);
  return zones.filter((z, j) => !fits(() => planSheetCaption(font, z, layout.slots[j], widths[j])))
    .map((z) => z.location_code);
}

/**
 * MI-D24 — per-format compatibility of a selection, from the SAME planners
 * generation uses: `{ [formatId]: location codes that cannot print there }`.
 * UX-C04: each label's raster is generated once to place text at its first bar.
 */
export async function assessWarehouseLabelFormats(zones: WarehouseLabelZone[]): Promise<Record<string, string[]>> {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold);
  const widths = await Promise.all(zones.map(async (z) => rasterWidth(await generateCode128Png(warehouseLabelAddress(z)))));
  return Object.fromEntries([SINGLE_LABEL_FORMAT, ...Object.keys(SHEET_FORMATS)]
    .map((id) => [id, incompatibleCodes(font, zones, id, widths)]));
}

const LABEL_WIDTH  = 288; // 4in thermal label stock, in points (72pt/in)
const LABEL_HEIGHT = 144; // 2in
const A4_WIDTH  = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 40;

async function generateBinLabel(zone: WarehouseLabelZone): Promise<Buffer> {
  const doc  = await PDFDocument.create();
  const page = doc.addPage([LABEL_WIDTH, LABEL_HEIGHT]);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);

  const barcodePng = await generateCode128Png(warehouseLabelAddress(zone));

  // MI-D24 final closure: plan first — an incompatible label is rejected
  // before anything is drawn.
  const plan = planBinLabel(font, zone, rasterWidth(barcodePng));
  if (!plan) throw new LabelFormatIncompatibleError(SINGLE_LABEL_FORMAT, [zone.location_code]);

  // UX-C04: barcode first, the planned address beneath it.
  page.drawImage(await doc.embedPng(barcodePng), { ...BIN_BARCODE });
  for (const op of plan) drawLine(page, font, op.text, op.x, op.y, op.size);

  return Buffer.from(await doc.save());
}

async function generateLanePlacard(
  zone: WarehouseLabelZone,
  childBinCodes: string[]
): Promise<Buffer> {
  const doc      = await PDFDocument.create();
  const page     = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font     = await doc.embedFont(StandardFonts.Helvetica);

  const barcodePng = await generateCode128Png(warehouseLabelAddress(zone));
  const pngWidthPx = rasterWidth(barcodePng);
  const title = planLaneTitle(fontBold, zone, pngWidthPx);
  if (!title) throw new LabelFormatIncompatibleError(SINGLE_LABEL_FORMAT, [zone.location_code]);

  // UX-C04: barcode first; address title beneath; every following
  // line shares the first-bar left edge.
  page.drawImage(await doc.embedPng(barcodePng), { ...LANE_BARCODE });
  for (const op of title) drawLine(page, fontBold, op.text, op.x, op.y, op.size);
  const x = LANE_BARCODE.x + firstBarInset(LANE_BARCODE.width, pngWidthPx);
  let y = Math.min(...title.map((op) => op.y)) - 36;

  if (zone.zone_type) {
    page.drawText(zone.zone_type.toUpperCase(), { x, y, size: 16, font, color: rgb(0.4, 0.4, 0.4) });
    y -= 40;
  }

  if (childBinCodes.length > 0) {
    page.drawText('BIN LOCATIONS', { x, y, size: 12, font: fontBold, color: rgb(0.4, 0.4, 0.4) });
    y -= 24;

    const perRow = 6;
    for (let i = 0; i < childBinCodes.length; i += perRow) {
      const row = childBinCodes.slice(i, i + perRow).join('   ');
      page.drawText(row, { x, y, size: 14, font, color: rgb(0, 0, 0) });
      y -= 22;
    }
  }

  return Buffer.from(await doc.save());
}

export async function generateWarehouseLabelPdf(
  zone: WarehouseLabelZone,
  childBinCodes: string[] = []
): Promise<Buffer> {
  if (zone.type === 'lane') {
    return generateLanePlacard(zone, childBinCodes);
  }
  return generateBinLabel(zone);
}

// FP-16: batch sheet formats — mirrors PrintPreviewPanel's existing
// LABEL_FORMATS config on the frontend (kept in sync manually; frontend
// is the source of truth for what the operator sees in the format
// selector, this just needs matching geometry to produce the same layout
// server-side). mm -> pt conversion: 1mm = 2.8346pt.
const MM_TO_PT = 2.8346;

interface SheetFormat {
  labelsPerSheet: number;
  columns: number;
  labelWidthMm: number;
  labelHeightMm: number;
  paperSize: 'A4' | '4x6' | '1x2';
}

const SHEET_FORMATS: Record<string, SheetFormat> = {
  'avery-5160': { labelsPerSheet: 24, columns: 3, labelWidthMm: 66,  labelHeightMm: 25,  paperSize: 'A4'  },
  'avery-5163': { labelsPerSheet: 10, columns: 2, labelWidthMm: 101, labelHeightMm: 51,  paperSize: 'A4'  },
  'zebra-4x6':  { labelsPerSheet: 1,  columns: 1, labelWidthMm: 101, labelHeightMm: 152, paperSize: '4x6' },
  'dymo-1x2':   { labelsPerSheet: 1,  columns: 1, labelWidthMm: 25,  labelHeightMm: 54,  paperSize: '1x2' },
};

function pageSizeForFormat(f: SheetFormat): [number, number] {
  if (f.paperSize === 'A4') return [A4_WIDTH, A4_HEIGHT];
  // SHOP-REVIEW-BARCODE-PRINT-05: the MediaBox is the *advertised media*, not
  // the nominal label-mm box. Zebra 4x6 = 288x432pt, Dymo 1x2.125 = 72x153pt.
  if (f.paperSize === '4x6') return [4 * 72, 6 * 72];
  return [1 * 72, 2.125 * 72];
}

// FP-16 / SHOP-REVIEW-BARCODE-PRINT-05 — batch label-sheet geometry.
//
// The layout is computed once, as pure data, by computeWarehouseLabelSheetLayout()
// and then consumed by the renderer. Tests assert the same layout the renderer
// draws, so the test/render drift that shipped the Zebra 4x6 / Dymo 1x2 clipping
// (pagination was tested, element bounds were not) cannot recur.
//
// Two layout families:
//   - TILED A4 (avery-5160, avery-5163): 8mm outer sheet margin + 2mm
//     inter-label gap, columns x rows tiled from the top. Physical Avery stock
//     is die-cut to this grid — the margin/gap are load-bearing.
//   - ONE LABEL PER PHYSICAL PAGE (zebra-4x6, dymo-1x2): the label IS the page.
//     No sheet margin, no inter-label gap. The whole MediaBox is the label
//     canvas, with only a small internal quiet-zone inset. Applying the A4
//     outer margin here pushed the label origin off the bottom of the page and
//     the barcode past the right edge.
export interface WarehouseLabelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Structural caption layout. Text-dependent placement (final font size after
 * shrink-to-fit, centred x, ascent-derived baseline) is resolved by the renderer
 * from the embedded font — the pure helper never sees `location_code`.
 *
 *   'fixed'            — A4 tiled cells: `fontSize` is the caption maximum.
 *   'thermal-centered' — one-label-per-page media: `maxFontSize`/`minFontSize`
 *                        and `gapPt` bound the caption (10pt → 5pt floor).
 * UX-C04: in every mode the renderer places the address BELOW the
 * barcode, left-aligned with the first bar (planUnderBarcode); the legacy
 * `x`/`y`/`centerX` fields are retained geometry, no longer the text origin.
 */
export type WarehouseLabelCaptionLayout =
  | { mode: 'fixed'; x: number; y: number; fontSize: number }
  | {
      mode: 'thermal-centered';
      /** Horizontal centre to align the caption midpoint to (= barcode midpoint). */
      centerX: number;
      /** Barcode bottom edge; the caption's glyph top sits `gapPt` below this. */
      barcodeBottom: number;
      /** Usable caption width = barcode width. Caption shrinks to fit within it. */
      maxWidth: number;
      /** Visual gap between caption glyph ascent-top and barcode bottom, in pt. */
      gapPt: number;
      maxFontSize: number;
      minFontSize: number;
    };

export interface WarehouseLabelSlotLayout {
  /** Which generated page (0-based) this label is drawn on. */
  pageIndex: number;
  /** The label box within the page. */
  frame: WarehouseLabelRect;
  /** The Code128 image rectangle. */
  barcode: WarehouseLabelRect;
  /** location_code caption — see WarehouseLabelCaptionLayout. */
  caption: WarehouseLabelCaptionLayout;
}

export interface WarehouseLabelSheetLayout {
  formatId: string;
  paperSize: SheetFormat['paperSize'];
  /** Physical page / MediaBox, in PDF points. */
  page: { width: number; height: number };
  /** Labels per generated page. */
  perPage: number;
  /** Number of pages the renderer will add. */
  pageCount: number;
  /** One entry per requested label, in request order. */
  slots: WarehouseLabelSlotLayout[];
}

/** Hard internal inset for one-label-per-page thermal formats, in PDF points.
 *  Matches the 4pt convention already used inside the A4 tiled labels; the
 *  bwip-js raster (paddingwidth: 4) adds its own proportional quiet zone on
 *  top of this. */
const THERMAL_INSET_PT = 4;

// SHOP-REVIEW-BARCODE-PRINT-05 — thermal caption composition. Shared by Zebra
// 4x6 and Dymo 1x2.125; no format-specific caption constants.
const THERMAL_CAPTION_GAP_PT = 6;        // caption ascent-top → barcode bottom
const THERMAL_CAPTION_MAX_FONT_PT = 10;
const THERMAL_CAPTION_MIN_FONT_PT = 5;   // floor — below this we fail loudly, never overflow

/** Result of choosing a caption font size for a given code + usable width. */
export type ThermalCaptionFit =
  | { fits: true; fontSize: number; textWidth: number }
  | { fits: false; minFontSize: number; textWidthAtMin: number; maxWidth: number };

/**
 * Deterministic shrink-to-fit for a thermal caption. Starts at `maxSize`; if the
 * measured width exceeds `maxWidth`, drops to the proportional estimate and
 * verifies, nudging down in fixed 0.05pt steps (bounded — never an open loop).
 * Never returns a size below `minSize`; if the text still overflows at `minSize`
 * returns `{ fits: false }` so the caller fails loudly rather than clipping.
 *
 * `measure` is the real embedded-font measurement
 * (`font.widthOfTextAtSize`) — production and tests pass the same function.
 */
export function fitThermalCaptionFontSize(opts: {
  text: string;
  maxSize: number;
  minSize: number;
  maxWidth: number;
  measure: (text: string, size: number) => number;
}): ThermalCaptionFit {
  const { text, maxSize, minSize, maxWidth, measure } = opts;

  const wMax = measure(text, maxSize);
  if (wMax <= maxWidth) return { fits: true, fontSize: maxSize, textWidth: wMax };

  // HelveticaBold advance width scales linearly with size, so this lands at or
  // just under maxWidth; the loop only absorbs floating-point overshoot.
  let size = Math.min(maxSize, Math.max(minSize, (maxWidth / wMax) * maxSize));
  let width = measure(text, size);
  let guard = 0;
  while (width > maxWidth && size > minSize && guard < 256) {
    size = Math.max(minSize, size - 0.05);
    width = measure(text, size);
    guard++;
  }

  if (width <= maxWidth) return { fits: true, fontSize: size, textWidth: width };
  return { fits: false, minFontSize: minSize, textWidthAtMin: measure(text, minSize), maxWidth };
}

/** Centred draw-origin x for a caption of `textWidth` whose midpoint should land
 *  on `centerX`. Shared by the renderer and its tests. */
export function computeCenteredCaptionX(centerX: number, textWidth: number): number {
  return centerX - textWidth / 2;
}

/** Baseline y for a thermal caption so its ascent-top sits exactly `gapPt` below
 *  the barcode bottom. `ascent` is the real embedded-font ascent at the final
 *  size (`font.heightAtSize(size, { descender: false })`). */
export function computeThermalCaptionBaselineY(
  barcodeBottom: number,
  gapPt: number,
  ascent: number,
): number {
  return barcodeBottom - gapPt - ascent;
}

/**
 * Pure, deterministic layout for the batch label sheet — geometry only, no
 * barcode content and no tenant data. Exported for automated geometry proofs;
 * it is an internal service export, not an HTTP/API contract.
 */
export function computeWarehouseLabelSheetLayout(
  formatId: string,
  count: number
): WarehouseLabelSheetLayout {
  const format = SHEET_FORMATS[formatId] ?? SHEET_FORMATS['avery-5160'];
  const [pageW, pageH] = pageSizeForFormat(format);
  const n = Math.max(0, Math.floor(count));

  const oneLabelPerPage = format.paperSize !== 'A4' && format.labelsPerSheet === 1;

  if (oneLabelPerPage) {
    // ONE LABEL PER PHYSICAL PAGE — the page is the label canvas, origin (0,0),
    // no A4 outer margin, no inter-row gap. Internal quiet-zone inset only.
    const inset = THERMAL_INSET_PT;
    const barcodeH = pageH * 0.6;
    const slots: WarehouseLabelSlotLayout[] = [];
    for (let j = 0; j < n; j++) {
      const barcode = {
        x: inset,
        y: pageH - barcodeH - inset,
        width: pageW - inset * 2,
        height: barcodeH,
      };
      slots.push({
        pageIndex: j,
        frame: { x: 0, y: 0, width: pageW, height: pageH },
        barcode,
        // SHOP-REVIEW-BARCODE-PRINT-05: caption centred under the barcode with a
        // fixed 6pt visual gap, shrinking to fit the barcode width. Final size /
        // x / baseline are resolved by the renderer from the embedded font.
        caption: {
          mode: 'thermal-centered',
          centerX: barcode.x + barcode.width / 2,
          barcodeBottom: barcode.y,
          maxWidth: barcode.width,
          gapPt: THERMAL_CAPTION_GAP_PT,
          maxFontSize: THERMAL_CAPTION_MAX_FONT_PT,
          minFontSize: THERMAL_CAPTION_MIN_FONT_PT,
        },
      });
    }
    return {
      formatId,
      paperSize: format.paperSize,
      page: { width: pageW, height: pageH },
      perPage: 1,
      pageCount: n,
      slots,
    };
  }

  // TILED A4 — geometry unchanged (avery-5160 stays coordinate-equivalent).
  const labelWpt = format.labelWidthMm * MM_TO_PT;
  const labelHpt = format.labelHeightMm * MM_TO_PT;
  const marginPt = 8 * MM_TO_PT;
  const gapPt    = 2 * MM_TO_PT;
  const perPage  = format.labelsPerSheet;
  const barcodeH = labelHpt * 0.6;
  const slots: WarehouseLabelSlotLayout[] = [];
  for (let j = 0; j < n; j++) {
    const onPage = j % perPage;
    const col = onPage % format.columns;
    const row = Math.floor(onPage / format.columns);
    const x = marginPt + col * (labelWpt + gapPt);
    const y = pageH - marginPt - (row + 1) * (labelHpt + gapPt);
    slots.push({
      pageIndex: Math.floor(j / perPage),
      frame: { x, y, width: labelWpt, height: labelHpt },
      barcode: { x: x + 4, y: y + labelHpt - barcodeH - 4, width: labelWpt - 8, height: barcodeH },
      // A4 tiled cell — unchanged: left-aligned at a fixed origin.
      caption: { mode: 'fixed', x: x + 4, y: y + 6, fontSize: Math.min(10, labelHpt * 0.15) },
    });
  }
  return {
    formatId,
    paperSize: format.paperSize,
    page: { width: pageW, height: pageH },
    perPage,
    pageCount: Math.ceil(n / perPage),
    slots,
  };
}

export async function generateWarehouseLabelSheetPdf(
  zones: WarehouseLabelZone[],
  formatId: string
): Promise<Buffer> {
  // Compute the geometry once, then draw exactly what was computed — the same
  // layout the geometry tests assert against.
  const layout = computeWarehouseLabelSheetLayout(formatId, zones.length);
  const doc  = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);

  // MI-D24 final closure: plan every caption first; any label that cannot
  // carry its full address rejects the whole sheet — no partial print.
  // UX-C04: one raster per label, reused for planning (first-bar x) and drawing.
  const pngs = await Promise.all(zones.map((zone) => generateCode128Png(warehouseLabelAddress(zone))));
  const plans = zones.map((zone, j) => planSheetCaption(font, zone, layout.slots[j], rasterWidth(pngs[j])));
  const incompatible = zones.filter((_, j) => plans[j] == null).map((z) => z.location_code);
  if (incompatible.length) throw new LabelFormatIncompatibleError(formatId, incompatible);

  const pages = Array.from({ length: layout.pageCount }, () =>
    doc.addPage([layout.page.width, layout.page.height]));

  for (let j = 0; j < zones.length; j++) {
    const slot = layout.slots[j];
    const page = pages[slot.pageIndex];

    const barcodeImage = await doc.embedPng(pngs[j]);

    page.drawImage(barcodeImage, {
      x: slot.barcode.x,
      y: slot.barcode.y,
      width: slot.barcode.width,
      height: slot.barcode.height,
    });

    // MI-D24 final closure: draw exactly the planned caption.
    for (const op of plans[j]!) drawLine(page, font, op.text, op.x, op.y, op.size);
  }

  return Buffer.from(await doc.save());
}
