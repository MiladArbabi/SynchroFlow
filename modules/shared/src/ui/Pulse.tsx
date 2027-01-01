// modules/shared/src/ui/Pulse.tsx
//
// The canonical Pulse container (UX-UNIFICATION-01), extracted from Overview's
// Operations pulse. Every Pulse surface is composed from these parts; screens
// bring only their figures, states and destinations. Theme tokens only.
import { Fragment, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { ChevronRight } from 'lucide-react';
import { MetricGrid, type Metric } from './MetricGrid.js';

export function PulsePanel({ title, label = title, children }: { title: string; /** Accessible region name, when it differs from the title. */ label?: string; children: ReactNode }) {
  return (
    <Box
      component="section"
      role="region"
      aria-label={label}
      data-pulse-layout="equal-height"
      sx={{
        minWidth: 0, boxSizing: 'border-box', bgcolor: 'var(--surface)', border: '0.5px solid var(--rule)',
        borderRadius: '14px', px: '18px', py: '14px', display: 'flex', flexDirection: 'column',
        // Beside the workspace it is as high as the workspace.
        alignSelf: 'stretch', height: '100%',
      }}
    >
      <Typography component="h2" sx={{ fontSize: 14, fontWeight: 500, color: 'var(--ink)', lineHeight: 1, mb: '8px' }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

export function PulseRow({ text, tone = 'default' }: { text: ReactNode; tone?: 'default' | 'muted' | 'clear' }) {
  return (
    <Typography
      component="span"
      sx={{
        display: 'block', fontSize: 12.5, lineHeight: 1.45, fontWeight: tone === 'default' ? 500 : 400,
        color: tone === 'clear' ? 'var(--good-ink)' : tone === 'muted' ? 'var(--ink-3)' : 'var(--ink)',
      }}
    >
      {text}
    </Typography>
  );
}

export function PulseGroup({ label, metrics = [], rows = [], onOpen, openLabel }: {
  label: string;
  metrics?: Metric[];
  rows?: ReactNode[];
  /** The title is then the way to the work. */
  onOpen?: () => void;
  openLabel?: string;
}) {
  // The figures stand outside the button: inside a named button they are not read out.
  const title = (
    <Typography component="span" sx={{ display: 'block', fontSize: 10, fontWeight: 500, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-3)' }}>
      {label}
    </Typography>
  );
  return (
    <Box
      role="group"
      aria-label={label}
      sx={{ display: 'flex', flexDirection: 'column', gap: '6px', py: '8px', minWidth: 0, borderTop: '0.5px solid var(--rule)', '&:first-of-type': { borderTop: 'none', pt: 0 } }}
    >
      {onOpen ? (
        <Box
          component="button"
          type="button"
          aria-label={openLabel ?? `Open ${label}`}
          onClick={onOpen}
          sx={{
            appearance: 'none', font: 'inherit', color: 'inherit', textAlign: 'left', bgcolor: 'transparent', border: 'none', m: 0,
            minHeight: 24, px: '8px', mx: '-8px', py: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            borderRadius: '6px', cursor: 'pointer', transition: 'background-color 0.12s',
            '&:hover': { bgcolor: 'var(--bg-3)' },
            '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
            '@media (pointer: coarse)': { minHeight: 44 },
          }}
        >
          {title}
          <Box component="span" aria-hidden sx={{ fontSize: 12, color: 'var(--ink-3)' }}>→</Box>
        </Box>
      ) : title}
      {metrics.length > 0 && <MetricGrid metrics={metrics} />}
      {/* Whitespace keeps each fact textually separate for assistive tech. */}
      {rows.map((row, i) => <Fragment key={i}>{i > 0 ? ' ' : null}{row}</Fragment>)}
    </Box>
  );
}

export type PulseState = 'required' | 'optional' | 'attention' | 'critical' | 'action' | 'loading' | 'unavailable';

// The Ops Console's status glyphs.
const PULSE_STATE: Record<PulseState, { glyph: string; color: string; spoken: string }> = {
  required: { glyph: '!', color: 'var(--warning-text)', spoken: 'Required setup' },
  optional: { glyph: '○', color: 'var(--ink-3)', spoken: 'Optional setup' },
  attention: { glyph: '!', color: 'var(--warning-text)', spoken: 'Needs attention' },
  critical: { glyph: '!', color: 'var(--critical-text)', spoken: 'Problem' },
  // A next step with nothing wrong: neutral.
  action: { glyph: '○', color: 'var(--ink-3)', spoken: 'Next step' },
  loading: { glyph: '…', color: 'var(--ink-3)', spoken: 'Checking' },
  unavailable: { glyph: '–', color: 'var(--ink-3)', spoken: 'Not available' },
};

/**
 * The Ops Console clickable row: the whole row is the control, with a trailing
 * chevron. Without a destination (nothing to do, or not allowed) it is plain
 * text. A resolved setup step is not rendered at all.
 */
export function PulseActionRow({ state, label, onClick }: { state: PulseState; label: string; onClick?: () => void }) {
  const { glyph, color, spoken } = PULSE_STATE[state];
  const open = state === 'loading' || state === 'unavailable' ? undefined : onClick;
  return (
    <Box
      {...(open ? { component: 'button' as const, type: 'button', onClick: open } : { role: 'status' })}
      data-pulse-state={state}
      sx={{
        // Holds the hidden prefix, so it can never stretch the page.
        position: 'relative',
        display: 'grid', gridTemplateColumns: '10px minmax(0, 1fr) auto', alignItems: 'center', columnGap: '6px',
        width: '100%', boxSizing: 'border-box', minHeight: { xs: 44, sm: 36 }, px: '7px', py: '4px', m: 0, mt: '6px',
        font: 'inherit', textAlign: 'left', color: 'var(--ink)', bgcolor: 'var(--surface)',
        border: '0.5px solid var(--rule)', borderRadius: '6px', flexShrink: 0,
        ...(open ? {
          // Colour only: a row never moves under the pointer.
          cursor: 'pointer', transition: 'border-color 140ms ease-out, background-color 140ms ease-out',
          '&:hover': { borderColor: 'var(--rule-2)', bgcolor: 'var(--bg-3)' },
          '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        } : {}),
      }}
    >
      <Box component="span" aria-hidden sx={{ fontSize: 12, lineHeight: 1, color }}>{glyph}</Box>
      <Box component="span" sx={{ fontSize: 12.5, lineHeight: 1.45, fontWeight: 500, overflowWrap: 'anywhere' }}>
        <Box component="span" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{spoken}: </Box>
        {label}
      </Box>
      {open && <Box component="span" aria-hidden sx={{ display: 'flex', color: 'var(--ink-3)' }}><ChevronRight size={15} /></Box>}
    </Box>
  );
}
