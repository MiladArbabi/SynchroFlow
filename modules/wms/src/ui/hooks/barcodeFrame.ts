/**
 * SCAN-UX-01 — reading one camera frame. Says which barcodes are in it, enough to tell "one" from "more than one".
 * Loaded only when the camera is started, so the decoder stays out of every other screen.
 */
import {
  BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource,
  type BitArray, type LuminanceSource, type Result,
} from '@zxing/library';

export type BarcodeType = 'code128' | 'ean13' | 'ean8' | 'upca' | 'upce' | 'qr' | 'datamatrix';
export interface Box { x: number; y: number; width: number; height: number }
export interface Detection { value: string; box: Box | null }
export interface Frame { luminance: Uint8ClampedArray; width: number; height: number }

const FORMATS: Record<BarcodeType, BarcodeFormat> = {
  code128: BarcodeFormat.CODE_128, ean13: BarcodeFormat.EAN_13, ean8: BarcodeFormat.EAN_8, upca: BarcodeFormat.UPC_A,
  upce: BarcodeFormat.UPC_E, qr: BarcodeFormat.QR_CODE, datamatrix: BarcodeFormat.DATA_MATRIX,
};
const ALL_TYPES = Object.keys(FORMATS) as BarcodeType[];
const LINEAR: BarcodeType[] = ['code128', 'ean13', 'ean8', 'upca', 'upce'];
const MAX_WIDTH = 960;
/** More reads than this and the frame is left as read. */
const LOOKS = 6;

function reader(types: BarcodeType[]): MultiFormatReader {
  const decoder = new MultiFormatReader();
  decoder.setHints(new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, types.map(type => FORMATS[type])], [DecodeHintType.TRY_HARDER, true]]));
  return decoder;
}

/** Linear barcodes are tall, so every fourth row finds them, four times faster. 2D codes are read from every row. */
const LINEAR_ROW_STEP = 4;
const everyNthRow = ({ luminance, width, height }: Frame, step: number): Frame => {
  const rows = Math.floor(height / step);
  const out = new Uint8ClampedArray(width * rows);
  for (let row = 0; row < rows; row += 1) out.set(luminance.subarray(row * step * width, (row * step + 1) * width), row * width);
  return { luminance: out, width, height: rows };
};

/**
 * Where the code was found, in full-frame rows. A linear barcode only gives a line across it, so it is given a likely
 * height, and its points sit inside its end patterns, so it is widened to cover the whole code.
 */
function boxOf(points: Array<{ getX: () => number; getY: () => number } | null>, height: number, step: number): Box | null {
  const found = points.filter(point => !!point) as Array<{ getX: () => number; getY: () => number }>;
  if (!found.length) return null;
  const xs = found.map(point => point.getX());
  const ys = found.map(point => point.getY() * step);
  const span = Math.max(...xs) - Math.min(...xs);
  const tall = Math.max(Math.max(...ys) - Math.min(...ys), span * 0.3);
  const pad = Math.max(8, span * 0.12);
  const x = Math.min(...xs) - pad;
  const y = Math.max(0, (Math.max(...ys) + Math.min(...ys) - tall) / 2 - 8);
  return { x, y, width: Math.max(...xs) + pad - x, height: Math.min(height * step - y, tall + 16) };
}

/** 2D codes: reads, blanks what it read and reads again, until nothing is left or a second value shows up. */
function look(types: BarcodeType[], frame: Frame, found: Map<string, Box | null>) {
  if (!types.length || found.size > 1) return;
  let pixels = frame.luminance;
  for (let attempt = 0; attempt < LOOKS && found.size < 2; attempt += 1) {
    const result = decode(types, { ...frame, luminance: pixels }, HybridBinarizer);
    if (!result) return;
    const box = boxOf(result.getResultPoints(), frame.height, 1);
    if (!found.has(result.getText())) found.set(result.getText(), box);
    if (!box) return;
    if (pixels === frame.luminance) pixels = frame.luminance.slice();
    for (let row = Math.floor(box.y); row < Math.min(frame.height, Math.ceil(box.y + box.height)); row += 1) {
      pixels.fill(255, row * frame.width + Math.max(0, Math.floor(box.x)), row * frame.width + Math.min(frame.width, Math.ceil(box.x + box.width)));
    }
  }
}

function decode(types: BarcodeType[], { luminance, width, height }: Frame, Binarizer: typeof HybridBinarizer): Result | null {
  try {
    return reader(types).decodeWithState(new BinaryBitmap(new Binarizer(new RGBLuminanceSource(luminance, width, height))));
  } catch { return null; }
}

/** Judges each place against its own neighbourhood. The decoder's own rows have one threshold from side to side. */
class LocalRows extends HybridBinarizer {
  getBlackRow(y: number, row: BitArray): BitArray { return this.getBlackMatrix().getRow(y, row); }
  createBinarizer(source: LuminanceSource): LocalRows { return new LocalRows(source); }
}

/** What a frame shows inside a box. */
function part({ luminance, width, height }: Frame, box: Box): Frame {
  const left = Math.max(0, Math.floor(box.x));
  const top = Math.max(0, Math.floor(box.y));
  const wide = Math.max(0, Math.min(width, Math.ceil(box.x + box.width)) - left);
  const tall = Math.max(0, Math.min(height, Math.ceil(box.y + box.height)) - top);
  const out = new Uint8ClampedArray(wide * tall);
  for (let row = 0; row < tall; row += 1) out.set(luminance.subarray((top + row) * width + left, (top + row) * width + left + wide), row * wide);
  return { luminance: out, width: wide, height: tall };
}

/** The shortest linear barcode crosses from light to dark and back more often than this in one row. */
const FEWEST_EDGES = 20;
const EDGE = 24;
/** The rows with enough edges for a barcode, from the first to the last. Skipping the rest keeps every look quick. */
function barred({ luminance, width, height }: Frame): Box | null {
  let first = -1;
  let last = -1;
  for (let row = 0; row < height; row += 1) {
    let low = 255; let high = 0; let rising = true; let edges = 0;
    for (let at = row * width; at < (row + 1) * width; at += 1) {
      const now = luminance[at];
      if (now < low) low = now;
      if (now > high) high = now;
      if (rising ? high - now >= EDGE : now - low >= EDGE) { edges += 1; rising = !rising; low = now; high = now; }
    }
    if (edges < FEWEST_EDGES) continue;
    if (first < 0) first = row;
    last = row;
  }
  return first < 0 ? null : { x: 0, y: first, width, height: last + 1 - first };
}

/** The smallest place, in pixels, that is judged locally or searched for another code. */
const SMALLEST = 40;
/** A tall barcode is read once for every slice of it. More than this and the frame is left as read. */
const PLACES = 24;

/**
 * Linear barcodes: reads one, then each place around it on its own, until nothing is left or a second value shows up.
 * On its own, because one label changes what counts as black across the whole row, which can hide the label beside it.
 * `known` is a code already found in this frame. `turnBack` gives a box as it lies in the full frame.
 */
function lookAround(types: BarcodeType[], whole: Frame, known: Box | null, found: Map<string, Box | null>, turnBack: (box: Box | null) => Box | null) {
  let places = PLACES;
  const lookAt = (frame: Frame, dx: number, dy: number) => {
    let rows = everyNthRow(frame, LINEAR_ROW_STEP);
    let top = 0;
    let box: Box | null = null;
    if (found.size) {
      const bars = barred(rows);
      if (!bars) return;
      rows = part(rows, bars);
      top = bars.y * LINEAR_ROW_STEP;
    }
    let result = decode(types, rows, HybridBinarizer);
    if (result) box = boxOf(result.getResultPoints(), rows.height, LINEAR_ROW_STEP);
    else if (found.size) {
      top = Math.max(0, Math.min(top, frame.height - SMALLEST));
      const strip = part(frame, { x: 0, y: top, width: frame.width, height: Math.max(SMALLEST, rows.height * LINEAR_ROW_STEP) });
      result = decode(types, strip, LocalRows);
      if (result) box = boxOf(result.getResultPoints(), strip.height, 1);
    }
    if (!result) return;
    if (box) box = { ...box, y: box.y + top };
    if (!found.has(result.getText())) found.set(result.getText(), turnBack(box && { ...box, x: box.x + dx, y: box.y + dy }));
    if (box) around(frame, box, dx, dy);
  };
  const around = (frame: Frame, box: Box, dx: number, dy: number) => {
    const left = Math.floor(box.x);
    const top = Math.floor(box.y);
    const right = Math.ceil(box.x + box.width);
    const bottom = Math.ceil(box.y + box.height);
    for (const place of [{ x: 0, y: top, width: left, height: bottom - top }, { x: right, y: top, width: frame.width - right, height: bottom - top },
      { x: 0, y: 0, width: frame.width, height: top }, { x: 0, y: bottom, width: frame.width, height: frame.height - bottom }]) {
      if (found.size > 1 || places <= 0) return;
      if (place.width < SMALLEST || place.height < 2 * LINEAR_ROW_STEP) continue;
      places -= 1;
      lookAt(part(frame, place), dx + place.x, dy + place.y);
    }
  };
  if (known) around(whole, known, 0, 0); else lookAt(whole, 0, 0);
}

/** Columns become rows, so a barcode turned on its side reads like any other. */
function turned({ luminance, width, height }: Frame): Frame {
  const out = new Uint8ClampedArray(luminance.length);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) out[x * height + y] = luminance[y * width + x];
  return { luminance: out, width: height, height: width };
}
const turn = (box: Box | null) => box && { x: box.y, y: box.x, width: box.height, height: box.width };

export function readBarcodes(frame: Frame, types: BarcodeType[] = ALL_TYPES): Detection[] {
  const found = new Map<string, Box | null>();
  const linear = types.filter(type => LINEAR.includes(type));
  if (linear.length) lookAround(linear, frame, null, found, box => box);
  look(types.filter(type => !LINEAR.includes(type)), frame, found);
  if (linear.length && found.size < 2) lookAround(linear, turned(frame), turn([...found.values()][0] ?? null), found, turn);
  return [...found].map(([value, box]) => ({ value, box }));
}

/** The frame the camera is showing now, no wider than needed to read it. Null until the video has a picture. */
export function grabFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): Frame | null {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(video, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const luminance = new Uint8ClampedArray(width * height);
  for (let pixel = 0; pixel < luminance.length; pixel += 1) {
    const at = pixel * 4;
    luminance[pixel] = (data[at] + 2 * data[at + 1] + data[at + 2]) >> 2;
  }
  return { luminance, width, height };
}

/** How a barcode looked when it was last read, coarsely enough that focus does not matter, and where it is now. */
export interface Sighting { cells: Float32Array; cols: number; rows: number; x: number; y: number }

/** Cells across a frame. */
const ACROSS = 48;
/** Nearer or further away than when it was read. */
const SIZES = [1, 0.7, 0.85, 1.2, 1.4];
/** How alike a place must look to count as the barcode: a little where it was, a lot anywhere else. */
const ALIKE_HERE = 0.45;
const ALIKE_ELSEWHERE = 0.75;
/** "Where it was" reaches this many cells, for an unsteady hand. */
const REACH = 6;
/** Less contrast than this share of the barcode's own is an even surface, not a barcode. */
const FAINT = 0.12;
/** Cells this bright or dark show nothing: glare, or no light. */
const GLARE = 245;
const DARK = 12;

function coarse({ luminance, width, height }: Frame) {
  const size = Math.max(1, Math.round(width / ACROSS));
  const cols = Math.floor(width / size);
  const rows = Math.floor(height / size);
  const mean = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row += 1) for (let col = 0; col < cols; col += 1) {
    let sum = 0;
    let count = 0;
    for (let y = row * size; y < (row + 1) * size; y += 2) for (let x = col * size; x < (col + 1) * size; x += 2) {
      sum += luminance[y * width + x];
      count += 1;
    }
    mean[row * cols + col] = sum / count;
  }
  return { mean, cols, rows, size };
}

/** Remembers a barcode just read, with its surroundings. Without a position, the whole frame stands for it. */
export function sight(frame: Frame, box: Box | null): Sighting {
  const { mean, cols, rows, size } = coarse(frame);
  const { x, y, width, height } = box ?? { x: 0, y: 0, width: frame.width, height: frame.height };
  const room = box ? Math.max(2 * size, Math.min(width, height) * 0.4) : 0;
  const left = Math.max(0, Math.floor((x - room) / size));
  const top = Math.max(0, Math.floor((y - room) / size));
  const right = Math.min(cols, Math.ceil((x + width + room) / size));
  const bottom = Math.min(rows, Math.ceil((y + height + room) / size));
  const cells = new Float32Array((right - left) * (bottom - top));
  for (let row = top; row < bottom; row += 1) cells.set(mean.subarray(row * cols + left, row * cols + right), (row - top) * (right - left));
  return { cells, cols: right - left, rows: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 };
}

/**
 * Where a barcode that was not read may still be, or null when it has left the picture. Not reading it proves nothing:
 * it can be out of focus, under glare, partly covered or in the dark. It has left only when no place in the picture
 * resembles it and the place where it was can be seen. In doubt it is still there. `others` were read: they are not it.
 */
export function follow(seen: Sighting, frame: Frame, others: Detection[]): Sighting | null {
  if (others.some(other => !other.box)) return seen;
  const { mean, cols, rows, size } = coarse(frame);
  const taken = new Uint8Array(cols * rows);
  for (const { box } of others) {
    for (let row = Math.floor(box!.y / size); row < Math.min(rows, Math.ceil((box!.y + box!.height) / size)); row += 1) {
      taken.fill(1, row * cols + Math.max(0, Math.floor(box!.x / size)), row * cols + Math.min(cols, Math.ceil((box!.x + box!.width) / size)));
    }
  }
  let best = 0;
  let place: Sighting | null = null;
  for (const scale of SIZES) {
    const wide = Math.max(2, Math.round(seen.cols * scale));
    const tall = Math.max(2, Math.round(seen.rows * scale));
    const half = (wide * tall) / 2;
    const sized = new Float32Array(wide * tall);
    for (let row = 0; row < tall; row += 1) for (let col = 0; col < wide; col += 1) {
      sized[row * wide + col] = seen.cells[Math.min(seen.rows - 1, Math.floor((row + 0.5) / scale)) * seen.cols
        + Math.min(seen.cols - 1, Math.floor((col + 0.5) / scale))];
    }
    for (let top = -Math.floor(tall / 2); top <= rows - tall / 2; top += 1) {
      for (let left = -Math.floor(wide / 2); left <= cols - wide / 2; left += 1) {
        const x = left + wide / 2;
        const y = top + tall / 2;
        const here = Math.abs(x - seen.x) <= REACH && Math.abs(y - seen.y) <= REACH;
        const lastRow = Math.min(tall, rows - top);
        const lastCol = Math.min(wide, cols - left);
        let inside = 0; let hidden = 0; let other = 0; let n = 0;
        let a = 0; let b = 0; let aa = 0; let bb = 0; let ab = 0;
        for (let row = Math.max(0, -top); row < lastRow; row += 1) {
          for (let col = Math.max(0, -left); col < lastCol; col += 1) {
            const at = (row + top) * cols + col + left;
            const was = sized[row * wide + col];
            const now = mean[at];
            inside += 1;
            if (taken[at]) { other += 1; continue; }
            if ((now >= GLARE && was < GLARE - 25) || (now <= DARK && was > DARK + 25)) { hidden += 1; continue; }
            n += 1; a += was; b += now; aa += was * was; bb += now * now; ab += was * now;
          }
        }
        if (inside < half || other > inside / 4) continue;
        if (hidden > inside / 2) { if (here) return seen; continue; }
        const spreadWas = Math.sqrt(Math.max(0, aa / n - (a / n) ** 2));
        const spreadNow = Math.sqrt(Math.max(0, bb / n - (b / n) ** 2));
        if (!spreadWas || spreadNow < FAINT * spreadWas) continue;
        const alike = (ab / n - (a / n) * (b / n)) / (spreadWas * spreadNow);
        if (alike >= (here ? ALIKE_HERE : ALIKE_ELSEWHERE) && alike > best) { best = alike; place = { ...seen, x, y }; }
      }
    }
  }
  return place;
}

/**
 * Lines with this much of the same pattern of light and dark are the same bars going on. The pattern is compared, not the
 * brightness: the line that was read may be the pale edge of the bars. A line without contrast shows no bars.
 */
const SAME = 0.8;
const PLAIN = 4;
function alike(a: number[], b: number[]): number {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const [ma, mb] = [mean(a), mean(b)];
  const [sa, sb] = [Math.sqrt(mean(a.map(value => (value - ma) ** 2))), Math.sqrt(mean(b.map(value => (value - mb) ** 2)))];
  return sa < PLAIN || sb < PLAIN ? 0 : mean(a.map((value, i) => (value - ma) * (b[i] - mb))) / (sa * sb);
}
/** A linear barcode's box with its real height. The decoder tells only the line it read, so `boxOf` guesses the rest. */
function measured({ luminance, width, height }: Frame, box: Box): Box {
  const upright = box.width >= box.height;
  if (Math.max(box.width, box.height) < 1.6 * Math.min(box.width, box.height)) return box;
  const [from, to] = upright ? [box.x, box.x + box.width] : [box.y, box.y + box.height];
  const [length, deep] = upright ? [width, height] : [height, width];
  const start = Math.max(0, Math.floor(from));
  const cells = Math.max(1, Math.floor((Math.min(length, to) - start) / 10));
  const line = (at: number) => Array.from({ length: cells }, (_, cell) => {
    let sum = 0;
    for (let i = 0; i < 10; i += 1) { const along = start + cell * 10 + i; sum += upright ? luminance[at * width + along] : luminance[along * width + at]; }
    return sum / 10;
  });
  const read = Math.min(deep - 1, Math.round(upright ? box.y + box.height / 2 : box.x + box.width / 2));
  const bars = line(read);
  const same = (at: number) => at >= 0 && at < deep && alike(line(at), bars) >= SAME;
  let first = read;
  let last = read;
  while (same(first - 3)) first -= 3;
  while (same(last + 3)) last += 3;
  return upright ? { ...box, y: first, height: last + 1 - first } : { ...box, x: first, width: last + 1 - first };
}

/** A code in the scanning frame: `box` as the decoder gave it, `place` with its real height. */
export interface Target extends Detection { place: Box }

/**
 * The scanning frame as it lies in the camera's picture. The worker sees only the middle of the picture, at 4:3, and the
 * frame is drawn as shares of that, so what is searched is exactly what is drawn.
 */
export function targetIn({ width, height }: { width: number; height: number }, { wide, tall }: { wide: number; tall: number }): Box {
  const shown = Math.min(width, (height * 4) / 3);
  const [w, h] = [shown * wide, shown * 0.75 * tall];
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

/** Reads only what lies in the scanning frame. Boxes are given as they lie in the whole picture. */
export function readTarget(frame: Frame, target: Box, types?: BarcodeType[]): Target[] {
  const inside = part(frame, target);
  return readBarcodes(inside, types).map(({ value, box }) => {
    const whole = box && { ...box, x: box.x + Math.floor(target.x), y: box.y + Math.floor(target.y) };
    return { value, box: whole, place: whole ? measured(frame, whole) : target };
  });
}

/** Whether a code lies under the mark in the middle of the scanning frame. */
export const underMark = ({ place }: Target, target: Box): boolean => covers(place, middle(target));

const middle = ({ x, y, width, height }: Box) => ({ x: x + width / 2, y: y + height / 2 });
const covers = (box: Box, { x, y }: { x: number; y: number }) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
const meet = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A code and where it is, or must be. */
export interface Known { value: string; box: Box }

/**
 * Which codes still count as being in the scanning frame, once two were read together. Only position decides; that a code
 * cannot be read says nothing. A code of the pair that is read tells how the view moved and grew, and so where the other
 * must be: it counts until all of it is outside the frame. A different code tells nothing about the view, so the others
 * stay where they were last known, except one whose place the new code now covers. Empty: nothing is ambiguous.
 */
export function stillInFrame(known: Known[], found: Target[], target: Box): Known[] {
  if (!found.length) return known;
  const now = found.map(({ value, place }) => ({ value, box: place }));
  const then = (value: string) => known.find(code => code.value === value)?.box;
  const guide = now.find(code => then(code.value));
  const others = known.filter(({ value }) => !now.some(code => code.value === value)).flatMap(({ value, box }) => {
    const place = guide ? moved(box, then(guide.value)!, guide.box) : box;
    const replaced = !guide && now.some(code => covers(code.box, middle(place)));
    return meet(place, target) && !replaced ? [{ value, box: place }] : [];
  });
  return now.length + others.length > 1 ? [...now, ...others] : [];
}

/** Where a box must be now, if a code that was at `then` is at `now`. */
function moved(box: Box, then: Box, now: Box): Box {
  const scale = Math.max(now.width, now.height) / Math.max(then.width, then.height);
  const [from, to] = [middle(then), middle(now)];
  return { x: to.x + (box.x - from.x) * scale, y: to.y + (box.y - from.y) * scale, width: box.width * scale, height: box.height * scale };
}
