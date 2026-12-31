// modules/shared/src/ui/CompactSelect.tsx
//
// One-row stand-in for a FilterChipGroup on a phone, where chips would be cut
// off. Native select, same surface, border and type as the chips.
import { Box } from '@mui/material';

export function CompactSelect<T extends string>({ label, options, active, onSelect }: {
  label: string;
  options: { key: T; label: string }[];
  active: T;
  onSelect: (key: T) => void;
}) {
  return (
    <Box component="select" aria-label={label} value={active} onChange={(event: { target: { value: string } }) => onSelect(event.target.value as T)}
      sx={{ flex: 1, minWidth: 0, minHeight: 44, px: 1, borderRadius: '6px', border: '1px solid var(--rule)', bgcolor: 'var(--surface)', color: 'var(--ink)', fontFamily: 'inherit', fontSize: 13, fontWeight: 500, textOverflow: 'ellipsis' }}>
      {options.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
    </Box>
  );
}
