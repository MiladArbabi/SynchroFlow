/** GH-1392 — a task on the computer while a phone has it: who, how far, what is next. Nothing here changes the work. */
import { useQuery } from '@tanstack/react-query';
import { Box, Typography } from '@mui/material';
import { Smartphone } from 'lucide-react';
import { ExecutionSessionShell, ReceiveFooterButton, type TaskDeviceSlot } from '@lasyncro/wms';

export interface PhoneOnTask { onPhone: true; signedIn: boolean; lastActiveAt: string; worker: { id: number; firstName: string | null } }

function lastActive({ signedIn, lastActiveAt }: PhoneOnTask): string {
  const minutes = Math.floor((Date.now() - new Date(lastActiveAt).getTime()) / 60_000);
  const when = !(minutes >= 1) ? (signedIn ? 'Active now' : 'Active just now')
    : `Last active ${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`} ago`;
  return signedIn ? when : `Signed out. ${when}`;
}

export function OnPhoneNotice({ task, phone, onContinue }: { task: TaskDeviceSlot; phone: PhoneOnTask; onContinue: () => void }) {
  const lines = useQuery({ queryKey: ['phone-task-lines', task.type, task.id], queryFn: task.loadLines, refetchInterval: 5000,
    gcTime: 0, staleTime: 0, retry: false, networkMode: 'always' });
  return (
    <ExecutionSessionShell testId="task-on-phone" workflowLabel={task.type.toUpperCase()} workflowAsHeading backAriaLabel="Back to warehouse"
      sourceLabel={task.label} positionLabel="" progressLabel={task.progress} bars={[]} onExit={task.leave} exitDisabled={false}
      map={null} desktopMapLayout={false} overlay={null}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, p: 2, bgcolor: 'var(--surface)',
        border: '1px solid var(--rule-2)', borderRadius: '8px' }}>
        <Box aria-hidden="true" sx={{ display: 'flex', color: 'var(--ink-2)' }}><Smartphone size={20} strokeWidth={1.75} /></Box>
        <Box role="status" sx={{ flex: 1, minWidth: 180 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 500, color: 'var(--ink)' }}>{`${phone.worker.firstName ?? 'Someone'} is working on a phone`}</Typography>
          <Typography sx={{ fontSize: 13, color: 'var(--ink-3)' }}>{lastActive(phone)}</Typography>
        </Box>
        <ReceiveFooterButton onClick={onContinue} aria-haspopup="dialog">Continue here</ReceiveFooterButton>
      </Box>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {lines.data?.map(line => (
          <Box component="li" key={line.id} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, py: 1, borderBottom: '1px solid var(--rule)' }}>
            <Typography sx={{ minWidth: 0, fontSize: 13, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>{line.where ? `${line.name}, ${line.where}` : line.name}</Typography>
            {line.state && <Typography sx={{ flexShrink: 0, fontSize: 13, color: 'var(--ink-3)' }}>{line.state}</Typography>}
          </Box>
        ))}
      </Box>
    </ExecutionSessionShell>
  );
}
