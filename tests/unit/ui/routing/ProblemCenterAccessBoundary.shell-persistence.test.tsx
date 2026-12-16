// SF-UX-MAP-CONSOLIDATION-001 Attempt 2M.8 — authenticated shell persistence.
//
// ProtectedRoute wraps AuthenticatedAppShell (App.tsx `/*`). A page-specific
// access check there replaces the whole shell (providers, AppLayout, SideNav)
// while that page's access is unresolved, remounting it on ordinary internal
// navigation. The Problem Center grant check belongs inside the persistent
// shell, around the destination content only.
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import ProtectedRoute from 'components/ProtectedRoute';

type Access = { resolved: boolean; canAccess: boolean };
let mockAccess: Access = { resolved: false, canAccess: false };
const mockAccessCalls: boolean[] = [];
jest.mock('../../../../apps/frontend/src/pages/problem-center/useProblemCenterAccess', () => ({
  useProblemCenterAccess: (active = true) => {
    mockAccessCalls.push(active);
    return active ? mockAccess : { resolved: false, canAccess: false };
  },
}));
let mockRole: 'owner' | 'admin' | 'operator' = 'owner';
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ isLoggedIn: true, isLoading: false, accessToken: 't', user: { id: 1, shop_id: 1, role: mockRole } }),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const loadBoundary = () => require('../../../../apps/frontend/src/pages/problem-center/ProblemCenterAccessBoundary').ProblemCenterAccessBoundary;

let shellMounts = 0;
let navigateRef: ReturnType<typeof useNavigate> | null = null;
function Shell({ withBoundary }: { withBoundary: boolean }) {
  React.useEffect(() => { shellMounts += 1; }, []);
  navigateRef = useNavigate();
  const loc = useLocation();
  const Boundary = withBoundary ? loadBoundary() : ({ children }: any) => <>{children}</>;
  return (
    <div data-testid="shell">
      <nav data-testid="sidenav" />
      <output data-testid="location">{JSON.stringify({ p: loc.pathname, s: loc.search, h: loc.hash, st: loc.state })}</output>
      <Routes>
        <Route path="/warehouse/operations" element={<div data-testid="operations" />} />
        <Route path="/warehouse/problem-center/*" element={<Boundary><div data-testid="problem-content" /></Boundary>} />
        <Route path="/warehouse" element={<div data-testid="warehouse-root" />} />
      </Routes>
    </div>
  );
}
function renderApp(path: string, withBoundary = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/*" element={<ProtectedRoute><Shell withBoundary={withBoundary} /></ProtectedRoute>} /></Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => { shellMounts = 0; mockAccess = { resolved: false, canAccess: false }; mockRole = 'owner'; mockAccessCalls.length = 0; });

describe('ProtectedRoute does not own page-specific access', () => {
  it.each(['owner', 'admin', 'operator'] as const)(
    '%s: shell stays mounted navigating Operations → Problem Center while access is unresolved',
    (role) => {
      mockRole = role;
      renderApp('/warehouse/operations');
      expect(shellMounts).toBe(1);
      act(() => { navigateRef!('/warehouse/problem-center?x=1#h', { state: { from: 'ops' } }); });
      expect(screen.getByTestId('shell')).toBeInTheDocument();
      expect(screen.getByTestId('sidenav')).toBeInTheDocument();
      expect(shellMounts).toBe(1);
      expect(screen.queryByText('Checking Problem Center access…')).toBeNull();
    },
  );

  it('never asks the Problem Center access endpoint from the auth guard', () => {
    renderApp('/warehouse/problem-center');
    expect(mockAccessCalls.every((a) => a === false)).toBe(true);
  });
});

describe('ProblemCenterAccessBoundary — contained, fail-closed', () => {
  it('unresolved: loading inside destination content, protected content not mounted, shell persists', () => {
    renderApp('/warehouse/operations', true);
    act(() => { navigateRef!('/warehouse/problem-center'); });
    expect(shellMounts).toBe(1);
    expect(screen.getByTestId('sidenav')).toBeInTheDocument();
    expect(screen.getByText('Checking Problem Center access…')).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('problem-content')).toBeNull();
  });

  it('granted: content renders with query, hash and state preserved, shell not remounted', () => {
    mockAccess = { resolved: true, canAccess: true };
    renderApp('/warehouse/operations', true);
    act(() => { navigateRef!('/warehouse/problem-center?x=1#h', { state: { from: 'ops' } }); });
    expect(screen.getByTestId('problem-content')).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('location').textContent!)).toEqual({ p: '/warehouse/problem-center', s: '?x=1', h: '#h', st: { from: 'ops' } });
    expect(shellMounts).toBe(1);
  });

  it.each(['operator', 'owner'] as const)('%s denied: redirects to /warehouse before protected content mounts', (role) => {
    mockRole = role;
    mockAccess = { resolved: true, canAccess: false };
    renderApp('/warehouse/problem-center', true);
    expect(screen.queryByTestId('problem-content')).toBeNull();
    expect(screen.getByTestId('warehouse-root')).toBeInTheDocument();
  });

  it('revocation while mounted unmounts content and redirects; shell persists', () => {
    mockAccess = { resolved: true, canAccess: true };
    const view = renderApp('/warehouse/operations', true);
    act(() => { navigateRef!('/warehouse/problem-center'); });
    expect(screen.getByTestId('problem-content')).toBeInTheDocument();
    mockAccess = { resolved: true, canAccess: false };
    view.rerender(
      <MemoryRouter initialEntries={['/warehouse/problem-center']}>
        <Routes><Route path="/*" element={<ProtectedRoute><Shell withBoundary /></ProtectedRoute>} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('problem-content')).toBeNull();
    expect(screen.getByTestId('warehouse-root')).toBeInTheDocument();
  });

  it('operator route admission is still enforced by ProtectedRoute (role, not grant)', () => {
    mockRole = 'operator';
    renderApp('/warehouse/analytics', true);
    expect(JSON.parse(screen.getByTestId('location').textContent!).p).toBe('/warehouse');
  });
});
