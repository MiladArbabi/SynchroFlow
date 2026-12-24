/**
 * GH-1392 M3.1 — Scan Info on the phone, the first user of the shared scanner (SCAN-UX-01): camera and typing take the
 * same path, only an answer is signalled, a lost answer is settled before the next scan, and nothing is ever written.
 * The HTTP boundary and the camera are replaced; everything above them is the real app.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MockAdapter from 'axios-mock-adapter';
import { phoneHttp } from '../../../../apps/frontend/src/phone/phoneApi';
import { capturePhoneCode } from '../../../../apps/frontend/src/phone/phoneLinkSecret';
import PhoneApp from '../../../../apps/frontend/src/phone/PhoneApp';
import { installCamera, type TestCamera } from './cameraScene';

const CODE = 'c0de'.padEnd(43, 'A');
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const slow = { timeout: 8000 };
jest.setTimeout(60_000);

const mug = { kind: 'product', variant_id: 'v1', product_name: 'Camp Mug', variant: 'Cream', image_url: null, sku: 'MUG-1', barcode: 'MUG111',
  stock: { state: 'positive', quantity: 4, locations: [{ location_code: 'B-07', quantity: 4 }] } };
const shirt = { ...mug, variant_id: 'v2', product_name: 'Trail Shirt', variant: null, stock: { state: 'unknown', quantity: null, locations: [] } };
const bin = { kind: 'location', location_code: 'B-07', contents: [] };
const answers: Record<string, object> = {
  MUG111: { status: 'found', matches: [mug] },
  BIN007: { status: 'found', matches: [bin] },
  SHIRT3: { status: 'found', matches: [shirt] },
  TWO222: { status: 'ambiguous', matches: [mug, bin] },
};

let http: MockAdapter;
let camera: TestCamera;
let vibrate: jest.Mock;
let scope: object;
let token: string | null;

const lookups = () => http.history.get.filter(r => r.url === '/wms/scan-info').map(r => r.params.scan);
const signedIn = (answer: (config: any) => any[]) => (config: any) =>
  String(config.headers?.Authorization) === `Bearer ${token}` ? answer(config) : [401, { error: 'PHONE_TOKEN_SUPERSEDED' }];
const issue = () => { token = 'access'; return { accessToken: token, endsAt: later(720) }; };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  scope = { type: 'all' }; token = null;
  camera = installCamera();
  http = new MockAdapter(phoneHttp);
  http.onPost('/phone/codes/preview').reply(() => [200, { worker: { firstName: 'Sam' }, scope, proof: 'none', expiresAt: later(2) }]);
  http.onPost('/phone/sessions/start').reply(() => [201, issue()]);
  http.onPost('/phone/sessions/refresh').reply(() => [200, issue()]);
  http.onGet('/phone/session').reply(signedIn(() => [200, { id: 's1', worker: { id: 7, firstName: 'Sam' }, scope, endsAt: later(720), idleEndsAt: later(30) }]));
  http.onPost('/phone/session/activity').reply(() => [200, { recorded: true }]);
  http.onGet('/wms/batches').reply(() => [200, { batches: [] }]);
  http.onGet('/wms/recount-tasks').reply(() => [200, { tasks: [] }]);
  http.onGet(`/wms/batch/11111111-1111-4111-8111-111111111111/line-items`).reply(() => [200, { line_items: [] }]);
  http.onGet('/wms/scan-info').reply(signedIn(config => [200, answers[config.params.scan] ?? { status: 'not_found', matches: [] }]));
  vibrate = jest.fn(() => true);
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true });
});
afterEach(() => { cleanup(); http.restore(); camera.remove(); delete (navigator as any).vibrate; });

const tap = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole('button', { name }, slow)); };
const heading = (name: string | RegExp) => screen.findByRole('heading', { name }, slow);
async function pair() {
  window.history.pushState(null, '', `/phone#${CODE}`); capturePhoneCode();
  const view = render(<PhoneApp />);
  await tap('Start');
  return view;
}
async function openScanInfo() {
  await pair();
  fireEvent.click(await screen.findByRole('link', { name: 'Scan Info' }, slow));
  await heading('Scan Info');
}
const startCamera = async () => { await tap('Start camera'); await screen.findByLabelText('Camera view', undefined, slow); };
const type = async (value: string) => {
  const field = await screen.findByRole('textbox', { name: 'Type a code' }, slow);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};
const pause = (ms: number) => act(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
const feedback = async (title: string) => (await screen.findByText(title, undefined, slow)).closest('[data-feedback]')!.getAttribute('data-feedback');
/** What a scan found is shown in a sheet over the scanner. */
const sheet = (name: string) => screen.getByRole('dialog', { name });
const writes = () => http.history.post.map(r => r.url).filter(url => !/^\/phone\/(codes|session)/.test(url!));

describe('turning the camera on (CAM-1)', () => {
  it('the camera is off until tapped, then stays on for scan after scan', async () => {
    await openScanInfo();
    expect(screen.getByText('View product details.')).toBeInTheDocument();
    expect(camera.getUserMedia).not.toHaveBeenCalled();
    await startCamera();
    camera.show('MUG111');
    expect((await screen.findAllByText(/Camp Mug/, undefined, slow)).length).toBeGreaterThan(0);
    camera.show('BIN007');
    await screen.findByText('Recorded location: B-07', undefined, slow);
    expect(camera.getUserMedia).toHaveBeenCalledTimes(1);
    expect(lookups()).toEqual(['MUG111', 'BIN007']);
  });

  it('Stop camera, leaving the screen and a session that ends all stop it', async () => {
    await openScanInfo();
    await startCamera();
    await tap('Stop camera');
    expect(camera.stopped()).toBe(true);
    await startCamera();
    fireEvent.click(screen.getByRole('link', { name: 'Tasks' }));
    await heading('Your tasks');
    expect(camera.stopped()).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Scan Info' }));
    await startCamera();
    http.onGet('/wms/scan-info').reply(401, { error: 'PHONE_SESSION_ENDED' });
    http.onPost('/phone/sessions/refresh').reply(401, { error: 'PHONE_SESSION_ENDED' });
    camera.show('MUG111');
    await waitFor(() => expect(screen.queryByLabelText('Camera view')).toBeNull(), slow);
    expect(camera.stopped()).toBe(true);
  });
});

describe('one path for camera and typing (CAM-5, CAM-8)', () => {
  it.each(['camera', 'typed'])('%s: asked once, answered with the same message, sound and vibration', async how => {
    await openScanInfo();
    vibrate.mockClear();
    if (how === 'camera') { await startCamera(); camera.show('MUG111'); } else await type('  MUG111 ');
    expect(await feedback('Found')).toBe('success');
    expect(vibrate.mock.calls).toEqual([[[60]]]);
    expect(lookups()).toEqual(['MUG111']);
    expect(within(sheet('Camp Mug')).getByText('4', { selector: 'p' })).toBeInTheDocument();
    if (how === 'camera') expect(screen.getByTestId('scan-pulse')).toBeInTheDocument();
  });

  it('an unknown code is rejected, without a pulse, and a later re-read is signalled again', async () => {
    await openScanInfo();
    await startCamera();
    vibrate.mockClear();
    camera.show('NOPE99');
    expect(await feedback('Code not recognised')).toBe('rejection');
    expect(screen.queryByTestId('scan-pulse')).toBeNull();
    camera.show();
    await pause(3000);
    camera.show('NOPE99');
    await waitFor(() => expect(lookups()).toHaveLength(2), slow);
    await waitFor(() => expect(vibrate).toHaveBeenCalledTimes(2), slow);
  });

  it('a code held in view is looked up once', async () => {
    await openScanInfo();
    await startCamera();
    camera.show('MUG111');
    await feedback('Found');
    await pause(1500);
    expect(lookups()).toEqual(['MUG111']);
  });
});

describe('Scan Info only looks (SI-1, SI-4)', () => {
  it('several matches need an explicit choice, and nothing on the screen writes', async () => {
    await openScanInfo();
    vibrate.mockClear();
    await type('TWO222');
    const choice = await screen.findByRole('dialog', { name: 'Which one is it?' }, slow);
    expect(vibrate.mock.calls).toEqual([[[180]]]);
    const list = within(choice).getByRole('list', { name: 'Scan matches' });
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByText('in stock, Cream')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: /Camp Mug/ }));
    expect(within(sheet('Camp Mug')).getByText('in stock, Cream')).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it('says when the worker may not use it, and when a look-up failed', async () => {
    let asked = 0;
    http.onGet('/wms/scan-info').reply(() => ++asked === 1 ? [403, { error: 'CAPABILITY_REQUIRED' }] : [500, { error: 'SCAN_INFO_LOOKUP_FAILED' }]);
    await openScanInfo();
    await type('MUG111');
    expect(await feedback('Scan Info isn’t available to you')).toBe('attention');
    await type('MUG111');
    expect(await feedback('We couldn’t check that code')).toBe('attention');
  });

  it('a one-task session has no way in (SI-3)', async () => {
    scope = { type: 'task', taskType: 'pick', taskId: '11111111-1111-4111-8111-111111111111' };
    await pair();
    await screen.findByText('This task isn’t available any more.', undefined, slow);
    expect(screen.queryByRole('link', { name: 'Scan Info' })).toBeNull();
    window.history.pushState(null, '', '/phone/scan-info');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(screen.queryByRole('button', { name: 'Start camera' })).toBeNull();
  });
});

describe('the result sheet (ratified prototype L39, L35)', () => {
  it('shows what it is, how many and where, and Scan next returns to the scanner', async () => {
    await openScanInfo();
    await startCamera();
    camera.show('MUG111');
    const found = await screen.findByRole('dialog', { name: 'Camp Mug' }, slow);
    expect(within(found).getByText('4', { selector: 'p' })).toBeInTheDocument();
    expect(within(found).getByText('in stock, Cream')).toBeInTheDocument();
    expect(within(found).getByText('Bin B-07').parentElement).toHaveTextContent('Bin B-074');
    expect(within(found).getByText('SKU').parentElement).toHaveTextContent('MUG-1');
    expect(within(found).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // A long result scrolls inside the sheet, so the keyboard has to be able to reach it.
    expect(within(found).getByText('in stock, Cream').closest('[tabindex="0"]')).not.toBeNull();
    fireEvent.click(within(found).getByRole('button', { name: 'Scan next' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(camera.stopped()).toBe(false);
    expect(screen.getByRole('textbox', { name: 'Type a code' })).toBeEnabled();
  });

  it('the next code is read with the sheet open, and takes its place', async () => {
    await openScanInfo();
    await startCamera();
    camera.show('MUG111');
    await screen.findByRole('dialog', { name: 'Camp Mug' }, slow);
    camera.show('BIN007');
    await screen.findByRole('dialog', { name: 'B-07' }, slow);
    expect(screen.queryByText('in stock, Cream')).toBeNull();
    expect(lookups()).toEqual(['MUG111', 'BIN007']);
  });

  it.each(['choosing', 'closing'])('nothing is read while a choice is open; %s carries on by itself', async how => {
    await openScanInfo();
    await startCamera();
    camera.show('TWO222');
    const choice = await screen.findByRole('dialog', { name: 'Which one is it?' }, slow);
    camera.show('SHIRT3');
    await pause(1500);
    expect(lookups()).toEqual(['TWO222']);
    expect(choice).toBeInTheDocument();
    fireEvent.click(within(choice).getByRole('button', { name: how === 'choosing' ? /Camp Mug/ : 'Close' }));
    await screen.findByRole('dialog', { name: 'Trail Shirt' }, slow);
    expect(lookups()).toEqual(['TWO222', 'SHIRT3']);
    expect(screen.queryByText('Which one is it?')).toBeNull();
  });

  it('a quantity that is not known is never shown as a number', async () => {
    await openScanInfo();
    await type('SHIRT3');
    const found = await screen.findByRole('dialog', { name: 'Trail Shirt' }, slow);
    expect(within(found).getByText('Physical quantity unknown.')).toBeInTheDocument();
    expect(within(found).queryByText(/in stock/)).toBeNull();
  });
});

describe('scanning hands-free counts as use', () => {
  const uses = () => http.history.post.filter(r => r.url === '/phone/session/activity').length;
  let ahead: number;
  beforeEach(() => {
    ahead = 0;
    const now = performance.now.bind(performance);
    jest.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('an accepted camera scan keeps the session, at most once a minute', async () => {
    await openScanInfo();
    await startCamera();
    expect(uses()).toBe(0);
    camera.show('MUG111');
    await feedback('Found');
    await waitFor(() => expect(uses()).toBe(1));
    camera.show('BIN007');
    await waitFor(() => expect(lookups()).toEqual(['MUG111', 'BIN007']), slow);
    await pause(200);
    expect(uses()).toBe(1);
    ahead = 60_000;
    await pause(3000);
    camera.show('MUG111');
    await waitFor(() => expect(lookups()).toHaveLength(3), slow);
    await waitFor(() => expect(uses()).toBe(2));
  });

  it('a rejected scan, a code left in view and checking the session do not', async () => {
    await openScanInfo();
    await startCamera();
    camera.show('NOPE99');
    expect(await feedback('Code not recognised')).toBe('rejection');
    await pause(300);
    expect(uses()).toBe(0);
    camera.show('MUG111');
    await feedback('Found');
    await waitFor(() => expect(uses()).toBe(1));
    ahead = 600_000;
    await pause(1500);
    fireEvent(document, new Event('visibilitychange'));
    await pause(300);
    expect(lookups()).toEqual(['NOPE99', 'MUG111']);
    expect(uses()).toBe(1);
  });

  it('a scan whose answer is lost counts only once the server has accepted it', async () => {
    await openScanInfo();
    await startCamera();
    http.onGet('/wms/scan-info').networkError();
    camera.show('MUG111');
    await screen.findByText('Paused, no connection', undefined, slow);
    await pause(300);
    expect(uses()).toBe(0);
    http.onGet('/wms/scan-info').reply(signedIn(config => [200, answers[config.params.scan]]));
    await tap('Try again');
    await feedback('Found');
    await waitFor(() => expect(uses()).toBe(1));
  });
});

describe('a lost connection (CAM-7, CAM-9)', () => {
  it('pauses scanning, settles the unanswered code first, then carries on', async () => {
    await openScanInfo();
    await startCamera();
    http.onGet('/wms/scan-info').networkError();
    vibrate.mockClear();
    camera.show('MUG111');
    expect(await screen.findByText('Paused, no connection', undefined, slow)).toBeInTheDocument();
    expect(vibrate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('scan-pulse')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Type a code' })).toBeDisabled();
    const asked = lookups().length;
    camera.show('BIN007');
    await pause(1200);
    expect(lookups()).toHaveLength(asked);

    http.resetHandlers();
    http.onGet('/phone/session').reply(signedIn(() => [200, { id: 's1', worker: { id: 7, firstName: 'Sam' }, scope, endsAt: later(720), idleEndsAt: later(30) }]));
    http.onPost('/phone/session/activity').reply(200, {});
    http.onGet('/wms/scan-info').reply(signedIn(config => [200, answers[config.params.scan]]));
    camera.show('MUG111');
    await tap('Try again');
    expect(await feedback('Found')).toBe('success');
    expect(lookups().slice(asked)).toEqual(['MUG111']);
    camera.show('BIN007');
    await screen.findByText('Recorded location: B-07', undefined, slow);
    expect(lookups().slice(asked)).toEqual(['MUG111', 'BIN007']);
  });
});

describe('one scanner for every phone screen (SCAN-UX-01)', () => {
  const dir = path.resolve('apps/frontend/src/phone');
  const users = (pattern: RegExp) => fs.readdirSync(dir).filter(name => pattern.test(fs.readFileSync(path.join(dir, name), 'utf8')));

  it('only the shared scanner touches the camera, the code field and the decoder', () => {
    expect(users(/BarcodeScanSurface|ScannerField/)).toEqual(['PhoneScanner.tsx']);
    expect(users(/getUserMedia|@zxing|useBarcodeScanner/)).toEqual([]);
    expect(users(/navigator\.vibrate|AudioContext/)).toEqual(['mobileFeedback.tsx']);
  });
});
