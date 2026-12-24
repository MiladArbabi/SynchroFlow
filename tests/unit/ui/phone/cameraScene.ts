/**
 * GH-1392 — a camera for tests. Only the browser's camera and canvas are replaced: what "the camera sees" is a real
 * Code 128 image, so the real decoder reads it.
 */
import { Code128Reader } from '@zxing/library';

/** `module` is the width of the thinnest bar. `smudged`: there, but its bars are partly covered, so it cannot be read.
 * `tall`: how long the bars are. `soft`: the first and last line of the bars is pale, as in a real picture. Without `x` and `y` a code lies in the middle, under the scanner's mark. */
export interface Placed { value: string; x?: number; y?: number; vertical?: boolean; module?: number; smudged?: boolean; tall?: number; soft?: boolean }
const WIDTH = 640;
const HEIGHT = 480;
const MODULE = 2;
const BAR_LENGTH = 110;
/** What the codes lie on. Codes are printed on white labels, so taking one away changes the picture. */
const DESK = 220;
const LABEL_MARGIN = 24;

/** Widths of the alternating black and white bars, starting black (Code 128, set B). */
function bars(value: string): number[] {
  const symbols = [104, ...[...value].map(char => char.charCodeAt(0) - 32)];
  const checksum = symbols.reduce((sum, symbol, index) => sum + symbol * (index || 1), 0) % 103;
  const patterns = (Code128Reader as unknown as { CODE_PATTERNS: number[][] }).CODE_PATTERNS;
  return [...symbols, checksum, 106].flatMap(symbol => Array.from(patterns[symbol]));
}

const lengthOf = (value: string, module: number) => bars(value).reduce((sum, width) => sum + width, 0) * module;
function placed({ value, x, y, vertical = false, module = MODULE, smudged = false, tall = BAR_LENGTH, soft = false }: Placed) {
  const length = lengthOf(value, module);
  const [wide, high] = vertical ? [tall, length] : [length, tall];
  return { value, vertical, module, smudged, tall, soft, wide, high, x: x ?? Math.round((WIDTH - wide) / 2), y: y ?? Math.round((HEIGHT - high) / 2) };
}

function paint(pixels: Uint8ClampedArray, shade: number, left: number, top: number, width: number, height: number) {
  for (let y = Math.max(0, top); y < Math.min(HEIGHT, top + height); y += 1) {
    pixels.fill(shade, (y * WIDTH + Math.max(0, left)) * 4, (y * WIDTH + Math.min(WIDTH, left + width)) * 4);
  }
}

/** Out of focus: every pixel becomes the mean of its neighbours, along rows and then columns. */
function blurred(pixels: Uint8ClampedArray, radius: number): Uint8ClampedArray {
  const pass = (from: Uint8ClampedArray, lines: number, length: number, at: (line: number, i: number) => number) => {
    const to = new Uint8ClampedArray(from.length);
    for (let line = 0; line < lines; line += 1) {
      let sum = 0;
      let count = 0;
      for (let i = -radius; i < length; i += 1) {
        if (i + radius < length) { sum += from[at(line, i + radius)]; count += 1; }
        if (i - radius - 1 >= 0) { sum -= from[at(line, i - radius - 1)]; count -= 1; }
        if (i >= 0) to.fill(sum / count, at(line, i), at(line, i) + 4);
      }
    }
    return to;
  };
  return pass(pass(pixels, HEIGHT, WIDTH, (y, x) => (y * WIDTH + x) * 4), WIDTH, HEIGHT, (x, y) => (y * WIDTH + x) * 4);
}

/** Ways a barcode that is still there cannot be read. */
export type Trouble = { blur?: number; glare?: 'all' | 'part'; finger?: boolean; dark?: boolean };
function troubled(clean: Uint8ClampedArray, { blur, glare, finger, dark }: Trouble): Uint8ClampedArray {
  if (dark) return new Uint8ClampedArray(clean.length).fill(4);
  const pixels = blur ? blurred(clean, blur) : clean.slice();
  if (glare) paint(pixels, 255, glare === 'all' ? 0 : 259, 120, glare === 'all' ? WIDTH : 70, 230);
  if (finger) paint(pixels, 110, 289, 150, 50, HEIGHT);
  return pixels;
}

/** A bright strip across the surface, like tape on a carton. */
export interface Surface { shade: number; tape?: { x: number; width: number; shade: number } }
function draw(codes: Placed[], { shade, tape }: Surface = { shade: DESK }): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(shade);
  if (tape) paint(pixels, tape.shade, tape.x, 0, tape.width, HEIGHT);
  const all = codes.map(placed);
  for (const { x, y, wide, high, module } of all) {
    // Code 128 needs ten bar widths of white on either side.
    const margin = Math.max(LABEL_MARGIN, 10 * module);
    paint(pixels, 255, x - margin, y - margin, wide + 2 * margin, high + 2 * margin);
  }
  const black = (x: number, y: number, shade: number) => {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) throw new Error('barcode drawn outside the frame');
    const at = (y * WIDTH + x) * 4;
    pixels[at] = pixels[at + 1] = pixels[at + 2] = shade;
  };
  for (const { value, x, y, vertical, module, smudged, tall, soft } of all) {
    let along = 0;
    bars(value).forEach((width, index) => {
      for (let step = 0; step < width * module; step += 1, along += 1) {
        if (index % 2) continue;
        for (let across = 0; across < tall; across += 1) {
          const shade = soft && (across === 0 || across === tall - 1) ? 180 : 0;
          if (vertical) black(x + across, y + along, shade); else black(x + along, y + across, shade);
        }
      }
    });
    if (smudged) paint(pixels, 110, x + along * 0.3, y - LABEL_MARGIN, along * 0.25, tall + 2 * LABEL_MARGIN);
  }
  return pixels;
}

/** The picture of these codes, as the scanner gets it. */
export function pictureOf(codes: Placed[], surface?: Surface) {
  return { luminance: draw(codes, surface).filter((_, i) => i % 4 === 0), width: WIDTH, height: HEIGHT };
}

export function installCamera() {
  let codes: Placed[] = [];
  let surface: Surface | undefined;
  let pixels = draw(codes);
  const tracks: Array<{ stop: jest.Mock }> = [];
  const open = async () => {
    const track = { stop: jest.fn(), getCapabilities: () => ({}), applyConstraints: jest.fn(async () => undefined),
      addEventListener: jest.fn(), removeEventListener: jest.fn() };
    tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  const getUserMedia = jest.fn(open);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  const media = HTMLMediaElement.prototype;
  const originals = [[media, 'play'], [media, 'readyState'], [media, 'srcObject'], [HTMLVideoElement.prototype, 'videoWidth'],
    [HTMLVideoElement.prototype, 'videoHeight'], [HTMLCanvasElement.prototype, 'getContext']]
    .map(([target, name]) => [target, name, Object.getOwnPropertyDescriptor(target, name as string)] as const);
  const give = (target: object, name: string, descriptor: PropertyDescriptor) =>
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
  give(media, 'play', { value: jest.fn(async () => undefined), writable: true });
  give(media, 'readyState', { get: () => 4 });
  give(media, 'srcObject', { get: () => null, set: () => undefined });
  give(HTMLVideoElement.prototype, 'videoWidth', { get: () => WIDTH });
  give(HTMLVideoElement.prototype, 'videoHeight', { get: () => HEIGHT });
  give(HTMLCanvasElement.prototype, 'getContext', { writable: true,
    value: () => ({ drawImage: () => undefined, getImageData: () => ({ data: pixels, width: WIDTH, height: HEIGHT }) }) });
  return {
    getUserMedia,
    /** Every camera track opened, oldest first. */
    tracks,
    stopped: () => tracks.length > 0 && tracks.every(track => track.stop.mock.calls.length > 0),
    /** Puts these barcodes, and nothing else, in front of the camera. */
    show: (...next: Array<Placed | string>) => {
      codes = next.map(code => typeof code === 'string' ? { value: code } : code);
      pixels = draw(codes, surface);
    },
    /** What the codes shown from now on lie on. */
    on: (next: Surface) => { surface = next; },
    /** The same barcodes, still there, but unreadable. `by` moves them that many pixels, as an unsteady hand does. */
    spoil: (trouble: Trouble, by = 0) => {
      pixels = troubled(draw(codes.map(code => ({ ...code, x: placed(code).x + by })), surface), trouble);
    },
    remove: () => {
      for (const [target, name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(target, name as string, descriptor);
        else delete (target as unknown as Record<string, unknown>)[name as string];
      }
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    },
  };
}
export type TestCamera = ReturnType<typeof installCamera>;
