// modules/wms/src/ui/components/ExecutionStageRail.tsx
//
// SF-STOW-UX-REFINEMENT-01 — one connected step indicator for warehouse
// execution: the active step pulses orange; completed steps and the
// connectors behind them are green. Extracted unchanged from Stow so Pick
// reuses the same hierarchy (SF-PICK-ADAPTIVE-001). Presentation only: each
// workflow derives its own step states.
import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { receiveMonoSx } from './receive/ReceiveSessionShell';

export type ExecutionStageState = 'active' | 'complete' | 'pending';

export interface ExecutionStage {
  id: string;
  label: string;
  meta: string;
  state: ExecutionStageState;
  /** Optional element after the label (e.g. Stow's switch-destination hint). */
  labelAccessory?: ReactNode;
  /** Screen-reader-only text for guidance that is otherwise hover-only. */
  srHint?: string;
}

const visuallyHiddenSx = {
  position: 'absolute', width: '1px', height: '1px', p: 0, m: '-1px', overflow: 'hidden',
  clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
} as const;

const STAGE_NODE = 22;

export function ExecutionStageRail({
  stages, ariaLabel, testIdPrefix, monoMetaStageIds = [],
}: {
  stages: ExecutionStage[];
  ariaLabel: string;
  /** data-testid prefix: `${prefix}-stage-${id}` and `${prefix}-stage-${id}-node`. */
  testIdPrefix: string;
  /** Stages whose meta is a code (shown monospace), e.g. a location. */
  monoMetaStageIds?: string[];
}) {
  return (
    <Box
      component="ol"
      aria-label={ariaLabel}
      sx={{
        listStyle: 'none',
        m: 0,
        p: 0,
        display: 'grid',
        gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))`,
        '@keyframes stowStepPulse': {
          '0%, 100%': { boxShadow: '0 0 0 0 color-mix(in srgb, var(--accent) 45%, transparent)' },
          '50%': { boxShadow: '0 0 0 6px color-mix(in srgb, var(--accent) 0%, transparent)' },
        },
      }}
    >
      {stages.map((stage, index) => {
        const isComplete = stage.state === 'complete';
        const isActive = stage.state === 'active';
        const tone = isComplete ? 'var(--good-ink)' : isActive ? 'var(--accent)' : 'var(--rule-2)';
        return (
          <Box
            component="li"
            key={stage.id}
            data-testid={`${testIdPrefix}-stage-${stage.id}`}
            data-state={stage.state}
            aria-current={isActive ? 'step' : undefined}
            sx={{
              position: 'relative',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              px: 0.5,
              // Connector to the next step: green once this step is done.
              ...(index < stages.length - 1 && {
                '&::after': {
                  content: '""',
                  position: 'absolute',
                  top: STAGE_NODE / 2 - 1,
                  left: `calc(50% + ${STAGE_NODE / 2 + 4}px)`,
                  right: `calc(-50% + ${STAGE_NODE / 2 + 4}px)`,
                  height: 2,
                  borderRadius: 1,
                  bgcolor: isComplete ? 'var(--good-ink)' : 'var(--rule)',
                  transition: 'background-color 200ms ease',
                },
              }),
            }}
          >
            <Box
              aria-hidden="true"
              data-testid={`${testIdPrefix}-stage-${stage.id}-node`}
              data-pulse={isActive ? 'true' : 'false'}
              sx={{
                width: STAGE_NODE,
                height: STAGE_NODE,
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 700,
                lineHeight: 1,
                // The outline of a step still to come is too faint for its number, which uses the label's colour.
                color: isComplete ? 'var(--bg)' : isActive ? tone : 'var(--ink-3)',
                bgcolor: isComplete ? 'var(--good-ink)' : isActive ? 'var(--accent-ghost)' : 'transparent',
                border: '2px solid',
                borderColor: tone,
                transition: 'background-color 200ms ease, border-color 200ms ease',
                animation: isActive ? 'stowStepPulse 1.8s ease-in-out infinite' : 'none',
                '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
              }}
            >
              {isComplete ? '✓' : index + 1}
            </Box>
            <Typography
              variant="caption"
              component="div"
              sx={{
                mt: 0.5,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.5,
                fontWeight: 600,
                color: isComplete ? 'var(--good-ink)' : isActive ? 'var(--accent-text)' : 'var(--ink-3)',
              }}
            >
              {stage.label}
              {stage.labelAccessory}
            </Typography>
            <Typography
              variant="caption"
              component="div"
              noWrap
              title={stage.meta}
              sx={{ maxWidth: '100%', color: 'var(--ink-3)', fontSize: 11, ...(monoMetaStageIds.includes(stage.id) && receiveMonoSx) }}
            >
              {stage.meta}
            </Typography>
            {stage.srHint && (
              <Box component="span" sx={visuallyHiddenSx}>
                {stage.srHint}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
