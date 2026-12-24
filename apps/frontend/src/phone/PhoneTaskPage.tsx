/** GH-1392 — one task: look at it, take it over from the computer, and what happens when it leaves this phone. */
import { useCallback, useMemo, useRef, useState, type ComponentType } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Box, Typography } from '@mui/material';
import { CircleCheck, CircleSlash, Monitor } from 'lucide-react';
import { ReceiveCta } from '@lasyncro/wms';
import { MobileAppLayout } from './MobileAppLayout';
import { FeedbackSlot, useMobileFeedback } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { PhoneError, type PhoneRequest, type PhoneSession } from './phoneApi';
import { ListState } from './PhoneHomePage';
import { PhoneMessage } from './PhoneMessage';
import { saveUnconfirmed } from './savedWork';
import { takeOver, taskLines, whyTaskLeft, type PhoneTask, type PhoneTaskType, type PhoneWorkflowProps } from './phoneTasks';
import { useTasks } from './useTasks';

/** The task screens that exist. Slice 3 adds them; until then a task can be looked at but not started. */
export type PhoneWorkflows = Partial<Record<PhoneTaskType, ComponentType<PhoneWorkflowProps>>>;

const START: Record<PhoneTaskType, string> = { pick: 'Start picking', count: 'Start counting' };
const LEFT_PHONE = ['PHONE_TASK_MOVED', 'PHONE_TASK_NOT_ACTIVE'];

type Progress = { at: 'brief' } | { at: 'working'; task: PhoneTask; generation: string | null }
  | { at: 'left'; why: 'moved' | 'cancelled' } | { at: 'done'; title: string; detail: string };

export function PhoneTaskPage({ session, workflows }: { session: PhoneSession; workflows: PhoneWorkflows }) {
  const only = session.scope.type === 'task' ? session.scope : null;
  const route = useParams();
  const [type, id] = only ? [only.taskType, only.taskId] : [route.type, route.id];
  const navigate = useNavigate();
  const { request } = usePhone();
  const { give } = useMobileFeedback();
  const tasks = useTasks(session);
  const task = tasks.data?.find(t => t.type === type && t.id === id);
  const lines = useQuery({ queryKey: ['phone', 'task', type, id], queryFn: () => taskLines(request, task!), enabled: !!task });
  const [progress, setProgress] = useState<Progress>({ at: 'brief' });
  const [busy, setBusy] = useState(false);
  const operation = useRef<string | null>(null);

  const toTasks = () => { void tasks.refetch(); navigate('/'); };
  const goToTasks = only ? undefined : <ReceiveCta onClick={toTasks}>Go to tasks</ReceiveCta>;
  const left = useCallback((why: 'moved' | 'cancelled') => {
    setProgress({ at: 'left', why });
    give({ id: `left:${id}`, kind: 'attention', title: why });
  }, [give, id]);

  const working = progress.at === 'working' ? progress : null;
  const workRequest = useMemo<PhoneRequest>(() => async config => {
    try { return await request(config); }
    catch (error) {
      if (working && error instanceof PhoneError) {
        if (error.code === 'PICK_BATCH_NOT_PICKING' && error.details.status === 'cancelled') left('cancelled');
        else if (LEFT_PHONE.includes(error.code)) left(await whyTaskLeft(request, working.task, working.generation));
      }
      throw error;
    }
  }, [left, request, working]);

  const begin = async (chosen: PhoneTask) => {
    if (busy) return;
    setBusy(true);
    operation.current ??= crypto.randomUUID();
    try {
      const generation = await takeOver(request, chosen, operation.current);
      setProgress({ at: 'working', task: chosen, generation });
    } catch (error) {
      if (!(error instanceof PhoneError) || !error.answered || error.status === 401) return;
      const say = (title: string, detail: string) => give({ id: `start-${performance.now()}`, kind: 'attention', title, detail });
      if (error.code === 'PHONE_TASK_MOVED') left('moved');
      else if (error.code === 'PHONE_TASK_ON_OTHER_PHONE') say('This task is on another phone', 'Take it back on the computer first.');
      else if (error.status === 409 || error.status === 404) say('Someone else has this task now', 'Choose another task.');
      else say('We couldn’t start this task', 'Try again.');
    } finally { setBusy(false); }
  };

  if (progress.at === 'left') return progress.why === 'cancelled'
    ? <PhoneMessage icon={CircleSlash} tone="attention" title="This task was cancelled" action={goToTasks}>
        {saveUnconfirmed() ? 'Your last save isn’t confirmed. Everything before it is saved.' : 'Everything you confirmed is saved.'}</PhoneMessage>
    : <PhoneMessage icon={Monitor} tone="attention" title="This task moved to the computer" action={goToTasks}>
        {saveUnconfirmed() ? 'Your last save isn’t confirmed. Check it on the computer.' : 'Everything you confirmed is saved. Nothing after that was recorded.'}
      </PhoneMessage>;
  if (progress.at === 'done') return (
    <PhoneMessage icon={CircleCheck} tone="done" title={progress.title} action={goToTasks}>
      {progress.detail}{only && ' You can close this page.'}
    </PhoneMessage>
  );
  const Workflow = type === 'pick' || type === 'count' ? workflows[type] : undefined;
  if (working && Workflow) return (
    <Workflow session={session} task={working.task} generation={working.generation} request={workRequest} onLeave={() => setProgress({ at: 'brief' })}
      onFinished={summary => {
        setProgress({ at: 'done', ...summary });
        give({ id: `done:${id}`, kind: 'completion', title: summary.title });
      }} />
  );
  return (
    <MobileAppLayout title={task?.title ?? 'Task'} detail={task?.detail} action={<>
      <FeedbackSlot />
      {task && Workflow && <ReceiveCta disabled={busy} onClick={() => { void begin(task); }}>{START[task.type]}</ReceiveCta>}
      {!only && <ReceiveCta tier="secondary" disabled={busy} onClick={toTasks}>Not now</ReceiveCta>}
    </>}>
      {tasks.data && !task && <Typography variant="body1" sx={{ m: 'auto', color: 'var(--ink-2)' }}>This task isn’t available any more.</Typography>}
      {(!tasks.data || (task && !lines.data)) && (
        <ListState failed={tasks.isError || lines.isError} what="this task" retry={() => { void (tasks.data ? lines : tasks).refetch(); }} />
      )}
      {task && lines.data?.map(line => (
        <Box key={line.id} sx={{ flex: '0 0 auto', display: 'flex', justifyContent: 'space-between', gap: 2, py: 1.5, borderBottom: '1px solid var(--rule)' }}>
          <Typography variant="body1" component="span" sx={{ color: 'var(--ink)', minWidth: 0, overflowWrap: 'anywhere' }}>{line.name}</Typography>
          <Typography variant="body1" component="span" sx={{ color: 'var(--ink-3)', flexShrink: 0 }}>{line.where}</Typography>
        </Box>
      ))}
    </MobileAppLayout>
  );
}
