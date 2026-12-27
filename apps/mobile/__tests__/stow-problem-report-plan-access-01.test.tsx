/**
 * PLAN-ACCESS-01 B3 — a stow problem is reported once, on every plan.
 * POST /stow-tasks/:id/exception (warehouse.operations) records the Problem Center task and the owner's alert. The
 * phone must not post a second one: that route is Growth, so a saved report looked failed and a retry repeated it.
 * Real StowScreen and ProblemSheet; transport and session mocked.
 */
import React from 'react';
import { act, fireEvent, renderAsync, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { apiClient } from '@lasyncro/mobile-core';
import StowScreen from '../src/screens/StowScreen';

const TASK = 'stow0001-0000-4000-8000-000000000001';
const mockSession = { phase: 'location_scan', phaseData: {} as Record<string, unknown> };

jest.mock('@lasyncro/mobile-core', () => ({ apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
  useRoute: () => ({ params: { task: { id: 'stow0001-0000-4000-8000-000000000001', title: 'Stow' } } }),
}));
jest.mock('../src/ui', () => {
  const React = require('react');
  const { View, Text, TouchableOpacity } = require('react-native');
  const Container = ({ children }: any) => React.createElement(View, null, children);
  const Ctx = React.createContext(null);
  let n = 0;
  function SessionShell({ children }: any) {
    const [state, setState] = React.useState(mockSession);
    const value = {
      ...state, isRestoring: false, newEventId: () => `evt-${++n}`, clearSession: async () => {},
      setPhase: async (phase: string, phaseData = {}) => setState({ phase, phaseData }),
    };
    return React.createElement(Ctx.Provider, { value }, children);
  }
  return {
    Screen: Container, Card: Container, Row: Container, Divider: () => null, AppHeader: () => null, NodeTrack: () => null,
    ScanDock: () => null, Badge: () => null, SessionShell, useSession: () => React.useContext(Ctx),
    ProblemSheet: jest.requireActual('../src/ui/ProblemSheet').ProblemSheet,
    Button: ({ label, onPress }: any) => React.createElement(TouchableOpacity, { onPress }, React.createElement(Text, null, label)),
  };
});

const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;
const urls = () => post.mock.calls.map(([url]) => String(url));
const refused = () => Promise.reject({ response: { status: 403, data: { error: 'COMMERCIAL_ACCESS_DENIED' } } });

async function open(phase: string) {
  mockSession.phase = phase;
  mockSession.phaseData = { confirmedLocation: 'A-1', currentIndex: 0, remainingQty: 2, resolvedUnitId: null };
  await renderAsync(<StowScreen />);
  await waitFor(() => expect(get).toHaveBeenCalled());
}
const press = async (label: string, last = false) => {
  const found = await screen.findAllByText(label);
  await act(async () => { fireEvent.press(found[last ? found.length - 1 : 0]); });
};

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  get.mockResolvedValue({ data: { stow_tasks: [{ stow_task_id: TASK, lasyncro_variant_id: 'v1', variant_title: 'Mug', sku: 'MUG',
    quantity: 2, location_code: 'A-1', status: 'in_progress', claimed_by: 7 }] } });
  // A shop below Growth: the generic Problem Center route refuses.
  post.mockImplementation((url: string) => {
    if (url === '/api/v1/wms/problem-center') return refused();
    if (url.endsWith('/exception')) return Promise.resolve({ data: { prob_label: 'PROB-1-0001', problem_bin: 'PB-1' } });
    return Promise.resolve({ data: { bin_over_capacity: true } });
  });
});
afterEach(() => { alert.mockRestore(); });

it.each(['location_scan', 'product_scan'])('%s: one report, shown as reported', async (phase) => {
  await open(phase);
  await press('Report problem');
  await press('Damaged');
  await press('Report problem', true);
  await waitFor(() => expect(screen.getByText('Reported — Problem Center notified.')).toBeTruthy());
  expect(urls()).toEqual([`/api/v1/wms/stow-tasks/${TASK}/exception`]);
  expect(screen.queryByText(/Tap to retry/)).toBeNull();
});

it('a report the server refuses is shown, and nothing says it was reported', async () => {
  post.mockImplementation(() => Promise.reject({ response: { status: 409, data: { error: 'Problem bin is not configured for this shop' } } }));
  await open('product_scan');
  await press('Report problem');
  await press('Damaged');
  await press('Report problem', true);
  await waitFor(() => expect(screen.getByText(/Problem bin is not configured for this shop/)).toBeTruthy());
  expect(screen.queryByText('Reported — Problem Center notified.')).toBeNull();
});

it('missing units at the count: one report, then the placed units are confirmed; over capacity adds no request', async () => {
  await open('qty_confirm');
  await act(async () => { fireEvent.changeText(await screen.findByPlaceholderText('/ 2'), '1'); });
  await press('Confirm stow');
  await press('Damaged');
  await press('Report & continue');
  await waitFor(() => expect(urls().some((u) => u.endsWith('/confirm'))).toBe(true));
  expect(urls()).toEqual([`/api/v1/wms/stow-tasks/${TASK}/exception`, `/api/v1/wms/stow-tasks/${TASK}/confirm`]);
});
