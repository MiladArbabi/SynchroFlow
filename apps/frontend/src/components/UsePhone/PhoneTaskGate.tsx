/**
 * GH-1392 — one Pick or Count session on the computer, and the phone that may be doing it.
 * It offers the phone while the work is here, and shows the task without controls while the phone has it. The server
 * decides which device may write (S2.2); this only keeps the screen honest about it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, CircularProgress } from '@mui/material';
import { Smartphone } from 'lucide-react';
import { ExecutionDeviceAction, ReceiveFooterButton, type TaskDeviceSlot } from '@lasyncro/wms';
import { DecisionConfirmationModal } from '@lasyncro/shared/ui';
import { axiosInstance } from 'api/axiosConfig';
import { PHONE_WORKFLOWS } from '../../phone/phoneWorkflows';
import { OnPhoneNotice, type PhoneOnTask } from './OnPhoneNotice';
import { PHONE_API, UsePhoneDialog } from './UsePhoneDialog';

export const FOLLOW_MS = 5000;
type Device = { onPhone: false } | PhoneOnTask;

const Checking = () => (
  <Box role="status" aria-label="Loading" sx={{ position: 'fixed', inset: 0, zIndex: 1300, bgcolor: 'var(--bg)', display: 'grid', placeItems: 'center' }}>
    <CircularProgress size={24} />
  </Box>
);

function Follow({ task, children }: { task: TaskDeviceSlot; children: ReactNode }) {
  const queries = useQueryClient();
  const queryKey = ['phone-task-device', task.type, task.id];
  const { data: device } = useQuery<Device>({
    queryKey, refetchInterval: FOLLOW_MS, gcTime: 0, staleTime: 0, networkMode: 'always',
    // Never fails: without an answer the last known one stands, so a lost connection cannot hand the controls back.
    queryFn: async () => {
      try { return (await axiosInstance.get<Device>(`${PHONE_API}/tasks/${task.type}/${task.id}`)).data; }
      catch (error) {
        const status = (error as { response?: { status?: number } })?.response?.status;
        return (status !== 403 && status !== 404 && queries.getQueryData<Device>(queryKey)) || { onPhone: false };
      }
    },
  });
  const [offering, setOffering] = useState(false);
  const [asking, setAsking] = useState(false);
  const [returning, setReturning] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The phone had this task and the computer has not taken it back. */
  const held = useRef(false);
  const onPhone = device?.onPhone === true;
  if (onPhone) held.current = true;
  const left = held.current && !onPhone && !returning;
  const leave = useRef(task.leave);
  leave.current = task.leave;
  // Finished, cancelled or given to someone else: the board shows what is true now.
  useEffect(() => { if (left) leave.current(); }, [left]);

  /** End the phone's hold, then read what was saved, then show the controls. */
  const takeBack = async () => {
    setReturning(true);
    setFailed(false);
    try {
      const { data } = await axiosInstance.post<{ taken: boolean }>(`${PHONE_API}/tasks/take-back`, { taskType: task.type, taskId: task.id });
      if (!data.taken) { task.leave(); return; }
      await task.reload();
      // An older check may still be on its way.
      await queries.cancelQueries({ queryKey });
      held.current = false;
      queries.setQueryData<Device>(queryKey, { onPhone: false });
      setAsking(false);
      setOffering(false);
    } catch { setFailed(true); } finally { setReturning(false); }
  };

  if (!device || left) return <Checking />;
  if (device.onPhone || held.current) {
    const phone = device.onPhone ? device : null;
    const name = phone?.worker.firstName;
    return (
      <>
        {phone ? <OnPhoneNotice task={task} phone={phone} onContinue={() => { setFailed(false); setAsking(true); }} /> : <Checking />}
        <DecisionConfirmationModal open={asking} onClose={() => setAsking(false)} onConfirm={takeBack} isPending={returning}
          title="Continue on this computer?" description={`The phone will stop. Everything ${name ? `${name} confirmed` : 'confirmed there'} is saved.`}
          confirmLabel="Continue here" cancelLabel="Keep on phone">
          {failed && <Alert severity="error" sx={{ mt: 1.5 }}>That didn’t work. Check the connection and try again.</Alert>}
        </DecisionConfirmationModal>
      </>
    );
  }
  return (
    <>
      <ExecutionDeviceAction.Provider value={task.inProgress ? (
        <ReceiveFooterButton onClick={() => setOffering(true)} aria-haspopup="dialog" startIcon={<Smartphone size={16} strokeWidth={1.75} />}
          // On a phone-sized screen this is already the phone.
          sx={{ height: 36, display: { xs: 'none', sm: 'inline-flex' } }}>Continue on phone</ReceiveFooterButton>
      ) : null}>
        {children}
      </ExecutionDeviceAction.Provider>
      {offering && <UsePhoneDialog task={task} onClose={() => setOffering(false)} />}
    </>
  );
}

export function PhoneTaskGate({ task, children }: { task: TaskDeviceSlot; children: ReactNode }) {
  return PHONE_WORKFLOWS[task.type] ? <Follow key={`${task.type}:${task.id}`} task={task}>{children}</Follow> : <>{children}</>;
}
