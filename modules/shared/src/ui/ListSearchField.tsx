// modules/shared/src/ui/ListSearchField.tsx
//
// The search box of the Outbound ledger. `label` names the field and is the
// placeholder unless a shorter hint is given.
import { Box } from '@mui/material';

export function ListSearchField({ label, value, onChange, maxLength, fill = false, placeholder = label }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number; placeholder?: string; /** Takes all the width its row leaves. */ fill?: boolean }) {
  return (
    <Box
      component="input"
      type="search"
      placeholder={placeholder}
      aria-label={label}
      value={value}
      maxLength={maxLength}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      sx={{
        width: '100%', maxWidth: fill ? 'none' : 360, minHeight: 32, boxSizing: 'border-box', px: 1.25, py: 0.625,
        bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: '8px', color: 'var(--ink)',
        fontSize: 12, fontFamily: 'inherit', outline: 'none',
        '&::placeholder': { color: 'var(--ink-3)' },
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' },
        '@media (pointer: coarse)': { minHeight: 44 },
      }}
    />
  );
}
