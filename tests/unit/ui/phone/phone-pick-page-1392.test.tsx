/**
 * GH-1392 M3.3b — picking on the phone, through the real app. Only HTTP is replaced: the mock server verifies the bin and
 * records at most one result for each item, as the real one does (tests/integration/wms/phone-pick-1392.test.ts).
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MockAdapter from 'axios-mock-adapter';
import { phoneHttp } from '../../../../apps/frontend/src/phone/phoneApi';
import { capturePhoneCode } from '../../../../apps/frontend/src/phone/phoneLinkSecret';
import PhoneApp from '../../../../apps/frontend/src/phone/PhoneApp';
import { PhonePickPage } from '../../../../apps/frontend/src/phone/PhonePickPage';
import { PHONE_WORKFLOWS } from '../../../../apps/frontend/src/phone/phoneWorkflows';

jest.setTimeout(30_000);
const TASK = '22222222-2222-4222-8222-222222222222';
const GEN = '33333333-3333-4333-8333-333333333333';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const slow = { timeout: 6000 };
const line = (n: number, bin: string, name: string, quantity: number, over = {}) => ({ lasyncro_line_item_id: id(n), lasyncro_variant_id: id(n + 3),
  lasyncro_order_id: id(9), reservation_allocation_id: `a${id(n).slice(1)}`, sku: `S${n}`, product_title: name, variant_title: null, quantity, location_code: bin,
  location_pickable: true, location_scan_required: true, unit_scan_required: 0, visual_pick_eligible: false, image_url: null, unit_ids: null, ...over });
const place = (code: string, over = {}) => ({ location_code: code, type: 'bin', parent_location_code: null, active: true, position_x: 2, position_y: 2,
  width: 1, depth: 1, orientation: 0, rack_levels: 1, rack_level: null, zone_type: 'pick', ...over });

let http: MockAdapter;
let lines: any[];
let sent: any[];
let results: Map<string, any>;
let lose: { when: 'before' | 'after'; of: 'save' | 'finish'; times: number } | null;
let refuse: [number, any] | null;
let state: 'picking' | 'pick_complete' | 'cancelled';
let gone: [number, any] | null;
let custody: number;
let scope: object;
let grid: [number, any];
const codes: Record<string, any> = {};
const later = () => new Date(Date.now() + 3e6).toISOString();
const body = (c: any) => JSON.parse(c.data ?? '{}');
const lost = (config: any) => Promise.reject(Object.assign(new Error('Network Error'), { isAxiosError: true, config }));
const dropped = (of: 'save' | 'finish', when: 'before' | 'after') => {
  if (lose?.of !== of || lose.when !== when) return false;
  if (--lose.times <= 0) lose = null;
  return true;
};
const session = () => state !== 'picking' ? [409, { error: 'Batch not in picking status', code: 'PICK_BATCH_NOT_PICKING', status: state }] : gone;
const receipt = (b: any) => ({ status: 'recorded', operation_type: b.exception_type ? 'exception' : 'pick', pick_batch_id: TASK,
  operation_identity: b.exception_type ? `exception:${b.device_event_id}` : `pick:${TASK}:${b.reservation_allocation_id}`, operator_id: 9,
  lasyncro_line_item_id: b.lasyncro_line_item_id, reservation_allocation_id: b.reservation_allocation_id, lasyncro_variant_id: b.lasyncro_variant_id,
  location_code: b.location_code, quantity_required: b.quantity_required ?? b.quantity_confirmed, quantity_confirmed: b.quantity_confirmed ?? b.quantity_found,
  lasyncro_unit_ids: b.lasyncro_unit_ids ?? [], scan_id: 's', inventory_movement_id: 'm', pick_exception_id: b.exception_type ? 'e' : null,
  exception_type: b.exception_type ?? null, device_event_id: b.exception_type ? b.device_event_id : null });
const save = (config: any): any => {
  const b = body(config);
  sent.push(b);
  if (dropped('save', 'before')) return lost(config);
  const no = session() ?? refuse;
  if (no) { refuse = null; return no; }
  if (results.has(b.reservation_allocation_id)) return [409, { error: 'Already recorded', code: 'PICK_SCAN_ALREADY_RECORDED' }];
  results.set(b.reservation_allocation_id, b);
  if (dropped('save', 'after')) return lost(config);
  return [200, { ok: true }];
};

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: string, a: any, b: any) => (b ?? a)({}) } });
  sent = []; results = new Map(); lose = null; refuse = null; state = 'picking'; gone = null; custody = 0; scope = { type: 'all' };
  lines = [line(1, 'C-12', 'Wool Socks', 2), line(2, 'D-01', 'Camp Mug', 1)];
  grid = [200, { locations: [place('C-12'), place('D-01', { position_x: 5 })] }];
  for (const key of Object.keys(codes)) delete codes[key];
  const unit = (n: number, unitId: string) => ({ lasyncro_variant_id: id(n), resolution_method: 'unit_barcode', lasyncro_unit_id: unitId });
  Object.assign(codes, { SOCKS: { lasyncro_variant_id: id(4), resolution_method: 'barcode' }, MUG: { lasyncro_variant_id: id(5), resolution_method: 'barcode' },
    'LSU-A': unit(4, 'LSU-A'), 'LSU-B': unit(4, 'LSU-B'), 'LSU-M': unit(5, 'LSU-M') });
  http = new MockAdapter(phoneHttp);
  http.onPost('/phone/codes/preview').reply(200, { worker: { firstName: 'Sam' }, scope, proof: 'none' });
  http.onPost('/phone/sessions/start').reply(201, { accessToken: 'a' });
  http.onPost('/phone/sessions/refresh').reply(200, { accessToken: 'a' });
  http.onGet('/phone/session').reply(() => [200, { id: 's1', shopId: 7, worker: { id: 9, firstName: 'Sam' }, scope, endsAt: later(), idleEndsAt: later() }]);
  http.onPost('/phone/session/activity').reply(200, { recorded: true });
  http.onGet('/wms/recount-tasks').reply(200, { tasks: [] });
  http.onGet('/wms/batches').reply(200, { batches: [{ pick_batch_id: TASK, status: 'picking', total_units: 3 }] });
  http.onPost('/phone/tasks/activate').reply(200, { claimGeneration: GEN });
  http.onGet('/floor-planning/grid').reply(() => grid as any);
  http.onGet(`/wms/batch/${TASK}/line-items`).reply(() => [200, { line_items: lines.filter(l => !results.has(l.reservation_allocation_id)) }]);
  http.onGet(`/wms/batch/${TASK}/pick-session`).reply(config => {
    expect(config.headers?.['X-Pick-Claim-Generation']).toBe(GEN);
    const no = session();
    if (no) return no as any;
    const saved = config.params?.operation_type ? results.get(config.params.reservation_allocation_id) : undefined;
    return [200, { pick_claim_generation: GEN, custody_ack_required: custody > 0, units_picked: custody,
      ...(config.params?.operation_type && { outcome: saved ? receipt(saved) : { status: 'unresolved', operation_identity: '' } }) }];
  });
  http.onPost(`/wms/batch/${TASK}/custody-ack`).reply(config => { expect(body(config)).toEqual({ pick_claim_generation: GEN }); custody = 0; return [200, {}]; });
  http.onPost('/wms/pick/location/verify').reply(config => {
    const b = body(config), of = lines.find(l => l.reservation_allocation_id === b.reservation_allocation_id);
    return b.scanned_value.replace(/^LOC-/, '') === of.location_code ? [200, { verified: true, location_code: of.location_code }]
      : [422, { error: 'Wrong location', code: 'PICK_LOCATION_MISMATCH', location_code: of.location_code }];
  });
  http.onPost('/wms/barcode/resolve').reply(config => {
    const { scanned_value, pick_batch_id } = body(config);
    expect(pick_batch_id).toBe(TASK);
    return codes[scanned_value] ? [200, codes[scanned_value]] : [404, { error: 'No variant found for scanned value' }];
  });
  http.onPost('/wms/pick/scan').reply(save);
  http.onPost(`/wms/batch/${TASK}/exception`).reply(save);
  http.onPost(`/wms/batch/${TASK}/pick-complete`).reply(config => {
    if (dropped('finish', 'before')) return lost(config) as any;
    const no = session();
    if (no) return no as any;
    if (lines.some(l => !results.has(l.reservation_allocation_id))) return [409, { error: 'INCOMPLETE_PICK' }];
    state = 'pick_complete';
    if (dropped('finish', 'after')) return lost(config) as any;
    return [200, { status: 'pick_complete' }];
  });
});
afterEach(() => { cleanup(); http.restore(); delete (navigator as any).locks; });

const button = (name: string | RegExp) => screen.findByRole('button', { name }, slow);
const tap = async (name: string | RegExp) => { const b = await button(name); await waitFor(() => expect(b).toBeEnabled()); fireEvent.click(b); };
const heading = (name: string | RegExp) => screen.findByRole('heading', { name }, slow);
const text = (says: string | RegExp) => screen.findByText(says, undefined, slow);
const type = async (value: string) => {
  const field = await screen.findByLabelText('Type a code');
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};
const scan = async (value: string, says: string | RegExp) => { await type(value); await text(says); };
async function start() {
  window.history.pushState(null, '', `/phone#${'c0de'.padEnd(43, 'A')}`); capturePhoneCode();
  const view = render(<PhoneApp workflows={{ pick: PhonePickPage }} />);
  await tap('Start');
  if ((scope as any).type === 'all') await tap(/Pick 3 units/);
  await tap('Start picking');
  return view;
}
const atSocks = async () => { const view = await start(); await heading('C-12'); await scan('LOC-C-12', 'Bin C-12'); await heading('Wool Socks'); return view; };
const quantity = () => screen.getByLabelText('Quantity').textContent;

it('picks a whole batch, one item at a time, and finishes it (B1)', async () => {
  await atSocks();
  await text('Take 2 from C-12');
  await scan('SOCKS', 'Right item');
  expect(quantity()).toBe('0');
  expect(await button('Confirm 2 picked')).toBeDisabled();
  await tap('One more'); await tap('One more');
  expect(await button('One more')).toBeDisabled();
  expect(sent).toHaveLength(0);
  await tap('Confirm 2 picked');
  await text('Picked 2');
  expect(sent).toEqual([expect.objectContaining({ pick_batch_id: TASK, pick_claim_generation: GEN, quantity_confirmed: 2, location_code: 'C-12',
    reservation_allocation_id: lines[0].reservation_allocation_id, lasyncro_variant_id: id(4) })]);
  await heading('D-01');
  await scan('D-01', 'Bin D-01');
  await type('MUG'); // one unit: the accepted scan is the pick
  await tap('Finish picking');
  expect(sent).toHaveLength(2);
  await heading('Picking done');
  await text(/Ready to pack\./);
  expect(state).toBe('pick_complete');
});

it('takes each label once, and counts the loose units with them (B1, B2)', async () => {
  lines[0] = line(1, 'C-12', 'Wool Socks', 3, { unit_scan_required: 2 });
  await atSocks();
  await scan('SOCKS', 'Scan the label on the item');
  await scan('LSU-A', '1 of 2 labels scanned');
  await scan('LSU-A', 'Already scanned');
  expect(quantity()).toBe('1');
  await tap('One more'); await tap('One more');
  expect(await button('Confirm 3 picked')).toBeDisabled(); // a label is still missing
  await scan('LSU-B', '2 of 2 labels scanned');
  expect(quantity()).toBe('3');
  await tap('Confirm 3 picked');
  await text('Picked 3');
  expect(sent).toEqual([expect.objectContaining({ quantity_confirmed: 3, lasyncro_unit_ids: ['LSU-A', 'LSU-B'] })]);
});

it('confirms without a product scan only where the server allows it, with the scanned bin as proof (B1)', async () => {
  lines = [line(1, 'C-12', 'Wool Socks', 2, { visual_pick_eligible: true }), line(2, 'D-01', 'Camp Mug', 1, { visual_pick_eligible: true })];
  await atSocks();
  await tap('One more'); await tap('One more'); await tap('Confirm 2 picked');
  await heading('D-01'); await scan('D-01', 'Bin D-01');
  await tap('Confirm 1 picked');
  await button('Finish picking');
  expect(sent).toEqual([expect.objectContaining({ verification_method: 'location_visual', scanned_location_value: 'LOC-C-12' }),
    expect.objectContaining({ verification_method: 'location_visual', scanned_location_value: 'D-01' })]);
});

it('asks for labels when the server refuses the pick for lack of them', async () => {
  lines = [line(1, 'C-12', 'Wool Socks', 2, { visual_pick_eligible: true })];
  await atSocks();
  refuse = [409, { error: 'Scan each label', code: 'PICK_UNIT_IDENTITY_REQUIRED', units_required: 2 }];
  await tap('One more'); await tap('One more'); await tap('Confirm 2 picked');
  await text('Scan the label on each item');
  await scan('SOCKS', 'Right item'); // no labels are known here, so the product is enough
  expect(quantity()).toBe('0');
});

it('starts with the product where stock has no bin (B1)', async () => {
  lines = [line(1, 'WH-7-ROOT', 'Wool Socks', 2, { location_scan_required: false })];
  await start();
  await heading('Wool Socks');
  await text('Take 2');
  expect(screen.queryByText(/WH-7-ROOT/)).toBeNull();
});

it('says what is wrong with a wrong bin, product or code, and sends nothing (B2)', async () => {
  await start(); await heading('C-12');
  await scan('D-01', 'That’s not C-12');
  await scan('LOC-C-12', 'Bin C-12');
  await scan('MUG', 'Wrong item');
  await scan('NOPE', 'Code not recognised');
  expect(sent).toHaveLength(0);
});

it('records what was found when some are missing, after one check (R5)', async () => {
  await atSocks();
  await scan('SOCKS', 'Right item');
  await tap('One more');
  await tap('Confirm 1 of 2 picked');
  await text('Look in C-12 once more.');
  await tap('Keep looking');
  await waitFor(() => expect(screen.queryByText('Look in C-12 once more.')).toBeNull());
  expect(sent).toHaveLength(0);
  await tap('Confirm 1 of 2 picked');
  await tap('Report 1 missing');
  await text('Picked 1, reported 1');
  expect(sent).toEqual([expect.objectContaining({ exception_type: 'short_pick', stage: 'pick', quantity_required: 2, quantity_found: 1, scanned_product_value: 'SOCKS' })]);
  await heading('D-01');
});

it.each([['Item not found', 'item_missing'], ['Item damaged', 'product_defect'], ['Packaging damaged', 'packaging_defect'], ['Wrong item in the bin', 'wrong_item']])(
  'reports “%s” with nothing picked', async (label, exception_type) => {
    await atSocks();
    await tap('Report problem');
    await tap(label);
    await text('Reported');
    expect(sent).toEqual([expect.objectContaining({ exception_type, quantity_required: 2, quantity_found: 0 })]);
  });

it('offers only the report for a bin that cannot be picked from', async () => {
  lines[0].location_pickable = false;
  await start();
  await heading('C-12 can’t be picked from');
  expect(screen.queryByLabelText('Type a code')).toBeNull();
  await tap('Report problem'); await tap('Item not found');
  await heading('D-01');
});

it.each(['before', 'after'] as const)('blocks everything while a save is unknown (answer lost %s saving), and never saves twice (B3)', async when => {
  await atSocks();
  await scan('SOCKS', 'Right item');
  await tap('One more'); await tap('One more');
  lose = { when, of: 'save', times: 1 };
  await tap('Confirm 2 picked');
  if (when === 'before') {
    // Asked again by itself, but sent again only by the worker.
    await text('Your last save isn’t confirmed');
    expect(sent).toHaveLength(1);
    expect(screen.queryByText('Picked 2')).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirm|Finish|Report/ })).toBeNull();
    expect(screen.getByLabelText('One less')).toBeDisabled();
    await type('SOCKS');
    await tap('Try again');
    await text('Picked 2');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  } else {
    // The server is asked, and says that it was saved.
    await text('Picked 2');
    await heading('D-01');
    expect(sent).toHaveLength(1);
  }
  expect(results.size).toBe(1);
});

it('points to support when trying again keeps failing, and keeps the save', async () => {
  await atSocks();
  await scan('SOCKS', 'Right item'); await tap('One more'); await tap('One more');
  http.onPost('/wms/pick/scan').reply(500, {});
  await tap('Confirm 2 picked');
  await text('Your last save isn’t confirmed');
  expect(screen.queryByText(/contact@laSyncro\.com/)).toBeNull();
  await tap('Try again'); await tap('Try again');
  await text(/contact@laSyncro\.com/);
  expect(Object.keys(localStorage).some(k => k.startsWith('sf:pick-pending:v1:'))).toBe(true);
});

it('sends nothing, and points to support, when this phone cannot keep the save', async () => {
  await atSocks();
  await scan('SOCKS', 'Right item'); await tap('One more'); await tap('One more');
  (navigator as any).locks.request = async (_k: string, a: any, b: any) => (b ?? a)(null);
  await tap('Confirm 2 picked');
  await text(/contact@laSyncro\.com/);
  await button('Try again');
  expect(sent).toHaveLength(0);
});

it('continues at the first remaining item after a reload (B4)', async () => {
  const view = await atSocks();
  await scan('SOCKS', 'Right item'); await tap('One more'); await tap('One more'); await tap('Confirm 2 picked'); await heading('D-01');
  view.unmount();
  window.history.pushState(null, '', `/phone/tasks/pick/${TASK}`); capturePhoneCode();
  render(<PhoneApp workflows={{ pick: PhonePickPage }} />);
  await tap('Start picking');
  await heading('D-01');
  expect(sent).toHaveLength(1);
});

it('asks for the items of taken-over work first', async () => {
  custody = 4;
  await start();
  await heading('Do you have these items?');
  await text('4 units already picked');
  expect(screen.queryByLabelText('Type a code')).toBeNull();
  await tap('I have them');
  await heading('C-12');
});

it.each([
  ['moved', [409, { error: 'PHONE_TASK_MOVED' }], 'This task moved to the computer'],
  ['reassigned', [409, { error: 'Not yours', code: 'PICK_OWNERSHIP_REVOKED' }], 'This task moved to the computer'],
  ['cancelled', null, 'This task was cancelled'],
] as const)('leaves a %s pick with the known screen (B5)', async (_what, answer, title) => {
  await atSocks();
  await scan('SOCKS', 'Right item'); await tap('One more'); await tap('One more');
  if (answer) gone = answer as any; else state = 'cancelled';
  await tap('Confirm 2 picked');
  await heading(title);
  expect(results.size).toBe(0);
});

it('ends finished when only the finish answer was lost (R9)', async () => {
  lines = [lines[1]];
  await start(); await heading('D-01'); await scan('D-01', 'Bin D-01'); await type('MUG');
  lose = { when: 'after', of: 'finish', times: 1 };
  await tap('Finish picking');
  await heading('Picking done');
});

it('lights only this bin on the map, and the product after it (B6)', async () => {
  await start(); await heading('C-12');
  await screen.findByLabelText('Map of C-12', undefined, slow);
  expect(document.querySelectorAll('[data-destination-tone]')).toHaveLength(1);
  expect(document.querySelector('[data-destination-tone]')).toHaveAttribute('data-destination-tone', 'suggested');
  await type('LOC-C-12');
  await waitFor(() => expect(document.querySelector('[data-destination-tone]')).toHaveAttribute('data-destination-tone', 'confirmed'));
  await screen.findByRole('img', { name: 'Product image unavailable' }, slow);
  expect(screen.queryByLabelText('Map of C-12')).toBeNull();
});

it.each([['no map', [403, { error: 'no' }]], ['a bin that is not on it', [200, { locations: [place('D-01')] }]]])(
  'picks with %s, showing the bin code instead (B6)', async (_what, answer) => {
    grid = answer as any;
    await start(); await heading('C-12');
    expect(within(await screen.findByTestId('phone-visual-code')).getByText('C-12')).toBeInTheDocument();
    await scan('LOC-C-12', 'Bin C-12');
    await heading('Wool Socks');
  });

it('asks before leaving a number that is not saved', async () => {
  await atSocks();
  await scan('SOCKS', 'Right item'); await tap('One more');
  await tap('Exit');
  await heading(/Leave without/);
  await tap('Keep picking');
  expect(quantity()).toBe('1');
});

it('is the released Pick screen (R10)', () => expect(PHONE_WORKFLOWS.pick).toBe(PhonePickPage));
