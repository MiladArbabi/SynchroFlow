// SF-UX-GLOBAL-REPORTS-001 (L1.2) — Global TopNav Reports launcher. REGRESSION CONTRACT / RED.
// Decisions RP-D01..RP-D13: docs/blueprints/global-reports-decision-contract.md.
//
// Real TopnavbarContent + real ExportDrawer + real router. Commercial access is
// mocked only at its public boundary (useCommercialAccess), as in
// export-commercial-access.test.tsx — never a role shortcut.
//
// Cases marked GREEN CONTROL protect behaviour that already holds and must keep
// holding; every other case is expected RED until the launcher exists.
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import TopnavbarContent from 'layouts/AppLayout/TopnavbarContent';
import { QUICK_REPORTS } from '../../../../apps/frontend/src/config/exportReports';

let mockPhase = 'FT2_READY';
let mockRole = 'owner';
type Decision = { allowed: boolean; reason: string; requiredTier?: string };
const mockDecideCalls: string[] = [];
let mockDecide: (capabilityId: string) => Decision = () => ({ allowed: true, reason: 'ALLOWED' });

jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
    context: { tier: 'growth', modules: new Set<string>(), flags: new Set<string>() },
    isResolved: true,
    decide: (capabilityId: string) => { mockDecideCalls.push(capabilityId); return mockDecide(capabilityId); },
  }),
}));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));
jest.mock('@mui/material/styles', () => ({
  ...jest.requireActual('@mui/material/styles'),
  useColorScheme: () => ({ mode: 'light', setMode: jest.fn() }),
}));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, shop_id: 1, role: mockRole } }) }));
jest.mock('lifecycle/ShopLifecycleContext', () => ({ useShopLifecycle: () => ({ phase: mockPhase }) }));
jest.mock('contexts/integration/useIntegration', () => ({
  useIntegration: () => ({ isSyncComplete: true, integrationId: 1, refresh: jest.fn() }),
}));
jest.mock('pages/alerts/useAlerts', () => ({ useAlerts: () => ({ data: { data: [], meta: { total: 0, status: 'inbox' } } }) }));
jest.mock('hooks/useBillingUsage', () => ({ useBillingUsage: () => ({ data: null }) }));
jest.mock('components/OpsConsole', () => ({ OpsConsoleButton: () => <button type="button" data-testid="ops-console">Ops Console</button> }));
jest.mock('components/ShopifyConnectionBadge/ShopifyConnectionBadge', () => ({ ShopifyConnectionBadge: () => <div data-testid="shopify-connection-badge" /> }));
jest.mock('components/TrialCountdownChip', () => ({ TrialCountdownChip: () => <div data-testid="trial-chip" /> }));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn().mockResolvedValue({ data: {} }), post: jest.fn().mockResolvedValue({ data: 'stub' }) },
}));
jest.mock('api/entitlementDenial', () => ({ isEntitlementDenial: () => false }));

/** Underlying screen: counts mounts and holds local state, so remounts are observable. */
let pageMounts = 0;
let navigateRef: ReturnType<typeof useNavigate> | null = null;
function UnderlyingScreen() {
  React.useEffect(() => { pageMounts += 1; }, []);
  navigateRef = useNavigate();
  const loc = useLocation();
  const [note, setNote] = React.useState('');
  return (
    <main>
      <input aria-label="page-state" value={note} onChange={(e) => setNote(e.target.value)} />
      <output data-testid="location">{JSON.stringify({ p: loc.pathname, s: loc.search, h: loc.hash, st: loc.state })}</output>
    </main>
  );
}

function renderShell(entry: string | { pathname: string; search?: string; hash?: string; state?: unknown } = '/overview') {
  return render(
    <MemoryRouter initialEntries={[entry as any]}>
      <TopnavbarContent isEditing={false} onEditToggle={jest.fn()} onAddWidget={jest.fn()} onToggleSidenav={jest.fn()} />
      <UnderlyingScreen />
    </MemoryRouter>,
  );
}
const launcher = () => screen.getByRole('button', { name: 'Reports' });
const queryLauncher = () => screen.queryByRole('button', { name: 'Reports' });
const location = () => JSON.parse(screen.getByTestId('location').textContent!);
/** The ExportDrawer panel is always mounted by its consumers; "open" is its on-screen transform. */
function drawerPanel(): HTMLElement | null {
  const heading = screen.queryByText('Export data');
  return heading ? (heading.parentElement!.parentElement as HTMLElement) : null;
}
const drawerOpen = () => { const p = drawerPanel(); return !!p && getComputedStyle(p).transform === 'translateX(0)'; };

beforeEach(() => {
  mockPhase = 'FT2_READY'; mockRole = 'owner'; pageMounts = 0; mockDecideCalls.length = 0;
  mockDecide = () => ({ allowed: true, reason: 'ALLOWED' });
});

describe('RP-D01 / RP-D09 — persistent launcher on eligible screens', () => {
  it.each(['/overview', '/orders/flow', '/inventory', '/returns', '/warehouse/operations', '/suppliers-portal/receive'])(
    'owner sees a keyboard-reachable Reports button in TopNav on %s',
    (path) => {
      renderShell(path);
      expect(launcher().tagName).toBe('BUTTON');
    },
  );
  it('admin sees the same launcher (RP-D11: no new role gate)', () => {
    mockRole = 'admin';
    renderShell();
    expect(launcher()).toBeInTheDocument();
  });
});

describe('RP-D02 / RP-D03 — opens the existing ExportDrawer in place', () => {
  it('opens the canonical drawer without navigation, remount or loss of page state', () => {
    renderShell({ pathname: '/orders/flow', search: '?status=blocked', hash: '#row-4', state: { from: 'test' } });
    fireEvent.change(screen.getByLabelText('page-state'), { target: { value: 'kept' } });
    expect(drawerOpen()).toBe(false);
    fireEvent.click(launcher());
    expect(drawerOpen()).toBe(true);
    expect(location()).toEqual({ p: '/orders/flow', s: '?status=blocked', h: '#row-4', st: { from: 'test' } });
    expect(pageMounts).toBe(1);
    expect(screen.getByLabelText('page-state')).toHaveValue('kept');
  });
});

describe('RP-D04 / RP-D12 / OD-1 — canonical registry reuse, exactly four global reports', () => {
  // OD-1 (ratified): the launcher filters the canonical registry by id.
  const GLOBAL = ['orders-all', 'orders-outbound', 'returns', 'products'];
  it('shows exactly All Orders, Shipped Orders, Returns Analysis and Inventory Valuation, in registry order', () => {
    renderShell();
    fireEvent.click(launcher());
    const allTitles = QUICK_REPORTS.map((r) => r.title);
    const shown = within(drawerPanel()!).getAllByText(new RegExp(`^(${allTitles.map((t) => t.replace(/[&]/g, '\\$&')).join('|')})$`)).map((n) => n.textContent);
    expect(shown).toEqual(QUICK_REPORTS.filter((r) => GLOBAL.includes(r.id)).map((r) => r.title));
    expect(shown).toEqual(['All Orders', 'Shipped Orders', 'Returns Analysis', 'Inventory Valuation']);
    expect(within(drawerPanel()!).queryByText('Finances & Margin')).toBeNull();
  });
  // Correction to Attempt 1: Finances & Margin is commented out of the registry
  // (EXP-FINANCES-ORPHANED-139), so the canonical registry already holds four.
  // The launcher's explicit reportIds keeps the global scope pinned if it returns.
  it('the canonical registry itself is unchanged (four active reports, all exports.core)', () => {
    expect(QUICK_REPORTS.map((r) => r.id)).toEqual(['orders-all', 'orders-outbound', 'returns', 'products']);
    expect(new Set(QUICK_REPORTS.map((r) => r.capabilityId))).toEqual(new Set(['exports.core']));
  });
});

describe('RP-D08 / RP-D11 — existing export entitlements enforced through the launcher', () => {
  it('consults the canonical decisions for every report and for custom columns', () => {
    renderShell();
    fireEvent.click(launcher());
    expect(mockDecideCalls).toEqual(expect.arrayContaining(['exports.core', 'exports.column_selection']));
  });
  it('a denied exports.core decision locks every report with its own required tier', () => {
    mockDecide = (id) => (id === 'exports.core' ? { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'core' } : { allowed: true, reason: 'ALLOWED' });
    renderShell();
    fireEvent.click(launcher());
    expect(within(drawerPanel()!).getAllByText('core+')).toHaveLength(4);
  });
});

describe('RP-D05 — explicit Settings → Reports handoff retained', () => {
  it('"Go to Reports →" closes the drawer and navigates to /settings/reports', () => {
    renderShell('/inventory');
    fireEvent.click(launcher());
    fireEvent.click(screen.getByRole('button', { name: 'Go to Reports →' }));
    expect(location().p).toBe('/settings/reports');
    expect(drawerOpen()).toBe(false);
  });
});

describe('RP-D13 — dismissal restores the originating screen', () => {
  it('close button dismisses the drawer; route, query, hash, state and page state unchanged', () => {
    renderShell({ pathname: '/returns', search: '?tab=items', hash: '#r1' });
    fireEvent.change(screen.getByLabelText('page-state'), { target: { value: 'kept' } });
    fireEvent.click(launcher());
    fireEvent.click(screen.getByRole('button', { name: 'Close export drawer' }));
    expect(drawerOpen()).toBe(false);
    expect(location()).toMatchObject({ p: '/returns', s: '?tab=items', h: '#r1' });
    expect(pageMounts).toBe(1);
    expect(screen.getByLabelText('page-state')).toHaveValue('kept');
  });
  it('the launcher reopens the drawer after dismissal and after in-app navigation', () => {
    renderShell('/overview');
    fireEvent.click(launcher());
    fireEvent.click(screen.getByRole('button', { name: 'Close export drawer' }));
    act(() => { navigateRef!('/inventory'); });
    fireEvent.click(launcher());
    expect(drawerOpen()).toBe(true);
    expect(location().p).toBe('/inventory');
  });
});

describe('RP-D13 — existing TopNav controls preserved; launcher sits with global controls', () => {
  it('Ops Console stays and Reports is its adjacent global control', () => {
    renderShell();
    const ops = screen.getByTestId('ops-console');
    expect(ops).toBeInTheDocument();
    expect(launcher().parentElement).toBe(ops.parentElement);
  });
});

describe('RP-D09 / lifecycle — GREEN CONTROL: no launcher outside FT2', () => {
  it.each(['FT1', 'FT1_READY', 'FT0'])('phase %s renders no Reports launcher', (phase) => {
    mockPhase = phase;
    renderShell();
    expect(queryLauncher()).toBeNull();
  });
});

describe('OD-2 — accessible drawer semantics, Escape and focus restoration', () => {
  it('open drawer is a modal dialog named "Export data", portalled outside the TopNav, with focus inside', () => {
    const { container } = renderShell();
    fireEvent.click(launcher());
    const dialog = screen.getByRole('dialog', { name: 'Export data' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(launcher()).toHaveAttribute('aria-expanded', 'true');
  });
  it('closed drawer exposes no dialog or aria-modal (never blocks other overlays such as Free Scan)', () => {
    renderShell();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    fireEvent.click(launcher());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });
  it('Escape closes the drawer and restores focus to the Reports trigger; origin unchanged', () => {
    renderShell({ pathname: '/inventory', search: '?q=1', hash: '#h' });
    launcher().focus();
    fireEvent.click(launcher());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(drawerOpen()).toBe(false);
    expect(document.activeElement).toBe(launcher());
    expect(location()).toMatchObject({ p: '/inventory', s: '?q=1', h: '#h' });
    expect(pageMounts).toBe(1);
  });
  it('nested column picker: keyboard-reachable button; first Escape closes the picker, second closes the drawer', () => {
    renderShell();
    fireEvent.click(launcher());
    const picker = within(screen.getByRole('dialog')).getAllByRole('button', { name: /columns/i })[0];
    fireEvent.click(picker);
    expect(picker).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(picker, { key: 'Escape' });
    expect(picker).toHaveAttribute('aria-expanded', 'false');
    expect(drawerOpen()).toBe(true);
    fireEvent.keyDown(picker, { key: 'Escape' });
    expect(drawerOpen()).toBe(false);
  });
});
