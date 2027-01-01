// Release D, canonical address, slice 4: the Locations & labels window (W1 to W3, L6). Real window, table, preview and shared
// address rules; the server calls are stood in for.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LocationsWorkspace } from '../../../../modules/floor-planning/src/ui/components/LocationsWorkspace';

let mockPhone = false;
jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@mui/material', () => ({ ...jest.requireActual('@mui/material'), useMediaQuery: () => mockPhone }));

const zone = (location_code: string, parent: string | null, extra: Record<string, unknown> = {}) => ({
  location_code, type: 'bin', parent_location_code: parent, barcode: null, active: true, children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: null, rack_level: null, zone_type: 'pick', last_printed_at: null, label_address: null, warehouse_name: null, ...extra,
}) as any;
const printed = (label_address: string) => ({ label_address, last_printed_at: '2026-12-20T10:00:00Z' });
const ZONES = [
  zone('ROOT', null, { type: 'warehouse', zone_type: null }),
  zone('A-01', 'ROOT', { type: 'lane', zone_type: null, ...printed('A-01') }),
  zone('A-02', 'ROOT', { type: 'lane', zone_type: null }),
  zone('R1', 'A-01', { rack_levels: 3, ...printed('A-01-R1') }),
  zone('L1', 'R1', { position_x: null, position_y: null, rack_level: 1, ...printed('A-01-R1-L1') }),
  zone('R2', 'A-01', { position_x: null, position_y: null, zone_type: 'storage', ...printed('OLD-R2') }),
  zone('OFF', 'A-02', { active: false, ...printed('A-02-OFF') }),
  zone('SOLO', 'ROOT', { barcode: 'LEGACY-9' }),
];

const FORMATS = { single: [], 'avery-5160': [], 'avery-5163': [], 'zebra-4x6': [], 'dymo-1x2': [] };
function open(props: Record<string, unknown> = {}) {
  // The page loads the locations again after a change, as it does here.
  let zones = ZONES;
  const show = () => <Window zones={zones} initialSelection={[]} {...calls} {...props} />;
  const refresh = (next: typeof ZONES) => { zones = next; view.rerender(show()); };
  const calls = {
    onClose: jest.fn(), onPrintSingle: jest.fn(async () => ({ outcome: 'dispatched' as const, printerName: 'Zebra' })),
    onBatchPrintBarcodes: jest.fn(async () => ({ outcome: 'dispatched' as const, printerName: 'Zebra' })),
    onCheckLabelFormats: jest.fn(async (): Promise<Record<string, string[]>> => FORMATS),
    onUpdateZone: jest.fn(async (code: string, change: object) => { refresh(zones.map((z) => (z.location_code === code ? { ...z, ...change } : z))); }), onSetZonesActive: jest.fn(async () => {}), onDeleteZone: jest.fn(async () => {}), onDeleteZones: jest.fn(async (gone: string[], moveTo?: string) => { refresh(zones.filter((z) => !gone.includes(z.location_code)).map((z) => (gone.includes(z.parent_location_code) ? { ...z, parent_location_code: moveTo } : z))); }),
    onShowOnMap: jest.fn(), onOpenEditor: jest.fn(),
  };
  const Window = LocationsWorkspace as React.ComponentType<any>;
  const view = render(show());
  return { ...calls, ...view, dialog: screen.getByRole('dialog', { name: 'Locations & labels' }) };
}
const row = (code: string) => screen.getByTestId(`location-row-${code}`);
const codes = () => screen.queryAllByTestId(/^location-row-/).map((r) => r.getAttribute('data-testid')!.replace('location-row-', ''));
const pick = (code: string) => fireEvent.click(within(row(code)).getByRole('checkbox'));
const act = async (code: string, name: string | RegExp) => {
  fireEvent.click(within(row(code)).getByRole('button', { name: /^Actions for/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};
const choose = (label: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
beforeEach(() => { mockPhone = false; });

describe('W1: hierarchy, search and three separate states', () => {
  it('opens from the map with nothing selected, every location under the one it is inside, with its full address', () => {
    const { dialog } = open();
    expect(codes()).toEqual(['A-01', 'R1', 'L1', 'R2', 'A-02', 'OFF', 'SOLO']);
    expect(within(row('L1')).getByText('A-01-R1-L1')).toBeInTheDocument();
    expect(within(dialog).queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    expect(within(row('A-01')).getByText(/3 inside/)).toBeInTheDocument();
  });
  it('shows whether it is active, on the map and labelled, each on its own', () => {
    open();
    const says = (code: string) => within(row(code)).getAllByTestId('location-state').map((s) => s.textContent);
    expect(says('R1')).toEqual(['Active', 'Placed', 'Current']);
    expect(says('L1')).toEqual(['Active', 'Placed', 'Current']);
    expect(says('R2')).toEqual(['Active', 'Not placed', 'Reprint']);
    expect(says('OFF')).toEqual(['Inactive', 'Placed', 'Current']);
    expect(says('SOLO')).toEqual(['Active', 'Placed', 'Not generated']);
  });
  it('a search by address keeps the parents around a match, and they are not part of the result', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Find location' }), { target: { value: 'r1-l1' } });
    expect(codes()).toEqual(['A-01', 'R1', 'L1']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shown locations' }));
    expect(screen.getByRole('status', { name: 'Selection' })).toHaveTextContent('1 selected');
  });
  it('filters by each state alone', () => {
    open();
    choose('Status', 'inactive'); expect(codes()).toEqual(['A-02', 'OFF']);
    choose('Status', 'all'); choose('Map', 'unplaced'); expect(codes()).toEqual(['A-01', 'R2']);
    choose('Map', 'all'); choose('Label', 'not_generated'); expect(codes()).toEqual(['A-02', 'SOLO']);
  });
  it('a parent can be folded and opened by its button', () => {
    open();
    const fold = within(row('A-01')).getByRole('button', { name: 'Hide locations inside A-01' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(fold);
    expect(codes()).toEqual(['A-01', 'A-02', 'OFF', 'SOLO']);
  });
});

describe('printing', () => {
  it('opens from the inspector with that location ready to print, and the selection can grow', async () => {
    const c = open({ initialSelection: ['R1'] });
    expect(screen.getByRole('status', { name: 'Labels to print' })).toHaveTextContent('1 label');
    fireEvent.click(screen.getByRole('button', { name: 'Back to locations' }));
    expect(within(row('R1')).getByRole('checkbox')).toBeChecked();
    pick('SOLO');
    fireEvent.click(screen.getByRole('button', { name: 'Preview 2 labels' }));
    const print = await screen.findByRole('button', { name: 'Print 2 labels' });
    await waitFor(() => expect(print).toBeEnabled());
    fireEvent.click(print);
    await waitFor(() => expect(c.onBatchPrintBarcodes).toHaveBeenCalledWith(['R1', 'SOLO'], 'avery-5160'));
  });
  it('selects every outstanding label: active, and missing or out of date', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /Select outstanding labels/ }));
    expect(['A-02', 'R2', 'SOLO'].every((code) => (within(row(code)).getByRole('checkbox') as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('status', { name: 'Selection' })).toHaveTextContent('3 selected');
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByRole('button', { name: /^Preview/ })).toBeDisabled();
  });
  it('an inactive location can be selected but is left out of the print, and that is said', () => {
    open(); pick('OFF'); pick('SOLO');
    expect(screen.getByRole('status', { name: 'Selection' })).toHaveTextContent('1 inactive, not printed');
    expect(screen.getByRole('button', { name: 'Preview 1 label' })).toBeEnabled();
  });
  it('a format that does not fit cannot be chosen, the single label and Dymo included', async () => {
    open({ initialSelection: ['R1'], onCheckLabelFormats: jest.fn(async () => ({ ...FORMATS, single: ['R1'], 'dymo-1x2': ['R1'] })) });
    await waitFor(() => expect(screen.getByRole('radio', { name: /Dymo/ })).toBeDisabled());
    expect(screen.getByRole('radio', { name: /Single label/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Avery 5163/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Print 1 label' })).toBeDisabled();
  });
  it('says to scan the address, never a short code, and never claims that a label was printed', async () => {
    const { dialog } = open({ initialSelection: ['SOLO'] });
    expect(dialog).toHaveTextContent('Scan or type the address on the label');
    expect(dialog).not.toHaveTextContent(/LEGACY-9|SCAN /);
    const print = await screen.findByRole('button', { name: 'Print 1 label' });
    await waitFor(() => expect(print).toBeEnabled());
    fireEvent.click(print);
    expect(await screen.findByText(/Sent to Zebra/)).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/\b(was|were|is|are) printed\b/);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});

describe('another parent', () => {
  it('shows the old and new address of everything it affects, then offers exactly those labels', async () => {
    const c = open();
    await act('R1', 'Edit');
    const edit = await screen.findByRole('dialog', { name: /Edit A-01-R1/ });
    expect(edit).toHaveTextContent(/part of its address/);
    expect(within(edit).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(within(edit).getByRole('combobox', { name: 'Inside' }), { target: { value: 'A-02' } });
    const list = within(edit).getByRole('list', { name: 'Addresses that change' });
    expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['A-01-R1-L1 → A-02-R1-L1', 'A-01-R1 → A-02-R1']);
    expect(edit).toHaveTextContent('2 labels will show an old address');
    expect(c.onUpdateZone).not.toHaveBeenCalled();
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(c.onUpdateZone).toHaveBeenCalledWith('R1', { parent_location_code: 'A-02' }));
    const again = await screen.findByRole('button', { name: 'Print updated labels' });
    expect(screen.getByRole('dialog', { name: 'Locations & labels' })).toHaveTextContent(/Replace the old labels/);
    fireEvent.click(again);
    expect(screen.getByRole('status', { name: 'Labels to print' })).toHaveTextContent('2 labels');
  });
  it('a refusal changes nothing and is shown in the window', async () => {
    open({ onUpdateZone: jest.fn(async () => { throw { response: { status: 409, data: { error: 'LOCATION_ADDRESS_COLLISION' } } }; }) });
    await act('R1', 'Edit');
    const edit = await screen.findByRole('dialog', { name: /Edit A-01-R1/ });
    fireEvent.change(within(edit).getByRole('combobox', { name: 'Inside' }), { target: { value: 'ROOT' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another location already has this address');
    expect(screen.queryByRole('button', { name: 'Print updated labels' })).not.toBeInTheDocument();
  });
  it('a rack level stays with its rack', async () => {
    open(); await act('L1', 'Edit');
    const edit = await screen.findByRole('dialog', { name: /Edit A-01-R1-L1/ });
    expect(within(edit).queryByRole('combobox')).not.toBeInTheDocument();
    expect(edit).toHaveTextContent(/belongs to its rack/);
  });
});

describe('lifecycle and map', () => {
  it('deactivating a parent names what is inside and changes all of it together', async () => {
    const c = open(); await act('R1', 'Deactivate');
    const ask = await screen.findByRole('dialog', { name: /Deactivate A-01-R1/ });
    expect(ask).toHaveTextContent('A-01-R1-L1');
    fireEvent.click(within(ask).getByRole('button', { name: 'Deactivate 2 locations' }));
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenCalledWith(['R1', 'L1'], false));
  });
  it('removing a parent needs a choice for what is inside, and shows what moving does to the addresses', async () => {
    const c = open(); await act('R1', 'Remove');
    const ask = await screen.findByRole('dialog', { name: /Remove A-01-R1/ });
    expect(within(ask).getByRole('button', { name: 'Remove' })).toBeDisabled();
    fireEvent.change(within(ask).getByRole('combobox', { name: 'Locations inside' }), { target: { value: 'move:SOLO' } });
    expect(ask).toHaveTextContent('A-01-R1-L1 → SOLO-L1');
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(c.onDeleteZones).toHaveBeenCalledWith(['R1'], 'SOLO'));
    expect(await screen.findByRole('button', { name: 'Print updated labels' })).toBeInTheDocument();
  });
  it('shows a placed location on the map and places the others in the 2D editor', async () => {
    const c = open();
    await act('L1', 'Show on map'); expect(c.onShowOnMap).toHaveBeenCalledWith('L1');
    await act('R2', 'Place on map'); expect(c.onOpenEditor).toHaveBeenCalledWith('R2');
    fireEvent.click(screen.getByRole('button', { name: 'Add location' })); expect(c.onOpenEditor).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(within(row('OFF')).getByRole('button', { name: /^Actions for/ }));
    expect(await screen.findByRole('menuitem', { name: 'Activate' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /map/ })).not.toBeInTheDocument();
  });
});

describe('W2: plans', () => {
  const basic = { onSetZonesActive: undefined, onDeleteZones: undefined };
  it('Core and above change several locations at once', async () => {
    const c = open(); pick('R2'); pick('SOLO');
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenCalledWith(['R2', 'SOLO'], false));
  });
  it('Basic changes one at a time and still prints several', async () => {
    const c = open(basic); pick('SOLO');
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(c.onUpdateZone).toHaveBeenCalledWith('SOLO', { active: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' })); pick('R2'); pick('A-02');
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview 2 labels' })).toBeEnabled();
  });
  it('Basic is told to empty a parent first', async () => {
    open(basic); await act('R1', 'Deactivate');
    const ask = await screen.findByRole('dialog', { name: /Deactivate A-01-R1/ });
    expect(ask).toHaveTextContent(/one at a time/);
    expect(within(ask).queryByRole('button', { name: /^Deactivate/ })).not.toBeInTheDocument();
  });
});

it('W3: a phone gets the same rows, states and actions', () => {
  mockPhone = true; open();
  expect(within(row('R2')).getAllByTestId('location-state').map((s) => s.textContent)).toEqual(['Active', 'Not placed', 'Reprint']);
  expect(within(row('R2')).getByRole('button', { name: /^Actions for/ })).toBeInTheDocument();
  expect(within(row('L1')).getByText('A-01-R1-L1')).toBeInTheDocument();
});

describe('C1: a bulk selection is exactly what the merchant can see or is told about', () => {
  // These draw 200 real rows several times, about 5 s on a laptop: slow, not waiting for anything.
  jest.setTimeout(30_000);
  const code = (n: number) => `B-${String(n).padStart(3, '0')}`;
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => code(from + i));
  const MANY = [zone('ROOT', null, { type: 'warehouse', zone_type: null }), ...range(1, 201).map((c) => zone(c, 'ROOT', printed(c)))];
  const all = () => screen.getByLabelText('Select all shown locations') as HTMLInputElement;
  const says = () => screen.getByLabelText('Selection').textContent;
  const press = (text: string | RegExp) => fireEvent.click(screen.getByText(text, { selector: 'button' }));
  const find = (value: string) => fireEvent.change(screen.getByLabelText('Find location'), { target: { value } });
  const tick = (c: string) => fireEvent.click(screen.getByLabelText(`Select ${c}`));
  const confirm = async (title: RegExp, name: string, says: string | RegExp = /cannot be undone/) => {
    const ask = (await screen.findByText(title)).closest('[role="dialog"]') as HTMLElement;
    expect(ask).toHaveTextContent(says);
    fireEvent.click(within(ask).getByText(name, { selector: 'button' }));
  };

  it('selects the 200 locations shown of 201, and Show more only makes the last one selectable', () => {
    open({ zones: MANY });
    expect(codes()).toEqual(range(1, 200));
    fireEvent.click(all());
    expect(says()).toBe('200 selected');
    expect(all()).toBeChecked();
    press(/^Show more/);
    expect(codes()).toHaveLength(201);
    expect(screen.getByLabelText('Select B-201')).not.toBeChecked();
    expect(says()).toBe('200 selected');
    expect(all()).not.toBeChecked();
    expect(all().indeterminate).toBe(true);
    fireEvent.click(all());
    expect(says()).toBe('201 selected');
    expect(all()).toBeChecked();
    fireEvent.click(all());
    expect(says()).toBe('201 locations');
  });
  it('deactivates exactly those, before and after Show more', async () => {
    const c = open({ zones: MANY });
    fireEvent.click(all()); press('Deactivate');
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenLastCalledWith(range(1, 200), false));
    await waitFor(() => expect(screen.getByText('Deactivate', { selector: 'button' })).toBeEnabled());
    press(/^Show more/); fireEvent.click(all()); press('Deactivate');
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenLastCalledWith(range(1, 201), false));
  });
  it('activates exactly those', async () => {
    const c = open({ zones: MANY.map((z) => (z.type === 'warehouse' ? z : { ...z, active: false })) });
    fireEvent.click(all()); press('Activate');
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenLastCalledWith(range(1, 200), true));
  });
  it('removes exactly those', async () => {
    const c = open({ zones: MANY });
    fireEvent.click(all()); press('Remove');
    await confirm(/^Remove 200 locations\?$/, 'Remove');
    await waitFor(() => expect(c.onDeleteZones).toHaveBeenLastCalledWith(range(1, 200), undefined));
  });
  it('prints exactly those', async () => {
    const c = open({ zones: MANY });
    fireEvent.click(all()); press('Preview 200 labels');
    const print = await screen.findByText('Print 200 labels', { selector: 'button' });
    await waitFor(() => expect(print).toBeEnabled());
    fireEvent.click(print);
    await waitFor(() => expect(c.onBatchPrintBarcodes).toHaveBeenLastCalledWith(range(1, 200), 'avery-5160'));
  });

  it('a filter keeps the selection and says how much of it is not shown; select all and deselect touch only what is shown', () => {
    open(); pick('SOLO'); pick('R2');
    find('A-01-R1');
    expect(says()).toBe('2 selected · 2 not shown');
    expect(all()).not.toBeChecked();
    expect(all().indeterminate).toBe(false);
    fireEvent.click(all());
    expect(says()).toBe('4 selected · 2 not shown');
    fireEvent.click(all());
    expect(says()).toBe('2 selected · 2 not shown');
    find('');
    expect(says()).toBe('2 selected');
    expect(screen.getByLabelText('Select SOLO')).toBeChecked();
    expect(screen.getByLabelText('Select A-01-R2')).toBeChecked();
  });
  it('a folded parent and the rows after the first 200 count as not shown too', () => {
    const c = open(); pick('R1'); pick('L1');
    fireEvent.click(screen.getByRole('button', { name: 'Hide locations inside A-01' }));
    expect(says()).toBe('2 selected · 2 not shown');
    c.unmount();
    open({ zones: MANY }); press(/^Show more/); tick('B-201'); find('B-');
    expect(says()).toBe('1 selected · 1 not shown');
  });
  it('a change that includes locations not shown names them and asks first', async () => {
    const c = open(); pick('SOLO'); find('A-01-R2'); tick('A-01-R2');
    press('Deactivate');
    expect(c.onSetZonesActive).not.toHaveBeenCalled();
    await confirm(/^Deactivate 2 locations\?$/, 'Deactivate 2 locations', '1 selected location is not shown in the table: SOLO.');
    await waitFor(() => expect(c.onSetZonesActive).toHaveBeenCalledWith(['R2', 'SOLO'], false));
  });
  it('so do activating and removing', async () => {
    const c = open(); pick('OFF'); find('SOLO');
    press('Activate');
    expect(c.onUpdateZone).not.toHaveBeenCalled();
    await confirm(/^Activate A-02-OFF\?$/, 'Activate 1 location', '1 selected location is not shown in the table: A-02-OFF.');
    await waitFor(() => expect(c.onUpdateZone).toHaveBeenCalledWith('OFF', { active: true }));
    tick('SOLO'); press('Remove');
    await confirm(/^Remove 2 locations\?$/, 'Remove', '1 selected location is not shown in the table: A-02-OFF.');
    await waitFor(() => expect(c.onDeleteZones).toHaveBeenCalledWith(['OFF', 'SOLO'], undefined));
  });
  it('printing says it too, before the preview lists every label', () => {
    const { dialog } = open(); pick('SOLO'); find('A-01-R2'); tick('A-01-R2');
    expect(dialog).toHaveTextContent('2 labels chosen · 1 not shown');
    press('Preview 2 labels');
    expect(within(screen.getByRole('list', { name: 'Chosen locations' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['A-01-R2', 'SOLO']);
  });
  it('Select outstanding labels stays its own choice, beyond the rows shown, and says so', () => {
    open({ zones: MANY.map((z) => (z.type === 'warehouse' ? z : { ...z, label_address: null, last_printed_at: null })) });
    press('Select outstanding labels · 201');
    expect(says()).toBe('201 selected · 1 not shown');
  });
});
