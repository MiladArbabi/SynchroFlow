/**
 * GH-1392 M3.2b — counting on the phone, through the real app. Only HTTP is replaced: the mock server keeps receipts and
 * saves each operation at most once, as the real one does.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MockAdapter from 'axios-mock-adapter';
import { phoneHttp } from '../../../../apps/frontend/src/phone/phoneApi';
import { capturePhoneCode } from '../../../../apps/frontend/src/phone/phoneLinkSecret';
import PhoneApp from '../../../../apps/frontend/src/phone/PhoneApp';
import { PhoneCountPage } from '../../../../apps/frontend/src/phone/PhoneCountPage';
import { PHONE_WORKFLOWS } from '../../../../apps/frontend/src/phone/phoneWorkflows';
import { openingScanErrorCopy } from '../../../../modules/wms/src/ui/components/OpeningIdentityScanStep';

jest.setTimeout(30_000);
const TASK = '22222222-2222-4222-8222-222222222222';
const GEN = '33333333-3333-4333-8333-333333333333';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const line = (n: number, bin: string, name: string, over = {}) => ({ recount_line_id: id(n), lasyncro_variant_id: id(n + 3), location_code: bin,
  product_title: name, variant_title: 'Default Title', sku: `S${n}`, counted_at: null, counted_quantity: null, skipped_at: null, ...over });
const slow = { timeout: 6000 };
const HAT = id(9);

let http: MockAdapter;
let lines: any[];
let receipts: Map<string, any>;
let applied: Array<{ action: string; body: any }>;
let lose: 'before' | 'after' | null;
let over: { reason?: string } | null;
let scope: object;
const codes: Record<string, [string, string]> = {};
const later = () => new Date(Date.now() + 3e6).toISOString();
const body = (c: any) => JSON.parse(c.data ?? '{}');
const lost = (config: any) => Promise.reject(Object.assign(new Error('Network Error'), { isAxiosError: true, config }));

/** Saves one operation, or answers it again. `lose` drops the request before, or the answer after, saving. */
const operation = (action: string, apply: (b: any, url: string) => [any, any]) => (config: any): any => {
  if (over) return [401, { error: 'PHONE_SESSION_ENDED' }];
  if (lose === 'before') { lose = null; return lost(config); }
  const b = body(config);
  if (!receipts.has(b.operation_id)) {
    const [payload, result] = apply(b, config.url);
    applied.push({ action, body: b });
    receipts.set(b.operation_id, { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: b.operation_id, result,
      request: { operation_id: b.operation_id, task_id: TASK, action, claim_generation: GEN, payload } });
    if (action === 'finish' && (scope as any).type === 'task') over = { reason: 'task_completed' };
  }
  if (lose === 'after') { lose = null; return lost(config); }
  return [200, receipts.get(b.operation_id).result];
};
const lineIn = (url: string) => url.split('/lines/')[1].split('/')[0];

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: string, a: any, b: any) => (b ?? a)({}) } });
  receipts = new Map(); applied = []; lose = null; over = null; scope = { type: 'all' };
  lines = [line(1, 'C-12', 'Wool Socks'), line(2, 'C-12', 'Camp Mug'), line(3, 'D-01', 'Trail Bottle')];
  Object.assign(codes, { SOCKS: [id(4), 'barcode'], MUG: [id(5), 'barcode'], BOTTLE: [id(6), 'barcode'], 'LSU-A': [id(4), 'unit_barcode'], 'LSU-B': [id(4), 'unit_barcode'] });
  http = new MockAdapter(phoneHttp);
  const guard = (answer: (c: any) => any) => (c: any) => over ? [401, { error: 'PHONE_SESSION_ENDED' }] : answer(c);
  http.onPost('/phone/codes/preview').reply(200, { worker: { firstName: 'Sam' }, scope, proof: 'none' });
  http.onPost('/phone/sessions/start').reply(201, { accessToken: 'a' });
  http.onPost('/phone/sessions/refresh').reply(() => over ? [401, { error: 'PHONE_SESSION_ENDED', ...over }] : [200, { accessToken: 'a' }]);
  http.onGet('/phone/session').reply(guard(() => [200, { id: 's1', shopId: 7, worker: { id: 9, firstName: 'Sam' }, scope, endsAt: later(), idleEndsAt: later() }]));
  http.onPost('/phone/session/activity').reply(200, { recorded: true });
  http.onGet('/wms/batches').reply(200, { batches: [] });
  http.onGet('/wms/recount-tasks').reply(guard(() => [200, { tasks: [{ recount_task_id: TASK, label: 'CNT-7', line_count: 3, scope_location_code: null, claimed_by: 9 }] }]));
  http.onPost('/phone/tasks/activate').reply(200, { claimGeneration: GEN });
  http.onGet(`/wms/recount-tasks/${TASK}/lines`).reply(guard(() => [200, { lines }]));
  http.onPost('/wms/barcode/resolve').reply(config => {
    const { scanned_value, purpose, recount_task_id } = body(config);
    expect(recount_task_id).toBe(TASK);
    if (purpose === 'unexpected_item' && scanned_value === 'HAT') return [200, { lasyncro_variant_id: HAT, resolution_method: 'barcode', product_title: 'Sun Hat', variant_title: 'Default Title' }];
    const hit = codes[scanned_value];
    return hit ? [200, { lasyncro_variant_id: hit[0], resolution_method: hit[1] }] : [404, { error: 'No variant found for scanned value' }];
  });
  http.onPost(/\/lines\/[^/]+\/count$/).reply(operation('count', (b, url) => {
    const saved = lines.find(l => l.recount_line_id === lineIn(url));
    expect(!!saved.counted_at).toBe(b.correction === true);
    const replacement = b.correction ? { replacement_line_id: crypto.randomUUID() } : {};
    Object.assign(saved, { counted_at: later(), counted_quantity: b.counted_quantity }, b.correction && { recount_line_id: replacement.replacement_line_id });
    return [{ line_id: lineIn(url), counted_quantity: b.counted_quantity, count_method: b.count_method, scan_count: b.scan_count ?? null, ...(b.correction && { correction: true }) },
      { recount_line_id: lineIn(url), ...replacement, recorded: true }];
  }));
  http.onPost(/\/lines\/[^/]+\/skip$/).reply(operation('skip', (b, url) => {
    lines.find(l => l.recount_line_id === lineIn(url)).skipped_at = later();
    return [{ line_id: lineIn(url), skip_reason: b.skip_reason, notes: b.notes ?? null }, { recount_line_id: lineIn(url), skip_reason: b.skip_reason }];
  }));
  http.onPost(/\/findings$/).reply(operation('finding', b => {
    const payload = { line_id: null, client_event_id: b.client_event_id, lasyncro_variant_id: b.lasyncro_variant_id, location_code: b.location_code,
      finding_type: b.finding_type, quantity: b.quantity, notes: null };
    const { client_event_id: _e, line_id, ...rest } = payload;
    return [payload, { ...rest, recount_finding_id: id(8), recount_task_id: TASK, recount_line_id: line_id, reported_by: 9, reported_at: later() }];
  }));
  http.onPost(/\/close$/).reply(operation('finish', () => [{}, { finished: true }]));
  http.onGet(/\/operations\/[^/]+$/).reply(guard(c => { const op = c.url.split('/').pop(); return [200, receipts.get(op) ?? { status: 'unresolved', operation_identity: op }]; }));
  http.onPost(/\/resolve$/).reply(config => {
    const r = body(config);
    if (!receipts.has(r.operation_id)) receipts.set(r.operation_id, { status: 'not_committed', shop_id: 7, operator_id: 9, operation_identity: r.operation_id, request: r });
    return [200, receipts.get(r.operation_id)];
  });
});
afterEach(() => { cleanup(); http.restore(); delete (navigator as any).locks; });

const button = (name: string | RegExp) => screen.findByRole('button', { name }, slow);
const tap = async (name: string | RegExp) => { const b = await button(name); await waitFor(() => expect(b).toBeEnabled()); fireEvent.click(b); };
const heading = (name: string | RegExp) => screen.findByRole('heading', { name }, slow);
const type = async (value: string) => {
  const field = await screen.findByLabelText('Type a code');
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};
const scan = async (value: string, says: string | RegExp) => { await type(value); await screen.findByText(says, undefined, slow); };
async function start() {
  window.history.pushState(null, '', `/phone#${'c0de'.padEnd(43, 'A')}`); capturePhoneCode();
  const view = render(<PhoneApp workflows={{ count: PhoneCountPage }} />);
  await tap('Start');
  if ((scope as any).type === 'all') await tap(/count task/i);
  await tap('Start counting');
  return view;
}
const reload = async (view: { unmount: () => void }) => {
  view.unmount();
  window.history.pushState(null, '', `/phone/tasks/count/${TASK}`); capturePhoneCode();
  render(<PhoneApp workflows={{ count: PhoneCountPage }} />);
  await tap('Start counting');
};
const atSocks = async () => { const view = await start(); await heading('C-12'); await type('LOC-C-12'); await heading('Scan a product'); return view; };
const sent = (action: string) => applied.filter(a => a.action === action).map(a => a.body);

it('counts a whole Count on the phone, one product at a time, and finishes it (PC-1)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  await scan('SOCKS', '2 counted');
  await tap('Save count of 2');
  await screen.findByText('Saved');
  expect(sent('count')).toEqual([expect.objectContaining({ counted_quantity: 2, count_method: 'unit_scan', scan_count: 2, claim_generation: GEN })]);
  await scan('MUG', '1 counted');
  await tap('One more');
  await tap('Save count of 2');
  await heading('D-01');
  await type('D-01');
  await scan('BOTTLE', '1 counted');
  await tap('Save count of 1');
  await tap('Finish count');
  await heading('Count finished');
  expect(sent('count').map(b => [b.counted_quantity, b.count_method])).toEqual([[2, 'unit_scan'], [2, 'bin_quantity'], [1, 'unit_scan']]);
  expect(sent('finish')).toHaveLength(1);
});

it('the wrong bin is refused; nothing can be counted before the bin is scanned (PC-2)', async () => {
  await start();
  await scan('B-99', 'That’s not C-12');
  expect(screen.queryByRole('button', { name: /Save count/ })).toBeNull();
  await type('SOCKS');
  await waitFor(() => expect(http.history.post.filter(r => r.url === '/wms/barcode/resolve')).toHaveLength(0));
});

it('the same unit label counts once; the same product barcode counts again (PC-3)', async () => {
  await atSocks();
  await scan('LSU-A', '1 counted');
  await scan('LSU-A', 'Already scanned');
  await scan('LSU-B', '2 counted');
  await scan('SOCKS', '3 counted');
  expect(await button('Save count of 3')).toBeEnabled();
});

it('a number can be typed, and none is a count of zero (PC-4)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  await tap('Type a number');
  const field = await screen.findByLabelText('Quantity counted');
  fireEvent.change(field, { target: { value: '1.5' } });
  expect(await button('Use this number')).toBeDisabled();
  fireEvent.change(field, { target: { value: '140' } });
  await tap('Use this number');
  await tap('Save count of 140');
  await heading('Scan a product');
  await tap('Choose a product');
  await tap(/Camp Mug/);
  await tap('None here');
  await tap('Save count of 0');
  await heading('D-01');
  expect(sent('count').map(b => [b.counted_quantity, b.count_method])).toEqual([[140, 'bin_quantity'], [0, 'bin_quantity']]);
});

it('a product or a whole bin that can’t be counted is skipped with a reason (PC-5)', async () => {
  await atSocks();
  await tap('Choose a product');
  await tap(/Wool Socks/);
  await tap('Can’t count');
  await tap('Stock is moving');
  await screen.findByText('Skipped');
  await tap('Choose a product');
  await tap(/Camp Mug/);
  await tap('Can’t count');
  await tap('Other');
  expect(await button('Skip')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'Box is sealed' } });
  await tap('Skip');
  await heading('D-01');
  await tap('Can’t count this bin');
  await tap('Cannot find bin');
  await button('Finish count');
  expect(sent('skip').map(b => [b.skip_reason, b.notes])).toEqual([['stock_in_motion', undefined], ['other', 'Box is sealed'], ['bin_not_found', undefined]]);
});

it('another product is not mixed into an unsaved count (PC-6)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  await scan('MUG', 'Save this count first');
  expect(await button('Save count of 1')).toBeEnabled();
  expect(applied).toEqual([]);
});

it('an unexpected product is named only when the worker reports it (PC-7)', async () => {
  await atSocks();
  await scan('HAT', 'Not expected in C-12');
  expect(screen.queryByText(/Sun Hat/)).toBeNull();
  await tap('Report this item');
  const sheet = await screen.findByRole('dialog');
  expect(within(sheet).getByText(/Sun Hat/)).toBeInTheDocument();
  await tap('One more');
  await tap('Report 2');
  await screen.findByText('Reported');
  expect(sent('finding')).toEqual([expect.objectContaining({ lasyncro_variant_id: HAT, location_code: 'C-12', finding_type: 'unexpected_item', quantity: 2 })]);
  expect(sent('finding')[0]).not.toHaveProperty('recount_line_id');
  await scan('NOPE', 'Not expected in C-12');
  await tap('Report this item');
  await screen.findByText('Code not recognised');
  expect(sent('finding')).toHaveLength(1);
});

it('a product of this Count found in the wrong bin is reported by its name (PC-7b)', async () => {
  await atSocks();
  await scan('BOTTLE', 'Not expected in C-12');
  await tap('Report this item');
  expect(within(await screen.findByRole('dialog')).getByText(/Trail Bottle in C-12/)).toBeInTheDocument();
  await tap('Report 1');
  await screen.findByText('Reported');
  expect(sent('finding')).toEqual([expect.objectContaining({ lasyncro_variant_id: id(6), location_code: 'C-12', quantity: 1 })]);
});

it('a lost answer is settled by asking: saved once when it arrived, kept to save again when it did not (PC-8)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  lose = 'after';
  await tap('Save count of 1');
  await tap('Try again');
  await screen.findByText('Saved', undefined, slow);
  await scan('MUG', '1 counted');
  lose = 'before';
  await tap('Save count of 1');
  await tap('Try again');
  await screen.findByText('Not saved', undefined, slow);
  await tap('Save count of 1');
  await heading('D-01');
  expect(sent('count').map(b => b.counted_quantity)).toEqual([1, 1]);
  expect(new Set(sent('count').map(b => b.operation_id)).size).toBe(2);
});

it('a reload keeps the unsaved number and settles a lost save (PC-9)', async () => {
  let view: any = await atSocks();
  await scan('LSU-A', '1 counted');
  await reload(view);
  await button('Save count of 1');
  await scan('LSU-A', 'Already scanned');
  lose = 'after';
  await tap('Save count of 1');
  await screen.findByText('Paused, no connection', undefined, slow);
  cleanup();
  await reload({ unmount: () => undefined });
  await heading('C-12');
  expect(sent('count')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Save count of/ })).toBeNull();
});

it('leaving with an unsaved number warns first; without one it does not (PC-10)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  await tap('Exit');
  await heading('Leave without saving?');
  await tap('Keep counting');
  await tap('Exit');
  await tap('Leave');
  await tap('Start counting');
  await tap('Save count of 1');
  await screen.findByText('Saved');
  await tap('Exit');
  await button('Start counting');
});

it('only unit labels send the worker to the computer, after every count is saved (PC-11)', async () => {
  lines = [line(1, 'C-12', 'Wool Socks', { capture_required: true, scanned_units: 0, identity_sealed: false })];
  await atSocks();
  await scan('LSU-A', '1 counted');
  await tap('Save count of 1');
  await heading('Continue on the computer');
  expect(screen.getByText(/Wool Socks/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Finish count' })).toBeNull();
  expect(sent('finish')).toEqual([]);
});

it('a one-task session ends with its Count, and nothing stays pending on the phone (PC-12)', async () => {
  scope = { type: 'task', taskType: 'count', taskId: TASK };
  http.onPost('/phone/codes/preview').reply(200, { worker: { firstName: 'Sam' }, scope, proof: 'none' });
  lines = [line(1, 'C-12', 'Wool Socks', { counted_at: later() })];
  await start();
  await tap('Finish count');
  await heading('This task is done');
  await waitFor(() => expect(Object.keys(localStorage).filter(k => k.startsWith('sf:recount-pending'))).toEqual([]));
  expect(sent('finish')).toHaveLength(1);
});

it('an operation whose Count has since changed hands never blocks the next Count (PC-13)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  lose = 'before';
  await tap('Save count of 1');
  http.onPost(/\/resolve$/).reply(409, { error: 'RECOUNT_STALE_CLAIM_GENERATION', code: 'RECOUNT_STALE_CLAIM_GENERATION' });
  await tap('Try again');
  await screen.findByText('Not saved', undefined, slow);
  await tap('Save count of 1');
  await screen.findByText('Saved');
  expect(sent('count')).toHaveLength(1);
});

it('taken back on the computer: the phone stops and says so (PC-14)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  http.onPost(/\/lines\/[^/]+\/count$/).reply(409, { error: 'PHONE_TASK_NOT_ACTIVE', code: 'PHONE_TASK_NOT_ACTIVE' });
  await tap('Save count of 1');
  await heading('This task moved to the computer');
  expect(applied).toEqual([]);
});

it('never shows a recorded quantity, even if one were sent (PC-15)', async () => {
  lines = lines.map(l => ({ ...l, expected_quantity: 7731, variance: 7732, window_delta: 7733, on_hand_quantity: 7734 }));
  await atSocks();
  await scan('SOCKS', '1 counted');
  await tap('Save count of 1');
  await screen.findByText('Saved');
  expect(document.body.textContent).not.toMatch(/773\d|expected quantity|recorded/i);
});

it('is the released Count screen, and the computer explains a Count that is on a phone (PC-16)', () => {
  expect(PHONE_WORKFLOWS.count).toBe(PhoneCountPage);
  expect(openingScanErrorCopy({ response: { data: { code: 'TASK_ON_PHONE' } } })).toBe('This count is on a phone. Choose “Continue here” to scan the labels.');
  act(() => undefined);
});

const counted = (n: number, bin: string, name: string, quantity: number) => line(n, bin, name, { counted_at: later(), counted_quantity: quantity });

it('a saved count is corrected by scanning the product again; the new number replaces it (PC-17)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  await tap('Save count of 1');
  await scan('SOCKS', 'Already counted');
  await tap('Correct this count');
  await heading('Wool Socks');
  expect(screen.getByText('Saved count: 1')).toBeInTheDocument();
  await scan('SOCKS', '1 counted');
  await scan('SOCKS', '2 counted');
  await tap('Save count of 2');
  await heading('Scan a product');
  expect(sent('count').map(b => [b.counted_quantity, b.correction])).toEqual([[1, undefined], [2, true]]);
  expect(lines[0].counted_quantity).toBe(2);
});

it('before finishing, any saved count can be corrected at its bin, more than once, or kept (PC-18)', async () => {
  lines = [counted(1, 'C-12', 'Wool Socks', 3), counted(2, 'D-01', 'Camp Mug', 5), line(3, 'D-01', 'Trail Bottle', { skipped_at: later() })];
  await start();
  await tap('Correct a count');
  expect(within(await screen.findByRole('dialog')).queryByText(/Trail Bottle/)).toBeNull();
  await tap(/Wool Socks/);
  await heading('C-12');
  await type('C-12');
  await tap('Type a number');
  fireEvent.change(await screen.findByLabelText('Quantity counted'), { target: { value: '7' } });
  await tap('Use this number');
  await tap('Save count of 7');
  await button('Finish count');
  await tap('Correct a count');
  await tap(/Wool Socks/);
  await type('C-12');
  await screen.findByText('Saved count: 7');
  await tap('None here');
  await tap('Save count of 0');
  await button('Finish count');
  await tap('Correct a count');
  await tap(/Camp Mug/);
  await tap('Keep saved count');
  await tap('Finish count');
  await heading('Count finished');
  expect(sent('count').map(b => [b.counted_quantity, b.correction])).toEqual([[7, true], [0, true]]);
  expect(lines.map(l => l.counted_quantity)).toEqual([0, 5, null]);
});

it('a correction with a lost answer is settled once, also after a reload (PC-19)', async () => {
  lines = [counted(1, 'C-12', 'Wool Socks', 3)];
  const view = await start();
  await tap('Correct a count');
  await tap(/Wool Socks/);
  await type('C-12');
  await tap('One more');
  await reload(view);
  lose = 'before';
  await tap('Save count of 1');
  await tap('Try again');
  await screen.findByText('Not saved', undefined, slow);
  lose = 'after';
  await tap('Save count of 1');
  await tap('Try again');
  await button('Finish count');
  expect(sent('count').map(b => [b.counted_quantity, b.correction])).toEqual([[1, true]]);
});

it('a count that can no longer be corrected says so and stays as it was (PC-20)', async () => {
  lines = [counted(1, 'C-12', 'Wool Socks', 3), counted(2, 'C-12', 'Camp Mug', 4), { ...counted(3, 'D-01', 'Trail Bottle', 1), identity_sealed: true, capture_required: true }];
  await start();
  await tap('Correct a count');
  expect(within(await screen.findByRole('dialog')).queryByText(/Trail Bottle/)).toBeNull();
  await tap(/Wool Socks/);
  await type('C-12');
  await tap('One more');
  http.onPost(/\/lines\/[^/]+\/count$/).reply(409, { error: 'RECOUNT_CORRECTION_HAS_FINDINGS', code: 'RECOUNT_CORRECTION_HAS_FINDINGS' });
  await tap('Save count of 1');
  await screen.findByText('This count can’t be changed here', undefined, slow);
  await button('Finish count');
  expect(applied).toEqual([]);
});

const CLAIMS = /What you confirmed is saved|Everything you confirmed is saved|Nothing is waiting/;

it('while a save is unresolved the pause notice says so, and never that it is saved (PC-21)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  lose = 'after';
  await tap('Save count of 1');
  await screen.findByText('Paused, no connection', undefined, slow);
  expect(screen.getByText('Your last save isn’t confirmed yet. Try again to check it.')).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(CLAIMS);
  await tap('Try again');
  await screen.findByText('Saved', undefined, slow);
  act(() => { window.dispatchEvent(new Event('offline')); });
  expect(await screen.findByText('What you confirmed is saved. Nothing is waiting to send.')).toBeInTheDocument();
});

it('when the session ends with a save unresolved, it is not called saved (PC-22)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  lose = 'before';
  await tap('Save count of 1');
  await screen.findByText('Paused, no connection', undefined, slow);
  over = { reason: 'ended' };
  await tap('Try again');
  await heading('Your phone session ended');
  await screen.findByText(/Your last save isn’t confirmed\./, undefined, slow);
  expect(document.body.textContent).not.toMatch(CLAIMS);
});

it('when the task moves with a save unresolved, the computer is where to check it (PC-23)', async () => {
  await atSocks();
  await scan('SOCKS', '1 counted');
  http.onPost(/\/lines\/[^/]+\/count$/).reply(409, { error: 'PHONE_TASK_NOT_ACTIVE', code: 'PHONE_TASK_NOT_ACTIVE' });
  await tap('Save count of 1');
  await heading('This task moved to the computer');
  expect(screen.getByText(/Your last save isn’t confirmed\./)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(CLAIMS);
});

it('an unresolved save of another Count is pointed out before it is let go (PC-24)', async () => {
  const other = '44444444-4444-4444-8444-444444444444';
  localStorage.setItem('sf:recount-pending:v1:7:9', JSON.stringify({ version: 1, shopId: 7, userId: 9, request: { operation_id: id(7), task_id: other, action: 'count',
    claim_generation: GEN, payload: { line_id: id(1), counted_quantity: 2, count_method: 'bin_quantity', scan_count: null } } }));
  http.onGet(/\/operations\/[^/]+$/).reply(403, { error: 'PHONE_ROUTE_FORBIDDEN' });
  await start();
  await screen.findByText('Check your last Count', undefined, slow);
  await heading('C-12');
});

it('the bin is confirmed by its full address or override; any other value is refused, without a lookup phones may not use (Release D slice 1)', async () => {
  lines.forEach(l => { l.location_scans = l.location_code === 'C-12' ? ['C-12', 'c12 label', 'A-01-C-12'] : [l.location_code]; });
  await start(); await heading('C-12');
  await scan('A-01-B-99', 'That’s not C-12');
  await type('A-01-C-12');
  await heading('Scan a product');
  expect(http.history.post.filter(r => r.url === '/wms/location/resolve')).toHaveLength(0);
});

it('a code that another bin also answers to confirms nothing (Release D slice 1)', async () => {
  lines.forEach(l => { l.location_scans = l.location_code === 'C-12' ? ['A-01-C-12'] : [l.location_code]; });
  await start(); await heading('C-12');
  await scan('C-12', 'That’s not C-12');
  await type('A-01-C-12');
  await heading('Scan a product');
});

// Certification correction B2: the server's list decides alone when it is present.
const named = (scans?: string[]) => lines.forEach(l => { if (l.location_code === 'C-12' && scans) l.location_scans = scans; });

it.each(['c-12', 'LOC-C-12', 'loc-c-12', 'C12 LABEL', 'a-01-c-12'])('with a list, %s is not an exact match and is refused', async (value) => {
  named(['C-12', 'c12 label', 'A-01-C-12']);
  await start(); await heading('C-12');
  await scan(value, 'That’s not C-12');
  expect(screen.queryByRole('heading', { name: 'Scan a product' })).toBeNull();
});

it.each(['C-12', 'c12 label', 'aisle-a-C-12'])('with a list, the exact value %s confirms the bin', async (value) => {
  named(['C-12', 'c12 label', 'aisle-a-C-12']);
  await start(); await heading('C-12');
  await type(value);
  await heading('Scan a product');
});

it('an empty list confirms nothing, not even the code', async () => {
  named([]);
  await start(); await heading('C-12');
  await scan('C-12', 'That’s not C-12');
  await scan('LOC-C-12', 'That’s not C-12');
  expect(screen.queryByRole('heading', { name: 'Scan a product' })).toBeNull();
});

it('an ambiguous code left out of the list is refused in every spelling', async () => {
  named(['A-01-C-12']);
  await start(); await heading('C-12');
  for (const value of ['C-12', 'c-12', 'LOC-C-12']) await scan(value, 'That’s not C-12');
  expect(screen.queryByRole('heading', { name: 'Scan a product' })).toBeNull();
});

it('without a list, from an older server, only the code itself is known and an address is refused', async () => {
  named();
  await start(); await heading('C-12');
  await scan('A-01-C-12', 'That’s not C-12');
  await type('C-12');
  await heading('Scan a product');
});
