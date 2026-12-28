// apps/frontend/src/pages/members/useMembers.ts
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import { useAuth } from 'contexts/AuthContext';
import { getSessionGeneration } from '../../utils/authStore';

function useMemberQueryScope() {
  const { user, isLoggedIn } = useAuth();

  return {
    key: [
      'members',
      user?.shop_id,
      user?.id,
      user?.role,
      getSessionGeneration(),
    ] as const,
    enabled: Boolean(isLoggedIn && user?.shop_id && user?.id),
  };
}

import type { Tier } from '../../config/tiers';

export type MemberRole = 'owner' | 'admin' | 'operator';

export type Member = {
  user_id: number;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role: MemberRole;
  member_since: string;
  /** PLAN-ACCESS-01 B4: may start new work. */
  has_seat?: boolean;
};

export type MembersResponse = {
  members: Member[];
  seat_capacity: SeatCapacity;
};

export type SeatCapacity = {
  tier: Tier;
  current: number;
  base_limit: number;
  extra_seats: number;
  limit: number;
};

/**
 * useMembers
 * ----------
 * Fetches all active shop members.
 * Owner/admin only — backend enforces via requireRole.
 */
export function useMembers() {
  const scope = useMemberQueryScope();
  return useQuery<MembersResponse>({
    queryKey: scope.key,
    enabled: scope.enabled,
    queryFn: async () => {
      const { data } = await axiosInstance.get('/api/v1/members');
      return data;
    },
  });
}

/**
 * useUpdateMemberRole
 * -------------------
 * Owner/admin updates a member's role.
 * Invalidates members cache on success.
 */
export function useUpdateMemberRole() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();
  return useMutation<void, Error, { userId: number; role: MemberRole }>({
    mutationFn: async ({ userId, role }) => {
      await axiosInstance.patch(`/api/v1/members/${userId}/role`, { role });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: scope.key });
    },
  });
}

/**
 * useChooseSeats
 * --------------
 * The owner chooses who has a work seat. The whole choice replaces the earlier one.
 */
export function useChooseSeats() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();
  return useMutation<void, Error, number[]>({
    mutationFn: async (userIds) => {
      await axiosInstance.put('/api/v1/members/seats', { user_ids: userIds });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: scope.key }),
  });
}

/**
 * useCreateMember
 * ---------------
 * Owner/admin creates a new shop member.
 * Backend sends invite email with temporary credentials.
 * Invalidates members cache on success.
 */
export function useCreateMember() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();
  return useMutation<
    { user_id: number; email: string; role: MemberRole; invitation_sent?: boolean },
    Error,
    { email: string; first_name: string; last_name: string; role: MemberRole }
  >({
    mutationFn: async (body) => {
      const { data } = await axiosInstance.post('/api/v1/members', body);
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: scope.key });
    },
  });
}

// ─── MEMBER DETAIL ────────────────────────────────────────────

export type ScheduleRow = {
  id: string;
  weekday: number;
  start_time: string;
  end_time: string;
  effective_from: string;
};

export type MemberDetailResponse = {
  identity: {
    user_id: number;
    email: string;
    first_name: string | null;
    last_name: string | null;
    role: MemberRole;
    member_since: string;
  };
  cost_and_shift?: {
    hourly_cost: number | null;
    display_hidden: boolean;
  };
  notes?: string | null;
  performance: {
    uph_30d: number | null;
    accuracy_30d_pct: number | null;
    exception_count_30d: number;
    scan_source_mix: Record<string, number>;
  };
  recent_activity_has_more?: boolean;
  recent_activity_available?: boolean;
  recent_activity: {
    activity_id?: string;
    action?: string;
    occurred_at?: string;
    pick_batch_id: string | null;
    pick_claimed_at: string | null;
    pick_completed_at: string | null;
    units_picked: number | null;
    total_units: number | null;
    duration_seconds: number | null;
    exception_count: number | null;
  }[];
};

export function useMemberDetail(userId: number) {
  const scope = useMemberQueryScope();
  return useQuery<MemberDetailResponse>({
    queryKey: [...scope.key, userId, 'detail'],
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/members/${userId}`);
      return data;
    },
    enabled: scope.enabled && userId > 0,
  });
}

export function usePatchMemberDetail() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();
  return useMutation<
    void,
    Error,
    { userId: number; hourly_cost?: number | null; display_hidden?: boolean; owner_notes?: string | null }
  >({
    mutationFn: async ({ userId, ...body }) => {
      await axiosInstance.patch(`/api/v1/members/${userId}`, body);
    },
    onSuccess: (_d, { userId }) => {
      queryClient.invalidateQueries({ queryKey: [...scope.key, userId, 'detail'] });
    },
  });
}

export function useMemberSchedule(userId: number) {
  const scope = useMemberQueryScope();
  return useQuery<{ user_id: number; schedule: ScheduleRow[] }>({
    queryKey: [...scope.key, userId, 'schedule'],
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/members/${userId}/schedule`);
      return data;
    },
    enabled: scope.enabled && userId > 0,
  });
}

export function usePutMemberSchedule() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();
  return useMutation<
    void,
    Error,
    { userId: number; schedule: { weekday: number; start_time: string; end_time: string }[] }
  >
  ({
    mutationFn: async ({ userId, schedule }) => {
      await axiosInstance.put(`/api/v1/members/${userId}/schedule`, { schedule });
    },
    onSuccess: (_d, { userId }) => {
      queryClient.invalidateQueries({ queryKey: [...scope.key, userId, 'schedule'] });
    },
  });
}


export function useRevokeMember() {
  const queryClient = useQueryClient();
  const scope = useMemberQueryScope();

  return useMutation<void, Error, number>({
    mutationFn: async (userId) => {
      await axiosInstance.delete(`/api/v1/members/${userId}`);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: scope.key });
    },
  });
}
