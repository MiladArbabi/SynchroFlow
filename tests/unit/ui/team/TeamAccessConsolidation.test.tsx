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
let mockActivity: any[] = [];
let mockActivityHasMore = false;
let mockDetailUnavailable = false;
let mockMembers: any[] | null = null;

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
      members: mockMembers ?? [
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
    isError: mockDetailUnavailable,
    data: mockDetailUnavailable ? undefined : {
      identity: {
        user_id: 9, first_name: 'Alex', last_name: null,
        email: 'alex@example.test', role: 'operator',
        member_since: '2026-01-01',
      },
      performance: {
        uph_30d: null, accuracy_30d_pct: null,
        exception_count_30d: 0, scan_source_mix: {},
      },
      recent_activity: mockActivity,
      recent_activity_has_more: mockActivityHasMore,
      cost_and_shift: { hourly_cost: 14.5, display_hidden: false },
      notes: null,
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
  mockActivity = [];
  mockActivityHasMore = false;
  mockDetailUnavailable = false;
  mockMembers = null;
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

    fireEvent.click(await screen.findByRole('button', { name: /warehouse/i }));
    await screen.findByText('Scan picks');

    expect(screen.getByLabelText('Scan picks: Owner Granted')).toBeInTheDocument();
    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(2);
    fireEvent.click(switches[1]);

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

    fireEvent.click(await screen.findByRole('button', { name: /warehouse/i }));
    await screen.findByText('Scan picks');

    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.getByLabelText('Scan picks: Owner Granted')).toBeInTheDocument();
    expect(screen.getByLabelText('Scan picks: Admin Granted')).toBeInTheDocument();
    expect(screen.getByLabelText('Scan picks: Operator Granted')).toBeInTheDocument();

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

    fireEvent.click(await screen.findByRole('button', { name: /warehouse/i }));
    await screen.findByText('Scan picks');

    fireEvent.click(screen.getAllByRole('switch')[0]);
    fireEvent.click(screen.getAllByRole('switch')[1]);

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

    expect(switches).toHaveLength(1);
    expect(switches[0]).not.toBeChecked();
    expect(screen.getByLabelText('Scan picks: Operator Granted')).toBeInTheDocument();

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


describe('GH-1381 Team identity and UX regression contract', () => {
  it('C15: Team journey removes redundant shell and descriptive headings', () => {
    show();
    expect(screen.queryByText('Shop Settings')).not.toBeInTheDocument();
    expect(screen.queryByText(/manage your team and their access/i)).not.toBeInTheDocument();
  });

  it('B1: synthetic Shopify authentication emails are never names or visible contact details', () => {
    mockMembers = [
      { user_id: 9, first_name: null, last_name: null, email: 'shopify-install+123@lasyncro.internal', role: 'owner', member_since: '2026-01-01' },
    ];
    show();
    expect(screen.queryByText('shopify-install+123@lasyncro.internal')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view.*store owner.*details/i })).toBeInTheDocument();
  });

  it('TM-D01: member details are discoverable through a keyboard-accessible link', () => {
    show();
    expect(screen.getByRole('link', { name: /view.*alex|alex.*details/i })).toHaveAttribute('href', '/team/9');
  });

  it('C01/C02: missing names fall back consistently and detail navigation has an explicit chevron', () => {
    mockMembers = [
      { user_id: 9, first_name: null, last_name: null, email: 'alex@example.test', role: 'operator', member_since: '2026-01-01' },
    ];
    show();
    expect(screen.getByRole('link', { name: /view.*alex@example\.test.*details/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /view.*alex@example\.test.*details/i })).toBeInTheDocument();
  });

  it('TM-D01: detail retains hourly cost within Labour cost & private notes', () => {
    show('/team/9');
    expect(screen.getByText('Labour cost & private notes')).toBeInTheDocument();
    expect(screen.getByDisplayValue('14.5')).toBeInTheDocument();
  });

  it('TM-D01: activity is presented as expandable recorded activity', () => {
    show('/team/9');
    expect(screen.getByText('Recent activity')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /view.*activity|activity.*details/i })).toBeInTheDocument();
  });

  it('TM-D02: access refresh is a labelled icon-only control', async () => {
    show();
    const refresh = await screen.findByRole('button', { name: /refresh access/i });
    expect(refresh).toHaveAttribute('aria-label', expect.stringMatching(/refresh access/i));
    expect(refresh.textContent?.trim()).toBe('');
  });

  it('C15/C16: permission tab has no redundant section copy and role headings are persistent', async () => {
    show();
    fireEvent.click(screen.getByRole('tab', { name: /role permissions/i }));
    expect(await screen.findByRole('button', { name: /warehouse/i })).toBeInTheDocument();
    expect(screen.queryByText(/configure which actions each role can perform/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-role-headings')).toHaveStyle({ position: 'sticky' });
  });

  it('TM-D05: permission workflow groups are collapsed initially', async () => {
    show();
    fireEvent.click(screen.getByRole('tab', { name: /role permissions/i }));
    expect(await screen.findByRole('button', { name: /warehouse/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('switch', { name: /scan picks/i })).not.toBeInTheDocument();
  });
});


describe('GH-1381 RED completion behavioral regressions', () => {
  it('discloses actual recorded batch activity and preserves its data', async () => {
    mockActivity = [{ pick_batch_id: 'test-batch-1', pick_claimed_at: '2026-04-14T09:00:00Z',
      pick_completed_at: '2026-04-14T09:10:00Z', units_picked: 7, total_units: 9,
      duration_seconds: 600, exception_count: 2 }];
    show('/team/9');
    const inspect = screen.getByRole('button', { name: /view.*activity|activity.*details/i });
    fireEvent.click(inspect);
    expect(await screen.findByText('7/9')).toBeInTheDocument();
    expect(screen.getByText(/2 exceptions/i)).toBeInTheDocument();
    expect(screen.queryByText('test-batch-1')).not.toBeInTheDocument();
  });

  it('distinguishes unavailable member activity from a successful empty result', () => {
    mockDetailUnavailable = true;
    show('/team/9');
    expect(screen.getByText(/activity.*unavailable|unable to load.*activity/i)).toBeInTheDocument();
    expect(screen.queryByText(/no (recorded )?(batch )?activity yet/i)).not.toBeInTheDocument();
  });

  it('shows immutable effective grants as read-only rather than disabled switches', async () => {
    show();
    fireEvent.click(screen.getByRole('tab', { name: /role permissions/i }));
    fireEvent.click(await screen.findByRole('button', { name: /warehouse/i }));
    const row = (await screen.findByText('Scan picks')).parentElement!.parentElement!;
    expect(within(row).queryByRole('switch', { name: /owner/i })).not.toBeInTheDocument();
    expect(within(row).getByText(/granted|allowed/i)).toBeInTheDocument();
  });

  it('reconciles an explicit access refresh with the authoritative result', async () => {
    show();
    const toggle = await screen.findByRole('checkbox', { name: 'Problem Center access for Alex' });
    expect(toggle).not.toBeChecked();
    mockGetAccess.mockResolvedValueOnce({ data: { members: [{ user_id: 9, grant_id: 'grant' }] } });
    fireEvent.click(screen.getByRole('button', { name: /refresh access/i }));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(mockSetAccess).not.toHaveBeenCalled();
  });

  it('keeps access writes disabled after refresh failure until a successful reconciliation', async () => {
    show();
    const toggle = await screen.findByRole('checkbox', { name: 'Problem Center access for Alex' });
    mockGetAccess.mockRejectedValueOnce(new Error('synthetic unavailable'));
    fireEvent.click(screen.getByRole('button', { name: /refresh access/i }));
    expect(await screen.findByText(/unable to read problem center access/i)).toBeInTheDocument();
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(mockSetAccess).not.toHaveBeenCalled();
  });
});

describe('GH-1381 recorded activity completeness', () => {
  it('B2: changing filters clears stale rows while authoritative results load', async () => {
    mockActivity = [{ pick_batch_id: 'old-batch', pick_claimed_at: '2026-04-14T09:00:00Z',
      pick_completed_at: '2026-04-14T09:10:00Z', units_picked: 7, total_units: 9,
      duration_seconds: 600, exception_count: 2 }];
    show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity/i }));
    expect(await screen.findByText('7/9')).toBeInTheDocument();
    let release!: (value: any) => void;
    mockGetAccess.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    fireEvent.change(await screen.findByRole('searchbox', { name: /search activity/i }), { target: { value: 'stow' } });
    await waitFor(() => expect(mockGetAccess).toHaveBeenCalled());
    expect(screen.queryByText('7/9')).not.toBeInTheDocument();
    await act(async () => release({ data: { recent_activity: [], recent_activity_has_more: false } }));
  });

  it('C07-C09: searches, filters and paginates the full authorized activity history', async () => {
    mockActivity = [];
    mockActivityHasMore = false;
    show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity/i }));
    fireEvent.change(await screen.findByRole('searchbox', { name: /search activity/i }), { target: { value: 'stow' } });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /activity category/i }));
    fireEvent.click(await screen.findByRole('option', { name: 'Warehouse' }));
    fireEvent.change(screen.getByLabelText(/from date/i), { target: { value: '2026-04-01' } });
    fireEvent.change(screen.getByLabelText(/to date/i), { target: { value: '2026-04-30' } });
    await waitFor(() => expect(mockGetAccess).toHaveBeenCalledWith(
      '/api/v1/members/9',
      expect.objectContaining({
        params: expect.objectContaining({
          activity_search: 'stow',
          activity_category: 'Warehouse',
          activity_from: '2026-04-01',
          activity_to: '2026-04-30',
          activity_page: 0,
        }),
      }),
    ));
  });

  it('distinguishes a successful empty activity history from an unavailable result', async () => {
    mockActivity = [];
    show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity|activity.*details/i }));
    expect(await screen.findByText(/no (recorded )?(batch )?activity yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/activity.*unavailable|unable to load.*activity/i)).not.toBeInTheDocument();
  });

  it('allows inspection of recorded activity beyond the initial ten entries', async () => {
    mockActivity = Array.from({ length: 12 }, (_, index) => ({
      pick_batch_id: `batch-${index}`, pick_claimed_at: '2026-04-14T09:00:00Z',
      pick_completed_at: '2026-04-14T09:10:00Z', units_picked: 100 + index,
      total_units: 200, duration_seconds: 600, exception_count: 0,
    }));
    const allActivity = mockActivity;
    mockActivity = allActivity.slice(0, 10);
    mockActivityHasMore = true;
    mockGetAccess.mockResolvedValueOnce({ data: { recent_activity: allActivity.slice(10), recent_activity_has_more: false } });
    show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity|activity.*details/i }));
    const seen = new Set<string>();
    for (let page = 0; page < 3; page++) {
      for (const value of ['100/200', '111/200']) {
        if (screen.queryByText(value)) seen.add(value);
      }
      if (seen.size === 2) break;
      const next = screen.queryByRole('button', { name: /next page|next/i });
      if (!next || next.hasAttribute('disabled')) break;
      fireEvent.click(next);
      await waitFor(() => expect(screen.getByText('111/200')).toBeInTheDocument());
    }
    expect([...seen].sort()).toEqual(['100/200', '111/200']);
  });
});

describe('GH-1381 recorded activity session isolation', () => {
  it('does not expose a late activity page after changing shops', async () => {
    mockActivity = [{ pick_batch_id: 'first', pick_claimed_at: '2026-04-14T09:00:00Z',
      pick_completed_at: '2026-04-14T09:10:00Z', units_picked: 1, total_units: 1,
      duration_seconds: 600, exception_count: 0 }];
    mockActivityHasMore = true;
    let release!: (value: any) => void;
    mockGetAccess.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    mockGetAccess.mockResolvedValue({ data: { recent_activity: [], recent_activity_has_more: false } });
    const view = show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity/i }));
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => expect(mockGetAccess).toHaveBeenCalled());
    mockShopId = 99;
    view.rerender(<MemoryRouter initialEntries={['/team/9']}><Routes>
      <Route path="/team/:userId" element={<MemberDetailPage />} />
    </Routes></MemoryRouter>);
    await act(async () => release({ data: { recent_activity: [{ pick_batch_id: 'stale',
      pick_claimed_at: '2026-04-14T09:00:00Z', units_picked: 987, total_units: 999,
      duration_seconds: 1, exception_count: 0 }], recent_activity_has_more: false } }));
    expect(screen.queryByText('987/999')).not.toBeInTheDocument();
  });
});

describe('GH-1381 activity page errors', () => {
  it('reports an invalid later page as unavailable instead of an empty history', async () => {
    mockActivity = [{ pick_batch_id: 'first', pick_claimed_at: '2026-04-14T09:00:00Z',
      pick_completed_at: '2026-04-14T09:10:00Z', units_picked: 1, total_units: 1,
      duration_seconds: 600, exception_count: 0 }];
    mockActivityHasMore = true;
    mockGetAccess.mockResolvedValueOnce({ data: {} });
    show('/team/9');
    fireEvent.click(screen.getByRole('button', { name: /view.*activity/i }));
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(await screen.findByText(/activity unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/no recorded activity yet/i)).not.toBeInTheDocument();
  });
});
