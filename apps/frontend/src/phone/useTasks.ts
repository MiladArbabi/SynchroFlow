import { useQuery } from '@tanstack/react-query';
import { usePhone } from './PhoneAuthProvider';
import type { PhoneSession } from './phoneApi';
import { findTasks } from './phoneTasks';

export function useTasks(session: PhoneSession) {
  const { request } = usePhone();
  return useQuery({ queryKey: ['phone', 'tasks'], queryFn: () => findTasks(request, session.scope) });
}
