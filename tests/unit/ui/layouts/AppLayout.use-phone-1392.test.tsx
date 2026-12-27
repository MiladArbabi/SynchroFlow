/**
 * GH-1392 S2.4 — "Use phone" on the computer: where it shows, whose phone it is for, and the one QR dialog.
 * Real AppLayout, TopNav and dialog; only HTTP, plan access and the phone's workflow registry are replaced.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppLayout from 'layouts/AppLayout';
import TopnavbarContent from 'layouts/AppLayout/TopnavbarContent';

let mockRole: 'owner' | 'admin' | 'operator' = 'operator';
let mockPhase = 'FT2_READY';
let mockWorkflows: Record<string, unknown> = {};
let mockWarehouse = true;
const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('../../../../apps/frontend/src/phone/phoneWorkflows', () => ({ get PHONE_WORKFLOWS() { return mockWorkflows; } }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: (...args: unknown[]) => mockGet(...args), post: (...args: unknown[]) => mockPost(...args) } }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true,
  context: { tier: 'growth', modules: new Set(), flags: new Set() },
  decide: (id: string) => ({ allowed: id === 'warehouse.operations' ? mockWarehouse : true, reason: 'ALLOWED' }) }) }));
jest.mock('lifecycle/ShopLifecycleContext', () => ({ useShopLifecycle: () => ({ phase: mockPhase }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ logout: jest.fn(),
  user: { id: 1, shop_id: 1, role: mockRole, first_name: 'Olive', last_name: 'Operator', email: 'olive@example.test' } }) }));
jest.mock('hooks/useSystemHealth', () => ({ useSystemHealth: () => ({ data: null }) }));
jest.mock('hooks/useIdleTimeout', () => ({ useIdleTimeout: jest.fn() }));
jest.mock('hooks/useBillingUsage', () => ({ useBillingUsage: () => ({ data: null }) }));
jest.mock('contexts/integration/useIntegration', () => ({ useIntegration: () => ({ isSyncComplete: true, integrationId: 1, refresh: jest.fn() }) }));
jest.mock('pages/alerts/useAlerts', () => ({ useAlerts: () => ({ data: { data: [], meta: { total: 0, status: 'inbox' } } }) }));
jest.mock('routes', () => ({ __esModule: true, default: [] }));
jest.mock('layouts/AppLayout/SidenavContent', () => ({ __esModule: true, default: () => null }));
jest.mock('components/OpsConsole', () => ({ OpsConsoleButton: () => null }));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: () => null }));
jest.mock('@mui/material/styles', () => ({ ...jest.requireActual('@mui/material/styles'),
  useColorScheme: () => ({ mode: 'light', setMode: jest.fn() }) }));

const API = '/api/v1/phone';
const QR = 'data:image/png;base64,UVI=';
const team = [{ id: 1, name: 'Maya', role: 'owner', me: true }, { id: 7, name: 'Sam', role: 'operator', me: false },
  { id: 8, name: 'Elin', role: 'operator', me: false }];
let workers: typeof team;
let codeState: string;
let made: number;
const codes = () => mockPost.mock.calls.filter(([url]) => url === `${API}/codes`).map(([, body]) => body);
const cancels = () => mockPost.mock.calls.map(([url]) => url as string).filter(url => url.endsWith('/cancel'));

beforeEach(() => {
  jest.useFakeTimers();
  mockRole = 'operator'; mockPhase = 'FT2_READY'; mockWarehouse = true; mockWorkflows = { pick: () => null };
  workers = [{ id: 1, name: 'Olive', role: 'operator', me: true }]; codeState = 'waiting'; made = 0;
  mockGet.mockReset().mockImplementation(async (url: string) => {
    if (url === `${API}/workers`) return { data: { workers } };
    if (url.startsWith(`${API}/codes/`)) return { data: { state: codeState } };
    return { data: {} };
  });
  mockPost.mockReset().mockImplementation(async (url: string, body: { workerId?: number }) => {
    if (url !== `${API}/codes`) return { data: { cancelled: true } };
    made += 1;
    const worker = workers.find(w => w.id === (body.workerId ?? 1))!;
    return { data: { id: `code-${made}`, code: `secret-${made}`, qr: `${QR}#${made}`, secondsLeft: 120, workerId: worker.id,
      worker: { firstName: worker.name }, shop: { name: 'Northpine Goods' } } };
  });
});
afterEach(() => { jest.useRealTimers(); });

const layout = () => render(<MemoryRouter initialEntries={['/warehouse/operations']}><AppLayout><main /></AppLayout></MemoryRouter>);
const entry = () => screen.queryByRole('button', { name: 'Use phone' });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** The clock moves on without a redraw for every second in between, as when a laptop was closed. */
const later = async (ms: number) => { jest.setSystemTime(Date.now() + ms - 2_000); await pass(2_000); };
const tap = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await pass(0); };
const dialog = (name: string) => screen.getByRole('dialog', { name });

describe('it shows only while the phone has work to offer (R30)', () => {
  it('the shipped registry offers exactly Pick and Count', () => {
    const { PHONE_WORKFLOWS } = jest.requireActual('../../../../apps/frontend/src/phone/phoneWorkflows');
    expect(Object.keys(PHONE_WORKFLOWS).sort()).toEqual(['count', 'pick']);
  });
  it.each(['owner', 'admin', 'operator'] as const)('%s: no entry and no phone request while no workflow exists', async role => {
    mockWorkflows = {}; mockRole = role;
    layout();
    await pass(10_000);
    expect(entry()).toBeNull();
    expect([...mockGet.mock.calls, ...mockPost.mock.calls].filter(([url]) => String(url).includes('/phone'))).toEqual([]);
  });
});

describe('where it shows', () => {
  it('operators have it next to Log out', async () => {
    layout();
    await pass(0);
    expect(within(screen.getByTestId('operator-session-control')).getAllByRole('button').map(b => b.textContent)).toEqual(['Use phone', 'Log out']);
  });
  it.each(['owner', 'admin'] as const)('%s has it in the top bar', async role => {
    mockRole = role;
    layout();
    await pass(0);
    expect(entry()).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-control')).toBeNull();
  });
  it('not before the shop is ready, and not on a plan without warehouse work', async () => {
    mockRole = 'owner'; mockPhase = 'FT1_READY';
    const view = render(<MemoryRouter><TopnavbarContent isEditing={false} onEditToggle={jest.fn()} onAddWidget={jest.fn()} onToggleSidenav={jest.fn()} /></MemoryRouter>);
    expect(entry()).toBeNull();
    view.unmount();
    mockPhase = 'FT2_READY'; mockWarehouse = false;
    layout();
    await pass(0);
    expect(entry()).toBeNull();
  });
});

describe('a code for yourself', () => {
  it('an operator goes straight to their own code, for all their work', async () => {
    layout();
    await tap('Use phone');
    const shown = within(dialog('Use phone'));
    expect(codes()).toEqual([{ scope: { type: 'all' }, workerId: 1 }]);
    expect(shown.getByRole('img', { name: 'Code to scan with the phone' })).toHaveAttribute('src', `${QR}#1`);
    expect(shown.getByText('Scan this with your phone camera, then tap Start on the phone.')).toBeInTheDocument();
    expect(shown.getByText('Olive, Northpine Goods')).toBeInTheDocument();
    expect(shown.getByText('Works once. 2:00 left.')).toBeInTheDocument();
    await pass(18_000);
    expect(shown.getByText('Works once. 1:42 left.')).toBeInTheDocument();
    expect(shown.getAllByRole('button').map(b => b.textContent)).toEqual(['Cancel']);
    expect(document.body.textContent).not.toContain('secret-1');
  });

  it('closes by itself once the phone has started, and does not cancel anything', async () => {
    layout();
    await tap('Use phone');
    codeState = 'started';
    await pass(3_000);
    await pass(1_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(cancels()).toEqual([]);
  });

  it('Cancel closes the dialog and stops the code', async () => {
    layout();
    await tap('Use phone');
    await tap('Cancel');
    await pass(1_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(cancels()).toEqual([`${API}/codes/code-1/cancel`]);
  });

  it('cancelling before the code arrived stops it when it does', async () => {
    let arrive!: (value: unknown) => void;
    mockPost.mockImplementationOnce(() => new Promise(resolve => { arrive = resolve; }));
    layout();
    await tap('Use phone');
    await tap('Cancel');
    await act(async () => { arrive({ data: { id: 'late', qr: QR, secondsLeft: 120, workerId: 1, worker: { firstName: 'Olive' }, shop: { name: 'N' } } }); });
    await pass(1_000);
    expect(cancels()).toEqual([`${API}/codes/late/cancel`]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

it('mounted twice, as React does in development, one code stays and the other is stopped', async () => {
  render(<React.StrictMode><MemoryRouter initialEntries={['/warehouse/operations']}><AppLayout><main /></AppLayout></MemoryRouter></React.StrictMode>);
  await tap('Use phone');
  await pass(1_000);
  const shown = Number(screen.getByRole('img').getAttribute('src')!.split('#')[1]);
  expect(cancels()).toEqual(Array.from({ length: made }, (_, i) => i + 1).filter(n => n !== shown).map(n => `${API}/codes/code-${n}/cancel`));
});

describe('running out', () => {
  it('after two minutes the picture is gone; New code makes a different one', async () => {
    layout();
    await tap('Use phone');
    codeState = 'over';
    await later(120_000);
    const shown = within(dialog('Use phone'));
    expect(shown.queryByRole('img')).toBeNull();
    expect(shown.getByText('This code has expired')).toBeInTheDocument();
    expect(shown.getByText('Nothing changed. You can keep working here.')).toBeInTheDocument();
    codeState = 'waiting';
    await tap('New code');
    expect(codes()).toHaveLength(2);
    expect(shown.getByRole('img')).toHaveAttribute('src', `${QR}#2`);
    expect(shown.getByText('Works once. 2:00 left.')).toBeInTheDocument();
  });

  it('says it ran out even when the computer cannot reach the server', async () => {
    layout();
    await tap('Use phone');
    mockGet.mockRejectedValue(new Error('Network Error'));
    await later(121_000);
    expect(screen.getByText('This code has expired')).toBeInTheDocument();
  });

  it('a password confirmed in time leaves room to tap Start', async () => {
    layout();
    await tap('Use phone');
    codeState = 'confirmed';
    await pass(3_000);
    await later(118_000);
    expect(screen.queryByText('This code has expired')).toBeNull();
    expect(screen.getByText('Confirmed on the phone. Tap Start there.')).toBeInTheDocument();
    codeState = 'over';
    await pass(3_000);
    expect(screen.getByText('This code has expired')).toBeInTheDocument();
  });

  it('a code that could not be made can be tried again', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network Error'));
    layout();
    await tap('Use phone');
    expect(screen.getByText('That didn’t work')).toBeInTheDocument();
    await tap('Try again');
    expect(screen.getByRole('img')).toBeInTheDocument();
  });

  it('too many codes says to wait', async () => {
    mockPost.mockRejectedValueOnce({ response: { status: 429, data: { error: 'TOO_MANY_REQUESTS' } } });
    layout();
    await tap('Use phone');
    expect(screen.getByText('Wait a minute, then try again.')).toBeInTheDocument();
  });
});

describe('choosing who will use the phone', () => {
  beforeEach(() => { mockRole = 'owner'; workers = team; });

  it('an owner chooses; no code exists until Show code', async () => {
    layout();
    await tap('Use phone');
    const shown = within(dialog('Who will use the phone?'));
    expect(shown.getAllByRole('radio').map(r => r.closest('label')!.textContent)).toEqual(['Me (Maya)', 'SamOperator', 'ElinOperator']);
    expect(shown.getByRole('radio', { name: 'Me (Maya)' })).toBeChecked();
    expect(shown.queryByText(/LaSyncro password/)).toBeNull();
    expect(codes()).toEqual([]);
    fireEvent.click(shown.getByRole('radio', { name: /Sam/ }));
    expect(shown.getByText('Sam will confirm with their LaSyncro password on the phone.')).toBeInTheDocument();
    await tap('Show code');
    expect(codes()).toEqual([{ scope: { type: 'all' }, workerId: 7 }]);
    expect(within(dialog('Use phone')).getByText('Sam, Northpine Goods')).toBeInTheDocument();
  });

  it('Cancel makes no code', async () => {
    layout();
    await tap('Use phone');
    await tap('Cancel');
    await waitFor(() => expect(codes()).toEqual([]));
    expect(cancels()).toEqual([]);
  });
});
