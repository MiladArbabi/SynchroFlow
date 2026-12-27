// PLAN-ACCESS-01 B4/B6 — the owner sees and chooses who has a work seat.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MembersPage from 'pages/ft2-pages/MembersPage';

let mockRole = 'owner';
let mockLimit = 1;
let mockSeats = [2];
const mockPut = jest.fn();
const people = () => [[1, 'Olive', 'owner'], [2, 'Ann', 'operator'], [3, 'Ben', 'operator'], [4, 'Cat', 'admin']].map(([id, name, role]) => ({
  user_id: id, first_name: name, last_name: null, email: `${name}@example.test`, role, member_since: '2026-01-01', has_seat: role === 'owner' || mockSeats.includes(id as number) }));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: jest.fn(() => Promise.resolve({ data: { members: people(), seat_capacity: { tier: 'core', current: 3, base_limit: mockLimit, extra_seats: 0, limit: mockLimit } } })),
    put: (...args: unknown[]) => mockPut(...args),
  },
}));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ isLoggedIn: true, user: { id: mockRole === 'owner' ? 1 : 4, shop_id: 7, role: mockRole } }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ billingProvider: 'shopify' }) }));
jest.mock('analytics/useUiEvents', () => ({ useUiEvents: () => ({ emit: jest.fn() }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('components/AddSeatsModal', () => ({ AddSeatsModal: () => null }));
jest.mock('pages/account-settings/PermissionsSettings', () => () => null);
jest.mock('pages/members/useTeamProblemCenterAccess', () => ({ useTeamProblemCenterAccess: () => ({ visible: false, grants: new Map() }) }));

const show = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><MembersPage /></MemoryRouter></QueryClientProvider>);
  await screen.findByText('Ann');
};
const row = (name: string) => screen.getByText(name).closest('tr')!;

beforeEach(() => {
  mockRole = 'owner'; mockLimit = 1; mockSeats = [2];
  mockPut.mockReset().mockImplementation((_url: string, body: { user_ids: number[] }) => { mockSeats = body.user_ids; return Promise.resolve({ data: {} }); });
});

it('shows who has a seat and what a member without one can do', async () => {
  await show();
  expect(row('Ann')).toHaveTextContent('Has a seat');
  expect(row('Ben')).toHaveTextContent('Finishing work');
  expect(screen.getByText(/3 team members and 1 seat.*finish work they started.*cannot start new work/i)).toBeInTheDocument();
});

it('moves the seat: the whole choice is sent once and the page shows the result', async () => {
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Choose seats' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByText('Olive')).toBeNull();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ben/ }));
  expect(within(dialog).getByRole('button', { name: 'Save seats' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ann/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save seats' }));
  await waitFor(() => expect(row('Ben')).toHaveTextContent('Has a seat'));
  expect(mockPut.mock.calls).toEqual([['/api/v1/members/seats', { user_ids: [3] }]]);
  expect(row('Ann')).toHaveTextContent('Finishing work');
  expect(row('Ann')).toHaveTextContent('operator');
});

it('a refused choice stays open with the reason and changes nothing', async () => {
  mockPut.mockRejectedValue({ response: { data: { error: 'SEAT_LIMIT_REACHED', message: 'That is more people than the plan has seats for.' } } });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Choose seats' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save seats' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('more people than the plan has seats for');
  expect(mockSeats).toEqual([2]);
});

it('an admin sees the seats and cannot choose them', async () => {
  mockRole = 'admin';
  await show();
  expect(row('Ann')).toHaveTextContent('Has a seat');
  expect(screen.queryByRole('button', { name: 'Choose seats' })).toBeNull();
});

it.each([[0, 'no seats to choose'], [3, 'everyone has one']])('no choice is offered with %i seats: %s', async (limit) => {
  mockLimit = limit; mockSeats = limit ? [2, 3, 4] : [];
  await show();
  expect(screen.queryByRole('button', { name: 'Choose seats' })).toBeNull();
});
