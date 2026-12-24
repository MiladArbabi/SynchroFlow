/**
 * GH-1392 — the screen a worker does a task on: where to go, what to do, what just happened and one place for actions.
 * It is the warehouse session shell the computer uses, filled for a phone. It holds no task state.
 */
import { useEffect, type ReactNode } from 'react';
import { Box, IconButton, LinearProgress, Typography } from '@mui/material';
import { Minus, Plus } from 'lucide-react';
import { ExecutionSessionShell, ExecutionStageRail, ReceiveTaskHeading, type ExecutionProgressTone } from '@lasyncro/wms';
import { ConnectionState, PausedNotice } from './MobileAppLayout';
import { FeedbackSlot, useMobileFeedback } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import type { PhoneTask } from './phoneTasks';

/** A phone too short for everything: parts stand side by side, and a step with a visual hides its step rail. */
export const SHORT = '@media (max-height: 739px)';

/** The shared scanner with its camera beside its words. Only the size and place of the scanner's parts change. */
export const CAMERA_BESIDE = {
  '& > div': { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gridTemplateRows: 'auto auto' },
  '& > div > p': { gridArea: '1 / 2', alignSelf: 'end' },
  '& > div > div:nth-of-type(1)': { gridArea: '1 / 1 / span 2 / 2', '&:not(:has(video))': { p: 1 } },
  '& > div > button': { gridArea: '2 / 2', alignSelf: 'start' },
  '& > div > div:nth-of-type(2)': { gridArea: '3 / 1 / auto / span 2' },
  // A camera problem needs its words, so it keeps the full width.
  '& > div > div:nth-of-type(1):has(.MuiAlert-root)': { gridArea: '4 / 1 / auto / span 2' },
};

export function QuantityStepper({ value, min, max = Infinity, disabled, onChange }: {
  /** Null until there is a number. Zero is a number. */
  value: number | null; min: number; max?: number; disabled?: boolean; onChange: (value: number) => void }) {
  const now = value ?? 0;
  const button = { width: 56, height: 56, [SHORT]: { width: 48, height: 48 }, border: '1px solid var(--rule-2)', bgcolor: 'var(--surface)',
    color: 'var(--ink)', '&.Mui-disabled': { color: 'var(--ink-4)' } };
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', alignItems: 'center' }}>
      <IconButton aria-label="One less" sx={button} disabled={disabled || now <= min} onClick={() => onChange(now - 1)}><Minus size={24} /></IconButton>
      <Typography component="output" aria-label="Quantity" sx={{ textAlign: 'center', fontSize: 48, [SHORT]: { fontSize: 40 }, fontWeight: 500,
        lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>{value ?? '–'}</Typography>
      <IconButton aria-label="One more" sx={button} disabled={disabled || now >= max} onClick={() => onChange(now + 1)}><Plus size={24} /></IconButton>
    </Box>
  );
}

export function MobileWorkflowShell({ workflow, task, position, progress = [], steps, currentStep, lead, title, detail, visual, processing = false,
  onLeave, actions, children }: {
  workflow: string; task: PhoneTask; position: string; progress?: ExecutionProgressTone[];
  steps: Array<{ id: string; label: string; meta?: string }>; currentStep: string;
  lead: string; title: string; detail?: string;
  /** Where to go or what to take (PhoneTaskVisual). It gets the height nothing else needs, and is the first thing to go. */
  visual?: ReactNode;
  /** A request is under way: shown quietly, never sounded. */
  processing?: boolean;
  onLeave: () => void; actions: ReactNode; children?: ReactNode;
}) {
  const { paused } = usePhone();
  const { clear } = useMobileFeedback();
  useEffect(() => clear, [clear]);
  const now = steps.findIndex(step => step.id === currentStep);
  const rail = (
    <ExecutionStageRail ariaLabel="Steps" testIdPrefix="phone" stages={steps.map((step, index) => ({ id: step.id, label: step.label,
      meta: step.meta ?? '', state: index < now ? 'complete' : index === now ? 'active' : 'pending' }))} />
  );
  return (
    <ExecutionSessionShell testId="phone-workflow" workflowLabel={workflow.toUpperCase()} sourceLabel={task.detail} positionLabel={position}
      progressLabel="" bars={progress} headerAccessory={<ConnectionState />} backAriaLabel="Back" onExit={onLeave} exitDisabled={processing}
      map={null} desktopMapLayout={false} overlay={null}
      footer={(
        <Box sx={{ width: '100%', display: 'grid', gap: 1.25 }}>
          <PausedNotice />
          {!paused && <Box sx={{ minHeight: 72, display: 'grid', alignItems: 'end' }}><FeedbackSlot /></Box>}
          <Box sx={{ height: 3 }}>
            {processing && <LinearProgress aria-label="Checking" sx={{ height: 3, borderRadius: '2px', bgcolor: 'var(--bg-3)',
              '& .MuiLinearProgress-bar': { bgcolor: 'var(--ink-3)' } }} />}
          </Box>
          {!paused && <Box sx={{ display: 'grid', gap: 1.25 }}>{actions}</Box>}
        </Box>
      )}>
      {visual ? <Box sx={{ [SHORT]: { display: 'none' } }}>{rail}</Box> : rail}
      <ReceiveTaskHeading eyebrow={lead} title={title} sub={detail} />
      {visual && (
        <Box sx={{ flex: '1 1 0', minHeight: 0, containerType: 'size', '& > *': { height: '100%' },
          '@container (max-height: 43px)': { '& > *': { display: 'none' } } }}>{visual}</Box>
      )}
      {children}
    </ExecutionSessionShell>
  );
}
