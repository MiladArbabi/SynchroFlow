// WAREHOUSE-FOCUS-SHELL-01B
//
// Operators have no SideNav, so WmsFT2Page keeps their Warehouse route bar
// across brief and recovered focus URLs, hides it during active execution,
// and preserves the routed content. AppLayout owns focus-mode shell navigation.
//
// CommercialGate, ModuleTabBar, and the lazy-loaded WmsOperationsPage/
// WmsAnalyticsPage are stubbed so the only variable under test is
// WmsFT2Page's own tab-bar gating logic — same isolation precedent as
// tests/unit/ui/layouts/AppLayout.warehouseFocus.test.tsx.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import WmsFT2Page from '../../../../apps/frontend/src/pages/ft2-pages/WmsFT2Page';
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({user: {id: 1, shop_id: 1, role: 'operator'}}) }));

// SF-CI-EFFICIENCY-002 F: full-shape entitlements (useCommercialAccess reads snapshot/hasResolved).
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));

// SF-CI-EFFICIENCY-002 F: shared shell-child stubs (see __fixtures__/shellStubs).
jest.mock('pages/problem-center/useProblemCenterAccess', () => require('../__fixtures__/shellStubs').problemCenterAccess);

jest.mock('../../../../apps/frontend/src/components/CommercialGate', () => ({
  CommercialGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('../../../../apps/frontend/src/components/ModuleTabBar', () => ({
  ModuleTabBar: () => <div data-testid="module-tab-bar-stub" />,
}));

jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsOperationsPage', () => ({
  __esModule: true,
  default: () => <div data-testid="wms-operations-content-stub" />,
}));

jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsAnalyticsPage', () => ({
  __esModule: true,
  default: () => <div data-testid="wms-analytics-content-stub" />,
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[`/warehouse/operations${path.slice(1)}`]}>
      <Routes><Route path="/warehouse/*" element={<WmsFT2Page />} /></Routes>
    </MemoryRouter>
  );
}

describe('WAREHOUSE-FOCUS-SHELL-01B — WmsFT2Page module tab bar execution focus', () => {
  it('Stow Brief (stowTaskId only, no warehouseFocus): module tabs visible', async () => {
    renderAt('/?stowTaskId=task-a');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('Active Stow (warehouseFocus=stow + stowTaskId): module tabs absent, execution content preserved', async () => {
    renderAt('/?stowTaskId=task-a&stowStep=location&warehouseFocus=stow');

    expect(screen.queryByTestId('module-tab-bar-stub')).not.toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('Receive Brief (receiveJobId only, no warehouseFocus): module tabs visible', async () => {
    renderAt('/?receiveJobId=job-a');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('Active Receive (warehouseFocus=receive + receiveJobId): module tabs absent, execution content preserved', async () => {
    renderAt('/?receiveJobId=job-a&warehouseFocus=receive');

    expect(screen.queryByTestId('module-tab-bar-stub')).not.toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('removing warehouseFocus (session exit) restores the module tab bar', async () => {
    // Two independent mounts, one per URL — react-router's MemoryRouter only
    // honors initialEntries at mount, so this proves the same WmsFT2Page
    // gating logic responds correctly to "no warehouseFocus" the same way
    // exit's setSearchParams({}, { replace: true }) would leave the URL,
    // without depending on rerender semantics.
    const before = render(
      <MemoryRouter initialEntries={['/warehouse/operations?stowTaskId=task-a&warehouseFocus=stow']}>
        <Routes><Route path="/warehouse/*" element={<WmsFT2Page />} /></Routes>
      </MemoryRouter>
    );
    expect(within(before.container).queryByTestId('module-tab-bar-stub')).not.toBeInTheDocument();
    before.unmount();

    const after = render(
      <MemoryRouter initialEntries={['/warehouse/operations']}>
        <Routes><Route path="/warehouse/*" element={<WmsFT2Page />} /></Routes>
      </MemoryRouter>
    );
    expect(await within(after.container).findByTestId('module-tab-bar-stub')).toBeInTheDocument();
    expect(await within(after.container).findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('warehouseFocus=stow with no stowTaskId (stale/edited URL) does not hide tabs', () => {
    renderAt('/?warehouseFocus=stow');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
  });

  it('warehouseFocus=stow with a mismatched receiveJobId does not hide tabs', () => {
    renderAt('/?receiveJobId=job-a&warehouseFocus=stow');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
  });

  it('unfocused count URL (countTaskId only, no warehouseFocus — e.g. after fail-open): module tabs visible', async () => {
    renderAt('/?countTaskId=count-a');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('Active Count (warehouseFocus=count + countTaskId): module tabs absent, execution content preserved', async () => {
    renderAt('/?countTaskId=count-a&warehouseFocus=count');

    expect(screen.queryByTestId('module-tab-bar-stub')).not.toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('warehouseFocus=count with no countTaskId does not hide tabs', () => {
    renderAt('/?warehouseFocus=count');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
  });

});

// WAREHOUSE-SESSION-FOCUS-02A — Pick is execution-focused from the Pick Brief
// onward (canonical /wms?batchId=<id>&warehouseFocus=pick). The module tab bar
// is hidden for a focused Pick exactly as for Stow/Receive/Count; a stale
// warehouseFocus=pick without batchId must not hide it.
describe('WAREHOUSE-SESSION-FOCUS-02A — WmsFT2Page module tab bar for focused Pick', () => {
  it('focused Pick (warehouseFocus=pick + batchId): module tabs absent, execution content preserved', async () => {
    renderAt('/?batchId=batch-a&warehouseFocus=pick');

    expect(screen.queryByTestId('module-tab-bar-stub')).not.toBeInTheDocument();
    expect(await screen.findByTestId('wms-operations-content-stub')).toBeInTheDocument();
  });

  it('warehouseFocus=pick with no batchId (stale/edited URL) does not hide tabs', () => {
    renderAt('/?warehouseFocus=pick');

    expect(screen.getByTestId('module-tab-bar-stub')).toBeInTheDocument();
  });
});
