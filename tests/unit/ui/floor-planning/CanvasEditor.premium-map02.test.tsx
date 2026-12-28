// MAP-02 Package 4 (M10): premium 2D plan, contextual names on the Floor Planning map,
// plain inspector words, one legend and one path. Looks, contrast and pixel space need a browser.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FloorPlanningModuleFT2, { type WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { IsometricCanvas } from '../../../../modules/shared/src/ui/IsometricCanvas';
import { FirstLocationSpotlight } from '../../../../modules/floor-planning/src/ui/components/ComponentGuidance';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (code: string, over: Partial<WarehouseZone> & { rack_level?: number } = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 1, orientation: 0, rack_levels: null, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...over,
} as WarehouseZone);
const root = zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null, position_x: 0, position_y: 0, width: 20, depth: 15 });
const aisle = zone('AISLE-01', { type: 'lane', position_x: 1, position_y: 3, width: 6 });
const rack = zone('PICK-01', { rack_levels: 3, parent_location_code: 'AISLE-01' });
const shelf2 = zone('PICK-01-B', { parent_location_code: 'PICK-01', rack_level: 2, position_x: null, position_y: null, width: null, depth: null });
const TYPES = ['pick', 'pack', 'receive', 'ship', 'problem', 'returns', 'quarantine', 'kitting'];

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => { jest.restoreAllMocks(); localStorage.clear(); });

/** The value the style sheets give an element itself, without states and media queries. */
function styleOf(element: Element, property: string): string {
  let value = '';
  [...document.styleSheets].forEach(sheet => [...sheet.cssRules].forEach(rule => {
    const { selectorText, style } = rule as CSSStyleRule;
    if (/^\.[\w-]+$/.test(selectorText ?? '') && element.matches(selectorText)) value = style.getPropertyValue(property) || value;
  }));
  return (element as HTMLElement).style.getPropertyValue(property) || value;
}
const node = (code: string) => document.querySelector(`[data-zone-code="${code}"]`)!;
function select(code: string) { fireEvent.mouseDown(node(code)); fireEvent.mouseUp(window); }
const inspector = () => screen.getByRole('region', { name: 'Edit context' });
const shelves = () => within(inspector()).getByRole('region', { name: 'Shelves' });
const open = (zones: WarehouseZone[], code: string, props: Partial<React.ComponentProps<typeof CanvasEditor>> = {}) => {
  render(<CanvasEditor zones={[root, ...zones]} onUpdateZone={jest.fn()} onCreateZone={jest.fn()} allowRackLevelAssignment {...props} />);
  select(code);
};
/** The smallest text an element shows, in pixels, with the text that has it. */
const tooSmall = (area: Element, least: number) => [...area.querySelectorAll('*')]
  .filter(e => [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
  .map(e => { const size = styleOf(e, 'font-size'); return { text: e.textContent!.trim(), px: Number.parseFloat(size) * (size.endsWith('rem') ? 16 : 1) }; })
  .filter(({ px }) => px < least);

describe('10.1, 10.4: the 2D plan', () => {
  const spread = TYPES.map((type, i) => zone(type.toUpperCase(), { zone_type: type, position_x: 1 + (i % 4) * 4, position_y: 5 + Math.floor(i / 4) * 4 } as Partial<WarehouseZone>));

  it('10.4: every component type has its own silhouette, so it is recognizable without its colour or name', () => {
    render(<CanvasEditor zones={[root, ...spread]} />);
    const silhouette = (code: string) => {
      const copy = node(code).cloneNode(true) as Element;
      copy.querySelectorAll('text, title').forEach(e => e.remove());
      copy.querySelectorAll('*').forEach(e => [...e.attributes].filter(a => /^(fill|stroke|opacity|style|class|id|data-.*|aria-.*)$/.test(a.name)).forEach(a => e.removeAttribute(a.name)));
      return copy.innerHTML;
    };
    expect(new Set(spread.map(z => silhouette(z.location_code))).size).toBe(TYPES.length);
  });

  it('protects MAP-02 M01: a silhouette never changes the footprint of its location', () => {
    render(<CanvasEditor zones={[root, ...spread]} />);
    for (const z of spread) {
      const body = node(z.location_code).querySelector('rect[x="0"][y="0"]')!;
      expect(Number(body.getAttribute('width')) / Number(body.getAttribute('height'))).toBeCloseTo(2);
    }
  });

  // C1: a name may also stand beside its location, so this one is enclosed on every side.
  const tiny = zone('PICK-LONG-NAME-01', { width: 0.4, depth: 0.4, position_x: 4, position_y: 2 });
  const walls = [[1, 1, 7, 1], [1, 2.4, 7, 1], [1, 2, 3, 0.4], [4.4, 2, 3.6, 0.4]].map(([position_x, position_y, width, depth], i) => zone(`WALL-0${i + 1}`, { position_x, position_y, width, depth }));
  const nameShown = (code: string) => [...document.querySelectorAll('svg text')].some(t => t.textContent === code);
  it.each(['pointing', 'keyboard focus', 'selection'])('10.1: a name that does not fit is hidden until %s', how => {
    render(<CanvasEditor zones={[root, ...walls, tiny]} />);
    expect(nameShown(tiny.location_code)).toBe(false);
    if (how === 'pointing') fireEvent.mouseEnter(node(tiny.location_code));
    else if (how === 'selection') select(tiny.location_code);
    else {
      expect(node(tiny.location_code)).toHaveAttribute('tabindex', '0');
      fireEvent.focus(node(tiny.location_code));
    }
    expect(nameShown(tiny.location_code)).toBe(true);
  });
  it('10.1: the hidden name stays available to assistive technology', () => {
    render(<CanvasEditor zones={[root, tiny]} />);
    expect(node(tiny.location_code)).toHaveAccessibleName(expect.stringContaining(tiny.location_code));
  });
  it('10.2: names that are shown are at least 10 px', () => {
    render(<CanvasEditor zones={[root, aisle, rack]} />);
    const sizes = ['AISLE-01', 'PICK-01'].map(code => Number([...node(code).querySelectorAll('text')].find(t => t.textContent === code)!.getAttribute('font-size')));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10);
  });
});

describe('10.2, 10.9: the component palette', () => {
  const rows = () => within(screen.getByRole('region', { name: 'Component palette' })).getAllByRole('button', { name: /^Add / });
  it('10.9: rows share one neutral surface, and every row keeps its icon', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    expect(rows()).toHaveLength(9);
    expect(new Set(rows().map(row => styleOf(row, 'background-color'))).size).toBe(1);
    for (const row of rows()) expect(row.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
  it('10.2: its text is at least 11 px', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    expect(tooSmall(screen.getByRole('region', { name: 'Component palette' }), 11)).toEqual([]);
  });
});

describe('10.10 to 10.14: the inspector speaks plainly', () => {
  it('10.10: "Size & position" replaces "Geometry"', () => {
    open([aisle, rack], 'PICK-01');
    expect(within(inspector()).getByText('Size & position')).toBeInTheDocument();
    expect(within(inspector()).queryByText('Geometry')).not.toBeInTheDocument();
  });
  it('10.11: the type is said once, and technical explanations are gone', () => {
    open([aisle, rack], 'PICK-01');
    expect(within(inspector()).getAllByText(/Stock location/)).toHaveLength(1);
    expect(within(inspector()).queryByText('Role')).not.toBeInTheDocument();
    expect(within(inspector()).queryByText(/^bin$/i)).not.toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/Visual levels only|individual location codes|Decorative|addressable/i);
  });
  it('10.12: "Shelves" says where stock is tracked, and an untracked shelf is "Not tracked"', () => {
    open([aisle, rack], 'PICK-01');
    expect(within(shelves()).getByText('Stock is tracked for the whole rack.')).toBeInTheDocument();
    expect(within(shelves()).getAllByText('Not tracked')).toHaveLength(3);
    expect(inspector()).not.toHaveTextContent(/Rack levels|Unassigned/);
  });
  it('10.12: with one tracked shelf it says so, keeps its code and claims nothing about the rest', () => {
    open([aisle, rack, shelf2], 'PICK-01');
    expect(within(shelves()).getByText('1 of 3 shelves tracked. Other stock stays with the rack.')).toBeInTheDocument();
    expect(within(shelves()).getByText('PICK-01-B')).toBeInTheDocument();
    expect(within(shelves()).getAllByText('Not tracked')).toHaveLength(2);
  });
  it('10.13: "Track shelf" is an outlined button that starts the same tracking as before', async () => {
    const onCreateZone = jest.fn().mockResolvedValue(undefined);
    open([aisle, rack], 'PICK-01', { onCreateZone });
    const actions = within(shelves()).getAllByRole('button', { name: /^Track shelf \d$/ });
    expect(actions).toHaveLength(3);
    for (const action of actions) { expect(action).toHaveTextContent('Track shelf'); expect(action).toHaveClass('MuiButton-outlined'); }
    fireEvent.click(within(shelves()).getByRole('button', { name: 'Track shelf 2' }));
    expect(onCreateZone).not.toHaveBeenCalled();
    fireEvent.submit(shelves().querySelector('form')!);
    await waitFor(() => expect(onCreateZone).toHaveBeenCalledTimes(1));
    expect(onCreateZone.mock.calls[0][0]).toEqual({ location_code: expect.stringMatching(/PICK-01-/), type: 'bin', zone_type: 'pick', parent_location_code: 'PICK-01', rack_level: 2 });
  });
  it('10.13: a station with an older tracked shelf keeps it, and is offered no new one', () => {
    const station = zone('PACK-01', { zone_type: 'pack', rack_levels: 2 });
    open([station, zone('PACK-01-B', { zone_type: 'pack', parent_location_code: 'PACK-01', rack_level: 2, position_x: null, position_y: null })], 'PACK-01');
    expect(within(shelves()).getByText('PACK-01-B')).toBeInTheDocument();
    expect(within(shelves()).queryByRole('button', { name: /Track shelf/ })).not.toBeInTheDocument();
  });
  it('10.14: the parent reads "In AISLE-01", and the warehouse itself is not named as a parent', () => {
    open([aisle, rack, zone('PICK-09', { position_x: 9 })], 'PICK-01');
    expect(within(inspector()).getByText('In AISLE-01')).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent('Parent:');
    select('PICK-09');
    expect(inspector()).not.toHaveTextContent(/ROOT/);
  });
  it('10.15: an active location has a green mark, an inactive one a hollow mark, and both keep their word', () => {
    const mark = () => screen.getByTestId('zone-lifecycle-row').querySelector('.MuiBox-root')!;
    open([rack, zone('PICK-02', { position_x: 5, active: false })], 'PICK-01');
    expect(within(inspector()).getByText('Active')).toBeInTheDocument();
    expect(styleOf(mark(), 'background-color')).toBe('var(--good-ink)');
    select('PICK-02');
    expect(within(inspector()).getByText('Inactive')).toBeInTheDocument();
    expect(styleOf(mark(), 'background-color')).toBe('transparent');
  });
  it('10.2: its text is at least 11 px', () => {
    open([aisle, rack], 'PICK-01');
    expect(tooSmall(inspector(), 11)).toEqual([]);
  });
});

describe('10.5: one legend and one path', () => {
  const legend = () => screen.getByRole('list', { name: 'Plan legend' });
  it('the legend lists only what is on the plan, in the words of the palette', () => {
    render(<CanvasEditor zones={[root, aisle, rack, zone('MATERIALS-01', { zone_type: 'kitting', position_x: 9 })]} />);
    expect(within(legend()).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Stock location', 'Aisle', 'Materials']);
    expect(tooSmall(legend(), 11)).toEqual([]);
  });
  it('the path shows where the selection is, only while something is selected, and leads to its aisle', () => {
    render(<CanvasEditor zones={[root, aisle, rack, zone('AISLE-02', { type: 'lane', position_y: 8 })]} />);
    expect(screen.queryByText('Tree:')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Location path' })).not.toBeInTheDocument();
    select('PICK-01');
    const path = screen.getByRole('navigation', { name: 'Location path' });
    expect(within(path).getAllByRole('listitem').map(item => item.textContent)).toEqual(['ROOT', 'AISLE-01', 'PICK-01']);
    fireEvent.click(within(path).getByRole('button', { name: 'AISLE-01' }));
    expect(within(inspector()).getAllByText('AISLE-01').length).toBeGreaterThan(0);
  });
});

describe('10.6: names on the Floor Planning map appear when they help', () => {
  // Roomy on purpose: today every one of these names is always there.
  const pack = zone('PACK-01', { zone_type: 'pack', position_x: 12, position_y: 8 });
  const store = zone('STORE-01', { zone_type: 'storage', position_x: 12, position_y: 2, rack_levels: 2 });
  const map = () => render(<FloorPlanningModuleFT2 data={{ zones: [root, aisle, rack, pack, store], product_barcodes: [] }} gridLocations={[root, aisle, rack, pack, store] as never}
    isLoading={false} isError={false} isGridLoading={false} onRefresh={jest.fn()} mode="inspect" stockStatus="ready" />).container;
  const names = (c: HTMLElement) => [...c.querySelectorAll('[data-map-labels] text')].map(t => t.textContent!).filter(t => /^(AISLE|PICK|PACK|STORE)-\d+$/.test(t)).sort();
  const place = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;

  it('shows no name of a location by default', () => { expect(names(map())).toEqual([]); });
  it.each(['PICK-01', 'PACK-01', 'STORE-01'])('names only %s while it is pointed at', code => {
    const c = map();
    fireEvent.mouseEnter(place(c, code));
    expect(names(c)).toEqual([code]);
    fireEvent.mouseLeave(place(c, code));
    expect(names(c)).toEqual([]);
  });
  it.each(['keyboard focus', 'selection'])('protects identification: %s names the location', how => {
    const c = map(), target = screen.getByRole('button', { name: 'Inspect location STORE-01' });
    if (how === 'selection') fireEvent.click(place(c, 'STORE-01')); else fireEvent.focus(target);
    expect([...c.querySelectorAll('[data-map-labels] text')].map(t => t.textContent).join(' ')).toContain('STORE-01');
  });
  it('keeps every accessible name, whether or not it is drawn', () => {
    map();
    for (const code of ['PICK-01', 'PACK-01', 'STORE-01']) expect(screen.getByRole('button', { name: `Inspect location ${code}` })).toBeInTheDocument();
  });

  // Decision B: the merchant may ask for all names, and the choice is remembered.
  const showLabels = () => screen.getByRole('button', { name: 'Show labels' });
  it('"Show labels" is off at first, shows every name at once, and is remembered', () => {
    const first = map();
    expect(showLabels()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(showLabels());
    expect(showLabels()).toHaveAttribute('aria-pressed', 'true');
    expect(names(first)).toEqual(['AISLE-01', 'PACK-01', 'PICK-01', 'STORE-01']);
    cleanup();
    const again = map();
    expect(showLabels()).toHaveAttribute('aria-pressed', 'true');
    expect(names(again)).toHaveLength(4);
    fireEvent.click(showLabels());
    cleanup();
    expect(names(map())).toEqual([]);
  });
  it('works for this visit where the browser keeps nothing', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const c = map();
    fireEvent.click(showLabels());
    expect(names(c)).toHaveLength(4);
  });
  it('10.7: another map with the same hover behaviour keeps its names and gets no such control', () => {
    const c = render(<IsometricCanvas zones={[root, aisle, rack, pack, store] as never} enableHoverFocus inspectableLocationCodes={new Set(['PICK-01', 'PACK-01', 'STORE-01'])} />).container;
    expect(names(c)).toEqual(['AISLE-01', 'PACK-01', 'PICK-01', 'STORE-01']);
    expect(screen.queryByRole('button', { name: 'Show labels' })).not.toBeInTheDocument();
  });
});

describe('Decision C: merchants read "shelf", the data keeps its terms', () => {
  it('P3: the number of shelves stands in "Shelves" and still saves rack_levels', async () => {
    const onUpdateZone = jest.fn().mockResolvedValue(undefined);
    open([aisle, rack], 'PICK-01', { onUpdateZone });
    const field = within(shelves()).getByLabelText('Number of shelves');
    expect(field).toHaveValue(3);
    fireEvent.change(field, { target: { value: '4' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(onUpdateZone).toHaveBeenCalledWith('PICK-01', { rack_levels: 4 }));
  });
  it('a refusal about tracked shelves says so in the same words', async () => {
    const onUpdateZone = jest.fn().mockRejectedValue({ response: { status: 409, data: { error: 'LOCATION_RACK_LEVEL_IN_USE' } } });
    open([aisle, rack, shelf2], 'PICK-01', { onUpdateZone });
    const field = within(shelves()).getByLabelText('Number of shelves');
    fireEvent.change(field, { target: { value: '1' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText(/Some of these shelves are tracked\. Remove or move their stock and locations first\./)).toBeVisible();
    expect(inspector()).not.toHaveTextContent(/level/i);
  });
  it('the form for a tracked shelf and the first-location hint say "shelf"', () => {
    render(<FirstLocationSpotlight onDismiss={jest.fn()} />);
    expect(screen.getByTestId('first-location-guidance')).toHaveTextContent(/how many shelves/);
    open([rack], 'PICK-01');
    fireEvent.click(within(shelves()).getByRole('button', { name: 'Track shelf 2' }));
    expect(within(shelves()).getByLabelText(/^Shelf 2 location code/)).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/level/i);
  });
});

describe('P2, P4, P5: bar, layout marks and grid', () => {
  const first = zone('PICK-06', { position_x: 4, position_y: 8 });
  const second = zone('PICK-07', { position_x: 5, position_y: 8 });
  const outside = zone('PICK-10', { position_x: 19, position_y: 12 });
  const marked = () => [...document.querySelectorAll('[data-layout-issue]')].map(e => e.getAttribute('data-layout-issue')).sort();
  it('P4: the plan marks what "Layout health" lists, stripes the shared area, and is no work alert', () => {
    render(<CanvasEditor zones={[root, first, second, outside, rack]} />);
    expect(marked()).toEqual(['PICK-06', 'PICK-07', 'PICK-10']);
    expect(document.querySelectorAll('[data-layout-overlap]')).toHaveLength(1);
    expect(document.querySelector('svg [data-work], svg [data-work-state]')).toBeNull();
    expect(screen.getByRole('button', { name: /Layout health: 2 to check/ })).toBeInTheDocument();
  });
  it('P4: a sound layout has no marks', () => {
    render(<CanvasEditor zones={[root, aisle, rack, first]} />);
    expect(marked()).toEqual([]);
  });
  it('P5: the grid has a line per metre, whatever the snapping', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    const cell = Number(document.querySelector('[data-plan-grid]')!.getAttribute('width'));
    expect(cell / Number(node('PICK-01').querySelector('rect[x="0"][y="0"]')!.getAttribute('width'))).toBeCloseTo(1 / 2);
  });
  it('P2: legend and path take turns in one bar', () => {
    render(<CanvasEditor zones={[root, aisle, rack]} />);
    const bar = screen.getByTestId('plan-bar');
    expect(within(bar).getByRole('list', { name: 'Plan legend' })).toBeInTheDocument();
    select('PICK-01');
    expect(screen.getByTestId('plan-bar')).toBe(bar);
    expect(within(bar).queryByRole('list', { name: 'Plan legend' })).not.toBeInTheDocument();
    expect(within(bar).getByRole('navigation', { name: 'Location path' })).toBeInTheDocument();
  });
  it('a location on the plan can be chosen from the keyboard', () => {
    render(<CanvasEditor zones={[root, aisle, rack]} />);
    fireEvent.keyDown(node('PICK-01'), { key: 'Enter' });
    expect(within(inspector()).getAllByText('PICK-01').length).toBeGreaterThan(0);
  });
});

// Owner corrections C1 to C6 (2026-12-25).
describe('C1: names in the 2D plan are visible wherever there is room', () => {
  const texts = (code: string) => [...document.querySelectorAll('svg text')].filter(t => t.textContent === code);
  /** Where a drawn name stands, in the coordinates of the plan. */
  const boxOf = (text: Element) => {
    const [gx, gy] = /translate\(([-\d.]+),([-\d.]+)\)/.exec(text.closest('[transform^="translate"]')!.getAttribute('transform')!)!.slice(1).map(Number);
    const x = gx + Number(text.getAttribute('x')), y = gy + Number(text.getAttribute('y')), w = text.textContent!.length * 11 * 0.61, start = text.getAttribute('text-anchor') === 'start' ? x : x - w / 2;
    return /rotate/.test(text.getAttribute('transform') ?? '') ? { x: x - 5.5, y: y - w / 2, w: 11, h: w } : { x: start, y: y - 5.5, w, h: 11 };
  };
  const rectOf = (code: string) => {
    const [x, y] = /translate\(([-\d.]+),([-\d.]+)\)/.exec(node(code).getAttribute('transform')!)!.slice(1).map(Number);
    const body = node(code).querySelector('rect')!;
    return { x, y, w: Number(body.getAttribute('width')), h: Number(body.getAttribute('height')) };
  };
  type Box = ReturnType<typeof boxOf>;
  const meet = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;

  it('names every type at rest, also an aisle and its racks', () => {
    const all = [aisle, { ...rack, position_y: 2 }, ...TYPES.map((type, i) => zone(`${type.toUpperCase().slice(0, 5)}-0${i + 2}`, { zone_type: type, position_x: 1 + (i % 4) * 4, position_y: 7 + Math.floor(i / 4) * 4 }))];
    render(<CanvasEditor zones={[root, ...all]} />);
    for (const z of all) expect([z.location_code, texts(z.location_code).length]).toEqual([z.location_code, 1]);
  });
  it('names an aisle above its group and a rack inside its footprint', () => {
    const above = { ...rack, position_y: 2 };
    render(<CanvasEditor zones={[root, aisle, above]} />);
    const name = boxOf(texts('AISLE-01')[0]), of = rectOf('PICK-01'), inside = boxOf(texts('PICK-01')[0]);
    expect(name.y + name.h).toBeLessThanOrEqual(of.y);
    expect([inside.x >= of.x, inside.x + inside.w <= of.x + of.w, inside.y >= of.y, inside.y + inside.h <= of.y + of.h]).toEqual([true, true, true, true]);
  });
  it('turns the name of a narrow rack along it', () => {
    render(<CanvasEditor zones={[root, zone('PICK-02', { width: 0.6, depth: 3, position_x: 5, position_y: 5 })]} />);
    const name = boxOf(texts('PICK-02')[0]), of = rectOf('PICK-02');
    expect(name.h).toBeGreaterThan(name.w);
    expect(name.y).toBeGreaterThanOrEqual(of.y);
    expect(name.y + name.h).toBeLessThanOrEqual(of.y + of.h);
  });
  it('lets no name cover another name or another location', () => {
    const crowd = Array.from({ length: 24 }, (_, i) => zone(`PICK-${i + 10}`, { width: 0.5, depth: 0.5, position_x: 2 + (i % 8) * 0.6, position_y: 4 + Math.floor(i / 8) * 0.9 }));
    render(<CanvasEditor zones={[root, aisle, rack, ...crowd]} />);
    const codes = ['AISLE-01', 'PICK-01', ...crowd.map(z => z.location_code)], drawn = codes.flatMap(code => texts(code).map(text => ({ code, box: boxOf(text) })));
    expect(drawn.length).toBeGreaterThan(2);
    for (const [i, a] of drawn.entries()) {
      for (const b of drawn.slice(i + 1)) expect([a.code, b.code, meet(a.box, b.box)]).toEqual([a.code, b.code, false]);
      for (const code of codes.filter(c => c !== a.code && c !== 'AISLE-01')) expect([a.code, code, meet(a.box, rectOf(code))]).toEqual([a.code, code, false]);
    }
  });
  it('gives the selected location its name first', () => {
    // Two small locations share the only free floor between them, so one name fits.
    const wall = zone('PICK-90', { width: 6, depth: 1, position_x: 1, position_y: 6 }), base2 = zone('PICK-91', { width: 6, depth: 1, position_x: 1, position_y: 8 });
    const pair = ['PICK-10', 'PICK-11'].map((code, i) => zone(code, { width: 0.4, depth: 0.4, position_x: 3 + i * 0.5, position_y: 7.55 }));
    render(<CanvasEditor zones={[root, wall, base2, ...pair]} />);
    for (const { location_code } of pair) { select(location_code); expect(texts(location_code)).toHaveLength(1); }
  });
});

describe('C2: Materials is a shelving unit with packing supplies', () => {
  const material = zone('MATERIALS-01', { zone_type: 'kitting', position_x: 9 }), table = zone('RETURNS-01', { zone_type: 'returns', position_x: 5, position_y: 8 });
  it('in the 2D plan, inside its saved footprint', () => {
    render(<CanvasEditor zones={[root, material, table]} />);
    expect(node('MATERIALS-01').querySelector('[data-part="supplies"]')).not.toBeNull();
    expect(node('RETURNS-01').querySelector('[data-part="supplies"]')).toBeNull();
    const body = node('MATERIALS-01').querySelector('rect[x="0"][y="0"]')!;
    expect(Number(body.getAttribute('width')) / Number(body.getAttribute('height'))).toBeCloseTo(2);
  });
  it('on the isometric map, where the supplies are no sign of stock', () => {
    const c = render(<IsometricCanvas zones={[root, material, table] as never} />).container;
    const unit = c.querySelector('[data-location-code="MATERIALS-01"][data-structure]')!;
    expect(unit).toHaveAttribute('data-structure', 'supplies');
    expect(unit.querySelector('[data-part="supplies"]')).not.toBeNull();
    expect(unit.querySelector('[data-bay], [data-stock-bin]')).toBeNull();
    expect(c.querySelector('[data-location-code="RETURNS-01"][data-structure]')).toHaveAttribute('data-structure', 'bench');
  });
});

describe('C3 to C5: inspector, actions and Multiply', () => {
  it.each(['pack', 'receive', 'ship', 'returns', 'problem'])('C3: a %s station shows no shelf controls, and its saved number is not touched', type => {
    const onUpdateZone = jest.fn();
    open([zone('STATION-1', { zone_type: type, rack_levels: 2 })], 'STATION-1', { onUpdateZone });
    expect(within(inspector()).queryByText('Shelves')).not.toBeInTheDocument();
    expect(within(inspector()).queryByLabelText('Number of shelves')).not.toBeInTheDocument();
    expect(onUpdateZone).not.toHaveBeenCalled();
  });
  it('C3: an aisle shows no shelf controls', () => {
    open([aisle, rack], 'AISLE-01');
    expect(within(inspector()).queryByLabelText('Number of shelves')).not.toBeInTheDocument();
  });
  it('C3: "Track shelf" has the same neutral look as "Print label" of a tracked shelf', () => {
    open([rack, shelf2], 'PICK-01');
    const track = within(shelves()).getByRole('button', { name: 'Track shelf 1' }), print = within(shelves()).getByRole('button', { name: 'Print label for PICK-01-B' });
    for (const property of ['color', 'border-color', 'font-weight']) expect(styleOf(track, property)).toBe(styleOf(print, property));
  });
  const actions = () => within(within(inspector()).getByRole('group', { name: 'Location actions' })).getAllByRole('button');
  it('C4: four equal neutral actions, two by two, in the agreed order', () => {
    open([aisle, rack], 'PICK-01', { onPrintBarcode: jest.fn() });
    expect(actions().map(b => b.textContent)).toEqual(['Multiply', 'Print label', 'Deactivate', 'Remove from floor']);
    for (const property of ['color', 'background-color', 'border-color', 'min-height', 'font-weight', 'grid-column']) expect(new Set(actions().map(b => styleOf(b, property))).size).toBe(1);
    for (const button of actions()) { expect(button).toHaveClass('MuiButton-outlined'); expect(button.querySelector('svg')).not.toBeNull(); }
  });
  it('C4: "Delete location" stands apart and still asks first', async () => {
    const onDeleteZone = jest.fn().mockResolvedValue(undefined);
    open([aisle, rack], 'PICK-01', { onDeleteZone });
    const remove = within(inspector()).getByRole('button', { name: 'Delete location' });
    expect(actions()).not.toContain(remove);
    fireEvent.click(remove);
    expect(onDeleteZone).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onDeleteZone).toHaveBeenCalledWith('PICK-01'));
  });
  it('C4: borders change without motion for people who prefer less', () => {
    open([aisle, rack], 'PICK-01');
    const still = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).filter(rule => /prefers-reduced-motion:\s*reduce/.test((rule as CSSMediaRule).conditionText ?? (rule as CSSMediaRule).media?.mediaText ?? ''))
      .flatMap(rule => [...(rule as CSSMediaRule).cssRules] as CSSStyleRule[]).filter(rule => actions().some(b => b.matches(rule.selectorText)));
    expect(still.some(rule => rule.style.getPropertyValue('transition') === 'none')).toBe(true);
  });
  it('C5: Multiply pairs each count with its gap and says how many copies it creates', () => {
    open([rack], 'PICK-01', { onDuplicateZones: jest.fn() });
    fireEvent.click(within(inspector()).getByRole('button', { name: 'Multiply' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('textbox').map(field => (field as HTMLInputElement).labels![0].textContent)).toEqual(['New name', 'Rows', 'Gap between rows (m)', 'Columns', 'Gap between columns (m)']);
    expect(within(dialog).getByRole('button', { name: 'Create 1 copy' })).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Rows'), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText('Columns'), { target: { value: '3' } });
    expect(within(dialog).getByRole('button', { name: 'Create 6 copies' })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-multiply-ghost]')).toHaveLength(6);
    expect(document.body).not.toHaveTextContent(/duplicate/i);
  });
});
