/** GH-1392 — "Your tasks" and "You". */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Box, ButtonBase, CircularProgress, FormControlLabel, Paper, Switch, Typography } from '@mui/material';
import { ChevronRight, ClipboardList, ShoppingBasket } from 'lucide-react';
import { ReceiveCta, ReceiveExitSheet } from '@lasyncro/wms';
import { MobileAppLayout } from './MobileAppLayout';
import { FeedbackMessage, useMobileFeedback } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { whatIsSaved } from './savedWork';
import type { PhoneSession } from './phoneApi';
import type { PhoneTask, PhoneTaskType } from './phoneTasks';
import { useTasks } from './useTasks';

const KIND: Record<PhoneTaskType, { name: string; Icon: typeof ClipboardList }> = {
  pick: { name: 'Pick', Icon: ShoppingBasket }, count: { name: 'Count', Icon: ClipboardList },
};
const FOCUS = { '&.Mui-focusVisible': { outline: '2px solid var(--accent)', outlineOffset: -2 } };

/** A list that is still loading, or that could not be loaded. */
export function ListState({ failed, what, retry }: { failed: boolean; what: string; retry: () => void }) {
  const { paused } = usePhone();
  if (paused) return null;
  if (!failed) return <CircularProgress size={24} aria-label="Loading" sx={{ m: 'auto', color: 'var(--ink-3)' }} />;
  return (
    <FeedbackMessage kind="attention" title={`We couldn’t load ${what}`}
      action={<ReceiveCta tier="secondary" sx={{ mt: 1.5 }} onClick={retry}>Try again</ReceiveCta>} />
  );
}

export function PhoneHomePage({ session }: { session: PhoneSession }) {
  const tasks = useTasks(session);
  const navigate = useNavigate();
  const open = (task: PhoneTask) => navigate(`/tasks/${task.type}/${task.id}`);
  const [first, ...rest] = tasks.data ?? [];
  const FirstIcon = first && KIND[first.type].Icon;
  return (
    <MobileAppLayout title="Your tasks" navigation detail={tasks.data?.length ? `${tasks.data.length} ${tasks.data.length === 1 ? 'task' : 'tasks'}` : undefined}
      action={first && <ReceiveCta onClick={() => open(first)}>{`Open ${KIND[first.type].name.toLowerCase()} task`}</ReceiveCta>}>
      {!tasks.data && <ListState failed={tasks.isError} what="your tasks" retry={() => { void tasks.refetch(); }} />}
      {tasks.data && !first && (
        <Box sx={{ m: 'auto', textAlign: 'center' }}>
          <Typography variant="h3" component="p" sx={{ color: 'var(--ink)' }}>No tasks waiting</Typography>
          <Typography variant="body1" sx={{ color: 'var(--ink-3)', mt: 0.5 }}>New work shows up here.</Typography>
        </Box>
      )}
      {first && (
        <Paper variant="outlined" sx={{ flex: '0 0 auto', borderRadius: '12px', borderColor: 'var(--rule)', overflow: 'hidden' }}>
          <ButtonBase onClick={() => open(first)} sx={{ display: 'block', width: '100%', textAlign: 'left', p: 2.25, ...FOCUS }}>
            <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, typography: 'body1', color: 'var(--ink-2)' }}>
              <FirstIcon size={18} aria-hidden="true" />{first.mine ? 'In progress' : KIND[first.type].name}
            </Box>
            <Box component="span" sx={{ display: 'block', typography: 'h2', color: 'var(--ink)', mt: 1, overflowWrap: 'anywhere' }}>{first.title}</Box>
            <Box component="span" sx={{ display: 'block', typography: 'body1', color: 'var(--ink-3)', mt: 0.5 }}>{first.detail}</Box>
          </ButtonBase>
        </Paper>
      )}
      {rest.map(task => {
        const { Icon } = KIND[task.type];
        return (
          <ButtonBase key={task.id} onClick={() => open(task)} sx={{ flex: '0 0 auto', display: 'flex', justifyContent: 'flex-start', gap: 1.75,
            minHeight: 68, width: '100%', textAlign: 'left', borderBottom: '1px solid var(--rule)', color: 'var(--ink-3)', ...FOCUS }}>
            <Icon size={20} aria-hidden="true" />
            <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
              <Box component="span" sx={{ display: 'block', typography: 'h4', color: 'var(--ink)', overflowWrap: 'anywhere' }}>{task.title}</Box>
              <Box component="span" sx={{ display: 'block', typography: 'body1' }}>{task.mine ? `In progress, ${task.detail}` : task.detail}</Box>
            </Box>
            <ChevronRight size={20} aria-hidden="true" />
          </ButtonBase>
        );
      })}
    </MobileAppLayout>
  );
}

export function PhoneYouPage({ session }: { session: PhoneSession }) {
  const { stop } = usePhone();
  const { sound } = useMobileFeedback();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const stopNow = async () => {
    setBusy(true); setFailed(false);
    try { await stop(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const close = () => { setAsking(false); setFailed(false); };
  return (
    <MobileAppLayout title={session.worker.firstName ?? 'You'} navigation>
      {sound && (
        <FormControlLabel label="Sound" labelPlacement="start" control={<Switch checked={sound.on} onChange={(_event, on) => sound.set(on)}
          slotProps={{ input: { role: 'switch' } }} />}
          sx={{ m: 0, minHeight: 56, justifyContent: 'space-between', borderBottom: '1px solid var(--rule)', color: 'var(--ink)',
            '& .MuiFormControlLabel-label': { typography: 'h4' } }} />
      )}
      <Box sx={{ mt: 3 }}><ReceiveCta tier="secondary" onClick={() => setAsking(true)}>Stop using this phone</ReceiveCta></Box>
      <ReceiveExitSheet open={asking} eyebrow="Sign out" title="Stop using" accent="this phone?" busy={busy} onDismiss={busy ? undefined : close}
        body={`${whatIsSaved()} You’ll need a new code to use it again.`}>
        {failed && <FeedbackMessage kind="rejection" title="We couldn’t stop it" detail="This phone is still signed in. Check the connection and try again." />}
        <ReceiveCta disabled={busy} onClick={close}>Keep working</ReceiveCta>
        <ReceiveCta tier="secondary" disabled={busy} onClick={() => { void stopNow(); }}>Stop</ReceiveCta>
      </ReceiveExitSheet>
    </MobileAppLayout>
  );
}
