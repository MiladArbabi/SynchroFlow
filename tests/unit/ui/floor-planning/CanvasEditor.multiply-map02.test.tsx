// MAP-02 Package 2 (M02) — Multiply in the 2D editor: one dialog for one copy or many.
// Rows x columns is the number of new copies of the selection; gaps run from edge to edge.
// Copies are previewed on the plan as [data-multiply-ghost="<code>"], drawn like a location,
// with data-conflict="true" where the server would refuse them. Where the grid starts is
// left to the editor; these tests only require that it is a place the server accepts.
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...overrides,
});
const at = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}) => zone(code, { position_x: x, position_y: y, ...extra });
const floor = (width = 20, depth = 15) => zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null,
  position_x: 0, position_y: 0, width, depth });

type Box = { code: string; x: number; y: number; w: number; d: number };
type Offset = { x: number; y: number };
type Payload = { location_codes: string[]; offset?: Offset; offsets?: Offset[] };
const mm = (metres: number) => Math.round(metres * 1000) / 1000;
const boxOf = (z: WarehouseZone): Box => ({ code: z.location_code, x: z.position_x!, y: z.position_y!, w: z.width!, d: z.depth! });
const overlaps = (a: Box, b: Box) =>
  mm(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) > 0.05 && mm(Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y)) > 0.05;
const offsetsOf = (payload: Payload): Offset[] => payload.offsets ?? [payload.offset!];
const byCode = (a: Box, b: Box) => a.code.localeCompare(b.code);

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  // jsdom has no layout, so popups that measure themselves always get the same answer. Answer once.
  const unstyled = window.getComputedStyle(document.createElement('div'));
  jest.spyOn(window, 'getComputedStyle').mockReturnValue(unstyled);
});
afterEach(() => jest.restoreAllMocks());

/** What is drawn on the plan, in metres. The floor starts at 0,0 and gives the scale. */
function drawn(attribute: 'data-multiply-ghost' | 'data-zone-code'): Box[] {
  const read = (element: Element) => {
    const [, x, y] = /translate\(\s*(-?[\d.e-]+)[ ,]+(-?[\d.e-]+)\s*\)/.exec(element.getAttribute('transform') ?? '')!;
    const rect = [...element.querySelectorAll('rect')].find(candidate => candidate.getAttribute('x') === '0')!;
    return { x: Number(x), y: Number(y), w: Number(rect.getAttribute('width')), d: Number(rect.getAttribute('height')) };
  };
  const scale = read(document.querySelector('[data-zone-code="ROOT"]')!).w / floorWidth;
  return [...document.querySelectorAll(`[${attribute}]`)].map(element => {
    const box = read(element);
    return { code: element.getAttribute(attribute)!, x: mm(box.x / scale), y: mm(box.y / scale), w: mm(box.w / scale), d: mm(box.d / scale) };
  }).filter(box => box.code !== 'ROOT').sort(byCode);
}
const ghosts = () => drawn('data-multiply-ghost');
const conflicts = () => [...document.querySelectorAll('[data-multiply-ghost][data-conflict="true"]')]
  .map(element => element.getAttribute('data-multiply-ghost')!).sort();
let floorWidth = 20;

const highest = (zones: WarehouseZone[], prefix: string) => Math.max(0, ...zones.map(z => Number(new RegExp(`^${prefix}-(\\d+)$`).exec(z.location_code)?.[1] ?? 0)));
const PREFIX: Record<string, string> = { pick: 'PICK', pack: 'PACK', ship: 'SHIP' };

/** Like the app: the server numbers the copies, and they come back with the locations. */
function open(initial: WarehouseZone[], selected: string[], { size = [20, 15] as [number, number], refuse = false, hold = undefined as Promise<void> | undefined } = {}) {
  floorWidth = size[0];
  const onDuplicateZones = jest.fn();
  const onCreateZone = jest.fn().mockResolvedValue(undefined);
  function Editor() {
    const [zones, setZones] = useState([floor(...size), ...initial]);
    return <CanvasEditor zones={zones} onCreateZone={onCreateZone} onDuplicateZones={async (payload: Payload) => {
      onDuplicateZones(payload);
      await hold;
      if (refuse) throw Object.assign(new Error('refused'), { response: { status: 422, data: { error: 'LOCATION_OVERLAP', location_codes: ['PICK-01'] } } });
      const added: WarehouseZone[] = [];
      const created = offsetsOf(payload).flatMap(offset => payload.location_codes.map(code => {
        const source = zones.find(z => z.location_code === code)!;
        const prefix = PREFIX[source.zone_type!];
        const location_code = `${prefix}-${String(highest([...zones, ...added], prefix) + 1).padStart(2, '0')}`;
        added.push({ ...source, location_code, position_x: mm(source.position_x! + offset.x), position_y: mm(source.position_y! + offset.y) });
        return { source_location_code: code, location_code };
      }));
      setZones(current => [...current, ...added]);
      return { success: true as const, created };
    }} />;
  }
  const { container } = render(<Editor />);
  selected.forEach((code, index) => {
    fireEvent.mouseDown(container.querySelector(`[data-zone-code="${code}"]`)!, { shiftKey: index > 0 });
    fireEvent.mouseUp(window);
  });
  const entries = [...container.querySelectorAll<HTMLElement>('button, [role="button"]')].filter(entry => /^(Duplicate|Multiply)\b/.test(entry.textContent!.trim()));
  expect(entries).toHaveLength(1); // one way in, not a second generator beside Duplicate
  fireEvent.click(entries[0]);
  return { onDuplicateZones, onCreateZone };
}
const dialog = () => screen.getByRole('dialog');
const field = (name: RegExp) => within(dialog()).getByLabelText(name);
const valueOf = (name: RegExp) => (field(name) as HTMLInputElement).value;
const enter = (name: RegExp, value: string | number) => fireEvent.change(field(name), { target: { value: String(value) } });
const ROWS = /^Rows/; const COLUMNS = /^Columns/; const ROW_GAP = /^Gap between rows/; const COLUMN_GAP = /^Gap between columns/;
function arrange(rows: number | string, columns: number | string, rowGap: number | string = 0.5, columnGap: number | string = 0.5) {
  enter(ROWS, rows); enter(COLUMNS, columns); enter(ROW_GAP, rowGap); enter(COLUMN_GAP, columnGap);
}
const confirmButton = () => within(dialog()).getByRole('button', { name: /^(Duplicate|Multiply|Create)/ });
const confirm = () => act(async () => { fireEvent.click(confirmButton()); });
const distinct = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const stepsBetween = (values: number[]) => distinct(distinct(values).slice(1).map((value, index) => mm(value - distinct(values)[index])));

it('measures what is drawn on the plan in metres (check of this file\'s own ruler)', () => {
  const zones = [at('PACK-01', 3.333, 1.005, { zone_type: 'pack', width: 1.2, depth: 0.075 }), at('PICK-01', 12.5, 9.75)];
  open(zones, ['PICK-01']); // selected locations have an extra outline, which must not be measured
  expect(drawn('data-zone-code')).toEqual(zones.map(boxOf));
});

describe('02.1 rows, columns and gaps', () => {
  it.each([
    [1, 1, 0.5, 0.5], [2, 3, 0.5, 1.25], [4, 1, 0.333, 0], [1, 5, 2, 0.075], [3, 4, 0, 1.2],
  ])('%s x %s with gaps %s and %s: preview, request and saved plan are identical', async (rows, columns, rowGap, columnGap) => {
    const { onDuplicateZones } = open([zone('PICK-01', { width: 1.2, depth: 0.8 })], ['PICK-01'], {});
    arrange(rows, columns, rowGap, columnGap);
    const preview = ghosts();
    expect(preview).toHaveLength(rows * columns);
    expect(preview.every(box => box.w === 1.2 && box.d === 0.8)).toBe(true);
    expect([distinct(preview.map(box => box.y)).length, distinct(preview.map(box => box.x)).length]).toEqual([rows, columns]);
    expect(stepsBetween(preview.map(box => box.y))).toEqual(rows > 1 ? [mm(0.8 + rowGap)] : []);
    expect(stepsBetween(preview.map(box => box.x))).toEqual(columns > 1 ? [mm(1.2 + columnGap)] : []);
    expect(conflicts()).toEqual([]);
    if (rows * columns === 1) return; // one copy has its own name: see "one copy" below
    await confirm();
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    const payload: Payload = onDuplicateZones.mock.calls[0][0];
    expect(payload.location_codes).toEqual(['PICK-01']);
    const place = (box: { x: number; y: number }) => `${box.x},${box.y}`;
    expect(offsetsOf(payload).map(offset => place({ x: mm(1 + offset.x), y: mm(1 + offset.y) })).sort()).toEqual(preview.map(place).sort());
    expect(drawn('data-zone-code').filter(box => box.code !== 'PICK-01')).toEqual(preview);
    expect(ghosts()).toEqual([]);
  });

  it('gaps between copies of a group run from the outline of the group, and the group keeps its shape', async () => {
    const group = [at('PICK-01', 1, 1), at('PACK-01', 3.6, 1.4, { zone_type: 'pack', width: 1, depth: 1.5 })]; // outline 3.6 x 1.9
    const { onDuplicateZones } = open(group, ['PICK-01', 'PACK-01']);
    arrange(2, 3, 0.7, 0.9);
    const preview = ghosts();
    expect(preview).toHaveLength(12);
    for (const [prefix, w, d] of [['PICK', 2, 1], ['PACK', 1, 1.5]] as const) {
      const copies = preview.filter(box => box.code.startsWith(prefix));
      expect(copies.map(box => [box.w, box.d])).toEqual(Array(6).fill([w, d]));
      expect([stepsBetween(copies.map(box => box.x)), stepsBetween(copies.map(box => box.y))]).toEqual([[mm(3.6 + 0.9)], [mm(1.9 + 0.7)]]);
    }
    await confirm();
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    expect(offsetsOf(onDuplicateZones.mock.calls[0][0])).toHaveLength(6);
    expect(drawn('data-zone-code').filter(box => !['PICK-01', 'PACK-01'].includes(box.code))).toEqual(preview);
  });

  it('the preview follows every change and saves nothing before confirmation', () => {
    const { onDuplicateZones, onCreateZone } = open([zone('PICK-01')], ['PICK-01']);
    arrange(2, 2, 0.5, 0.5);
    expect(ghosts()).toHaveLength(4);
    enter(COLUMN_GAP, 1.5);
    expect(stepsBetween(ghosts().map(box => box.x))).toEqual([3.5]);
    expect(stepsBetween(ghosts().map(box => box.y))).toEqual([1.5]); // the other gap did not move
    enter(ROWS, 1);
    expect(ghosts()).toHaveLength(2);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(ghosts()).toEqual([]);
    expect(onDuplicateZones).not.toHaveBeenCalled();
    expect(onCreateZone).not.toHaveBeenCalled();
  });
});

describe('02.4 codes and total', () => {
  it('shows the total and the codes, above the highest number, left to right and then down', () => {
    open([zone('PICK-01'), at('PICK-07', 17, 13)], ['PICK-01']);
    arrange(2, 3);
    expect(dialog()).toHaveTextContent(/\b6 new locations\b/);
    expect(dialog()).toHaveTextContent('PICK-08');
    expect(dialog()).toHaveTextContent('PICK-13');
    const reading = [...ghosts()].sort((a, b) => a.y - b.y || a.x - b.x).map(box => box.code);
    expect(reading).toEqual(['PICK-08', 'PICK-09', 'PICK-10', 'PICK-11', 'PICK-12', 'PICK-13']);
  });
});

describe('02.5 conflicts are shown before saving', () => {
  const blocked = (preview: Box[], others: Box[], width: number, depth: number) => preview
    .filter(box => others.some(other => overlaps(box, other)) || box.x < 0 || box.y < 0 || mm(box.x + box.w) > width || mm(box.y + box.d) > depth)
    .map(box => box.code).sort();

  it('marks exactly the copies on another location, and Enter or a click creates nothing', async () => {
    // Six racks with 1 m gaps span 17 of 20 m, so a 1.5 m wide wall in the middle is always hit.
    const wall = at('WALL-01', 8, 0, { width: 1.5, depth: 15 });
    const { onDuplicateZones } = open([zone('PICK-01'), wall], ['PICK-01']);
    arrange(2, 6, 1, 1);
    const expected = blocked(ghosts(), [boxOf(wall), boxOf(zone('PICK-01'))], 20, 15);
    expect(expected.length).toBeGreaterThan(0);
    expect(conflicts()).toEqual(expected);
    expect(confirmButton()).toBeDisabled();
    await act(async () => { fireEvent.keyDown(field(ROWS), { key: 'Enter' }); });
    expect(onDuplicateZones).not.toHaveBeenCalled();
    arrange(2, 2, 1, 1); // recovers in the same dialog
    expect(conflicts()).toEqual([]);
    expect(confirmButton()).toBeEnabled();
  });

  it('marks exactly the copies outside the floor', () => {
    open([zone('PICK-01')], ['PICK-01']);
    arrange(9, 2, 1, 1); // nine rows need 17 of 15 m
    const expected = blocked(ghosts(), [boxOf(zone('PICK-01'))], 20, 15);
    expect(expected.length).toBeGreaterThan(0);
    expect(conflicts()).toEqual(expected);
    expect(confirmButton()).toBeDisabled();
  });

  it('copies may stand in an aisle', () => {
    open([zone('PICK-01'), at('AISLE-01', 0, 0, { type: 'lane', width: 20, depth: 15 })], ['PICK-01']);
    arrange(3, 3, 1, 1);
    expect(ghosts()).toHaveLength(9);
    expect(conflicts()).toEqual([]);
    expect(confirmButton()).toBeEnabled();
  });
});

describe('02.6 limits', () => {
  const small = (code: string, x: number) => at(code, x, 1, { width: 0.5, depth: 0.5 });
  it.each<[string, string[], [number, number], [number, number]]>([
    ['one location', ['PICK-01'], [10, 10], [101, 1]],
    ['two locations', ['PICK-01', 'PICK-02'], [10, 5], [17, 3]],
  ])('%s: 100 new locations are accepted and more are refused with the reason', (_name, selected, accepted, refused) => {
    open([small('PICK-01', 1), small('PICK-02', 2)], selected, { size: [200, 200] });
    arrange(...accepted, 0.2, 0.2);
    expect(ghosts()).toHaveLength(100);
    expect(confirmButton()).toBeEnabled();
    arrange(...refused, 0.2, 0.2);
    expect(confirmButton()).toBeDisabled();
    expect(dialog()).toHaveTextContent(/(at most|up to|maximum( of)?) 100\b/i);
  });

  it.each([['0 rows', ROWS, '0'], ['half a row', ROWS, '1.5'], ['no columns', COLUMNS, ''], ['a negative gap', ROW_GAP, '-0.1'],
    ['a gap finer than 1 mm', COLUMN_GAP, '0.0005']])('%s cannot be confirmed', (_name, name, value) => {
    open([zone('PICK-01')], ['PICK-01']);
    arrange(2, 2);
    expect(confirmButton()).toBeEnabled();
    enter(name, value);
    expect(confirmButton()).toBeDisabled();
  });
});

describe('crowding guidance', () => {
  const GUIDANCE = /narrow|tight|close together/i;
  it('points out narrow gaps without blocking, and never changes a size or a gap', async () => {
    const { onDuplicateZones } = open([zone('PICK-01')], ['PICK-01']);
    arrange(2, 3, 3, 3);
    expect(dialog()).not.toHaveTextContent(GUIDANCE);
    arrange(2, 3, 0.1, 0.1);
    expect(dialog()).toHaveTextContent(GUIDANCE);
    const preview = ghosts();
    expect(preview.map(box => [box.w, box.d])).toEqual(Array(6).fill([2, 1]));
    expect([stepsBetween(preview.map(box => box.x)), stepsBetween(preview.map(box => box.y))]).toEqual([[2.1], [1.1]]);
    expect(valueOf(COLUMN_GAP)).toBe('0.1');
    await confirm();
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    expect(drawn('data-zone-code').filter(box => box.code !== 'PICK-01')).toEqual(preview);
  });
});

it('a gap of 0 places racks back to back on purpose and gets no guidance', () => {
  open([zone('PICK-01')], ['PICK-01']);
  arrange(2, 3, 0, 0);
  expect(ghosts()).toHaveLength(6);
  expect(conflicts()).toEqual([]);
  expect(dialog()).not.toHaveTextContent(/narrow|tight|close together/i);
  arrange(2, 3, 0.999, 1);
  expect(dialog()).toHaveTextContent(/narrow/i);
  arrange(2, 3, 1, 1);
  expect(dialog()).not.toHaveTextContent(/narrow/i);
});

describe('02.7 and 02.8 one dialog for every Duplicate', () => {
  it.each([['one location', ['PICK-01']], ['a group', ['PICK-01', 'PICK-02']]])('%s starts at one copy and can be multiplied', (_name, selected) => {
    open([zone('PICK-01'), at('PICK-02', 5, 1)], selected);
    expect([valueOf(ROWS), valueOf(COLUMNS)]).toEqual(['1', '1']);
    expect(field(ROW_GAP)).toBeInTheDocument();
    expect(field(COLUMN_GAP)).toBeInTheDocument();
    expect(ghosts()).toHaveLength(selected.length);
  });

  it('one copy keeps an editable name; several copies are numbered instead', () => {
    open([zone('PICK-01')], ['PICK-01']);
    expect(field(/^New name/)).toHaveValue('PICK-01-COPY');
    enter(COLUMNS, 2);
    expect(within(dialog()).queryByLabelText(/^New name/)).not.toBeInTheDocument();
    enter(COLUMNS, 1);
    expect(field(/^New name/)).toBeInTheDocument();
  });

  // Either route is fine: the duplicate route copies these on the server, the create route must send them.
  it.each<[string, Partial<WarehouseZone>, Record<string, unknown>]>([
    ['a rack', { rack_levels: 4 }, { rack_levels: 4 }],
    ['a station, without its levels', { zone_type: 'ship', dock_face: 'east', rack_levels: 3 }, { zone_type: 'ship', dock_face: 'east' }],
  ])('one named copy inherits everything from %s', async (_name, extra, inherited) => {
    const source = zone('PICK-01', { parent_location_code: 'AISLE-01', orientation: 90, active: false, ...extra });
    const { onCreateZone, onDuplicateZones } = open([at('AISLE-01', 0, 0, { type: 'lane', width: 20, depth: 15, rack_levels: null }), source], ['PICK-01']);
    enter(/^New name/, 'my-rack');
    await confirm();
    expect(onCreateZone.mock.calls.length + onDuplicateZones.mock.calls.length).toBe(1);
    if (onDuplicateZones.mock.calls.length === 1) {
      expect(onDuplicateZones.mock.calls[0][0].location_codes).toEqual(['PICK-01']);
      expect(JSON.stringify(onDuplicateZones.mock.calls[0][0])).toContain('"MY-RACK"');
      return;
    }
    const payload = onCreateZone.mock.calls[0][0];
    expect(payload).toMatchObject({ location_code: 'MY-RACK', type: 'bin', parent_location_code: 'AISLE-01', orientation: 90,
      active: false, width: 2, depth: 1, ...inherited });
    if (!('rack_levels' in inherited)) expect(payload.rack_levels ?? null).toBeNull();
  });

  it('a type that cannot be numbered explains why instead of failing', () => {
    const { onDuplicateZones } = open([at('AREA-01', 1, 1, { type: 'shelf', zone_type: null, rack_levels: null })], ['AREA-01']);
    enter(COLUMNS, 2);
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/AREA-01|shelf/i);
    expect(confirmButton()).toBeDisabled();
    expect(onDuplicateZones).not.toHaveBeenCalled();
  });

  it('says that tracked shelves are not copied, only when there are any', () => {
    const levels = ['L1', 'L2'].map(level => zone(`PICK-01-${level}`, { parent_location_code: 'PICK-01', position_x: null, position_y: null }));
    open([zone('PICK-01', { rack_levels: 2, children_count: 2 }), ...levels, at('PICK-02', 5, 1)], ['PICK-01']);
    expect(dialog()).toHaveTextContent(/shelves\b.*\bnot (be )?copied/i);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
  });

  it('a rack without coded levels has no such note', () => {
    open([zone('PICK-01')], ['PICK-01']);
    expect(field(ROWS)).toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent(/not (be )?copied/i);
  });
});

describe('01.8 and 01.10 Enter, and a refusal by the server', () => {
  it('a held Enter does not confirm, a taken name is refused at the field, and Escape closes', async () => {
    const { onDuplicateZones } = open([zone('PICK-01')], ['PICK-01']);
    await act(async () => { fireEvent.keyDown(field(/^New name/), { key: 'Enter', repeat: true }); });
    enter(/^New name/, 'pick-01');
    await act(async () => { fireEvent.keyDown(field(/^New name/), { key: 'Enter' }); });
    expect(confirmButton()).toBeDisabled();
    expect(dialog()).toHaveTextContent(/already exists/);
    expect(onDuplicateZones).not.toHaveBeenCalled();
    fireEvent.keyDown(field(ROWS), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the plan stays in view: no backdrop, and a click on it keeps the dialog and the selection', () => {
    open([zone('PICK-01'), at('PICK-02', 8, 8)], ['PICK-01']);
    enter(COLUMNS, 2);
    expect(dialog()).toHaveAttribute('aria-modal', 'false');
    expect(document.querySelector('.MuiBackdrop-root')).toBeNull();
    fireEvent.mouseDown(document.querySelector('[data-zone-code="PICK-02"]')!);
    fireEvent.mouseUp(window);
    expect(valueOf(COLUMNS)).toBe('2');
    expect(ghosts()).toHaveLength(2);
  });

  it('Enter creates once, however often it is pressed while saving', async () => {
    let finish!: () => void;
    const { onDuplicateZones } = open([zone('PICK-01')], ['PICK-01'], { hold: new Promise<void>(resolve => { finish = resolve; }) });
    arrange(2, 2);
    for (const repeat of [false, true, true]) await act(async () => { fireEvent.keyDown(field(COLUMNS), { key: 'Enter', repeat }); });
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    expect(drawn('data-zone-code')).toHaveLength(5);
  });

  it('a refused request keeps the dialog and its values and adds nothing to the plan', async () => {
    const { onDuplicateZones } = open([zone('PICK-01')], ['PICK-01'], { refuse: true });
    arrange(2, 3, 0.5, 0.7);
    await confirm();
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    expect([ROWS, COLUMNS, ROW_GAP, COLUMN_GAP].map(valueOf)).toEqual(['2', '3', '0.5', '0.7']);
    expect(drawn('data-zone-code').map(box => box.code)).toEqual(['PICK-01']);
    expect(confirmButton()).toBeEnabled();
  });
});

describe('D1 a group finds the last free gap, however narrow', () => {
  const group = [at('PICK-01', 0, 0, { depth: 2 }), at('PICK-02', 0, 2, { depth: 2 })]; // 2 x 4 m
  const full = (code: string, x: number, y: number, x2: number, y2: number) => at(code, x, y, { width: mm(x2 - x), depth: mm(y2 - y) });
  it.each<[string, WarehouseZone[]]>([
    ['between two walls', [full('WALL-1', 2, 0, 7.3, 15), full('WALL-2', 9.3, 0, 20, 15), full('WALL-3', 0, 4, 2, 15)]],
    ['enclosed on all sides', [full('WALL-1', 2, 0, 7.3, 15), full('WALL-2', 9.3, 0, 20, 15), full('WALL-3', 0, 4, 2, 15),
      full('WALL-4', 7.3, 0, 9.3, 5.2), full('WALL-5', 7.3, 9.2, 9.3, 15)]],
    ['at the bottom', [full('WALL-1', 2, 0, 20, 10.83), full('WALL-2', 0, 4, 2, 10.83), full('WALL-3', 0, 14.83, 20, 15),
      full('WALL-4', 0, 10.83, 13.37, 14.83), full('WALL-5', 15.37, 10.83, 20, 14.83)]],
  ])('%s', async (_name, walls) => {
    const { onDuplicateZones } = open([...group, ...walls], ['PICK-01', 'PICK-02']);
    await confirm();
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    const [offset] = offsetsOf(onDuplicateZones.mock.calls[0][0]);
    const copies = group.map(boxOf).map(box => ({ ...box, x: mm(box.x + offset.x), y: mm(box.y + offset.y) }));
    expect(copies.filter(copy => [...group, ...walls].some(other => overlaps(copy, boxOf(other))))).toEqual([]);
    expect(copies.filter(copy => copy.x < 0 || copy.y < 0 || copy.x + copy.w > 20 || copy.y + copy.d > 15)).toEqual([]);
  });
});
