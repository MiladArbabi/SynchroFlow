// MAP-02 Package 3 — workspace (M08), inspector (M04), parity (M09), guided setup (M11)
// and the Package 2 findings. jsdom has no layout, so widths are read from the styles that
// apply at a 1440 px window; the canvas is as wide as the panels in the row leave it.
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import FloorPlanningModuleFT2, { type WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...overrides,
});
const root = zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null, position_x: 0, position_y: 0, width: 20, depth: 15 });
const rack = zone('PICK-01', { rack_levels: 3 });

const WINDOW = 1440;
/** The value a style sheet gives an element at a 1440 px window, media queries included. */
function styleAt(element: Element, property: string): string {
  let value = '';
  const read = (rules: CSSRuleList) => [...rules].forEach(rule => {
    const media = (rule as CSSMediaRule).media;
    if (media) {
      const min = /min-width:\s*([\d.]+)px/.exec(media.mediaText);
      const max = /max-width:\s*([\d.]+)px/.exec(media.mediaText);
      if ((!min || Number(min[1]) <= WINDOW) && (!max || Number(max[1]) >= WINDOW)) read((rule as CSSMediaRule).cssRules);
    } else if (/^\.[\w-]+$/.test((rule as CSSStyleRule).selectorText ?? '') && element.matches((rule as CSSStyleRule).selectorText)) {
      value = (rule as CSSStyleRule).style.getPropertyValue(property) || value;
    }
  });
  [...document.styleSheets].forEach(sheet => read(sheet.cssRules));
  return (element as HTMLElement).style.getPropertyValue(property) || value;
}
const palette = () => screen.getByRole('region', { name: 'Component palette' });
const context = () => screen.queryByRole('region', { name: 'Edit context' });
const px = (element: Element) => Number.parseFloat(styleAt(element, 'width'));
function canvasWidth() {
  if (!screen.queryByRole('region', { name: 'Component palette' })) return WINDOW; // the isometric map
  const inspector = context();
  const beside = inspector && !['absolute', 'fixed'].includes(styleAt(inspector, 'position')) ? px(inspector) : 0;
  return WINDOW - px(palette()) - beside;
}

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
    const width = canvasWidth();
    return { width, height: 800, top: 0, right: width, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => jest.restoreAllMocks());

const camera = () => screen.getByTestId('floor-plan-viewport').getAttribute('transform');
/** What the browser does by itself after a panel changes the space of the canvas. */
const settle = () => fireEvent(window, new Event('resize'));
function select(...codes: string[]) {
  codes.forEach((code, index) => {
    fireEvent.mouseDown(document.querySelector(`[data-zone-code="${code}"]`)!, { shiftKey: index > 0 });
    fireEvent.mouseUp(window);
  });
  settle();
}
const clearSelection = () => { fireEvent.click(screen.getAllByRole('button', { name: /^(Deselect all|Clear selection)$/i })[0]); settle(); };
const press = (name: RegExp | string) => { fireEvent.click(screen.getByRole('button', { name })); settle(); };

describe('M08 canvas space and palette', () => {
  it('08.2a: the palette collapses to a 56 px strip that can still add every component', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    expect(px(palette())).toBe(176);
    const names = within(palette()).getAllByRole('button', { name: /^Add / }).map(row => row.getAttribute('aria-label'));
    expect(names).toHaveLength(9);
    press(/^Collapse (component )?palette$/i);
    expect(px(palette())).toBe(56);
    expect(within(palette()).getAllByRole('button', { name: /^Add / }).map(row => row.getAttribute('aria-label'))).toEqual(names);
    press(/^Expand (component )?palette$/i);
    expect(px(palette())).toBe(176);
  });

  it('08.2b: the inspector floats over the plan, so the canvas keeps its width', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    const before = canvasWidth();
    select('PICK-01');
    expect(context()).toBeInTheDocument();
    expect(canvasWidth()).toBe(before);
  });

  it('08.2b: the inspector collapses and opens again without losing the selection', () => {
    render(<CanvasEditor zones={[root, rack]} onUpdateZone={jest.fn()} />);
    select('PICK-01');
    press(/^Collapse inspector$/i);
    expect(screen.queryByLabelText('Width')).not.toBeInTheDocument();
    press(/^Expand inspector$/i);
    expect(screen.getByLabelText('Width')).toHaveValue('2');
  });
});

describe('04.2 the camera stays still', () => {
  it.each([['fitted', false], ['zoomed by hand', true]] as const)('selecting, changing and clearing a selection, %s view', (_, zoomed) => {
    render(<CanvasEditor zones={[root, rack, zone('PICK-02', { position_x: 8 })]} />);
    settle();
    if (zoomed) fireEvent.click(screen.getByText('+'));
    const before = camera();
    select('PICK-01');
    const one = camera();
    select('PICK-01', 'PICK-02');
    const several = camera();
    clearSelection();
    expect([one, several, camera()]).toEqual([before, before, before]);
  });

  it('collapsing and opening the inspector', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    settle();
    const before = camera();
    select('PICK-01');
    press(/^Collapse inspector$/i);
    expect(camera()).toBe(before);
    press(/^Expand inspector$/i);
    expect(camera()).toBe(before);
  });
});

describe('M04 contextual inspector', () => {
  it('04.1: with nothing selected, one compact line gives floor size and layout health, and opens on demand', () => {
    render(<CanvasEditor zones={[root, rack, zone('PICK-02', { position_x: 2 })]} />);
    const summary = screen.getByRole('region', { name: 'Floor summary' });
    expect(summary).toHaveTextContent(/20\s*[×x]\s*15\s*m/);
    expect(screen.queryByText('PICK-01 and PICK-02 overlap')).not.toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: /layout health/i }));
    expect(screen.getByText('PICK-01 and PICK-02 overlap')).toBeVisible();
  });

  it('04.3: "Remove from floor" is the only clear action, and takes the location off the plan', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    render(<CanvasEditor zones={[root, rack]} onUpdateZone={update} />);
    select('PICK-01');
    const actions = within(context()!).getAllByRole('button').map(button => button.textContent);
    expect(actions.filter(text => /^(Clear|Reset draft)/.test(text ?? ''))).toEqual([]);
    await act(async () => { fireEvent.click(within(context()!).getByRole('button', { name: 'Remove from floor' })); });
    expect(update.mock.calls).toEqual([['PICK-01', { position_x: null, position_y: null }]]);
  });
});

describe('M09 the plan and the isometric map agree', () => {
  const TYPES = ['pick', 'storage', 'pack', 'receive', 'ship', 'problem', 'returns', 'quarantine', 'kitting'];
  const all = [root, zone('AISLE-01', { type: 'lane', position_x: 1, position_y: 12, width: 4, rack_levels: null }),
    ...TYPES.map((zone_type, index) => zone(`${zone_type.toUpperCase()}-01`, { zone_type, position_x: 1 + (index % 5) * 3, position_y: 1 + Math.floor(index / 5) * 4 }))];
  const module = (zones: WarehouseZone[], mode?: 'edit' | 'inspect') => (
    <FloorPlanningModuleFT2 data={{ zones, product_barcodes: [] }} gridLocations={zones as never} isLoading={false} isError={false}
      onRefresh={jest.fn()} onUpdateZone={jest.fn()} {...(mode ? { mode, onModeChange: jest.fn() } : {})} />);
  const codes = (attribute: string) => [...new Set([...document.querySelectorAll(`[${attribute}]`)].map(element => element.getAttribute(attribute)))]
    .filter(code => code !== 'ROOT').sort();

  it('09.1: all ten types appear in both views (protects existing behaviour)', () => {
    const { unmount } = render(<CanvasEditor zones={all} />);
    const plan = codes('data-zone-code');
    unmount();
    render(module(all));
    expect(plan).toHaveLength(10);
    expect(codes('data-location-code')).toEqual(plan);
  });

  it.each(['north', 'south', 'east', 'west'] as const)('09.2: a dock that opens %s shows that side on the plan', dock_face => {
    render(<CanvasEditor zones={[root, zone('SHIP-01', { zone_type: 'ship', dock_face })]} />);
    expect(document.querySelector('[data-zone-code="SHIP-01"] [data-dock-side]')?.getAttribute('data-dock-side')).toBe(dock_face);
  });

  it('09.2: a dock on Auto says Auto and claims no side', () => {
    render(<CanvasEditor zones={[root, zone('SHIP-01', { zone_type: 'ship', dock_face: null })]} />);
    const dock = document.querySelector('[data-zone-code="SHIP-01"]')!;
    expect(dock.querySelector('[data-dock-side]')).toBeNull();
    expect(dock).toHaveTextContent(/Auto/);
  });

  it('09.3: a station without tracked shelves is not said to have any; a rack is, by name and hint', () => {
    render(<CanvasEditor zones={[root, rack, zone('PACK-01', { zone_type: 'pack', position_x: 6, rack_levels: 2 })]} />);
    // The plan shows the rack from above, so the count is said, not drawn (approved prototype).
    expect(document.querySelector('[data-zone-code="PICK-01"]')).toHaveAccessibleName(/3 shelves/);
    expect(document.querySelector('[data-zone-code="PICK-01"] title')).toHaveTextContent('3 shelves');
    expect(document.querySelector('[data-zone-code="PACK-01"]')).not.toHaveAccessibleName(/shel(f|ves)/);
    expect(document.querySelector('[data-zone-code="PACK-01"]')).not.toHaveTextContent(/L2|shel(f|ves)/);
  });

  it('09.3: no rotation value is shown, because neither view draws one', () => {
    render(<CanvasEditor zones={[root, rack]} />);
    select('PICK-01');
    expect(within(context()!).queryByText('Orientation')).not.toBeInTheDocument();
  });

  it('09.4: Edit layout opens with the selection of the map and returns with it', () => {
    render(module([root, rack]));
    fireEvent.click(document.querySelector('[data-location-code="PICK-01"]')!);
    fireEvent.click(screen.getByRole('button', { name: /^Edit layout$/ }));
    expect(context()).toBeInTheDocument();
    expect(within(context()!).getByText('PICK-01')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Done/ }));
    expect(screen.getByRole('button', { name: 'Clear selection' })).toBeInTheDocument();
  });
});

describe('M11 component guidance', () => {
  const GUIDE = [
    ['Stock location', 'Required', 'A rack, shelf or bin where you keep products. Setup needs at least one.', 'understand-warehouse-locations'],
    ['Problem Bin', 'Conditional', 'A place for items with a problem. Needed when you set items aside while receiving.', 'resolve-warehouse-exceptions'],
    ['Aisle', 'Optional', 'Groups racks that stand together.', 'understand-warehouse-locations'],
    ['Pack', 'Optional', 'Where you pack orders.', 'pack-orders-with-scans'],
    ['Receive', 'Optional', 'Where deliveries arrive.', 'understand-the-receiving-workflow'],
    ['Ship', 'Optional', 'Where packed orders wait for pickup.', 'confirm-carrier-handoff-and-track-orders'],
    ['Returns', 'Optional', 'Where you check returned items.', 'process-returns-in-warehouse'],
    ['Quarantine', 'Optional', 'Keeps stock apart so it is not picked.', 'understand-warehouse-locations'],
    ['Materials', 'Optional', 'Where you keep boxes, tape and labels.', 'use-floor-planning'],
  ] as const;
  const helpLink = (scope: HTMLElement) => within(scope).getByRole('link', { name: /help|learn more/i });

  it.each(GUIDE)('11.11: %s explains itself on keyboard focus and in its Add panel', (label, status, definition, article) => {
    render(<CanvasEditor zones={[root, rack]} onCreateZone={jest.fn()} />);
    const row = screen.getByRole('button', { name: `Add ${label}` });
    act(() => row.focus());
    expect(document.body).toHaveTextContent(definition);
    expect(row).toHaveFocus();
    fireEvent.click(row);
    const panel = screen.getByRole('region', { name: 'Component placement' });
    expect(panel).toHaveTextContent(definition);
    expect(panel).toHaveTextContent(status);
    expect(helpLink(panel).getAttribute('href')).toMatch(new RegExp(`/${article}$`));
    expect(helpLink(panel)).toHaveAttribute('target', '_blank'); // 11.13: drafts stay
  });

  it('11.10: the setup spotlight keeps its text and adds "Required" and Help', () => {
    render(<CanvasEditor zones={[root]} onCreateZone={jest.fn()} />);
    const spotlight = screen.getByTestId('floor-stock-guidance');
    expect(spotlight).toHaveTextContent('Where do you keep your products?');
    expect(spotlight).toHaveTextContent('Required');
    expect(helpLink(spotlight).getAttribute('href')).toMatch(/\/understand-warehouse-locations$/);
  });

  function Floor({ initial }: { initial: WarehouseZone[] }) {
    const [zones, setZones] = useState(initial);
    return <CanvasEditor zones={zones} onUpdateZone={jest.fn()} onCreateZone={async payload => {
      setZones(current => [...current, zone(payload.location_code, payload as Partial<WarehouseZone>)]);
    }} />;
  }
  const addStock = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add Stock location' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    settle();
  };

  it('11.14, 11.17: the first stock location opens the inspector with one spotlight, and the camera stays', async () => {
    render(<Floor initial={[root]} />);
    settle();
    const before = camera();
    await addStock();
    expect(within(context()!).getByLabelText('Number of shelves')).toBeInTheDocument();
    const spotlight = screen.getByTestId('first-location-guidance');
    expect(spotlight).toHaveTextContent(/name/i);
    expect(spotlight).toHaveTextContent(/size/i);
    expect(spotlight).toHaveTextContent(/shelves/i);
    expect(screen.queryByTestId('floor-stock-guidance')).not.toBeInTheDocument();
    expect(camera()).toBe(before);
  });

  it.each([['dismissing it is passed on to be remembered', false], ['a person who dismissed it before never sees it again', true]] as const)('11.16: %s', async (_, dismissed) => {
    const onDismiss = jest.fn();
    const Remembering = () => {
      const [zones, setZones] = useState([root]);
      return <CanvasEditor zones={zones} firstLocationGuidance={{ dismissed, onDismiss }} onCreateZone={async payload => {
        setZones(current => [...current, zone(payload.location_code, payload as Partial<WarehouseZone>)]);
      }} />;
    };
    render(<Remembering />);
    await addStock();
    if (!dismissed) fireEvent.click(within(screen.getByTestId('first-location-guidance')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('first-location-guidance')).not.toBeInTheDocument();
    expect(onDismiss).toHaveBeenCalledTimes(dismissed ? 0 : 1);
  });

  it('11.15: it never appears on a floor that already had a stock location (protects the GREEN step)', async () => {
    render(<Floor initial={[root, rack]} />);
    await addStock();
    expect(screen.queryByTestId('first-location-guidance')).not.toBeInTheDocument();
  });
});

describe('Package 2 findings', () => {
  const duplicate = () => {
    const entry = [...document.querySelectorAll<HTMLElement>('button')].find(button => /^Multiply\b/.test(button.textContent!.trim()))!;
    fireEvent.click(entry);
  };
  const confirm = () => act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Create \d+ cop(y|ies)$/ })); });
  const aisle = zone('AISLE-01', { type: 'lane', position_x: 1, position_y: 3, width: 4, rack_levels: null });
  const inAisle = zone('PICK-01', { parent_location_code: 'AISLE-01', position_y: 5 });

  it('says before copying that the parent is inactive, and names it', () => {
    render(<CanvasEditor zones={[root, { ...aisle, active: false }, inAisle]} onDuplicateZones={jest.fn()} />);
    select('PICK-01');
    duplicate();
    expect(screen.getByRole('dialog')).toHaveTextContent(/AISLE-01[^.]*inactive/i);
  });

  it.each([
    ['the parent itself', [{ ...aisle, active: false }, inAisle], ['PICK-01']],
    ['a location further up', [{ ...aisle, active: false }, zone('AISLE-02', { type: 'lane', parent_location_code: 'AISLE-01', position_x: 10 }), zone('PICK-01', { parent_location_code: 'AISLE-02', position_y: 5 })], ['PICK-01']],
    ['a parent that is copied along, because its copy is inactive too', [{ ...aisle, active: false }, inAisle], ['AISLE-01', 'PICK-01']],
  ] as const)('does not offer a copy the server refuses: inactive is %s', async (_, zones, selection) => {
    const save = jest.fn();
    render(<CanvasEditor zones={[root, ...zones]} onDuplicateZones={save} />);
    select(...selection);
    duplicate();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/AISLE-01[^.]*inactive/i);
    expect(within(dialog).getByRole('button', { name: /^Create \d+ cop(y|ies)$/ })).toBeDisabled();
    fireEvent.keyDown(within(dialog).getByLabelText('Rows'), { key: 'Enter' });
    expect(save).not.toHaveBeenCalled();
  });

  it('says nothing when the parent is active (protects the GREEN step)', () => {
    render(<CanvasEditor zones={[root, aisle, inAisle]} onDuplicateZones={jest.fn()} />);
    select('PICK-01');
    duplicate();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/inactive/i);
  });

  it.each([
    'LOCATION_PARENT_INVALID', 'LOCATION_HIERARCHY_CYCLE', 'LOCATION_IDENTITY_COLLISION',
    'LOCATION_LIFECYCLE_BLOCKED: stow', 'LOCATION_LIFECYCLE_BLOCKED: location_history',
  ])('a refusal (%s) is explained in words, never as a code', async error => {
    const refuse = jest.fn().mockRejectedValue(Object.assign(new Error('refused'), { response: { status: 409, data: { error } } }));
    render(<CanvasEditor zones={[root, rack]} onDuplicateZones={refuse} />);
    select('PICK-01');
    duplicate();
    await confirm();
    expect(refuse).toHaveBeenCalledTimes(1);
    const message = within(screen.getByRole('dialog')).getByRole('alert').textContent!;
    expect(message).not.toMatch(/[A-Z]+_[A-Z]+|[a-z]+_[a-z]+/);
    expect(message.length).toBeGreaterThan(20);
  });

  it('a rack copied with its aisle belongs to the new aisle at once, before the layout is read again', async () => {
    const save = jest.fn().mockResolvedValue({ success: true, created: [
      { source_location_code: 'AISLE-01', location_code: 'AISLE-02' }, { source_location_code: 'PICK-01', location_code: 'PICK-02' }] });
    render(<CanvasEditor zones={[root, aisle, inAisle]} onDuplicateZones={save} />);
    select('AISLE-01', 'PICK-01');
    duplicate();
    await confirm();
    expect(save.mock.calls[0][0].location_codes).toEqual(['AISLE-01', 'PICK-01']);
    clearSelection();
    select('PICK-02');
    expect(within(context()!).getByText(/^In /)).toHaveTextContent('In AISLE-02');
  });
});
