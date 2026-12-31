// tests/unit/ui/problem-center/ProblemCenterPage.role-composition-gh1222.test.tsx
//
// GH-1222 / TIER-07 — TEST STRATEGY / RED — Problem Center role composition.
// ==========================================================================
// Ratified:
//   - Problem Center is NOT blanket-hidden from operators. BASE page access is
//     operational and follows warehouse.operations (all plans); Growth-only
//     functionality is gated inside the surface, not around the whole page.
//   - Operators see their scoped operational task pool, but cannot make
//     management/destructive resolution decisions and cannot resolve pack
//     approval/hold decisions (owner/admin `wms:problem:resolve`,
//     `wms:batch:release`).
//   - Owner/admin keep management resolution and the pending-decisions strip.
//
// Covers brief sections E (page composition) and F (module resolution UI).
// F is exercised through the page with the REAL module source so the role
// reaches the module however the implementation wires it — no prop name is
// frozen here.
//
// S4-5 I5 (Problem Center V2): the table + Resolve → dialog became a queue and
// a detail panel with explicit decision buttons. Only the presentation helpers
// below changed (rows are found by name in the queue, management controls are
// the detail panel's decision buttons); every role/commercial assertion is kept.
//
// Harness: REAL ProblemCenterPage, CommercialGate, ModuleTabBar,
// EntitlementsProvider (driven through /api/v1/entitlements/me), react-query
// hooks and ProblemCenterModuleFT2 source. Stubbed: AuthContext role, the
// axios HTTP boundary and UpgradePrompt rendering.

import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UpgradePromptProps } from 'components/UpgradePrompt';

type Role = 'owner' | 'admin' | 'operator';
type Tier = 'starter' | 'core' | 'growth' | 'scale';

let mockRole: Role = 'owner';
let mockFullAccess = true;
let mockCustody:any[]=[];
beforeEach(()=>{mockFullAccess=true;mockCustody=[];});
const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    isLoggedIn: true,
    // GH-1247: unsigned JWT-shaped token for shop 1222 ({ user_id: 7, shop_id: 1222 }).
    accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjo3LCJzaG9wX2lkIjoxMjIyfQ.sig',
    user: { id: 7, shop_id: 1222, role: mockRole, first_name: 'Test', last_name: '', email: 'user@example.test' },
    logout: jest.fn(),
  }),
}));
jest.mock('hooks/useAppTheme', () => ({ useAppTheme: () => ({}) }));
jest.mock('components/UpgradePrompt', () => ({
  UpgradePrompt: (props: UpgradePromptProps) => (
    <div
      data-testid="upgrade-prompt"
      data-open={String(Boolean(props.open))}
      data-required-tier={props.decision?.requiredTier ?? props.requiredTier ?? ''}
    >
      {props.children}
    </div>
  ),
}));
jest.mock('@lasyncro/problem-center', () => ({
  ProblemCenterModuleFT2: jest.requireActual(
    '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2',
  ).default,
}));

import { EntitlementsProvider, useEntitlements } from 'contexts/EntitlementsContext';
import ProblemCenterPage from 'pages/ft2-pages/ProblemCenterPage';

const PACK_DECISIONS_URL = /\/api\/v1\/wms\/pack\/decision-requests/;

const TASKS = [
  {
    problem_task_id: '11111111-1111-4111-8111-111111111111',
    status: 'open',
    source: 'pick',
    exception_type: 'item_missing',
    quantity: 1,
    notes: 'PROB-1222-0001',
    problem_bin_location: null,
    created_at: '2026-10-07T08:00:00.000Z',
    variant_title: 'Missing Widget',
    sku: 'SKU-MISSING-1222',
  },
  // GH-1238: a system-origin cancelled-pick incident is the verified case
  // that offers management dispositions (Discard / Write Off).
  {
    problem_task_id: '22222222-2222-4222-8222-222222222222',
    status: 'open',
    source: 'pick',
    exception_type: 'order_cancelled',
    quantity: 2,
    notes: 'PROB-1222-0002',
    problem_bin_location: 'PROB-BIN',
    created_at: '2026-10-07T09:00:00.000Z',
    variant_title: 'Cancelled Gadget',
    sku: 'SKU-CANCELLED-1222',
  },
  // GH-1238: a Receive incident has no verified safe generic resolution.
  {
    problem_task_id: '33333333-3333-4333-8333-333333333333',
    status: 'open',
    source: 'receive',
    exception_type: 'product_defect',
    quantity: 2,
    notes: 'PROB-1222-0003',
    problem_bin_location: null,
    created_at: '2026-10-07T10:00:00.000Z',
    variant_title: 'Defective Gadget',
    sku: 'SKU-DEFECT-1222',
  },
];

function arrangeHttp(tier: Tier) {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPost.mockResolvedValue({ data: {} });
  mockGet.mockImplementation((url: string) => {
    if(url==='/api/v1/wms/problem-center/access')return Promise.resolve({data:{enabled:true,can_access:mockRole!=='operator'||mockFullAccess,can_resolve:mockRole!=='operator'||mockFullAccess,can_manage_access:mockRole!=='operator'}});
    if(url==='/api/v1/wms/problem-center/access/members')return Promise.resolve({data:{members:[]}});
    if (url === '/api/v1/entitlements/me') {
      return Promise.resolve({
        data: {
          shopId: 1222,
          modules: [],
          flags: [],
          tier,
          trialEndsAt: null,
          subscriptionStatus: 'active',
          displayCurrency: 'USD',
          locale: 'en-US',
          billingCurrency: 'USD',
          billingProvider: 'shopify',
        },
      });
    }
    if (url === '/api/v1/wms/problem-center') {
      return Promise.resolve({ data: { problem_tasks: TASKS, custody:mockCustody } });
    }
    if (PACK_DECISIONS_URL.test(url)) {
      return Promise.resolve({ data: { requests: [], total: 0 } });
    }
    return Promise.resolve({ data: {} });
  });
}

function EntitlementsProbe() {
  const { hasResolved, error, tier } = useEntitlements();
  return <div data-testid="entitlements-probe">{`${hasResolved}|${error ?? ''}|${tier}`}</div>;
}

async function renderPage(role: Role, tier: Tier) {
  mockRole = role;
  arrangeHttp(tier);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/problem-center']}>
        <EntitlementsProvider>
          <ProblemCenterPage />
          <EntitlementsProbe />
        </EntitlementsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // Precondition: commercial truth resolved to the tier the case claims.
  await waitFor(() =>
    expect(screen.getByTestId('entitlements-probe')).toHaveTextContent(new RegExp(`^true\\|\\|${tier}$`)),
  );
  await settle();
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

const packDecisionQueries = () =>
  mockGet.mock.calls.filter(([url]) => PACK_DECISIONS_URL.test(String(url)));

/** Queue rows (native <select> options share the "option" role). */
const queueRows = (): HTMLElement[] => {
  const list = screen.queryByRole('listbox', { name: 'Exceptions' });
  return list ? within(list).queryAllByRole('option') : [];
};
const rowFor = (name: string) => queueRows().find((r) => r.textContent?.includes(name)) ?? null;

const taskRowsVisible = () => rowFor('Missing Widget') !== null && rowFor('Cancelled Gadget') !== null;

const detail = () => screen.getByRole('region', { name: 'Exception detail' });

/** Select a task's row and return the management decision buttons in its detail. */
function decisionControlsFor(name: string): string[] {
  const row = rowFor(name);
  expect(row).not.toBeNull();
  fireEvent.click(row as HTMLElement);
  return within(detail()).queryAllByRole('button').map((b) => (b.textContent ?? '').trim());
}

/** Any task in the queue offers a management decision. */
const anyManagementControl = () =>
  ['Missing Widget', 'Cancelled Gadget', 'Defective Gadget'].some((n) => decisionControlsFor(n).length > 0);

/**
 * Commercial denial rendered in place of the page body. CommercialGate's deny
 * path renders UpgradePrompt with `open` set and without the children; the
 * ModuleTabBar's own (closed) prompt lives INSIDE the gate, so an open prompt
 * present without any click is the page-level gate denial.
 */
const pageCommerciallyBlocked = () =>
  screen.queryAllByTestId('upgrade-prompt').some((el) => el.getAttribute('data-open') === 'true');

// ---------------------------------------------------------------------------
// E — page role / commercial composition
// ---------------------------------------------------------------------------

describe('GH-1222 E1 — AUTHORIZED OPERATOR enters the operational Problem Center', () => {
  it('E1 EXPECTED RED: authorized operator @ Core — base page is not blocked behind warehouse.problem_center; scoped task pool renders', async () => {
    await renderPage('operator', 'core');

    expect(pageCommerciallyBlocked()).toBe(false);
    await waitFor(() => expect(taskRowsVisible()).toBe(true));
  });

  it('E1 GREEN CONTROL: operator @ Starter — base page follows warehouse.operations and shows the scoped pool', async () => {
    await renderPage('operator', 'starter');

    expect(pageCommerciallyBlocked()).toBe(false);
    await waitFor(() => expect(taskRowsVisible()).toBe(true));
  });

  it('E1 EXPECTED RED: operator @ Growth — PendingDecisionsStrip never issues the owner/admin pack-decision query', async () => {
    await renderPage('operator', 'growth');
    await waitFor(() => expect(taskRowsVisible()).toBe(true));

    expect(packDecisionQueries()).toHaveLength(0);
  });
});

describe('GH-1222 E2 — OWNER / ADMIN keep management eligibility', () => {
  it.each(['owner', 'admin'] as const)(
    'E2 GREEN CONTROL: %s @ Growth — pending-decisions strip queries and management Resolve is available',
    async (role) => {
      await renderPage(role, 'growth');
      await waitFor(() => expect(taskRowsVisible()).toBe(true));

      expect(packDecisionQueries().length).toBeGreaterThan(0);
      expect(anyManagementControl()).toBe(true);
    },
  );

  it.each(['owner', 'admin'] as const)(
    'E3 EXPECTED RED: %s @ Core — operational page renders with management Resolve (base is warehouse.operations)',
    async (role) => {
      await renderPage(role, 'core');

      expect(pageCommerciallyBlocked()).toBe(false);
      await waitFor(() => expect(taskRowsVisible()).toBe(true));
      expect(anyManagementControl()).toBe(true);
    },
  );
});

// ---------------------------------------------------------------------------
// F — module resolution UI by role (commercial held at Growth to isolate role)
// ---------------------------------------------------------------------------

describe('GH-1222 F — Problem Center resolution UI role parity', () => {
  // SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: supersedes the blanket
  // "authorized operator sees write-off" contract. A granted operator keeps
  // ordinary resolution; Discard and Write off are owner/admin loss decisions.
  it('I1 authorized operator keeps ordinary resolution but not loss decisions, without Pack authority', async () => {
    await renderPage('operator', 'growth');
    await waitFor(() => expect(taskRowsVisible()).toBe(true));
    expect(decisionControlsFor('Missing Widget')).toEqual(['Find replacement']);
    expect(decisionControlsFor('Cancelled Gadget')).toEqual(['Re-stow', 'Quarantine']);
    expect(decisionControlsFor('Cancelled Gadget')).not.toEqual(expect.arrayContaining(['Write off']));
    expect(decisionControlsFor('Cancelled Gadget')).not.toEqual(expect.arrayContaining(['Discard']));
    expect(decisionControlsFor('Defective Gadget')).toEqual([]);
    expect(packDecisionQueries()).toHaveLength(0);
  });

  it.each(['owner', 'admin'] as const)(
    'F2 GREEN CONTROL: %s — Resolve opens the dialog with the supported management options (Write Off, Discard); an ineligible Receive incident shows a truthful non-destructive state',
    async (role) => {
      await renderPage(role, 'growth');
      await waitFor(() => expect(taskRowsVisible()).toBe(true));

      // pick/item_missing → investigation-only management decision.
      expect(decisionControlsFor('Missing Widget')).toEqual(['Find replacement']);

      // pick/order_cancelled task → Write off and Discard are offered actions.
      const cancelled = decisionControlsFor('Cancelled Gadget');
      expect(cancelled).toEqual(expect.arrayContaining(['Write off', 'Discard']));

      // receive/product_defect task (no held LSU) → no decision control; it
      // reads "Needs investigation" instead.
      expect(decisionControlsFor('Defective Gadget')).toEqual([]);
      expect(within(rowFor('Defective Gadget') as HTMLElement).getByText('Needs investigation')).toBeInTheDocument();
    },
  );
});

test('I1 standard operator cannot query or render Problem Center or Pack',async()=>{mockFullAccess=false;await renderPage('operator','core');await screen.findByText('Problem Center access is unavailable.');expect(mockGet.mock.calls.some(([url])=>url==='/api/v1/wms/problem-center')).toBe(false);expect(packDecisionQueries()).toHaveLength(0);expect(taskRowsVisible()).toBe(false);});

// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: Write off is an owner/admin
// loss decision. A granted operator keeps Release in the same real host.
test('I2C authorized operator sees Release but not Write off in the real host Scan Flow',async()=>{
 localStorage.clear();Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
 mockCustody=[{id:'12345678-1234-4234-8234-123456789abc',kind:'registration',mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',problem_bin_location:'PB',quantity:6,original_quantity:10,remaining_quantity:6,released_quantity:2,written_off_quantity:2,expected_version:4,product_title:'Counted cap'}];
 await renderPage('operator','core');await screen.findByText(/Original: 10.*Remaining: 6/);
 fireEvent.click(screen.getByRole('button',{name:'Investigate and settle Counted cap'}));
 expect(screen.getByRole('button',{name:'Release verified quantity'})).toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Confirm quantity write-off'})).toBeNull();
 expect(screen.queryByLabelText('Write-off reason')).toBeNull();
 expect(mockPost).not.toHaveBeenCalled();
});

test('I2C owner settles aggregate write-off through the real host with no generic write',async()=>{
 localStorage.clear();Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});
 const id='12345678-1234-4234-8234-123456789abc',variant='22345678-1234-4234-8234-123456789abc';
 mockCustody=[{id,kind:'registration',mode:'quantity',representation:'aggregate_counted',variant_id:variant,problem_bin_location:'PB',quantity:6,original_quantity:10,remaining_quantity:6,released_quantity:2,written_off_quantity:2,expected_version:4,product_title:'Counted cap'}];
 await renderPage('owner','core');expect(await screen.findByText(/Original: 10.*Remaining: 6.*Released: 2.*Written off: 2/)).toBeInTheDocument();
 const baseGet=mockGet.getMockImplementation()!;let release:any;let normalized:any;
 mockGet.mockImplementation((url:string,...args:any[])=>String(url).includes('/registration-resolutions/')?new Promise(resolve=>{release=()=>{mockCustody=[{...mockCustody[0],remaining_quantity:4,quantity:4,written_off_quantity:4,expected_version:5}];resolve({data:{status:'recorded',operation_identity:normalized.operation_id,operator_id:7,request:normalized,result:{context:'problem_bin_registration_resolution',operation_id:normalized.operation_id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:variant,problem_bin_location:'PB',destination_location:null,outcome:'written_off',quantity:2,expected_version:4,balance_version:5,original_quantity:10,remaining_quantity:4,released_quantity:2,written_off_quantity:4,count_anchor:'32345678-1234-4234-8234-123456789abc',authority:'problem_center',movement_ids:['42345678-1234-4234-8234-123456789abc']}}});};}):baseGet(url,...args));
 const lookup='/api/v1/wms/location/resolve';const lookups:unknown[]=[];
 mockPost.mockImplementation(async(url,body,config)=>{if(url===lookup){lookups.push(body);expect(body).toEqual({scanned_value:'PB-BARCODE'});return {data:{location_code:'PB'}};}expect(url).toBe(`/api/v1/wms/problem-bin/registrations/${id}/write-off`);expect(config).toEqual(expect.objectContaining({_retry:true}));expect(body).toEqual(expect.objectContaining({mode:'quantity',representation:'aggregate_counted',variant_id:variant,quantity:2,expected_version:4,product_scan:'SKU'}));expect(body).not.toHaveProperty('lasyncro_unit_id');normalized={...body,registration_id:id,action:'write_off'};const {readSettlement}=await import('../../../../modules/problem-center/src/ui/problemBinResolutionRecovery');expect(readSettlement({shopId:1222,userId:7})?.request).toEqual(normalized);return {data:{}};});
 fireEvent.click(screen.getByRole('button',{name:'Investigate and settle Counted cap'}));fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB-BARCODE'}});fireEvent.change(screen.getByLabelText('Scan product label'),{target:{value:'SKU'}});fireEvent.change(screen.getByLabelText('Settlement quantity'),{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm quantity write-off'}));
 await waitFor(()=>expect(release).toBeDefined());expect(screen.getAllByText(/Remaining: 6/).length).toBeGreaterThan(0);await act(async()=>release());
 await screen.findByText(/Original: 10.*Remaining: 4.*Released: 2.*Written off: 4/);const writes=mockPost.mock.calls.filter(([url])=>url!==lookup);expect(lookups).toHaveLength(1);expect(writes).toHaveLength(1);expect(writes.every(([url])=>String(url).includes('/problem-bin/registrations/'))).toBe(true);
});
