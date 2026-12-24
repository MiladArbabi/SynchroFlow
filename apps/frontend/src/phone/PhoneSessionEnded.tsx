/** GH-1392 — why this phone is signed out, and what to do next. */
import { useEffect } from 'react';
import { Ban, CircleCheck, CircleSlash, Smartphone, Timer } from 'lucide-react';
import { useMobileFeedback } from './mobileFeedback';
import type { PhoneEndReason } from './phoneApi';
import { PhoneMessage } from './PhoneMessage';
import { saveUnconfirmed, whatIsSaved } from './savedWork';

const NEW_CODE = 'To go on, choose Use phone on the computer and scan the new code.';

export function PhoneSessionEnded({ reason }: { reason: PhoneEndReason }) {
  const { give } = useMobileFeedback();
  useEffect(() => {
    if (reason === 'task_completed') give({ id: 'session', kind: 'completion', title: 'This task is done' });
    if (reason === 'task_cancelled') give({ id: 'session', kind: 'attention', title: 'This task was cancelled' });
  }, [give, reason]);
  switch (reason) {
    case 'task_completed':
      return <PhoneMessage icon={CircleCheck} tone="done" title="This task is done">You can close this page.</PhoneMessage>;
    case 'task_cancelled':
      return <PhoneMessage icon={CircleSlash} tone="attention" title="This task was cancelled">There is nothing left to do. You can close this page.</PhoneMessage>;
    case 'access_removed':
      return (
        <PhoneMessage icon={Ban} title="Your access was removed">
          You can’t work here right now. {saveUnconfirmed() ? 'Your last save isn’t confirmed. Ask your manager to check it.' : 'Everything you confirmed is saved. Nothing after that was recorded.'}
        </PhoneMessage>
      );
    case 'stopped':
      return <PhoneMessage icon={Smartphone} title="This phone is signed out"><span>{whatIsSaved()}</span><span>{NEW_CODE}</span></PhoneMessage>;
    default:
      return (
        <PhoneMessage icon={Timer} title="Your phone session ended">
          <span>It ends after 30 minutes without use. {whatIsSaved()}</span><span>{NEW_CODE}</span>
        </PhoneMessage>
      );
  }
}
