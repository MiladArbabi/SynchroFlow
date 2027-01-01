// modules/shared/src/ui/StatusPill.tsx
//
// A state in a list row or detail header: pill with a dot. Same shape as the
// Problem Center state chip (UX-CONSISTENCY-01). The tint is painted over the
// surface so a selected, tinted row cannot lower the text contrast.
import type { ReactNode } from 'react';
import { Box } from '@mui/material';

const TONES = {
  critical: { border: 'var(--critical-border)', bg: 'var(--critical-ghost)', fg: 'var(--critical-text)' },
  neutral: { border: 'var(--rule-2)', bg: 'transparent', fg: 'var(--ink-3)' },
} as const;

export function StatusPill({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  const { border, bg, fg } = TONES[tone];
  return (
    <Box component="span" sx={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px', px: '9px', py: '2px', borderRadius: '100px', border: `1px solid ${border}`, bgcolor: 'var(--surface)', backgroundImage: `linear-gradient(${bg}, ${bg})`, color: fg, fontSize: 11, fontWeight: 500, lineHeight: 1.5, whiteSpace: 'nowrap' }}>
      <Box component="span" aria-hidden sx={{ width: 5, height: 5, borderRadius: '50%', bgcolor: 'currentColor' }} />
      {children}
    </Box>
  );
}
