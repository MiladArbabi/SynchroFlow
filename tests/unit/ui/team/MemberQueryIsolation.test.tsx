import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

import {
  useMembers,
  useMemberDetail,
  useMemberSchedule,
} from 'pages/members/useMembers';

const mockGet = jest.fn();
let mockGeneration = 1;
let mockUser = { id: 1, shop_id: 7, role: 'owner' };

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser, isLoggedIn: true }),
}));

jest.mock('utils/authStore', () => ({
  getSessionGeneration: () => mockGeneration,
}));

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: (...args: any[]) => mockGet(...args),
  },
}));

beforeEach(() => {
  mockGet.mockReset();
  mockGeneration = 1;
  mockUser = { id: 1, shop_id: 7, role: 'owner' };
});

describe('TM-08: member-query session isolation', () => {
  it.each([
    ['different user', { id: 2, shop_id: 7, role: 'admin' }, 2],
    ['changed role', { id: 1, shop_id: 7, role: 'admin' }, 1],
    ['new session', { id: 1, shop_id: 7, role: 'owner' }, 2],
  ] as const)(
    'does not reuse previous member data for %s',
    async (_label, nextUser, nextGeneration) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      mockGet.mockResolvedValue({
        data: { private_marker: 'previous-session' },
      });

      const wrapper = ({ children }: React.PropsWithChildren) => (
        <QueryClientProvider client={client}>
          {children}
        </QueryClientProvider>
      );

      const view = renderHook(() => ({
        members: useMembers(),
        detail: useMemberDetail(9),
        schedule: useMemberSchedule(9),
      }), { wrapper });

      try {
        await waitFor(() => {
          expect(view.result.current.members.isSuccess).toBe(true);
          expect(view.result.current.detail.isSuccess).toBe(true);
          expect(view.result.current.schedule.isSuccess).toBe(true);
        });

        mockGet.mockImplementation(() => new Promise(() => {}));

        mockUser = { ...nextUser };
        mockGeneration = nextGeneration;

        view.rerender();

        expect(view.result.current.members.data).toBeUndefined();
        expect(view.result.current.detail.data).toBeUndefined();
        expect(view.result.current.schedule.data).toBeUndefined();
      } finally {
        view.unmount();
        client.clear();
      }
    },
  );
});
