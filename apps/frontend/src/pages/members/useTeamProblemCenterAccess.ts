import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useCommercialAccess } from 'runtime/commercialContext';
import { axiosInstance } from 'api/axiosConfig';
import { getSessionGeneration } from '../../utils/authStore';
import {
  useProblemCenterAccess,
  setProblemCenterAccess,
} from '../problem-center/useProblemCenterAccess';

export function useTeamProblemCenterAccess(
  active: boolean,
  membershipVersion: string,
) {
  const { user } = useAuth();
  const commercial = useCommercialAccess();
  const generation = getSessionGeneration();
  const eligible = active &&
    (user?.role === 'owner' || user?.role === 'admin') &&
    commercial.isResolved !== false &&
    commercial.decide('warehouse.operations').allowed;

  const authority = useProblemCenterAccess(Boolean(eligible));
  const visible = Boolean(eligible && authority.resolved && authority.canManageAccess);
  const enabled = authority.enabled;

  const [grants, setGrants] = useState<Map<number, boolean>>(new Map());
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const mounted = useRef(false);
  const sequence = useRef(0);
  const writeGuard = useRef(false);
  const permission = useRef({ visible, enabled });
  permission.current = { visible, enabled };

  const current = useCallback(() =>
    mounted.current &&
    permission.current.visible &&
    generation === getSessionGeneration(),
  [generation]);

  const refresh = useCallback(async () => {
    if (!current()) return false;
    const token = ++sequence.current;
    setFresh(false);
    setRefreshing(true);

    try {
      const { data } = await axiosInstance.get(
        '/api/v1/wms/problem-center/access/members',
        { _retry: true, _sessionGeneration: generation } as any,
      );

      if (!current() || token !== sequence.current) return false;
      if (!Array.isArray(data?.members)) throw new Error('Invalid access response');

      const next = new Map<number, boolean>();
      for (const member of data.members) {
        if (!Number.isSafeInteger(member.user_id) ||
            !(member.grant_id === null || typeof member.grant_id === 'string')) {
          throw new Error('Invalid access response');
        }
        next.set(member.user_id, Boolean(member.grant_id));
      }

      setGrants(next);
      setFresh(true);
      setError('');
      return true;
    } catch {
      if (current() && token === sequence.current) {
        setError('Unable to read Problem Center access. Refresh access before making changes.');
      }
      return false;
    } finally {
      if (current() && token === sequence.current) setRefreshing(false);
    }
  }, [current, generation]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, []);

  useEffect(() => {
    sequence.current++;
    setFresh(false);
    setSuccess('');
    if (visible) void refresh();
    else {
      setGrants(new Map());
      setError('');
    }
    return () => { sequence.current++; };
  }, [visible, membershipVersion, refresh]);

  const change = async (userId: number, grant: boolean) => {
    if (!current() || writeGuard.current || !fresh ||
        !grants.has(userId) || (grant && !permission.current.enabled)) return;

    writeGuard.current = true;
    sequence.current++;
    setBusy(true);
    setFresh(false);
    setSuccess('');
    setError('');

    try {
      await setProblemCenterAccess(userId, grant);
      if (current() && await refresh()) {
        setSuccess('Problem Center access updated.');
      }
    } catch {
      if (current()) {
        setFresh(false);
        setError('Unable to change Problem Center access. Refresh access before trying again.');
      }
    } finally {
      writeGuard.current = false;
      if (mounted.current && generation === getSessionGeneration()) {
        setBusy(false);
      }
    }
  };

  return { visible, enabled, grants, fresh, busy: busy || refreshing, error, success, refresh, change };
}
