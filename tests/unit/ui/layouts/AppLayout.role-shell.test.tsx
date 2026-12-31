// tests/unit/ui/layouts/AppLayout.role-shell.test.tsx
//
// INVENTORY INTELLIGENCE RED-D — ratified role-driven application shell.
//
//   OWNER / ADMIN — topnav + sidenav + routed content
//   OPERATOR      — NO topnav, NO sidenav; routed task content still renders
//
// The operator absence is role-driven, independent of the execution-focus
// URL params (warehouseFocus / stowTaskId / receiveJobId), which keep their
// own contract in AppLayout.warehouseFocus.test.tsx. The shell enforces the
// rule itself; navigation filtering (resolveNavigation) is not the mechanism.
//
// Harness mirrors AppLayout.warehouseFocus.test.tsx: topnav/sidenav contents,
// banners and lifecycle are stubbed so the only variables are role and URL.

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AppLayout from 'layouts/AppLayout';

let mockRole: 'owner' | 'admin' | 'operator' = 'owner';

// GH-1222: stable references so the operator session-control interaction
// (POST /api/v1/auth/logout → AuthContext.logout() → /login) can be asserted.
const mockLogout = jest.fn();
const mockPost = jest.fn();
const OPERATOR_IDENTITY = {
  first_name: 'Olive',
  last_name: 'Operator',
  email: 'olive.operator@example.test',
};

// RED-E: entitlement + health inputs are configurable so the commercial and
// health banner conditions can be exercised. Defaults keep every banner off,
// exactly as the original cases in this file were written.
type MockEntitlements = {
  trialEndsAt: string | null;
  tier: string;
  shopId?: number;
  subscriptionStatus?: string;
  trialExpiry?: { transitionId: string; expiredAt: string };
};
let mockEntitlements: MockEntitlements = { trialEndsAt: null, tier: 'growth' };
let mockSystemHealthData: { status: string; snapshot?: { lag_seconds: number } } | null = null;

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: jest.fn().mockResolvedValue({ data: {} }),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

jest.mock('lifecycle/ShopLifecycleContext', () => ({
  useShopLifecycle: () => ({ phase: 'FT2_READY' }),
}));

jest.mock('contexts/EntitlementsContext', () => ({
  // L1.3: AppLayout now mounts the Free Scan owner, which reads the full
  // entitlement snapshot; the shared shell fixture supplies the missing fields.
  useEntitlements: () => require('../__fixtures__/shellStubs').entitlements(mockEntitlements),
}));

jest.mock('hooks/useSystemHealth', () => ({
  useSystemHealth: () => ({ data: mockSystemHealthData }),
}));

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    logout: mockLogout,
    user: { id: 1, shop_id: 1, role: mockRole, ...OPERATOR_IDENTITY },
  }),
}));

jest.mock('hooks/useIdleTimeout', () => ({
  useIdleTimeout: jest.fn(),
}));

jest.mock('routes', () => ({ __esModule: true, default: [] }));

jest.mock('components/SystemHealthBanner', () => ({
  SystemHealthBanner: () => <div data-testid="system-health-banner-stub" />,
}));

jest.mock('components/TrialCountdownBanner', () => ({
  TrialCountdownBanner: () => <div data-testid="trial-banner-stub" />,
}));

// Present only when AppLayout asks it to show — mirrors the real show prop.
jest.mock('components/PostTrialInterstitial', () => ({
  PostTrialInterstitial: ({ show }: { show: boolean }) =>
    show ? <div data-testid="post-trial-stub" /> : null,
}));

jest.mock('layouts/AppLayout/SidenavContent', () => ({
  __esModule: true,
  default: () => <div data-testid="sidenav-stub" />,
}));

jest.mock('layouts/AppLayout/TopnavbarContent', () => ({
  __esModule: true,
  default: () => <div data-testid="topnav-stub" />,
}));

beforeEach(() => {
  mockEntitlements = { trialEndsAt: null, tier: 'growth' };
  mockSystemHealthData = null;
  mockLogout.mockReset();
  mockPost.mockReset();
  mockPost.mockResolvedValue({ data: {} });
});

const DAY = 24 * 60 * 60 * 1000;
/** Existing trial-banner eligibility: an active trial end date. */
const ACTIVE_TRIAL: MockEntitlements = { trialEndsAt: new Date(Date.now() + 5 * DAY).toISOString(), tier: 'growth' };
/** Existing post-trial eligibility: starter, trial ended within the last 7 days. */
const POST_TRIAL: MockEntitlements = {
  trialEndsAt: null,
  tier: 'starter',
  shopId: 1,
  subscriptionStatus: 'active',
  trialExpiry: {
    transitionId: '101',
    expiredAt: new Date(Date.now() - 2 * DAY).toISOString(),
  },
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppLayout>
        <div data-testid="page-content" />
      </AppLayout>
    </MemoryRouter>
  );
}

describe('AppLayout role shell — OWNER / ADMIN keep the full application shell', () => {
  it.each(['owner', 'admin'] as const)('%s on /inventory: topnav, sidenav and routed content', (role) => {
    mockRole = role;
    renderAt('/inventory');

    expect(screen.getByTestId('topnav-stub')).toBeInTheDocument();
    expect(screen.getByTestId('sidenav-stub')).toBeInTheDocument();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });
});

describe('AppLayout role shell — OPERATOR gets no topnav and no sidenav', () => {
  beforeEach(() => {
    mockRole = 'operator';
  });

  it('operator on ordinary /wms (no execution focus): no topnav, no sidenav, task content present', () => {
    renderAt('/wms');

    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });

  it('operator on a /wms sub-route: still no topnav or sidenav', () => {
    renderAt('/wms/pick');

    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });

  it('operator in a focused execution session: still no topnav or sidenav', () => {
    renderAt('/wms?warehouseFocus=stow&stowTaskId=task-1');

    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// RED-E — operator commercial chrome vs execution-relevant health.
// Trial countdown and post-trial interstitial are owner/admin commercial
// chrome; operators cannot act on billing (ProtectedRoute keeps them on /wms).
// An unhealthy system-health banner stays visible to operators.
// ---------------------------------------------------------------------------

describe('AppLayout role shell — commercial chrome stays with OWNER / ADMIN', () => {
  // Since 2026-10-06 (9a615ac25) the trial/billing setup prompt is owned by
  // the Sidenav (tests/unit/ui/layouts/SidenavContent.billing-setup-card.test.tsx);
  // the shell keeps that commercial chrome host for OWNER / ADMIN and renders
  // no standalone trial banner of its own.
  it.each(['owner', 'admin'] as const)('%s: keeps the sidenav commercial chrome host during an active trial', (role) => {
    mockRole = role;
    mockEntitlements = ACTIVE_TRIAL;
    renderAt('/inventory');

    expect(screen.getByTestId('sidenav-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('trial-banner-stub')).toBeNull();
  });

  it.each(['owner', 'admin'] as const)('%s: post-trial interstitial remains eligible after a recent trial end', (role) => {
    mockRole = role;
    mockEntitlements = POST_TRIAL;
    renderAt('/inventory');

    expect(screen.getByTestId('post-trial-stub')).toBeInTheDocument();
  });
});

describe('AppLayout role shell — OPERATOR loses commercial chrome, keeps health', () => {
  beforeEach(() => {
    mockRole = 'operator';
  });

  it.each(['/wms', '/wms?warehouseFocus=stow&stowTaskId=task-1'])(
    'operator on %s: no trial countdown banner during an active trial',
    (path) => {
      mockEntitlements = ACTIVE_TRIAL;
      renderAt(path);

      expect(screen.queryByTestId('trial-banner-stub')).toBeNull();
      expect(screen.getByTestId('page-content')).toBeInTheDocument();
    }
  );

  it('operator on /wms: no post-trial interstitial after a recent trial end', () => {
    mockEntitlements = POST_TRIAL;
    renderAt('/wms');

    expect(screen.queryByTestId('post-trial-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });

  it('operator on /wms: an unhealthy system-health banner stays visible', () => {
    mockSystemHealthData = { status: 'critical', snapshot: { lag_seconds: 600 } };
    renderAt('/wms');

    expect(screen.getByTestId('system-health-banner-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// GH-1222 / TIER-07 — operator minimal session control.
//
// Ratified: an operator keeps NO topnav and NO sidenav, but MUST keep a
// minimal persistent authenticated identity and an explicit Log out, on
// ordinary /wms AND during focused execution. Log out inherits the canonical
// SidenavContent semantics: POST /api/v1/auth/logout (failure non-fatal) →
// AuthContext.logout() → /login. No billing/settings/theme/app navigation is
// restored. The control's DOM shape is not frozen: it may be a direct button
// or sit behind an identity-labelled account trigger.
// ---------------------------------------------------------------------------

const IDENTITY_TEXT = /Olive Operator|olive\.operator@example\.test/;
const LOG_OUT_NAME = /log out/i;

function renderAtWithLogin(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<div data-testid="login-page" />} />
        <Route
          path="*"
          element={
            <AppLayout>
              <div data-testid="page-content" />
            </AppLayout>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

/** Visible operator identity (name or email) anywhere in the shell. */
function operatorIdentity(): HTMLElement | null {
  return screen.queryAllByText(IDENTITY_TEXT)[0] ?? null;
}

/**
 * The explicit Log out control: directly exposed, or reached by opening the
 * operator's identity/account trigger. Returns null when neither exists.
 */
function findLogOutControl(): HTMLElement | null {
  const direct = () =>
    screen.queryByRole('button', { name: LOG_OUT_NAME }) ??
    screen.queryByRole('menuitem', { name: LOG_OUT_NAME });
  const found = direct();
  if (found) return found;

  const trigger = screen
    .queryAllByRole('button')
    .find((el) => IDENTITY_TEXT.test(el.textContent ?? '') || IDENTITY_TEXT.test(el.getAttribute('aria-label') ?? ''));
  if (!trigger) return null;
  fireEvent.click(trigger);
  return direct();
}

describe('GH-1222 A — OPERATOR keeps a minimal session control without app chrome', () => {
  beforeEach(() => {
    mockRole = 'operator';
  });

  it('A1 EXPECTED RED: operator on ordinary /wms — no topnav/sidenav, content, identity and explicit Log out', () => {
    renderAt('/wms');

    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
    expect(operatorIdentity()).not.toBeNull();
    expect(findLogOutControl()).not.toBeNull();
  });

  it('A2 EXPECTED RED: operator during focused execution — still no chrome, identity and Log out remain', () => {
    renderAt('/wms?warehouseFocus=stow&stowTaskId=task-1');

    expect(screen.queryByTestId('topnav-stub')).toBeNull();
    expect(screen.queryByTestId('sidenav-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
    expect(operatorIdentity()).not.toBeNull();
    expect(findLogOutControl()).not.toBeNull();
  });

  it('A3 EXPECTED RED: Log out posts /api/v1/auth/logout, calls AuthContext.logout() and lands on /login', async () => {
    renderAtWithLogin('/wms');

    const control = findLogOutControl();
    expect(control).not.toBeNull();
    await act(async () => {
      fireEvent.click(control as HTMLElement);
    });

    await waitFor(() => expect(screen.getByTestId('login-page')).toBeInTheDocument());
    // Revocation (POST /api/v1/auth/logout) is owned by AuthContext.logout():
    // tests/unit/ui/auth/AuthContext.logout-revocation.test.tsx.
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  // A3b (failed revocation is non-fatal) is owned by AuthContext.logout() and
  // asserted in tests/unit/ui/auth/AuthContext.logout-revocation.test.tsx.
});

describe('GH-1222 A4 — OWNER / ADMIN shell is unchanged on Warehouse routes', () => {
  it.each(['owner', 'admin'] as const)('A4 GREEN CONTROL: %s on /wms keeps topnav, sidenav and routed content', (role) => {
    mockRole = role;
    renderAt('/wms');

    expect(screen.getByTestId('topnav-stub')).toBeInTheDocument();
    expect(screen.getByTestId('sidenav-stub')).toBeInTheDocument();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });
});


describe('F4 — authoritative expiry eligibility', () => {
  beforeEach(() => {
    mockRole = 'owner';
  });

  it.each([
    ['never-trialed Basic', { trialExpiry: undefined }],
    ['paid activation', { tier: 'core' }],
    ['cancellation', { subscriptionStatus: 'canceled' }],
    ['missing workspace', { shopId: undefined }],
    ['expired visibility window', {
      trialExpiry: {
        transitionId: '101',
        expiredAt: new Date(Date.now() - 8 * DAY).toISOString(),
      },
    }],
    ['future expiry', {
      trialExpiry: {
        transitionId: '101',
        expiredAt: new Date(Date.now() + DAY).toISOString(),
      },
    }],
  ] as const)('suppresses feedback for %s', (_label, overrides) => {
    mockEntitlements = { ...POST_TRIAL, ...overrides };
    renderAt('/inventory');

    expect(screen.queryByTestId('post-trial-stub')).toBeNull();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });
});


test('operator session control does not expose Account', () => {
  mockRole = 'operator';
  render(<MemoryRouter initialEntries={['/warehouse/operations']}><AppLayout><div /></AppLayout></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
});

describe('MAP-05 P6-C C4: the Sidenav chord and hint on the real layout', () => {
const touch = (matches: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: (query: string) => ({
  matches: matches && query.includes('hover: none'), media: query, onchange: null, addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
  const original = window.matchMedia;
  beforeEach(() => { mockRole = 'owner'; });
  afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: original }); });
  const chord = () => fireEvent.keyDown(window, { key: 'B', ctrlKey: true, shiftKey: true });
  const handle = (container: HTMLElement) => container.querySelector('.lucide-chevron-left')!.parentElement as HTMLElement;

  it('P6C-C4-1: toggles the saved Sidenav state both ways', () => {
    localStorage.setItem('sidenavState', 'EXPANDED');
    renderAt('/overview');
    act(() => { chord(); });
    expect(localStorage.getItem('sidenavState')).toBe('COMPACT');
    act(() => { chord(); });
    expect(localStorage.getItem('sidenavState')).toBe('EXPANDED');
  });

  it.each([[false, 'Toggle sidebar (Ctrl+Shift+B)'], [true, 'Toggle sidebar']])('P6C-C4-4: touch-only %s shows "%s"', async (isTouch, text) => {
    touch(isTouch);
    const { container } = renderAt('/overview');
    fireEvent.mouseOver(handle(container));
    expect((await screen.findByRole('tooltip')).textContent).toBe(text);
  });
});
