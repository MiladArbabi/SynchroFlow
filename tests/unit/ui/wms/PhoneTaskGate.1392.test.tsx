/**
 * GH-1392 S2.4 — one task moving to a phone and back, on the computer. Real WmsModuleFT2, sessions and gate; only HTTP
 * and the phone's workflow registry are replaced. Who may write is the server's rule (S2.2); this is what people see.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WmsModuleFT2 from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import { ExecutionStageRail } from '../../../../modules/wms/src/ui/components/ExecutionStageRail';
import { PhoneTaskGate } from '../../../../apps/frontend/src/components/UsePhone/PhoneTaskGate';
import { PhoneStartPage } from '../../../../apps/frontend/src/phone/PhoneStartPage';

let mockWorkflows: Record<string, unknown> = {};
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('../../../../apps/frontend/src/phone/phoneWorkflows', () => ({ get PHONE_WORKFLOWS() { return mockWorkflows; } }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: (...args: unknown[]) => mockGet(...args), post: (...args: unknown[]) => mockPost(...args) } }));
// The app gets this module built; here the gate and the session must share the one under test, and its context.
jest.mock('@lasyncro/wms', () => jest.requireActual('../../../../modules/wms/src/ui'));
jest.mock('../../../../apps/frontend/src/phone/PhoneAuthProvider', () => ({ usePhone: () => ({ start: jest.fn(), notMe: jest.fn() }) }));

const PICK = '11111111-1111-4111-8111-111111111111';
const COUNT = '22222222-2222-4222-8222-222222222222';
const API = '/api/v1/phone';
const line = (id: string, product_title: string, location_code: string) => ({ lasyncro_line_item_id: id, lasyncro_variant_id: `v-${id}`,
  lasyncro_order_id: 'o1', reservation_allocation_id: `a-${id}`, sku: id, product_title, variant_title: 'Default Title', quantity: 1,
  location_code, image_url: null, unit_ids: null });
const mug = line('l1', 'Camp Mug', 'B-07');
const socks = line('l2', 'Wool Socks', 'C-12');
const countLine = (id: string, product_title: string, counted_at: string | null) => ({ recount_line_id: id, lasyncro_variant_id: `v-${id}`,
  location_code: 'C-12', counted_quantity: counted_at ? 41 : null, count_method: null, scan_count: null, counted_at, skip_reason: null,
  skipped_at: null, product_title, variant_title: null, sku: id });

let device: () => Promise<{ data: unknown }>;
let props: any;
let view: ReturnType<typeof render>;
const batch = (over: object = {}) => ({ pick_batch_id: PICK, status: 'picking', total_line_items: 7, total_units: 7, units_picked: 3, units_packed: 0,
  picked_by: 3, packed_by: null, released_at: '2026-09-14T10:00:00.000Z', ...over });
const onPhone = (over: object = {}) => async () => ({ data: { onPhone: true, signedIn: true, activatedAt: new Date().toISOString(),
  lastActiveAt: new Date(Date.now() - 2 * 60_000).toISOString(), worker: { id: 3, firstName: 'Sam' }, ...over } });
const notOnPhone = async () => ({ data: { onPhone: false } });
const refused = (status: number, error: string) => async () => { throw { response: { status, data: { error } } }; };

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  mockWorkflows = { pick: () => null, count: () => null };
  device = notOnPhone;
  mockGet.mockReset().mockImplementation((url: string) => url.startsWith(`${API}/tasks/`) ? device() : Promise.resolve({ data: { state: 'waiting' } }));
  mockPost.mockReset().mockImplementation(async (url: string) => url === `${API}/codes`
    ? { data: { id: 'c1', qr: 'data:image/png;base64,UVI=', secondsLeft: 120, workerId: 3, worker: { firstName: 'Sam' }, shop: { name: 'Northpine Goods' } } }
    : { data: url.endsWith('take-back') ? { taken: true } : { cancelled: true } });
  const noop = () => jest.fn();
  props = { data: { batches: [batch()] }, isLoading: false, isError: false, currentUserId: 3, openReceiveJobs: [], stowTasks: [], recountLocked: false,
    recountTasksSettled: true, receiveAssignedWorkSpotlight: { isDismissed: true, dismiss: jest.fn() },
    recountTasks: [{ recount_task_id: COUNT, label: 'CNT-0042', status: 'counting', scope: 'location', blind: true, assigned_to: 3, claimed_by: 3,
      created_at: '2026-09-14T10:00:00.000Z', claimed_at: '2026-09-14T10:00:00.000Z', claim_generation: 'g', line_count: 2, counted_count: 1, purpose: 'cycle_count' }],
    onFetchLineItems: jest.fn(async () => [mug, socks]), onClaimBatch: jest.fn(async () => undefined), onSessionExit: jest.fn(),
    onFetchCountingLines: jest.fn(async () => [countLine('c1', 'Camp Mug', '2026-09-14T10:01:00.000Z'), countLine('c2', 'Wool Socks', null)]),
    onFetchCountingFindings: jest.fn(async () => []),
    ...Object.fromEntries(['onReceiveSessionEnter', 'onCreateReceiveJob', 'onFetchReceiveJob', 'onClaimReceiveJob', 'onInspectReceiveLine',
      'onPersistReceiveLineProgress', 'onReportReceiveException', 'onCloseReceiveJob', 'onPrintUnitLabels', 'onConfirmUnitLabelsPrinted', 'onResolveBarcode',
      'onConfirmScan', 'onReportException', 'onCreateProblemTask', 'onPickComplete', 'onPickSessionEnter', 'onClaimPack', 'onFetchPackOrders',
      'onPackFreeScan', 'onConfirmPackScan', 'onReportPackException', 'onPrintLabel', 'onPrintInvoice', 'onPackComplete', 'onConfirmShipment',
      'onRaisePackDecision', 'onPollPackDecision', 'onRefresh', 'onFetchCountingPreview', 'onFetchCountingAssignees', 'onCreateCountingTask',
      'onCreateCountingFinding', 'onClaimCountingTask', 'onReassignCountingTask', 'onRecordCountingLine', 'onSkipCountingLine', 'onCloseCountingTask',
      'onCountSessionEnter'].map(name => [name, noop()])),
    renderTaskDevice: (task: any, session: React.ReactNode) => <PhoneTaskGate task={task}>{session}</PhoneTaskGate> };
});
afterEach(() => { jest.useRealTimers(); });

/** In steps: React shows an update only when an act ends, and one answer here leads to the next question. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 500) await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(left, 500)); });
}
async function open(over: object = {}) {
  Object.assign(props, over);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  view = render(<QueryClientProvider client={client}><WmsModuleFT2 {...props} /></QueryClientProvider>);
  for (let i = 0; i < 4; i++) await pass(20);
}
const pick = (over: object = {}) => open({ pendingPickBatchId: PICK, ...over });
const count = () => open({ pendingCountTaskId: COUNT });
const button = (name: string) => screen.queryByRole('button', { name });
const tap = async (name: string, inside: HTMLElement = document.body) => {
  fireEvent.click(within(inside).getByRole('button', { name }));
  for (let i = 0; i < 4; i++) await pass(20);
};
const picking = () => screen.queryByTestId('pick-session-shell');
const phoneCalls = () => [...mockGet.mock.calls, ...mockPost.mock.calls].filter(([url]) => String(url).startsWith(API));

describe('Continue on phone', () => {
  it.each([['pick', () => pick(), 'pick-session-shell', PICK], ['count', count, 'counting-session-shell', COUNT]] as const)(
    'a %s in progress offers a code for that one task, for the person doing it, and stays usable here', async (type, go, shell, id) => {
      await go();
      await tap('Continue on phone', screen.getByTestId(shell));
      const shown = within(screen.getByRole('dialog', { name: 'Continue on phone' }));
      expect(mockPost.mock.calls).toEqual([[`${API}/codes`, { scope: { type: 'task', taskType: type, taskId: id } }]]);
      expect(shown.getByText('Sam, Northpine Goods')).toBeInTheDocument();
      expect(mockGet.mock.calls.map(([url]) => url)).not.toContain(`${API}/workers`);
      await tap('Cancel');
      await pass(500);
      expect(screen.getByTestId(shell)).toBeInTheDocument();
      expect(mockPost.mock.calls.at(-1)).toEqual([`${API}/codes/c1/cancel`]);
    });

  it('is offered only for kinds of work the phone can do; before Slice 3 that is none, and nothing is asked (R30)', async () => {
    mockWorkflows = {};
    await pick();
    await pass(20_000);
    expect(picking()).toBeInTheDocument();
    expect(button('Continue on phone')).toBeNull();
    expect(phoneCalls()).toEqual([]);
    view.unmount();
    mockWorkflows = { count: () => null };
    await pick();
    expect(button('Continue on phone')).toBeNull();
    expect(phoneCalls()).toEqual([]);
  });

  it('is not offered for a task somebody else is doing', async () => {
    props.recountTasks[0].claimed_by = 4;
    await count();
    expect(button('Continue on phone')).toBeNull();
    view.unmount();
    await pick({ data: { batches: [batch({ picked_by: 4 })] } });
    expect(button('Continue on phone')).toBeNull();
  });

  it('is not offered for opening inventory, which the phone does not support', async () => {
    props.recountTasks[0].purpose = 'opening_inventory';
    await count();
    await pass(6_000);
    expect(button('Continue on phone')).toBeNull();
    expect(phoneCalls()).toEqual([]);
  });
});

describe('while the phone has the task', () => {
  it('Start alone changes nothing here; once the phone takes the task the computer only shows it', async () => {
    await pick();
    await pass(6_000);
    expect(picking()).toBeInTheDocument();
    device = onPhone();
    await pass(6_000);
    expect(picking()).toBeNull();
    const shown = within(screen.getByTestId('task-on-phone'));
    expect(shown.getByText('Sam is working on a phone')).toBeInTheDocument();
    expect(shown.getByText('Last active 2 min ago')).toBeInTheDocument();
    expect(shown.getByText('Batch 11111111')).toBeInTheDocument();
    expect(shown.getByText('3 of 7 units picked')).toBeInTheDocument();
    expect(shown.getAllByRole('listitem').map(li => li.textContent)).toEqual(['Camp Mug, B-07Next', 'Wool Socks, C-12']);
    // Nothing here can scan, type or change the work.
    expect(shown.queryAllByRole('textbox')).toEqual([]);
    expect(shown.getAllByRole('button').map(b => b.textContent)).toEqual(['Exit', 'Continue here']);
    expect(props.onConfirmScan).not.toHaveBeenCalled();
  });

  it('opening a task that is already on a phone never shows its controls', async () => {
    let answerNow!: (value: { data: unknown }) => void;
    device = () => new Promise(resolve => { answerNow = resolve; });
    await pick();
    expect(picking()).toBeNull();
    await act(async () => { answerNow((await onPhone()())); });
    await pass(50);
    expect(picking()).toBeNull();
    expect(screen.getByTestId('task-on-phone')).toBeInTheDocument();
  });

  it('the list follows the phone\'s progress', async () => {
    device = onPhone();
    await pick();
    props.onFetchLineItems.mockResolvedValue([socks]);
    await pass(6_000);
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['Wool Socks, C-12Next']);
  });

  it('a blind count shows what is done, never how many', async () => {
    device = onPhone();
    await count();
    const shown = within(screen.getByTestId('task-on-phone'));
    expect(shown.getByText('CNT-0042')).toBeInTheDocument();
    expect(shown.getByText('1 of 2 items counted')).toBeInTheDocument();
    expect(shown.getAllByRole('listitem').map(li => li.textContent)).toEqual(['Camp Mug, C-12Counted', 'Wool Socks, C-12Next']);
    expect(shown.queryByText(/41/)).toBeNull();
  });

  it('a phone that signed out or went quiet still holds the task, and says so', async () => {
    device = onPhone({ signedIn: false, lastActiveAt: new Date(Date.now() - 45 * 60_000).toISOString() });
    await pick();
    expect(screen.getByText('Signed out. Last active 45 min ago')).toBeInTheDocument();
    expect(button('Continue here')).toBeInTheDocument();
  });

  it('losing the connection never hands the controls back', async () => {
    device = onPhone();
    await pick();
    device = async () => { throw new Error('Network Error'); };
    await pass(20_000);
    expect(picking()).toBeNull();
    expect(screen.getByTestId('task-on-phone')).toBeInTheDocument();
  });

  it.each([['finished or cancelled there', notOnPhone], ['given to someone else', refused(403, 'ACTION_FORBIDDEN')]])(
    'a task that was %s returns to the warehouse', async (_, then) => {
      device = onPhone();
      await pick();
      device = then;
      await pass(6_000);
      expect(props.onSessionExit).toHaveBeenCalledTimes(1);
      expect(picking()).toBeNull();
    });

  it('someone who may not see where the task is just works as before', async () => {
    device = refused(403, 'ACTION_FORBIDDEN');
    await pick();
    await pass(11_000);
    expect(picking()).toBeInTheDocument();
    expect(props.onSessionExit).not.toHaveBeenCalled();
  });
});

describe('Continue here', () => {
  beforeEach(() => { device = onPhone(); });
  const ask = async () => { await tap('Continue here'); return screen.getByRole('dialog', { name: 'Continue on this computer?' }); };

  it('asks first, and Keep on phone changes nothing', async () => {
    await pick();
    const dialog = await ask();
    expect(within(dialog).getByText('The phone will stop. Everything Sam confirmed is saved.')).toBeInTheDocument();
    await tap('Keep on phone', dialog);
    await pass(500);
    expect(mockPost).not.toHaveBeenCalled();
    expect(screen.getByTestId('task-on-phone')).toBeInTheDocument();
  });

  it('takes the task back first, then reloads what is saved, then hands over the controls', async () => {
    await pick();
    const steps: string[] = [];
    mockPost.mockImplementation(async (url: string, body: unknown) => { steps.push(`${url} ${JSON.stringify(body)}`); device = notOnPhone; return { data: { taken: true } }; });
    props.onFetchLineItems.mockImplementation(async () => { steps.push('lines'); return [socks]; });
    await tap('Continue here', await ask());
    expect(steps).toEqual([`${API}/tasks/take-back {"taskType":"pick","taskId":"${PICK}"}`, 'lines']);
    expect(picking()).toBeInTheDocument();
    expect(screen.queryByText(/Camp Mug/)).toBeNull();
    await pass(6_000);
    expect(picking()).toBeInTheDocument();
    expect(props.onSessionExit).not.toHaveBeenCalled();
    // Going back to a phone needs a new code.
    expect(button('Continue on phone')).toBeInTheDocument();
  });

  it('a check that was already on its way cannot put the phone back in charge', async () => {
    await pick();
    let late!: (value: { data: unknown }) => void;
    device = () => new Promise(resolve => { late = resolve; });
    await pass(5_100);
    const dialog = await ask();
    mockPost.mockImplementation(async () => { device = notOnPhone; return { data: { taken: true } }; });
    const stale = late;
    await tap('Continue here', dialog);
    await act(async () => { stale(await onPhone()()); });
    await pass(50);
    expect(picking()).toBeInTheDocument();
  });

  it('when it did not work the phone keeps the task, and it can be tried again', async () => {
    await pick();
    mockPost.mockRejectedValueOnce(new Error('Network Error'));
    const dialog = await ask();
    await tap('Continue here', dialog);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('That didn’t work. Check the connection and try again.');
    expect(picking()).toBeNull();
    mockPost.mockImplementation(async () => { device = notOnPhone; return { data: { taken: true } }; });
    await tap('Continue here', dialog);
    expect(picking()).toBeInTheDocument();
  });

  it('when the phone had just finished, it returns to the warehouse instead of an empty task', async () => {
    await pick();
    mockPost.mockResolvedValue({ data: { taken: false } });
    await tap('Continue here', await ask());
    expect(props.onSessionExit).toHaveBeenCalledTimes(1);
  });

  it('when the phone had picked everything but not finished, the pick is finished here, once, and never an empty page', async () => {
    await pick();
    mockPost.mockImplementation(async () => { device = notOnPhone; return { data: { taken: true } }; });
    props.onFetchLineItems.mockResolvedValue([]);
    props.onPickComplete.mockResolvedValue(undefined);
    await tap('Continue here', await ask());
    await pass(1_000);
    expect(props.onPickComplete.mock.calls).toEqual([[PICK]]);
    expect(screen.getByText(/Batch ready for pack/)).toBeInTheDocument();
  });

  it('a count carries on from the counts the phone saved', async () => {
    await count();
    props.onFetchCountingLines.mockClear();
    mockPost.mockImplementation(async () => { device = notOnPhone; return { data: { taken: true } }; });
    await tap('Continue here', await ask());
    expect(props.onFetchCountingLines).toHaveBeenCalledWith(COUNT);
    expect(screen.getByTestId('counting-session-shell')).toBeInTheDocument();
  });
});

describe('shared pieces', () => {
  it('a step still to come has a readable number, on the token its label uses', () => {
    render(<ExecutionStageRail ariaLabel="Steps" testIdPrefix="t" stages={[{ id: 'a', label: 'Bin', meta: '', state: 'active' },
      { id: 'b', label: 'Item', meta: '', state: 'pending' }, { id: 'c', label: 'Unit', meta: '', state: 'complete' }]} />);
    const node = (id: string) => getComputedStyle(screen.getByTestId(`t-stage-${id}-node`));
    expect(node('b').color).toBe('var(--ink-3)');
    // jsdom does not compute a border colour from a token, so read the rule that was written.
    const rules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).map(rule => rule.cssText);
    const written = (id: string) => rules.filter(rule => [...screen.getByTestId(`t-stage-${id}-node`).classList].some(name => rule.startsWith(`.${name} `)))
      .join('').replace(/\s/g, '');
    expect(written('b')).toContain('border-color:var(--rule-2)');
    expect([node('a').color, node('c').color]).toEqual(['var(--accent)', 'var(--bg)']);
  });

  it('the phone names the warehouse before Start', () => {
    render(<PhoneStartPage needsPassword={false} preview={{ worker: { firstName: 'Sam' }, shop: { name: 'Northpine Goods' }, scope: { type: 'all' }, proof: 'none' }} />);
    expect(screen.getByText('Warehouse').closest('dl')).toHaveTextContent('WarehouseNorthpine Goods');
  });
});
