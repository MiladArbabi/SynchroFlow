// modules/shared/src/ui/InlineNotice.tsx
//
// One short message inside a surface (OPS-UX-01). Amber is ordinary attention,
// red is a real failure. Only an error interrupts a screen reader by default.
import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';

const TONES = {
  info: { Icon: Info, ink: 'var(--ink-3)', bg: 'var(--bg-2)', border: 'var(--rule-2)' },
  success: { Icon: CircleCheck, ink: 'var(--good-ink)', bg: 'var(--good-ghost)', border: 'var(--rule-2)' },
  warning: { Icon: TriangleAlert, ink: 'var(--warning-text)', bg: 'var(--warning-ghost)', border: 'var(--warning-border)' },
  error: { Icon: CircleAlert, ink: 'var(--critical-text)', bg: 'var(--critical-ghost)', border: 'var(--critical-border)' },
} as const;

export interface InlineNoticeProps {
  tone: keyof typeof TONES;
  children: ReactNode;
  /** Defaults to 'alert' for an error and to no live role otherwise. */
  role?: 'alert' | 'status';
  action?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  /** Space around it, in theme units, where the parent has no gap. */
  spacing?: { mt?: number; mb?: number };
}

export function InlineNotice({ tone, children, role, action, onDismiss, dismissLabel = 'Dismiss', spacing }: InlineNoticeProps) {
  const { Icon, ink, bg, border } = TONES[tone];
  return (
    <Box
      role={role ?? (tone === 'error' ? 'alert' : undefined)}
      data-tone={tone}
      sx={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0, px: 1.5, py: 1,
        border: '1px solid', borderColor: border, borderRadius: '8px', bgcolor: bg, color: 'var(--ink)', fontSize: 13, lineHeight: 1.45, ...spacing,
      }}
    >
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flexShrink: 0, color: ink }}><Icon size={16} /></Box>
      <Box sx={{ flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Box>
      {action}
      {onDismiss && (
        <Box component="button" type="button" aria-label={dismissLabel} onClick={onDismiss}
          sx={{ display: 'inline-grid', placeItems: 'center', width: 32, height: 32, flexShrink: 0, border: 0, borderRadius: '6px', bgcolor: 'transparent', color: 'var(--ink-3)', cursor: 'pointer',
            '@media (pointer: coarse)': { width: 44, height: 44 }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
          <X size={16} aria-hidden="true" />
        </Box>
      )}
    </Box>
  );
}
