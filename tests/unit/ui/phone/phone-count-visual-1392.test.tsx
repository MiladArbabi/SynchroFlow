/**
 * GH-1392 M3.3c — what Count shows: the bin on the warehouse map, then the product. Display only: how a Count works is
 * pinned by phone-count-page-1392.test.tsx, which this change leaves as it was.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MockAdapter from 'axios-mock-adapter';
import { phoneHttp } from '../../../../apps/frontend/src/phone/phoneApi';
import { capturePhoneCode } from '../../../../apps/frontend/src/phone/phoneLinkSecret';
import PhoneApp from '../../../../apps/frontend/src/phone/PhoneApp';
import { PhoneCountPage } from '../../../../apps/frontend/src/phone/PhoneCountPage';

jest.setTimeout(30_000);
const TASK = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const slow = { timeout: 6000 };
/** The number the system has on record. It may never reach the worker's screen. */
const RECORDED = 731;
const line = (n: number, bin: string, name: string, over = {}) => ({ recount_line_id: id(n), lasyncro_variant_id: id(n + 3), location_code: bin,
  product_title: name, variant_title: 'Rust, 40–43', sku: `S${n}`, image_url: null, counted_at: null, counted_quantity: null, skipped_at: null,
  expected_quantity: RECORDED, on_hand_quantity: RECORDED, ...over });
const place = (code: string, position_x: number) => ({ location_code: code, type: 'bin', parent_location_code: null, active: true, position_x, position_y: 2,
  width: 1, depth: 1, orientation: 0, rack_levels: 1, rack_level: null, zone_type: 'pick' });

let http: MockAdapter;
let lines: any[];
let grid: [number, any];
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: string, a: any, b: any) => (b ?? a)({}) } });
  const later = new Date(Date.now() + 3e6).toISOString(), scope = { type: 'all' };
  lines = [line(1, 'C-12', 'Wool Socks', { image_url: 'https://img.test/socks.png' }), line(3, 'D-01', 'Trail Bottle')];
  grid = [200, { locations: [place('C-12', 2), place('D-01', 5)] }];
  http = new MockAdapter(phoneHttp);
  http.onPost('/phone/codes/preview').reply(200, { worker: { firstName: 'Sam' }, scope, proof: 'none' });
  http.onPost('/phone/sessions/start').reply(201, { accessToken: 'a' });
  http.onPost('/phone/sessions/refresh').reply(200, { accessToken: 'a' });
  http.onGet('/phone/session').reply(200, { id: 's1', shopId: 7, worker: { id: 9, firstName: 'Sam' }, scope, endsAt: later, idleEndsAt: later });
  http.onPost('/phone/session/activity').reply(200, { recorded: true });
  http.onGet('/wms/batches').reply(200, { batches: [] });
  http.onGet('/wms/recount-tasks').reply(200, { tasks: [{ recount_task_id: TASK, label: 'CNT-7', line_count: 2, scope_location_code: null, claimed_by: 9 }] });
  http.onPost('/phone/tasks/activate').reply(200, { claimGeneration: id(8) });
  http.onGet(`/wms/recount-tasks/${TASK}/lines`).reply(() => [200, { lines }]);
  http.onGet('/floor-planning/grid').reply(() => grid as any);
  http.onPost('/wms/barcode/resolve').reply(200, { lasyncro_variant_id: id(4), resolution_method: 'barcode' });
});
afterEach(() => { cleanup(); http.restore(); delete (navigator as any).locks; });

const tap = async (name: string | RegExp) => {
  const button = await screen.findByRole('button', { name }, slow);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};
const type = async (value: string) => {
  const field = await screen.findByLabelText('Type a code');
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};
const heading = (name: string) => screen.findByRole('heading', { name }, slow);
const tones = () => [...document.querySelectorAll('[data-destination-tone]')].map(bin => bin.getAttribute('data-destination-tone'));
const start = async () => {
  window.history.pushState(null, '', `/phone#${'c0de'.padEnd(43, 'A')}`); capturePhoneCode();
  render(<PhoneApp workflows={{ count: PhoneCountPage }} />);
  await tap('Start'); await tap(/count task/i); await tap('Start counting');
  await heading('C-12');
};

it('lights only the current bin, confirmed once it is scanned, then shows the product', async () => {
  await start();
  await screen.findByLabelText('Map of C-12', undefined, slow);
  expect(tones()).toEqual(['suggested']);
  await type('LOC-C-12');
  await heading('Scan a product');
  expect(tones()).toEqual(['confirmed']);
  await type('SOCKS');
  await heading('Wool Socks');
  expect(screen.getByRole('img', { name: 'Wool Socks, Rust, 40–43' })).toHaveAttribute('src', 'https://img.test/socks.png');
  expect(screen.queryByLabelText(/^Map of/)).toBeNull();
});

it('never shows a recorded or asked quantity', async () => {
  await start();
  const never = () => { expect(document.body.textContent).not.toContain(String(RECORDED)); expect(document.body.textContent).not.toMatch(/×/); };
  never();
  await type('C-12'); await heading('Scan a product'); never();
  await tap('Choose a product'); never();
  await tap(/Wool Socks/); await heading('Wool Socks'); never();
  expect(screen.getByLabelText('Quantity')).toHaveTextContent('–');
});

it('starts a number at none, has no upper limit, and keeps zero as a count', async () => {
  await start();
  await type('C-12'); await tap('Choose a product'); await tap(/Wool Socks/);
  expect(await screen.findByRole('button', { name: 'One less' })).toBeDisabled();
  await tap('None here');
  expect(screen.getByLabelText('Quantity')).toHaveTextContent('0');
  await tap('Type a number');
  fireEvent.change(await screen.findByLabelText('Quantity counted'), { target: { value: '999999' } });
  await tap('Use this number');
  await tap('One more');
  expect(screen.getByLabelText('Quantity')).toHaveTextContent('1000000');
});

it.each([['no map', [403, { error: 'no' }]], ['a bin that is not on it', [200, { locations: [place('D-01', 5)] }]]])(
  'counts with %s, showing the bin code instead, and without an image', async (_what, answer) => {
    grid = answer as any;
    lines[0].image_url = null;
    await start();
    expect(within(await screen.findByTestId('phone-visual-code')).getByText('C-12')).toBeInTheDocument();
    await type('C-12'); await heading('Scan a product');
    await type('SOCKS');
    await screen.findByRole('img', { name: 'Product image unavailable' }, slow);
  });
