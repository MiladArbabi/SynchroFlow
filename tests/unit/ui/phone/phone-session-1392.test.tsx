/**
 * GH-1392 S2.3 — the phone app: pairing, session recovery, finding tasks, handover and feedback.
 * Ratified cases R17, R19, R29 and R30, the phone side of R1, R14, R16, R22–R24 and R27, and the feedback contract.
 * Only the HTTP boundary is replaced; everything above it is the real app.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MockAdapter from 'axios-mock-adapter';
import { phoneHttp } from '../../../../apps/frontend/src/phone/phoneApi';
import { capturePhoneCode } from '../../../../apps/frontend/src/phone/phoneLinkSecret';
import PhoneApp from '../../../../apps/frontend/src/phone/PhoneApp';
import { MobileWorkflowShell } from '../../../../apps/frontend/src/phone/MobileWorkflowShell';
import { useMobileFeedback } from '../../../../apps/frontend/src/phone/mobileFeedback';
import type { PhoneWorkflowProps } from '../../../../apps/frontend/src/phone/phoneTasks';
import { LASYNCRO_TOKENS } from '../../../../apps/frontend/src/themes/tokens';

const CODE = 'c0de'.padEnd(43, 'A');
const KEY = /^[A-Za-z0-9_-]{43}$/;
const PICK = '11111111-1111-4111-8111-111111111111';
const COUNT = '22222222-2222-4222-8222-222222222222';
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const slow = { timeout: 6000 };
jest.setTimeout(20_000);

const pickTask = { pick_batch_id: PICK, status: 'pending', total_line_items: 3, total_units: 4, picked_by: null };
const countTask = { recount_task_id: COUNT, status: 'dispatched', label: 'CNT-7', line_count: 2, purpose: 'cycle_count',
  scope_location_code: 'C-12', claimed_by: null };

let http: MockAdapter;
let vibrate: jest.Mock;
let tones: number[];
let phone: { firstName: string; scope: object; valid: string | null; issued: number };

const body = (request: { data?: string }) => JSON.parse(request.data ?? '{}');
const sent = (method: 'get' | 'post', url: string) => http.history[method].filter(r => r.url === url);
const bearer = (config: any) => String(config.headers?.Authorization ?? '').replace('Bearer ', '');
/** Answers like the server: only the newest access token counts. */
const signedIn = (answer: (config: any) => any[]) => (config: any) =>
  bearer(config) === phone.valid ? answer(config) : [401, { error: 'PHONE_TOKEN_SUPERSEDED' }];
const issue = () => { phone.issued += 1; phone.valid = `access-${phone.issued}`; return { accessToken: phone.valid, endsAt: later(720) }; };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  phone = { firstName: 'Sam', scope: { type: 'all' }, valid: null, issued: 0 };
  http = new MockAdapter(phoneHttp);
  http.onPost('/phone/codes/preview').reply(() => [200, { worker: { firstName: phone.firstName }, scope: phone.scope, proof: 'none', expiresAt: later(2) }]);
  http.onPost('/phone/sessions/start').reply(() => [201, issue()]);
  http.onPost('/phone/sessions/refresh').reply(() => [200, issue()]);
  http.onGet('/phone/session').reply(signedIn(() => [200, { id: 's1', worker: { id: 7, firstName: phone.firstName }, scope: phone.scope,
    endsAt: later(720), idleEndsAt: later(30) }]));
  http.onPost('/phone/session/activity').reply(signedIn(() => [200, { recorded: true }]));
  http.onPost('/phone/session/end').reply(signedIn(() => { phone.valid = null; return [200, { ended: true }]; }));
  http.onGet('/wms/batches').reply(signedIn(() => [200, { batches: [pickTask] }]));
  http.onGet('/wms/recount-tasks').reply(signedIn(() => [200, { tasks: [countTask] }]));
  http.onGet(`/wms/batch/${PICK}/line-items`).reply(signedIn(() => [200, { line_items: [
    { lasyncro_line_item_id: 'l1', product_title: 'Camp Mug', quantity: 1, location_code: 'B-07' }] }]));
  http.onPost(`/wms/batch/${PICK}/claim`).reply(signedIn(() => [200, { pick_batch_id: PICK, status: 'picking', pick_claim_generation: 'g1' }]));
  http.onPost('/phone/tasks/activate').reply(signedIn(config => [200, { ...body(config), activatedAt: later(0), claimGeneration: 'g1' }]));
  vibrate = jest.fn(() => true);
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true });
  tones = [];
  const param = () => ({ value: 0, setValueAtTime: jest.fn(), linearRampToValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() });
  (window as any).AudioContext = class {
    state = 'running'; currentTime = 0; destination = {};
    resume = jest.fn(async () => undefined);
    createGain() { return { gain: param(), connect: jest.fn() }; }
    createOscillator() { const frequency = param(); return { type: 'sine', frequency, connect: jest.fn(),
      start: () => { tones.push(frequency.value); }, stop: jest.fn() }; }
  };
});
afterEach(() => {
  http.restore();
  delete (navigator as any).vibrate; delete (navigator as any).locks; delete (window as any).AudioContext;
});

const scanLink = (code = CODE) => { window.history.pushState(null, '', `/phone#${code}`); capturePhoneCode(); };
/** The first request gets no answer; the rest are answered. (A mock "once" handler behind a standing one is never reached.) */
const lostOnce = (url: string, then: (config: any) => any[]) => {
  let lost = false;
  http.onPost(url).reply(config => {
    if (lost) return then(config);
    lost = true;
    return Promise.reject(Object.assign(new Error('Network Error'), { isAxiosError: true, config }));
  });
};
const reopen = () => { window.history.pushState(null, '', '/phone'); capturePhoneCode(); };
type Workflows = React.ComponentProps<typeof PhoneApp>['workflows'];
const openApp = (workflows?: Workflows) => render(<PhoneApp workflows={workflows} />);
const tap = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole('button', { name }, slow)); };
async function pair(workflows?: Workflows) { scanLink(); const view = openApp(workflows); await tap('Start'); return view; }
const heading = (name: string | RegExp) => screen.findByRole('heading', { name }, slow);

describe('the code in the link (R19)', () => {
  it('leaves the address at once and never reaches storage, nor do the session credentials', async () => {
    scanLink();
    expect(window.location.href).not.toContain(CODE);
    expect(window.location.pathname + window.location.hash).toBe('/phone');
    openApp();
    await tap('Start');
    await heading('Your tasks');
    const { requestKey } = body(sent('post', '/phone/sessions/start')[0]);
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, window.location.href, window.history.state]);
    for (const secret of [CODE, requestKey, phone.valid!]) expect(kept).not.toContain(secret);
  });

  it('is taken before anything else in the app runs, and phone pages load no analytics', () => {
    const main = fs.readFileSync(path.resolve('apps/frontend/src/main.tsx'), 'utf8');
    expect(main.match(/^import .*$/m)![0]).toContain('./phone/phoneLinkSecret');
    expect(main).toMatch(/if \(!phonePage\) \{\s*initializePostHog\(\);\s*window\.addEventListener\('lasyncro:analytics-consent', initializePostHog\);\s*\}/);
    expect(main).toMatch(/root\.render\(phonePage \? <PhoneApp \/> : /);
  });

  it('leaves other pages\' addresses alone', () => {
    window.history.pushState(null, '', '/login#section');
    capturePhoneCode();
    expect(window.location.hash).toBe('#section');
  });

  it('a second code opened in the same tab replaces the first', async () => {
    scanLink();
    openApp();
    await heading('Start as Sam?');
    phone.firstName = 'Elin';
    window.history.pushState(null, '', `/phone#${'n3w'.padEnd(43, 'B')}`);
    act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await heading('Start as Elin?');
    expect(window.location.hash).toBe('');
  });
});

describe('pairing', () => {
  it('opening the link only looks; nothing starts until Start is tapped (R1)', async () => {
    scanLink();
    openApp();
    await heading('Start as Sam?');
    expect(sent('post', '/phone/sessions/start')).toHaveLength(0);
    const start = screen.getByRole('button', { name: 'Start' });
    fireEvent.click(start); fireEvent.click(start);
    await heading('Your tasks');
    expect(sent('post', '/phone/sessions/start')).toHaveLength(1);
    expect(body(sent('post', '/phone/sessions/start')[0])).toEqual({ code: CODE, requestKey: expect.stringMatching(KEY) });
  });

  it('"Not me" starts nothing and forgets the code', async () => {
    scanLink();
    openApp();
    await tap('Not me');
    await heading('Scan a code to start');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(sent('post', '/phone/sessions/start')).toHaveLength(0);
  });

  it('a code someone else made asks for the password first, and Start stays a separate step', async () => {
    http.onPost('/phone/codes/preview').reply(200, { worker: { firstName: 'Sam' }, scope: { type: 'all' }, proof: 'password', expiresAt: later(2) });
    http.onPost('/phone/codes/verify').replyOnce(401, { error: 'PHONE_PASSWORD_INCORRECT', attemptsLeft: 4 }).onPost('/phone/codes/verify').reply(200, { verified: true });
    scanLink();
    openApp();
    await heading('Is this you, Sam?');
    const field = screen.getByLabelText('Password') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: 'wrong' } });
    await tap('Confirm');
    expect(await screen.findByRole('alert')).toHaveTextContent(/password isn.t right.*4 tries left/i);
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: 'right' } });
    await tap('Confirm');
    await heading('Start as Sam?');
    expect(sent('post', '/phone/sessions/start')).toHaveLength(0);
    expect(sent('post', '/phone/codes/preview')).toHaveLength(1);
    await tap('Start');
    await heading('Your tasks');
  });

  it.each([
    [403, 'PHONE_SIGNED_IN_AS_OTHER', 'This code is for someone else'],
    [410, 'PHONE_CODE_UNAVAILABLE', 'This code no longer works'],
  ])('answers %i %s with one clear screen and no dead button', async (status, error, title) => {
    http.onPost('/phone/codes/preview').reply(status, { error });
    scanLink();
    openApp();
    await heading(title);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('a lost Start answer is asked again with the same key (R16)', async () => {
    lostOnce('/phone/sessions/start', () => [201, issue()]);
    await pair();
    await heading('Your tasks');
    const keys = sent('post', '/phone/sessions/start').map(r => body(r).requestKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });
});

describe('staying signed in (R16, R27)', () => {
  it('reopening the page resumes the session; without one it asks for a code', async () => {
    reopen();
    const view = openApp();
    await heading('Your tasks');
    expect(body(sent('post', '/phone/sessions/refresh')[0]).requestKey).toMatch(KEY);
    view.unmount();
    http.onPost('/phone/sessions/refresh').reply(401, { error: 'PHONE_SESSION_ENDED' });
    reopen();
    openApp();
    await heading('Scan a code to start');
  });

  it('several requests meeting an expired token share one refresh', async () => {
    await pair();
    await heading('Your tasks');
    phone.valid = 'moved-on';
    http.resetHistory();
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(sent('get', '/phone/session').length).toBeGreaterThan(1));
    await waitFor(() => expect(sent('get', '/wms/batches').some(r => bearer(r) === phone.valid)).toBe(true));
    expect(sent('post', '/phone/sessions/refresh')).toHaveLength(1);
  });

  it('a lost refresh answer is repeated with its key; the next refresh gets a new one', async () => {
    lostOnce('/phone/sessions/refresh', () => [200, issue()]);
    reopen();
    openApp();
    await heading('Your tasks');
    phone.valid = 'moved-on';
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(sent('post', '/phone/sessions/refresh')).toHaveLength(3), slow);
    const [first, again, next] = sent('post', '/phone/sessions/refresh').map(r => body(r).requestKey);
    expect(again).toBe(first);
    expect(next).not.toBe(first);
  });

  it('a longer outage pauses the phone; Try again repeats the same request and carries on', async () => {
    http.onPost('/phone/sessions/refresh').networkError();
    reopen();
    openApp();
    expect(await screen.findByText('Paused, no connection', undefined, slow)).toBeInTheDocument();
    expect(screen.getByText('What you confirmed is saved. Nothing is waiting to send.')).toBeInTheDocument();
    expect([vibrate.mock.calls, tones]).toEqual([[], []]);
    http.onPost('/phone/sessions/refresh').reply(() => [200, issue()]);
    await tap('Try again');
    await heading('Your tasks');
    expect(screen.queryByText('Paused, no connection')).toBeNull();
    expect(new Set(sent('post', '/phone/sessions/refresh').map(r => body(r).requestKey)).size).toBe(1);
  });

  it('tabs take turns: the refresh waits for the shared lock', async () => {
    let grant!: () => void;
    const granted = new Promise<void>(resolve => { grant = resolve; });
    const request = jest.fn(async (_name: string, run: () => Promise<unknown>) => { await granted; return run(); });
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    reopen();
    openApp();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(sent('post', '/phone/sessions/refresh')).toHaveLength(0);
    grant();
    await heading('Your tasks');
  });

  it('an ended session shows one screen and sends nothing more', async () => {
    await pair();
    await heading('Your tasks');
    phone.valid = null;
    http.onGet('/phone/session').reply(401, { error: 'PHONE_SESSION_ENDED' });
    http.onPost('/phone/sessions/refresh').reply(401, { error: 'PHONE_SESSION_ENDED' });
    fireEvent(document, new Event('visibilitychange'));
    await heading('Your phone session ended');
    expect(screen.getByText('It ends after 30 minutes without use. Everything you confirmed is saved.')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toEqual([]);
    http.resetHistory();
    fireEvent(document, new Event('visibilitychange'));
    fireEvent.pointerDown(document.body);
    await new Promise(r => setTimeout(r, 50));
    expect([...http.history.get, ...http.history.post]).toEqual([]);
  });

  it('touching the phone counts as use at most once a minute; checking the session never does', async () => {
    await pair();
    await heading('Your tasks');
    http.resetHistory();
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(sent('get', '/phone/session').length).toBeGreaterThan(0));
    expect(sent('post', '/phone/session/activity')).toHaveLength(0);
    for (let i = 0; i < 5; i++) fireEvent.pointerDown(document.body);
    await waitFor(() => expect(sent('post', '/phone/session/activity')).toHaveLength(1));
    await new Promise(r => setTimeout(r, 50));
    expect(sent('post', '/phone/session/activity')).toHaveLength(1);
  });

  it('removed access has its own screen', async () => {
    await pair();
    await heading('Your tasks');
    http.onGet('/phone/session').reply(403, { error: 'User shop not found.' });
    fireEvent(document, new Event('visibilitychange'));
    await heading('Your access was removed');
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('finding work (R17, R29, R30)', () => {
  it('shows the worker\'s tasks, how many there are, and only navigation that works', async () => {
    await pair();
    await heading('Your tasks');
    expect(await screen.findByText('2 tasks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pick 4 units/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Count bin C-12/ })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map(tab => tab.textContent)).toEqual(['Tasks', 'Scan Info', 'You']);
  });

  it('a task code opens its one task and has no navigation', async () => {
    phone.scope = { type: 'task', taskType: 'pick', taskId: PICK };
    http.onGet('/wms/recount-tasks').reply(signedIn(() => [200, { tasks: [] }]));
    await pair();
    await heading('Pick 4 units');
    expect(await screen.findByText('1 from B-07')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });

  it('a kind of work the worker may not do is left out; the rest still shows', async () => {
    http.onGet('/wms/recount-tasks').reply(signedIn(() => [403, { error: 'ACTION_FORBIDDEN' }]));
    await pair();
    expect(await screen.findByText('1 task')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when there is no work, and when the list could not load', async () => {
    http.onGet('/wms/batches').reply(signedIn(() => [200, { batches: [] }]));
    http.onGet('/wms/recount-tasks').reply(signedIn(() => [200, { tasks: [] }]));
    const view = await pair();
    expect(await screen.findByText('No tasks waiting')).toBeInTheDocument();
    view.unmount();
    http.onGet('/wms/batches').reply(signedIn(() => [500, { error: 'x' }]));
    await pair();
    expect(await screen.findByText(/couldn.t load your tasks/i)).toBeInTheDocument();
    expect(screen.queryByText('No tasks waiting')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('a new code opened over an old task starts at Your tasks', async () => {
    await pair();
    await tap('Open pick task');
    await heading('Pick 4 units');
    window.history.pushState(null, '', `/phone/tasks/pick/${PICK}#${CODE}`);
    act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await tap('Start');
    await heading('Your tasks');
  });

  it('a task whose workflow is not built can be looked at, not started', async () => {
    await pair({});
    await tap('Open pick task');
    await heading('Pick 4 units');
    expect(await screen.findByText('Camp Mug')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start picking' })).toBeNull();
    await tap('Not now');
    await heading('Your tasks');
    expect(http.history.post.map(r => r.url)).not.toContain('/phone/tasks/activate');
  });

  it('nothing in the computer app leads here (R30)', () => {
    const root = path.resolve('apps/frontend/src');
    const files = (fs.readdirSync(root, { recursive: true }) as string[])
      .filter(f => /\.tsx?$/.test(f) && !f.startsWith('phone/') && f !== 'main.tsx');
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter(f => /['"`]\/phone[/#'"`]/.test(fs.readFileSync(path.join(root, f), 'utf8')))).toEqual([]);
  });
});

/** Stands in for a Slice 3 workflow: one write, reported through the shared shell and feedback. */
function TestWorkflow({ task, request, onFinished }: PhoneWorkflowProps) {
  const feedback = useMobileFeedback();
  const [busy, setBusy] = React.useState(false);
  const write = async (id: string) => {
    setBusy(true);
    try { await request({ method: 'post', url: '/wms/pick/scan', data: { id } }); feedback.give({ id, kind: 'success', title: 'Camp Mug picked' }); }
    catch { /* the shell or session screen already says why */ }
    finally { setBusy(false); }
  };
  return (
    <MobileWorkflowShell workflow="Pick" task={task} position="1 of 3" steps={[{ id: 'bin', label: 'Bin', meta: 'B-07' }, { id: 'item', label: 'Item' }]}
      currentStep="bin" processing={busy} lead="Go to bin" title="B-07" detail="Pick 1 Camp Mug" onLeave={() => undefined}
      actions={<><button onClick={() => void write('op-1')}>Scan</button>
        <button onClick={() => feedback.give({ id: 'bad', kind: 'rejection', title: 'That’s B-03', detail: 'Go to B-07 and scan it.' })}>Wrong</button>
        <button onClick={() => feedback.give({ id: 'dup', kind: 'attention', title: 'Already scanned', detail: 'Read twice, counted once.' })}>Twice</button>
        <button onClick={() => onFinished({ title: 'Picking done', detail: '4 units picked.' })}>Finish</button></>} />
  );
}
const working = async () => { await pair({ pick: TestWorkflow }); await tap('Open pick task'); await tap('Start picking'); await heading('B-07'); };

describe('taking a task over (R14, R17)', () => {
  it('only Start picking moves the task: it is claimed, then activated', async () => {
    await pair({ pick: TestWorkflow });
    await tap('Open pick task');
    await heading('Pick 4 units');
    const writes = () => http.history.post.map(r => r.url).filter(url => /claim|activate/.test(url!));
    expect(writes()).toEqual([]);
    await tap('Start picking');
    await heading('B-07');
    expect(writes()).toEqual([`/wms/batch/${PICK}/claim`, '/phone/tasks/activate']);
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it.each([['at Start', 'PHONE_TASK_MOVED'], ['during work', 'PHONE_TASK_NOT_ACTIVE']])(
    'a task taken back on the computer is explained %s, and other work stays reachable', async (when, error) => {
      if (when === 'at Start') {
        http.onPost('/phone/tasks/activate').reply(signedIn(() => [409, { error }]));
        await pair({ pick: TestWorkflow });
        await tap('Open pick task');
        await tap('Start picking');
      } else {
        await working();
        http.onPost('/wms/pick/scan').reply(signedIn(() => [409, { error }]));
        await tap('Scan');
      }
      await heading('This task moved to the computer');
      expect(screen.getByText('Everything you confirmed is saved. Nothing after that was recorded.')).toBeInTheDocument();
      await tap('Go to tasks');
      await heading('Your tasks');
    });

  it('a cancelled pick returns to Tasks', async () => {
    await working();
    http.onPost('/wms/pick/scan').reply(signedIn(() => [409, { error: 'Batch not in picking status: cancelled', code: 'PICK_BATCH_NOT_PICKING', status: 'cancelled' }]));
    await tap('Scan');
    await heading('This task was cancelled');
    await tap('Go to tasks');
    await heading('Your tasks');
  });

  it.each([['task_completed', 'This task is done'], ['task_cancelled', 'This task was cancelled']])(
    'a one-task session that ended with %s says so', async (reason, title) => {
      http.onPost('/phone/sessions/refresh').reply(401, { error: 'PHONE_SESSION_ENDED', reason });
      reopen();
      openApp();
      await heading(title);
      expect(screen.queryAllByRole('button')).toEqual([]);
    });

  it('finishing: all-work returns to Tasks, a task code is over', async () => {
    await working();
    await tap('Finish');
    await heading('Picking done');
    await tap('Go to tasks');
    const view = await heading('Your tasks');
    expect(view).toBeInTheDocument();
    cleanup();
    phone.scope = { type: 'task', taskType: 'pick', taskId: PICK };
    await pair({ pick: TestWorkflow });
    await tap('Start picking');
    await tap('Finish');
    await heading('Picking done');
    expect(screen.getByText(/You can close this page/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to tasks' })).toBeNull();
  });

  it('losing the connection mid-task pauses the work in place and comes back to the same step', async () => {
    await working();
    http.onPost('/wms/pick/scan').networkErrorOnce();
    await tap('Scan');
    expect(await screen.findByText('Paused, no connection')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'B-07' })).toBeInTheDocument();
    expect(sent('post', '/wms/pick/scan')).toHaveLength(1);
    await tap('Try again');
    await waitFor(() => expect(screen.queryByText('Paused, no connection')).toBeNull());
    expect(sent('post', '/wms/pick/scan')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'B-07' })).toBeInTheDocument();
  });
});

describe('stopping', () => {
  it('asks first, then ends the session on the server', async () => {
    await pair();
    fireEvent.click(await screen.findByRole('link', { name: 'You' }));
    await heading('Sam');
    await tap('Stop using this phone');
    const sheet = await screen.findByRole('dialog');
    expect(sheet).toHaveTextContent('Everything you confirmed is saved. You’ll need a new code to use it again.');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep working' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('post', '/phone/session/end')).toHaveLength(0);
    await tap('Stop using this phone');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop' }));
    await heading('This phone is signed out');
    expect(sent('post', '/phone/session/end')).toHaveLength(1);
  });

  it('does not claim to have stopped when the server could not be reached', async () => {
    http.onPost('/phone/session/end').networkError();
    await pair();
    fireEvent.click(await screen.findByRole('link', { name: 'You' }));
    await tap('Stop using this phone');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop' }));
    expect(await within(await screen.findByRole('dialog')).findByRole('alert')).toHaveTextContent(/couldn.t stop/i);
    expect(screen.queryByText('This phone is signed out')).toBeNull();
  });
});

describe('feedback', () => {
  it('success, rejection, attention and completion each look, sound and feel different', async () => {
    await working();
    http.onPost('/wms/pick/scan').reply(signedIn(() => [201, {}]));
    vibrate.mockClear(); tones.length = 0;
    const felt: string[] = []; const heard: string[] = []; const seen: string[] = [];
    for (const [button, text, role] of [['Scan', 'Camp Mug picked', 'status'], ['Wrong', 'That’s B-03', 'alert'], ['Twice', 'Already scanned', 'status']]) {
      await tap(button);
      const message = (await screen.findByText(text)).closest('[data-feedback]')!;
      expect(message.closest(`[role="${role}"]`)).not.toBeNull();
      seen.push(message.getAttribute('data-feedback')!);
      felt.push(JSON.stringify(vibrate.mock.calls.pop())); heard.push(JSON.stringify(tones.splice(0)));
    }
    await tap('Finish');
    await heading('Picking done');
    felt.push(JSON.stringify(vibrate.mock.calls.pop())); heard.push(JSON.stringify(tones.splice(0)));
    expect(seen).toEqual(['success', 'rejection', 'attention']);
    expect([new Set(felt).size, new Set(heard).size]).toEqual([4, 4]);
    expect(JSON.parse(felt[0])[0]).toHaveLength(1);
    expect(JSON.parse(felt[1])[0]).toHaveLength(3);
    expect(Math.max(...JSON.parse(heard[1]))).toBeLessThan(Math.min(...JSON.parse(heard[0])));
  });

  it('a repeated answer to one action is not signalled twice; processing and lost answers are silent', async () => {
    await working();
    vibrate.mockClear(); tones.length = 0;
    http.onPost('/wms/pick/scan').networkErrorOnce();
    await tap('Scan');
    await screen.findByText('Paused, no connection');
    expect([vibrate.mock.calls, tones]).toEqual([[], []]);
    await tap('Try again');
    http.onPost('/wms/pick/scan').reply(signedIn(() => [201, { replayed: true }]));
    await tap('Scan');
    await screen.findByText('Camp Mug picked');
    await tap('Scan');
    await waitFor(() => expect(sent('post', '/wms/pick/scan')).toHaveLength(3));
    expect([vibrate.mock.calls.length, tones.length]).toEqual([1, 1]);
  });

  it('works without vibration or audio, and offers no switch for what the browser cannot do', async () => {
    delete (navigator as any).vibrate; delete (window as any).AudioContext;
    await working();
    http.onPost('/wms/pick/scan').reply(signedIn(() => [201, {}]));
    await tap('Scan');
    expect(await screen.findByText('Camp Mug picked')).toBeInTheDocument();
    cleanup();
    await pair();
    fireEvent.click(await screen.findByRole('link', { name: 'You' }));
    await heading('Sam');
    expect(screen.queryAllByRole('switch')).toEqual([]);
  });

  it('the sound switch works and is remembered', async () => {
    const view = await pair();
    fireEvent.click(await screen.findByRole('link', { name: 'You' }));
    const sound = await screen.findByRole('switch', { name: 'Sound' });
    expect(sound).toBeChecked();
    fireEvent.click(sound);
    expect(sound).not.toBeChecked();
    view.unmount();
    await working();
    http.onPost('/wms/pick/scan').reply(signedIn(() => [201, {}]));
    vibrate.mockClear(); tones.length = 0;
    await tap('Scan');
    await screen.findByText('Camp Mug picked');
    expect([vibrate.mock.calls.length, tones]).toEqual([1, []]);
  });
});

describe('design system', () => {
  const dir = path.resolve('apps/frontend/src/phone');
  const sources = () => fs.readdirSync(dir).map(name => [name, fs.readFileSync(path.join(dir, name), 'utf8')] as const);

  it('uses only LaSyncro tokens: no colour values and no unknown variables', () => {
    const known = new Set(Object.keys(LASYNCRO_TOKENS.dark));
    for (const [name, text] of sources()) {
      expect([name, text.match(/#[0-9a-f]{3,8}\b(?=['"`;, )])|rgba?\(|hsla?\(/gi)]).toEqual([name, null]);
      expect([name, [...text.matchAll(/var\(--([a-z0-9-]+)/g)].map(m => m[1]).filter(token => !known.has(token))]).toEqual([name, []]);
    }
  });
});
