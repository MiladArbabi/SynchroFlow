import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { AuthProvider, useAuth } from 'contexts/AuthContext';
import { clearToken, setToken } from 'utils/authStore';
import LoginPage from 'pages/authentication/LoginPage';

jest.mock('posthog-js/react', () => ({ __esModule: true, usePostHog: () => ({}) }));
jest.mock('posthog-js', () => ({ __esModule: true, default: {} }));
jest.mock('api/axiosConfig', () => ({
  ...jest.requireActual('api/axiosConfig'),
  axiosInstance: { post: jest.fn().mockResolvedValue({ status: 204 }), get: jest.fn(), defaults: { headers: { common: {} } } },
}));

function Logout() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  return <button onClick={async () => { await logout(); navigate('/login'); }}>Log out</button>;
}

function renderAt(path: string) {
  return render(<ThemeProvider theme={createTheme()}><MemoryRouter initialEntries={[path]}>
    <AuthProvider><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/overview" element={<Logout />} />
    </Routes></AuthProvider>
  </MemoryRouter></ThemeProvider>);
}

describe('Continue with Shopify regression contract', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); clearToken(); });

  it('C1/C2: exposes a deliberate link to the exact Shopify-managed destination', () => {
    renderAt('/login');
    const link = screen.getByRole('link', { name: /^continue with shopify$/i });
    expect(link).toBeVisible();
    expect(link).toHaveAttribute('href', 'https://admin.shopify.com/apps/lasyncro');
    expect(screen.getByPlaceholderText('Email address')).toBeVisible();
  });

  it('C5: explicit logout stays on login without initiating Shopify navigation', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 1, shop_id: 1 }));
    setToken('held-token');
    const initialUrl = window.location.href;
    renderAt('/overview');
    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    await waitFor(() => expect(screen.getByPlaceholderText('Email address')).toBeVisible());
    expect(window.location.href).toBe(initialUrl);
  });
});
