import React from 'react';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import MembersPage from 'pages/ft2-pages/MembersPage';
import MemberDetailPage from 'pages/ft2-pages/MemberDetailPage';


const mockGetAccess = jest.fn();
const mockSetAccess = jest.fn();
const mockGetPermissions = jest.fn();
const mockUpdatePermissions = jest.fn();
let mockOperationsAllowed = true;

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: (...args: any[]) => mockGetAccess(...args),
  },
}));

jest.mock('pages/problem-center/useProblemCenterAccess', () => ({
  useProblemCenterAccess: () => ({
    resolved: true,
    enabled: true,
    canAccess: mockRole !== 'operator',
    canManageAccess: mockRole !== 'operator',
  }),
  setProblemCenterAccess: (...args: any[]) => mockSetAccess(...args),
}));

jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({
    isResolved: true,
    decide: () => ({ allowed: mockOperationsAllowed }),
  }),
}));

jest.mock('api/permissions', () => ({
  getPermissions: () => mockGetPermissions(),
  updatePermissions: (...args: any[]) => mockUpdatePermissions(...args),
}));

let mockRole = 'owner';
let mockShopId = 7;
let mockSchedule: any;

const mockUpdateRole = jest.fn();
const mockRevokeMember = jest.fn();
const mockCreateMember = jest.fn();
const mockSaveSchedule = jest.fn();

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, shop_id: mockShopId, role: mockRole },
  }),
}));

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    billingProvider: 'shopify',
    displayCurrency: 'USD',
    locale: 'en-US',
  }),
}));

jest.mock('analytics/useUiEvents', () => ({
  useUiEvents: () => ({ emit: jest.fn() }),
}));

jest.mock('hooks/useExchangeRates', () => ({
  useExchangeRates: () => ({ rates: {} }),
}));

jest.mock('hooks/useAppTheme', () => ({
  useAppTheme: () => ({ surface: '#fff', rule: '#ddd' }),
}));

jest.mock('pages/ft2-pages/SettingsShellHeader', () => ({
  SettingsShellHeader: () => null,
}));

jest.mock('components/UpgradePrompt', () => ({
  UpgradePrompt: () => null,
}));

jest.mock('components/AddSeatsModal', () => ({
  AddSeatsModal: () => null,
}));

jest.mock('pages/members/useMembers', () => ({
  useMembers: () => ({
    data: {
      members: [
        {
          user_id: 1, first_name: 'Shop Owner',
          email: 'owner@example.test', role: 'owner',
          member_since: '2026-01-01',
        },
        {
          user_id: 9, first_name: 'Alex',
          email: 'alex@example.test', role: 'operator',
          member_since: '2026-01-01',
        },
      ],
      seat_capacity: {
        tier: 'growth', current: 1,
        base_limit: 10, extra_seats: 0, limit: 10,
      },
    },
  }),
  useUpdateMemberRole: () => ({ mutate: mockUpdateRole }),
  useRevokeMember: () => ({ mutate: mockRevokeMember }),

  useCreateMember: () => ({
    mutate: mockCreateMember, reset: jest.fn(),
  }),
  useMemberDetail: () => ({
    data: {
      identity: {
        user_id: 9, first_name: 'Alex', last_name: null,
        email: 'alex@example.test', role: 'operator',
        member_since: '2026-01-01',
      },
      performance: {
        uph_30d: null, accuracy_30d_pct: null,
        exception_count_30d: 0, scan_source_mix: {},
      },
      recent_activity: [],
    },
  }),
  usePatchMemberDetail: () => ({ mutate: jest.fn() }),
  useMemberSchedule: () => mockSchedule,
  usePutMemberSchedule: () => ({ mutate: mockSaveSchedule }),
}));

function show(path = '/team') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/team" element={<MembersPage />} />
        <Route path="/team/:userId" element={<MemberDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'owner';
  mockShopId = 7;
  mockOperationsAllowed = true;
  mockGetAccess.mockReset();
  mockSetAccess.mockReset();
  mockGetPermissions.mockReset();
  mockUpdatePermissions.mockReset();

  mockGetAccess.mockResolvedValue({
    data: {
      members: [{
        user_id: 9, grant_id: null, display_name: 'Alex',
      }],
    },
  });

  mockGetPermissions.mockResolvedValue({
    actions: [{
      action: 'wms:pick:scan',
      domain: 'Warehouse',
      label: 'Scan picks',
      permissions: {
        owner: { granted: true, locked: true },
        admin: { granted: true, locked: false },
        operator: { granted: true, locked: false },
      },
    }],
  });

  mockUpdatePermissions.mockResolvedValue({
    applied: 1, rejected: [],
  });

  mockSchedule = {
    data: { user_id: 9, schedule: [] },
    isLoading: false,
    isError: false,
  };
});

describe('SF-L2-TEAM-ACCESS-CONSOLIDATION-001', () => {
  it('TM-01: an empty schedule renders seven inactive days without crashing', () => {
    show('/team/9');
    expect(screen.getAllByText('Off')).toHaveLength(7);
    expect(mockSaveSchedule).not.toHaveBeenCalled();
  });

  it('TM-01: an existing schedule renders its persisted times', async () => {
    mockSchedule.data.schedule = [{
      weekday: 1,
      start_time: '09:00:00',
      end_time: '17:00:00',
    }];

    show('/team/9');

    expect(await screen.findByDisplayValue('09:00')).toBeInTheDocument();
    expect(screen.getByDisplayValue('17:00')).toBeInTheDocument();
  });

  it('TM-01: unavailable schedule is not presented as an empty schedule', () => {
    mockSchedule = {
      data: undefined,
      isLoading: false,
      isError: true,
    };

    show('/team/9');

    expect(screen.getByText(
      /schedule.*(?:unavailable|failed|could not)/i,
    )).toBeInTheDocument();

    expect(screen.queryByRole('button', {
      name: /save schedule/i,
    })).not.toBeInTheDocument();

    expect(mockSaveSchedule).not.toHaveBeenCalled();
  });

  it('TM-05: Admin cannot invite members or assign roles', () => {
    mockRole = 'admin';
    show();

    expect(screen.queryByRole('button', {
      name: /add member/i,
    })).not.toBeInTheDocument();

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('TM-04: existing Owner has no ordinary role-change control', () => {
    show();

    const ownerRow = screen.getByRole('row', {
      name: /owner@example.test/i,
    });

    expect(within(ownerRow).queryByRole('combobox'))
      .not.toBeInTheDocument();
  });

  it('TM-03/05: invitation offers Admin and Operator, never Owner', () => {
    show();

    fireEvent.click(screen.getByRole('button', {
      name: /add member/i,
    }));

    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(within(dialog).getByRole('combobox'));

    expect(screen.getByRole('option', {
      name: /^admin$/i,
    })).toBeInTheDocument();

    expect(screen.getByRole('option', {
      name: /^operator$/i,
    })).toBeInTheDocument();

    expect(screen.queryByRole('option', {
      name: /^owner$/i,
    })).not.toBeInTheDocument();
  });
});


describe('Consolidated Team access management', () => {
  it('TM-07: Team grants and revokes individual access using authoritative responses', async () => {
    show();

    const toggle = await screen.findByRole('checkbox', {
      name: 'Problem Center access for Alex',
    });

    expect(toggle).not.toBeChecked();

    let finish!: () => void;
    mockSetAccess.mockImplementationOnce(
      () => new Promise<void>(resolve => { finish = resolve; }),
    );

    fireEvent.click(toggle);

    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    expect(mockSetAccess).toHaveBeenCalledWith(9, true);

    mockGetAccess.mockResolvedValue({
      data: {
        members: [{
          user_id: 9, grant_id: 'grant', display_name: 'Alex',
        }],
      },
    });

    await act(async () => finish());
    await waitFor(() => expect(toggle).toBeChecked());

    mockSetAccess.mockRejectedValueOnce(new Error('Denied'));
    fireEvent.click(toggle);

    expect(await screen.findByText(
      /unable to change problem center access/i,
    )).toBeInTheDocument();

    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();

    fireEvent.click(screen.getByRole('button', {
      name: 'Refresh access',
    }));

    await waitFor(() => expect(toggle).toBeEnabled());

    mockSetAccess.mockResolvedValueOnce(undefined);
    mockGetAccess.mockResolvedValue({
      data: {
        members: [{
          user_id: 9, grant_id: null, display_name: 'Alex',
        }],
      },
    });

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(mockSetAccess).toHaveBeenLastCalledWith(9, false);
  });

  it('TM-07: Admin retains individual Problem Center management', async () => {
    mockRole = 'admin';
    show();

    expect(await screen.findByRole('checkbox', {
      name: 'Problem Center access for Alex',
    })).toBeEnabled();

    expect(screen.queryByRole('button', {
      name: /add member/i,
    })).not.toBeInTheDocument();
  });

  it('TM-08: unavailable commercial access cannot expose grant controls', () => {
    mockOperationsAllowed = false;
    show();

    expect(screen.queryByRole('checkbox', {
      name: 'Problem Center access for Alex',
    })).not.toBeInTheDocument();

    expect(mockSetAccess).not.toHaveBeenCalled();
  });

  it('TM-06: Owner can edit role permissions using complete action identifiers', async () => {
    show();

    fireEvent.click(screen.getByRole('tab', {
      name: /role permissions/i,
    }));

    await screen.findByText('Scan picks');

    const switches = screen.getAllByRole('switch');
    expect(switches[0]).toBeDisabled();

    fireEvent.click(switches[2]);

    fireEvent.click(screen.getByRole('button', {
      name: /save 1 change/i,
    }));

    await waitFor(() => expect(mockUpdatePermissions).toHaveBeenCalledWith([
      {
        action: 'wms:pick:scan',
        role: 'operator',
        granted: false,
      },
    ]));
  });

  it('TM-06: Admin can read but cannot modify role permissions', async () => {
    mockRole = 'admin';
    show();

    fireEvent.click(screen.getByRole('tab', {
      name: /role permissions/i,
    }));

    await screen.findByText('Scan picks');

    for (const control of screen.getAllByRole('switch')) {
      expect(control).toBeDisabled();
    }

    expect(mockUpdatePermissions).not.toHaveBeenCalled();
  });

  it('TM-05: Admin cannot edit schedules through owner-only member-write authority', () => {
    mockRole = 'admin';
    show('/team/9');

    fireEvent.click(screen.getByText('Mon'));

    expect(screen.queryByRole('button', {
      name: /save schedule/i,
    })).not.toBeInTheDocument();

    expect(mockSaveSchedule).not.toHaveBeenCalled();
  });
});


describe('Final Team mutation contracts', () => {
  it('TM-05: Owner must confirm before revoking a non-owner membership', () => {
    show();

    const row = screen.getByRole('row', {
      name: /alex@example.test/i,
    });

    fireEvent.click(within(row).getByRole('button', {
      name: /revoke access/i,
    }));

    expect(mockRevokeMember).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', {
      name: /^revoke access$/i,
    }));

    expect(mockRevokeMember).toHaveBeenCalledWith(
      9, expect.any(Object),
    );
  });

  it('TM-05: Admin cannot revoke memberships', () => {
    mockRole = 'admin';
    show();

    expect(screen.queryByRole('button', {
      name: /revoke access/i,
    })).not.toBeInTheDocument();
  });

  it('TM-04: Owner membership cannot expose a revocation action', () => {
    show();

    const row = screen.getByRole('row', {
      name: /owner@example.test/i,
    });

    expect(within(row).queryByRole('button', {
      name: /revoke access/i,
    })).not.toBeInTheDocument();
  });

  it('TM-11: partially rejected permission changes reload authoritative values', async () => {
    show();

    fireEvent.click(screen.getByRole('tab', {
      name: /role permissions/i,
    }));

    await screen.findByText('Scan picks');

    fireEvent.click(screen.getAllByRole('switch')[1]);
    fireEvent.click(screen.getAllByRole('switch')[2]);

    mockUpdatePermissions.mockResolvedValueOnce({
      applied: 1,
      rejected: [{
        update: {
          action: 'wms:pick:scan',
          role: 'operator',
          granted: false,
        },
        reason: 'ACTION_LOCKED',
      }],
    });

    mockGetPermissions.mockResolvedValue({
      actions: [{
        action: 'wms:pick:scan',
        domain: 'Warehouse',
        label: 'Scan picks',
        permissions: {
          owner: { granted: true, locked: true },
          admin: { granted: false, locked: false },
          operator: { granted: true, locked: true },
        },
      }],
    });

    fireEvent.click(screen.getByRole('button', {
      name: /save 2 changes/i,
    }));

    await waitFor(() =>
      expect(mockGetPermissions).toHaveBeenCalledTimes(2)
    );

    const switches = screen.getAllByRole('switch');

    expect(switches[1]).not.toBeChecked();
    expect(switches[2]).toBeChecked();
    expect(switches[2]).toBeDisabled();

    expect(screen.queryByRole('button', {
      name: /save 2 changes/i,
    })).not.toBeInTheDocument();
  });
});


describe('TM-08: session isolation', () => {
  function switchWorkspace(view: ReturnType<typeof show>) {
    mockShopId = 8;
    view.rerender(
      <MemoryRouter initialEntries={['/team']}>
        <Routes>
          <Route path="/team" element={<MembersPage />} />
          <Route path="/team/:userId" element={<MemberDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
  }

  it('ignores a delayed access response from the previous workspace', async () => {
    let finish!: (value: any) => void;

    mockGetAccess.mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );

    const view = show();

    await waitFor(() => expect(mockGetAccess).toHaveBeenCalled());

    switchWorkspace(view);

    const toggle = await screen.findByRole('checkbox', {
      name: 'Problem Center access for Alex',
    });

    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();

    await act(async () => finish({
      data: {
        members: [{
          user_id: 9, grant_id: 'old-workspace-grant',
          display_name: 'Alex',
        }],
      },
    }));

    expect(toggle).not.toBeChecked();
  });

  it('a delayed grant completion cannot refresh a replacement workspace', async () => {
    const view = show();

    const toggle = await screen.findByRole('checkbox', {
      name: 'Problem Center access for Alex',
    });

    await waitFor(() => expect(toggle).toBeEnabled());

    let finish!: () => void;

    mockSetAccess.mockImplementationOnce(
      () => new Promise<void>(resolve => { finish = resolve; }),
    );

    fireEvent.click(toggle);
    expect(mockSetAccess).toHaveBeenCalledWith(9, true);

    switchWorkspace(view);

    await waitFor(() => expect(screen.getByRole('checkbox', {
      name: 'Problem Center access for Alex',
    })).toBeEnabled());

    const calls = mockGetAccess.mock.calls.length;

    await act(async () => finish());

    expect(mockGetAccess).toHaveBeenCalledTimes(calls);
    expect(screen.getByRole('checkbox', {
      name: 'Problem Center access for Alex',
    })).not.toBeChecked();
  });
});
