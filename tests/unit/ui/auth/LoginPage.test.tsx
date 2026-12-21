// tests/unit/ui/auth/LoginPage.test.tsx
//
// AUTH-LOGOUT-HANG-01 regression.
//
// Production defect: after an authenticated user clicks Logout, the SPA
// client-side navigates to /login (no document reload). LoginPage lazily
// imported its only auth form (`import('./jwt/AuthLogin')`); when that hashed
// chunk request failed (e.g. superseded by a deploy) the loader only
// console.error'd, so the form slot stayed on <CircularProgress> forever and
// only a manual reload recovered it.
//
// Contract: the usable login form must be on LoginPage's stable render path —
// no module-loader transition, no loader-owned spinner — while the existing
// already-authenticated redirect still works.

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { AuthProvider, useAuth } from 'contexts/AuthContext';
import { clearToken } from 'utils/authStore';
import LoginPage from 'pages/authentication/LoginPage';

// The JWT auth form carries formik/yup/network dependencies that are not the
// subject of this test. Stub it with a synchronous marker so the assertions
// target LoginPage's own render path, not the form internals.
jest.mock('pages/authentication/jwt/AuthLogin', () => ({
  __esModule: true,
  default: () => <div data-testid="jwt-auth-login-form">jwt auth form</div>,
}));

jest.mock('posthog-js/react', () => ({
  __esModule: true,
  usePostHog: () => ({}),
}));

jest.mock('posthog-js', () => ({ __esModule: true, default: {} }));

jest.mock('api/axiosConfig', () => {
  const actual = jest.requireActual('api/axiosConfig');
  return {
    ...actual,
    axiosInstance: { post: jest.fn(), get: jest.fn() },
  };
});

function AuthenticatedRecoveryMarker() {
  const { isLoggedIn } = useAuth();
  const { search } = useLocation();
  return <div data-testid="connections-marker"
    data-authenticated={String(isLoggedIn)}>{search}</div>;
}

const renderLoginAt = (path = '/login') =>
  render(
    <ThemeProvider theme={createTheme()}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/overview" element={<div data-testid="overview-marker" />} />
            <Route path="/settings/connections" element={<AuthenticatedRecoveryMarker />} />
            <Route path="*" element={<div data-testid="other-route-marker" />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </ThemeProvider>
  );

describe('AUTH-LOGOUT-HANG-01 — LoginPage keeps the auth form on the stable render path', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearToken();
    jest.clearAllMocks();
  });

  it('A. renders the usable auth form on the first commit, with no async module-loader step', () => {
    renderLoginAt('/login');

    // Synchronous: no await / waitFor. Pre-fix this is absent until the
    // dynamic import() of ./jwt/AuthLogin resolves on a later tick (or never).
    expect(screen.getByTestId('jwt-auth-login-form')).toBeInTheDocument();
    // Existing login chrome/copy still renders.
    expect(screen.getByText(/let's sync up/i)).toBeInTheDocument();
  });

  it('D. SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: a refused Shopify launch explains who may open the app and keeps sign-in available', () => {
    renderLoginAt('/login?connect=access_denied');
    const guidance = screen.getByTestId('shopify-access-denied');
    expect(guidance).toHaveTextContent(/only the verified shopify store owner/i);
    expect(guidance).toHaveTextContent(/ask your store owner for an invitation/i);
    expect(screen.getByTestId('jwt-auth-login-form')).toBeInTheDocument();
  });

  it('F. an owner needing verified linkage is told how to recover: password sign-in or support verification', () => {
    renderLoginAt('/login?connect=access_denied&reason=owner_linkage');
    const guidance = screen.getByTestId('shopify-owner-linkage-required');
    expect(guidance).toHaveTextContent(/sign in below with your lasyncro email and password/i);
    expect(guidance).toHaveTextContent(/contact lasyncro support to verify store ownership/i);
    expect(screen.queryByTestId('shopify-access-denied')).not.toBeInTheDocument();
    expect(screen.getByTestId('jwt-auth-login-form')).toBeInTheDocument();
  });

  it('G. SF-L2-SHOPIFY-SESSION-HANDOFF-001 SH-07: a failed Shopify handoff tells the merchant to relaunch from Shopify Admin', () => {
    renderLoginAt('/login?connect=access_denied&reason=relaunch');
    const guidance = screen.getByTestId('shopify-handoff-relaunch');
    expect(guidance).toHaveTextContent(/open lasyncro again from shopify admin/i);
    expect(screen.queryByTestId('shopify-access-denied')).not.toBeInTheDocument();
    expect(screen.getByTestId('jwt-auth-login-form')).toBeInTheDocument();
  });


  // SF-L2-OAUTH-RECOVERY-001 RED
  it.each([
    '/login?connect=access_denied',
    '/login?connect=access_denied&reason=owner_linkage',
    '/login?connect=access_denied&reason=relaunch',
    '/login?connect=error&reason=authorization_cancelled',
    '/login?connect=error&reason=connection_failed',
  ])('OR-08: presents one accessible recovery modal for %s', (path) => {
    renderLoginAt(path);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('C2.1: an install held by a running erasure explains the hold and how to check again', () => {
    renderLoginAt('/login?connect=error&flow=install&reason=erasure_in_progress');
    expect(screen.getByRole('dialog')).toHaveTextContent(/previous data is being deleted/i);
    expect(screen.getByRole('link', { name: 'Check again in Shopify' }))
      .toHaveAttribute('href', 'https://admin.shopify.com/');
  });

  it('OR-05: never renders arbitrary provider descriptions', () => {
    renderLoginAt(
      '/login?connect=error&reason=unknown&message=SENSITIVE_PROVIDER_DESCRIPTION'
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/SENSITIVE_PROVIDER_DESCRIPTION/))
      .not.toBeInTheDocument();
  });

  it('OR-08: dismisses recovery in one click and preserves sign-in', async () => {
    renderLoginAt('/login?connect=error&reason=authorization_cancelled');

    fireEvent.click(screen.getByRole('button', { name: /close|dismiss/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('jwt-auth-login-form')).toBeVisible();
  });

  it('E. ordinary sign-in shows no Shopify access guidance', () => {
    renderLoginAt('/login');
    expect(screen.queryByTestId('shopify-access-denied')).not.toBeInTheDocument();
  });

  it('B. never shows a loading spinner in place of the login form', () => {
    renderLoginAt('/login');

    // Pre-fix: <CircularProgress role="progressbar"> occupies the form slot
    // while (and, on chunk failure, forever after) AuthLoginComponent === null.
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByTestId('jwt-auth-login-form')).toBeInTheDocument();
  });


  it('OR-09: an authenticated reconnect failure preserves the session and reaches Connections', async () => {
    localStorage.setItem('accessToken', 'seeded-token');
    localStorage.setItem('user', JSON.stringify({
      email: 'owner@test.com',
      first_name: 'Owner',
    }));

    renderLoginAt('/login?connect=error&flow=reconnect&reason=connection_failed&message=SENSITIVE_PROVIDER_DESCRIPTION');

    const destination = await screen.findByTestId('connections-marker');

    expect(destination).toHaveAttribute('data-authenticated', 'true');
    expect(destination).toHaveTextContent('reason=connection_failed');
    expect(destination).not.toHaveTextContent('SENSITIVE_PROVIDER_DESCRIPTION');
    expect(screen.queryByTestId('overview-marker')).not.toBeInTheDocument();
  });

  it('C. still redirects an already-authenticated visitor away from /login', async () => {
    localStorage.setItem('accessToken', 'seeded-token');
    localStorage.setItem(
      'user',
      JSON.stringify({ email: 'owner@test.com', first_name: 'Owner' }),
    );

    renderLoginAt('/login');

    expect(await screen.findByTestId('overview-marker')).toBeInTheDocument();
    expect(screen.queryByTestId('jwt-auth-login-form')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});
