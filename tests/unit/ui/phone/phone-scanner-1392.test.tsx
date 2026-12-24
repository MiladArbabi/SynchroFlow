/**
 * GH-1392 M3.1 / SCAN-UX-01 — the camera part of the one phone scanner: automatic capture, one read per presentation,
 * ambiguity, pending operations and the camera's life. The camera and canvas are faked; decoding is real.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BarcodeScanSurface, type CaptureOutcome } from '../../../../modules/wms/src/ui/components/BarcodeScanSurface';
import { readTarget, targetIn } from '../../../../modules/wms/src/ui/hooks/barcodeFrame';
import { SCAN_FRAME } from '../../../../modules/wms/src/ui/hooks/useBarcodeScanner';
import { installCamera, pictureOf, type Placed, type Surface, type TestCamera, type Trouble } from './cameraScene';

jest.setTimeout(90_000);

let camera: TestCamera;
let onScan: jest.Mock<Promise<CaptureOutcome> | CaptureOutcome, [string]>;
beforeEach(() => {
  jest.useFakeTimers();
  camera = installCamera();
  onScan = jest.fn((_value: string) => 'accepted' as const);
});
afterEach(() => { cleanup(); camera.remove(); jest.useRealTimers(); });

const run = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const read = () => onScan.mock.calls.map(([value]) => value);
type Props = Partial<React.ComponentProps<typeof BarcodeScanSurface>>;
async function open(props: Props = {}) {
  const view = render(<BarcodeScanSurface onScan={onScan} {...props} />);
  await run(200);
  return { ...view, set: (next: Props) => view.rerender(<BarcodeScanSurface onScan={onScan} {...props} {...next} />) };
}
const status = () => screen.getByRole('status');
const pulse = () => screen.queryByTestId('scan-pulse');

describe('continuous capture (CAM-2)', () => {
  it('reads what is shown without any tap, and each new code after it', async () => {
    await open();
    expect(read()).toEqual([]);
    camera.show('AAA111');
    await run(600);
    camera.show('BBB222');
    await run(600);
    expect(read()).toEqual(['AAA111', 'BBB222']);
  });

  it('a code held in view is read once, even when the decoder misses it for a moment', async () => {
    await open();
    camera.show('AAA111');
    await run(4000);
    camera.show();
    await run(450);
    camera.show('AAA111');
    await run(2000);
    expect(read()).toEqual(['AAA111']);
  });

  it('the same code is read again after it leaves the view and is shown again', async () => {
    await open();
    camera.show('AAA111');
    await run(600);
    camera.show();
    await run(1500);
    camera.show('AAA111');
    await run(600);
    expect(read()).toEqual(['AAA111', 'AAA111']);
  });

  it.each<[string, Trouble, number]>([
    ['out of focus', { blur: 9 }, 0],
    ['out of focus in an unsteady hand', { blur: 9 }, 45],
    ['under glare', { glare: 'all' }, 0],
    ['partly under glare', { glare: 'part' }, 0],
    ['partly covered', { finger: true }, 0],
    ['in the dark', { dark: true }, 0],
  ])('a barcode that is still there but %s is not read again, however long it lasts', async (_how, trouble, by) => {
    await open();
    camera.show('AAA111');
    await run(600);
    camera.spoil(trouble, by);
    await run(6000);
    camera.show({ value: 'AAA111', x: 219 + by });
    await run(1200);
    expect(read()).toEqual(['AAA111']);
  });

  it('after a blur, the same code is read again once it has really been taken away', async () => {
    await open();
    camera.show('AAA111');
    await run(600);
    camera.spoil({ blur: 9 });
    await run(2000);
    camera.show('AAA111');
    await run(600);
    camera.show();
    await run(1500);
    camera.show('AAA111');
    await run(600);
    expect(read()).toEqual(['AAA111', 'AAA111']);
  });

  it('identical units shown one after another are each read', async () => {
    await open();
    for (let unit = 0; unit < 4; unit += 1) {
      camera.show({ value: 'AAA111', x: 180 + unit * 25, y: 140 + unit * 20 });
      await run(600);
      camera.show();
      await run(1500);
    }
    expect(read()).toHaveLength(4);
  });

  it('two codes shown in turn are read every time, though their labels look alike', async () => {
    await open();
    for (const code of ['AAA111', 'BBB222', 'AAA111', 'BBB222']) { camera.show(code); await run(1700); }
    expect(read()).toEqual(['AAA111', 'BBB222', 'AAA111', 'BBB222']);
  });

  it('reads a barcode turned on its side', async () => {
    await open();
    camera.show({ value: 'AAA111', vertical: true });
    await run(800);
    expect(read()).toEqual(['AAA111']);
  });

  it('keeps looking silently while nothing can be read', async () => {
    await open();
    await run(2000);
    expect(read()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('looks only for the barcode types the workflow expects', async () => {
    await open({ types: ['ean13'] });
    camera.show('AAA111');
    await run(1500);
    expect(read()).toEqual([]);
  });
});

describe('the scanning frame (CAM-6)', () => {
  it('a barcode in the frame but not under the mark is not read; the worker is told to aim', async () => {
    await open();
    camera.show({ value: 'AAA111', y: 265 });
    await run(1200);
    expect(read()).toEqual([]);
    expect(status()).toHaveTextContent('Aim at one barcode.');
    camera.show('AAA111');
    await run(600);
    expect(read()).toEqual(['AAA111']);
    expect(status()).toBeEmptyDOMElement();
  });

  it('a barcode outside the frame is not read and does not disturb the one under the mark', async () => {
    await open();
    const outside = { value: 'BBB222', y: 20, tall: 60 };
    camera.show(outside);
    await run(1200);
    expect(read()).toEqual([]);
    expect(status()).toBeEmptyDOMElement();
    camera.show(outside, 'AAA111');
    await run(600);
    expect(read()).toEqual(['AAA111']);
  });

  it.each([
    ['wide', 1280, 720, { x: 208, y: 144, width: 864, height: 432 }],
    ['tall', 720, 1280, { x: 36, y: 478, width: 648, height: 324 }],
    ['the preview\'s own', 640, 480, { x: 32, y: 96, width: 576, height: 288 }],
  ])('the frame drawn is the area scanned, for a %s camera picture', async (_shape, width, height, area) => {
    await open();
    const scanned = targetIn({ width, height }, SCAN_FRAME);
    (Object.keys(area) as Array<keyof typeof area>).forEach(side => expect(scanned[side]).toBeCloseTo(area[side], 3));
    // The preview shows the middle of the picture at 4:3, so the frame is drawn as shares of that.
    const shown = { width: Math.min(width, height * 4 / 3), height: Math.min(width, height * 4 / 3) * 3 / 4 };
    const drawn = getComputedStyle(screen.getByTestId('scan-frame'));
    expect(parseFloat(drawn.width) / 100).toBeCloseTo(scanned.width / shown.width, 3);
    expect(parseFloat(drawn.height) / 100).toBeCloseTo(scanned.height / shown.height, 3);
    expect(parseFloat(drawn.left) / 100).toBeCloseTo((1 - scanned.width / shown.width) / 2, 3);
    expect(parseFloat(drawn.top) / 100).toBeCloseTo((1 - scanned.height / shown.height) / 2, 3);
  });
});

describe('where a barcode is (CAM-6)', () => {
  // The decoder reads the line nearest the middle (240) that it can. Here that is the very first or last line of the bars.
  it.each([['first', 244], ['last', 127]])('its real height is found, also when it was read on the %s line of its bars', (_line, y) => {
    for (const shade of [220, 170, 110]) {
      const picture = pictureOf([{ value: 'AAA111', y, soft: true }], { shade });
      const [code] = readTarget(picture, targetIn(picture, SCAN_FRAME));
      expect(Math.abs(code.place.y - y)).toBeLessThanOrEqual(6);
      expect(Math.abs(code.place.y + code.place.height - (y + 110))).toBeLessThanOrEqual(6);
    }
  });
});

describe('two barcodes are never taken for one (CAM-6)', () => {
  const near = [{ value: 'AAA111', x: 40 }, { value: 'BBB222', x: 290 }];
  const apart = [{ value: 'AAA111', x: 40 }, { value: 'BBB222', x: 380 }];
  const stacked = [{ value: 'AAA111', y: 110 }, { value: 'BBB222', y: 260 }];
  /** The first is under the mark. */
  const marked = [{ value: 'AAA111', y: 140 }, { value: 'BBB222', y: 274 }];
  const closer = (value: string) => ({ value, module: 4 });
  it.each<[string, Surface, Placed[], Placed]>([
    ['side by side', { shade: 220 }, apart, closer('BBB222')],
    ['one above the other', { shade: 220 }, stacked, closer('BBB222')],
    ['with one under the mark', { shade: 220 }, marked, closer('AAA111')],
    ['on a mid-grey surface', { shade: 170 }, apart, closer('BBB222')],
    ['on a mid-grey surface, close together', { shade: 170 }, near, { value: 'BBB222', module: 4, x: 56 }],
    ['on a dim surface', { shade: 110 }, apart, closer('BBB222')],
    ['on a dark surface', { shade: 50 }, apart, closer('BBB222')],
    ['on a carton with a strip of tape between them', { shade: 145, tape: { x: 262, width: 70, shade: 200 } }, apart, closer('BBB222')],
    ['small, on a mid-grey surface', { shade: 170 }, [{ value: 'AAA111', x: 60, module: 1 }, { value: 'BBB222', x: 420, module: 1 }], closer('BBB222')],
    ['read on the edge of its bars', { shade: 170 }, [{ value: 'AAA111', y: 120 }, { value: 'BBB222', y: 244, soft: true }], { value: 'BBB222', module: 4, y: 135 }],
    ['large, one above the other', { shade: 170 }, [{ value: 'AAA111', x: 60, y: 110, module: 3 }, { value: 'BBB222', x: 240, y: 260, module: 3 }], { value: 'BBB222', module: 5 }],
    ['with one turned on its side', { shade: 170 }, [{ value: 'AAA111', x: 40 }, { value: 'BBB222', x: 420, y: 120, vertical: true }], closer('AAA111')],
  ])('%s: nothing is read until the worker moves in on one', async (_how, surface, codes, movedIn) => {
    await open();
    camera.on(surface);
    camera.show(...codes);
    await run(2000);
    expect(read()).toEqual([]);
    expect(status()).toHaveTextContent('Aim at one barcode.');
    camera.show(movedIn);
    await run(600);
    expect(read()).toEqual([movedIn.value]);
    expect(status()).toBeEmptyDOMElement();
  });

  it.each<[string, Placed[], number]>([
    ['side by side, the first covered', apart, 0], ['side by side, the second covered', apart, 1],
    ['the one under the mark covered', marked, 0], ['the one beside the mark covered', marked, 1],
  ])('one of the two that can no longer be read still counts: %s', async (_how, codes, covered) => {
    await open();
    camera.show(...codes);
    await run(450);
    expect(status()).toHaveTextContent('Aim at one barcode.');
    camera.show(...codes.map((code, index) => ({ ...code, smudged: index === covered })));
    await run(4000);
    expect(read()).toEqual([]);
    expect(status()).toHaveTextContent('Move closer or type.');
    camera.show(closer(codes[1 - covered].value));
    await run(600);
    expect(read()).toEqual([codes[1 - covered].value]);
    expect(status()).toBeEmptyDOMElement();
  });

  it('a barcode read on the edge of its bars does not make the other seem further away than it is', async () => {
    await open();
    camera.show({ value: 'AAA111', y: 244, tall: 40, soft: true }, { value: 'BBB222', y: 310, tall: 60 });
    await run(450);
    expect(status()).toHaveTextContent('Aim at one barcode.');
    // Two and a half times nearer: the other is still partly in the frame (its bars start at 356 of 384) and cannot be read.
    camera.show({ value: 'AAA111', module: 5, y: 190, tall: 100 }, { value: 'BBB222', module: 5, y: 356, tall: 100, smudged: true });
    await run(1500);
    expect(read()).toEqual([]);
    expect(status()).not.toBeEmptyDOMElement();
  });

  it('taking the other away with the phone held still does not release; moving in does', async () => {
    await open();
    camera.show(...marked);
    await run(450);
    camera.show(marked[0]);
    await run(6000);
    expect(read()).toEqual([]);
    expect(status()).toHaveTextContent('Move closer or type.');
    camera.show(closer('AAA111'));
    await run(600);
    expect(read()).toEqual(['AAA111']);
  });

  it('a third barcode does not get past an unresolved pair by being different, only by its position', async () => {
    await open();
    camera.show({ value: 'AAA111', x: 270, module: 1 }, { value: 'BBB222', x: 480, module: 1 });
    await run(450);
    camera.show({ value: 'CCC333', module: 1 });
    await run(4000);
    expect(read()).toEqual([]);
    expect(status()).toHaveTextContent('Move closer or type.');
    camera.show({ value: 'CCC333', module: 3 });
    await run(600);
    expect(read()).toEqual(['CCC333']);
  });

  it('a code just read, with another beside it: the other is not read until it is alone', async () => {
    await open();
    camera.show('AAA111');
    await run(600);
    const both = [{ value: 'AAA111', y: 274 }, { value: 'BBB222', y: 140 }];
    camera.show(...both);
    await run(450);
    camera.show({ ...both[0], smudged: true }, both[1]);
    await run(2000);
    expect(read()).toEqual(['AAA111']);
    camera.show(closer('BBB222'));
    await run(600);
    expect(read()).toEqual(['AAA111', 'BBB222']);
  });
});

describe('a pending outcome (CAM-7)', () => {
  it('nothing else is read until the outcome is known, then capture rearms by itself', async () => {
    let settle!: (outcome: CaptureOutcome) => void;
    onScan.mockImplementationOnce(() => new Promise<CaptureOutcome>(resolve => { settle = resolve; }));
    await open();
    camera.show('AAA111');
    await run(600);
    camera.show('BBB222');
    await run(3000);
    expect(read()).toEqual(['AAA111']);
    expect(pulse()).toBeNull();
    await act(async () => { settle('accepted'); });
    await run(600);
    expect(read()).toEqual(['AAA111', 'BBB222']);
  });

  it('stays closed when no outcome could be established', async () => {
    onScan.mockImplementationOnce(() => Promise.reject(new Error('unknown')));
    await open();
    camera.show('AAA111');
    await run(600);
    camera.show('BBB222');
    await run(3000);
    expect(read()).toEqual(['AAA111']);
  });

  it('reads nothing while suspended, and does not read a still barcode again afterwards', async () => {
    const view = await open();
    camera.show('AAA111');
    await run(600);
    view.set({ suspended: true });
    await run(3000);
    view.set({ suspended: false });
    await run(1500);
    expect(read()).toEqual(['AAA111']);
    view.set({ suspended: true });
    camera.show('BBB222');
    await run(1500);
    expect(read()).toEqual(['AAA111']);
    view.set({ suspended: false });
    await run(800);
    expect(read()).toEqual(['AAA111', 'BBB222']);
  });
});

describe('the current step (CAM-3)', () => {
  it('a read goes to the handler in place now, not the one the camera started with', async () => {
    const later = jest.fn((_value: string) => 'accepted' as const);
    const view = await open();
    view.set({ onScan: later });
    camera.show('AAA111');
    await run(600);
    expect(later).toHaveBeenCalledWith('AAA111');
    expect(onScan).not.toHaveBeenCalled();
    expect(camera.getUserMedia).toHaveBeenCalledTimes(1);
  });
});

describe('confirmation (CAM-8)', () => {
  it('an accepted read pulses around the barcode, briefly; a rejected one does not', async () => {
    onScan.mockImplementation(value => value === 'AAA111' ? 'accepted' : 'rejected');
    await open();
    camera.show('AAA111');
    await run(450);
    expect(pulse()).toHaveAttribute('data-shape', 'barcode');
    await run(1500);
    expect(pulse()).toBeNull();
    camera.show('BBB222');
    await run(600);
    expect(read()).toEqual(['AAA111', 'BBB222']);
    expect(pulse()).toBeNull();
  });

  it('turns the animation off for a worker who asked for less motion, keeping the highlight', async () => {
    await open();
    camera.show('AAA111');
    await run(450);
    expect(pulse()).not.toBeNull();
    // The style engine inserts rules directly into the sheet here, so the sheet is read, not the tag's text.
    const css = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules)).map(rule => rule.cssText).join('');
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\{[^}]*animation:\s*none/);
  });
});

describe('the camera\'s life (CAM-4)', () => {
  it('stops when the screen closes, also when the camera opens late', async () => {
    const view = await open();
    view.unmount();
    expect(camera.stopped()).toBe(true);
    let deliver!: () => void;
    const late = { stop: jest.fn() };
    camera.getUserMedia.mockImplementationOnce(() => new Promise(resolve => {
      deliver = () => resolve({ getTracks: () => [late], getVideoTracks: () => [late] } as never);
    }));
    const second = render(<BarcodeScanSurface onScan={onScan} />);
    await run(200);
    second.unmount();
    await act(async () => { deliver(); });
    expect(late.stop).toHaveBeenCalled();
  });

  it('stops when the page goes to the background and says so, so the next start is a tap', async () => {
    const onStop = jest.fn();
    await open({ onStop });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    try {
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(camera.stopped()).toBe(true);
      expect(onStop).toHaveBeenCalledTimes(1);
      camera.show('AAA111');
      await run(1000);
      expect(read()).toEqual([]);
    } finally {
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
  });

  it('a page being put away stops the camera and says so', async () => {
    const onStop = jest.fn();
    await open({ onStop });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(camera.stopped()).toBe(true);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it.each([['NotAllowedError', /camera access is off/i], ['NotFoundError', /no camera/i], ['NotReadableError', /camera isn.t available/i]])(
    '%s is explained, and can be tried again', async (name, words) => {
      camera.getUserMedia.mockImplementationOnce(() => Promise.reject(Object.assign(new Error(name), { name })));
      await open();
      expect(screen.getByRole('alert')).toHaveTextContent(words);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await run(200);
      camera.show('AAA111');
      await run(600);
      expect(read()).toEqual(['AAA111']);
    });

  it('a browser without camera access, such as an insecure address, says so', async () => {
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent(/can.t use the camera/i);
  });
});
