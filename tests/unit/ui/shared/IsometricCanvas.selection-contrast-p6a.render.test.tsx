/**
 * MAP-05 P6-A. A selection on an inspection map is shown by contrast: the chosen location keeps its own colours and marks and
 * everything unrelated steps back. No outline is drawn for it. Pack is an open ecommerce bench.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { IsometricCanvas } from '../../../../modules/shared/src/ui';
import { MAP_SURFACES, tokenCssVars } from '../../../../apps/frontend/src/themes/tokens';

type Props = React.ComponentProps<typeof IsometricCanvas>;
type Zone = Props['zones'][number];
const zone = (code: string, x: number | null, y: number | null, extra: Record<string, unknown> = {}) => ({
  location_code: code, type: 'bin', parent_location_code: 'FLOOR', barcode: null, active: true, children_count: 0, position_x: x, position_y: y,
  width: 1.5, depth: 1, orientation: 0, rack_levels: 3, rack_level: null, zone_type: 'pick', last_printed_at: null, warehouse_name: 'Main', ...extra,
}) as unknown as Zone;
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', parent_location_code: null, width: 14, depth: 14, rack_levels: null, zone_type: null });
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;
const target = (c: HTMLElement, code: string) => c.querySelector(`[aria-label="Inspect location ${code}"]`) as unknown as SVGElement;
const strength = (c: HTMLElement, code: string) => Number(box(c, code).getAttribute('opacity'));
const camera = (c: HTMLElement) => box(c, 'FLOOR').querySelector('[data-face="top"]')!.getAttribute('points');
const racks = [floor, zone('A', 2, 2), zone('B', 8, 2), zone('C', 2, 8), zone('D', 8, 8)];
const show = (extra: Partial<Props> = {}, zones = racks) => render(<IsometricCanvas zones={zones} enableHoverFocus {...extra} />);

describe('selection through contrast', () => {
  it('draws no outline for the chosen location and names it', () => {
    const { container: c } = show({ selectedLocationCode: 'A' });
    expect(c.querySelector('[data-selection]')).toBeNull();
    expect(c.querySelector('polygon[stroke-dasharray="4 2"]')).toBeNull();
    expect(c.querySelector('[data-map-labels]')).toHaveTextContent('A');
    expect(target(c, 'A')).toHaveAttribute('aria-pressed', 'true');
  });
  it('leaves the chosen location exactly as it was drawn, and dims the others clearly', () => {
    const work: Props['workStateByLocation'] = { A: 'action', B: 'action' };
    const before = show({ workStateByLocation: work }), plain = box(before.container, 'A').outerHTML;
    before.unmount();
    const { container: c } = show({ workStateByLocation: work, selectedLocationCode: 'A' });
    expect(box(c, 'A').outerHTML).toBe(plain);
    for (const other of ['B', 'C', 'D']) expect(strength(c, other)).toBeLessThanOrEqual(0.45);
  });
  it('adds no light edge under a pointer that is still over the chosen location', () => {
    const { container: c } = show({ selectedLocationCode: 'A' });
    const still = box(c, 'A').innerHTML;
    fireEvent.mouseEnter(target(c, 'A'));
    expect(box(c, 'A').innerHTML).toBe(still);
  });
  it('keeps pulses, and a problem elsewhere at full strength', () => {
    const { container: c } = show({ selectedLocationCode: 'A', livePulses: true, workStateByLocation: { A: 'action', B: 'action', C: 'attention' } });
    for (const code of ['A', 'B', 'C']) expect(c.querySelector(`[data-edge-pulse="${code}"]`)).not.toBeNull();
    expect(strength(c, 'C')).toBe(1);
  });
  it('restores every location on deselection and never moves the camera', () => {
    const { container: c, rerender } = show();
    const plain = racks.slice(1).map(z => box(c, z.location_code).outerHTML), at = camera(c);
    rerender(<IsometricCanvas zones={racks} enableHoverFocus selectedLocationCode="A" />);
    expect(camera(c)).toBe(at);
    rerender(<IsometricCanvas zones={racks} enableHoverFocus selectedLocationCode={null} />);
    expect(racks.slice(1).map(z => box(c, z.location_code).outerHTML)).toEqual(plain);
    expect(camera(c)).toBe(at);
  });
  it('shows an exact level by the other levels of its rack stepping back', () => {
    const { container: c } = show({ selectedLocationCode: 'A-L2' }, [...racks, level('A', 1), level('A', 2), level('A', 3)]);
    const of = (n: number) => c.querySelector(`[data-rack-level-code="A-L${n}"]`)!;
    expect(of(2)).not.toHaveAttribute('opacity');
    for (const n of [1, 3]) expect(Number(of(n).getAttribute('opacity'))).toBeLessThanOrEqual(0.45);
    expect(strength(c, 'A')).toBe(1);
    expect(c.querySelector('[data-selection]')).toBeNull();
  });
  it('never dims a level with a problem', () => {
    const { container: c } = show({ selectedLocationCode: 'A-L2', workStateByLocation: { 'A-L1': 'attention' } }, [...racks, level('A', 1), level('A', 2)]);
    expect(c.querySelector('[data-rack-level-code="A-L1"]')).not.toHaveAttribute('opacity');
  });
  it('shows an aisle by its own floor and what stands in it', () => {
    const aisle = zone('AISLE', 1, 1, { type: 'lane', width: 4, depth: 4, rack_levels: null, zone_type: null });
    const zones = [floor, aisle, zone('IN', 2, 2, { parent_location_code: 'AISLE' }), zone('OUT', 8, 8)];
    const shade = (c: HTMLElement) => Number(box(c, 'AISLE').querySelector('[data-face="top"]')!.getAttribute('fill-opacity'));
    const codes = new Set(['AISLE', 'IN', 'OUT']);
    const before = show({ inspectableLocationCodes: codes, contextualNames: true }, zones), quiet = shade(before.container);
    before.unmount();
    const { container: c } = show({ inspectableLocationCodes: codes, contextualNames: true, selectedLocationCode: 'AISLE' }, zones);
    expect(shade(c)).toBeGreaterThan(quiet);
    expect(strength(c, 'IN')).toBe(1);
    expect(strength(c, 'OUT')).toBeLessThanOrEqual(0.45);
  });
  it('leaves screens that guide a task as they were', () => {
    const { container: c } = render(<IsometricCanvas zones={racks} selectedLocationCode="A" />);
    expect(box(c, 'A').querySelector('polygon[stroke-dasharray="4 2"]')).not.toBeNull();
    expect(strength(c, 'B')).toBe(1);
  });
});

describe('keyboard focus stays visible', () => {
  // jsdom does not decide how focus arrived; the browser check does.
  const arrive = (el: Element, keyboard: boolean) => {
    const real = el.matches.bind(el);
    el.matches = (selector: string) => selector === ':focus-visible' ? keyboard : real(selector);
    act(() => (el as unknown as HTMLElement).focus());
  };
  it('marks a location reached by keyboard, also when it is the chosen one', () => {
    const { container: c } = show({ selectedLocationCode: 'A' });
    arrive(target(c, 'A'), true);
    expect(c.querySelector('[data-focus-ring="A"]')).toHaveAttribute('stroke', 'var(--accent)');
    act(() => (target(c, 'A') as unknown as HTMLElement).blur());
    expect(c.querySelector('[data-focus-ring]')).toBeNull();
  });
  it('marks the exact level, not its rack', () => {
    const { container: c } = show({}, [...racks, level('A', 1), level('A', 2)]);
    arrive(c.querySelector('[data-rack-level-code="A-L2"]')!, true);
    expect(c.querySelectorAll('[data-focus-ring]')).toHaveLength(1);
    expect(c.querySelector('[data-focus-ring="A-L2"]')).not.toBeNull();
  });
  it('draws nothing for a press', () => {
    const { container: c } = show();
    arrive(target(c, 'A'), false);
    expect(c.querySelector('[data-focus-ring]')).toBeNull();
  });
});

describe('packing bench', () => {
  const pack = (extra: Record<string, unknown> = {}, props: Partial<Props> = {}) =>
    show(props, [floor, zone('PACK', 4, 4, { zone_type: 'pack', width: 2.5, depth: 1.4, rack_levels: null, ...extra })]).container;
  const pairs = (el: Element) => Array.from(el.querySelectorAll('polygon,path')).flatMap(p => [...(p.getAttribute('points') ?? p.getAttribute('d') ?? '').matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]));
  const width = (el: Element) => { const xs = pairs(el).map(p => p[0]); return Math.max(...xs) - Math.min(...xs); };
  const parts = ['cartons', 'printer', 'screen'];
  it('is an open bench with flat cartons at the rear, a label printer and one small screen, and nothing else', () => {
    const c = pack();
    for (const part of parts) expect(box(c, 'PACK').querySelectorAll(`[data-part="${part}"]`)).toHaveLength(1);
    expect(box(c, 'PACK').querySelector('[data-part="lower-shelf"]')).toBeNull();
    expect(box(c, 'PACK').querySelectorAll('[data-part]')).toHaveLength(parts.length);
    expect(width(box(c, 'PACK').querySelector('[data-part="screen"]')!)).toBeLessThan(width(box(c, 'PACK')) * 0.2);
  });
  it.each([[2.5, 1.4], [1.4, 2.5], [1, 0.6], [6, 2]])('stays within its own ground, with only the carton holder a little over the rear edge, at %s by %s m, also mirrored', (w, d) => {
    const c = pack({ width: w, depth: d });
    for (const mirrored of [false, true]) {
      if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
      const top = pairs({ querySelectorAll: () => [box(c, 'PACK').querySelector('[data-face="top"]')!] } as unknown as Element).map(p => p[0]);
      const left = Math.min(...top), right = Math.max(...top), metre = (right - left) / (w + d);
      for (const part of parts) for (const [x] of pairs(box(c, 'PACK').querySelector(`[data-part="${part}"]`)!)) {
        const over = part === 'cartons' ? 0.18 * metre + 0.2 : 0.2;
        expect(x).toBeGreaterThanOrEqual(left - over);
        expect(x).toBeLessThanOrEqual(right + over);
      }
    }
  });
  it('is the same bench whatever is recorded or under way there, and its parts are no locations', () => {
    const drawing = (c: HTMLElement) => parts.map(p => box(c, 'PACK').querySelector(`[data-part="${p}"]`)!.outerHTML).join('');
    const idle = pack(), before = drawing(idle);
    for (const el of Array.from(idle.querySelectorAll('[data-part]'))) {
      expect(el.closest('[data-location-code]')).toBe(box(idle, 'PACK'));
      expect(el).toHaveStyle({ pointerEvents: 'none' });
    }
    expect(drawing(pack({}, { workStateByLocation: { PACK: 'progress' }, stockByLocation: { PACK: 'stocked' } }))).toBe(before);
  });
  it('gives no other station packing equipment, and the holder changes no recorded footprint', () => {
    expect(box(pack(), 'PACK').querySelector('[data-face="top"]')!.getAttribute('points')).toBe(box(pack({ zone_type: 'returns' }), 'PACK').querySelector('[data-face="top"]')!.getAttribute('points'));
    for (const zone_type of ['returns', 'receive', 'ship', 'kitting', 'quarantine', 'problem', 'pick'])
      expect(pack({ zone_type }).querySelector('[data-part="cartons"],[data-part="printer"],[data-part="screen"]')).toBeNull();
  });
});

describe('racks end in a flat top', () => {
  const numbers = (value: string) => (value.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  it.each([[2, 'without stock'], [3, 'with stock'], [6, 'with stock']])('no upright of a rack with %s levels, %s, rises above its top shelf, also mirrored', (rack_levels, stock) => {
    const { container: c } = show(stock === 'with stock' ? { stockByLocation: { A: 'stocked' } } : {}, [floor, zone('A', 4, 4, { rack_levels })]);
    for (const mirrored of [false, true]) {
      if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
      const corners = numbers(box(c, 'A').querySelector('[data-face="top"]')!.getAttribute('points')!);
      const corner = new Set(Array.from({ length: 4 }, (_, i) => `${corners[i * 2]} ${corners[i * 2 + 1]}`));
      const posts = numbers(box(c, 'A').querySelector('[data-uprights]')!.getAttribute('d')!);
      const ends = Array.from({ length: 3 }, (_, i) => `${posts[i * 4 + 2]} ${posts[i * 4 + 3]}`);
      for (const end of ends) expect(corner).toContain(end);
    }
  });
  it('keeps the exact number of levels, each with its own shelf', () => {
    const { container: c } = show({}, [floor, zone('A', 4, 4), level('A', 1), level('A', 2), level('A', 3)]);
    expect(c.querySelectorAll('[data-rack-level-code]')).toHaveLength(3);
  });
});

describe('cardboard is brown in both themes', () => {
  const brown = ['var(--map-parcel)', 'var(--map-parcel-2)', 'var(--map-parcel-top)'];
  it('gives light and dark the same fixed colours', () => {
    const names = Object.keys(MAP_SURFACES.light).filter(name => name.startsWith('map-parcel')) as Array<keyof typeof MAP_SURFACES.light>;
    expect(names).toHaveLength(5);
    for (const name of names) {
      expect(MAP_SURFACES.dark[name]).toBe(MAP_SURFACES.light[name]);
      expect(MAP_SURFACES.light[name]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });
  it('colours cartons, and stock on racks and at Receive and Ship, alike', () => {
    const { container: c } = show({ stockByLocation: { A: 'stocked', IN: 'stocked', OUT: 'stocked' } }, [floor, zone('A', 2, 2), zone('PACK', 6, 6, { zone_type: 'pack', rack_levels: null }),
      zone('IN', 0, 9, { zone_type: 'receive', rack_levels: null }), zone('OUT', 9, 12, { zone_type: 'ship', rack_levels: null })]);
    for (const box of ['[data-stock-bin="A"]', '[data-stock-bin="IN"]', '[data-stock-bin="OUT"]', '[data-part="cartons"]']) {
      const fills = Array.from(c.querySelectorAll(`${box} polygon`)).map(p => p.getAttribute('fill'));
      for (const shade of brown) expect(fills).toContain(shade);
    }
  });
});

describe('C1: a problem is never faded with the geometry', () => {
  /** The strength an element is really drawn with: opacity of a group cannot be undone inside it. */
  const drawn = (element: Element) => { let at: Element | null = element, all = 1; for (; at && at.tagName !== 'svg'; at = at.parentElement) all *= Number(at.getAttribute('opacity') ?? 1); return all; };
  const marks = (c: HTMLElement, code: string) => Array.from(c.querySelectorAll(`[data-work="${code}"][data-work-state="attention"]`));
  // FRONT hides most of A, so it is made see-through.
  const behind = [floor, zone('A', 4, 4), zone('FRONT', 4.3, 5.1, { rack_levels: 6 }), level('FRONT', 1), level('FRONT', 2)];
  it.each([['the rack', 'FRONT'], ['one level of it', 'FRONT-L2']])('keeps the red mark of %s in front of the selection at full strength, once', (_name, code) => {
    const { container: c } = show({ selectedLocationCode: 'A', livePulses: true, workStateByLocation: { [code]: 'attention' } }, behind);
    expect(box(c, 'FRONT')).toHaveAttribute('data-obstructing', 'true');
    expect(strength(c, 'FRONT')).toBe(0.2);
    expect(marks(c, code)).toHaveLength(1);
    expect(drawn(marks(c, code)[0])).toBe(1);
    expect(c.querySelectorAll(`[data-edge-pulse="${code}"]`)).toHaveLength(1);
  });
  it('leaves other work of an obstructing rack faded with it', () => {
    const { container: c } = show({ selectedLocationCode: 'A', workStateByLocation: { 'FRONT-L1': 'progress', 'FRONT-L2': 'attention' } }, behind);
    expect(drawn(c.querySelector('[data-work="FRONT-L1"]')!)).toBe(0.2);
    expect(drawn(marks(c, 'FRONT-L2')[0])).toBe(1);
  });
  it.each([['a product search', { searchMatchCodes: new Set(['A']) }], ['a stock filter', { focusedBins: ['A'] }]])('keeps it at full strength where %s dims the rack', (_name, extra) => {
    const { container: c } = show({ ...extra, workStateByLocation: { B: 'attention', 'C-L1': 'attention' } }, [...racks, level('C', 1), level('C', 2)]);
    expect(strength(c, 'B')).toBeLessThan(1);
    for (const code of ['B', 'C-L1']) expect(drawn(marks(c, code)[0])).toBe(1);
  });
});

describe('C1: only a location on the map dims the rest', () => {
  it.each([['not placed', zone('LOOSE', null, null)], ['an inactive level', { ...level('A', 2), active: false } as Zone], ['an inactive rack with a saved place', { ...zone('OFF', 6, 6), active: false } as Zone]])('dims nothing for a selection that is %s', (_name, extra) => {
    const { container: c } = show({ selectedLocationCode: extra.location_code }, [...racks, level('A', 1), extra]);
    for (const code of ['A', 'B', 'C', 'D']) expect(strength(c, code)).toBe(1);
    expect(c.querySelector(`[data-location-code="${extra.location_code}"]`)).toBeNull();
  });
  it('shows the selected level and its rack at full strength, also when a search or stock filter points elsewhere', () => {
    for (const extra of [{ searchMatchCodes: new Set(['B']) }, { focusedBins: ['B'] }]) {
      const { container: c, unmount } = show({ ...extra, selectedLocationCode: 'A-L2' }, [...racks, level('A', 1), level('A', 2)]);
      expect(strength(c, 'A')).toBe(1);
      expect(c.querySelector('[data-rack-level-code="A-L2"]')).not.toHaveAttribute('opacity');
      unmount();
    }
  });
});

describe('C1: blue work is legible in both themes', () => {
  it('reaches 3:1 on the floor and on a shelf, and stays still', () => {
    const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const luminance = (c: number[]) => c.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    for (const mode of ['light', 'dark'] as const) {
      const vars = tokenCssVars(mode) as Record<string, string>;
      const solid = (value: string): number[] => {
        const v = value.trim(), named = /^var\((--[\w-]+)\)$/.exec(v), mix = /^color-mix\(in srgb, (.+?) ([\d.]+)%, (.+)\)$/.exec(v);
        if (named) return solid(vars[named[1]]);
        const channels = /^rgb\(var\((--[\w-]+)\)\)$/.exec(v);
        if (channels) return vars[channels[1]].split(',').map(Number);
        if (mix) { const a = solid(mix[1]), b = solid(mix[3]), part = Number(mix[2]) / 100; return a.map((x, i) => x * part + b[i] * (1 - part)); }
        return rgb(v);
      };
      const blue = luminance(solid('var(--space-azure)'));
      for (const under of ['--map-floor', '--map-top']) {
        const other = luminance(solid(`var(${under})`));
        expect((Math.max(blue, other) + 0.05) / (Math.min(blue, other) + 0.05)).toBeGreaterThanOrEqual(3);
      }
    }
    const { container: c } = show({ livePulses: true, workStateByLocation: { A: 'progress' } });
    expect(c.querySelector('[data-work="A"]')).not.toBeNull();
    expect(c.querySelector('[data-edge-pulse]')).toBeNull();
  });
});
