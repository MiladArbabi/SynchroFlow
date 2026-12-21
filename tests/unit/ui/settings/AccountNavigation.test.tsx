import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedRoute from 'components/ProtectedRoute';
import SettingsModalShell from 'pages/ft2-pages/SettingsModalShell';
import PersonalAccountSettings from 'pages/ft2-pages/PersonalAccountSettings';
import ShopSettingsPage from 'pages/ft2-pages/ShopSettingsPage';

jest.mock('pages/ft2-pages/ShopSettingsGeneralPage', () => () => null);
jest.mock('pages/ft2-pages/ShopSettingsCarriersPage', () => () => null);
jest.mock('pages/ft2-pages/ShopSettingsWarehousePage', () => () => null);
jest.mock('pages/ft2-pages/ShopSettingsFinancePage', () => () => null);
jest.mock('pages/ft2-pages/ShopSettingsReportsPage', () => () => null);
jest.mock('pages/ft2-pages/ShopifyConnectionsSettings', () => () => null);
jest.mock('pages/account-settings/BillingSettings', () => () => null);
jest.mock('pages/account-settings/LocalizationSettings', () => () => null);
jest.mock('pages/alerts/AlertsSettingsPanel', () => () => null);

const mockUser = { first_name: 'Alex', email: 'alex@example.com', role: 'owner', plan: 'starter' };
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser, logout: jest.fn(), isLoggedIn: true, isLoading: false, accessToken: 'test' }) }));
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}</output>; }

test('settings search opens the canonical Account route', () => {
  render(<MemoryRouter initialEntries={['/settings']}><SettingsModalShell><Location /></SettingsModalShell></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search settings' }), { target: { value: 'account' } });
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/settings/account');
});

test.each(['starter', 'growth', 'scale'])('owner account is admitted on %s', (plan) => {
  mockUser.role = 'owner'; mockUser.plan = plan;
  render(<MemoryRouter initialEntries={['/settings/account']}><Routes><Route path="/settings/account" element={<ProtectedRoute><PersonalAccountSettings /></ProtectedRoute>} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
  expect(screen.getByText('alex@example.com')).toBeInTheDocument();
});

test.each(['admin', 'operator'].flatMap(role => ['starter', 'growth', 'scale'].map(plan => [role, plan])))('%s is denied account on %s', (role, plan) => {
  mockUser.role = role; mockUser.plan = plan;
  render(<MemoryRouter initialEntries={['/settings/account']}><Routes><Route path="/settings/account" element={<ProtectedRoute><PersonalAccountSettings /></ProtectedRoute>} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
  expect(screen.queryByText('alex@example.com')).not.toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent(role === 'operator' ? '/warehouse' : '/overview');
});

test('navigation and close preserve the original location', () => {
  mockUser.role = 'owner';
  const background = { pathname: '/orders', search: '?status=open', hash: '#queue', state: { source: 'test' } };
  function Probe() { const location = useLocation(); return <output data-testid="return">{`${location.pathname}${location.search}${location.hash}:${(location.state as any)?.source ?? ''}`}</output>; }
  render(<MemoryRouter initialEntries={['/settings']}><SettingsModalShell returnLocation={background}><Probe /></SettingsModalShell></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  expect(screen.getByTestId('return')).toHaveTextContent('/settings/account');
  fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(screen.getByTestId('return')).toHaveTextContent('/orders?status=open#queue:test');
});


test('operator cannot use account admission to open shop settings', () => {
  mockUser.role = 'operator';
  render(<MemoryRouter initialEntries={['/settings/billing']}><Routes><Route path="/settings/billing" element={<ProtectedRoute><div>Billing page</div></ProtectedRoute>} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
  expect(screen.queryByText('Billing page')).not.toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent('/warehouse');
});


test.each(['admin', 'operator'])('%s does not see Account in settings navigation', (role) => {
  mockUser.role = role;
  render(<MemoryRouter initialEntries={['/settings']}><SettingsModalShell><Routes><Route path="/settings/*" element={<ShopSettingsPage />} /></Routes></SettingsModalShell></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
});
