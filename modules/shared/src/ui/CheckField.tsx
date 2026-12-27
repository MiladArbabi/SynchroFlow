// modules/shared/src/ui/CheckField.tsx
//
// One labelled checkbox (OPS-UX-01), for explicit consent. The whole label is the target.
import type { ReactNode } from 'react';
import { Box } from '@mui/material';

export function CheckField({ label, checked, onChange, disabled }: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1.25, minHeight: 36, minWidth: 0, fontSize: 13.5, color: 'var(--ink)',
      cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1, '@media (pointer: coarse), (max-width: 600px)': { minHeight: 44 } }}>
      <Box component="input" type="checkbox" checked={checked} disabled={disabled}
        onChange={(event: { target: { checked: boolean } }) => onChange(event.target.checked)}
        sx={{ width: 18, height: 18, m: 0, flexShrink: 0, accentColor: 'var(--accent)', cursor: 'inherit', '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }} />
      {label}
    </Box>
  );
}
